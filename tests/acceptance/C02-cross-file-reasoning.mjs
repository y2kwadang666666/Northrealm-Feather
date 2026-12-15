/**
 * C02：跨文件事实关联（真实模型，上下文压力测试）
 * 目标：给定一个 12 文件项目，其中分散在 6 个文件中的 4 个事实需要关联推理。
 * 要求 Agent 回答 4 个需要跨文件推理才能得出答案的问题。
 * 上下文压力来源：需要同时理解 6+ 个文件才能关联出答案。
 * 用法：node tests/acceptance/C02-cross-file-reasoning.mjs [ctxWindow]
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

const ctxWindow = Number(process.argv[2] || 32768);
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-c02-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-c02-data');
const t0 = performance.now();

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src', 'core'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src', 'services'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src', 'config'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'docs'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ── 12 个文件，4 个事实分散在 6 个文件中 ──

// src/core/protocol.js — 协议定义
fs.writeFileSync(path.join(WORKSPACE, 'src/core/protocol.js'), `
// 协议版本常量
export const PROTOCOL_VERSION = 3;
export const MAX_PAYLOAD_BYTES = 65536;
export const SUPPORTED_ENCODINGS = ['json', 'msgpack', 'protobuf'];
`);

// src/core/connection.js — 连接管理
fs.writeFileSync(path.join(WORKSPACE, 'src/core/connection.js'), `
import { PROTOCOL_VERSION } from './protocol.js';

export class Connection {
  constructor(endpoint, opts = {}) {
    this.endpoint = endpoint;
    this.protocolVersion = PROTOCOL_VERSION;
    this.heartbeatInterval = opts.heartbeatInterval || 30000;
    this.reconnectMax = opts.reconnectMax || 5;
    this.state = 'closed';
  }
  open() {
    this.state = 'open';
  }
  close() {
    this.state = 'closed';
  }
}
`);

// src/core/router.js — 路由
fs.writeFileSync(path.join(WORKSPACE, 'src/core/router.js'), `
export class Router {
  constructor() {
    this.routes = new Map();
    this.middleware = [];
  }
  use(fn) {
    this.middleware.push(fn);
  }
  add(method, path, handler, opts = {}) {
    const key = method.toUpperCase() + ' ' + path;
    this.routes.set(key, { handler, opts });
  }
  match(method, path) {
    return this.routes.get(method.toUpperCase() + ' ' + path) || null;
  }
  routeCount() {
    return this.routes.size;
  }
}
`);

// src/services/auth.js — 认证服务
fs.writeFileSync(path.join(WORKSPACE, 'src/services/auth.js'), `
import { Router } from '../core/router.js';

export function registerAuthRoutes(router) {
  // 认证中间件
  router.use(async (req, next) => {
    if (req.path.startsWith('/auth/')) return next();
    if (!req.headers['authorization']) {
      req.status = 401;
      req.body = { error: 'Unauthorized' };
      return;
    }
    return next();
  });

  router.add('POST', '/auth/login', async (req) => {
    const { username, password } = req.body;
    if (username === 'admin' && password === 'secret') {
      return { token: 'jwt-token-abc123', expiresIn: 86400 };
    }
    req.status = 401;
    return { error: 'Invalid credentials' };
  });

  router.add('GET', '/auth/health', async () => {
    return { status: 'ok', service: 'auth' };
  });
}
`);

// src/services/users.js — 用户服务
fs.writeFileSync(path.join(WORKSPACE, 'src/services/users.js'), `
import { Router } from '../core/router.js';

export function registerUserRoutes(router) {
  router.add('GET', '/users', async (req) => {
    return { users: ['alice', 'bob', 'charlie'] };
  });
  router.add('GET', '/users/:id', async (req) => {
    const id = req.params.id;
    return { id, name: 'user_' + id, plan: 'pro' };
  });
  router.add('POST', '/users', async (req) => {
    return { created: true, id: 'new_' + Date.now() };
  });
}
`);

// src/services/orders.js — 订单服务
fs.writeFileSync(path.join(WORKSPACE, 'src/services/orders.js'), `
import { Router } from '../core/router.js';

export function registerOrderRoutes(router) {
  router.add('GET', '/orders', async (req) => {
    return { orders: [] };
  });
  router.add('POST', '/orders', async (req) => {
    return { orderId: 'ORD-' + Date.now(), status: 'pending' };
  });
  router.add('GET', '/orders/:id', async (req) => {
    return { id: req.params.id, status: 'shipped' };
  });
}
`);

// src/config/defaults.js — 默认配置
fs.writeFileSync(path.join(WORKSPACE, 'src/config/defaults.js'), `
export const DEFAULTS = {
  server: {
    port: 8080,
    host: '0.0.0.0',
    maxConnections: 1000,
    timeoutMs: 30000,
  },
  auth: {
    tokenExpirySec: 86400,
    maxAttempts: 5,
  },
  logging: {
    level: 'info',
    format: 'json',
  },
};
`);

// src/config/routes.js — 路由注册
fs.writeFileSync(path.join(WORKSPACE, 'src/config/routes.js'), `
import { Router } from '../core/router.js';
import { registerAuthRoutes } from '../services/auth.js';
import { registerUserRoutes } from '../services/users.js';
import { registerOrderRoutes } from '../services/orders.js';

export function createAppRouter() {
  const router = new Router();
  registerAuthRoutes(router);
  registerUserRoutes(router);
  registerOrderRoutes(router);
  return router;
}
`);

// src/index.js — 主入口
fs.writeFileSync(path.join(WORKSPACE, 'src/index.js'), `
import { Connection } from './core/connection.js';
import { createAppRouter } from './config/routes.js';
import { DEFAULTS } from './config/defaults.js';

export function createApp() {
  const router = createAppRouter();
  const conn = new Connection('tcp://localhost:' + DEFAULTS.server.port);
  return { router, conn, config: DEFAULTS };
}
`);

// docs/ARCHITECTURE.md — 架构文档（包含关键事实）
fs.writeFileSync(path.join(WORKSPACE, 'docs/ARCHITECTURE.md'), `# Architecture

This system uses a protocol version defined in src/core/protocol.js.
The router in src/core/router.js handles all HTTP routing.
Auth middleware is registered in src/services/auth.js and protects all non-/auth/ routes.

Key design decisions:
- Protocol version is defined as a constant in the protocol module
- Connection heartbeat is configurable via opts.heartbeatInterval
- The default port is defined in src/config/defaults.js
- Routes are registered in src/config/routes.js

Note: The auth service has 2 registered routes (login + health).
The user service has 3 routes (list, get, create).
The order service has 3 routes (list, create, get).
`);

// package.json
fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({
  name: 'nexus-api', version: '1.0.0', type: 'module',
  description: 'A microservice API with protocol routing',
  main: 'src/index.js',
}, null, 2));

// test/smoke.js — 冒烟测试
fs.writeFileSync(path.join(WORKSPACE, 'test/smoke.js'), `
import { createApp } from '../src/index.js';
const app = createApp();
console.log('Routes:', app.router.routeCount());
console.log('Protocol version:', app.conn.protocolVersion);
console.log('Heartbeat:', app.conn.heartbeatInterval);
console.log('Port:', app.config.server.port);
if (app.router.routeCount() < 8) { console.error('Expected at least 8 routes'); process.exit(1); }
console.log('Smoke test passed');
`);

// ── 执行 ──
const cfg = resolveModelConfig({});
const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const goal = `阅读这个项目的源码，回答以下 4 个问题（在最终回复中用 JSON 格式回答）：
1. "当前协议版本是多少？心跳间隔默认是多少毫秒？" → {"protocol_version": <number>, "heartbeat_ms": <number>}
2. "认证中间件保护哪些路由？哪些路由不需要认证？" → {"protected": true, "exempt_prefix": "<string>"}
3. "整个应用一共注册了多少个路由？分别在哪个文件注册的？" → {"total_routes": <number>, "registration_file": "<string>"}
4. "默认服务器端口是多少？在哪个文件定义的？" → {"port": <number>, "defined_in": "<string>"}
只输出 JSON 数组，包含 4 个答案对象，不要输出其他文字。`;

const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });

console.log(`C02: ctx=${ctxWindow} model=${cfg.modelId}`);

const events = [];
const task = await runTask({
  session, goal, registry,
  config: {
    maxSteps: 25,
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

// 独立验收：运行冒烟测试
import { execSync } from 'node:child_process';
let smoke = 'FAIL';
try {
  const out = execSync('node test/smoke.js', { cwd: WORKSPACE, timeout: 10000, encoding: 'utf8' });
  if (out.includes('Smoke test passed')) smoke = 'PASS';
} catch (e) {
  smoke = 'FAIL: ' + (e.stdout || e.message).slice(0, 80);
}

// 提取 Agent 的 JSON 回答
let agentAnswer = 'N/A';
for (const e of events) {
  if (e.type === 'task.done' && e.data?.message) {
    const m = e.data.message.match(/\[[\s\S]*?\]/);
    if (m) agentAnswer = m[0];
  }
}

console.log(`\nC02 RESULT: ${task.state} | smoke=${smoke} | ${elapsed.toFixed(1)}s`);
console.log(`Steps: ${task.stepIndex} | Requests: ${metrics?.data?.requests || '?'}`);
console.log(`Tokens: ${metrics?.data?.total_tokens || '?'} (prompt=${metrics?.data?.prompt_tokens || '?'}, completion=${metrics?.data?.completion_tokens || '?'})`);
console.log(`Agent answer: ${agentAnswer.slice(0, 300)}`);

const report = {
  task: 'C02', ctxWindow, model: cfg.modelId,
  state: task.state, smoke, elapsed_s: Math.round(elapsed),
  steps: task.stepIndex,
  requests: metrics?.data?.requests,
  total_tokens: metrics?.data?.total_tokens,
  agent_answer: agentAnswer,
};
fs.writeFileSync(path.join(os.tmpdir(), 'nrf-accept-c02-report.json'), JSON.stringify(report, null, 2));
console.log('Report: (系统临时目录) nrf-accept-c02-report.json');
process.exit(smoke === 'PASS' ? 0 : 1);
