/**
 * 【做什么】会话持久化：目录结构、meta、事件流、消息重建、任务状态恢复。
 * 【为什么存在】P7 要求状态与上下文分离。进程退出后，任务真实状态必须还能从磁盘读回来。
 * 【如何实现】
 *   - 每个会话一个目录：<dataDir>/sessions/<id>/{meta.json, events.jsonl}；artifact 在 <dataDir>/artifacts/<id>/。
 *   - 消息与任务状态全部由 events.jsonl 派生（事件是唯一真相）。
 *   - openSession 时重放事件，得到 messages 与最近任务状态；若有未结束的 RUNNING 任务则标记 INTERRUPTED。
 * 【与谁关联】被 core/loop 与 cli 调用；依赖 core/events。
 * 【不可破坏的约定】
 *   - 不写入任何凭据到 meta。
 *   - 崩溃后不得把"上次 RUNNING"当成还在运行（必须标 INTERRUPTED）。
 *   - 消息顺序必须与事件顺序一致。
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

    // 崩溃恢复（NRF-WO-009 P1 修复）：
    //   RUNNING  → INTERRUPTED（进程退出时正在跑的任务）
    //   WAITING  → 保持 WAITING（等待模型服务恢复的任务，不应被强转 INTERRUPTED；
    //              重启后由 GUI 启动恢复逻辑检查模型状态并决定是否自动恢复）
    //   READY    → 不处理
    //   终态     → 不处理
    let recoveredFrom = null;
    if (lastTask && !isTerminal(lastTask.state) && lastTask.state !== TaskState.READY && lastTask.state !== TaskState.WAITING) {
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
          return { id, createdAt: meta.createdAt, model: meta.model?.model, workspace: meta.workspace };
        } catch {
          return { id, createdAt: null };
        }
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit);
  }

  /**
   * 在所有会话里查找某个任务（续作入口用）。
   * 【为什么不在 open() 里返回全部任务】会话只保留"最近任务"，续作需要按 ID 精确查找历史任务。
   * 【副作用】命中会话会调用 open()，从而触发"上次 RUNNING → INTERRUPTED"的恢复标记，这是正确的。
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

      // 必须用 open() 之后的事件重放：open() 可能刚追加了"RUNNING → INTERRUPTED"的恢复事件，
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

  /** 追加一条消息（写事件 + 内存同步） */
  function addMessage(session, message) {
    session.messages.push(message);
    session.events.append('message', { message });
    return message;
  }

  return { root, sessionsDir, artifactsRoot, create, open, list, addMessage, artifactDirOf, findTask };
}
