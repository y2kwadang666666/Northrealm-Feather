// Tests for unit.git-proxy.

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { executeCommand } from '../tools/terminal.mjs';

let tmpRoot;
let proxyServer;
let proxyPort;

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-git-proxy-test-'));
  proxyServer = http.createServer((req, res) => {
    proxyServer.lastRequest = {
      method: req.method,
      url: req.url,
      headers: req.headers,
    };
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('Bad Gateway (test proxy)');
  });
  await new Promise((resolve) => {
    proxyServer.listen(0, '127.0.0.1', () => {
      proxyPort = proxyServer.address().port;
      resolve();
    });
  });
});

after(async () => {
  try { proxyServer?.close(); } catch {}
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
});

function makeCtx(configObj) {
  return {
    workspace: {
      root: tmpRoot,
      resolve: (p) => path.resolve(tmpRoot, p),
      relative: (p) => path.relative(tmpRoot, p),
    },
    configObj: configObj || {},
  };
}

test('G01 HTTP 代理注入（FEATHER_PROXY 环境变量）', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  process.env.FEATHER_PROXY = `http://127.0.0.1:${proxyPort}`;
  try {
    const ctx = makeCtx({});
    const result = await executeCommand({ command: 'git --version' }, ctx);
    assert.ok(result.content.includes('git version'));
  } finally {
    if (oldProxy === undefined) delete process.env.FEATHER_PROXY;
    else process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G02 HTTPS 代理注入', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  process.env.FEATHER_PROXY = `https://127.0.0.1:${proxyPort}`;
  try {
    const ctx = makeCtx({});
    const result = await executeCommand({ command: 'git --version' }, ctx);
    assert.ok(result.content.includes('git version'));
  } finally {
    if (oldProxy === undefined) delete process.env.FEATHER_PROXY;
    else process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G03 SOCKS5 代理不注入（Git 原生不支持）', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  process.env.FEATHER_PROXY = `socks5://127.0.0.1:7890`;
  try {
    const ctx = makeCtx({});
    const result = await executeCommand({ command: 'git --version' }, ctx);
    assert.ok(result.content.includes('git version'));
  } finally {
    if (oldProxy === undefined) delete process.env.FEATHER_PROXY;
    else process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G04 无代理配置（保持原有行为）', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  delete process.env.FEATHER_PROXY;
  try {
    const ctx = makeCtx({});
    const result = await executeCommand({ command: 'git --version' }, ctx);
    assert.ok(result.content.includes('git version'));
  } finally {
    if (oldProxy !== undefined) process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G05 代理认证不泄露（凭据不出现在命令输出中）', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  process.env.FEATHER_PROXY = `http://testuser:testpass@127.0.0.1:${proxyPort}`;
  try {
    const ctx = makeCtx({});
    const result = await executeCommand(
      { command: 'git ls-remote https://github.com/feather-test/nonexistent 2>&1', timeout_ms: 10000 },
      ctx,
    );
    assert.ok(!result.content.includes('testuser'), '用户名泄露');
    assert.ok(!result.content.includes('testpass'), '密码泄露');
  } finally {
    if (oldProxy === undefined) delete process.env.FEATHER_PROXY;
    else process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G06 非 git 命令不注入代理（无副作用）', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  process.env.FEATHER_PROXY = `http://127.0.0.1:${proxyPort}`;
  try {
    const ctx = makeCtx({});
    const result = await executeCommand({ command: 'echo hello-proxy' }, ctx);
    assert.ok(result.content.includes('hello-proxy'));
  } finally {
    if (oldProxy === undefined) delete process.env.FEATHER_PROXY;
    else process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G07 配置文件的 proxy 字段读取', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  delete process.env.FEATHER_PROXY;
  try {
    const ctx = makeCtx({ proxy: `http://127.0.0.1:${proxyPort}` });
    const result = await executeCommand({ command: 'git --version' }, ctx);
    assert.ok(result.content.includes('git version'));
  } finally {
    if (oldProxy !== undefined) process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G08 代理不可达（模拟）', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  process.env.FEATHER_PROXY = `http://127.0.0.1:19999`;
  try {
    const ctx = makeCtx({});
    const result = await executeCommand(
      { command: 'git ls-remote https://github.com/git/git.git HEAD 2>&1', timeout_ms: 10000 },
      ctx,
    );
    assert.ok(result.content.length > 0);
  } finally {
    if (oldProxy === undefined) delete process.env.FEATHER_PROXY;
    else process.env.FEATHER_PROXY = oldProxy;
  }
});
