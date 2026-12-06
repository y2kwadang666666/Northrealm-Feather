/**
 * 【做什么】核心纯逻辑单元测试：状态机、Token 预算、裁剪保护、路径边界。
 * 【为什么存在】P10.1 要求覆盖状态转换/预算/路径安全。这些是最容易被改坏的底层不变量。
 * 【如何实现】node:test + node:assert，无第三方依赖。
 * 【与谁关联】core/contracts、core/state、core/budget、runtime/paths。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

import { TaskState, canTransition, assertTransition, isTerminal, FeatherError } from '../core/contracts.mjs';
import { createTask, transitionTask } from '../core/state.mjs';
import { estimateText, computeBudget, planTrim, groupUnits } from '../core/budget.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

test('状态机：合法迁移通过', () => {
  const task = createTask({ sessionId: 's1', goal: 'g' });
  assert.equal(task.state, TaskState.READY);
  transitionTask(task, TaskState.RUNNING);
  assert.equal(task.state, TaskState.RUNNING);
  transitionTask(task, TaskState.COMPLETED);
  assert.equal(task.state, TaskState.COMPLETED);
  assert.equal(task.stopReason, 'completed');
});

test('状态机：终态不得回到 RUNNING', () => {
  const task = createTask({ sessionId: 's1', goal: 'g' });
  transitionTask(task, TaskState.RUNNING);
  transitionTask(task, TaskState.FAILED, { reason: 'boom' });
  assert.equal(isTerminal(task.state), true);
  assert.throws(() => transitionTask(task, TaskState.RUNNING), FeatherError);
  assert.equal(canTransition(TaskState.COMPLETED, TaskState.RUNNING), false);
});

test('状态机：INTERRUPTED 可显式恢复', () => {
  assert.doesNotThrow(() => assertTransition(TaskState.INTERRUPTED, TaskState.RUNNING));
  assert.throws(() => assertTransition(TaskState.CANCELLED, TaskState.RUNNING), FeatherError);
});

test('Token 估算：分内容类型、偏保守、单调、标注 estimated（§P9.1 校准）', () => {
  assert.equal(estimateText('').tokens, 0);
  // 单调性：更长的文本估算不会更小
  assert.ok(estimateText('abcdefgh').tokens >= estimateText('abcd').tokens);
  // 偏保守（宁多勿少）：CJK/数字等 token 密度高的内容，估算应 ≥ chars/4 旧值
  assert.ok(estimateText('中文').tokens >= 1, 'CJK 估算应偏保守');
  // 标注 estimated（是估算不是实测）
  assert.equal(estimateText('中文').source, 'estimated');
  assert.equal(estimateText('abcd').source, 'estimated');
});

test('动态预算：随窗口缩放，不适用只适合大窗口的固定预留', () => {
  const small = computeBudget({ window: 8192 });
  const mid = computeBudget({ window: 32768 });
  const big = computeBudget({ window: 262144 });
  assert.ok(small.outputReserve >= 1024);
  assert.ok(small.safety >= 512);
  // 预留必须随窗口增长（不能是固定值）
  assert.ok(mid.outputReserve > small.outputReserve);
  assert.ok(big.outputReserve > mid.outputReserve);
  assert.ok(small.safety < big.safety);
  assert.equal(small.fits, true);
});

test('动态预算：输出预留不得超过指定 maxOutputTokens', () => {
  const b = computeBudget({ window: 262144, maxOutputTokens: 2048 });
  assert.equal(b.outputReserve, 2048);
});

test('动态预算：超大历史导致不 fit', () => {
  const b = computeBudget({ window: 8192, historyTokens: 20000 });
  assert.equal(b.fits, false);
  assert.ok(b.available < 0);
});

test('裁剪：保护 system 与首条 user，且不拆 tool 轮次', () => {
  const messages = [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'GOAL 原始目标' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'X'.repeat(4000) },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'later' },
  ];
  // 预算极小，强制裁剪
  const out = planTrim({ messages, historyBudget: 50 });
  assert.ok(out.dropped > 0, '应当发生裁剪');

  const keptRoles = out.messages.map((m) => m.role);
  assert.equal(keptRoles[0], 'system', 'system 必须保留');
  assert.ok(out.messages.some((m) => m.content === 'GOAL 原始目标'), '用户原始目标必须保留');

  // tool_call 与 tool_result 必须成对出现或都不出现
  const hasAssistantCall = out.messages.some((m) => Array.isArray(m.tool_calls) && m.tool_calls.length);
  const hasToolResult = out.messages.some((m) => m.role === 'tool');
  assert.equal(hasAssistantCall, hasToolResult, 'tool_call 与 tool_result 必须配对');
});

test('分组：把 assistant(tool_calls) 与其 tool 结果归为一个单元', () => {
  const units = groupUnits([
    { role: 'user', content: 'u' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a1', name: 'x', arguments: {} }] },
    { role: 'tool', tool_call_id: 'a1', content: 'r1' },
    { role: 'assistant', content: 'done' },
  ]);
  assert.equal(units.length, 3);
  assert.equal(units[1].kind, 'tool_round');
  assert.equal(units[1].messages.length, 2);
});

test('路径守卫：拒绝 ../ 穿越', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-ws-'));
  const guard = createWorkspaceGuard(dir);
  assert.throws(() => guard.resolve('../../etc/passwd'), (e) => e.code === 'PATH_DENIED');
  assert.throws(() => guard.resolve('a/../../outside.txt'), (e) => e.code === 'PATH_DENIED');
});

test('路径守卫：拒绝工作空间外的绝对路径', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-ws-'));
  const guard = createWorkspaceGuard(dir);
  const outside = path.join(os.tmpdir(), 'definitely-outside.txt');
  assert.throws(() => guard.resolve(outside), (e) => e.code === 'PATH_DENIED');
});

test('路径守卫：允许工作空间内的相对路径', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-ws-'));
  fs.writeFileSync(path.join(dir, 'ok.txt'), 'hi');
  const guard = createWorkspaceGuard(dir);
  const abs = guard.resolve('ok.txt');
  assert.equal(fs.existsSync(abs), true);
  assert.equal(guard.relative(abs), 'ok.txt');
});
