/**
 * B04-R：连续运行复测（动态预算版）
 * 与原始 B04 相同条件，唯一变量为动态执行预算机制。
 * 用法：node tests/acceptance/B04R-continuous.mjs [minutes]
 */
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';

const minutes = Number(process.argv[2] || 1);
const ctxWindow = 32768;
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-b04r-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-b04r-data');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-b04r-report.json');

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const cfg = resolveModelConfig({});
const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

// 任务序列（循环执行直到超时）
const TASKS = [
  {
    name: 'T1-创建模块',
    goal: '创建 src/hello.js，导出 greet(name) 函数返回 "Hello, " + name + "!"。然后创建 test/hello.test.js 用 node:assert 验证 greet(\'World\') === "Hello, World!"。运行 node test/hello.test.js 确认通过。',
  },
  {
    name: 'T2-修复缺陷',
    goal: 'src/hello.js 中的 greet 函数有个 bug：它返回的是 "Hello, " 加 name 加 "!" 但用了错误的运算符。请阅读代码，定位问题，修复它使测试通过。',
  },
  {
    name: 'T3-追加功能',
    goal: '在 src/hello.js 中新增 farewell(name) 函数，返回 "Goodbye, " + name + "!"。在 test/hello.test.js 中追加测试 farewell("World") === "Goodbye, World!"。运行测试确认全部通过。',
  },
  {
    name: 'T4-重构',
    goal: `把 src/hello.js 拆分为 src/greet.js 和 src/farewell.js 两个文件，index.js 重新导出。确保测试仍然通过。`,
  },
  {
    name: 'T5-分析',
    goal: `列出工作区中所有 .js 文件及其行数，统计总行数。`,
  },
];

const results = [];
const t0 = Date.now();
const deadline = t0 + minutes * 60 * 1000;
let taskIdx = 0;
let round = 0;

function sampleResources() {
  const mem = process.memoryUsage();
  return {
    rss_mb: Math.round(mem.rss / 1024 / 1024),
    heap_mb: Math.round(mem.heapUsed / 1024 / 1024),
    events: fs.existsSync(path.join(DATA_DIR, 'sessions')) ?
      fs.readdirSync(path.join(DATA_DIR, 'sessions')).reduce((n, d) => {
        const ef = path.join(DATA_DIR, 'sessions', d, 'events.jsonl');
        return n + (fs.existsSync(ef) ? fs.statSync(ef).size : 0);
      }, 0) : 0,
  };
}

console.log(`[B04R] starting ${minutes}min continuous run (dynamic budget), model=${cfg.model}, ctx=${ctxWindow}`);
console.log(`[B04R] PID=${process.pid}, start=${new Date(t0).toISOString()}`);

while (Date.now() < deadline) {
  const t = TASKS[taskIdx % TASKS.length];
  const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const ts = Date.now();
  try {
    const task = await runTask({
      session, goal: t.goal, registry,
      config: { maxSteps: 8, budgetExtensions: 2, budgetExtensionFactor: 2, absoluteMaxSteps: 32, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 60000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: () => {},
    });
    const te = Date.now();
    const res = sampleResources();
    results.push({ round, idx: taskIdx, name: t.name, state: task.state, ms: te - ts, ...res, at: new Date(te).toISOString() });
    console.log(`[R${round}#${taskIdx}] ${t.name}: ${task.state} ${((te-ts)/1000).toFixed(1)}s RSS=${res.rss_mb}MB events=${res.events}`);
  } catch (e) {
    const te = Date.now();
    results.push({ round, idx: taskIdx, name: t.name, state: 'ERROR', error: e.message, ms: te - ts, ...sampleResources(), at: new Date(te).toISOString() });
    console.log(`[R${round}#${taskIdx}] ${t.name}: ERROR ${e.message}`);
  }
  taskIdx++;
  if (taskIdx % TASKS.length === 0) round++;
}

const elapsed = (Date.now() - t0) / 1000;
const pass = results.filter((r) => r.state === 'COMPLETED').length;
const fail = results.filter((r) => r.state !== 'COMPLETED').length;
const maxRss = Math.max(...results.map((r) => r.rss_mb));
const maxEvents = Math.max(...results.map((r) => r.events));

fs.writeFileSync(REPORT, JSON.stringify({ minutes, model: cfg.model, total: results.length, pass, fail, elapsed_s: Math.round(elapsed), maxRss_mb: maxRss, maxEvents, results }, null, 2));

console.log(`\n[B04R SUMMARY] ${minutes}min: ${results.length} tasks, ${pass} pass, ${fail} fail`);
console.log(`  elapsed=${Math.round(elapsed)}s maxRSS=${maxRss}MB maxEvents=${maxEvents}B`);
console.log(`  report: ${REPORT}`);
process.exit(fail > results.length / 2 ? 1 : 0);
