/**
 * 【做什么】Context Builder：把系统指令、工具定义、用户目标、历史消息组装成一次合法的模型请求。
 * 【为什么存在】P6.1 明确禁止 Agent Loop 自己拼历史字符串。上下文必须由单一模块统一构建并可审计。
 * 【如何实现】
 * - 计算动态预算 → 规划裁剪 → 组装 messages。
 * - 裁剪时保护 system 与用户原始目标，绝不拆 tool_call/tool_result 配对。
 * - 输出 budget 报告（各分量 token 与是否溢出），供事件日志与性能基线使用。
 * 【与谁关联】被 core/loop 每次模型调用前调用；依赖 core/budget。
 * 【不可破坏的约定】
 * - 每次真实模型请求都必须经过这里（不得绕过）。
 * - 无法在预算内构建时必须抛 CONTEXT_OVERFLOW，不得静默丢弃关键信息。
 * - system 提示词必须逐字节稳定（KV Cache 前缀复用依赖此点）。
 */

import crypto from 'node:crypto';
import { estimateMessages, estimateText, estimateTools, computeBudget, planTrim, planValueTrim, groupUnits, CHARS_PER_TOKEN } from './budget.mjs';
import { FeatherError, ErrorCode, TokenSource } from './contracts.mjs';

const DEDUPE_MIN_CHARS = 200; // 小于这个长度的重复不值得替换（标记本身也要占位置）

/**
 * 活跃工作集（Active Working Set） §P4。
 *
 * 对"模型本次能看到什么"做主动管理，而不是简单地从最旧开始删历史。
 * 信息分三层（全部基于现有消息结构推导，不建数据库、不引向量）：
 *
 * 永久保护层（never evict）
 * - system（KV Cache 前缀，必须稳定）
 * - 第一条 user（用户原始目标与约束，§P4.3 必须由程序独立保留）
 *
 * 当前工作层（keep）
 * - 最近的 N 个消息单元（当前任务目标、正在处理对象、最近工具调用、当前错误、
 * 尚未解决的问题、有效文件版本、验证证据）
 *
 * 可退出层（evictable）
 * - 更早的、已完成且可从事件日志/artifact 重新获得的非当前信息
 * （被替代的文件旧版本、重复工具结果、已处理的大日志、不相关历史）
 *
 * 【为什么这样切】小上下文模型最缺的不是"少几个 token"，而是"把有限窗口给当前真正在做的
 * 事"。保留最近 N 个单元 + 永久保护，淘汰更早的，比"从最旧一刀切"更能保住任务连续性
 * （最近改过的文件、最新的错误、未决问题都还在）。
 *
 * 【协议安全】只按"消息单元"（groupUnits 切出的不可分割组）淘汰，绝不拆 tool_call/tool_result 配对；
 * 淘汰发生在去重之前、最终校验之后，见 buildContext 流程。
 *
 * 【 §P6 信息价值治理】
 * 此前可退出层只按"时间最近"决定谁留谁走（最近 N 留、更早删），这是"时间裁剪"。
 * 问题：早期一条仍被后续依赖的关键结论（如"文件 X 的接口契约是 Y"）可能因"旧"被删，
 * 而最近一条价值不高的冗余输出却因"新"留下 → 有限窗口给了错误的信息。
 * 现在为每个可退出单元计算一个**确定性价值分**（只用现有结构化事实，不引 Embedding/向量/图）：
 * - 含"未决/错误/正在处理"信号的 → 高价值（优先保留）
 * - 重复出现（同内容哈希）/ 已被后续同文件新版本替代 / 已结算完成且可回读的 → 低价值（优先淘汰）
 * - 越旧价值衰减（时间仍是最弱信号之一，但不再是唯一信号）
 * planWorkingSet 额外返回 evictableOrdered：可退出单元按"低价值→高价值"排序，
 * 让兜底裁剪从"最低价值"开始删，而不是盲目从"最旧"删。
 *
 * @param {Array} messages 内部消息（已 toApiMessage 或原始，含 system 与否皆可）
 * @param {object} [opts]
 * @param {number} [opts.recentUnits=3] 当前工作层保留的最近单元数
 * @returns {{ keep: Array, evictable: Array, evictableOrdered: Array, protected: Array, protectedIdx: Set<number> }}
 * keep/evictable 是单元索引分组（相对 messages 的单元序列）；evictableOrdered 按价值升序（先删的在前）
 */
export function planWorkingSet(messages, { recentUnits = 3, activeTaskId = null } = {}) {
  const units = groupUnits(messages);
  const n = units.length;
  const protectedIdx = new Set();
  const evictableIdx = new Set();
  const keepIdx = new Set();

 // 保护策略（§NRF-WO-025 长会话上下文治理）：
 // system 永远保护。
 // user 消息：
 //   - 若提供 activeTaskId（当前活跃任务）：只保护该任务的 user 消息（目标+追加约束），
 //     已结束旧任务的 user 消息降级为可换出历史（仍可经事件日志/换出清单回读）。
 //     这避免长会话多任务时所有历史 user 消息被永久保护 → 32K 窗口溢出（L02 253 次 CONTEXT_OVERFLOW 根因）。
 //   - 若未提供 activeTaskId（单任务/旧行为）：保护所有 user 消息（与旧版一致，不破坏单任务约束保留）。
 // 【不破坏原意】当前任务的约束仍完整保护；旧任务历史不删除（在 messages 数组与事件日志中保留），
 //   只是从"活跃工作集"降级，按需可回读。
  for (let i = 0; i < n; i++) {
    const head = units[i].messages[0];
    if (head?.role === 'system') { protectedIdx.add(i); continue; }
    if (head?.role === 'user') {
      if (activeTaskId == null) {
        protectedIdx.add(i); // 旧行为：保护所有 user
      } else if (head.taskId === activeTaskId || head.taskId == null) {
        protectedIdx.add(i); // 当前任务 user 或无标记的 user（兼容历史消息）
      }
      // 已结束旧任务的 user（taskId 不同）→ 不保护，可换出
    }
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

 //  §P6 信息价值治理：给每个可退出单元算确定性价值分（低→高），供裁剪按价值优先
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
 * 上下文协议完整性检查 §P1.3（在 §P4.7 基础上重构为"轮次 + 待结算调用"模型）。
 *
 * 在**发送模型请求之前**校验，避免把会让后端 400 的结构性非法请求抛给后端反复报错。
 * 校验对象是"本次要发送的消息序列"里的 tool_call / tool_result **成对完整性**，
 * 以**实际工具调用轮次**与**待结算调用（pending）**为基础，而不是仅靠两个全局 Set。
 *
 * 逐条覆盖 §P1.3 列出的边界：
 * 1) 同一 assistant 消息内重复 ID → 报错（同一轮声明两个同名 id 是模型畸形输出）。
 * 2) 跨已完成工具轮次重复 ID → 放行（按后端兼容性：旧轮次已结算，其 id 重复
 * 属"模型重复行为"，交由无进展检测处理，见 T11 教训）。
 * 3) 工具结果出现在其声明之前（乱序） → 报错（孤儿结果，后端 400）。
 * 4) 工具结果重复提交（同一 call 两个结果）→ 报错（协议不允许一个 call 多个 result）。
 * 5) 未完成工具调用（声明了却无结果） → 报错（悬空 call，OpenAI 要求成对）。
 * 6) 孤儿工具结果（指向不存在的 call） → 报错。
 * 7) 多工具调用部分缺失结果 → 报错（任一 call 无结果即非法）。
 * 8) 工具调用轮次被上下文裁剪破坏 → 由"成对"校验自然覆盖（裁掉结果即孤儿/悬空）。
 *
 * 【内部身份独立性】本检查只读取消息里的 tool_call_id 做结构校验；**持久化/工具执行身份/恢复
 * 判断/副作用保护/无进展检测** 一律使用灵羽自己的事件 id（storage/session 的事件序列），
 * 从不以模型返回的 tool_call_id 为内部主键。因此模型重复/畸形 id 不会污染内部状态。
 *
 * 【错误分类】协议非法抛 PROTOCOL_INVALID（contracts.ErrorCode），**不再**误报为
 * CONTEXT_OVERFLOW（预算溢出）——两者根因不同，修复路径不同（§P1.3 末段）。
 *
 * @param {Array} messages 将要发送给模型的消息序列（含 system 与否皆可）
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function assertContextProtocol(messages) {
  const problems = [];
  const validRoles = new Set(['system', 'user', 'assistant', 'tool']);

 // 以"轮次 + 待结算调用"为基础（§P1.3）：
 // pending：当前**尚未结算**的声明 id -> { msgIdx, resultsSeen }。
 // 一个 id 重新被声明（跨轮次重复）时，重置 resultsSeen=0 —— 因为那是"新一轮"，
 // 它的新结果不应被判为上一轮的"重复提交"。
 // everDeclared：全程出现过的所有 id（含历史轮次），用于判"孤儿结果"。
 // 这样：
 // - 同一轮内同一 call 两条结果 → 第二条 resultsSeen 已=1 → "重复提交"（边界4）。
 // - 跨轮次同一 id 第二次（新声明+新结果）→ 重置后 resultsSeen=0 → 合法（边界2）。
 // - 结果指向从未声明的 id → 孤儿（边界3/6）。
 // - 序列末尾仍在 pending 的 call → 悬空（边界5/7）。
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
 * 消除"可证明重复"的工具结果（ P4.5）。
 * 【何时安全】仅当内容完全一致（sha256 相同）且**更早一份仍在本次上下文里**时，才可折叠。
 * 因为裁剪先于折叠执行，所以被保留的第一份一定还在，引用不会指向已消失的内容。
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
 * §NRF-WO-013 换出清单（原生虚拟上下文的"页表"）。
 *
 * 【做什么】把被淘汰（换出）的工具轮次，压缩成一份极小的**确定性工作记录**，
 * 让模型仍知道"我在本次任务里读过哪些文件、改过哪些文件、跑过什么命令、结果如何"。
 *
 * 【为什么必须有】WO-013 实测（V01，4K/8K）暴露真实缺陷：`planWorkingSet`/`planValueTrim`
 * 是**破坏性**换出——工具结果从上下文直接消失且不留引用，模型因此失去"已完成什么"的记忆，
 * 只能把同一批文件重读一遍，再次被换出，形成无进展循环（8K 下模型在测试已全绿后仍重复
 * read_file/list_directory 直到纠偏预算耗尽）。这不是模型能力问题，是信息被换出后**没有页表**。
 *
 * 【与操作系统虚拟内存的对应】
 * - 物理内存 ↔ 模型活跃上下文窗口；
 * - 页面文件 ↔ 事件日志 + 工作区文件（原始事实永久在，可重读）；
 * - 换出 page-out ↔ 本模块的单元淘汰；
 * - 换入 page-in ↔ 模型按引用重新 read_file / execute_command 回读；
 * - **页表 = 本清单**：告诉模型"被移出了什么、用什么引用找回"。
 *
 * 【确定性，不调模型】只从既有消息结构提取（tool_calls 的 name/arguments、工具结果里的
 * 状态行/退出码/通过数），不做任何语义推断，不引入额外模型调用，不新增依赖。
 *
 * 【协议安全】只产出一条 `role:'user'` 的辅助消息，不改动任何原有 tool_call/tool_result 配对。
 *
 * 【为什么只保留最近 maxItems 项】换出清单本身也占 token。更早的项信息密度低且模型多半
 * 不会再需要；保留最近的、与当前工作直接相邻的记录，其余折叠为一行计数。
 *
 * 【为什么它是临时的】清单在每次 buildContext 内重建、只用于本次请求，不写回
 * session.messages —— 因此不会跨步累积，也不会被下一轮 planWorkingSet 当作"受保护 user 消息"。
 *
 * @param {Array} evictedMessages 被淘汰单元的原始消息（OpenAI 协议格式，含 tool_calls）
 * @param {{maxItems?: number}} [opts]
 * @returns {string} 换出清单文本；无有效条目时返回空串
 */
function buildEvictionManifest(evictedMessages, { maxItems = 20, allMessages = null } = {}) {
  if (!Array.isArray(evictedMessages) || evictedMessages.length === 0) return '';

  // 建立 tool_call_id → {name, args} 映射（同轮 assistant 声明的参数）
  const calls = new Map();
  for (const m of evictedMessages) {
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      const name = tc?.function?.name ?? tc?.name;
      let args = tc?.function?.arguments ?? tc?.arguments ?? {};
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { args = {}; }
      }
      if (tc?.id) calls.set(tc.id, { name, args: args ?? {} });
    }
  }

  const lines = [];
 // §NRF-WO-017 给每条记录附上可召回的引用（短ID）。
 // 【为什么必须有】WO-016 实现了 read_tool_output(call_id)，但清单里只写了路径——
 // 模型知道"读过 src/a.js"，却没有任何可用的 ID 去召回**当时那次读取的原始内容**；
 // 它只能重读当前文件（拿到的是改过之后的内容）。接口有了、接线没做，等于没生效。
 // 【为什么用短ID】完整 call_id 32 字符≈20 tokens，8 条就吃掉 160 tokens，小窗口装不下。
 // 取末 12 位 hex（碰撞概率可忽略），并在召回端做**唯一匹配**（多条命中则报歧义，Fail-Closed）。
  const shortId = (id) => (typeof id === 'string' && id.length > 12 ? id.slice(-12) : String(id ?? ''));
  for (const m of evictedMessages) {
    if (m.role === 'tool') {
      const meta = calls.get(m.tool_call_id) ?? {};
      const name = meta.name ?? 'tool';
      const args = meta.args ?? {};
      const c = typeof m.content === 'string' ? m.content : '';
      const ref = m.tool_call_id ? ` #${shortId(m.tool_call_id)}` : '';
      if (name === 'write_file' || name === 'edit_file') {
        // 保留"新建/覆盖 + 字节变化"——这是"是否真的改了文件"的直接证据
        const status = c.match(/状态：([^\n]+)/)?.[1]?.trim() ?? '';
        lines.push(`改 ${args.path ?? '?'}${status ? ` (${status})` : ''}${ref}`);
      } else if (name === 'read_file') {
        const range = c.match(/\[(\d+-\d+\/\d+)\]/)?.[1] ?? '';
        lines.push(`读 ${args.path ?? '?'}${range ? ` ${range}` : ''}${ref}`);
      } else if (name === 'execute_command') {
        // 命令 + 退出码是"验证是否通过"的关键证据；再附通过/失败计数更直观
        const exit = c.match(/退出码：([^\n]+)/)?.[1]?.trim() ?? '?';
        const cmd = String(args.command ?? '').replace(/\s+/g, ' ').slice(0, 46);
        const passLine = c.match(/(\d+ passed[^\n]*|\d+ failed[^\n]*)/)?.[1]?.trim() ?? '';
        lines.push(`跑「${cmd}」→ 退出码 ${exit}${passLine ? ` · ${passLine}` : ''}${ref}`);
      } else if (name === 'search_files') {
        lines.push(`搜 "${String(args.query ?? '').slice(0, 30)}"${ref}`);
      } else if (name === 'read_attachment') {
        lines.push(`读附件 ${String(args.attachment_id ?? args.path ?? '?').slice(0, 24)}${ref}`);
      }
      // list_directory 信息密度低（目录清单几乎总能重现），不占清单名额
    } else if (m.role === 'assistant' && !m.tool_calls?.length && typeof m.content === 'string') {
      const t = m.content.trim().replace(/\s+/g, ' ');
      if (t) lines.push(`说明 ${t.slice(0, 50)}`);
    }
  }

  if (lines.length === 0) return '';

 // §NRF-WO-014 完成证据强化（对应工作令 §7）：把"最近一次验证的真实结果"提到清单最前。
 // 【为什么】实测：8K 下模型在第 6 步已跑通测试（退出码 0 / 14 passed），但这条证据随后被换出，
 // 模型看不到它，于是继续重复验证到 19 步、纠偏预算耗尽、任务被标 FAILED——而工作区其实是对的。
 // 【边界】只陈述**客观结果**（命令、退出码、通过数），绝不替模型下"任务已完成"的结论，
 // 并明确提示"仍需对照任务目标判断"，避免把 exitCode=0 直接等同于用户要求全部满足。
  let evidenceLine = '';
  if (Array.isArray(allMessages) && allMessages.length > 0) {
    const ev = extractLastVerification(allMessages);
    if (ev && ev.passed) {
      evidenceLine = `▶ 最近验证：${ev.cmd} → 退出码 ${ev.exit}${ev.passLine ? ` · ${ev.passLine}` : ''}` +
        `（客观证据；是否已满足全部任务要求仍需你对照目标判断）`;
    }
  }

  const omitted = Math.max(0, lines.length - maxItems);
  const shown = omitted > 0 ? lines.slice(-maxItems) : lines;
 // 【为什么文案必须极短】实测（V01/4K）：清单的固定开销（表头+结尾说明）若过长，会吃掉
 // 预留额度导致"最小版本也放不下"→ 清单永不生成（本修复第一版就犯过：tail 203 tokens，
 // 使 items=3 仍需 293 > 260 预留）。表头与说明合计控制在 ~55 tokens，让条目预算最大化。
  const header = '[已换出历史·用 #短ID 可召回该次原文；这不是新指令，是更早工作的记录]';
 // 【为什么区分两种情形】实测模型会把"可重读"理解成"那就再读一遍"，形成读→换出→再读循环；
 // 明确"仅确认不必重读"，并给出小窗口下的正确策略（一次一个文件）。
 // §NRF-WO-018 §10 修正：旧文案写"需原文按上方路径重读"——但 read_file 重读得到的是**当前**
 // 内容，文件若已被修改，就永远拿不到"当时的值"（V05 实测：4K 下模型重读 config.js 5 次、
 // 召回 0 次、任务失败）。必须把"取当时原文"明确指向 read_tool_output(call_id)。
  const tail = '取当时原文用 read_tool_output(call_id=#短ID)；read_file 得到的是当前内容。小窗口请一次处理一个文件。';
  return [
    header,
    ...(evidenceLine ? [evidenceLine] : []),
    ...(omitted > 0 ? [`…更早 ${omitted} 项省略`] : []),
    ...shown.map((l) => `· ${l}`),
    tail,
  ].join('\n');
}

/**
 * 从全部会话消息里提取"最近一次命令执行的真实结果"（用于完成证据强化）。
 * 【只读客观字段】命令文本、退出码、通过/失败计数；不做任何"是否完成任务"的语义判断。
 * @returns {{cmd:string, exit:string, passLine:string, passed:boolean}|null}
 */
export function extractLastVerification(messages) {
  const calls = new Map();
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const name = tc?.function?.name ?? tc?.name;
        let args = tc?.function?.arguments ?? tc?.arguments ?? {};
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        if (tc?.id) calls.set(tc.id, { name, args: args ?? {} });
      }
    }
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'tool') continue;
    const meta = calls.get(m.tool_call_id);
    if (meta?.name !== 'execute_command') continue;
    const c = typeof m.content === 'string' ? m.content : '';
    const exit = c.match(/退出码：([^\n]+)/)?.[1]?.trim();
    if (!exit) continue;
    const passLine = c.match(/(\d+\s+passed[^\n]*)/)?.[1]?.trim() ?? '';

    // 失败计数：同时覆盖两种常见测试框架输出
    //   "11 passed, 0 failed"（自写脚本） 与  "# fail 0"（node --test）
    const failedN = (() => {
      const a = c.match(/(\d+)\s+failed/i);
      if (a) return Number(a[1]);
      const b = c.match(/#\s*fail\s+(\d+)/i);
      if (b) return Number(b[1]);
      return null;
    })();

    // 【§NRF-WO-020-A §8-E / §20-B §3.2】"通过"的判据必须同时满足四条，缺一不可：
    //
    //  ① 退出码 0；
    //  ② 命令本身是**测试/校验类**命令（不是 echo/cat/ls/printf/node -e 这类）；
    //  ③ 输出里出现**正向的通过计数**（N passed 或 # pass N，且 N > 0）；
    //  ④ 失败计数为 0 或不存在。
    //
    // 为什么必须加 ②③④ —— 这是三条真实误判路径（实测可复现）：
    //   · `echo "14 passed"`：输出含 passed、退出码 0 → 旧判据判定"验证通过"；
    //   · `cat build.log`：日志正文里躺着上一轮的 "14 passed" → 同样被判通过；
    //   · `node -e "console.log('4 passed')"`：打印一行字，也满足旧判据；
    //   · `node test/x.js` 输出 `0 passed, 0 failed`：一个用例都没跑，却因含 "0 passed" 被判通过。
    // 任何一条都会让"验证已通过，请收尾"的纠偏误触发，把尚未完成的任务草草结束
    // （§3.4 明确禁止）。工作令 §3.2 的要求是：**不能可靠识别时，宁可不判通过**，
    // 只保留客观命令执行记录，不进行收尾纠偏 —— 因此这里取保守方向。
    //
    // 【不是语义理解】`isTestCommand` 只做**命令名/参数层面的有限匹配**（test/spec/jest/…/--test），
    // 不读模型意图、不读输出语义。命令形如其它工具时一律不认定，宁可漏判。
    const cmdText = String(meta.args?.command ?? '');
    const isTestCommand = /(^|[\s;&|/\\])(test|tests|spec|jest|mocha|vitest|pytest|run-all|check|lint)([\s;&|/\\]|$)|--test\b/i
      .test(cmdText);

    const passCount = (() => {
      const a = c.match(/(\d+)\s+passed/i);
      if (a) return Number(a[1]);
      const b = c.match(/#\s*pass\s+(\d+)/i);
      if (b) return Number(b[1]);
      return null;
    })();

    // 【§NRF-WO-020-B §3.3 保守失效】该次验证之后若又发生了文件写入，这次通过结果
    // 就不再代表当前工作区状态：模型可能改了代码却没重新跑测试，而 Harness 无法
    // 确定"改的文件是否与测试相关"。此时按保守方向处理——不认定通过，只保留客观
    // 命令记录（§3.3 明确允许保守失效，且不删除原始历史证据）。
    const wroteAfter = messages.slice(i + 1).some((mm) => {
      if (!mm || mm.role !== 'assistant' || !Array.isArray(mm.tool_calls)) return false;
      return mm.tool_calls.some((tc) => {
        const n = tc?.function?.name ?? tc?.name;
        return n === 'write_file' || n === 'edit_file';
      });
    });

    const passed = exit === '0'
      && isTestCommand
      && passCount !== null
      && passCount > 0
      && (failedN === null || failedN === 0)
      && !wroteAfter;

    return {
      cmd: String(meta.args?.command ?? '').replace(/\s+/g, ' ').slice(0, 46),
      exit, passLine, passed,
      stale: wroteAfter, // 便于上层观测：这次验证为何未被采用
    };
  }
  return null;
}

/**
 * 在给定 token 额度内生成换出清单：条目从多到少试探，保证清单本身不挤爆窗口。
 * @param {Array} evictedMessages
 * @param {number} budgetTokens 可用 token 额度（裁剪时已预留）
 * @returns {string}
 */
function fitEvictionManifest(evictedMessages, budgetTokens, allMessages = null) {
  if (!Array.isArray(evictedMessages) || evictedMessages.length === 0) return '';
  for (let items = 20; items >= 3; items -= 3) {
    const text = buildEvictionManifest(evictedMessages, { maxItems: items, allMessages });
    if (!text) return '';
    if (estimateText(text).tokens <= budgetTokens) return text;
  }
  // 最小可用：3 项；仍超则宁可不要清单，也不把一个注定超窗的请求交给后端
  const minimal = buildEvictionManifest(evictedMessages, { maxItems: 3, allMessages });
  return minimal && estimateText(minimal).tokens <= budgetTokens ? minimal : '';
}

/**
 * @param {object} o
 * @param {string} o.systemPrompt 系统提示（必须稳定）
 * @param {Array} o.toolDefs registry.list 结果
 * @param {string} o.goal 用户原始目标（受保护）
 * @param {Array} o.messages 历史消息（含 tool 轮次）
 * @param {number} o.contextWindow
 * @param {number} [o.maxOutputTokens]
 * @param {object} [o.options]
 * @param {boolean} [o.options.workingSet=true] 启用活跃工作集（§P4）；false 回退到旧 planTrim
 * @param {number} [o.options.recentUnits=3] 当前工作层保留的最近单元数
 * @param {object} [o.options.compaction=null] 语义压缩器 { summarize(messages,goal)->string, budgetTokens }（§P5）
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
  const { workingSet = true, recentUnits = 3, compaction = null, activeTaskId = null } = options;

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
 // §NRF-WO-013：被换出的原始消息（用于生成"换出清单"）= 虚拟内存的页表材料
  let evictedForManifest = [];

 // §NRF-WO-014 换出清单额度改为**按窗口比例**，而非固定 260。
 // 【为什么】4K 实测：7 个文件的骨架结果（约 980 tokens）刚好被固定的 260 预留挤到
 // 可用预算之外（1169-260=909），导致"读到了却被立刻换出"。预留应随窗口缩放：
 // 小窗口留小额度（保清单可用又不吃掉工作集），大窗口最多 260。
  const MANIFEST_RESERVE_TOKENS = Math.min(
    260,
    Math.max(140, Math.floor((budget0?.historyBudget ?? 0) * 0.12)),
  );

  if (!budget0.fits) {
    // 有淘汰可能时，把清单额度从历史预算中先扣出
    const effHistoryBudget = Math.max(0, budget0.historyBudget - MANIFEST_RESERVE_TOKENS);
    if (workingSet) {
 //  第一/三级：活跃工作集淘汰（§P4.3）——保留永久保护 + 最近工作层，淘汰更早的可退出信息
      const ws = planWorkingSet(messages, { recentUnits, activeTaskId });
      const evictTok = estimateMessages(ws.evictable);
      const neededTrim = historyTok - effHistoryBudget; // 至少要去掉这么多 token
      if (evictTok >= neededTrim) {
 // 只淘汰"可退出层"就够 → 永久保护 + 最近工作层全部保留
        kept = [...ws.protected, ...ws.keep];
        trimmed = ws.evictable.length > 0;
        evictMode = 'working-set';
        droppedUnits = ws.evictable.length;
        droppedTokens = evictTok;
        evictedForManifest = ws.evictable;
      } else {
 // 可退出层不够 → 在工作集基础上进一步裁剪。
 // 【 §P6】按"信息价值"优先淘汰（低价值先删），而非盲目从最旧删：
 // 用 planValueTrim + ws.evictOrder（价值升序），保住高价值的未决/关键结论，
 // 优先丢弃重复/已结算/低信息密度的旧工具输出。预算恒等式不变。
        const trimmed2 = planValueTrim({
          messages,
          historyBudget: effHistoryBudget,
          evictOrder: ws.evictOrder,
          activeTaskId,
        });
        kept = trimmed2.messages;
        trimmed = trimmed2.dropped > 0;
        droppedUnits = trimmed2.dropped;
        droppedTokens = trimmed2.droppedTokens;
        evictedForManifest = trimmed2.droppedMessages ?? [];
        evictMode = 'trim';
      }
      if (estimateMessages(kept) > effHistoryBudget) {
 // 工作集 + 兜底裁剪后仍超预算 → 进入语义压缩（§P5）
        evictMode = 'compaction';
      }
    } else {
 // 对照组 A：旧行为，纯 planTrim（不生成换出清单，保持旧语义用于对照）
      const trim = planTrim({ messages, historyBudget: budget0.historyBudget, activeTaskId });
      kept = trim.messages;
      trimmed = trim.dropped > 0;
      droppedUnits = trim.dropped;
      droppedTokens = trim.droppedTokens;
      evictMode = 'trim';
    }

 //  第五级：必要语义压缩（§P5.3）——仅当前述方式仍无法满足预算时才调用模型
    if (evictMode === 'compaction' && compaction?.summarize) {
      try {
 // 【 §P5 核心修复】summarize 是异步的（复用当前模型非流式请求生成摘要），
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
 // 重新规划：永久保护 + 最近工作层 + 摘要（§NRF-WO-025：传 activeTaskId，旧任务 user 可换出）
          const ws = planWorkingSet(messages, { recentUnits, activeTaskId });
          kept = [...ws.protected, ...ws.keep, summaryMsg];
          summaryApplied = true;
          if (estimateMessages(kept) <= budget0.historyBudget) {
            evictMode = 'compaction';
          } else {
 // 摘要后仍超 → 在摘要基础上再 planTrim 兜底（§NRF-WO-025：传 activeTaskId）
            const trimmed3 = planTrim({ messages: kept, historyBudget: budget0.historyBudget, activeTaskId });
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

 // §NRF-WO-013 换出清单（原生虚拟上下文的"页表"）
 // 在"裁剪之后、折叠重复之前"生成，并插到历史最前（紧接 system、位于用户原始目标之前）。
 // 【为什么插在最前】它代表更早的已换出背景，放在前面不打断 assistant/tool 的配对与阅读顺序；
 // 【为什么不影响协议】连续两条 user 消息是合法序列，且不改动任何 tool_call/tool_result。
 // 【为什么不累积】清单只存在于本次请求的临时消息里，不写回 session.messages。
  const manifestText = evictedForManifest.length > 0
    ? fitEvictionManifest(evictedForManifest, MANIFEST_RESERVE_TOKENS, messages)
    : '';
  const manifestMessages = manifestText
    ? [{ role: 'user', content: manifestText, __evictionManifest: true }]
    : [];

 // 裁剪之后再折叠重复：保证"被保留的第一份"一定还在上下文里，不会指向已裁掉的内容
  const deduped = dedupeToolResults(kept);
 // §NRF-WO-017 前缀稳定性优化（把换出清单从"位置 1"移到**末尾**）
 // 【问题】WO-013 把清单插在 system 之后（位置 1），理由是"不打断 tool 配对"。但代价极大：
 // 每次换出都会改变**第 2 条消息**，其后所有消息的位置全部位移 → 整个请求前缀失效 →
 // 后端只能全量重新 Prefill（实测 8K 每步未复用 token 均值 1,436，重算请求 prefill 4.1s）。
 // 【为什么末尾安全】序列形如 [system, user(goal), assistant(tool_calls), tool, ...]，
 // 在末尾追加一条 user 不打断任何 call/result 配对（配对都在中间），协议合法。
 // 【为什么末尾更快】system + 用户目标 + 较早的历史保持逐字节不变 → 前缀可复用，
 // 后端只需 prefill "末尾新增部分"，这正是家用显卡最缺的能力。
 // 【风险与缓解】模型可能把末尾消息误当新指令 → 清单首行明确写"这不是新指令"。
  // 【§NRF-WO-022 空 content 净化】小模型（如 qwen3.5:4b）可能产出"无 tool_calls 且
  // content 为空"的 assistant 消息。直接发给 Ollama 会触发 HTTP 400（invalid message
  // content type: nil）。这类消息没有语义内容，替换为占位文本保持协议合法。
  // 【为什么不删除】删除会打乱消息序号，可能影响 KV Cache 前缀对齐；占位文本最小改动。
  // 【不影响带 tool_calls 的消息】带 tool_calls 的 assistant 消息允许 content 为空（合法）。
  const sanitized = deduped.messages.map((m) => {
    if (m.role === 'assistant' && !Array.isArray(m.tool_calls) && (m.tool_calls === undefined || m.tool_calls.length === 0)) {
      const content = typeof m.content === 'string' ? m.content.trim() : '';
      if (!content) {
        return { ...m, content: '[模型本轮未输出文本]' };
      }
    }
    return m;
  });

  const finalMessages = [
    { role: 'system', content: systemPrompt },
    ...sanitized,
    ...manifestMessages,
  ];

 //  发送前协议完整性检查（§P1.3）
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

 //
 // 经历"工作集淘汰→兜底裁剪→语义压缩→重复折叠"全部手段后，最终请求**必须**
 // 真实落在窗口预算内才允许发送。若仍超（例如受保护的关键信息本身就超窗口），
 // 宁可显式报 CONTEXT_OVERFLOW（"上下文容量不足"），也不得把一个注定超窗的请求
 // 交给后端、更不得为凑齐请求而牺牲用户原始目标。
 // 注：finalTok 已含 system+history，对照 window 做最终闸门（比 historyBudget 更严格，
 // 因为 outputReserve/safety 已由 computeBudget 计入 historyBudget，这里再留一层）。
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
      history: estimateMessages([...manifestMessages, ...deduped.messages]),
      finalTotal: finalTok,
      droppedUnits,
      droppedTokens,
      trimmed,
      evictMode,                 // 证据：本轮实际用了哪种淘汰/压缩策略
      summaryApplied,            // 证据：是否真正用上了语义摘要
 // §NRF-WO-013 换出清单证据：是否插入、条目数、占多少 token（清单 = 虚拟内存"页表"）
      evictionManifest: manifestMessages.length > 0,
      manifestTokens: manifestText ? estimateText(manifestText).tokens : 0,
      manifestItems: manifestText ? (manifestText.match(/^· /gm)?.length ?? 0) : 0,
 // 重复治理证据（P4.5）：折叠了几条、省了多少字符与 token
      dedupedMessages: deduped.collapsed,
      dedupSavedChars: deduped.savedChars,
      dedupSavedTokens: Math.ceil(deduped.savedChars / CHARS_PER_TOKEN),
 // 明确标注：以上 token 全部是本端估算，不是后端实测（不得混用）
      tokenSource: TokenSource.ESTIMATED,
    },
  };
}
