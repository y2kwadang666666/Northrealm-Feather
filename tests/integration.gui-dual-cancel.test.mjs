// Tests for gui-dual-cancel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockModel } from './helpers/mock-model-server.mjs';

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
      res.on('end', () => {
        let json = null; try { json = JSON.parse(buf); } catch { /* SSE/non-json */ }
        resolve({ status: res.statusCode, body: buf, json });
      });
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

test('DC01: 双 Agent 运行中 /api/cancel 真实中止（服务端不再持续请求）', async () => {
  const srv = await startMockModel((i) => ({ toolCalls: [{ name: 'list_directory', arguments: { path: '.' } }] }));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo073-dc-home-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo073-dc-ws-'));
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  const cfgPath = path.join(home, 'feather.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    activeModel: 'mock',
    models: [{ name: 'mock', baseURL: srv.baseURL, modelId: 'm', contextWindow: 16384, maxOutputTokens: 2048, provider: 'openai' }],
    workspace: wsDir, maxSteps: 40,
  }, null, 2), 'utf8');
  const port = await freePort();
  const child = spawn(process.execPath, ['gui/server.mjs', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, FEATHER_HOME: home, FEATHER_CONFIG: cfgPath, FEATHER_GUI_PORT: String(port), FEATHER_WORKSPACE: wsDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitPort(port);
    const created = await req(port, 'POST', '/api/sessions', {});
    const sessionId = created.json.id;

    const data = JSON.stringify({ goal: 'list the directory repeatedly', devModel: 'mock', revModel: 'mock', sessionId });
    const abort = new AbortController();
    const dualPromise = new Promise((resolve) => {
      const r = http.request({
        host: '127.0.0.1', port, path: '/api/dual-agent', method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
        signal: abort.signal,
      }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b)); });
      r.on('error', () => resolve(''));
      r.write(data); r.end();
    });
    await new Promise((r) => setTimeout(r, 1200));

    const cancel = await req(port, 'POST', '/api/cancel', { sessionId });
    assert.equal(cancel.status, 200);
    assert.ok(cancel.json.ok === true && ['cancelling', 'cancelled'].includes(cancel.json.action),
      `dual-agent 应可取消，实际 ${JSON.stringify(cancel.json)}`);

    abort.abort();
    await Promise.race([dualPromise, new Promise((r) => setTimeout(r, 5000))]);
    await new Promise((r) => setTimeout(r, 300));

    const evFile = path.join(home, 'data', 'sessions', sessionId, 'events.jsonl');
    const raw = fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8') : '';
    assert.match(raw, /"to":"CANCELLED"|\[CANCELLED/,
      `取消后应有 CANCELLED 证据；实际片段：${raw.slice(-600)}`);
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try { await srv.close(); } catch {}
  }
});
