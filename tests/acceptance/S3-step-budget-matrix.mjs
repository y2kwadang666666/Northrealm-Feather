// Tests for S3-step-budget-matrix.
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';
import { TaskState } from '../../core/contracts.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const ctxWindow = 32768;
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-s3-data');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-s3-report.json');
const BUDGETS = [8, 16, 24, 32, 64];
const RUNS_PER_BUDGET = 3;
const REGRESSION_TASKS = ['T1', 'T3', 'T5'];

function makeWorkspace() {
  const ws = path.join(DATA_DIR, 'workspace');
  fs.rmSync(ws, { recursive: true, force: true });
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'test'), { recursive: true });

  fs.writeFileSync(path.join(ws, 'src/hello.js'), `
export function greet(name) {
  return "Hello, " - name - "!";
}
`);

  fs.writeFileSync(path.join(ws, 'test/hello.test.js'), `
import assert from 'node:assert';
import { greet } from '../src/hello.js';
assert.strictEqual(greet('World'), 'Hello, World!');
console.log('hello test passed');
`);

  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({
    name: 'b04-test', type: 'module',
    scripts: { test: 'node test/hello.test.js' }
  }, null, 2));
  return ws;
}

const TASKS = {
  T1: '创建 src/greet2.js，导出 greet2(name) 函数返回 "Hi, " + name + "!"。创建 test/greet2.test.js 验证 greet2("World") === "Hi, World!"。运行测试确认通过。',
  T2: 'src/hello.js 中的 greet 函数有个 bug：它返回的是 "Hello, " 加 name 加 "!" 但用了错误的运算符。请阅读代码，定位问题，修复它使测试通过。',
  T3: '在 src/hello.js 中新增 farewell(name) 函数，返回 "Goodbye, " + name + "!"。在 test/hello.test.js 中追加测试 farewell("World") === "Goodbye, World!"。运行测试确认全部通过。',
  T4: '把 src/hello.js 拆分为 src/greet.js 和 src/farewell.js 两个文件，src/index.js 重新导出。确保测试仍然通过。',
  T5: '列出工作区中所有 .js 文件及其行数，统计总行数。',
};

const cfg = resolveModelConfig({});
const results = [];
const t0 = performance.now();

console.log(`S3: Step Budget Matrix`);
console.log(`Model: ${cfg.modelId} @ ${cfg.baseURL}`);
console.log(`Context: ${ctxWindow}`);
console.log(`Budgets: ${BUDGETS.join(', ')}`);
console.log(`Runs/budget: T2/T4=${RUNS_PER_BUDGET}, T1/T3/T5=1`);
console.log(`Start: ${new Date().toISOString()}\n`);


for (const budget of BUDGETS) {
  console.log(`\n─── Budget=${budget} ───`);
  const groupResults = [];

  for (let i = 0; i < RUNS_PER_BUDGET; i++) {
    const ws = makeWorkspace();
    const wsData = path.join(DATA_DIR, `s3-b${budget}-t2-r${i}`);
    fs.rmSync(wsData, { recursive: true, force: true });
    fs.mkdirSync(wsData, { recursive: true });

    const store = createSessionStore(wsData);
    const guard = createWorkspaceGuard(ws);
    const registry = createToolRegistry({ artifactDir: path.join(wsData, 'artifacts') });
    registry.setDataDir(wsData);
    registerFsTools(registry, guard);
    registerTerminalTools(registry, guard);

    const session = store.create({ workspace: ws, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });

    const events = [];
    const ts = performance.now();
    let task;
    try {
      task = await runTask({
        session, goal: TASKS.T2, registry,
        config: { maxSteps: budget, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
        onEvent: (e) => events.push(e),
      });
    } catch (e) {
      task = { state: 'ERROR', stepIndex: 0, error: e.message };
    }
    const elapsed = (performance.now() - ts) / 1000;

    let verify = 'FAIL';
    try {
      const out = execSync('node test/hello.test.js', { cwd: ws, timeout: 10000, encoding: 'utf8' });
      if (out.includes('passed')) verify = 'PASS';
    } catch { verify = 'FAIL'; }

    const metrics = events.find(e => e.type === 'task.metrics');
    const r = {
      group: `B${budget}`, task: 'T2', run: i,
      budget, state: task.state, verify,
      steps: task.stepIndex,
      elapsed_s: Math.round(elapsed * 10) / 10,
      requests: metrics?.data?.requests ?? null,
      prompt_tokens: metrics?.data?.prompt_tokens ?? null,
      completion_tokens: metrics?.data?.completion_tokens ?? null,
      total_tokens: metrics?.data?.total_tokens ?? null,
      stop_reason: task.stopReason ?? null,
      tool_calls: events.filter(e => e.type === 'tool.call').length,
      dup_tool_calls: 0,
    };
    groupResults.push(r);
    results.push(r);
    console.log(`  T2 r${i}: ${task.state} verify=${verify} steps=${task.stepIndex} ${elapsed.toFixed(1)}s tok=${r.total_tokens} calls=${r.tool_calls}`);
  }

  for (let i = 0; i < RUNS_PER_BUDGET; i++) {
    const ws = path.join(DATA_DIR, 'workspace-t4');
    fs.rmSync(ws, { recursive: true, force: true });
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src/hello.js'), `
export function greet(name) {
  return "Hello, " + name + "!";
}
export function farewell(name) {
  return "Goodbye, " + name + "!";
}
`);
    fs.writeFileSync(path.join(ws, 'test/hello.test.js'), `
import assert from 'node:assert';
import { greet, farewell } from '../src/hello.js';
assert.strictEqual(greet('World'), 'Hello, World!');
assert.strictEqual(farewell('World'), 'Goodbye, World!');
console.log('hello test passed');
`);
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'b04-t4', type: 'module' }, null, 2));

    const wsData = path.join(DATA_DIR, `s3-b${budget}-t4-r${i}`);
    fs.rmSync(wsData, { recursive: true, force: true });
    fs.mkdirSync(wsData, { recursive: true });

    const store = createSessionStore(wsData);
    const guard = createWorkspaceGuard(ws);
    const registry = createToolRegistry({ artifactDir: path.join(wsData, 'artifacts') });
    registry.setDataDir(wsData);
    registerFsTools(registry, guard);
    registerTerminalTools(registry, guard);

    const session = store.create({ workspace: ws, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });

    const events = [];
    const ts = performance.now();
    let task;
    try {
      task = await runTask({
        session, goal: TASKS.T4, registry,
        config: { maxSteps: budget, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
        onEvent: (e) => events.push(e),
      });
    } catch (e) {
      task = { state: 'ERROR', stepIndex: 0, error: e.message };
    }
    const elapsed = (performance.now() - ts) / 1000;

    let verify = 'FAIL';
    const hasGreet = fs.existsSync(path.join(ws, 'src/greet.js'));
    const hasFarewell = fs.existsSync(path.join(ws, 'src/farewell.js'));
    try {
      const out = execSync('node test/hello.test.js', { cwd: ws, timeout: 10000, encoding: 'utf8' });
      if (hasGreet && hasFarewell && out.includes('passed')) verify = 'PASS';
    } catch { verify = 'FAIL'; }

    const metrics = events.find(e => e.type === 'task.metrics');
    const r = {
      group: `B${budget}`, task: 'T4', run: i,
      budget, state: task.state, verify,
      steps: task.stepIndex,
      elapsed_s: Math.round(elapsed * 10) / 10,
      requests: metrics?.data?.requests ?? null,
      prompt_tokens: metrics?.data?.prompt_tokens ?? null,
      completion_tokens: metrics?.data?.completion_tokens ?? null,
      total_tokens: metrics?.data?.total_tokens ?? null,
      stop_reason: task.stopReason ?? null,
      tool_calls: events.filter(e => e.type === 'tool.call').length,
      split_done: hasGreet && hasFarewell,
    };
    groupResults.push(r);
    results.push(r);
    console.log(`  T4 r${i}: ${task.state} verify=${verify} steps=${task.stepIndex} ${elapsed.toFixed(1)}s split=${hasGreet&&hasFarewell} tok=${r.total_tokens}`);
  }

  for (const tName of REGRESSION_TASKS) {
    const ws = makeWorkspace();
    if (tName === 'T3') {
      fs.writeFileSync(path.join(ws, 'src/hello.js'), `
export function greet(name) {
  return "Hello, " + name + "!";
}
`);
    }
    const wsData = path.join(DATA_DIR, `s3-b${budget}-${tName}`);
    fs.rmSync(wsData, { recursive: true, force: true });
    fs.mkdirSync(wsData, { recursive: true });

    const store = createSessionStore(wsData);
    const guard = createWorkspaceGuard(ws);
    const registry = createToolRegistry({ artifactDir: path.join(wsData, 'artifacts') });
    registry.setDataDir(wsData);
    registerFsTools(registry, guard);
    registerTerminalTools(registry, guard);

    const session = store.create({ workspace: ws, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
    const events = [];
    const ts = performance.now();
    let task;
    try {
      task = await runTask({
        session, goal: TASKS[tName], registry,
        config: { maxSteps: budget, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 60000, workspace: guard, apiKey: cfg.apiKey },
        onEvent: (e) => events.push(e),
      });
    } catch (e) {
      task = { state: 'ERROR', stepIndex: 0, error: e.message };
    }
    const elapsed = (performance.now() - ts) / 1000;

    const metrics = events.find(e => e.type === 'task.metrics');
    const r = {
      group: `B${budget}`, task: tName, run: 0,
      budget, state: task.state, verify: task.state === TaskState.COMPLETED ? 'PASS' : 'FAIL',
      steps: task.stepIndex,
      elapsed_s: Math.round(elapsed * 10) / 10,
      total_tokens: metrics?.data?.total_tokens ?? null,
      stop_reason: task.stopReason ?? null,
      tool_calls: events.filter(e => e.type === 'tool.call').length,
    };
    groupResults.push(r);
    results.push(r);
    console.log(`  ${tName}: ${task.state} steps=${task.stepIndex} ${elapsed.toFixed(1)}s`);
  }
}

const elapsed = (performance.now() - t0) / 1000;
console.log(`\n${'='.repeat(60)}`);
console.log(`S3 SUMMARY: ${results.length} runs, ${elapsed.toFixed(0)}s total`);
console.log(`${'='.repeat(60)}`);

for (const budget of BUDGETS) {
  const g = results.filter(r => r.budget === budget);
  const t2 = g.filter(r => r.task === 'T2');
  const t4 = g.filter(r => r.task === 'T4');
  const t2Pass = t2.filter(r => r.verify === 'PASS').length;
  const t4Pass = t4.filter(r => r.verify === 'PASS').length;
  const t2AvgSteps = t2.length ? (t2.reduce((s, r) => s + r.steps, 0) / t2.length).toFixed(1) : 'N/A';
  const t4AvgSteps = t4.length ? (t4.reduce((s, r) => s + r.steps, 0) / t4.length).toFixed(1) : 'N/A';
  console.log(`  B${budget}: T2 ${t2Pass}/${t2.length} (avg steps=${t2AvgSteps}) | T4 ${t4Pass}/${t4.length} (avg steps=${t4AvgSteps})`);
}

const fails = results.filter(r => r.verify !== 'PASS');
const h06 = fails.filter(r => (r.stop_reason || '').includes('step_budget'));
const other = fails.filter(r => !(r.stop_reason || '').includes('step_budget'));
console.log(`\n  Failures: ${fails.length} total | H06(step_budget): ${h06.length} | Other: ${other.length}`);
if (other.length > 0) {
  for (const f of other) console.log(`    ${f.group} ${f.task} r${f.run}: ${f.state} reason=${f.stop_reason}`);
}

fs.writeFileSync(REPORT, JSON.stringify({ generated: new Date().toISOString(), model: cfg.modelId, ctxWindow, budgets: BUDGETS, runs_per_budget: RUNS_PER_BUDGET, results, elapsed_s: Math.round(elapsed) }, null, 2));
console.log(`\nReport: ${REPORT}`);
