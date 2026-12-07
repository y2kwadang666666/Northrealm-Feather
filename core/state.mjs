/**
 * 【做什么】任务状态机：创建 Task 并执行受控状态迁移，每次迁移写入事件。
 * 【为什么存在】V1.0 §6.3 / WO P3.2：任务状态必须来自真实事件，模型说"完成"不算完成；禁止用布尔值表示生命周期。
 * 【如何实现】迁移前用 contracts.assertTransition 校验；迁移时更新 updatedAt 并 append 'task.state' 事件。
 * 【与谁关联】core/loop 持有 Task；storage/session 负责持久化；CLI 展示状态。
 * 【不可破坏的约定】
 * - 终态（COMPLETED/FAILED/CANCELLED）不得再迁出。
 * - 每次迁移必须落事件，否则恢复时状态会丢。
 * - stopReason 只有失败/中断/预算耗尽时才写，正常完成写 'completed'。
 */

import { TaskState, assertTransition, isTerminal, FeatherError, ErrorCode } from './contracts.mjs';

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

/**
 * 迁移任务状态。
 * @param {object} task
 * @param {string} to 目标状态（TaskState 之一）
 * @param {{ reason?: string, events?: {append:Function} }} [opt]
 */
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
 // 非终态迁移（READY→RUNNING 等）没有 stopReason，必须用调用方给的 reason，
 // 否则审计链上会留下 reason:undefined 的断点（缺陷 D4）
    reason: opt.reason ?? task.stopReason,
    stepIndex: task.stepIndex,
  });

  return task;
}

/** 是否已结束（终态） */
export function isTaskDone(task) {
  return isTerminal(task.state);
}

export { newId };
