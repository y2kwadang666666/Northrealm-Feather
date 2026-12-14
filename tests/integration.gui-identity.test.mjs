/**
 * NRF-WO-071 GUI 普通聊天身份接线 —— 端到端测试
 *
 * 【做什么】真实启动 GUI server + mock 模型端点，验证 /api/chat：
 *   - F 修复：云端模型（需 Key）在普通聊天中真实带 Authorization: Bearer <key>；
 *     此前 config 字面量不含 apiKey → 云端模型无认证头。
 *   - provider 正确透传到 session.meta.model → gateway 走对应路由。
 * 【为什么存在】dual-agent 路径的 apiKey 早已验证（EP01/EP02），但普通聊天路径
 *   从未被验证 apiKey 是否进入 config，属"入口存在但后端未接线"的真实缺口。
 * 【与谁关联】gui/server.mjs（/api/chat config 构造）、core/loop.mjs、models/gateway.mjs。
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
const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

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

/** mock 模型端点：记录每次请求的 path 与 Authorization 头，返回文本完成。 */
function startAuthCapture() {
  return new Promise((resolve) => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      // 只记录真实聊天推理请求（GUI 启动会先打 /models 做健康检查，那是无认证头的，属正常）
      if (!req.url.includes('/models')) {
        seen.push({ url: req.url, auth: req.headers.authorization || '' });
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'cloud-model', object: 'model' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(frame({ choices: [{ delta: { content: 'AUTH_OK' } }] }));
      res.write(frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
      res.write(frame({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      baseURL: `http://127.0.0.1:${srv.address().port}/v1`, seen,
      close: () => new Promise((r) => srv.close(r)),
    }));
  });
}

test('G-F: 普通聊天带活动模型 apiKey，且 provider 决定请求路由', async () => {
  const modelSrv = await startAuthCapture();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gui-ident-home-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gui-ident-ws-'));
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  const cfgPath = path.join(home, 'feather.json');
  // 明文 key（resolveModelConfig 对非 enc: 原样返回），provider=openai → /v1/chat/completions
  fs.writeFileSync(cfgPath, JSON.stringify({
    activeModel: 'cloud',
    models: [{ name: 'cloud', baseURL: modelSrv.baseURL.replace(/\/v1$/, ''), modelId: 'cloud-model',
      apiKey: 'SECRET_CLOUD_KEY', contextWindow: 16384, maxOutputTokens: 2048, provider: 'openai' }],
    workspace: wsDir,
  }, null, 2), 'utf8');
  const port = await freePort();
  const child = spawn(process.execPath, ['gui/server.mjs', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, FEATHER_HOME: home, FEATHER_CONFIG: cfgPath, FEATHER_GUI_PORT: String(port), FEATHER_WORKSPACE: wsDir, FEATHER_LANG: 'en' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });
  try {
    await waitPort(port);
    // /api/chat 需要有效 sessionId：先创建会话
    const created = await req(port, 'POST', '/api/sessions', {});
    assert.equal(created.status, 201, `创建 session 失败：${created.body}`);
    const sessionId = JSON.parse(created.body).id;
    await req(port, 'POST', '/api/chat', { sessionId, message: '只回复 AUTH_OK', inspect: true });
    const deadline = Date.now() + 8000;
    while (modelSrv.seen.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.ok(modelSrv.seen.length >= 1, `mock 应收到请求；server log=${log.slice(-600)}`);
    assert.ok(
      modelSrv.seen.every((s) => s.auth === 'Bearer SECRET_CLOUD_KEY'),
      `普通聊天应带 Bearer SECRET_CLOUD_KEY，实际=${JSON.stringify(modelSrv.seen)}`,
    );
    assert.ok(
      modelSrv.seen.every((s) => s.url.includes('/chat/completions')),
      `provider=openai 应走 /v1/chat/completions，实际=${JSON.stringify(modelSrv.seen.map((s) => s.url))}`,
    );
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    await modelSrv.close();
  }
});
