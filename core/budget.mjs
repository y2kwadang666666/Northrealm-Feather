// Token budget: computes per-message and per-history token limits to stay within context window.

import { FeatherError, ErrorCode, TokenSource } from './contracts.mjs';

export const CHARS_PER_TOKEN = 4;

const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const NUM_RUN_RE = /\d+/g;

export function estimateText(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return { tokens: 0, source: TokenSource.ESTIMATED };
  }
  const s = text;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (CJK_RE.test(s[i])) cjk += 1;
  }
  let digits = 0;
  const runs = s.match(NUM_RUN_RE) ?? [];
  for (const r of runs) digits += r.length;

  const rest = s.length - cjk - digits;
  let struct = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === ' ' || ch === '\n' || ch === '\t') continue;
    if (/[a-zA-Z0-9]/.test(ch)) continue;
    struct += 1;
  }
  const letters = Math.max(0, rest - struct);
  const tokens =
    Math.ceil(cjk / 1.0) +
    Math.ceil(digits / 1.0) +
    Math.ceil(struct / 1.5) +
    Math.ceil(letters / CHARS_PER_TOKEN);
  return { tokens: Math.ceil(tokens * 1.15), source: TokenSource.ESTIMATED };
}

export function estimateMessage(msg) {
  let est = 0;
  if (typeof msg.content === 'string') est += estimateText(msg.content).tokens;
  else if (msg.content) est += estimateText(JSON.stringify(msg.content)).tokens;
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      est += estimateText(JSON.stringify({ name: tc?.function?.name, args: tc?.function?.arguments })).tokens;
    }
  }
  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      if (att.isImage && att.base64) {
        const bytes = Math.ceil((att.base64.length * 3) / 4);
        est += Math.max(1000, Math.ceil(bytes / 1024));
      }
    }
  }
  return est + 4;
}

export function estimateMessages(messages) {
  let total = 0;
  for (const m of messages) total += estimateMessage(m);
  return total;
}

export function estimateTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  try {
    return Math.ceil(JSON.stringify(tools).length / CHARS_PER_TOKEN);
  } catch {
    return 0;
  }
}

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
    historyBudget: Math.max(0, window - fixed),
  };
}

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

export function planTrim({ messages, historyBudget, activeTaskId = null }) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages: [], dropped: 0, droppedTokens: 0, overflow: false };
  }

  const units = groupUnits(messages);
  const protectedIdx = new Set();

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
    overflow: total > historyBudget,
  };
}

export function planValueTrim({ messages, historyBudget, evictOrder, activeTaskId = null }) {
  const units = groupUnits(messages);
  const n = units.length;
  const protectedIdx = new Set();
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

  const droppedIdx = new Set();
  for (const i of evictOrder) {
    if (total <= historyBudget) break;
    if (i < 0 || i >= n || protectedIdx.has(i) || droppedIdx.has(i)) continue;
    droppedIdx.add(i);
    total -= unitTokens[i];
  }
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
