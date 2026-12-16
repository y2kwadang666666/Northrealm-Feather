/**
 * 【做什么】Tool Registry + Runtime：注册、参数校验、带超时/取消的执行、输出预算控制、完整输出按内容哈希归档。
 * 【为什么存在】P4 要求工具层独立且可校验。模型给出的参数不可信，必须有程序侧 schema 校验与失败语义。
 * 【如何实现】
 * - 参数校验用 JSON Schema 子集（type/required/enum/properties），不引入依赖。
 * - 执行用 Promise.race 三方竞速：handler / 超时 / 取消信号。取消必须能让 for-await 的调用方立刻返回，
 * 同时由 handler 自己负责回收子进程（terminal 已实现）。
 * - 副作用工具超时或被取消 → OUTCOME_UNKNOWN（禁止自动重试）。
 * - 输出超预算 → 截断 + 全文按 sha256 落 artifacts（同内容只落一次，缺陷 D3 修复）+ 标记可回读。
 * 【与谁关联】被 core/loop 调用；具体工具由 tools/fs.mjs、tools/terminal.mjs 注册进来。
 * 【不可破坏的约定】
 * - 任何失败都返回结构化结果，不抛裸异常给循环层。
 * - 不完整工具调用（参数 JSON 未收全）一律拒执行。
 * - 截断不得导致原始输出永久丢失；同内容重复输出不得反复占用磁盘。
 * - 取消后不得继续把"成功"当成结果返回（必须如实标记 CANCELLED / OUTCOME_UNKNOWN）。
 */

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

/**
 * @param {object} o
 * @param {number} [o.maxOutputChars=8000] 回灌模型的输出上限（字符）
 * @param {string} o.artifactDir 完整输出落盘目录
 */
export function createToolRegistry({ maxOutputChars = 8000, artifactDir }) {
  const tools = new Map();
  // 注册表级共享上下文（由调用方在创建后赋值），透传给所有工具 handler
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

 /**
 * 输出预算：超限截断 + 全文按内容哈希落盘。
 * 【去重】同一内容只写一次文件，第二次直接复用 → 同一个大文件反复读不会撑爆磁盘。
 */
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

 //
 // 旧实现：head 取满 maxOutputChars 后再"追加"截断标记 → 实际回灌 =
 // maxOutputChars + 标记长度(~80-120 字符)， 实测 2000 预算实际 2105。
 // 标记本身是发给模型的真实 token 成本，却不在预算内 → 预算语义是"正文上限"
 // 而非"最终发送上限"，Context Builder 预算会低估真实发送量。
 // 修复：预算视为"最终发送上限"——先算标记长度，head 只取
 // maxOutputChars - 标记长度，使 head + 标记 ≤ maxOutputChars（真正的最终上限）。
    const marker = `\n…[已截断：共 ${s.length} 字符，仅显示前 ` +
      `${artifact ? `${path.basename(artifact)}，可用 read_tool_output 按 range 回读` : '（完整输出保存失败）'}]`;
    const headLen = Math.max(0, maxOutputChars - marker.length);
    const head = s.slice(0, headLen);
    return { content: head + marker, truncated: true, artifact, dedup };
  }

 /**
 * 执行一次工具调用。
 * @param {{id:string,name:string,arguments:object,complete?:boolean,rawArguments?:string}} call
 * @param {{ workspace:object, signal?:AbortSignal, log?:Function }} ctx
 * @returns {Promise<{toolCallId:string,name:string,outcome:string,content:string,artifact?:string,truncated?:boolean,dedup?:boolean,error?:object,durationMs:number}>}
 */
  async function execute(call, ctx = {}) {
    const started = performance.now();
 // 【为什么 __subtaskUsage 必须透传】 delegate_task 的 handler 返回
 // { content, __subtaskUsage }，core/loop 在工具执行后读取 result.__subtaskUsage 累加进
 // 父任务总成本。若 done 不把这个内部字段带出去，子任务 token 就永远到不了父 usageTotal，
 // "子任务 token 计入整个任务总成本"（/G25）成为空话。done 只映射固定字段，必须显式保留。
    const done = (outcome, extra = {}) => ({
      toolCallId: call.id,
      name: call.name,
      outcome,
      content: extra.content ?? '',
      artifact: extra.artifact,
      truncated: extra.truncated ?? false,
      dedup: extra.dedup ?? false,
      error: extra.error,
      __subtaskUsage: extra.__subtaskUsage, // 内部字段：父 drive 读取后累加，不进入模型可见 content
      // 产物变化事实（写入/编辑类工具提供 contentChanged 等），
      // 供完成判定判断"是否真的产生了新产物"，不从目录扫描或文本推测。同上，不进入模型可见 content。
      __artifact: extra.__artifact,
      // 视觉反馈附件（render_preview 提供截图 base64），
      // 视觉模型可通过 toOpenAIMessages 展开为 image_url；文本模型不展开。
      // 不进入模型可见 content（text），仅通过 attachments 通道传递。
      __imageAttachments: extra.__imageAttachments,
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

 // 4) 执行前已被取消 → 不要启动任何副作用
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
 // 取消竞速：handler 可能长时间不返回（如命令仍在跑），必须让调用方立刻拿到结果
    const abortPromise = new Promise((_, reject) => {
      if (!ctx.signal) return; // 无信号则永不定局
      onAbort = () => reject(Object.assign(new Error('TOOL_ABORTED'), { __aborted: true }));
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
      // 注入 registry 级共享上下文（如 dataDir），供工具读取
      const handlerCtx = { ...ctx, workspace: ctx.workspace, dataDir: registryDataDir };
      const result = await Promise.race([
        Promise.resolve(def.handler(call.arguments, handlerCtx)),
        timeoutPromise,
        abortPromise,
      ]);
 // handler 主动拒绝（权限策略）→ FAILED + TOOL_DENIED，且必须保证没有产生副作用
      if (result?.denied) {
        return done(ToolOutcome.FAILED, {
          content: result.content ?? '工具被权限策略拒绝。',
          error: { code: ErrorCode.TOOL_DENIED, message: '被权限策略拒绝，未执行' },
        });
      }
 // handler 自己也可能标记取消（命令被终止）→ 不能当成功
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
      // 尊重 handler 返回的 outcome（如 read_attachment 的 FAILED）
      // 此前 bug：registry 无条件返回 COMPLETED，导致 handler 的 outcome: FAILED
      // 被覆盖为 COMPLETED → 调用方（core/loop）误判工具成功。
      const outcome = result?.outcome && result.outcome !== 'COMPLETED' ? result.outcome : ToolOutcome.COMPLETED;
      return done(outcome, {
        content: budgeted.content,
        artifact: result?.artifact ?? budgeted.artifact,
        truncated: budgeted.truncated || Boolean(result?.artifact),
 //
        __subtaskUsage: result?.__subtaskUsage,
        // 透传写入/编辑类工具的产物变化事实（contentChanged 等）。
        __artifact: result?.__artifact,
        // 透传视觉反馈附件（render_preview 的截图），视觉模型展开，文本模型忽略
        __imageAttachments: result?.__imageAttachments,
        dedup: budgeted.dedup,
        error: result?.error ? { code: result.error, message: raw } : undefined,
      });
    } catch (e) {
 // 副作用工具超时/取消：可能已部分生效 → OUTCOME_UNKNOWN，禁止自动重试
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

  // 暴露 setter 供调用方注入共享上下文（如 dataDir）
  function setDataDir(dir) { registryDataDir = dir; }

  return { register, list, get, validateArgs, execute, applyOutputBudget, setDataDir };
}
