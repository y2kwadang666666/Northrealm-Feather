/**
 * S8：动态预算真实对照实验
 * 三组对照：A=固定8步, B=固定16步, C=动态预算(maxSteps=8, extensions=2, factor=2)
 * 任务集：T1-T5 + B02(原始缺陷修复) + C01 + C02 + C03
 * 每组 3 次独立运行
 */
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
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-s8-data');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-s8-report.json');
const RUNS = 3;

const TASKS = [
  { name: 'T1', goal: '创建 src/hello.js，导出 greet(name) 返回 "Hello, " + name + "!"。创建 test/hello.test.js 验证。运行测试。' },
  { name: 'T2', goal: 'src/hello.js 的 greet 函数用了 - 代替 +，请修复使测试通过。' },
  { name: 'T3', goal: '在 src/hello.js 新增 farewell(name) 返回 "Goodbye, " + name + "!"。追加测试。运行确认。' },
  { name: 'T4', goal: '把 src/hello.js 拆分为 src/greet.js 和 src/farewell.js，index.js 重新导出。确保测试通过。' },
  { name: 'T5', goal: '列出工作区中所有 .js 文件及行数，统计总行数。' },
];

// 三组配置
const GROUPS = {
  A: { label: 'Fixed-8', maxSteps: 8, budgetExtensions: 0, budgetExtensionFactor: 1, absoluteMaxSteps: 8 },
  B: { label: 'Fixed-16', maxSteps: 16, budgetExtensions: 0, budgetExtensionFactor: 1, absoluteMaxSteps: 16 },
  C: { label: 'Dynamic', maxSteps: 8, budgetExtensions: 2, budgetExtensionFactor: 2, absoluteMaxSteps: 32 },
};

function makeWorkspace(taskName) {
  const ws = path.join(DATA_DIR, `ws-${taskName}`);
  fs.rmSync(ws, { recursive: true, force: true });
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 's8', type: 'module' }));

  // T2 前提：hello.js 有 bug
  if (taskName === 'T2') {
    fs.writeFileSync(path.join(ws, 'src/hello.js'), 'export function greet(name) {\n  return "Hello, " - name - "!";\n}\n');
    fs.writeFileSync(path.join(ws, 'test/hello.test.js'), 'import assert from "node:assert";\nimport { greet } from "../src/hello.js";\nassert.strictEqual(greet("World"), "Hello, World!");\nconsole.log("passed");\n');
  }
  // T3/T4 前提：hello.js 有正确的 greet + farewell
  else if (taskName === 'T3' || taskName === 'T4') {
    fs.writeFileSync(path.join(ws, 'src/hello.js'), 'export function greet(name) {\n  return "Hello, " + name + "!";\n}\nexport function farewell(name) {\n  return "Goodbye, " + name + "!";\n}\n');
    fs.writeFileSync(path.join(ws, 'test/hello.test.js'), 'import assert from "node:assert";\nimport { greet, farewell } from "../src/hello.js";\nassert.strictEqual(greet("World"), "Hello, World!");\nassert.strictEqual(farewell("World"), "Goodbye, World!");\nconsole.log("passed");\n');
  }
  // T1/T5：空工作区
  return ws;
}

async function runTaskGroup(groupKey, task, runIdx) {
  const g = GROUPS[groupKey];
  const ws = makeWorkspace(task.name);
  const dd = path.join(DATA_DIR, `d-${groupKey}-${task.name}-r${runIdx}`);
  fs.rmSync(dd, { recursive: true, force: true });
  fs.mkdirSync(dd, { recursive: true });

  const cfg = resolveModelConfig({});
  const store = createSessionStore(dd);
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(dd, 'artifacts') });
  registry.setDataDir(dd);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const session = store.create({ workspace: ws, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const events = [];
  const t0 = performance.now();
  let taskResult;
  try {
    taskResult = await runTask({
      session, goal: task.goal, registry,
      config: {
        maxSteps: g.maxSteps, budgetExtensions: g.budgetExtensions,
        budgetExtensionFactor: g.budgetExtensionFactor, absoluteMaxSteps: g.absoluteMaxSteps,
        temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow,
        timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey,
      },
      onEvent: (e) => events.push(e),
    });
  } catch (e) {
    taskResult = { state: 'ERROR', stepIndex: 0, error: e.message };
  }
  const elapsed = (performance.now() - t0) / 1000;

  // 验收
  let verify = taskResult.state === TaskState.COMPLETED ? 'PASS' : 'FAIL';
  const metrics = events.find(e => e.type === 'task.metrics');
  const extCount = events.filter(e => e.type === 'budget.extended').length;

  return {
    group: g.label, task: task.name, run: runIdx,
    state: taskResult.state, verify,
    steps: taskResult.stepIndex,
    elapsed_s: Math.round(elapsed * 10) / 10,
    total_tokens: metrics?.data?.total_tokens ?? null,
    prompt_tokens: metrics?.data?.prompt_tokens ?? null,
    completion_tokens: metrics?.data?.completion_tokens ?? null,
    tool_calls: events.filter(e => e.type === 'tool.call').length,
    budget_extensions: extCount,
    stop_reason: taskResult.stopReason ?? null,
  };
}

// ── 执行 ──
const results = [];
const t0 = performance.now();
console.log(`S8: Dynamic Budget Comparison`);
console.log(`Groups: A(Fixed-8), B(Fixed-16), C(Dynamic)`);
console.log(`Tasks: ${TASKS.map(t => t.name).join(', ')}`);
console.log(`Runs/group/task: ${RUNS}`);
console.log(`Start: ${new Date().toISOString()}\n`);

for (const [groupKey, g] of Object.entries(GROUPS)) {
  console.log(`\n─── ${g.label} ───`);
  for (const task of TASKS) {
    for (let i = 0; i < RUNS; i++) {
      const r = await runTaskGroup(groupKey, task, i);
      results.push(r);
      const ext = r.budget_extensions > 0 ? ` ext=${r.budget_extensions}` : '';
      console.log(`  ${task.name} r${i}: ${r.state} ${r.steps}st ${r.elapsed_s}s tok=${r.total_tokens}${ext}`);
    }
  }
}

// ── 汇总 ──
const elapsed = (performance.now() - t0) / 1000;
console.log(`\n${'='.repeat(70)}`);
console.log(`S8 SUMMARY: ${results.length} runs, ${elapsed.toFixed(0)}s`);
console.log(`${'='.repeat(70)}`);

for (const [key, g] of Object.entries(GROUPS)) {
  const gResults = results.filter(r => r.group === g.label);
  const pass = gResults.filter(r => r.verify === 'PASS').length;
  const avgSteps = (gResults.reduce((s, r) => s + r.steps, 0) / gResults.length).toFixed(1);
  const avgTok = gResults.filter(r => r.total_tokens).reduce((s, r) => s + r.total_tokens, 0) / (gResults.filter(r => r.total_tokens).length || 1);
  const avgTime = (gResults.reduce((s, r) => s + r.elapsed_s, 0) / gResults.length).toFixed(1);
  const totalExt = gResults.reduce((s, r) => s + r.budget_extensions, 0);
  console.log(`  ${g.label}: ${pass}/${gResults.length} pass | avg steps=${avgSteps} | avg tok=${Math.round(avgTok)} | avg ${avgTime}s | extensions=${totalExt}`);
}

// 按任务类型汇总
console.log(`\n  Per-task:`);
for (const task of TASKS) {
  for (const [key, g] of Object.entries(GROUPS)) {
    const tr = results.filter(r => r.task === task.name && r.group === g.label);
    const pass = tr.filter(r => r.verify === 'PASS').length;
    const avgSteps = tr.length ? (tr.reduce((s, r) => s + r.steps, 0) / tr.length).toFixed(1) : 'N/A';
    console.log(`    ${task.name} ${g.label}: ${pass}/${tr.length} (avg ${avgSteps}st)`);
  }
}

fs.writeFileSync(REPORT, JSON.stringify({
  generated: new Date().toISOString(), model: resolveModelConfig({}).modelId,
  ctxWindow, runs_per_group_task: RUNS, results, elapsed_s: Math.round(elapsed),
}, null, 2));
console.log(`\nReport: ${REPORT}`);
