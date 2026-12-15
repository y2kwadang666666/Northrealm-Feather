// Tool registry: central directory of all available tools with their schemas and handlers.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ToolOutcome, ErrorCode } from '../core/contracts.mjs';

function sha256Short(text, len = 16) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, len);
}

function safeName(s) {
  return String(s ?? 'tool').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
}

export function createToolRegistry({ maxOutputChars = 8000, artifactDir }) {
  const tools = new Map();
  let registryDataDir = artifactDir ? path.dirname(artifactDir) : null;

  function register(def) {
    if (!def?.name) throw new Error('工具必须有 name');
    if (tools.has(def.name)) throw new Error(`工具重复注册: ${def.name}`);
    tools.set(def.name, {
      name: def.name,
      description: def.description ? String(def.description) : '',
      parameters: def.parameters ?? { type: 'object', properties: {}, required: [] },
      sideEffect: Boolean(def.sideEffect),
      timeoutMs: def.timeoutMs ?? 30000,
      handler: def.handler,
    });
    return def.name;
  }

  function list() { return [...tools.values()]; }
  function get(name) { return tools.get(name); }

  function validateArgs(def, args) {
    const errs = [];
    const schema = def.parameters ?? {};
    const props = schema.properties ?? {};
    const required = schema.required ?? [];

    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return [`参数必须是对象，收到: ${Array.isArray(args) ? 'array' : typeof args}`];
    }
    for (const key of required) {
      if (args[key] === undefined) errs.push(`缺少必填参数: ${key}`);
    }
    for (const [key, val] of Object.entries(args)) {
      const spec = props[key];
      if (!spec) { errs.push(`未知参数: ${key}`); continue; }
      const t = spec.type;
      if (t === 'string' && typeof val !== 'string') errs.push(`${key} 应为 string`);
      else if (t === 'integer' && !Number.isInteger(val)) errs.push(`${key} 应为 integer`);
      else if (t === 'number' && typeof val !== 'number') errs.push(`${key} 应为 number`);
      else if (t === 'boolean' && typeof val !== 'boolean') errs.push(`${key} 应为 boolean`);
      else if (t === 'array' && !Array.isArray(val)) errs.push(`${key} 应为 array`);
      if (Array.isArray(spec.enum) && !spec.enum.includes(val)) {
        errs.push(`${key} 必须是 ${spec.enum.join('|')} 之一`);
      }
    }
    return errs;
  }

  function applyOutputBudget(text, toolName) {
    const s = typeof text === 'string' ? text : String(text ?? '');
    if (s.length <= maxOutputChars) {
      return { content: s, truncated: false, artifact: undefined, dedup: false };
    }

    const hash = sha256Short(s);
    let artifact;
    let dedup = false;
    try {
      fs.mkdirSync(artifactDir, { recursive: true });
      const file = path.join(artifactDir, `${safeName(toolName)}-${hash}.txt`);
      if (fs.existsSync(file)) {
        dedup = true;
      } else {
        fs.writeFileSync(file, s, 'utf8');
      }
      artifact = file;
    } catch {
      artifact = undefined;
    }

    const marker = `\n…[已截断：共 ${s.length} 字符，仅显示前 ` +
      `${artifact ? `${path.basename(artifact)}，可用 read_tool_output 按 range 回读` : '（完整输出保存失败）'}]`;
    const headLen = Math.max(0, maxOutputChars - marker.length);
    const head = s.slice(0, headLen);
    return { content: head + marker, truncated: true, artifact, dedup };
  }

  async function execute(call, ctx = {}) {
    const started = performance.now();
    const done = (outcome, extra = {}) => ({
      toolCallId: call.id,
      name: call.name,
      outcome,
      content: extra.content ?? '',
      artifact: extra.artifact,
      truncated: extra.truncated ?? false,
      dedup: extra.dedup ?? false,
      error: extra.error,
      __subtaskUsage: extra.__subtaskUsage,
      __artifact: extra.__artifact,
      durationMs: Math.round(performance.now() - started),
    });

    if (call.complete === false) {
      return done(ToolOutcome.FAILED, {
        content: '工具未被调用：函数参数不是完整合法 JSON，请重新给出完整参数。',
        error: { code: ErrorCode.MODEL_INCOMPLETE_TOOL_CALL, message: '参数 JSON 不完整', raw: call.rawArguments },
      });
    }

    const def = tools.get(call.name);
    if (!def) {
      return done(ToolOutcome.FAILED, {
        content: `未知工具：${call.name}。可用工具见系统提示中的工具列表。`,
        error: { code: ErrorCode.TOOL_NOT_FOUND, message: call.name },
      });
    }

    const errs = validateArgs(def, call.arguments);
    if (errs.length) {
      return done(ToolOutcome.FAILED, {
        content: `参数错误：${errs.join('；')}。请修正后重试。`,
        error: { code: ErrorCode.TOOL_ARG_INVALID, message: errs.join(';'), args: call.arguments },
      });
    }

    if (ctx.signal?.aborted) {
      return done(ToolOutcome.NOT_STARTED, {
        content: '工具未执行：调用已被取消。',
        error: { code: ErrorCode.CANCELLED, message: '执行前已取消' },
      });
    }

    const timeoutMs = def.timeoutMs;
    let timer;
    let onAbort;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('TOOL_TIMEOUT'), { __timeout: true })), timeoutMs);
    });
    const abortPromise = new Promise((_, reject) => {
      if (!ctx.signal) return;
      onAbort = () => reject(Object.assign(new Error('TOOL_ABORTED'), { __aborted: true }));
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
      const handlerCtx = { ...ctx, workspace: ctx.workspace, dataDir: registryDataDir };
      const result = await Promise.race([
        Promise.resolve(def.handler(call.arguments, handlerCtx)),
        timeoutPromise,
        abortPromise,
      ]);
      if (result?.denied) {
        return done(ToolOutcome.FAILED, {
          content: result.content ?? '工具被权限策略拒绝。',
          error: { code: ErrorCode.TOOL_DENIED, message: '被权限策略拒绝，未执行' },
        });
      }
      if (result?.cancelled || result?.timedOut) {
        const outcome = def.sideEffect ? ToolOutcome.OUTCOME_UNKNOWN : ToolOutcome.CANCELLED;
        const budgeted = applyOutputBudget(result?.content ?? '', def.name);
        return done(outcome, {
          content: budgeted.content,
          artifact: budgeted.artifact,
          truncated: budgeted.truncated,
          dedup: budgeted.dedup,
          error: { code: result.timedOut ? ErrorCode.TOOL_TIMEOUT : ErrorCode.CANCELLED, message: '执行被中断' },
        });
      }
      const raw = result?.content ?? '';
      const budgeted = applyOutputBudget(raw, def.name);
      const outcome = result?.outcome && result.outcome !== 'COMPLETED' ? result.outcome : ToolOutcome.COMPLETED;
      return done(outcome, {
        content: budgeted.content,
        artifact: result?.artifact ?? budgeted.artifact,
        truncated: budgeted.truncated || Boolean(result?.artifact),
        __subtaskUsage: result?.__subtaskUsage,
        __artifact: result?.__artifact,
        dedup: budgeted.dedup,
        error: result?.error ? { code: result.error, message: raw } : undefined,
      });
    } catch (e) {
      if (e?.__timeout) {
        const outcome = def.sideEffect ? ToolOutcome.OUTCOME_UNKNOWN : ToolOutcome.FAILED;
        return done(outcome, {
          content: def.sideEffect
            ? `工具超时（${timeoutMs}ms）。该操作可能已部分生效，结果未知；在确认真实状态前不要重复执行。`
            : `工具超时（${timeoutMs}ms），未产生结果。`,
          error: { code: ErrorCode.TOOL_TIMEOUT, message: `超时 ${timeoutMs}ms`, sideEffect: def.sideEffect },
        });
      }
      if (e?.__aborted || e?.code === ErrorCode.CANCELLED || e?.name === 'AbortError') {
        return done(def.sideEffect ? ToolOutcome.OUTCOME_UNKNOWN : ToolOutcome.CANCELLED, {
          content: def.sideEffect
            ? '工具被取消，可能已部分生效，结果未知；请核验后再决定。'
            : '工具被取消，未产生结果。',
          error: { code: ErrorCode.CANCELLED, message: '已取消' },
        });
      }
      return done(ToolOutcome.FAILED, {
        content: `工具执行失败：${e?.message ?? '未知错误'}`,
        error: { code: e?.code ?? ErrorCode.TOOL_FAILED, message: e?.message ?? String(e), detail: e?.detail },
      });
    } finally {
      clearTimeout(timer);
      if (onAbort) ctx.signal?.removeEventListener?.('abort', onAbort);
    }
  }

  function setDataDir(dir) { registryDataDir = dir; }

  return { register, list, get, validateArgs, execute, applyOutputBudget, setDataDir };
}
