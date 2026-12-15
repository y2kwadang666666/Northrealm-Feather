// Session persistence: stores and replays session events (messages, tool calls, verdicts) for recovery.

import fs from 'node:fs';
import path from 'node:path';
import { createEventStore } from '../core/events.mjs';
import { TaskState, isTerminal } from '../core/contracts.mjs';

function nowStamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function rand(n = 6) {
  return Math.random().toString(36).slice(2, 2 + n);
}

export function createSessionStore(dataDir) {
  const root = path.resolve(dataDir);
  const sessionsDir = path.join(root, 'sessions');
  const artifactsRoot = path.join(root, 'artifacts');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(artifactsRoot, { recursive: true });

  const titleCache = new Map();
  const statusCache = new Map();

  function dirOf(id) { return path.join(sessionsDir, id); }
  function artifactDirOf(id) {
    const d = path.join(artifactsRoot, id);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  function create({ workspace, model }) {
    const id = `${nowStamp()}-${rand()}`;
    const dir = dirOf(id);
    fs.mkdirSync(dir, { recursive: true });

    const meta = {
      id,
      createdAt: new Date().toISOString(),
      workspace,
      model: {
        baseURL: model.baseURL,
        provider: model.provider ?? 'openai-compatible',
        model: model.model,
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxOutputTokens,
      },
    };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

    const events = createEventStore(path.join(dir, 'events.jsonl'));
    events.append('session.created', { sessionId: id, workspace, model: meta.model.model });

    return { id, dir, meta, events, messages: [], artifactDir: artifactDirOf(id) };
  }

  function open(id) {
    const dir = dirOf(id);
    const metaFile = path.join(dir, 'meta.json');
    if (!fs.existsSync(metaFile)) return null;

    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const events = createEventStore(path.join(dir, 'events.jsonl'));
    const { events: all, badLines } = events.readAll();

    const messages = [];
    let lastTask = null;

    for (const ev of all) {
      if (ev.type === 'message') messages.push(ev.data.message);
      else if (ev.type === 'task.created') lastTask = { ...ev.data.task };
      else if (ev.type === 'task.state' && lastTask && ev.data.taskId === lastTask.id) {
        lastTask.state = ev.data.to;
        lastTask.stopReason = ev.data.reason;
        if (typeof ev.data.stepIndex === 'number') lastTask.stepIndex = ev.data.stepIndex;
      }
    }

    let recoveredFrom = null;
    if (lastTask && !isTerminal(lastTask.state) && lastTask.state !== TaskState.READY && lastTask.state !== TaskState.WAITING && lastTask.state !== TaskState.PAUSED) {
      recoveredFrom = lastTask.state;
      lastTask.state = TaskState.INTERRUPTED;
      lastTask.stopReason = 'process-restart';
      events.append('task.state', {
        taskId: lastTask.id,
        from: recoveredFrom,
        to: TaskState.INTERRUPTED,
        reason: 'process-restart',
        stepIndex: lastTask.stepIndex,
      });
    }

    return {
      id,
      dir,
      meta,
      events,
      messages,
      artifactDir: artifactDirOf(id),
      lastTask,
      badLines,
      recoveredFrom,
    };
  }

  function list(limit = 30) {
    if (!fs.existsSync(sessionsDir)) return [];
    const ids = fs.readdirSync(sessionsDir).filter((n) => fs.statSync(path.join(sessionsDir, n)).isDirectory());
    return ids
      .map((id) => {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(sessionsDir, id, 'meta.json'), 'utf8'));
          const t = sessionTitle(id);
          return {
            id,
            createdAt: meta.createdAt,
            model: meta.model?.model,
            workspace: meta.workspace,
            title: t.title,
            messageCount: t.messageCount,
          };
        } catch {
          return { id, createdAt: null, title: null, messageCount: 0 };
        }
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit);
  }

  function sessionTitle(id) {
    const file = path.join(dirOf(id), 'events.jsonl');
    if (!fs.existsSync(file)) return { title: null, messageCount: 0 };
    let st;
    try { st = fs.statSync(file); } catch { return { title: null, messageCount: 0 }; }

    const cached = titleCache.get(id);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return { title: cached.title, messageCount: cached.messageCount };
    }

    const HEAD_BYTES = 32 * 1024;
    let title = null;
    let messageCount = 0;
    let fd = null;
    try {
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(Math.min(HEAD_BYTES, st.size));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      for (const ln of buf.slice(0, n).toString('utf8').split('\n')) {
        if (!ln.trim()) continue;
        let e;
        try { e = JSON.parse(ln); } catch { continue; }
        if (e.type !== 'message') continue;
        messageCount += 1;
        if (!title && e.data?.message?.role === 'user') {
          const c = e.data.message.content;
          if (typeof c === 'string' && c.trim()) {
            const one = c.replace(/\s+/g, ' ').trim();
            title = one.length > 48 ? one.slice(0, 48) + '…' : one;
          }
        }
      }
    } catch {
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }

    const truncated = st.size > HEAD_BYTES;
    titleCache.set(id, { mtimeMs: st.mtimeMs, size: st.size, title, messageCount: truncated ? -1 : messageCount });
    return { title, messageCount: truncated ? -1 : messageCount };
  }

  function findTask(taskId) {
    if (!fs.existsSync(sessionsDir)) return null;
    const ids = fs.readdirSync(sessionsDir).filter((n) => fs.statSync(path.join(sessionsDir, n)).isDirectory());
    for (const id of ids) {
      const evFile = path.join(dirOf(id), 'events.jsonl');
      if (!fs.existsSync(evFile)) continue;
      const { events: all } = createEventStore(evFile).readAll();
      const created = all.find((e) => e.type === 'task.created' && e.data?.task?.id === taskId);
      if (!created) continue;

      const session = open(id);
      if (!session) continue;

      const { events: fresh } = session.events.readAll();

      const task = { ...created.data.task };
      for (const ev of fresh) {
        if (ev.type === 'task.state' && ev.data?.taskId === taskId) {
          task.state = ev.data.to;
          task.stopReason = ev.data.reason;
          if (typeof ev.data.stepIndex === 'number') task.stepIndex = ev.data.stepIndex;
        }
        if (ev.type === 'task.completed' && ev.data?.taskId === taskId && ev.data.result !== undefined) {
          task.result = ev.data.result;
        }
      }
      return { session, task };
    }
    return null;
  }

  function statusOf(id) {
    const dir = dirOf(id);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) return null;
    const evFile = path.join(dir, 'events.jsonl');

    let st = null;
    try { st = fs.existsSync(evFile) ? fs.statSync(evFile) : null; } catch { /* ignore */ }
    const cached = statusCache.get(id);
    if (cached && st && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.data;

    const { events: all } = createEventStore(evFile).readAll();

    let task = null;
    let lastState = null;
    let lastCtx = null;
    let lastReq = null;
    let lastDone = null;
    let lastUsage = null;
    let lastMetrics = null;
    let lastTool = null;
    let finishedAt = null;
    const toolCalledIds = new Set();
    const toolCompletedIds = new Set();
    const toolFailedIds = new Set();
    let requestCount = 0;

    for (const ev of all) {
      const d = ev.data || {};
      switch (ev.type) {
        case 'task.created':
          if (d.task) task = { ...d.task };
          break;
        case 'task.state':
          if (task && d.taskId === task.id) {
            task.state = d.to;
            if (typeof d.stepIndex === 'number') task.stepIndex = d.stepIndex;
            task.stopReason = d.reason ?? null;
            lastState = { ts: ev.ts, ...d };
            if (isTerminal(d.to)) finishedAt = ev.ts;
          }
          break;
        case 'step.started':
          if (task && d.taskId === task.id && typeof d.step === 'number') task.stepIndex = d.step;
          break;
        case 'context.built':
          if (!task || d.taskId === task.id) lastCtx = { ts: ev.ts, ...d };
          break;
        case 'model.request':
          if (!task || d.taskId === task.id) { lastReq = { ts: ev.ts, ...d }; requestCount += 1; }
          break;
        case 'model.done':
          if (!task || d.taskId === task.id) lastDone = { ts: ev.ts, ...d };
          break;
        case 'usage':
          if (!task || d.taskId === task.id) lastUsage = { ts: ev.ts, ...d };
          break;
        case 'task.metrics':
          if (task && d.taskId === task.id) lastMetrics = d;
          break;
        case 'tool.call':
          if (!task || d.taskId === task.id) {
            lastTool = { ts: ev.ts, ...d };
            if (d.id) toolCalledIds.add(d.id);
          }
          break;
        case 'tool.result':
          if (!task || d.taskId === task.id) {
            if (d.id) {
              if (d.outcome === 'COMPLETED') toolCompletedIds.add(d.id);
              else toolFailedIds.add(d.id);
            }
          }
          break;
        default:
          break;
      }
    }

    const lastEvent = all.length ? all[all.length - 1] : null;
    // 缺失/不可用 usage 在事件流里仍可能带 0 占位；只有实测或明确 measured/partial 才向界面报 Token 数值。
    const usageReported = Boolean(lastUsage && (
      lastUsage.source === 'measured'
      || lastUsage.status === 'measured'
      || lastUsage.status === 'partial'
      || Number(lastUsage.total_tokens) > 0
    ));
    const startedAt = task?.createdAt ?? null;
    const durationMs = lastMetrics?.durationMs
      ?? (startedAt && finishedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : null);

    const data = {
      sessionId: id,
      updatedAt: lastEvent?.ts ?? null,
      task: task ? {
        id: task.id,
        state: task.state ?? null,
        goal: typeof task.goal === 'string' && task.goal.trim() ? task.goal.trim() : null,
        stepIndex: typeof task.stepIndex === 'number' ? task.stepIndex : null,
        stopReason: task.stopReason ?? null,
        startedAt,
        finishedAt,
        durationMs: Number.isFinite(durationMs) ? durationMs : null,
        steps: lastMetrics?.steps ?? null,
        toolCalls: lastMetrics?.calls ?? toolCalledIds.size,
        toolCompleted: toolCompletedIds.size,
        toolFailures: lastMetrics?.failures ?? toolFailedIds.size,
        currentTool: lastTool?.name ?? null,
        currentToolAt: lastTool?.ts ?? null,
        waitingReason: lastState?.to === TaskState.WAITING ? (lastState.reason ?? null) : null,
      } : null,
      context: lastCtx || lastReq ? {
        estimatedTokens: lastReq?.estimatedTokens ?? null,
        budget: lastCtx?.budget ?? null,
        messageCount: lastCtx?.messageCount ?? null,
        trimmed: typeof lastCtx?.trimmed === 'boolean' ? lastCtx.trimmed : null,
        lastBuiltAt: lastCtx?.ts ?? null,
      } : null,
      runtime: lastDone || lastUsage || requestCount > 0 ? {
        lastRequestAt: lastReq?.ts ?? null,
        lastResponseAt: lastDone?.ts ?? null,
        ttftMs: lastDone?.ttftMs ?? null,
        lastDurationMs: lastDone?.durationMs ?? null,
        finishReason: lastDone?.finishReason ?? null,
        promptTokens: usageReported ? (lastUsage.prompt_tokens ?? null) : null,
        completionTokens: usageReported ? (lastUsage.completion_tokens ?? null) : null,
        totalTokens: usageReported ? (lastUsage.total_tokens ?? null) : null,
        requests: lastUsage?.requests ?? requestCount,
        tokenSource: usageReported ? (lastUsage.source ?? null) : null,
      } : null,
    };

    if (st) statusCache.set(id, { mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  }

  function addMessage(session, message) {
    session.messages.push(message);
    session.events.append('message', { message });
    return message;
  }

  return { root, sessionsDir, artifactsRoot, create, open, list, addMessage, artifactDirOf, findTask, statusOf };
}
