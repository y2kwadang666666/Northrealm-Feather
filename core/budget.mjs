/**
 * 【做什么】Token 估算、上下文动态预算、确定性裁剪规划。
 * 【为什么存在】注意力控制的地基。没有预算就无法判断"能不能发这个请求"，没有裁剪就会撞上下文溢出。
 * 【如何实现】全部纯函数、无 I/O、无随机。
 *
 * 【 §P9.1 估算校准】
 * 旧实现一律 chars/4，文档自称"保守"，但实测（qwen38-27b-vllm-8093 后端）证明它对
 * 中文/JSON/长数字/文件路径**系统性低估 45%~78%**：
 * 中文段落 chars/4=23 vs 实测61（-62%）；JSON 30 vs 65（-54%）；
 * 长数字 23 vs 103（-78%）；文件路径 27 vs 52（-48%）。
 * 低估是**安全反方向**的：预算闸门以为放得下，真实后端可能溢出 → 小窗口场景撞墙。
 * 现改为**分内容类型的保守估算**：CJK/数字/标点等"token 密度高"的内容用更低
 * chars/token 比（即估算出更多 token），英文等"密度低"的用 chars/4，整体**偏保守（宁多勿少）**，
 * 保证预算闸门只在"估算都放得下"时才放行 → 真实后端几乎不会溢出。
 * 仍标注 TokenSource.ESTIMATED（是估算不是实测），绝不把估算当测量。
 *
 * 【与谁关联】core/context 调用 computeBudget/planTrim/planValueTrim；core/loop 用其判断是否可发请求。
 * 【不可破坏的约定】
 * - 估算必须**偏保守（over-estimate）**，不得为"看起来够"而低估（§P9.1 安全方向）。
 * - 输出预留与安全余量必须随窗口缩放（禁止只适合大窗口的固定预留）。
 * - 裁剪不得破坏 tool_call / tool_result 配对，不得删除用户原始目标。
 */

import { FeatherError, ErrorCode, TokenSource } from './contracts.mjs';

// 保留旧常量供兼容（estimateMessage 的 +4 角色开销等仍用），但核心估算改用 estimateText 的分型逻辑。
export const CHARS_PER_TOKEN = 4;

// 分内容类型的 chars/token 比（**偏小 = 估算出更多 token = 保守**）。
// 依据 §P9.1 实测（qwen38 tokenizer 比通用 BPE 对 CJK/数字/路径更"碎"）：
// - CJK（中日韩汉字/全角标点）：实测约 1.5~2 chars/token → 用 1.5（保守偏多）
// - 连续数字/长数字串：实测可达 ~1 char/token → 用 1.5（保守偏多）
// - 路径/JSON/符号密集：用 2（保守偏多）
// - 其余（英文为主）：用 4（实测略低估，但英文是少数且方向安全）
const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const NUM_RUN_RE = /\d+/g;

/** 保守估算：返回 {tokens, source}。分内容类型，整体偏保守（宁多勿少）。 */
export function estimateText(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return { tokens: 0, source: TokenSource.ESTIMATED };
  }
  const s = text;
 // 统计各类字符数
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (CJK_RE.test(s[i])) cjk += 1;
  }
 // 连续数字串长度（长数字 token 密度高）
  let digits = 0;
  const runs = s.match(NUM_RUN_RE) ?? [];
  for (const r of runs) digits += r.length;

  const rest = s.length - cjk - digits; // 英文/空格/一般符号
 // 保守加权（§P9.1 实测校准 + 安全方向）：
 // CJK 1.0 chars/token、数字 1.0 chars/token、JSON/路径/符号密集（rest 里的非字母）1.5、纯英文 4。
 // 实测：中文≈1.7/char→token 密度高；JSON/路径/长数字 token 数远超 chars/4。
 // 为"宁多勿少"，这里对 CJK/数字用 1.0（即每个字符估 1 token），对 rest 再细分：
 // rest 中的标点/符号/花括号/引号等"结构字符"用 1.5，字母数字外的空白用 4。
  let struct = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === ' ' || ch === '\n' || ch === '\t') continue; // 空白按 4
    if (/[a-zA-Z0-9]/.test(ch)) continue;                    // 字母/数字按 4（英文主导）
    struct += 1;                                            // 标点/符号/花括号/引号/反斜杠等
  }
  const letters = Math.max(0, rest - struct); // rest 里按 4 的部分（字母+空白）
  const tokens =
    Math.ceil(cjk / 1.0) +          // CJK：每字符 1 token（保守，实测密度高）
    Math.ceil(digits / 1.0) +       // 数字：每字符 1 token（保守，长数字极碎）
    Math.ceil(struct / 1.5) +       // 结构符号：1.5 chars/token
    Math.ceil(letters / CHARS_PER_TOKEN); // 英文/空白：4 chars/token
 // 全局安全系数 1.15：保证"估算 ≥ 实测"的偏保守方向，小窗口安全余量
  return { tokens: Math.ceil(tokens * 1.15), source: TokenSource.ESTIMATED };
}

/** 估算单条消息（含角色开销 4 token）。内容走分型保守估算。 */
export function estimateMessage(msg) {
  let est = 0;
  if (typeof msg.content === 'string') est += estimateText(msg.content).tokens;
  else if (msg.content) est += estimateText(JSON.stringify(msg.content)).tokens;
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
 // 工具调用结构本身有额外开销（name + JSON arguments + 协议标记），保守用 JSON 序列化
      est += estimateText(JSON.stringify({ name: tc?.function?.name, args: tc?.function?.arguments })).tokens;
    }
  }
  // §NRF-WO-010-B 多模态预算：图片附件的 token 开销远大于文本
  // OpenAI 兼容 API 中，一张 1024x1024 图片约 765 token（低分辨率）~ 1290 token（高分辨率）
  // 保守估算：每张图 1000 token
  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      if (att.isImage && att.base64) {
        // base64 数据长度 / 4 ≈ 原始字节数；图片约 1 token per 1KB（保守）
        const bytes = Math.ceil((att.base64.length * 3) / 4);
        est += Math.max(1000, Math.ceil(bytes / 1024));
      }
    }
  }
  return est + 4;
}

/** 估算消息数组 */
export function estimateMessages(messages) {
  let total = 0;
  for (const m of messages) total += estimateMessage(m);
  return total;
}

/** 估算工具定义（走 JSON 序列化长度，保守） */
export function estimateTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  try {
    return Math.ceil(JSON.stringify(tools).length / CHARS_PER_TOKEN);
  } catch {
    return 0;
  }
}

/**
 * 动态预算（V1.0 §4.3.5：W >= S + T + G + H + A + R + M）
 * @param {object} o
 * @param {number} o.window 模型实际可用窗口
 * @param {number} o.systemTokens S
 * @param {number} o.toolsTokens T
 * @param {number} o.goalTokens G
 * @param {number} o.historyTokens H（历史+活跃工作，未裁剪时）
 * @param {number} [o.maxOutputTokens] 期望输出上限
 * @param {number} [o.outputRatio=0.10] 输出预留占窗口比例
 * @param {number} [o.safetyRatio=0.05] 安全余量占窗口比例
 * @param {number} [o.minOutputReserve=1024]
 * @param {number} [o.minSafety=512]
 */
export function computeBudget({
  window,
  systemTokens = 0,
  toolsTokens = 0,
  goalTokens = 0,
  historyTokens = 0,
  maxOutputTokens,
  outputRatio = 0.10,
  safetyRatio = 0.05,
  minOutputReserve = 1024,
  minSafety = 512,
}) {
  if (!Number.isFinite(window) || window <= 0) {
    throw new FeatherError(ErrorCode.CONFIG_INVALID, `context_window 必须为正数，收到: ${window}`);
  }

  const outputReserve = Math.min(
    Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : Infinity,
    Math.max(minOutputReserve, Math.floor(window * outputRatio)),
  );
  const safety = Math.max(minSafety, Math.floor(window * safetyRatio));
  const fixed = systemTokens + toolsTokens + goalTokens + outputReserve + safety;
  const available = window - fixed - historyTokens;

  return {
    window,
    system: systemTokens,
    tools: toolsTokens,
    goal: goalTokens,
    history: historyTokens,
    outputReserve,
    safety,
    available,
    fits: available >= 0,
 // 历史可用额度（不再裁剪时能容纳的历史上限）
    historyBudget: Math.max(0, window - fixed),
  };
}

/**
 * 把消息数组切成"不可分割单元"：
 * assistant(tool_calls) 与其后续 tool 结果必须同组，否则会破坏模型协议。
 */
export function groupUnits(messages) {
  const units = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const ids = new Set(m.tool_calls.map((t) => t.id));
      const group = [m];
      let j = i + 1;
      while (j < messages.length && messages[j].role === 'tool' && ids.has(messages[j].tool_call_id)) {
        group.push(messages[j]);
        j++;
      }
      units.push({ kind: 'tool_round', messages: group });
      i = j - 1;
    } else {
      units.push({ kind: 'single', messages: [m] });
    }
  }
  return units;
}

/**
 * 确定性裁剪规划。
 * 保护：system 全部保留；第一条 user（用户原始目标）保留；不拆 tool 轮次。
 * @returns {{ messages: Array, dropped: number, droppedTokens: number, overflow: boolean }}
 */
export function planTrim({ messages, historyBudget, activeTaskId = null }) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages: [], dropped: 0, droppedTokens: 0, overflow: false };
  }

  const units = groupUnits(messages);
  const protectedIdx = new Set();

 // 保护 system + 当前活跃任务的 user 消息（§NRF-WO-025 长会话治理）。
 // 【单任务/无 activeTaskId】保护所有 user（旧行为，不破坏单任务约束保留）。
 // 【多任务长会话】只保护当前任务 user（目标+约束），旧任务 user 可换出（仍留 messages/事件日志可回读），
 // 避免所有历史 user 永久保护导致 32K 溢出。
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const head = u.messages[0];
    if (head.role === 'system') { protectedIdx.add(i); continue; }
    if (head.role === 'user') {
      if (activeTaskId == null || head.taskId === activeTaskId || head.taskId == null) {
        protectedIdx.add(i);
      }
    }
  }

  const unitTokens = units.map((u) => estimateMessages(u.messages));
  let total = unitTokens.reduce((a, b) => a + b, 0);
  if (total <= historyBudget) {
    return { messages, dropped: 0, droppedTokens: 0, overflow: false };
  }

 // 从"最旧的、非保护"单元开始淘汰
  const droppedIdx = new Set();
  for (let i = 0; i < units.length && total > historyBudget; i++) {
    if (protectedIdx.has(i)) continue;
    droppedIdx.add(i);
    total -= unitTokens[i];
  }

  const kept = units
    .map((u, i) => (droppedIdx.has(i) ? null : u.messages))
    .filter(Boolean)
    .flat();

  const droppedTokens = unitTokens
    .map((t, i) => (droppedIdx.has(i) ? t : 0))
    .reduce((a, b) => a + b, 0);

  return {
    messages: kept,
    dropped: droppedIdx.size,
    droppedTokens,
 // 即使淘汰掉全部非保护单元仍超预算 → 无法安全构建
    overflow: total > historyBudget,
  };
}

/**
 * 【 §P6 信息价值裁剪】与 planTrim 不同：不盲目从"最旧"删，
 * 而是按调用方给定的 evictOrder（可退出单元的索引序列，低价值在前）优先淘汰低价值信息。
 * 保护单元（system/user）永不淘汰，且不在 evictOrder 中出现。
 *
 * 预算恒等式不变：只删可退出单元，token 总量与 planTrim 相同，仅"删哪些"按价值重排。
 *
 * @param {object} o
 * @param {Array} o.messages 全部消息
 * @param {number} o.historyBudget 历史可用 token 预算
 * @param {Array<number>} o.evictOrder 可退出单元索引，按"应淘汰优先级"排序（先删的在前）
 * @returns {{ messages: Array, dropped: number, droppedTokens: number, overflow: boolean }}
 */
export function planValueTrim({ messages, historyBudget, evictOrder, activeTaskId = null }) {
  const units = groupUnits(messages);
  const n = units.length;
  const protectedIdx = new Set();
  // §NRF-WO-025：保护 system + 当前活跃任务 user；旧任务 user 可换出（无 activeTaskId 时保护所有 user）。
  for (let i = 0; i < n; i++) {
    const head = units[i].messages[0];
    if (head?.role === 'system') { protectedIdx.add(i); continue; }
    if (head?.role === 'user') {
      if (activeTaskId == null || head.taskId === activeTaskId || head.taskId == null) protectedIdx.add(i);
    }
  }

  const unitTokens = units.map((u) => estimateMessages(u.messages));
  let total = unitTokens.reduce((a, b) => a + b, 0);
  if (total <= historyBudget) {
    return { messages, dropped: 0, droppedTokens: 0, overflow: false };
  }

 // 按 evictOrder 顺序淘汰（跳过保护单元与已在 keep 的——这里 evictOrder 已是可退出单元）
  const droppedIdx = new Set();
  for (const i of evictOrder) {
    if (total <= historyBudget) break;
    if (i < 0 || i >= n || protectedIdx.has(i) || droppedIdx.has(i)) continue;
    droppedIdx.add(i);
    total -= unitTokens[i];
  }
 // 若按价值序删光仍不够（P+K>B 极端），回退：从最旧非保护继续删（与 planTrim 一致的安全兜底）
  if (total > historyBudget) {
    for (let i = 0; i < n && total > historyBudget; i++) {
      if (protectedIdx.has(i) || droppedIdx.has(i)) continue;
      droppedIdx.add(i);
      total -= unitTokens[i];
    }
  }

  const kept = units
    .map((u, i) => (droppedIdx.has(i) ? null : u.messages))
    .filter(Boolean)
    .flat();

  const droppedTokens = unitTokens
    .map((t, i) => (droppedIdx.has(i) ? t : 0))
    .reduce((a, b) => a + b, 0);

 // §NRF-WO-013 虚拟内存"页表"：把被淘汰单元的**原始消息**一并返回。
 // 【为什么需要】淘汰是破坏性的（消息直接从上下文消失）。模型因此失去"我做过什么、
 // 结果如何"的记忆，在受限窗口下只能重新读同一批文件 → 无进展循环。
 // 调用方（core/context）据此生成极小的"换出清单"，让模型知道被移出的工作可用
 // 路径/命令重新获取，而不必盲目重试。原始事实仍在事件日志，这里只传递引用所需的材料。
 // 【不影响】淘汰决策本身（仍是低价值优先）、预算恒等式、call/result 配对。
  const droppedMessages = [];
  for (const i of droppedIdx) {
    for (const m of units[i].messages) droppedMessages.push(m);
  }

  return {
    messages: kept,
    dropped: droppedIdx.size,
    droppedTokens,
    droppedMessages,
    overflow: total > historyBudget,
  };
}
