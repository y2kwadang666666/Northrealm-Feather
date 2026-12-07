/**
 * 【做什么】定义 Feather Core 的全部状态枚举、错误码与轻量校验工具。
 * 【为什么存在】状态与错误必须全项目唯一来源，禁止各模块自造字符串；否则日志、恢复、审计无法对齐。
 * 【如何实现】纯数据与纯函数，无 I/O。状态迁移表见 CORE_TRANSITIONS。
 * 【与谁关联】被 core/state、core/loop、models/gateway、tools/registry、storage/session 引用。
 * 【不可破坏的约定】
 * - TaskState 七态不可增减；ToolOutcome 五态不可合并（尤其 OUTCOME_UNKNOWN 必须独立）。
 * - 任何终态不得回到 RUNNING（除 INTERRUPTED 经显式恢复）。
 * - 错误必须带 code，禁止抛裸字符串。
 */

//  任务生命周期（CORE_CONTRACTS §1.1）
export const TaskState = Object.freeze({
  READY: 'READY',
  RUNNING: 'RUNNING',
  WAITING: 'WAITING',
  PAUSED: 'PAUSED',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  INTERRUPTED: 'INTERRUPTED',
});

/** 允许的迁移：from → 可去的集合 */
export const CORE_TRANSITIONS = Object.freeze({
  READY: ['RUNNING', 'CANCELLED'],
  RUNNING: ['WAITING', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  WAITING: ['RUNNING', 'PAUSED', 'CANCELLED', 'INTERRUPTED'],
  PAUSED: ['RUNNING', 'CANCELLED'],
  COMPLETED: [],   // 终态
  FAILED: [],      // 终态
  CANCELLED: [],   // 终态
  INTERRUPTED: ['RUNNING'], // 仅显式恢复
});

export const TERMINAL_STATES = Object.freeze(['COMPLETED', 'FAILED', 'CANCELLED']);

/** 工具执行语义（CORE_CONTRACTS §1.2） */
export const ToolOutcome = Object.freeze({
  NOT_STARTED: 'NOT_STARTED',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  OUTCOME_UNKNOWN: 'OUTCOME_UNKNOWN',
  CANCELLED: 'CANCELLED',
});

/** Token 计量来源（CORE_CONTRACTS §1.3） */
export const TokenSource = Object.freeze({
  MEASURED: 'measured',
  ESTIMATED: 'estimated',
  UNAVAILABLE: 'unavailable',
});

/** 结构化错误码（CORE_CONTRACTS §5） */
export const ErrorCode = Object.freeze({
  MODEL_UNAVAILABLE: 'MODEL_UNAVAILABLE',
  MODEL_TIMEOUT: 'MODEL_TIMEOUT',
  MODEL_BAD_REQUEST: 'MODEL_BAD_REQUEST',   // 400：参数/上下文不被后端接受，重试无意义
  MODEL_AUTH_ERROR: 'MODEL_AUTH_ERROR',     // 401/403：密钥或权限问题，重试无意义
  MODEL_NOT_FOUND: 'MODEL_NOT_FOUND',       // 404：端点或模型名错误，重试无意义
  MODEL_RATE_LIMIT: 'MODEL_RATE_LIMIT',     // 429：可退避重试
  MODEL_HTTP_ERROR: 'MODEL_HTTP_ERROR',     // 5xx 与其他非 2xx
  MODEL_BAD_STREAM: 'MODEL_BAD_STREAM',     // SSE 中途断开/畸形帧
  MODEL_INCOMPLETE_TOOL_CALL: 'MODEL_INCOMPLETE_TOOL_CALL',
  TOOL_NOT_FOUND: 'TOOL_NOT_FOUND',
  TOOL_ARG_INVALID: 'TOOL_ARG_INVALID',
  TOOL_TIMEOUT: 'TOOL_TIMEOUT',
  TOOL_FAILED: 'TOOL_FAILED',
  TOOL_DENIED: 'TOOL_DENIED',               // 被权限策略拒绝（未执行）
  CONTEXT_OVERFLOW: 'CONTEXT_OVERFLOW',     // 预算/窗口层面无法容纳（与"结构非法"是两回事）
  PROTOCOL_INVALID: 'PROTOCOL_INVALID',     // 消息结构非法：孤儿工具结果/悬空未结算调用/非法角色
  PATH_DENIED: 'PATH_DENIED',
  CANCELLED: 'CANCELLED',
  CONFIG_INVALID: 'CONFIG_INVALID',
  INTERNAL: 'INTERNAL',
});

/** 结构化错误：所有失败路径统一用这个类型 */
export class FeatherError extends Error {
 /**
 * @param {string} code ErrorCode 之一
 * @param {string} message 人类可读说明
 * @param {object} [detail] 附加结构化信息（会写入事件日志）
 */
  constructor(code, message, detail = undefined) {
    super(message);
    this.name = 'FeatherError';
    this.code = code;
    this.detail = detail;
  }
  toJSON() {
    return { code: this.code, message: this.message, detail: this.detail };
  }
}

/** 判断是否满足某状态迁移 */
export function canTransition(from, to) {
  const allowed = CORE_TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.includes(to);
}

/** 断言状态迁移合法，非法则抛结构错误 */
export function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new FeatherError(
      ErrorCode.INTERNAL,
      `非法状态迁移: ${from} → ${to}`,
      { from, to, allowed: CORE_TRANSITIONS[from] ?? [] },
    );
  }
}

/** 是否为终态 */
export function isTerminal(state) {
  return TERMINAL_STATES.includes(state);
}

/** 轻量对象判空（避免引入依赖） */
export function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
