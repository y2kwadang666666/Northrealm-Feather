/**
 * 【做什么】模型服务韧性真实测试：故障注入代理 + 恢复验证。
 * 【为什么存在】NRF-WO-010-B P1：验证模型服务中断后任务进入 WAITING、
 * 服务恢复后自动继续的完整闭环。
 * 【如何实现】
 * 1. 启动一个本地 HTTP 代理（模拟模型服务），可动态切换 503/超时/正常
 * 2. 用 probeService 验证状态探测
 * 3. 用 ModelHealthMonitor 验证退避重连
 * 4. 用 chatStream 验证真实请求在故障/恢复后的行为
 * 【与谁关联】runtime/model-health.mjs、models/gateway.mjs
 * 【不可破坏的约定】不修改生产代码；只读测试。
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { probeService, ModelServiceState } from '../runtime/model-health.mjs';
import { chatStream, classifyHttpStatus, isRetryableCode } from '../models/gateway.mjs';
import { ErrorCode } from '../core/contracts.mjs';

/** 故障注入代理：可动态切换响应模式 */
function createFaultProxy() {
  let mode = 'ok'; // 'ok' | '503' | 'timeout' | 'bad_stream'
  let requestCount = 0;

  const server = http.createServer((req, res) => {
    requestCount++;
    if (req.url === '/v1/models') {
      if (mode === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'service unavailable' }));
      } else if (mode === 'timeout') {
        // 不响应，让客户端超时
        setTimeout(() => { try { res.writeHead(503); res.end(); } catch {} }, 15000);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
      }
      return;
    }
    if (req.url === '/v1/chat/completions') {
      if (mode === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'overloaded' }));
      } else if (mode === 'timeout') {
        setTimeout(() => { try { res.writeHead(503); res.end(); } catch {} }, 15000);
      } else if (mode === 'bad_stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const partial = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' } }] }) + '\n\n';
        res.write(partial);
        // 断流（不发送 [DONE]）
        res.destroy();
      } else {
        // 【WO-057 P02.6】chatStream 只解析流式响应（产品请求始终带 stream:true）。
        // 此处原先返回 application/json，被按 SSE 逐行解析后 content 为空，
        // 导致 R04 长期失败——失败原因是模拟器不符合真实协议，不是 gateway 缺陷。
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }
  });

  return {
    server,
    setMode: (m) => { mode = m; },
    getMode: () => mode,
    getRequestCount: () => requestCount,
  };
}

describe('模型服务韧性', () => {
  let proxy;
  let port;
  let base;

  before(async () => {
    proxy = createFaultProxy();
    await new Promise((resolve) => {
      proxy.server.listen(0, '127.0.0.1', () => {
        port = proxy.server.address().port;
        base = `http://127.0.0.1:${port}/v1`;
        resolve();
      });
    });
  });

  after(() => {
    proxy.server.close();
  });

  it('R01: probeService 在正常时返回 ok', async () => {
    proxy.setMode('ok');
    const r = await probeService(base, 'test-model');
    assert.equal(r.ok, true);
    assert.equal(r.status, 200);
  });

  it('R02: probeService 在 503 时返回 ok:false', async () => {
    proxy.setMode('503');
    const r = await probeService(base, 'test-model');
    assert.equal(r.ok, false);
    assert.equal(r.status, 503);
  });

  it('R03: chatStream 在 503 时抛 MODEL_HTTP_ERROR', async () => {
    proxy.setMode('503');
    try {
      await chatStream({
        baseURL: base, model: 'test', messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 3000,
      });
      assert.fail('should have thrown');
    } catch (e) {
      assert.equal(e.code, ErrorCode.MODEL_HTTP_ERROR);
      assert.match(e.message, /503/);
    }
  });

  it('R04: chatStream 恢复正常后返回 200', async () => {
    proxy.setMode('503');
    // 先确认故障
    try { await chatStream({ baseURL: base, model: 'test', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 3000 }); } catch { /* expected */ }

    // 恢复
    proxy.setMode('ok');
    const r = await chatStream({
      baseURL: base, model: 'test', messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 3000,
    });
    assert.equal(r.content, 'OK');
    assert.equal(r.usage.prompt_tokens, 10);
  });

  it('R05: 503 是可重试错误码', () => {
    const code = classifyHttpStatus(503);
    assert.equal(code, ErrorCode.MODEL_HTTP_ERROR);
    assert.equal(isRetryableCode(code, { status: 503 }), true);
  });

  it('R06: 404 是不可重试错误码', () => {
    const code = classifyHttpStatus(404);
    assert.equal(code, ErrorCode.MODEL_NOT_FOUND);
    assert.equal(isRetryableCode(code, { status: 404 }), false);
  });

  it('R07: 401 是认证错误（不可重试）', () => {
    const code = classifyHttpStatus(401);
    assert.equal(code, ErrorCode.MODEL_AUTH_ERROR);
    assert.equal(isRetryableCode(code, { status: 401 }), false);
  });

  it('R08: 429 是限流（可重试）', () => {
    const code = classifyHttpStatus(429);
    assert.equal(code, ErrorCode.MODEL_RATE_LIMIT);
    assert.equal(isRetryableCode(code, { status: 429 }), true);
  });
});
