/**
 * 【做什么】模型网关的模拟协议测试：正常流、工具分片、畸形帧、不完整参数、HTTP 错误、超时。
 * 【为什么存在】P10.2 要求模拟测试覆盖异常路径。真实模型的异常不好触发，模拟服务可控。
 * 【如何实现】node:http 起本地 SSE 服务，逐用例返回不同响应；直接调用 models/gateway.chatStream。
 * 【与谁关联】models/gateway。
 * 【重要声明】本文件全部是**模拟测试**，不得替代 P10.3–P10.6 的真实模型验收。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chatStream, chatStreamWithRetry } from '../models/gateway.mjs';

/** 起一个可控 SSE 服务，返回 { baseURL, close } */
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

test('正常流：文本增量拼接 + finishReason + usage', async () => {
  const srv = await startServer((req, res) => {
    sseHead(res);
    res.write(frame({ choices: [{ delta: { content: '你好' } }] }));
    res.write(frame({ choices: [{ delta: { content: '，' } }] }));
    res.write(frame({ choices: [{ delta: { content: '灵羽' }, finish_reason: 'stop' }] }));
    res.write(frame({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } }));
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const r = await chatStream({ baseURL: srv.baseURL, model: 'm', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.content, '你好，灵羽');
  assert.equal(r.finishReason, 'stop');
  assert.equal(r.usage.total_tokens, 14);
  assert.equal(r.usage.source, 'measured');
  assert.equal(r.streamed, true);
  await srv.close();
});

test('工具调用：参数分片正确聚合', async () => {
  const srv = await startServer((req, res) => {
    sseHead(res);
    res.write(frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_' } }] } }] }));
    res.write(frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'file', arguments: '{"pa' } }] } }] }));
    res.write(frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] } }] }));
    res.write(frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const r = await chatStream({ baseURL: srv.baseURL, model: 'm', messages: [] });
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].name, 'read_file');
  assert.deepEqual(r.toolCalls[0].arguments, { path: 'a.txt' });
  assert.equal(r.toolCalls[0].complete, true);
  assert.equal(r.finishReason, 'tool_calls');
  await srv.close();
});

test('不完整工具参数 → complete=false（上层必须拒执行）', async () => {
  const srv = await startServer((req, res) => {
    sseHead(res);
    res.write(frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write_file', arguments: '{"path":"a.tx' } }] } }] }));
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const r = await chatStream({ baseURL: srv.baseURL, model: 'm', messages: [] });
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].complete, false, '参数不完整必须标记');
  assert.equal(r.toolCalls[0].rawArguments, '{"path":"a.tx');
  await srv.close();
});

test('畸形数据帧 → 拒绝整条流，不把残缺响应当完整结果', async () => {
  // 判据变更（原断言：跳过畸形帧、badFrames=1、正文照常返回）。
  // 原行为会让"丢过内容"的响应被当作完整结果交付：丢的是正文还是工具参数无法判断。
  // 现改为 Fail-Closed：出现无法解析的数据帧即 MODEL_BAD_STREAM，由上层重试或如实失败。
  const srv = await startServer((req, res) => {
    sseHead(res);
    res.write('data: {not-json\n\n');
    res.write(frame({ choices: [{ delta: { content: 'ok' } }] }));
    res.write('data: [DONE]\n\n');
    res.end();
  });

  await assert.rejects(
    () => chatStream({ baseURL: srv.baseURL, model: 'm', messages: [] }),
    (e) => e.code === 'MODEL_BAD_STREAM',
  );
  await srv.close();
});

test('未知字段不得被当成正文', async () => {
  const srv = await startServer((req, res) => {
    sseHead(res);
    res.write(frame({ choices: [{ delta: { content: '', vendor_magic: 'SHOULD_NOT_APPEAR' } }] }));
    res.write(frame({ choices: [{ delta: { content: 'real' } }] }));
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const r = await chatStream({ baseURL: srv.baseURL, model: 'm', messages: [] });
  assert.equal(r.content, 'real');
  assert.doesNotMatch(r.content, /SHOULD_NOT_APPEAR/);
  await srv.close();
});

test('推理字段与正文分离（不混入 content）', async () => {
  const srv = await startServer((req, res) => {
    sseHead(res);
    res.write(frame({ choices: [{ delta: { reasoning_content: 'thinking...' } }] }));
    res.write(frame({ choices: [{ delta: { content: 'answer' } }] }));
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const r = await chatStream({ baseURL: srv.baseURL, model: 'm', messages: [] });
  assert.equal(r.content, 'answer');
  assert.equal(r.reasoning, 'thinking...');
  await srv.close();
});

test('HTTP 500 → MODEL_HTTP_ERROR 且不重试 4xx', async () => {
  const srv = await startServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'boom' }));
  });

  await assert.rejects(
    () => chatStream({ baseURL: srv.baseURL, model: 'm', messages: [] }),
    (e) => e.code === 'MODEL_HTTP_ERROR' && e.detail.status === 500,
  );
  await srv.close();
});

test('HTTP 400 归类为 MODEL_BAD_REQUEST 且不可重试', async () => {
  const srv = await startServer((req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'bad request' }));
  });

  let retried = false;
  try {
    await assert.rejects(
      () => chatStreamWithRetry(
        { baseURL: srv.baseURL, model: 'm', messages: [] },
        { maxRetries: 2, onRetry: () => { retried = true; } },
      ),
 // 契约变更（ P2.3）：4xx 不再统一为 MODEL_HTTP_ERROR，而是细分错误码
      (e) => e.code === 'MODEL_BAD_REQUEST',
    );
    assert.equal(retried, false, '4xx 不应重试');
  } finally {
    await srv.close();
  }
});

test('HTTP 401 归类为 MODEL_AUTH_ERROR 且不可重试', async () => {
  const srv = await startServer((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid key' }));
  });
  let retried = false;
  try {
    await assert.rejects(
      () => chatStreamWithRetry(
        { baseURL: srv.baseURL, model: 'm', messages: [] },
        { maxRetries: 2, onRetry: () => { retried = true; } },
      ),
      (e) => e.code === 'MODEL_AUTH_ERROR',
    );
    assert.equal(retried, false, '密钥错误重试没有意义，必须直接反馈');
  } finally {
    await srv.close();
  }
});

test('HTTP 429 可重试，且重试次数受上限约束', async () => {
  let hits = 0;
  const srv = await startServer((req, res) => {
    hits += 1;
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
    res.end(JSON.stringify({ error: 'rate limited' }));
  });
  let retried = 0;
  try {
    await assert.rejects(
      () => chatStreamWithRetry(
        { baseURL: srv.baseURL, model: 'm', messages: [] },
        { maxRetries: 1, onRetry: () => { retried += 1; } },
      ),
      (e) => e.code === 'MODEL_RATE_LIMIT',
    );
    assert.equal(retried, 1, '应重试 1 次');
    assert.equal(hits, 2, '总请求数 = 首次 + 1 次重试');
  } finally {
    await srv.close();
  }
});

test('HTTP 503 可重试，最终归类 MODEL_HTTP_ERROR', async () => {
  const srv = await startServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unavailable' }));
  });
  let retried = 0;
  try {
    await assert.rejects(
      () => chatStreamWithRetry(
        { baseURL: srv.baseURL, model: 'm', messages: [] },
        { maxRetries: 1, onRetry: () => { retried += 1; } },
      ),
      (e) => e.code === 'MODEL_HTTP_ERROR' && e.detail?.status === 503,
    );
    assert.equal(retried, 1);
  } finally {
    await srv.close();
  }
});

test('请求超时 → MODEL_TIMEOUT', async () => {
  const srv = await startServer((req, res) => {
    sseHead(res);
 // 故意不结束
  });

  await assert.rejects(
    () => chatStream({ baseURL: srv.baseURL, model: 'm', messages: [], timeoutMs: 150 }),
    (e) => e.code === 'MODEL_TIMEOUT',
  );
  await srv.close();
});

test('服务不可达 → MODEL_UNAVAILABLE', async () => {
  await assert.rejects(
    () => chatStream({ baseURL: 'http://127.0.0.1:1/v1', model: 'm', messages: [], timeoutMs: 1500 }),
    (e) => e.code === 'MODEL_UNAVAILABLE',
  );
});

test('外部取消 → CANCELLED', async () => {
  const srv = await startServer((req, res) => {
    sseHead(res);
    res.write(frame({ choices: [{ delta: { content: 'partial' } }] }));
 // 不结束，等待取消
  });

  const ac = new AbortController();
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(
    () => chatStream({ baseURL: srv.baseURL, model: 'm', messages: [], signal: ac.signal, timeoutMs: 5000 }),
    (e) => e.code === 'CANCELLED',
  );
  await srv.close();
});
