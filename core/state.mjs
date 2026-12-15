// State machine: defines and validates task state transitions.

import { TaskState, assertTransition, FeatherError, ErrorCode } from './contracts.mjs';

let counter = 0;
function newId(prefix) {
  counter += 1;
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${t}${r}${counter}`;
}

export function createTask({ sessionId, goal, state = TaskState.READY, id = undefined }) {
  if (!sessionId) throw new FeatherError(ErrorCode.INTERNAL, '创建任务缺少 sessionId');
  const nowIso = new Date().toISOString();
  return {
    id: id ?? newId('task'),
    sessionId,
    goal: String(goal ?? ''),
    state,
    createdAt: nowIso,
    updatedAt: nowIso,
    stepIndex: 0,
    result: undefined,
    stopReason: undefined,
  };
}

export function transitionTask(task, to, opt = {}) {
  const from = task.state;
  assertTransition(from, to);

  task.state = to;
  task.updatedAt = new Date().toISOString();
  if (to === TaskState.COMPLETED) task.stopReason = opt.reason ?? 'completed';
  else if (to === TaskState.FAILED || to === TaskState.INTERRUPTED || to === TaskState.CANCELLED || to === TaskState.WAITING || to === TaskState.PAUSED) {
    task.stopReason = opt.reason ?? to.toLowerCase();
  }

  opt.events?.append('task.state', {
    taskId: task.id,
    from,
    to,
    reason: opt.reason ?? task.stopReason,
    stepIndex: task.stepIndex,
  });

  return task;
}

export { newId };
