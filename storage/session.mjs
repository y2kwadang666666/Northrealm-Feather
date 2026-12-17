/**
 * 【做什么】会话持久化：目录结构、meta、事件流、消息重建、任务状态恢复。
 * 【为什么存在】P7 要求状态与上下文分离。进程退出后，任务真实状态必须还能从磁盘读回来。
 * 【如何实现】
 * - 每个会话一个目录：<dataDir>/sessions/<id>/{meta.json, events.jsonl}；artifact 在 <dataDir>/artifacts/<id>/。
 * - 消息与任务状态全部由 events.jsonl 派生（事件是唯一真相）。
 * - openSession 时重放事件，得到 messages 与最近任务状态；若有未结束的 RUNNING 任务则标记 INTERRUPTED。
 * 【与谁关联】被 core/loop 与 cli 调用；依赖 core/events。
 * 【不可破坏的约定】
 * - 不写入任何凭据到 meta。
 * - 崩溃后不得把"上次 RUNNING"当成还在运行（必须标 INTERRUPTED）。
 * - 消息顺序必须与事件顺序一致。
 */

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

 // ：会话标题缓存（按 events.jsonl 的 mtime+size 失效）
  const titleCache = new Map();
 // ：状态快照缓存（避免状态面板轮询时反复全量重放事件）
  const statusCache = new Map();

  function dirOf(id) { return path.join(sessionsDir, id); }
  function artifactDirOf(id) {
    const d = path.join(artifactsRoot, id);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

 /** 新建会话 */
  function create({ workspace, model }) {
    const id = `${nowStamp()}-${rand()}`;
    const dir = dirOf(id);
    fs.mkdirSync(dir, { recursive: true });

    const meta = {
      id,
      createdAt: new Date().toISOString(),
      workspace,
 // 注意：不得写入 apiKey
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

 /** 打开已有会话（重放事件） */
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

 // 崩溃恢复（ P1 修复）：
 // RUNNING → INTERRUPTED（进程退出时正在跑的任务）
 // WAITING → 保持 WAITING（等待模型服务恢复的任务，不应被强转 INTERRUPTED；
 // 重启后由 GUI 启动恢复逻辑检查模型状态并决定是否自动恢复）
 // PAUSED → 保持 PAUSED（用户主动暂停，进程重启不应改变其状态；
 // 用户仍可 resume 继续）
 // READY → 不处理
 // 终态 → 不处理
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

 /** 会话列表（最新优先） */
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
 // ：会话标题来自首条用户消息（供左侧导航辨识），不改变既有字段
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

 /**
 * ：从事件日志提取会话标题（首条 role=user 消息的截断）与消息数。
 * 【为什么需要】左侧导航此前只能显示时间戳，多条会话无法辨识。
 * 【如何实现】只读取 events.jsonl 前 32KB（首条消息必在其中）；按 mtime+size 缓存，
 * 避免列表刷新时对每个会话反复读盘。截断发生在字符层面，不破坏 UTF-8。
 * 【与谁关联】被 list 调用；只读事件日志，不写入、不改变事件格式。
 * @returns {{title: string|null, messageCount: number}}
 */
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
        try { e = JSON.parse(ln); } catch { continue; } // 末行可能被截断，跳过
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
 /* 读失败不影响列表 */
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }

 // 消息数被 32KB 截断时不准，标记为 -1 交由调用方按"未知"处理
    const truncated = st.size > HEAD_BYTES;
    titleCache.set(id, { mtimeMs: st.mtimeMs, size: st.size, title, messageCount: truncated ? -1 : messageCount });
    return { title, messageCount: truncated ? -1 : messageCount };
  }

 /**
 * 在所有会话里查找某个任务（续作入口用）。
 * 【为什么不在 open 里返回全部任务】会话只保留"最近任务"，续作需要按 ID 精确查找历史任务。
 * 【副作用】命中会话会调用 open，从而触发"上次 RUNNING → INTERRUPTED"的恢复标记，这是正确的。
 * @returns {{session:object, task:object}|null}
 */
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

 // 必须用 open 之后的事件重放：open 可能刚追加了"RUNNING → INTERRUPTED"的恢复事件，
 // 用调用前的旧数组会拿到 RUNNING，导致续作被"只能续作 INTERRUPTED"错误拒绝。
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

 /**
 * ：会话实时状态快照（右侧状态面板数据源）。
 * 【做什么】把事件日志重放成"当前任务 / 上下文 / 运行时"三组真实指标。
 * 【为什么存在】右侧状态面板必须展示真实数据；没有数据源就必须显示空状态，
 * 绝不允许前端编造模型性能或进度。
 * 【如何实现】单次遍历 events.jsonl，只保留每类事件的"最后一条"，按 mtime+size 缓存。
 * 【与谁关联】被 gui/server.mjs 的 GET /api/sessions/:id/status 调用；
 * 只读事件日志，不写入、不改变事件格式与任务状态。
 * 【不可破坏的约定】所有字段要么是事件里真实出现的值，要么为 null（表示"未知"）。
 * @returns {object|null} 会话不存在时返回 null
 */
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


 /**
 * 【做什么】删除一个会话的磁盘数据：会话目录（meta/events/attachments）与 artifacts 目录。
 * 【为什么需要】此前 DELETE /api/sessions/:id 只删 GUI 内存 Map，磁盘目录仍在，
 *   而 list() 直接读 sessionsDir，被删会话立即重新出现在历史列表里（表现为"对话条无法删除"）。
 * 【如何实现】
 * - id 必须是单段安全目录名：非空、不含路径分隔符、不为 . / ..，且解析后的目录必须是
 *   sessionsDir / artifactsRoot 的直接子目录（Fail-Closed：越界 id 一律拒绝，不删任何东西）。
 * - 仅删除 <sessionsDir>/<id> 与 <artifactsRoot>/<id>；清 titleCache/statusCache 对应项。
 * - 返回 { ok, removed }：removed 表示该会话目录确实存在并被删除；不存在视为无会话（不报错、不越界）。
 * 【与谁关联】被 gui/server.mjs 的 DELETE /api/sessions/:id 调用；与 list/open/statusOf 共用目录约定。
 * 【不可破坏的约定】
 * - 绝不删除 sessionsDir / artifactsRoot 本身或其它会话目录；不跟符号链接越界（rmSync 只作用于已校验路径）。
 * - 不改动其它会话的事件日志，不写入替代格式。
 * @param {string} id
 * @returns {{ok:boolean, removed:boolean, reason?:string}}
 */
  function remove(id) {
    if (typeof id !== 'string' || !id || id === '.' || id === '..'
        || /[\\/]/.test(id) || id.includes('..') || id.includes('\0')) {
      return { ok: false, removed: false, reason: 'invalid session id' };
    }
    const sessionsRoot = path.resolve(sessionsDir);
    const artifactsRootResolved = path.resolve(artifactsRoot);
    const dir = path.resolve(sessionsRoot, id);
    const art = path.resolve(artifactsRootResolved, id);
    if (path.dirname(dir) !== sessionsRoot || path.dirname(art) !== artifactsRootResolved) {
      return { ok: false, removed: false, reason: 'invalid session id' };
    }
    const existed = fs.existsSync(dir);
    if (existed) fs.rmSync(dir, { recursive: true, force: true });
    if (fs.existsSync(art)) fs.rmSync(art, { recursive: true, force: true });
    titleCache.delete(id);
    statusCache.delete(id);
    return { ok: true, removed: existed };
  }

 /** 追加一条消息（写事件 + 内存同步） */
  function addMessage(session, message) {
    session.messages.push(message);
    session.events.append('message', { message });
    return message;
  }

  return { root, sessionsDir, artifactsRoot, create, open, list, remove, addMessage, artifactDirOf, findTask, statusOf };
}
