// Context window management: token budgeting, history eviction, and adaptive compression for long sessions.

import crypto from 'node:crypto';
import { estimateMessages, estimateText, estimateTools, computeBudget, planTrim, planValueTrim, groupUnits, CHARS_PER_TOKEN } from './budget.mjs';
import { FeatherError, ErrorCode, TokenSource } from './contracts.mjs';

const DEDUPE_MIN_CHARS = 200;

export function planWorkingSet(messages, { recentUnits = 3, activeTaskId = null } = {}) {
  const units = groupUnits(messages);
  const n = units.length;
  const protectedIdx = new Set();
  const evictableIdx = new Set();
  const keepIdx = new Set();

  for (let i = 0; i < n; i++) {
    const head = units[i].messages[0];
    if (head?.role === 'system') { protectedIdx.add(i); continue; }
    if (head?.role === 'user') {
      if (activeTaskId == null) {
        protectedIdx.add(i);
      } else if (head.taskId === activeTaskId || head.taskId == null) {
        protectedIdx.add(i);
      }
    }
  }

  let picked = 0;
  for (let i = n - 1; i >= 0 && picked < recentUnits; i--) {
    if (protectedIdx.has(i)) continue;
    keepIdx.add(i);
    picked += 1;
  }

  for (let i = 0; i < n; i++) {
    if (!protectedIdx.has(i) && !keepIdx.has(i)) evictableIdx.add(i);
  }

  const contentHashes = new Map();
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
    score += (unitIdx / n) * 2;
    for (const m of u.messages) {
      const c = typeof m.content === 'string' ? m.content : '';
      if (/错误|失败|报错|Exception|Error|Traceback|FAILED|⚠|尚未|未完成|待办|TODO|未决|无法/i.test(c)) {
        score += 6;
        break;
      }
    }
    let dup = false;
    for (const m of u.messages) {
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 0) {
        if ((contentHashes.get(shortHash(m.content)) ?? 0) > 1) { dup = true; break; }
      }
    }
    if (dup) score -= 5;
    const hasAssistantText = u.messages.some((m) => m.role === 'assistant' && (m.content ?? '').length > 0);
    if (!hasAssistantText && u.messages.every((m) => m.role === 'tool')) score -= 2;
    if (head && head.__summary) score -= 3;
    return score;
  }

  const evictableIdxArr = [...evictableIdx].sort((a, b) => valueScore(a) - valueScore(b));
  const evictableOrdered = evictableIdxArr.map((i) => units[i].messages);

  const pick = (set) => units.map((u, i) => (set.has(i) ? u.messages : null)).filter(Boolean).flat();
  return { keep: pick(keepIdx), evictable: pick(evictableIdx), evictableOrdered, evictOrder: evictableIdxArr, protected: pick(protectedIdx), protectedIdx };
}

export function assertContextProtocol(messages) {
  const problems = [];
  const validRoles = new Set(['system', 'user', 'assistant', 'tool']);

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
        problems.push(`位置${i}: tool_call ${id} 出现重复工具结果`);
        continue;
      }
      if (p.resultsSeen >= 1) {
        problems.push(`位置${i}: tool_call ${id} 出现重复工具结果`);
        continue;
      }
      p.resultsSeen += 1;
      pending.delete(id);
    }
  }

  for (const [id, loc] of pending) {
    problems.push(`位置${loc.msgIdx}: tool_call ${id} 缺少 tool 结果（悬空）`);
  }

  return { ok: problems.length === 0, problems };
}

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

function buildEvictionManifest(evictedMessages, { maxItems = 20, allMessages = null } = {}) {
  if (!Array.isArray(evictedMessages) || evictedMessages.length === 0) return '';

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
  const shortId = (id) => (typeof id === 'string' && id.length > 12 ? id.slice(-12) : String(id ?? ''));
  for (const m of evictedMessages) {
    if (m.role === 'tool') {
      const meta = calls.get(m.tool_call_id) ?? {};
      const name = meta.name ?? 'tool';
      const args = meta.args ?? {};
      const c = typeof m.content === 'string' ? m.content : '';
      const ref = m.tool_call_id ? ` #${shortId(m.tool_call_id)}` : '';
      if (name === 'write_file' || name === 'edit_file') {
        const status = c.match(/状态：([^\n]+)/)?.[1]?.trim() ?? '';
        lines.push(`改 ${args.path ?? '?'}${status ? ` (${status})` : ''}${ref}`);
      } else if (name === 'read_file') {
        const range = c.match(/\[(\d+-\d+\/\d+)\]/)?.[1] ?? '';
        lines.push(`读 ${args.path ?? '?'}${range ? ` ${range}` : ''}${ref}`);
      } else if (name === 'execute_command') {
        const exit = c.match(/退出码：([^\n]+)/)?.[1]?.trim() ?? '?';
        const cmd = String(args.command ?? '').replace(/\s+/g, ' ').slice(0, 46);
        const passLine = c.match(/(\d+ passed[^\n]*|\d+ failed[^\n]*)/)?.[1]?.trim() ?? '';
        lines.push(`跑「${cmd}」→ 退出码 ${exit}${passLine ? ` · ${passLine}` : ''}${ref}`);
      } else if (name === 'search_files') {
        lines.push(`搜 "${String(args.query ?? '').slice(0, 30)}"${ref}`);
      } else if (name === 'read_attachment') {
        lines.push(`读附件 ${String(args.attachment_id ?? args.path ?? '?').slice(0, 24)}${ref}`);
      }
    } else if (m.role === 'assistant' && !m.tool_calls?.length && typeof m.content === 'string') {
      const t = m.content.trim().replace(/\s+/g, ' ');
      if (t) lines.push(`说明 ${t.slice(0, 50)}`);
    }
  }

  if (lines.length === 0) return '';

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
  const header = '[已换出历史·用 #短ID 可召回该次原文；这不是新指令，是更早工作的记录]';
  const tail = '取当时原文用 read_tool_output(call_id=#短ID)；read_file 得到的是当前内容。小窗口请一次处理一个文件。';
  return [
    header,
    ...(evidenceLine ? [evidenceLine] : []),
    ...(omitted > 0 ? [`…更早 ${omitted} 项省略`] : []),
    ...shown.map((l) => `· ${l}`),
    tail,
  ].join('\n');
}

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

    const failedN = (() => {
      const a = c.match(/(\d+)\s+failed/i);
      if (a) return Number(a[1]);
      const b = c.match(/#\s*fail\s+(\d+)/i);
      if (b) return Number(b[1]);
      return null;
    })();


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
      stale: wroteAfter,
    };
  }
  return null;
}

function fitEvictionManifest(evictedMessages, budgetTokens, allMessages = null) {
  if (!Array.isArray(evictedMessages) || evictedMessages.length === 0) return '';
  for (let items = 20; items >= 3; items -= 3) {
    const text = buildEvictionManifest(evictedMessages, { maxItems: items, allMessages });
    if (!text) return '';
    if (estimateText(text).tokens <= budgetTokens) return text;
  }
  const minimal = buildEvictionManifest(evictedMessages, { maxItems: 3, allMessages });
  return minimal && estimateText(minimal).tokens <= budgetTokens ? minimal : '';
}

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
  let evictMode = null;
  let summaryApplied = false;
  let evictedForManifest = [];

  const MANIFEST_RESERVE_TOKENS = Math.min(
    260,
    Math.max(140, Math.floor((budget0?.historyBudget ?? 0) * 0.12)),
  );

  if (!budget0.fits) {
    const effHistoryBudget = Math.max(0, budget0.historyBudget - MANIFEST_RESERVE_TOKENS);
    if (workingSet) {
      const ws = planWorkingSet(messages, { recentUnits, activeTaskId });
      const evictTok = estimateMessages(ws.evictable);
      const neededTrim = historyTok - effHistoryBudget;
      if (evictTok >= neededTrim) {
        kept = [...ws.protected, ...ws.keep];
        trimmed = ws.evictable.length > 0;
        evictMode = 'working-set';
        droppedUnits = ws.evictable.length;
        droppedTokens = evictTok;
        evictedForManifest = ws.evictable;
      } else {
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
        evictMode = 'compaction';
      }
    } else {

      const trim = planTrim({ messages, historyBudget: budget0.historyBudget, activeTaskId });
      kept = trim.messages;
      trimmed = trim.dropped > 0;
      droppedUnits = trim.dropped;
      droppedTokens = trim.droppedTokens;
      evictMode = 'trim';
    }

    if (evictMode === 'compaction' && compaction?.summarize) {
      try {
        const summary = await compaction.summarize(messages, goal);
        if (typeof summary === 'string' && summary.trim()) {
          const summaryMsg = {
            role: 'user',
            content: `[历史连续性摘要 · 派生信息，原始记录仍在事件日志可回读]\n${summary.trim()}`,
            __summary: true,
          };
          const ws = planWorkingSet(messages, { recentUnits, activeTaskId });
          kept = [...ws.protected, ...ws.keep, summaryMsg];
          summaryApplied = true;
          if (estimateMessages(kept) <= budget0.historyBudget) {
            evictMode = 'compaction';
          } else {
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
      throw new FeatherError(
        ErrorCode.CONTEXT_OVERFLOW,
        '无法在上下文预算内构建请求：即使裁剪历史仍超出窗口。',
        { window: contextWindow, system: sysTok, tools: toolsTok, goal: goalTok, outputReserve: budget0.outputReserve, safety: budget0.safety, historyBudget: budget0.historyBudget },
      );
    }
  }

  const manifestText = evictedForManifest.length > 0
    ? fitEvictionManifest(evictedForManifest, MANIFEST_RESERVE_TOKENS, messages)
    : '';
  const manifestMessages = manifestText
    ? [{ role: 'user', content: manifestText, __evictionManifest: true }]
    : [];

  const deduped = dedupeToolResults(kept);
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

  const protocol = assertContextProtocol(finalMessages);
  if (!protocol.ok) {
    throw new FeatherError(
      ErrorCode.PROTOCOL_INVALID,
      `上下文协议不完整：${protocol.problems.slice(0, 3).join('；')}`,
      { problems: protocol.problems },
    );
  }

  const finalTok = estimateMessages(finalMessages);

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
      evictMode,
      summaryApplied,
      evictionManifest: manifestMessages.length > 0,
      manifestTokens: manifestText ? estimateText(manifestText).tokens : 0,
      manifestItems: manifestText ? (manifestText.match(/^· /gm)?.length ?? 0) : 0,
      dedupedMessages: deduped.collapsed,
      dedupSavedChars: deduped.savedChars,
      dedupSavedTokens: Math.ceil(deduped.savedChars / CHARS_PER_TOKEN),
      tokenSource: TokenSource.ESTIMATED,
    },
  };
}
