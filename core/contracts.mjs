// Shared type definitions and contracts between core modules.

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

export const CORE_TRANSITIONS = Object.freeze({
  READY: ['RUNNING', 'CANCELLED'],
  RUNNING: ['WAITING', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  WAITING: ['RUNNING', 'PAUSED', 'CANCELLED', 'INTERRUPTED'],
  PAUSED: ['RUNNING', 'CANCELLED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
  INTERRUPTED: ['RUNNING'],
});

export const TERMINAL_STATES = Object.freeze(['COMPLETED', 'FAILED', 'CANCELLED']);

export const ToolOutcome = Object.freeze({
  NOT_STARTED: 'NOT_STARTED',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  OUTCOME_UNKNOWN: 'OUTCOME_UNKNOWN',
  CANCELLED: 'CANCELLED',
});

export const TokenSource = Object.freeze({
  MEASURED: 'measured',
  ESTIMATED: 'estimated',
  UNAVAILABLE: 'unavailable',
});

export const ErrorCode = Object.freeze({
  MODEL_UNAVAILABLE: 'MODEL_UNAVAILABLE',
  MODEL_TIMEOUT: 'MODEL_TIMEOUT',
  MODEL_BAD_REQUEST: 'MODEL_BAD_REQUEST',
  MODEL_AUTH_ERROR: 'MODEL_AUTH_ERROR',
  MODEL_NOT_FOUND: 'MODEL_NOT_FOUND',
  MODEL_RATE_LIMIT: 'MODEL_RATE_LIMIT',
  MODEL_HTTP_ERROR: 'MODEL_HTTP_ERROR',
  MODEL_BAD_STREAM: 'MODEL_BAD_STREAM',
  MODEL_INCOMPLETE_TOOL_CALL: 'MODEL_INCOMPLETE_TOOL_CALL',
  TOOL_NOT_FOUND: 'TOOL_NOT_FOUND',
  TOOL_ARG_INVALID: 'TOOL_ARG_INVALID',
  TOOL_TIMEOUT: 'TOOL_TIMEOUT',
  TOOL_FAILED: 'TOOL_FAILED',
  TOOL_DENIED: 'TOOL_DENIED',
  CONTEXT_OVERFLOW: 'CONTEXT_OVERFLOW',
  PROTOCOL_INVALID: 'PROTOCOL_INVALID',
  PATH_DENIED: 'PATH_DENIED',
  CANCELLED: 'CANCELLED',
  CONFIG_INVALID: 'CONFIG_INVALID',
  INTERNAL: 'INTERNAL',
});

export class FeatherError extends Error {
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

export function canTransition(from, to) {
  const allowed = CORE_TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.includes(to);
}

export function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new FeatherError(
      ErrorCode.INTERNAL,
      `非法状态迁移: ${from} → ${to}`,
      { from, to, allowed: CORE_TRANSITIONS[from] ?? [] },
    );
  }
}

export function isTerminal(state) {
  return TERMINAL_STATES.includes(state);
}
