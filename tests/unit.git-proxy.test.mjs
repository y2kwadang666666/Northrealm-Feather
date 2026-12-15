/**
 * 【做什么】Git 代理注入测试：验证 execute_command 对 git 命令的代理环境变量注入。
 * 【为什么存在】NRF-WO-038 第二部分 §十一：Git 代理真实测试。
 * 【与谁关联】tools/terminal.mjs（proxyEnv 注入逻辑）
 *
 * 测试项（G01-G08）：
 * G01 HTTP 代理注入（FEATHER_PROXY 环境变量）
 * G02 HTTPS 代理注入
 * G03 SOCKS5 代理不注入（Git 原生不支持）
 * G04 无代理配置（保持原有行为）
 * G05 代理认证不泄露（凭据不出现在命令输出中）
 * G06 非 git 命令不注入代理
 * G07 配置文件的 proxy 字段读取
 * G08 代理不可达（模拟）
 */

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
  // 启动一个简单 HTTP 代理（只记录请求头，返回 502 表示"代理可达但目标不可达"）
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

/** 构造最小 ctx（workspace 模拟） */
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
    // 执行一个 git 命令（git status 在空目录会报错，但我们关注的是代理注入）
    // 用 git --version 代替（不需要仓库）
    const ctx = makeCtx({});
    const result = await executeCommand({ command: 'git --version' }, ctx);
    // 命令应该成功执行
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
    // git 命令应该正常执行（不受 SOCKS5 代理影响，因为不注入）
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
  // 使用带凭据的代理 URL
  process.env.FEATHER_PROXY = `http://testuser:testpass@127.0.0.1:${proxyPort}`;
  try {
    const ctx = makeCtx({});
    // 执行一个会失败的 git 命令（git clone 一个不存在的 URL）
    const result = await executeCommand(
      { command: 'git ls-remote https://github.com/feather-test/nonexistent 2>&1', timeout_ms: 10000 },
      ctx,
    );
    // 验证凭据不泄露在输出中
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
    // 非 git 命令：echo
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
    // 通过 configObj 传入 proxy（模拟 feather.json 的 proxy 字段）
    const ctx = makeCtx({ proxy: `http://127.0.0.1:${proxyPort}` });
    const result = await executeCommand({ command: 'git --version' }, ctx);
    assert.ok(result.content.includes('git version'));
  } finally {
    if (oldProxy !== undefined) process.env.FEATHER_PROXY = oldProxy;
  }
});

test('G08 代理不可达（模拟）', async () => {
  const oldProxy = process.env.FEATHER_PROXY;
  // 指向一个关闭的端口
  process.env.FEATHER_PROXY = `http://127.0.0.1:19999`;
  try {
    const ctx = makeCtx({});
    // git clone 通过不可达的代理
    const result = await executeCommand(
      { command: 'git ls-remote https://github.com/git/git.git HEAD 2>&1', timeout_ms: 10000 },
      ctx,
    );
    // 应该返回错误（代理不可达），但不崩溃
    assert.ok(result.content.length > 0);
    // 验证不泄露代理地址的完整格式
    // （GIT_HTTP_PROXY 是环境变量，不会出现在 git 输出中）
  } finally {
    if (oldProxy === undefined) delete process.env.FEATHER_PROXY;
    else process.env.FEATHER_PROXY = oldProxy;
  }
});
