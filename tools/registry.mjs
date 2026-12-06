/**
 * 【做什么】Tool Registry + Runtime：注册、参数校验、带超时/取消的执行、输出预算控制。
 * 【为什么存在】P4 要求工具层独立且可校验。模型给出的参数不可信，必须有程序侧 schema 校验与失败语义。
 * 【如何实现】
 *   - 参数校验用 JSON Schema 子集（type/required/enum/properties），不引入依赖。
 *   - 执行用 Promise.race 实现超时；外部 AbortSignal 触发 CANCELLED。
 *   - 副作用工具超时/中断 → OUTCOME_UNKNOWN（禁止自动重试）。
 *   - 输出超预算 → 截断 + 全文落 artifacts + 标记可回读。
 * 【与谁关联】被 core/loop 调用；具体工具由 tools/fs.mjs、tools/terminal.mjs 注册进来自。
 * 【不可破坏的约定】
 *   - 任何失败都返回结构化结果，不抛裸异常给循环层。
 *   - 不完整工具调用（参数 JSON 未收全）一律拒执行。
 *   - 截断不得导致原始输出永久丢失。
 */

import fs from 'node:fs';
import path from 'node:path';
import { ToolOutcome, ErrorCode } from '../core/contracts.mjs';

/**
 * @param {object} o
 * @param {number} [o.maxOutputChars=8000] 回灌模型的输出上限（字符）
 * @param {string} o.artifactDir 完整输出落盘目录
 */
export function createToolRegistry({ maxOutputChars = 8000, artifactDir }) {
  const tools = new Map();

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

  /** JSON Schema 子集校验 */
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

  /** 输出预算：超限截断 + 全文落盘 */
  function applyOutputBudget(text, toolName) {
    const s = typeof text === 'string' ? text : String(text ?? '');
    if (s.length <= maxOutputChars) {
      return { content: s, truncated: false, artifact: undefined };
    }
    fs.mkdirSync(artifactDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(artifactDir, `${toolName}-${stamp}.txt`);
    let artifact;
    try {
      fs.writeFileSync(file, s, 'utf8');
      artifact = file;
    } catch {
      artifact = undefined;
    }
    const head = s.slice(0, maxOutputChars);
    const marker = `\n…[已截断：共 ${s.length} 字符，仅显示前 ${maxOutputChars}` +
      `${artifact ? `；完整输出见 artifact，可用 read_tool_output 回读` : '；完整输出保存失败'}]`;
    return { content: head + marker, truncated: true, artifact };
  }

  /**
   * 执行一次工具调用。
   * @param {{id:string,name:string,arguments:object,complete?:boolean,rawArguments?:string}} call
   * @param {{ workspace:object, signal?:AbortSignal, log?:Function }} ctx
   * @returns {Promise<{toolCallId:string,name:string,outcome:string,content:string,artifact?:string,truncated?:boolean,error?:object,durationMs:number}>}
   */
  async function execute(call, ctx = {}) {
    const started = performance.now();
    const done = (outcome, extra = {}) => ({
      toolCallId: call.id,
      name: call.name,
      outcome,
      content: extra.content ?? '',
      artifact: extra.artifact,
      truncated: extra.truncated ?? false,
      error: extra.error,
      durationMs: Math.round(performance.now() - started),
    });

    // 1) 参数未收全 → 拒执行
    if (call.complete === false) {
      return done(ToolOutcome.FAILED, {
        content: '工具未被调用：函数参数不是完整合法 JSON，请重新给出完整参数。',
        error: { code: ErrorCode.MODEL_INCOMPLETE_TOOL_CALL, message: '参数 JSON 不完整', raw: call.rawArguments },
      });
    }

    // 2) 未知工具
    const def = tools.get(call.name);
    if (!def) {
      return done(ToolOutcome.FAILED, {
        content: `未知工具：${call.name}。可用工具见系统提示中的工具列表。`,
        error: { code: ErrorCode.TOOL_NOT_FOUND, message: call.name },
      });
    }

    // 3) 参数校验
    const errs = validateArgs(def, call.arguments);
    if (errs.length) {
      return done(ToolOutcome.FAILED, {
        content: `参数错误：${errs.join('；')}。请修正后重试。`,
        error: { code: ErrorCode.TOOL_ARG_INVALID, message: errs.join(';'), args: call.arguments },
      });
    }

    // 4) 执行（超时 + 取消）
    if (ctx.signal?.aborted) {
      return done(ToolOutcome.NOT_STARTED, {
        content: '工具未执行：调用已被取消。',
        error: { code: ErrorCode.CANCELLED, message: '执行前已取消' },
      });
    }

    const timeoutMs = def.timeoutMs;
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('TOOL_TIMEOUT'), { __timeout: true })), timeoutMs);
    });

    try {
      const result = await Promise.race([
        Promise.resolve(def.handler(call.arguments, { ...ctx, workspace: ctx.workspace })),
        timeoutPromise,
      ]);
      const raw = result?.content ?? '';
      const budgeted = applyOutputBudget(raw, def.name);
      return done(ToolOutcome.COMPLETED, {
        content: budgeted.content,
        artifact: result?.artifact ?? budgeted.artifact,
        truncated: budgeted.truncated || Boolean(result?.artifact),
      });
    } catch (e) {
      // 副作用工具超时：可能已部分生效 → OUTCOME_UNKNOWN，禁止自动重试
      if (e?.__timeout) {
        const outcome = def.sideEffect ? ToolOutcome.OUTCOME_UNKNOWN : ToolOutcome.FAILED;
        return done(outcome, {
          content: def.sideEffect
            ? `工具超时（${timeoutMs}ms）。该操作可能已部分生效，结果未知；在确认真实状态前不要重复执行。`
            : `工具超时（${timeoutMs}ms），未产生结果。`,
          error: { code: ErrorCode.TOOL_TIMEOUT, message: `超时 ${timeoutMs}ms`, sideEffect: def.sideEffect },
        });
      }
      if (e?.code === ErrorCode.CANCELLED || e?.name === 'AbortError') {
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
    }
  }

  return { register, list, get, validateArgs, execute, applyOutputBudget };
}
