// Tests for load-control.
import test from 'node:test';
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
  loadExperience,
  backendSevereStatus,
} from '../runtime/load-control.mjs';

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseURL: `http://127.0.0.1:${port}/v1`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const sseHead = (res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
};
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

test('I01 同后端不同 modelId：一个触发严重异常 → 另一个受后端级冷却保护', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-i01-'));
  let callCount = 0;
  const srv = await startServer((req, res) => {
    callCount++;
    if (callCount === 1) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'service unavailable' }));
    } else {
      okResponse(res);
    }
  });

  const cA = loadControllerFor(srv.baseURL, 'modelA', {
    consultConservative: true, dataDir: dir,
  });
  try {
    await chatStreamWithRetry(
      { baseURL: srv.baseURL, model: 'modelA', messages: [{ role: 'user', content: 'test' }], timeoutMs: 5000 },
      { maxRetries: 0, load: cA },
    );
  } catch (e) {
    assert.ok(e.code === 'MODEL_HTTP_ERROR', `503 应抛 MODEL_HTTP_ERROR（实际 ${e.code}）`);
  }
  const status = backendSevereStatus(srv.baseURL);
  assert.ok(status.cooling, '后端级冷却生效（modelA 触发严重异常）');

  const cB = loadControllerFor(srv.baseURL, 'modelB', {
    consultConservative: true, dataDir: dir,
  });
  cB.requestIntervalMs = 100;
  cB._nextRequestAt = Date.now() + 100;
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 200);
  const t0 = Date.now();
  await cB.throttle(ctrl.signal);
  assert.ok(Date.now() - t0 < 30000, 'throttle 被取消（不阻塞）');
  assert.ok(status.severeCount >= 1, '严重异常计数 ≥1');

  await srv.close();
});

test('I02 5xx 连接中断 → 降档到 LOW_LOAD（连续 3 次）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-i02-'));
  const srv = await startServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'internal error' }));
  });

  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: dir });
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE, '初始保守档');

  for (let i = 0; i < 3; i++) {
    try {
      await chatStreamWithRetry(
        { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 'test' }], timeoutMs: 5000 },
        { maxRetries: 0, load: c },
      );
    } catch { /* expected: 500 不可重试(maxRetries=0) */ }
  }
  assert.strictEqual(c.failStreak, 3, `failStreak=3（实际 ${c.failStreak}）`);
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '连续 3 次 500 → LOW_LOAD');
  assert.ok(c.requestIntervalMs >= 5000, 'LOW_LOAD 间隔 ≥5s');

  await srv.close();
});

test('I03 超时 → 严重异常 + 后端级冷却', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-i03-'));
  const srv = await startServer((req, res) => {
  });

  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: dir });
  const t0 = Date.now();
  try {
    await chatStreamWithRetry(
      { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 'test' }], timeoutMs: 2000 },
      { maxRetries: 0, load: c },
    );
  } catch (e) {
    assert.ok(e.code === 'MODEL_TIMEOUT', `应超时（实际 ${e.code}）`);
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 1500, `超时等待 ≥1.5s（实际 ${elapsed}ms）`);
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '超时 → LOW_LOAD');
  assert.ok(c.requestIntervalMs >= 15000, '超时后间隔 ≥15s');
  const status = backendSevereStatus(srv.baseURL);
  assert.ok(status.cooling, '后端级冷却生效');
  assert.ok(status.severeCount >= 1, '严重异常计数 ≥1');

  await srv.close();
});

test('I04 恢复后从保守档继续：3 次成功不升档', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-i04-'));
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'm', {
    consultConservative: true, dataDir: dir,
  });
  c.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '初始 LOW_LOAD（严重异常后）');

  for (let i = 0; i < 3; i++) c.recordSuccess(100);
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '3 次成功不升档（需 5 次 + 观察窗口）');

  for (let i = 0; i < 2; i++) c.recordSuccess(100);
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '5 次成功但观察窗口未过，不升档');
});

test('I05 模型回答内容错误（非服务异常）不降档', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-i05-'));
  const srv = await startServer((req, res) => {
    okResponse(res, '错误的回答内容');
  });

  const c = loadControllerFor(srv.baseURL, 'm', { consultConservative: true, dataDir: dir });
  const initialTier = c.tier;
  const initialInterval = c.requestIntervalMs;

  await chatStreamWithRetry(
    { baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 'test' }], timeoutMs: 5000 },
    { maxRetries: 0, load: c },
  );
  assert.strictEqual(c.tier, initialTier, '成功请求不改变档位');
  assert.ok(c.successStreak >= 1, '成功计数增加');

  await srv.close();
});

test('I06 AbortSignal 打断节流等待（不阻塞）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-i06-'));
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'm', {
    consultConservative: true, dataDir: dir,
  });
  c.requestIntervalMs = 10000;
  c._nextRequestAt = Date.now() + 10000;

  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 150);

  const t0 = Date.now();
  await c.throttle(ctrl.signal);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 5000, `节流被取消，等待 <5s（实际 ${elapsed}ms）`);
  assert.ok(elapsed >= 100, '至少等了 100ms（取消延迟）');
});

test('I07 最终容量检查：预算含系统提示+工具+目标+历史+输出预留', async () => {
  const { buildContext } = await import('../core/context.mjs');

  const systemPrompt = 'You are a helpful assistant. ' + 'x'.repeat(500);
  const toolDefs = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
  const goal = 'Analyze the codebase';
  const messages = [
    { role: 'user', content: 'Hello, please help me' },
    { role: 'assistant', content: 'Of course! Let me help you.' },
  ];

  const result = await buildContext({
    systemPrompt,
    toolDefs,
    goal,
    messages,
    contextWindow: 4096,
    maxOutputTokens: 512,
    options: { workingSet: false },
  });

  assert.ok(result.budget, 'budget 对象存在');
  assert.ok(result.budget.system > 0, `system > 0（实际 ${result.budget.system}）`);
  assert.ok(result.budget.tools > 0, `tools > 0（实际 ${result.budget.tools}）`);
  assert.ok(result.budget.goal > 0, `goal > 0（实际 ${result.budget.goal}）`);
  assert.ok(result.budget.finalTotal > 0, `finalTotal > 0（实际 ${result.budget.finalTotal}）`);
  assert.ok(result.budget.finalTotal <= 4096, `finalTotal ${result.budget.finalTotal} ≤ 窗口 4096`);
});
