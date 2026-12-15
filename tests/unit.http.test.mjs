/**
 * 【做什么】HTTP 工具单测：验证 http_get 工具的参数校验、错误处理、
 * 超时、大小截断、协议限制等边界行为。
 * 【为什么存在】NRF-WO-037 第七阶段 7.4：HTTP 测试。
 * 【与谁关联】tools/http.mjs
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { createHttpGetTool } from '../tools/http.mjs';

let server;
let port;

before(async () => {
  await new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const u = req.url;
      if (u === '/text') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Hello, world!');
      } else if (u === '/json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: 'feather', version: '0.6.0' }));
      } else if (u === '/big') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('x'.repeat(2 * 1024 * 1024));
      } else if (u === '/404') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
      } else if (u === '/500') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
      } else if (u === '/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('slow response');
        }, 5000);
      } else if (u === '/redirect') {
        res.writeHead(302, { Location: '/text' });
        res.end();
      } else if (u === '/head-only') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Custom': 'test-header' });
        res.end();
      } else if (u === '/redirect-protocol') {
        // 重定向到 file:// 协议（应被阻止）
        res.writeHead(302, { Location: 'file:///etc/passwd' });
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve();
    });
  });
});

after(async () => {
  await new Promise((resolve) => server?.close(() => resolve()));
});

function callTool(args) {
  const tool = createHttpGetTool();
  return tool.handler(args, {});
}

test('H01: GET text returns 200', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/text' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 200);
  assert.ok(parsed.body.includes('Hello, world!'));
});

test('H02: GET json returns 200 with formatted JSON', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/json' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 200);
  assert.ok(parsed.body.includes('"name": "feather"'));
});

test('H03: HEAD returns status and headers, no body', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/head-only', method: 'HEAD' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 200);
  assert.strictEqual(parsed.headers['x-custom'], 'test-header');
  assert.strictEqual(parsed.body, undefined);
});

test('H04: 404 returns status 404', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/404' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 404);
});

test('H05: 500 returns status 500', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/500' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 500);
});

test('H06: oversized response is truncated', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/big' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 200);
  assert.strictEqual(parsed.truncated, true);
});

test('H07: redirect is followed', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/redirect' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 200);
  assert.ok(parsed.body.includes('Hello, world!'));
});

test('H08: timeout returns FAILED', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/slow', timeout_ms: 2000 });
  assert.strictEqual(r.outcome, 'FAILED');
  assert.ok(r.content.includes('timeout') || r.content.includes('超时'));
});

test('H09: connection refused returns FAILED', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:1/', timeout_ms: 3000 });
  assert.strictEqual(r.outcome, 'FAILED');
  assert.ok(r.content.includes('local task') || r.content.includes('本地任务'));
});

test('H10: invalid URL returns FAILED', async () => {
  const r = await callTool({ url: 'not-a-url' });
  assert.strictEqual(r.outcome, 'FAILED');
});

test('H11: non-http protocol returns FAILED', async () => {
  const r = await callTool({ url: 'ftp://example.com/file' });
  assert.strictEqual(r.outcome, 'FAILED');
});

test('H12: missing url returns FAILED', async () => {
  const r = await callTool({});
  assert.strictEqual(r.outcome, 'FAILED');
});

// --- NRF-WO-037-R1: 安全边界与补充测试 ---

test('H13: cloud metadata address 169.254.169.254 is blocked', async () => {
  const r = await callTool({ url: 'http://169.254.169.254/latest/meta-data/', timeout_ms: 3000 });
  assert.strictEqual(r.outcome, 'FAILED');
  assert.ok(r.content.includes('元数据') || r.content.includes('metadata') || r.content.includes('禁止'));
});

test('H14: redirect to non-http protocol is blocked', async () => {
  // 创建重定向到 file:// 的端点
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/redirect-protocol' });
  assert.strictEqual(r.outcome, 'FAILED');
  assert.ok(r.content.includes('协议') || r.content.includes('protocol'));
});

test('H15: URL credentials are redacted in error messages', async () => {
  const r = await callTool({ url: 'http://user:secret@127.0.0.1:1/', timeout_ms: 2000 });
  assert.strictEqual(r.outcome, 'FAILED');
  assert.ok(!r.content.includes('secret'), 'password should not appear in output');
  assert.ok(r.content.includes('***'), 'credentials should be redacted');
});

test('H16: localhost access is allowed (single-user local software)', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/text' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.status, 200);
});

test('H17: redirect count is reported', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/redirect' });
  assert.strictEqual(r.outcome, 'COMPLETED');
  const parsed = JSON.parse(r.content);
  assert.strictEqual(parsed.redirects, 1);
});

test('H18: redirect to file protocol blocked', async () => {
  const r = await callTool({ url: 'http://127.0.0.1:' + port + '/redirect-protocol' });
  assert.strictEqual(r.outcome, 'FAILED');
});
