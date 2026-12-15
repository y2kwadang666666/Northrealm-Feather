// Tests for unit.fault-recovery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { chatStreamWithRetry } from '../models/gateway.mjs';
import {
  LoadTier,
  loadControllerFor,
  stopAllLoadControllers,
  backendSevereStatus,
} from '../runtime/load-control.mjs';

function startMock(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ baseURL: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const sseHead = (res) => res.writeHead(200, {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
});
const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
function okResponse(res, content = 'ok') {
  sseHead(res);
  res.write(frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] }));
  res.write(frame({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } }));
  res.write('data: [DONE]\n\n');
  res.end();
}

test.beforeEach(() => { stopAllLoadControllers(); });
test.after(() => { stopAllLoadControllers(); });
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'feather-fr-')); }

test('F01 429 + Retry-After → 遵循退避（不立即重连风暴）', async () => {
  let calls = 0;
  const srv = await startMock((req, res) => {
    calls++;
    if (calls === 1) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
      res.end(JSON.stringify({ error: 'rate limited' }));
    } else {
      okResponse(res);
    }
  });
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  const t0 = Date.now();
  await chatStreamWithRetry(
    { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 5000 },
    { maxRetries: 1, load: c },
  );
  const elapsed = Date.now() - t0;
  assert.ok(calls >= 2, `至少 2 次请求（实际 ${calls}）`);
  assert.ok(elapsed >= 800, `退避遵循 Retry-After(1s)（实际 ${elapsed}ms）`);
  await srv.close();
});

test('F02 503 持续 → 严重异常 + 后端级冷却', async () => {
  const srv = await startMock((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'service unavailable' }));
  });
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  try {
    await chatStreamWithRetry(
      { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 3000 },
      { maxRetries: 0, load: c },
    );
  } catch (e) {
    assert.equal(e.code, 'MODEL_HTTP_ERROR', '503 → MODEL_HTTP_ERROR');
  }
  assert.equal(c.tier, LoadTier.LOW_LOAD, '503 → LOW_LOAD');
  assert.ok(backendSevereStatus(srv.baseURL).cooling, '后端级共享冷却生效');
  await srv.close();
});

test('F03 超时（服务不响应）→ 严重异常 + 后端级冷却', async () => {
  const srv = await startMock((req, res) => { /* 不 end */ });
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  const t0 = Date.now();
  try {
    await chatStreamWithRetry(
      { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 1500 },
      { maxRetries: 0, load: c },
    );
  } catch (e) {
    assert.equal(e.code, 'MODEL_TIMEOUT', '超时 → MODEL_TIMEOUT');
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 1000, `超时等待 ≥1s（实际 ${elapsed}ms）`);
  assert.equal(c.tier, LoadTier.LOW_LOAD, '超时 → LOW_LOAD');
  assert.ok(backendSevereStatus(srv.baseURL).cooling, '后端级共享冷却生效');
  await srv.close();
});

test('F04 连接中断（ECONNRESET/ECONNREFUSED）→ 降档 + 可恢复', async () => {
  const srv = await startMock((req, res) => { res.destroy(); });
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  try {
    await chatStreamWithRetry(
      { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 3000 },
      { maxRetries: 0, load: c },
    );
  } catch (e) {
    assert.ok(
      e.code === 'MODEL_UNAVAILABLE' || e.code === 'MODEL_BAD_STREAM',
      `连接中断应是服务级异常（实际 ${e.code}）`
    );
  }
  assert.equal(c.tier, LoadTier.CONSERVATIVE, '连接中断 → CONSERVATIVE 降档');
  await srv.close();
});

test('F05 服务恢复后从保守档继续：5 次成功仍需观察窗，不立即升档', async () => {
  const srv = await startMock((req, res) => okResponse(res));
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  c.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.equal(c.tier, LoadTier.LOW_LOAD, '初始 LOW_LOAD（严重异常后）');
  for (let i = 0; i < 5; i++) c.recordSuccess(100);
  assert.equal(c.tier, LoadTier.LOW_LOAD, '5 次成功但观察窗(30s)未过，不升档');
  await srv.close();
});

test('F06 429 退避后恢复正常（降档 + 恢复）', async () => {
  let calls = 0;
  const srv = await startMock((req, res) => {
    calls++;
    if (calls <= 2) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
      res.end(JSON.stringify({ error: 'rate limited' }));
    } else {
      okResponse(res);
    }
  });
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  await chatStreamWithRetry(
    { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 5000 },
    { maxRetries: 3, load: c },
  );
  assert.ok(calls >= 3, `至少 3 次请求（实际 ${calls}）`);
  assert.ok(c.successStreak >= 1, '成功后 successStreak 累积');
  await srv.close();
});
