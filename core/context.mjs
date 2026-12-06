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
import { estimateMessages, estimateText, estimateTools, computeBudget, planTrim, groupUnits, CHARS_PER_TOKEN } from './budget.mjs';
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
 * @param {Array} messages  内部消息（已 toApiMessage 或原始，含 system 与否皆可）
 * @param {object} [opts]
 * @param {number} [opts.recentUnits=3]   当前工作层保留的最近单元数
 * @returns {{ keep: Array, evictable: Array, protectedIdx: Set<number> }}
 *   keep/evictable 是单元索引分组（相对 messages 的单元序列）
 */
export function planWorkingSet(messages, { recentUnits = 3 } = {}) {
  const units = groupUnits(messages);
  const n = units.length;
  const protectedIdx = new Set();
  const evictableIdx = new Set();
  const keepIdx = new Set();

  // 永久保护：system + 第一条 user
  let firstUserSeen = false;
  for (let i = 0; i < n; i++) {
    const head = units[i].messages[0];
    if (head?.role === 'system') protectedIdx.add(i);
    if (!firstUserSeen && head?.role === 'user') { protectedIdx.add(i); firstUserSeen = true; }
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

  const pick = (set) => units.map((u, i) => (set.has(i) ? u.messages : null)).filter(Boolean).flat();
  // 永久保护单元单独返回（调用方负责把它们放回最终消息，且永不淘汰）
  return { keep: pick(keepIdx), evictable: pick(evictableIdx), protected: pick(protectedIdx), protectedIdx };
}

/**
 * 上下文协议完整性检查 —— NRF-WO-004 §P4.7。
 * 在**发送模型请求之前**校验，避免把非法请求抛给后端反复报错：
 *   - 角色合法（system/user/assistant/tool）
 *   - 每个 tool 结果的 tool_call_id 都指向一个**已出现的** tool_call（无孤儿结果）
 *   - 每个**尚未解决**的 tool_call（声明了但没有紧跟结果）必须有结果（call/result 成对）
 *
 * 【关键边界 · 教训】这里**不**校验"全局 tool_call id 唯一"，也**不**把"旧 step 已处理的
 *   重复 tool_call id"当致命错误。原因（T11 实测教训）：
 *   - 模型卡住时可能跨 step 重复输出**同一个 tool_call id**（模拟/真实都可能）。
 *   - 旧 step 的 tool_call 已回填了 tool 结果，它们的历史 id 重复属于"模型重复行为"，
 *     应由**无进展检测**（同签名+同结果 N 次）处理，而不是让协议检查抢先抛错、把任务
 *     误判为 CONTEXT_OVERFLOW 提前终止。
 *   - 协议检查只防"会让后端 400 的结构性非法"：孤儿 tool 结果、悬空未解决 tool_call。
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function assertContextProtocol(messages) {
  const problems = [];
  const validRoles = new Set(['system', 'user', 'assistant', 'tool']);
  const declaredIds = new Set();          // 所有已声明的 tool_call id（含历史）
  const unresolved = new Map();          // id -> 声明位置（尚无结果）
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!validRoles.has(m.role)) {
      problems.push(`位置${i}: 非法角色 ${m.role}`);
      continue;
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (!tc?.id) { problems.push(`位置${i}: tool_call 缺 id`); continue; }
        declaredIds.add(tc.id);
        unresolved.set(tc.id, i);          // 先记为未解决，遇到结果再移除
      }
    }
    if (m.role === 'tool') {
      if (!m.tool_call_id) problems.push(`位置${i}: tool 结果缺 tool_call_id`);
      else {
        // 孤儿结果：结果指向一个从未声明过的 tool_call → 后端会 400
        if (!declaredIds.has(m.tool_call_id)) {
          // 注意：declaredIds 此刻只含"之前"声明的；当前这条 tool 若紧跟在声明它之后则已加入。
          // 为稳妥：若后面还有同 id 声明也不合法，但简化为"当前未见声明"即标记。
          problems.push(`位置${i}: tool 结果 ${m.tool_call_id} 没有对应的 tool_call`);
        } else {
          unresolved.delete(m.tool_call_id); // 该 call 已解决
        }
      }
    }
  }
  // 悬空 tool_call：声明了但从未有结果（OpenAI 要求成对）
  for (const [id, idx] of unresolved) {
    problems.push(`位置${idx}: tool_call ${id} 缺少 tool 结果`);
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
export function buildContext({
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
        // 可退出层不够 → 在工作集基础上进一步从"最旧非保护"单元继续裁（复用 planTrim 兜底）
        const trimmed2 = planTrim({ messages, historyBudget: budget0.historyBudget });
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
        const summary = compaction.summarize(messages, goal);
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

  // ── 发送前协议完整性检查（§P4.7）──
  const protocol = assertContextProtocol(finalMessages);
  if (!protocol.ok) {
    // 协议非法时宁可明确失败，也不让后端反复报错
    throw new FeatherError(
      ErrorCode.CONTEXT_OVERFLOW,
      `上下文协议不完整：${protocol.problems.slice(0, 3).join('；')}`,
      { problems: protocol.problems },
    );
  }

  const finalTok = estimateMessages(finalMessages);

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
