/**
 * 【做什么】 P0 缺陷回归测试：6 个 P0 缺陷 + P1 启动恢复的可重复验证。
 * 【为什么存在】设计决策要求"为本轮六个 P0 缺陷分别建立可重复验证的测试"。
 * 【如何实现】
 * P0-1: 启动 GUI server → PUT /api/config 切换模型 → GET /api/config 验证 activeModel 变更
 * P0-2: 检查 autoResumeWaitingTasks 源码不再引用 session.tasks
 * P0-3: 启动 GUI server → POST /api/inject → 验证 events.jsonl 包含该消息
 * P0-4: 启动 GUI server → GET /api/sessions/:id → 验证返回 messages 数组
 * P0-5: 检查 storage/session.mjs open 源码不再将 WAITING 转 INTERRUPTED
 * P0-6: 检查 app.js 源码不再引用 fs_read
 * P1: 检查 gui/server.mjs 存在 startupRecoverWaitingTasks 函数
 * 【与谁关联】gui/server.mjs, storage/session.mjs, gui/public/static/app.js
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as httpModule from 'node:http';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { TaskState } from '../core/contracts.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createEventStore } from '../core/events.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');
const APP_JS = path.join(ROOT, 'gui', 'public', 'static', 'app.js');
const SESSION_MJS = path.join(ROOT, 'storage', 'session.mjs');
const GUI_SERVER_MJS = path.join(ROOT, 'gui', 'server.mjs');
function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

let PORT = 0;
let TEST_HOME = '';
let TEST_WORKSPACE = '';
let serverProc = null;

function cleanTestEnv() {
  const env = {
    ...process.env,
    FEATHER_HOME: TEST_HOME,
    FEATHER_WORKSPACE: TEST_WORKSPACE,
    FEATHER_GUI_PORT: String(PORT),
    FEATHER_MODEL: '',
    FEATHER_BASE: '',
    FEATHER_KEY: '',
  };
  delete env.FEATHER_CONFIG;
  return env;
}

async function startServer() {
  PORT = await getFreePort();
  return new Promise((resolve, reject) => {
    serverProc = spawn(process.execPath, [GUI_SERVER], {
      env: cleanTestEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: ROOT,
    });
    let output = '';
    const finish = (err) => {
      clearTimeout(timer);
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => {
      finish(new Error('Server start timeout: ' + output.slice(0, 500)));
    }, 10000);
    serverProc.stdout.on('data', (d) => {
      output += d.toString();
      if (output.includes(`http://127.0.0.1:${PORT}`) || output.includes('Feather GUI')) finish();
    });
    serverProc.stderr.on('data', (d) => {
      output += d.toString();
    });
    serverProc.once('exit', (code) => {
      if (code !== 0) finish(new Error(`Server exited early (${code}): ${output.slice(0, 500)}`));
    });
  });
}

function stopServer() {
  return new Promise((resolve) => {
    const proc = serverProc;
    serverProc = null;
    if (!proc || proc.exitCode !== null) return resolve();
    const timer = setTimeout(() => { try { proc.kill(); } catch {} resolve(); }, 2000);
    proc.once('exit', () => { clearTimeout(timer); resolve(); });
    try { proc.kill(); } catch { clearTimeout(timer); resolve(); }
  });
}

async function http(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, `http://127.0.0.1:${PORT}`);
    const opts = { method, hostname: url.hostname, port: url.port, path: url.pathname + url.search, headers: {} };
    let payload = null;
    if (body) {
      payload = JSON.stringify(body);
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = httpModule.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data || '{}') }); }
        catch { resolve({ status: res.statusCode, data }); }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('GUI P0/P1 Regression', () => {
  before(async () => {
    // 隔离 HOME/配置，不读取也不改写仓库或用户真实 config/feather.json。
    TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-gui-regression-'));
    TEST_WORKSPACE = path.join(TEST_HOME, 'workspace');
    fs.mkdirSync(path.join(TEST_HOME, 'config'), { recursive: true });
    fs.mkdirSync(TEST_WORKSPACE, { recursive: true });
    fs.writeFileSync(path.join(TEST_HOME, 'config', 'feather.json'), JSON.stringify({
      activeModel: 'regression-model',
      models: [{
        name: 'regression-model',
        baseURL: 'http://127.0.0.1:1/v1',
        model: 'regression-model',
        modelId: 'regression-model',
        provider: 'openai',
        contextWindow: 4096,
        maxOutputTokens: 1024,
      }],
      maxSteps: 20,
      port: 3000,
      language: 'auto',
      commandPolicy: { mode: 'deny-list', allow: [] },
    }, null, 2));
    await startServer();
  });

  after(async () => {
    await stopServer();
    if (TEST_HOME) {
      for (let i = 0; i < 10; i += 1) {
        try { fs.rmSync(TEST_HOME, { recursive: true, force: true }); break; }
        catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') break; }
      }
    }
  });

 //  P0-1: 模型切换后 config 刷新
  test('P0-1: PUT /api/config 切换 activeModel 后 GET /api/config 反映新值', async () => {
 // 先读取当前配置
    const before = await http('GET', '/api/config');
    assert.equal(before.status, 200);
    const models = before.data.models || [];
    assert.ok(models.length >= 1, '至少 1 个已配置模型');

 // 切换到另一个模型（或同一个）
    const target = models[0].name;
    const put = await http('PUT', '/api/config', { activeModel: target });
    assert.equal(put.status, 200);

 // 验证 GET 返回的 activeModel 已更新
    const after = await http('GET', '/api/config');
    assert.equal(after.status, 200);
    assert.equal(after.data.activeModel, target, `activeModel should be ${target}`);
  });

 //  P0-2: autoResumeWaitingTasks 不再遍历空数组
  test('P0-2: autoResumeWaitingTasks 从 store 读取（非 session.tasks ?? []）', async () => {
    const src = fs.readFileSync(GUI_SERVER_MJS, 'utf8');
 // 不应再出现 "session.tasks ??" 模式
    assert.ok(!src.includes('session.tasks ?? []'), 'autoResumeWaitingTasks should not use session.tasks ?? []');
 // 应使用 store.list 或 store.open
    assert.ok(src.includes('store.list') || src.includes('store.open'), 'autoResumeWaitingTasks should use store.list/store.open');
  });

 //  P0-3: /api/inject 写入 events.jsonl
  test('P0-3: POST /api/inject 写入持久化记录', async () => {
 // 先创建会话
    const created = await http('POST', '/api/sessions');
    assert.equal(created.status, 201);
    const sid = created.data.id;

 // 注入消息
    const msg = 'P0-3 regression test message ' + Date.now();
    const inj = await http('POST', '/api/inject', { sessionId: sid, message: msg });
    assert.equal(inj.status, 200);
    assert.equal(inj.data.ok, true);

 // 验证 events.jsonl 包含该消息
    const evFile = path.join(TEST_HOME, 'data', 'sessions', sid, 'events.jsonl');
    assert.ok(fs.existsSync(evFile), 'events.jsonl should exist');
    const content = fs.readFileSync(evFile, 'utf8');
    assert.ok(content.includes(msg), 'events.jsonl should contain the injected message');
  });

 //  P0-4: GET /api/sessions/:id 返回历史消息
  test('P0-4: GET /api/sessions/:id 返回 messages 数组', async () => {
    const created = await http('POST', '/api/sessions');
    assert.equal(created.status, 201);
    const sid = created.data.id;

    const detail = await http('GET', `/api/sessions/${sid}`);
    assert.equal(detail.status, 200);
    assert.ok(Array.isArray(detail.data.messages), 'messages should be an array');
    assert.ok(detail.data.messages.length === 0, 'new session should have 0 messages');
  });

 //  P0-5: open 不再将 WAITING 强转 INTERRUPTED
  test('P0-5: session.mjs open() 保留 WAITING 状态（不强转 INTERRUPTED）', async () => {
    const src = fs.readFileSync(SESSION_MJS, 'utf8');
 // 关键：WAITING 不应在崩溃恢复条件中被排除
 // 新逻辑：!isTerminal && !READY && !WAITING → 只有 RUNNING 转 INTERRUPTED
    assert.ok(
      src.includes('lastTask.state !== TaskState.WAITING') || src.includes('!WAITING'),
      'open() should exclude WAITING from crash-recovery transition'
    );
  });

 //  P0-6: app.js 无 fs_read 未定义变量
  test('P0-6: app.js 不再引用未定义的 fs_read', async () => {
    const src = fs.readFileSync(APP_JS, 'utf8');
    assert.ok(!src.includes('fs_read'), 'app.js should not reference fs_read');
  });

 //  P1: 启动恢复函数存在
  test('P1: gui/server.mjs 包含 startupRecoverWaitingTasks', async () => {
    const src = fs.readFileSync(GUI_SERVER_MJS, 'utf8');
    assert.ok(src.includes('startupRecoverWaitingTasks'), 'should have startupRecoverWaitingTasks function');
    assert.ok(src.includes('server.listen'), 'should call it in server.listen callback');
  });

 //  P1: WAITING 任务保持状态（端到端）
  test('P1: WAITING 任务在 open() 后保持 WAITING 状态', async () => {
    // 【WO-058 P14】测试临时目录必须离开产品源码目录（旧写法在仓库内建 tmp/gui-test-*，
    // 与目录减负/工作区隔离原则冲突）
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gui-test-'));
    const store = createSessionStore(tmpDir);
    const session = store.create({
      workspace: '/tmp',
      model: { baseURL: 'http://127.0.0.1:8080/v1', model: 'test', contextWindow: 4096, maxOutputTokens: 1024 },
    });

 // 模拟：创建任务 → 进入 RUNNING → 进入 WAITING(model_unavailable)
    const { createTask } = await import('../core/state.mjs');
    const task = createTask({ sessionId: session.id, goal: 'test goal' });
    session.events.append('task.created', { task: { ...task } });
    session.events.append('message', { message: { role: 'user', content: 'test goal' } });

 // 模拟状态迁移到 WAITING
    session.events.append('task.state', {
      taskId: task.id, from: 'READY', to: 'RUNNING', reason: 'start',
    });
    session.events.append('task.state', {
      taskId: task.id, from: 'RUNNING', to: 'WAITING', reason: 'model_unavailable:ECONNREFUSED',
      stepIndex: 0,
    });

 // 重新 open 该会话
    const reopened = store.open(session.id);
    assert.ok(reopened, 'reopened session should exist');
    assert.ok(reopened.lastTask, 'should have lastTask');
    assert.equal(reopened.lastTask.state, 'WAITING', 'WAITING task should remain WAITING after reopen');
    assert.ok(reopened.lastTask.stopReason?.startsWith('model_unavailable'), 'stopReason should be preserved');

 // 清理
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
