/**
 * S3A：工作区污染对照实验
 * 目的：验证 B04 中 T2/T4 的 H06 失败是否由工作区累积状态造成。
 *
 * A 组：共享工作区（连续执行 T1→T2→T3→T4→T5，文件状态逐轮累积）
 * B 组：独立工作区副本（每个任务从相同初始状态开始）
 *
 * 保持：模型/预算/验收标准一致。
 * 记录：任务开始前文件哈希、步骤数、终止原因、成功/失败。
 *
 * 用法：node tests/acceptance/S3A-workspace-pollution.mjs [rounds]
 *   rounds 默认 3
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';

const minutes = parseInt(process.argv[2] || '3', 10);
const ROUNDS = minutes; // 每轮 5 个任务
const cfg = resolveModelConfig({});
const ctxWindow = 32768;
const MAX_STEPS = 8;

const BASE_WS = path.join(os.tmpdir(), 'nrf-accept-s3a-base');
const A_WS = path.join(os.tmpdir(), 'nrf-accept-s3a-shared');
const B_DIR = path.join(os.tmpdir(), 'nrf-accept-s3a-isolated');
const DATA_A = path.join(os.tmpdir(), 'nrf-accept-s3a-data-a');
const DATA_B = path.join(os.tmpdir(), 'nrf-accept-s3a-data-b');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-s3a-report.json');

// 初始工作区内容（与 B04 T1 完成后的状态一致）
function setupBaseWorkspace(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  // T1 完成后的状态：hello.js 正确 + 测试通过
  fs.writeFileSync(path.join(dir, 'src', 'hello.js'),
    'export function greet(name) {\n  return "Hello, " + name + "!";\n}\n');
  fs.writeFileSync(path.join(dir, 'test', 'hello.test.js'),
    'import assert from "node:assert";\nimport { greet } from "../src/hello.js";\nassert.strictEqual(greet("World"), "Hello, World!");\nconsole.log("passed");\n');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 's3a', type: 'module' }, null, 2));
}

// 创建带 bug 的版本（T2 的初始状态）
function setupT2Workspace(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'hello.js'),
    'export function greet(name) {\n  return "Hello, " - name - "!";\n}\n');
  fs.writeFileSync(path.join(dir, 'test', 'hello.test.js'),
    'import assert from "node:assert";\nimport { greet } from "../src/hello.js";\nassert.strictEqual(greet("World"), "Hello, World!");\nconsole.log("passed");\n');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 's3a', type: 'module' }, null, 2));
}

// 创建需要重构的状态（T4 的初始状态）
function setupT4Workspace(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'hello.js'),
    'export function greet(name) {\n  return "Hello, " + name + "!";\n}\n\nexport function farewell(name) {\n  return "Goodbye, " + name + "!";\n}\n');
  fs.writeFileSync(path.join(dir, 'src', 'index.js'),
    'export * from "./hello.js";\n');
  fs.writeFileSync(path.join(dir, 'test', 'hello.test.js'),
    'import assert from "node:assert";\nimport { greet, farewell } from "../src/index.js";\nassert.strictEqual(greet("World"), "Hello, World!");\nassert.strictEqual(farewell("World"), "Goodbye, World!");\nconsole.log("passed");\n');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 's3a', type: 'module' }, null, 2));
}

function fileHash(dir) {
  const files = {};
  function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p); }
      else { files[p.replace(dir + '/', '')] = crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex').slice(0, 8); }
    }
  }
  walk(dir);
  return files;
}

const TASKS = [
  { name: 'T2-修复缺陷', goal: 'src/hello.js 中的 greet 函数有个 bug：它返回的是 "Hello, " 加 name 加 "!" 但用了错误的运算符。请阅读代码，定位问题，修复它使测试通过。', setup: setupT2Workspace },
  { name: 'T4-重构', goal: '把 src/hello.js 拆分为 src/greet.js 和 src/farewell.js 两个文件，index.js 重新导出。确保测试仍然通过。', setup: setupT4Workspace },
];

async function runTaskOnWorkspace(wsDir, dataDir, task, label) {
  const store = createSessionStore(dataDir);
  const guard = createWorkspaceGuard(wsDir);
  const registry = createToolRegistry({ artifactDir: path.join(dataDir, 'artifacts') });
  registry.setDataDir(dataDir);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const hashBefore = fileHash(wsDir);
  const session = store.create({ workspace: wsDir, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const t0 = Date.now();
  let state, steps, error;
  try {
    const t = await runTask({
      session, goal: task.goal, registry,
      config: { maxSteps: MAX_STEPS, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 60000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: () => {},
    });
    state = t.state;
    steps = t.stepIndex;
  } catch (e) {
    state = 'ERROR';
    steps = 0;
    error = e.message;
  }
  const hashAfter = fileHash(wsDir);
  const changed = Object.keys(hashAfter).filter(f => hashAfter[f] !== hashBefore[f] || !hashBefore[f]);
  const added = Object.keys(hashAfter).filter(f => !hashBefore[f]);
  const removed = Object.keys(hashBefore).filter(f => !hashAfter[f]);

  return {
    label, task: task.name, state, steps,
    ms: Date.now() - t0,
    filesChanged: changed.length,
    filesAdded: added.length,
    filesRemoved: removed.length,
    error: error || null,
  };
}

// ─── 执行 ───
console.log(`S3A: 工作区污染对照, ${ROUNDS} 轮 × 2 任务 (T2/T4), maxSteps=${MAX_STEPS}`);
console.log(`Model: ${cfg.model}, ctx=${ctxWindow}`);

const resultsA = [];
const resultsB = [];

for (let r = 0; r < ROUNDS; r++) {
  // A 组：共享工作区（累积状态）
  const aWs = path.join(A_WS, `round-${r}`);
  setupBaseWorkspace(aWs);
  for (const task of TASKS) {
    task.setup(aWs); // 设置该任务的初始状态
    const res = await runTaskOnWorkspace(aWs, DATA_A, task, `A-r${r}`);
    resultsA.push(res);
    console.log(`A r${r} ${task.name}: ${res.state} ${res.steps}st ${res.ms}ms changed=${res.filesChanged}`);
  }

  // B 组：独立工作区（每次重置）
  for (const task of TASKS) {
    const bWs = path.join(B_DIR, `r${r}-${task.name}`);
    task.setup(bWs);
    const res = await runTaskOnWorkspace(bWs, DATA_B, task, `B-r${r}`);
    resultsB.push(res);
    console.log(`B r${r} ${task.name}: ${res.state} ${res.steps}st ${res.ms}ms changed=${res.filesChanged}`);
  }
}

// ─── 汇总 ───
function summarize(results, label) {
  const pass = results.filter(r => r.state === 'COMPLETED').length;
  const fail = results.filter(r => r.state !== 'COMPLETED').length;
  const t2 = results.filter(r => r.task.includes('T2'));
  const t4 = results.filter(r => r.task.includes('T4'));
  const t2pass = t2.filter(r => r.state === 'COMPLETED').length;
  const t4pass = t4.filter(r => r.state === 'COMPLETED').length;
  const avgSteps = (arr) => arr.length ? (arr.reduce((s, r) => s + r.steps, 0) / arr.length).toFixed(1) : '0';
  const avgMs = (arr) => arr.length ? Math.round(arr.reduce((s, r) => s + r.ms, 0) / arr.length) : 0;
  console.log(`\n=== ${label} ===`);
  console.log(`Total: ${results.length}, PASS: ${pass}, FAIL: ${fail}`);
  console.log(`T2: ${t2pass}/${t2.length} (avg ${avgSteps(t2)}st, ${avgMs(t2)}ms)`);
  console.log(`T4: ${t4pass}/${t4.length} (avg ${avgSteps(t4)}st, ${avgMs(t4)}ms)`);
  const failures = results.filter(r => r.state !== 'COMPLETED');
  if (failures.length) {
    console.log('Failures:');
    for (const f of failures) console.log(`  ${f.label} ${f.task}: ${f.state} ${f.steps}st ${f.ms}ms ${f.error || ''}`);
  }
  return { total: results.length, pass, fail, t2pass, t2total: t2.length, t4pass, t4total: t4.length, avgSteps: avgSteps(results), avgMs: avgMs(results), failures: failures.map(f => ({ label: f.label, task: f.task, state: f.state, steps: f.steps, ms: f.ms, error: f.error })) };
}

const sumA = summarize(resultsA, 'A 组（共享工作区）');
const sumB = summarize(resultsB, 'B 组（独立工作区）');

fs.writeFileSync(REPORT, JSON.stringify({ rounds: ROUNDS, maxSteps: MAX_STEPS, model: cfg.model, A: sumA, B: sumB, resultsA, resultsB }, null, 2));
console.log(`\nReport: ${REPORT}`);
