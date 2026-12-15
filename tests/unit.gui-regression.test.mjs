// Tests for unit.gui-regression.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as httpModule from 'node:http';
import { spawn } from 'node:child_process';
import { TaskState } from '../core/contracts.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createEventStore } from '../core/events.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');
const APP_JS = path.join(ROOT, 'gui', 'public', 'static', 'app.js');
const SESSION_MJS = path.join(ROOT, 'storage', 'session.mjs');
const GUI_SERVER_MJS = path.join(ROOT, 'gui', 'server.mjs');
const PORT = 3099;

let serverProc = null;

function startServer() {
  return new Promise((resolve, reject) => {
    serverProc = spawn(process.execPath, [GUI_SERVER], {
      env: { ...process.env, FEATHER_HOME: ROOT, FEATHER_GUI_PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: ROOT,
    });
    let output = '';
    serverProc.stdout.on('data', (d) => {
      output += d.toString();
      if (output.includes(`http://127.0.0.1:${PORT}`) || output.includes('Feather GUI')) {
        resolve();
      }
    });
    serverProc.stderr.on('data', (d) => {
      output += d.toString();
    });
    setTimeout(() => reject(new Error('Server start timeout: ' + output.slice(0, 500))), 10000);
  });
}

function stopServer() {
  if (serverProc) {
    serverProc.kill('SIGTERM');
    serverProc = null;
  }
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
    await startServer();
  });

  after(() => {
    stopServer();
  });

  test('P0-1: PUT /api/config 切换 activeModel 后 GET /api/config 反映新值', async () => {
    const before = await http('GET', '/api/config');
    assert.equal(before.status, 200);
    const models = before.data.models || [];
    assert.ok(models.length >= 1, '至少 1 个已配置模型');

    const target = models[0].name;
    const put = await http('PUT', '/api/config', { activeModel: target });
    assert.equal(put.status, 200);

    const after = await http('GET', '/api/config');
    assert.equal(after.status, 200);
    assert.equal(after.data.activeModel, target, `activeModel should be ${target}`);
  });

  test('P0-2: autoResumeWaitingTasks 从 store 读取（非 session.tasks ?? []）', async () => {
    const src = fs.readFileSync(GUI_SERVER_MJS, 'utf8');
    assert.ok(!src.includes('session.tasks ?? []'), 'autoResumeWaitingTasks should not use session.tasks ?? []');
    assert.ok(src.includes('store.list') || src.includes('store.open'), 'autoResumeWaitingTasks should use store.list/store.open');
  });

  test('P0-3: POST /api/inject 写入持久化记录', async () => {
    const created = await http('POST', '/api/sessions');
    assert.equal(created.status, 201);
    const sid = created.data.id;

    const msg = 'P0-3 regression test message ' + Date.now();
    const inj = await http('POST', '/api/inject', { sessionId: sid, message: msg });
    assert.equal(inj.status, 200);
    assert.equal(inj.data.ok, true);

    const evFile = path.join(ROOT, 'data', 'sessions', sid, 'events.jsonl');
    assert.ok(fs.existsSync(evFile), 'events.jsonl should exist');
    const content = fs.readFileSync(evFile, 'utf8');
    assert.ok(content.includes(msg), 'events.jsonl should contain the injected message');
  });

  test('P0-4: GET /api/sessions/:id 返回 messages 数组', async () => {
    const created = await http('POST', '/api/sessions');
    assert.equal(created.status, 201);
    const sid = created.data.id;

    const detail = await http('GET', `/api/sessions/${sid}`);
    assert.equal(detail.status, 200);
    assert.ok(Array.isArray(detail.data.messages), 'messages should be an array');
    assert.ok(detail.data.messages.length === 0, 'new session should have 0 messages');
  });

  test('P0-5: session.mjs open() 保留 WAITING 状态（不强转 INTERRUPTED）', async () => {
    const src = fs.readFileSync(SESSION_MJS, 'utf8');
    assert.ok(
      src.includes('lastTask.state !== TaskState.WAITING') || src.includes('!WAITING'),
      'open() should exclude WAITING from crash-recovery transition'
    );
  });

  test('P0-6: app.js 不再引用未定义的 fs_read', async () => {
    const src = fs.readFileSync(APP_JS, 'utf8');
    assert.ok(!src.includes('fs_read'), 'app.js should not reference fs_read');
  });

  test('P1: gui/server.mjs 包含 startupRecoverWaitingTasks', async () => {
    const src = fs.readFileSync(GUI_SERVER_MJS, 'utf8');
    assert.ok(src.includes('startupRecoverWaitingTasks'), 'should have startupRecoverWaitingTasks function');
    assert.ok(src.includes('server.listen'), 'should call it in server.listen callback');
  });

  test('P1: WAITING 任务在 open() 后保持 WAITING 状态', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gui-test-'));
    const store = createSessionStore(tmpDir);
    const session = store.create({
      workspace: '/tmp',
      model: { baseURL: 'http://127.0.0.1:8080/v1', model: 'test', contextWindow: 4096, maxOutputTokens: 1024 },
    });

    const { createTask } = await import('../core/state.mjs');
    const task = createTask({ sessionId: session.id, goal: 'test goal' });
    session.events.append('task.created', { task: { ...task } });
    session.events.append('message', { message: { role: 'user', content: 'test goal' } });

    session.events.append('task.state', {
      taskId: task.id, from: 'READY', to: 'RUNNING', reason: 'start',
    });
    session.events.append('task.state', {
      taskId: task.id, from: 'RUNNING', to: 'WAITING', reason: 'model_unavailable:ECONNREFUSED',
      stepIndex: 0,
    });

    const reopened = store.open(session.id);
    assert.ok(reopened, 'reopened session should exist');
    assert.ok(reopened.lastTask, 'should have lastTask');
    assert.equal(reopened.lastTask.state, 'WAITING', 'WAITING task should remain WAITING after reopen');
    assert.ok(reopened.lastTask.stopReason?.startsWith('model_unavailable'), 'stopReason should be preserved');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
