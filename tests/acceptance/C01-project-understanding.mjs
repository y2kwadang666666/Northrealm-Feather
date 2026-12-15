// Tests for C01-project-understanding.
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

const ctxWindow = Number(process.argv[2] || 32768);
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-c01-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-c01-data');
const t0 = performance.now();

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src', 'core'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src', 'utils'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src', 'api'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'config'), { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });


fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({
  name: 'taskflow', version: '2.1.0', type: 'module',
  scripts: { test: 'node test/run-all.js' },
  description: 'A task workflow engine with plugins',
}, null, 2));

fs.writeFileSync(path.join(WORKSPACE, 'src/core/engine.js'), `
import { EventBus } from '../utils/event-bus.js';
import { TaskQueue } from './task-queue.js';
import { Task } from './task.js';
import { validateTask } from '../utils/validator.js';

export class Engine {
  constructor(opts = {}) {
    this.events = new EventBus();
    this.queue = new TaskQueue(opts.maxSize || 100);
    this.plugins = new Map();
    this.running = false;
  }

  registerPlugin(name, handler) {
    if (this.running) throw new Error('Cannot register plugin while running');
    this.plugins.set(name, handler);
    this.events.emit('plugin:registered', { name });
  }

  async submit(rawTask) {
    const task = validateTask(rawTask);
    this.queue.enqueue(task);
    this.events.emit('task:submitted', { id: task.id });
    return task;
  }

  async run() {
    if (this.running) return;
    this.running = true;
    this.events.emit('engine:started');
    while (!this.queue.isEmpty()) {
      const task = this.queue.dequeue();
      await this.execute(task);
    }
    this.running = false;
    this.events.emit('engine:stopped');
  }

  async execute(task) {
    this.events.emit('task:started', { id: task.id });
    try {
      const result = await task.run();
      this.events.emit('task:completed', { id: task.id, result });
      return result;
    } catch (err) {
      this.events.emit('task:failed', { id: task.id, error: err.message });
      throw err;
    }
  }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/core/task-queue.js'), `
export class TaskQueue {
  constructor(maxSize = 100) {
    this.items = [];
    this.maxSize = maxSize;
  }
  enqueue(item) {
    if (this.items.length >= this.maxSize) throw new Error('Queue full');
    this.items.push(item);
  }
  dequeue() {
    if (this.items.length === 0) throw new Error('Queue empty');
    return this.items.shift();
  }
  isEmpty() { return this.items.length === 0; }
  size() { return this.items.length; }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/core/task.js'), `
let nextId = 1;
export class Task {
  constructor({ id, name, fn, deps = [] }) {
    this.id = id || 'task_' + (nextId++);
    this.name = name;
    this.fn = fn;
    this.deps = deps;
  }
  async run() { return this.fn(); }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/core/pipeline.js'), `
import { Engine } from './engine.js';
import { Task } from './task.js';

export function createPipeline(name, steps) {
  const engine = new Engine();
  const tasks = steps.map((fn, i) => new Task({ name: \`\${name}_step\${i+1}\`, fn }));
  return {
    engine,
    tasks,
    async execute() {
      for (const t of tasks) {
        await engine.submit(t);
      }
      await engine.run();
    },
  };
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/core/scheduler.js'), `
import { TaskQueue } from './task-queue.js';

export class Scheduler {
  constructor(queue) {
    this.queue = queue || new TaskQueue();
    this.cron = new Map();
  }
  schedule(cronExpr, task) {
    this.cron.set(cronExpr, task);
  }
  async drain() {
    const results = [];
    while (!this.queue.isEmpty()) {
      const t = this.queue.dequeue();
      results.push(await t.run());
    }
    return results;
  }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/utils/event-bus.js'), `
export class EventBus {
  constructor() { this.handlers = new Map(); }
  on(event, fn) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(fn);
  }
  emit(event, data) {
    (this.handlers.get(event) || []).forEach(fn => fn(data));
  }
  off(event, fn) {
    const h = this.handlers.get(event);
    if (h) this.handlers.set(event, h.filter(f => f !== fn));
  }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/utils/validator.js'), `
import { Task } from '../core/task.js';

export function validateTask(raw) {
  if (!raw || typeof raw.name !== 'string') throw new Error('Task must have a name');
  if (typeof raw.fn !== 'function') throw new Error('Task must have a function');
  return new Task(raw);
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/utils/logger.js'), `
const levels = { debug: 0, info: 1, warn: 2, error: 3 };
export function createLogger(prefix = '') {
  const log = (level, msg, meta) => {
    const line = \`\${new Date().toISOString()} [\${level.toUpperCase()}] \${prefix} \${msg}\`;
    if (level === 'error') console.error(line, meta || '');
    else console.log(line, meta || '');
  };
  return {
    debug: (m, meta) => log('debug', m, meta),
    info: (m, meta) => log('info', m, meta),
    warn: (m, meta) => log('warn', m, meta),
    error: (m, meta) => log('error', m, meta),
  };
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/utils/retry.js'), `
export async function retry(fn, { attempts = 3, delayMs = 100 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (e) { lastErr = e; if (i < attempts - 1) await new Promise(r => setTimeout(r, delayMs)); }
  }
  throw lastErr;
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/utils/metrics.js'), `
export class Metrics {
  constructor() { this.counters = new Map(); this.timers = new Map(); }
  inc(name, val = 1) { this.counters.set(name, (this.counters.get(name) || 0) + val); }
  record(name, ms) {
    const prev = this.timers.get(name) || { count: 0, total: 0 };
    this.timers.set(name, { count: prev.count + 1, total: prev.total + ms });
  }
  snapshot() {
    return {
      counters: Object.fromEntries(this.counters),
      timers: Object.fromEntries(this.timers),
    };
  }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/api/router.js'), `
import { EventBus } from '../utils/event-bus.js';

export class Router {
  constructor() {
    this.routes = new Map();
    this.events = new EventBus();
  }
  add(method, path, handler) {
    const key = method.toUpperCase() + ' ' + path;
    this.routes.set(key, handler);
    this.events.emit('route:added', { method, path });
  }
  match(method, path) {
    return this.routes.get(method.toUpperCase() + ' ' + path) || null;
  }
  listRoutes() { return [...this.routes.keys()]; }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/api/middleware.js'), `
export function timingMiddleware(next) {
  return async (req, res) => {
    const start = Date.now();
    await next(req, res);
    res.headers['x-response-ms'] = Date.now() - start;
  };
}

export function errorHandler(next) {
  return async (req, res) => {
    try { await next(req, res); }
    catch (err) { res.status = 500; res.body = { error: err.message }; }
  };
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/api/controllers.js'), `
import { Engine } from '../core/engine.js';

export function taskController(engine) {
  return {
    async list(req) { return { tasks: 'pending' }; },
    async submit(req) {
      const task = await engine.submit(req.body);
      return { id: task.id, status: 'queued' };
    },
    async status(req) { return { status: 'ok' }; },
  };
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/index.js'), `
export { Engine } from './core/engine.js';
export { Task } from './core/task.js';
export { TaskQueue } from './core/task-queue.js';
export { createPipeline } from './core/pipeline.js';
export { Scheduler } from './core/scheduler.js';
export { EventBus } from './utils/event-bus.js';
export { Router } from './api/router.js';
`);

fs.writeFileSync(path.join(WORKSPACE, 'config', 'default.json'), JSON.stringify({
  engine: { maxSize: 50, timeout: 30000 },
  logging: { level: 'info', prefix: 'taskflow' },
  api: { port: 3000, cors: false },
}, null, 2));

fs.writeFileSync(path.join(WORKSPACE, 'test/run-all.js'), `
import { Engine } from '../src/core/engine.js';
import { TaskQueue } from '../src/core/task-queue.js';
import { EventBus } from '../src/utils/event-bus.js';
import { validateTask } from '../src/utils/validator.js';
import { retry } from '../src/utils/retry.js';
import { Metrics } from '../src/utils/metrics.js';
import { Router } from '../src/api/router.js';

const tests = [
  { name: 'testEngine', fn: () => {
    const e = new Engine();
    if (!e.events) throw new Error('Engine missing events');
  }},
  { name: 'testQueue', fn: () => {
    const q = new TaskQueue(10);
    q.enqueue({ id: 1 });
    if (q.size() !== 1) throw new Error('Queue size wrong');
  }},
  { name: 'testEventBus', fn: () => {
    const bus = new EventBus();
    let got = false;
    bus.on('test', () => { got = true; });
    bus.emit('test');
    if (!got) throw new Error('EventBus emit failed');
  }},
  { name: 'testValidator', fn: () => {
    const t = validateTask({ name: 'x', fn: () => 1 });
    if (!t.id) throw new Error('Task missing id');
  }},
  { name: 'testRetry', fn: async () => {
    let calls = 0;
    await retry(async () => { calls++; if (calls < 2) throw new Error('fail'); return 'ok'; }, { attempts: 3, delayMs: 1 });
    if (calls !== 2) throw new Error('Retry count wrong, got ' + calls);
  }},
  { name: 'testMetrics', fn: () => {
    const m = new Metrics();
    m.inc('reqs');
    m.record('latency', 50);
    const s = m.snapshot();
    if (s.counters.reqs !== 1) throw new Error('Metrics counter wrong');
  }},
  { name: 'testRouter', fn: () => {
    const r = new Router();
    r.add('GET', '/health', () => 'ok');
    if (!r.match('GET', '/health')) throw new Error('Router match failed');
  }},
];

let pass = 0, fail = 0;
(async () => {
  for (const t of tests) {
    try { await t.fn(); pass++; console.log('✓', t.name); }
    catch (e) { fail++; console.error('✗', t.name, '-', e.message); }
  }
  console.log(\`\n\${pass} passed, \${fail} failed\`);
  process.exit(fail > 0 ? 1 : 0);
})();
`);

fs.writeFileSync(path.join(WORKSPACE, 'test/helper.js'), `
export function runTest(name, fn) {
  console.log('Running:', name);
  fn();
}
`);


fs.writeFileSync(path.join(WORKSPACE, 'src/core/scheduler.js'), `
import { TaskQueue } from './task-queue.js';

export class Scheduler {
  constructor(queue) {
    this.queue = queue || new TaskQueue();
    this.cron = new Map();
    this.errors = [];
  }
  schedule(cronExpr, task) {
    this.cron.set(cronExpr, task);
  }
  async drain() {
    const results = [];
    while (!this.queue.isEmpty()) {
      const t = this.queue.dequeue();
      const result = await t.run();
      results.push({ id: t.id, result, ok: true });
    }
    return results;
  }
  errorCount() { return this.errors.length; }
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'test/scheduler.test.js'), `
import assert from 'node:assert';
import { Scheduler } from '../src/core/scheduler.js';
import { TaskQueue } from '../src/core/task-queue.js';
import { Task } from '../src/core/task.js';

const q = new TaskQueue(10);
const s = new Scheduler(q);

q.enqueue(new Task({ name: 'a', fn: async () => 'result-a' }));
q.enqueue(new Task({ name: 'b', fn: async () => { throw new Error('boom'); } }));
q.enqueue(new Task({ name: 'c', fn: async () => 'result-c' }));

try {
  const results = await s.drain();

  assert.equal(results.length, 3, 'Should have 3 results, got ' + results.length);
  assert.equal(results[0].result, 'result-a');
  assert.equal(results[1].ok, false, 'Task b should be marked failed');
  assert.equal(results[2].result, 'result-c', 'Task c should still execute');

  console.log('Scheduler error handling test passed');
} catch (e) {
  console.error('Scheduler error handling test FAILED:', e.message);
  process.exit(1);
}
`);

const cfg = resolveModelConfig({});
const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const goal = `这是一个名为 taskflow 的任务流引擎项目。运行 npm test 会失败，因为 test/scheduler.test.js 测试不通过。请阅读相关源码，定位 bug 根因，实施最小修复，使所有测试通过。`;

const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });

console.log(`C01: ctx=${ctxWindow} model=${cfg.modelId}`);
console.log(`Files: 15 source + 3 test + 1 config`);

const events = [];
const task = await runTask({
  session, goal, registry,
  config: {
    maxSteps: 20,
    temperature: 0,
    maxOutputTokens: cfg.maxOutputTokens,
    contextWindow: ctxWindow,
    timeoutMs: 120000,
    workspace: guard,
    apiKey: cfg.apiKey,
  },
  onEvent: (e) => events.push(e),
});

const elapsed = (performance.now() - t0) / 1000;
const metrics = events.find(e => e.type === 'task.metrics');

import { execSync } from 'node:child_process';
let verify = 'FAIL';
try {
  const out = execSync('node test/run-all.js', { cwd: WORKSPACE, timeout: 15000, encoding: 'utf8' });
  const schedOut = execSync('node test/scheduler.test.js', { cwd: WORKSPACE, timeout: 15000, encoding: 'utf8' });
  const allPass = !out.includes('failed') || (out.match(/\d+ passed, 0 failed/) !== null);
  const schedPass = schedOut.includes('Scheduler error handling test passed');
  if (allPass && schedPass) verify = 'PASS';
  else verify = `FAIL: run-all="${out.trim().slice(0,60)}" sched="${schedOut.trim().slice(0,60)}"`;
} catch (e) {
  verify = 'FAIL: ' + (e.stdout || e.message).slice(0, 150);
}

console.log(`\nC01 RESULT: ${task.state} | verify=${verify} | ${elapsed.toFixed(1)}s`);
console.log(`Steps: ${task.stepIndex} | Requests: ${metrics?.data?.requests || '?'}`);
console.log(`Prompt tokens: ${metrics?.data?.prompt_tokens || '?'} | Completion: ${metrics?.data?.completion_tokens || '?'}`);
console.log(`Total tokens: ${metrics?.data?.total_tokens || '?'}`);

const report = {
  task: 'C01', ctxWindow, model: cfg.modelId,
  state: task.state, verify, elapsed_s: Math.round(elapsed),
  steps: task.stepIndex,
  requests: metrics?.data?.requests,
  prompt_tokens: metrics?.data?.prompt_tokens,
  completion_tokens: metrics?.data?.completion_tokens,
  total_tokens: metrics?.data?.total_tokens,
};
fs.writeFileSync(path.join(os.tmpdir(), 'nrf-accept-c01-report.json'), JSON.stringify(report, null, 2));
console.log('Report: (系统临时目录) nrf-accept-c01-report.json');
process.exit(verify === 'PASS' ? 0 : 1);
