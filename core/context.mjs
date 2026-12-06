/**
 * 【做什么】Context Builder：把系统指令、工具定义、用户目标、历史消息组装成一次合法的模型请求。
 * 【为什么存在】P6.1 明确禁止 Agent Loop 自己拼历史字符串。上下文必须由单一模块统一构建并可审计。
 * 【如何实现】
 *   - 计算动态预算 → 规划裁剪 → 组装 messages。
 *   - 裁剪时保护 system 与用户原始目标，绝不拆 tool_call/tool_result 配对。
 *   - 输出 budget 报告（各分量 token 与是否溢出），供事件日志与性能基线使用。
 * 【与谁关联】被 core/loop 每次模型调用前调用；依赖 core/budget。
 * 【不可破坏的约定】
 *   - 每次真实模型请求都必须经过这里（不得绕过）。
 *   - 无法在预算内构建时必须抛 CONTEXT_OVERFLOW，不得静默丢弃关键信息。
 *   - system 提示词必须逐字节稳定（KV Cache 前缀复用依赖此点）。
 */

import crypto from 'node:crypto';
import { estimateMessages, estimateText, estimateTools, computeBudget, planTrim, planValueTrim, groupUnits, CHARS_PER_TOKEN } from './budget.mjs';
import { FeatherError, ErrorCode, TokenSource } from './contracts.mjs';

const DEDUPE_MIN_CHARS = 200; // 小于这个长度的重复不值得替换（标记本身也要占位置）

/**
 * 活跃工作集（Active Working Set）—— NRF-WO-004 §P4。
 *
 * 对"模型本次能看到什么"做主动管理，而不是简单地从最旧开始删历史。
 * 信息分三层（全部基于现有消息结构推导，不建数据库、不引向量）：
 *
 *   永久保护层（never evict）
 *     - system（KV Cache 前缀，必须稳定）
 *     - 第一条 user（用户原始目标与约束，§P4.3 必须由程序独立保留）
 *
 *   当前工作层（keep）
 *     - 最近的 N 个消息单元（当前任务目标、正在处理对象、最近工具调用、当前错误、
 *       尚未解决的问题、有效文件版本、验证证据）
 *
 *   可退出层（evictable）
 *     - 更早的、已完成且可从事件日志/artifact 重新获得的非当前信息
 *       （被替代的文件旧版本、重复工具结果、已处理的大日志、不相关历史）
 *
 * 【为什么这样切】小上下文模型最缺的不是"少几个 token"，而是"把有限窗口给当前真正在做的
 *   事"。保留最近 N 个单元 + 永久保护，淘汰更早的，比"从最旧一刀切"更能保住任务连续性
 *   （最近改过的文件、最新的错误、未决问题都还在）。
 *
 * 【协议安全】只按"消息单元"（groupUnits 切出的不可分割组）淘汰，绝不拆 tool_call/tool_result 配对；
 *   淘汰发生在去重之前、最终校验之后，见 buildContext 流程。
 *
 * 【NRF-WO-006 §P6 信息价值治理】
 *   此前可退出层只按"时间最近"决定谁留谁走（最近 N 留、更早删），这是"时间裁剪"。
 *   问题：早期一条仍被后续依赖的关键结论（如"文件 X 的接口契约是 Y"）可能因"旧"被删，
 *   而最近一条价值不高的冗余输出却因"新"留下 → 有限窗口给了错误的信息。
 *   现在为每个可退出单元计算一个**确定性价值分**（只用现有结构化事实，不引 Embedding/向量/图）：
 *     - 含"未决/错误/正在处理"信号的 → 高价值（优先保留）
 *     - 重复出现（同内容哈希）/ 已被后续同文件新版本替代 / 已结算完成且可回读的 → 低价值（优先淘汰）
 *     - 越旧价值衰减（时间仍是最弱信号之一，但不再是唯一信号）
 *   planWorkingSet 额外返回 evictableOrdered：可退出单元按"低价值→高价值"排序，
 *   让兜底裁剪从"最低价值"开始删，而不是盲目从"最旧"删。
 *
 * @param {Array} messages  内部消息（已 toApiMessage 或原始，含 system 与否皆可）
 * @param {object} [opts]
 * @param {number} [opts.recentUnits=3]   当前工作层保留的最近单元数
 * @returns {{ keep: Array, evictable: Array, evictableOrdered: Array, protected: Array, protectedIdx: Set<number> }}
 *   keep/evictable 是单元索引分组（相对 messages 的单元序列）；evictableOrdered 按价值升序（先删的在前）
 */
export function planWorkingSet(messages, { recentUnits = 3 } = {}) {
  const units = groupUnits(messages);
  const n = units.length;
  const protectedIdx = new Set();
  const evictableIdx = new Set();
  const keepIdx = new Set();

  // 永久保护：system + **所有 user 消息**（NRF-WO-005 §P5.1）
  // 【为什么保护所有 user 而不只是第一条】用户在任务过程中追加/修改的约束
  //   （"等等，还要考虑 X"、"改用 Y 方案"）同样是必须保留的受保护信息。
  //   只保护第一条 user 会让后续约束在长任务中被淘汰 → 模型丢失用户真实意图。
  //   用户原始目标与约束由程序独立保留（§P6.3），不依赖模型摘要。
  for (let i = 0; i < n; i++) {
    const head = units[i].messages[0];
    if (head?.role === 'system') protectedIdx.add(i);
    if (head?.role === 'user') protectedIdx.add(i);
  }

  // 当前工作层：最近 recentUnits 个**非保护**单元（从新往旧数，跳过保护单元不占名额）
  let picked = 0;
  for (let i = n - 1; i >= 0 && picked < recentUnits; i--) {
    if (protectedIdx.has(i)) continue; // 保护单元不算"最近工作"名额
    keepIdx.add(i);
    picked += 1;
  }

  // 可退出层：既非保护、也不在最近工作层 的更早单元
  for (let i = 0; i < n; i++) {
    if (!protectedIdx.has(i) && !keepIdx.has(i)) evictableIdx.add(i);
  }

  // ── §P6 信息价值治理：给每个可退出单元算确定性价值分（低→高），供裁剪按价值优先 ──
  // 只用现有结构化事实（role/content/tool_call_id/是否重复/位置），不引任何外部能力。
  // 返回的分数只用于"排序谁先被淘汰"，不改变 P/K/E 的 token 总量（预算恒等式不变）。
  const contentHashes = new Map(); // contentHash → 出现次数（重复 = 低价值）
  const shortHash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
  for (const u of units) {
    for (const m of u.messages) {
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 0) {
        const h = shortHash(m.content);
        contentHashes.set(h, (contentHashes.get(h) ?? 0) + 1);
      }
    }
  }

  function valueScore(unitIdx) {
    const u = units[unitIdx];
    let score = 0;
    const head = u.messages[0];
    // ① 时间衰减：越旧基础分越低（最弱信号，仅作 tie-break 之一）
    score += (unitIdx / n) * 2; // 0..2，越新越高
    // ② 未决/错误信号 → 高价值（这些是"当前仍在处理的问题"，不应优先丢）
    for (const m of u.messages) {
      const c = typeof m.content === 'string' ? m.content : '';
      if (/错误|失败|报错|Exception|Error|Traceback|FAILED|⚠|尚未|未完成|待办|TODO|未决|无法/i.test(c)) {
        score += 6;
        break;
      }
    }
    // ③ 工具结果重复（同内容多次出现）→ 低价值（保留第一份即可）
    let dup = false;
    for (const m of u.messages) {
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 0) {
        if ((contentHashes.get(shortHash(m.content)) ?? 0) > 1) { dup = true; break; }
      }
    }
    if (dup) score -= 5;
    // ④ 纯工具结果（无 assistant 文本推理）→ 信息密度相对低，略降
    const hasAssistantText = u.messages.some((m) => m.role === 'assistant' && (m.content ?? '').length > 0);
    if (!hasAssistantText && u.messages.every((m) => m.role === 'tool')) score -= 2;
    // ⑤ 摘要标记（派生信息）→ 价值低于原始事实
    if (head && head.__summary) score -= 3;
    return score;
  }

  // 可退出单元按价值升序（低价值在前 = 优先淘汰）
  const evictableIdxArr = [...evictableIdx].sort((a, b) => valueScore(a) - valueScore(b));
  const evictableOrdered = evictableIdxArr.map((i) => units[i].messages);

  const pick = (set) => units.map((u, i) => (set.has(i) ? u.messages : null)).filter(Boolean).flat();
  // 永久保护单元单独返回（调用方负责把它们放回最终消息，且永不淘汰）
  return { keep: pick(keepIdx), evictable: pick(evictableIdx), evictableOrdered, evictOrder: evictableIdxArr, protected: pick(protectedIdx), protectedIdx };
}

/**
 * 上下文协议完整性检查 —— NRF-WO-005 §P1.3（在 §P4.7 基础上重构为"轮次 + 待结算调用"模型）。
 *
 * 在**发送模型请求之前**校验，避免把会让后端 400 的结构性非法请求抛给后端反复报错。
 * 校验对象是"本次要发送的消息序列"里的 tool_call / tool_result **成对完整性**，
 * 以**实际工具调用轮次**与**待结算调用（pending）**为基础，而不是仅靠两个全局 Set。
 *
 * 逐条覆盖 §P1.3 列出的边界：
 *   1) 同一 assistant 消息内重复 ID          → 报错（同一轮声明两个同名 id 是模型畸形输出）。
 *   2) 跨已完成工具轮次重复 ID               → 放行（按后端兼容性：旧轮次已结算，其 id 重复
 *                                              属"模型重复行为"，交由无进展检测处理，见 T11 教训）。
 *   3) 工具结果出现在其声明之前（乱序）      → 报错（孤儿结果，后端 400）。
 *   4) 工具结果重复提交（同一 call 两个结果）→ 报错（协议不允许一个 call 多个 result）。
 *   5) 未完成工具调用（声明了却无结果）      → 报错（悬空 call，OpenAI 要求成对）。
 *   6) 孤儿工具结果（指向不存在的 call）     → 报错。
 *   7) 多工具调用部分缺失结果               → 报错（任一 call 无结果即非法）。
 *   8) 工具调用轮次被上下文裁剪破坏          → 由"成对"校验自然覆盖（裁掉结果即孤儿/悬空）。
 *
 * 【内部身份独立性】本检查只读取消息里的 tool_call_id 做结构校验；**持久化/工具执行身份/恢复
 *   判断/副作用保护/无进展检测** 一律使用灵羽自己的事件 id（storage/session 的事件序列），
 *   从不以模型返回的 tool_call_id 为内部主键。因此模型重复/畸形 id 不会污染内部状态。
 *
 * 【错误分类】协议非法抛 PROTOCOL_INVALID（contracts.ErrorCode），**不再**误报为
 *   CONTEXT_OVERFLOW（预算溢出）——两者根因不同，修复路径不同（§P1.3 末段）。
 *
 * @param {Array} messages  将要发送给模型的消息序列（含 system 与否皆可）
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function assertContextProtocol(messages) {
  const problems = [];
  const validRoles = new Set(['system', 'user', 'assistant', 'tool']);

  // 以"轮次 + 待结算调用"为基础（§P1.3）：
  //   pending：当前**尚未结算**的声明 id -> { msgIdx, resultsSeen }。
  //     一个 id 重新被声明（跨轮次重复）时，重置 resultsSeen=0 —— 因为那是"新一轮"，
  //     它的新结果不应被判为上一轮的"重复提交"。
  //   everDeclared：全程出现过的所有 id（含历史轮次），用于判"孤儿结果"。
  // 这样：
  //   - 同一轮内同一 call 两条结果 → 第二条 resultsSeen 已=1 → "重复提交"（边界4）。
  //   - 跨轮次同一 id 第二次（新声明+新结果）→ 重置后 resultsSeen=0 → 合法（边界2）。
  //   - 结果指向从未声明的 id → 孤儿（边界3/6）。
  //   - 序列末尾仍在 pending 的 call → 悬空（边界5/7）。
  const pending = new Map();
  const everDeclared = new Set();

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!validRoles.has(m.role)) { problems.push(`位置${i}: 非法角色 ${m.role}`); continue; }

    if (m.role === 'assistant') {
      if (Array.isArray(m.tool_calls)) {
        const seenThisMsg = new Set();
        for (const tc of m.tool_calls) {
          if (!tc?.id) { problems.push(`位置${i}: tool_call 缺 id`); continue; }
          if (seenThisMsg.has(tc.id)) problems.push(`位置${i}: 同一消息内 tool_call id 重复 ${tc.id}`);
          seenThisMsg.add(tc.id);
          everDeclared.add(tc.id);
          // 新声明进入 pending，重置结算计数（跨轮次重复 = 新一轮，合法）
          pending.set(tc.id, { msgIdx: i, resultsSeen: 0 });
        }
      }
    }

    if (m.role === 'tool') {
      if (!m.tool_call_id) { problems.push(`位置${i}: tool 结果缺 tool_call_id`); continue; }
      const id = m.tool_call_id;
      if (!everDeclared.has(id)) {
        problems.push(`位置${i}: tool 结果 ${id} 没有对应的 tool_call（孤儿/乱序）`);
        continue;
      }
      const p = pending.get(id);
      if (!p) {
        // 该 id 声明过但本轮已结算完毕，又来一条结果 → 重复提交（边界4）
        problems.push(`位置${i}: tool_call ${id} 出现重复工具结果`);
        continue;
      }
      if (p.resultsSeen >= 1) {
        problems.push(`位置${i}: tool_call ${id} 出现重复工具结果`);
        continue;
      }
      p.resultsSeen += 1;
      pending.delete(id); // 本轮该 call 已结算
    }
  }

  // 悬空：序列末尾仍声明了却无结果的 call（边界5/7）
  for (const [id, loc] of pending) {
    problems.push(`位置${loc.msgIdx}: tool_call ${id} 缺少 tool 结果（悬空）`);
  }

  return { ok: problems.length === 0, problems };
}

/**
 * 消除"可证明重复"的工具结果（WO-002 P4.5）。
 * 【何时安全】仅当内容完全一致（sha256 相同）且**更早一份仍在本次上下文里**时，才可折叠。
 *   因为裁剪先于折叠执行，所以被保留的第一份一定还在，引用不会指向已消失的内容。
 * 【协议安全】保留 tool_call_id 与消息顺序，只缩短 content —— 不破坏 call/result 配对。
 * 【不做的事】不判断"路径相同所以内容过时"（那是猜测，不是证明）。
 * @returns {{ messages: Array, savedChars: number, collapsed: number }}
 */
function dedupeToolResults(messages) {
  const seen = new Map();
  let savedChars = 0;
  let collapsed = 0;
  const out = messages.map((m) => {
    if (m.role !== 'tool' || typeof m.content !== 'string' || m.content.length < DEDUPE_MIN_CHARS) return m;
    const h = crypto.createHash('sha256').update(m.content).digest('hex');
    if (seen.has(h)) {
      savedChars += m.content.length;
      collapsed += 1;
      return {
        ...m,
        content: `[与本次上下文中更早的同一次读取结果完全相同，已省略 ${m.content.length} 字符；` +
          `需要重看请用同一个 tool 重新读取并指定范围]`,
      };
    }
    seen.set(h, true);
    return m;
  });
  return { messages: out, savedChars, collapsed };
}

/**
 * @param {object} o
 * @param {string} o.systemPrompt            系统提示（必须稳定）
 * @param {Array}  o.toolDefs                registry.list() 结果
 * @param {string} o.goal                    用户原始目标（受保护）
 * @param {Array}  o.messages                历史消息（含 tool 轮次）
 * @param {number} o.contextWindow
 * @param {number} [o.maxOutputTokens]
 * @param {object} [o.options]
 * @param {boolean} [o.options.workingSet=true]   启用活跃工作集（§P4）；false 回退到旧 planTrim
 * @param {number}  [o.options.recentUnits=3]     当前工作层保留的最近单元数
 * @param {object} [o.options.compaction=null]   语义压缩器 { summarize(messages,goal)->string, budgetTokens }（§P5）
 * @returns {{ messages: Array, budget: object, trimmed: boolean, protocol: {ok,problems} }}
 */
export async function buildContext({
  systemPrompt,
  toolDefs = [],
  goal,
  messages = [],
  contextWindow,
  maxOutputTokens,
  options = {},
}) {
  const { workingSet = true, recentUnits = 3, compaction = null } = options;

  const sysTok = estimateText(systemPrompt).tokens;
  const toolsTok = estimateTools(
    toolDefs.map((d) => ({ type: 'function', function: { name: d.name, description: d.description, parameters: d.parameters } })),
  );
  const goalTok = estimateText(goal).tokens;

  // 历史里可能已含 goal（作为第一条 user），这里只要保证它不被裁掉
  const historyTok = estimateMessages(messages);

  const budget0 = computeBudget({
    window: contextWindow,
    systemTokens: sysTok,
    toolsTokens: toolsTok,
    goalTokens: goalTok,
    historyTokens: historyTok,
    maxOutputTokens,
  });

  let kept = messages;
  let trimmed = false;
  let droppedUnits = 0;
  let droppedTokens = 0;
  let evictMode = null;        // 'working-set' | 'trim' | 'compaction' | null
  let summaryApplied = false;  // 是否真的用上了语义摘要

  if (!budget0.fits) {
    if (workingSet) {
      // ── 第一/三级：活跃工作集淘汰（§P4.3）——保留永久保护 + 最近工作层，淘汰更早的可退出信息 ──
      const ws = planWorkingSet(messages, { recentUnits });
      const evictTok = estimateMessages(ws.evictable);
      const neededTrim = historyTok - budget0.historyBudget; // 至少要去掉这么多 token
      if (evictTok >= neededTrim) {
        // 只淘汰"可退出层"就够 → 永久保护 + 最近工作层全部保留
        kept = [...ws.protected, ...ws.keep];
        trimmed = ws.evictable.length > 0;
        evictMode = 'working-set';
        droppedUnits = ws.evictable.length;
        droppedTokens = evictTok;
      } else {
        // 可退出层不够 → 在工作集基础上进一步裁剪。
        // 【NRF-WO-006 §P6】按"信息价值"优先淘汰（低价值先删），而非盲目从最旧删：
        // 用 planValueTrim + ws.evictOrder（价值升序），保住高价值的未决/关键结论，
        // 优先丢弃重复/已结算/低信息密度的旧工具输出。预算恒等式不变。
        const trimmed2 = planValueTrim({
          messages,
          historyBudget: budget0.historyBudget,
          evictOrder: ws.evictOrder,
        });
        kept = trimmed2.messages;
        trimmed = trimmed2.dropped > 0;
        droppedUnits = trimmed2.dropped;
        droppedTokens = trimmed2.droppedTokens;
        evictMode = 'trim';
      }
      if (estimateMessages(kept) > budget0.historyBudget) {
        // 工作集 + 兜底裁剪后仍超预算 → 进入语义压缩（§P5）
        evictMode = 'compaction';
      }
    } else {
      // 对照组 A：旧行为，纯 planTrim
      const trim = planTrim({ messages, historyBudget: budget0.historyBudget });
      kept = trim.messages;
      trimmed = trim.dropped > 0;
      droppedUnits = trim.dropped;
      droppedTokens = trim.droppedTokens;
      evictMode = 'trim';
    }

    // ── 第五级：必要语义压缩（§P5.3）——仅当前述方式仍无法满足预算时才调用模型 ──
    if (evictMode === 'compaction' && compaction?.summarize) {
      try {
        // 【NRF-WO-006 §P5 核心修复】summarize 是异步的（复用当前模型非流式请求生成摘要），
        // 此前 buildContext 是同步函数，未 await 导致 summary 是 Promise，
        // `typeof summary === 'string'` 恒为 false → 语义压缩整段成为死代码、从不生效。
        // 现在 buildContext 改为 async 并 await summarize，压缩真正参与。
        const summary = await compaction.summarize(messages, goal);
        if (typeof summary === 'string' && summary.trim()) {
          // 摘要作为一条 user 消息插入（带标记，表明是派生信息而非原始事实）
          const summaryMsg = {
            role: 'user',
            content: `[历史连续性摘要 · 派生信息，原始记录仍在事件日志可回读]\n${summary.trim()}`,
            __summary: true,
          };
          // 重新规划：永久保护 + 最近工作层 + 摘要
          const ws = planWorkingSet(messages, { recentUnits });
          kept = [...ws.protected, ...ws.keep, summaryMsg];
          summaryApplied = true;
          if (estimateMessages(kept) <= budget0.historyBudget) {
            evictMode = 'compaction';
          } else {
            // 摘要后仍超 → 在摘要基础上再 planTrim 兜底
            const trimmed3 = planTrim({ messages: kept, historyBudget: budget0.historyBudget });
            kept = trimmed3.messages;
            if (trimmed3.overflow) {
              throw new FeatherError(
                ErrorCode.CONTEXT_OVERFLOW,
                '语义压缩后仍无法在预算内构建请求。',
                { window: contextWindow, afterSummary: estimateMessages(kept), historyBudget: budget0.historyBudget },
              );
            }
          }
        }
      } catch (e) {
        // 压缩失败：保留原始记录，不用不完整摘要覆盖（§P5.5）。回退到兜底裁剪。
        if (!(e instanceof FeatherError && e.code === ErrorCode.CONTEXT_OVERFLOW)) {
          const trimmedFb = planTrim({ messages, historyBudget: budget0.historyBudget });
          kept = trimmedFb.messages;
          droppedUnits = trimmedFb.dropped;
          droppedTokens = trimmedFb.droppedTokens;
          if (trimmedFb.overflow) {
            throw new FeatherError(
              ErrorCode.CONTEXT_OVERFLOW,
              '无法在上下文预算内构建请求：裁剪与压缩均不足。',
              { window: contextWindow, historyBudget: budget0.historyBudget },
            );
          }
        }
      }
    } else if (evictMode === 'compaction' && !compaction?.summarize) {
      // 未启用压缩器但确定性手段不足 → 直接溢出失败（不静默丢关键信息）
      throw new FeatherError(
        ErrorCode.CONTEXT_OVERFLOW,
        '无法在上下文预算内构建请求：即使裁剪历史仍超出窗口。',
        { window: contextWindow, system: sysTok, tools: toolsTok, goal: goalTok, outputReserve: budget0.outputReserve, safety: budget0.safety, historyBudget: budget0.historyBudget },
      );
    }
  }

  // 裁剪之后再折叠重复：保证"被保留的第一份"一定还在上下文里，不会指向已裁掉的内容
  const deduped = dedupeToolResults(kept);
  const finalMessages = [{ role: 'system', content: systemPrompt }, ...deduped.messages];

  // ── 发送前协议完整性检查（§P1.3）──
  // 协议非法与"预算溢出"是两类不同根因：协议问题用 PROTOCOL_INVALID，预算问题才用 CONTEXT_OVERFLOW。
  const protocol = assertContextProtocol(finalMessages);
  if (!protocol.ok) {
    throw new FeatherError(
      ErrorCode.PROTOCOL_INVALID,
      `上下文协议不完整：${protocol.problems.slice(0, 3).join('；')}`,
      { problems: protocol.problems },
    );
  }

  const finalTok = estimateMessages(finalMessages);

  // ── NRF-WO-006 §P5.6 发送前最终预算校验（不可省略）──
  // 经历"工作集淘汰→兜底裁剪→语义压缩→重复折叠"全部手段后，最终请求**必须**
  // 真实落在窗口预算内才允许发送。若仍超（例如受保护的关键信息本身就超窗口），
  // 宁可显式报 CONTEXT_OVERFLOW（"上下文容量不足"），也不得把一个注定超窗的请求
  // 交给后端、更不得为凑齐请求而牺牲用户原始目标。
  // 注：finalTok 已含 system+history，对照 window 做最终闸门（比 historyBudget 更严格，
  //     因为 outputReserve/safety 已由 computeBudget 计入 historyBudget，这里再留一层）。
  if (finalTok > contextWindow) {
    throw new FeatherError(
      ErrorCode.CONTEXT_OVERFLOW,
      `最终请求超出上下文窗口：final=${finalTok} > window=${contextWindow}（工作集/裁剪/压缩后仍无法容纳，关键信息本身超限）。`,
      { window: contextWindow, finalTotal: finalTok, historyBudget: budget0.historyBudget, evictMode, summaryApplied },
    );
  }

  return {
    messages: finalMessages,
    trimmed,
    protocol,
    budget: {
      ...budget0,
      history: estimateMessages(deduped.messages),
      finalTotal: finalTok,
      droppedUnits,
      droppedTokens,
      trimmed,
      evictMode,                 // 证据：本轮实际用了哪种淘汰/压缩策略
      summaryApplied,            // 证据：是否真正用上了语义摘要
      // 重复治理证据（P4.5）：折叠了几条、省了多少字符与 token
      dedupedMessages: deduped.collapsed,
      dedupSavedChars: deduped.savedChars,
      dedupSavedTokens: Math.ceil(deduped.savedChars / CHARS_PER_TOKEN),
      // 明确标注：以上 token 全部是本端估算，不是后端实测（不得混用）
      tokenSource: TokenSource.ESTIMATED,
    },
  };
}
