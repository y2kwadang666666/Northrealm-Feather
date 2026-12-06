/**
 * 【做什么】Token 估算、上下文动态预算、确定性裁剪规划。
 * 【为什么存在】注意力控制的地基。没有预算就无法判断"能不能发这个请求"，没有裁剪就会撞上下文溢出。
 * 【如何实现】全部纯函数、无 I/O、无随机。估算规则为 chars/4（保守），必须标注为 estimated。
 * 【与谁关联】core/context 调用 computeBudget/planTrim；core/loop 用其判断是否可发请求；报错走 CONTEXT_OVERFLOW。
 * 【不可破坏的约定】
 *   - 估算一律 ceil(chars/4)，不得因"看起来够"而放宽（保守优先）。
 *   - 输出预留与安全余量必须随窗口缩放（V1.0 §4.3.5：禁止只适合大窗口的固定预留）。
 *   - 裁剪不得破坏 tool_call / tool_result 配对，不得删除用户原始目标。
 */

import { FeatherError, ErrorCode, TokenSource } from './contracts.mjs';

export const CHARS_PER_TOKEN = 4;

/** 保守估算：返回 {tokens, source} */
export function estimateText(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return { tokens: 0, source: TokenSource.ESTIMATED };
  }
  return { tokens: Math.ceil(text.length / CHARS_PER_TOKEN), source: TokenSource.ESTIMATED };
}

/** 估算单条消息（含角色开销 4 token） */
export function estimateMessage(msg) {
  let chars = typeof msg.content === 'string' ? msg.content.length : 0;
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      chars += (tc?.function?.name?.length ?? 0) + (tc?.function?.arguments?.length ?? 0);
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN) + 4;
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
 * @param {number} o.window        模型实际可用窗口
 * @param {number} o.systemTokens  S
 * @param {number} o.toolsTokens   T
 * @param {number} o.goalTokens    G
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
export function planTrim({ messages, historyBudget }) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages: [], dropped: 0, droppedTokens: 0, overflow: false };
  }

  const units = groupUnits(messages);
  const protectedIdx = new Set();

  // 保护 system 与**所有 user 消息**（NRF-WO-005 §P5.1/§P6.2 正确性修复）。
  // 【为什么保护所有 user】用户在任务中追加/修改的约束是必须保留的受保护信息。
  //   此前只保护第一条 user，trim 兜底会删掉后续约束 → 长任务中丢失用户真实意图（P5.1 缺口）。
  //   保护所有 user 后，若约束很多导致"删光工具轮仍超预算"，则触发语义压缩（§P6.2），
  //   而不是删除用户约束。
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const head = u.messages[0];
    if (head.role === 'system') protectedIdx.add(i);
    if (head.role === 'user') protectedIdx.add(i);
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
