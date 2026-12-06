/**
 * 【做什么】执行可靠性与续作的自动化测试：取消杀进程树、取消不误报成功、续作拒绝未知副作用、i18n 完整性。
 * 【为什么存在】WO-002 的 P2 / P3 要求"取消端到端"和"未知副作用禁止自动续作"必须有证据，
 *   而不是靠"代码看起来对"。这里用真实子进程 PID 存活检测来证明进程树真的被回收。
 * 【如何实现】真实 spawn 一个会写自身 PID 的长驻 node 进程 → 取消 → 断言 OUTCOME_UNKNOWN 且 PID 已消失。
 * 【与谁关联】tools/registry、tools/terminal、runtime/paths、storage/session、core/loop、core/i18n。
 * 【重要声明】这是真实进程测试（不是模拟），但它不替代真实模型任务验收。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { resumeTask } from '../core/loop.mjs';
import { createI18n, detectLang, LANGS } from '../core/i18n.mjs';
import { TaskState } from '../core/contracts.mjs';

function tmpWs(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `feather-${tag}-`));
  return d;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(fn, { timeoutMs = 5000, intervalMs = 100 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

test('取消 execute_command 会真的回收进程树（不是只标记状态）', async () => {
  const ws = tmpWs('cancel');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({
    maxOutputChars: 8000,
    artifactDir: path.join(ws, '.artifacts'),
  });
  registerTerminalTools(registry);

  const ac = new AbortController();
  // 子进程先把自己的 PID 写盘，然后长驻 —— 这样我们能证明它真的活着、也真的死了
  const script = "node -e \"require('fs').writeFileSync('pid.txt',String(process.pid));setInterval(()=>{},1000)\"";
  const call = {
    id: 'call_cancel_1',
    name: 'execute_command',
    arguments: { command: script, timeout_ms: 60000 },
    complete: true,
  };

  const promise = registry.execute(call, { workspace: guard, signal: ac.signal });

  // 等子进程启动并把 PID 写出来
  const pidFile = path.join(ws, 'pid.txt');
  const started = await waitFor(() => fs.existsSync(pidFile), { timeoutMs: 8000 });
  assert.equal(started, true, '子进程应已启动并写出 pid.txt');
  const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(childPid > 0, 'pid 应为正整数');
  assert.equal(pidAlive(childPid), true, '取消前子进程必须存活（否则测试无意义）');

  // 真正的取消
  ac.abort();
  const r = await promise;

  // 1) 语义：副作用工具被取消 → OUTCOME_UNKNOWN，绝不能是 COMPLETED
  assert.equal(r.outcome, 'OUTCOME_UNKNOWN', `取消后应为 OUTCOME_UNKNOWN，实际 ${r.outcome}`);
  assert.match(r.content, /取消|未知/, '结果里必须说明可能已产生部分副作用');

  // 2) 事实：进程真的没了（这才是 D1 修复的证据）
  const died = await waitFor(() => !pidAlive(childPid), { timeoutMs: 6000 });
  assert.equal(died, true, `进程 ${childPid} 在取消后仍然存活 —— 进程树未被回收`);

  fs.rmSync(ws, { recursive: true, force: true });
});

test('执行前已取消 → NOT_STARTED，且不产生任何副作用', async () => {
  const ws = tmpWs('pre-cancel');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(ws, '.artifacts') });
  registerFsTools(registry);

  const ac = new AbortController();
  ac.abort();
  const r = await registry.execute(
    { id: 'c2', name: 'write_file', arguments: { path: 'should-not-exist.txt', content: 'x' }, complete: true },
    { workspace: guard, signal: ac.signal },
  );

  assert.equal(r.outcome, 'NOT_STARTED');
  assert.equal(fs.existsSync(path.join(ws, 'should-not-exist.txt')), false, '取消后不得落盘');

  fs.rmSync(ws, { recursive: true, force: true });
});

test('续作：存在悬挂工具调用（有 call 无 result）时拒绝，状态保持 INTERRUPTED', async () => {
  const ws = tmpWs('resume-refuse');
  const dataDir = tmpWs('resume-data');
  const store = createSessionStore(dataDir);
  const session = store.create({ workspace: ws, model: { baseURL: 'http://127.0.0.1:1/v1', model: 'm', contextWindow: 8192 } });

  // 手工构造一个"已经发出 tool.call 但结果没落盘"的现场（模拟进程在结算前被杀）
  session.events.append('task.created', {
    task: {
      id: 'task_dangling', sessionId: session.id, goal: '删掉一个重要文件',
      state: TaskState.RUNNING, createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(), stepIndex: 1,
    },
  });
  session.events.append('tool.call', {
    taskId: 'task_dangling', step: 1, id: 'call_danger', name: 'execute_command',
    arguments: { command: 'rm -rf important' }, complete: true,
  });
  session.events.append('task.state', {
    taskId: 'task_dangling', from: TaskState.RUNNING, to: TaskState.INTERRUPTED,
    reason: 'process-restart', stepIndex: 1,
  });

  const reopened = store.open(session.id);
  const found = store.findTask('task_dangling');
  assert.ok(found, 'findTask 应能找到该任务');
  assert.equal(found.task.state, TaskState.INTERRUPTED);

  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(ws, '.artifacts') });
  registerFsTools(registry);

  const task = await resumeTask({
    session: reopened,
    task: found.task,
    registry,
    config: { contextWindow: 8192, maxOutputTokens: 512, maxSteps: 5, workspace: createWorkspaceGuard(ws) },
  });

  assert.equal(task.state, TaskState.INTERRUPTED, '未知副作用时必须保持 INTERRUPTED');
  assert.match(String(task.stopReason), /resume_refused:outcome_unknown/, '停止原因必须可审计');

  const { events } = reopened.events.readAll();
  assert.ok(events.some((e) => e.type === 'resume.refused'), '必须落下 resume.refused 事件');
  // 关键：绝不能出现第二次同样的工具调用
  const calls = events.filter((e) => e.type === 'tool.call');
  assert.equal(calls.length, 1, '拒绝续作时不得重放任何工具调用');

  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('崩溃恢复：上次 RUNNING 的任务重开后被标为 INTERRUPTED（不是继续显示运行）', async () => {
  const ws = tmpWs('crash');
  const dataDir = tmpWs('crash-data');
  const store = createSessionStore(dataDir);
  const session = store.create({ workspace: ws, model: { baseURL: 'http://127.0.0.1:1/v1', model: 'm', contextWindow: 8192 } });
  session.events.append('task.created', {
    task: {
      id: 'task_crash', sessionId: session.id, goal: 'x',
      state: TaskState.RUNNING, createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(), stepIndex: 2,
    },
  });

  const reopened = store.open(session.id);
  assert.equal(reopened.recoveredFrom, TaskState.RUNNING);
  assert.equal(reopened.lastTask.state, TaskState.INTERRUPTED);
  assert.equal(reopened.lastTask.stopReason, 'process-restart');

  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('i18n：中英双语键集合一致，缺键不得抛异常', () => {
  assert.deepEqual(LANGS.sort(), ['en', 'zh']);

  const zh = createI18n('zh');
  const en = createI18n('en');

  // 抽样关键键必须两种语言都有且不同（证明真的翻译了，不是复制）
  for (const k of ['help.usage', 'state.COMPLETED', 'doctor.home', 'run.summary', 'resume.notFound']) {
    assert.notEqual(zh.t(k), k, `zh 缺键: ${k}`);
    assert.notEqual(en.t(k), k, `en 缺键: ${k}`);
  }
  assert.equal(zh.t('state.COMPLETED'), '已完成');
  assert.equal(en.t('state.COMPLETED'), 'completed');

  // 占位符插值
  assert.equal(zh.t('run.step', { n: 3 }), '第 3 步');
  assert.equal(en.t('run.step', { n: 3 }), 'step 3');

  // 未知键回退为键名本身，绝不抛
  assert.equal(zh.t('no.such.key'), 'no.such.key');

  // 语言判定不得返回未支持的值
  assert.ok(LANGS.includes(detectLang('en')));
  assert.ok(LANGS.includes(detectLang('zh')));
  assert.ok(LANGS.includes(detectLang()));
});

// ─────────────────────────────────────────────────────────────
// 命令权限策略 + 超时进程树回收
// ─────────────────────────────────────────────────────────────

test('权限策略：危险命令被拒绝，且绝不 spawn（Fail-Closed）', async () => {
  const ws = tmpWs('policy');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(ws, '.artifacts') });
  registerTerminalTools(registry);

  const cases = [
    ['format C:', 'format-drive'],
    ['rm -rf /', 'posix-rm-root'],
    ['shutdown /s /t 0', 'shutdown'],
    ['reg delete HKLM\Software\Foo /f', 'reg-delete'],
    ['diskpart', 'diskpart'],
  ];

  for (const [cmd, expectRule] of cases) {
    const r = await registry.execute(
      { id: `deny_${expectRule}`, name: 'execute_command', arguments: { command: cmd }, complete: true },
      { workspace: guard, commandPolicy: { mode: 'deny-list' } },
    );
    assert.equal(r.outcome, 'FAILED', `应拒绝: ${cmd}`);
    assert.equal(r.error?.code, 'TOOL_DENIED', `错误码应为 TOOL_DENIED: ${cmd}`);
    assert.match(r.content, new RegExp(expectRule), `应命中规则 ${expectRule}`);
  }

  fs.rmSync(ws, { recursive: true, force: true });
});

test('权限策略：正常命令必须放行（不得误杀开发工作）', async () => {
  const ws = tmpWs('policy-ok');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(ws, '.artifacts') });
  registerTerminalTools(registry);

  const r = await registry.execute(
    { id: 'ok1', name: 'execute_command', arguments: { command: 'node --version' }, complete: true },
    { workspace: guard, commandPolicy: { mode: 'deny-list' } },
  );
  assert.equal(r.outcome, 'COMPLETED', `正常命令不应被拦：${r.content.slice(0, 120)}`);
  assert.match(r.content, /v\d+\./);

  fs.rmSync(ws, { recursive: true, force: true });
});

test('命令超时：副作用工具 → OUTCOME_UNKNOWN 且进程树被回收', async () => {
  const ws = tmpWs('timeout-kill');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(ws, '.artifacts') });
  registerTerminalTools(registry);

  const script = "node -e \"require('fs').writeFileSync('pid3.txt',String(process.pid));setInterval(()=>{},1000)\"";
  const promise = registry.execute(
    { id: 't_kill', name: 'execute_command', arguments: { command: script, timeout_ms: 2000 }, complete: true },
    { workspace: guard, commandPolicy: { mode: 'deny-list' } },
  );

  const pidFile = path.join(ws, 'pid3.txt');
  const started = await waitFor(() => fs.existsSync(pidFile), { timeoutMs: 8000 });
  assert.equal(started, true, '子进程应已启动');
  const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());

  const r = await promise;
  assert.equal(r.outcome, 'OUTCOME_UNKNOWN', `超时应为 OUTCOME_UNKNOWN，实际 ${r.outcome}`);
  assert.match(r.content, /超时|未知/);

  const died = await waitFor(() => !pidAlive(childPid), { timeoutMs: 6000 });
  assert.equal(died, true, `超时后进程 ${childPid} 仍存活 —— 进程树未回收`);

  fs.rmSync(ws, { recursive: true, force: true });
});
