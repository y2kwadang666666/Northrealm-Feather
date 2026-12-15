/**
 * 【做什么】NRF-WO-080 回归：配置模型前创建的空 model 会话，在配置模型后同一会话可自愈对话。
 * 【为什么存在】用户 0.9 RC 实测报障「配置完毕模型后并无法对话」：会话在配置前创建，
 *   session.meta.model 固化为空（baseURL:'', model:''），之后配置好模型再用同一会话发消息 →
 *   复用旧 meta → gateway 恒报 CONFIG_INVALID「baseURL 未配置」。修复：/api/chat 复用会话时
 *   若 meta.model 为空且当前配置有效则补全（内存 + meta.json 写回）。本测试走真实 GUI server 进程。
 * 【与谁关联】gui/server.mjs(/api/chat 复用会话补全、/api/sessions 创建传 provider)、
 *   storage/session.mjs(meta.model)、core/loop.mjs(从 session.meta.model 取请求身份)。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: { Host: `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
async function waitPort(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await req(port, 'GET', '/'); if (r.status === 200) return true; } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('GUI server did not start');
}

/** mock 模型：任意 POST 返回 SSE 文本 HEAL_OK，记录收到的请求。 */
function startMockModel() {
  return new Promise((resolve) => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'heal-model', object: 'model' }] }));
        return;
      }
      let b = ''; req.on('data', (c) => { b += c; });
      req.on('end', () => {
        seen.push({ url: req.url, body: b.slice(0, 200) });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'HEAL_OK' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      baseURL: `http://127.0.0.1:${srv.address().port}/v1`, seen,
      close: () => new Promise((r) => srv.close(r)),
    }));
  });
}

async function withGui(initialConfig, fn) {
  const modelSrv = await startMockModel();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo080-heal-home-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo080-heal-ws-'));
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'feather.json'),
    JSON.stringify({ ...initialConfig, workspace: wsDir }, null, 2), 'utf8');
  const port = await freePort();
  const child = spawn(process.execPath, ['gui/server.mjs', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, FEATHER_HOME: home, FEATHER_GUI_PORT: String(port), FEATHER_WORKSPACE: wsDir, FEATHER_LANG: 'en' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });
  try {
    await waitPort(port);
    await fn({ port, home, wsDir, modelSrv, log: () => log });
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    await modelSrv.close();
    try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch {}
  }
}

test('H1: 空 model 旧会话在配置模型后同一会话自愈并可对话（真实GUI进程）', async () => {
  await withGui({ models: [], activeModel: '' }, async ({ port, home, modelSrv }) => {
    // 1) 未配置模型时创建会话（模拟用户先打开/新建会话）
    const created = await req(port, 'POST', '/api/sessions', {});
    assert.equal(created.status, 201, `创建会话失败: ${created.body}`);
    const sessionId = JSON.parse(created.body).id;
    const metaPath = path.join(home, 'data', 'sessions', sessionId, 'meta.json');
    const meta0 = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(meta0.model.baseURL, '', '空配置时创建会话 model.baseURL 应为空（缺陷前提）');
    assert.equal(meta0.model.model, '', '空配置时创建会话 model 应为空');

    // 2) 配置模型（真实 import 端点触发内存 config 刷新）
    const imp = await req(port, 'POST', '/api/config/import', {
      data: {
        models: [{ name: 'm1', baseURL: modelSrv.baseURL, modelId: 'heal-model', provider: 'openai', contextWindow: 16384, maxOutputTokens: 2048 }],
        activeModel: 'm1',
      },
    });
    assert.equal(imp.status, 200, `import 失败: ${imp.body}`);

    // 3) 用同一个旧会话发消息 → 应自愈成功（修复前恒 CONFIG_INVALID）
    const chat = await req(port, 'POST', '/api/chat', { sessionId, message: '请回复 HEAL_OK', inspect: true });
    assert.equal(chat.status, 200);
    assert.ok(modelSrv.seen.length >= 1, `模型应收到真实请求（未自愈则会 CONFIG_INVALID）。body=${chat.body.slice(0, 300)}`);
    assert.ok(chat.body.includes('HEAL_OK'), `应收到模型回复。body=${chat.body.slice(0, 300)}`);

    // 4) meta.json 已写回（持久化自愈，重启后同样有效）
    const meta1 = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(meta1.model.baseURL, modelSrv.baseURL, 'meta.model.baseURL 应写回');
    assert.equal(meta1.model.model, 'heal-model', 'meta.model.model 应写回');
    assert.equal(meta1.model.provider, 'openai', 'healed provider 应为模型条目 provider');
  });
});

test('H2: 已配置模型后 /api/sessions 创建的会话带正确 provider（非默认 openai-compatible）', async () => {
  await withGui({ models: [], activeModel: '' }, async ({ port, home, modelSrv }) => {
    const imp = await req(port, 'POST', '/api/config/import', {
      data: {
        models: [{ name: 'm1', baseURL: modelSrv.baseURL, modelId: 'heal-model', provider: 'openai', contextWindow: 16384, maxOutputTokens: 2048 }],
        activeModel: 'm1',
      },
    });
    assert.equal(imp.status, 200);
    const created = await req(port, 'POST', '/api/sessions', {});
    assert.equal(created.status, 201);
    const sessionId = JSON.parse(created.body).id;
    const meta = JSON.parse(fs.readFileSync(path.join(home, 'data', 'sessions', sessionId, 'meta.json'), 'utf8'));
    assert.equal(meta.model.baseURL, modelSrv.baseURL, '新建会话应带真实 baseURL');
    assert.equal(meta.model.model, 'heal-model', '新建会话应带真实 modelId');
    assert.notEqual(meta.model.provider, 'openai-compatible',
      '已配置模型时 /api/sessions 应传入真实 provider（修复前落默认 openai-compatible）');
    assert.equal(meta.model.provider, 'openai');
  });
});

test('H3: 重启后旧会话继续用同一 session id（store.open 复用）+ 空 model 自愈', async () => {
  const modelSrv = await startMockModel();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo080-restart-home-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo080-restart-ws-'));
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  const cfgPath = path.join(home, 'config', 'feather.json');
  // server#1：配置为空（用户先开页面/新建会话的时间点）
  fs.writeFileSync(cfgPath, JSON.stringify({ models: [], activeModel: '', workspace: wsDir }, null, 2), 'utf8');
  const boot = async () => {
    const port = await freePort();
    const child = spawn(process.execPath, ['gui/server.mjs', '--port', String(port)], {
      cwd: ROOT,
      env: { ...process.env, FEATHER_HOME: home, FEATHER_GUI_PORT: String(port), FEATHER_WORKSPACE: wsDir, FEATHER_LANG: 'en' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitPort(port);
    return { port, child };
  };
  let s1; let s2;
  try {
    s1 = await boot();
    const created = await req(s1.port, 'POST', '/api/sessions', {});
    const sessionId = JSON.parse(created.body).id;
    s1.child.kill();
    await new Promise((r) => setTimeout(r, 300));

    // 用户在重启前配置好模型（写入 config 文件，服务#2 启动时加载）
    fs.writeFileSync(cfgPath, JSON.stringify({
      activeModel: 'm1', workspace: wsDir,
      models: [{ name: 'm1', baseURL: modelSrv.baseURL, modelId: 'heal-model', provider: 'openai', contextWindow: 16384, maxOutputTokens: 2048 }],
    }, null, 2), 'utf8');

    s2 = await boot();
    // 模拟前端：选中旧会话（GET）→ 发消息
    const opened = await req(s2.port, 'GET', `/api/sessions/${sessionId}`);
    assert.equal(opened.status, 200, '旧会话应能打开');
    const chat = await req(s2.port, 'POST', '/api/chat', { sessionId, message: '请回复 HEAL_OK', inspect: true });
    assert.equal(chat.status, 200);
    assert.ok(chat.body.includes('HEAL_OK'), `旧会话重启后应能对话。body=${chat.body.slice(0, 300)}`);
    // 关键：必须复用旧会话，不是新建（修复前 /api/chat 只查内存 → store.create 新会话）
    const dirs = fs.readdirSync(path.join(home, 'data', 'sessions'));
    assert.deepEqual(dirs, [sessionId], `不应新建会话目录，实际=${JSON.stringify(dirs)}`);
    // 自愈写回
    const meta = JSON.parse(fs.readFileSync(path.join(home, 'data', 'sessions', sessionId, 'meta.json'), 'utf8'));
    assert.equal(meta.model.baseURL, modelSrv.baseURL, '旧会话 meta.model 应自愈');
    assert.ok(modelSrv.seen.length >= 1, '模型应收到请求');
  } finally {
    try { s1?.child.kill(); } catch {}
    try { s2?.child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    await modelSrv.close();
    try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch {}
  }
});
