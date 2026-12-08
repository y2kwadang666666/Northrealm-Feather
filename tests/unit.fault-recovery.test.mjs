/**
 * 故障恢复测试（模拟 HTTP 服务注入）
 *
 * 【做什么】用 node:http 起可控 mock 服务，注入 429 / 503 / 超时 / 连接中断 / Retry-After，
 *   验证灵羽能够自行降低负载并恢复（端点级负载治理 + 自适应降档/恢复）。
 * 【为什么存在】不依赖真实模型服务（红线：不启动/重启用户的模型服务），
 *   用可控 mock 验证灵羽在 429/503/超时/连接中断下的降档与恢复行为。
 * 【覆盖】
 *   F01 429 + Retry-After → 遵循退避（不立即重连风暴）
 *   F02 503 持续 → 降档 + 后端级冷却
 *   F03 超时 → 严重异常 + 后端级冷却
 *   F04 连接中断（reset）→ 降档
 *   F05 服务恢复 → 从保守档继续（不立即满负载）
 *   F06 429 退避后恢复 → 正常
 * 【不可破坏的约定】所有请求都有 timeoutMs；不启动真实模型服务；测试结束 stopAllLoadControllers。
 */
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

/** 可控 mock 服务：faultMode 决定行为 */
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
/** 每个测试用临时 dataDir，隔离持久化 */
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'feather-fr-')); }

// ---------------------------------------------------------------------------
// F01 429 + Retry-After → 遵循退避
// ---------------------------------------------------------------------------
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
  // maxRetries=1：第一次 429 → 退避 Retry-After(1s) → 第二次成功
  await chatStreamWithRetry(
    { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 5000 },
    { maxRetries: 1, load: c },
  );
  const elapsed = Date.now() - t0;
  assert.ok(calls >= 2, `至少 2 次请求（实际 ${calls}）`);
  assert.ok(elapsed >= 800, `退避遵循 Retry-After(1s)（实际 ${elapsed}ms）`);
  await srv.close();
});

// ---------------------------------------------------------------------------
// F02 503 持续 → 降档 + 后端级冷却
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// F03 超时 → 严重异常 + 后端级冷却
// ---------------------------------------------------------------------------
test('F03 超时（服务不响应）→ 严重异常 + 后端级冷却', async () => {
  // 服务挂起（不写任何数据）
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

// ---------------------------------------------------------------------------
// F04 连接中断（reset）→ 降档
// ---------------------------------------------------------------------------
test('F04 连接中断（ECONNRESET/ECONNREFUSED）→ 降档 + 可恢复', async () => {
  const srv = await startMock((req, res) => { res.destroy(); });
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  try {
    await chatStreamWithRetry(
      { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 3000 },
      { maxRetries: 0, load: c },
    );
  } catch (e) {
    // 连接被销毁 → fetch 网络层错误 → MODEL_UNAVAILABLE（classifyNetworkError）
    // 或流中断 → MODEL_BAD_STREAM；两者都是服务级异常（isServiceAnomaly=true → 降档）
    assert.ok(
      e.code === 'MODEL_UNAVAILABLE' || e.code === 'MODEL_BAD_STREAM',
      `连接中断应是服务级异常（实际 ${e.code}）`
    );
  }
  assert.equal(c.tier, LoadTier.CONSERVATIVE, '连接中断 → CONSERVATIVE 降档');
  await srv.close();
});

// ---------------------------------------------------------------------------
// F05 服务恢复 → 从保守档继续（不立即满负载）
// ---------------------------------------------------------------------------
test('F05 服务恢复后从保守档继续：5 次成功仍需观察窗，不立即升档', async () => {
  const srv = await startMock((req, res) => okResponse(res));
  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: tmpDir() });
  // 先注入严重异常（模拟之前不可用）
  c.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.equal(c.tier, LoadTier.LOW_LOAD, '初始 LOW_LOAD（严重异常后）');
  // 恢复：连续成功
  for (let i = 0; i < 5; i++) c.recordSuccess(100);
  assert.equal(c.tier, LoadTier.LOW_LOAD, '5 次成功但观察窗(30s)未过，不升档');
  await srv.close();
});

// ---------------------------------------------------------------------------
// F06 429 退避后恢复 → 正常
// ---------------------------------------------------------------------------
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
  // maxRetries=3：前两次 429 退避，第三次成功
  await chatStreamWithRetry(
    { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 't' }], timeoutMs: 5000 },
    { maxRetries: 3, load: c },
  );
  assert.ok(calls >= 3, `至少 3 次请求（实际 ${calls}）`);
  assert.ok(c.successStreak >= 1, '成功后 successStreak 累积');
  await srv.close();
});
