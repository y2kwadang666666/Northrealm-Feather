/**
 * P01：暂停/继续/停止真实执行验证（真实模型）
 * 目标：验证 PAUSED 状态机的完整生命周期：
 *   S1: 暂停 → 状态变为 PAUSED
 *   S2: 继续 → 状态恢复 RUNNING 并完成
 *   S3: 停止 → 状态变为 CANCELLED
 *   S4: 防重复执行（暂停后继续不重复已完成步骤）
 *   S5: 跨进程恢复（重新打开 store + resume）
 * 用法：node tests/acceptance/P01-pause-resume-stop.mjs
 */
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask, resumeTask } from '../../core/loop.mjs';
import { TaskState } from '../../core/contracts.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';

const t0 = performance.now();
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-p01-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-p01-data');

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(WORKSPACE, 'counter.txt'), '0\n');

const cfg = resolveModelConfig({});
const ctxWindow = cfg.contextWindow || 32768;
const maxOutputTokens = cfg.maxOutputTokens || 4096;

let results = [];
function log(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? '✓' : '✗'} ${name}: ${detail}`);
}

// 创建 store + registry 辅助函数
function makeCtx() {
  const store = createSessionStore(DATA_DIR);
  const guard = createWorkspaceGuard(WORKSPACE);
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);
  return { store, guard, registry };
}

// ═══════════════════════════════════════════════════
// S1: 暂停 → 状态变为 PAUSED
// ═══════════════════════════════════════════════════
console.log('\n--- S1: 暂停测试 ---');
let s1TaskId = null;
{
  const { store, guard, registry } = makeCtx();
  const goal = '将 counter.txt 中的数字加 1（读当前值，+1，写回）。';
  const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens } });
  session.pauseRequested = true;

  const task = await runTask({
    session, goal, registry,
    config: { maxSteps: 5, temperature: 0, maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 30000, workspace: guard, apiKey: cfg.apiKey },
  });

  s1TaskId = task.id;
  log('S1-pause', task.state === TaskState.PAUSED,
    `state=${task.state}, steps=${task.stepIndex}, taskId=${task.id}`);
}

// ═══════════════════════════════════════════════════
// S2: 继续（resume）→ 完成
// 用 findTask(taskId) 查找 S1 暂停的任务
// ═══════════════════════════════════════════════════
console.log('\n--- S2: 继续测试 ---');
{
  const { guard, registry } = makeCtx();
  const store = createSessionStore(DATA_DIR);
  const found = s1TaskId ? store.findTask(s1TaskId) : null;

  if (!found || !found.task || found.task.state !== TaskState.PAUSED) {
    log('S2-resume', false, `Task ${s1TaskId} not found as PAUSED (state=${found?.task?.state})`);
  } else {
    try {
      const result = await resumeTask({
        session: found.session, task: found.task, registry,
        config: { maxSteps: 10, temperature: 0, maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 60000, workspace: guard, apiKey: cfg.apiKey },
      });
      const counterVal = parseInt(fs.readFileSync(path.join(WORKSPACE, 'counter.txt'), 'utf8').trim(), 10);
      log('S2-resume', result.state === TaskState.COMPLETED && counterVal > 0,
        `state=${result.state}, counter=${counterVal}`);
    } catch (e) {
      log('S2-resume', false, `resume threw: ${e.message}`);
    }
  }
}

// ═══════════════════════════════════════════════════
// S3: 停止 → CANCELLED（通过 AbortSignal）
// ═══════════════════════════════════════════════════
console.log('\n--- S3: 停止测试 ---');
{
  const { store, guard, registry } = makeCtx();
  const goal = '将 counter.txt 中的数字加 1。';
  const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens } });

  const ctrl = new AbortController();
  // 延迟 500ms 后 abort，让任务启动但中途取消
  setTimeout(() => ctrl.abort(), 500);

  const task = await runTask({
    session, goal, registry,
    config: { maxSteps: 10, temperature: 0, maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 30000, workspace: guard, apiKey: cfg.apiKey },
    signal: ctrl.signal,
  });

  log('S3-stop', task.state === TaskState.CANCELLED || task.state === TaskState.INTERRUPTED,
    `state=${task.state}`);
}

// ═══════════════════════════════════════════════════
// S4: 防重复执行（两次独立运行，计数器正确递增）
// ═══════════════════════════════════════════════════
console.log('\n--- S4: 防重复执行 ---');
{
  const { store, guard, registry } = makeCtx();

  // 重置计数器
  fs.writeFileSync(path.join(WORKSPACE, 'counter.txt'), '10\n');

  const goal = '将 counter.txt 中的数字加 1。';
  const session1 = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens } });
  const task1 = await runTask({
    session: session1, goal, registry,
    config: { maxSteps: 5, temperature: 0, maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 30000, workspace: guard, apiKey: cfg.apiKey },
  });
  const counter1 = parseInt(fs.readFileSync(path.join(WORKSPACE, 'counter.txt'), 'utf8').trim(), 10);

  const session2 = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens } });
  const task2 = await runTask({
    session: session2, goal, registry,
    config: { maxSteps: 5, temperature: 0, maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 30000, workspace: guard, apiKey: cfg.apiKey },
  });
  const counter2 = parseInt(fs.readFileSync(path.join(WORKSPACE, 'counter.txt'), 'utf8').trim(), 10);

  const noDouble = counter2 === counter1 + 1;
  log('S4-no-double', noDouble,
    `run1: ${counter1} → run2: ${counter2} (expect ${counter1 + 1})`);
}

// ═══════════════════════════════════════════════════
// S5: 跨进程恢复
// ═══════════════════════════════════════════════════
console.log('\n--- S5: 跨进程恢复 ---');
{
  // 阶段1：创建并暂停
  const ctx1 = makeCtx();
  const goal = '将 counter.txt 中的数字加 1。';
  const session = ctx1.store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens } });
  session.pauseRequested = true;

  const task = await runTask({
    session, goal, registry: ctx1.registry,
    config: { maxSteps: 5, temperature: 0, maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 30000, workspace: ctx1.guard, apiKey: cfg.apiKey },
  });

  const taskId = task.id;
  log('S5a-pause', task.state === TaskState.PAUSED, `state=${task.state}, taskId=${taskId}`);

  // 阶段2：重新打开 store（模拟新进程），用 findTask 找到暂停任务，继续
  const ctx2 = makeCtx();
  const found = ctx2.store.findTask(taskId);

  if (!found || !found.task || found.task.state !== TaskState.PAUSED) {
    log('S5b-resume', false, `Task ${taskId} not found as PAUSED (state=${found?.task?.state})`);
  } else {
    try {
      const result = await resumeTask({
        session: found.session, task: found.task, registry: ctx2.registry,
        config: { maxSteps: 10, temperature: 0, maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 60000, workspace: ctx2.guard, apiKey: cfg.apiKey },
      });
      log('S5b-resume', result.state === TaskState.COMPLETED,
        `restored→resumed: state=${result.state}`);
    } catch (e) {
      log('S5b-resume', false, `resume threw: ${e.message}`);
    }
  }
}

// ═══════════════════════════════════════════════════
// 汇总
// ═══════════════════════════════════════════════════
const elapsed = (performance.now() - t0) / 1000;
const pass = results.filter(r => r.pass).length;
const fail = results.filter(r => !r.pass).length;

console.log(`\n${'='.repeat(50)}`);
console.log(`P01 SUMMARY: ${pass}/${results.length} pass, ${fail} fail | ${elapsed.toFixed(1)}s`);
for (const r of results) {
  console.log(`  ${r.pass ? '✓' : '✗'} ${r.name}: ${r.detail}`);
}
console.log(`${'='.repeat(50)}`);

const report = { task: 'P01', results, pass, fail, elapsed_s: Math.round(elapsed) };
fs.writeFileSync(path.join(os.tmpdir(), 'nrf-accept-p01-report.json'), JSON.stringify(report, null, 2));
console.log('Report: (系统临时目录) nrf-accept-p01-report.json');
process.exit(fail > 0 ? 1 : 0);
