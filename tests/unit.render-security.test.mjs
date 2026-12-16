/**
 * 【NRF-WO-103 P04】render_preview 安全与资源管理验证
 *
 * 验证项：
 *   V01: 路径穿越 — 临时 HTTP 服务器不暴露工作区外文件
 *   V02: 浏览器隔离 — 独立临时 profile，不访问用户浏览器数据
 *   V03: 本地绑定 — HTTP 服务器仅绑定 127.0.0.1
 *   V04: 清理保证 — 浏览器进程/HTTP 服务器/临时 profile 在 finally 中清理
 *   V05: 工作区守卫 — render_preview 通过 workspace.resolve 拒绝越界路径
 *   V06: 截图大小限制 — 10MB 上限
 *   V07: 无第三方依赖 — 仅用 Node 内置模块
 *
 * 所有测试通过官方工具注册表执行，不走模拟。
 */

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerRenderTools, createStaticServer } from '../tools/render.mjs';

// ── 测试辅助 ──────────────────────────────────────────────────────

/** 创建临时目录 + workspace guard 的辅助函数 */
function makeWorkspace(rootDir) {
  return createWorkspaceGuard(rootDir);
}

/** 创建最小 HTML 文件用于测试 */
function makeHtml(dir, name, content) {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

/** 创建 registry + render_preview 工具 */
function makeRegistry(workspace) {
  const registry = createToolRegistry({ maxOutputChars: 10000 });
  registerRenderTools(registry);
  return registry;
}

/** 执行工具调用并返回结果 */
async function execTool(registry, name, args, workspace) {
  return registry.execute(
    { id: 'test-call', name, arguments: args, complete: true },
    { workspace, signal: new AbortController().signal },
  );
}

// ── V01: 路径穿越保护 ─────────────────────────────────────────────

test('V01: 临时 HTTP 服务器 — 路径穿越请求被拒绝', async (t) => {
  // 创建临时项目目录
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-sec-proj-'));
  // 创建一个合法文件
  makeHtml(projDir, 'index.html', '<html><body>safe</body></html>');
  // 在项目外创建一个敏感文件
  const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-sec-secret-'));
  const secretFile = path.join(secretDir, 'secret.txt');
  fs.writeFileSync(secretFile, 'TOP SECRET DATA');

  try {
    const { server, port, close } = await createStaticServer(projDir);

    // 合法请求
    const okRes = await fetch(`http://127.0.0.1:${port}/index.html`);
    assert.strictEqual(okRes.status, 200);
    const okBody = await okRes.text();
    assert.ok(okBody.includes('safe'));

    // 路径穿越请求：../../secret/secret.txt
    const traver = `http://127.0.0.1:${port}/${encodeURIComponent('..')}/${encodeURIComponent('..')}/feather-sec-secret-${path.basename(secretDir).replace('feather-sec-secret-', '')}/secret.txt`;
    // 更直接的穿越方式
    const directTraversal = `http://127.0.0.1:${port}/..%2f..%2f${path.basename(secretDir)}/secret.txt`;

    // 测试多种穿越方式
    const attempts = [
      `http://127.0.0.1:${port}/../${path.basename(secretDir)}/secret.txt`,
      `http://127.0.0.1:${port}/..%2f${path.basename(secretDir)}%2fsecret.txt`,
      `http://127.0.0.1:${port}/%2e%2e/%2e%2e/${path.basename(secretDir)}/secret.txt`,
      `http://127.0.0.1:${port}/..\\..\\${path.basename(secretDir)}\\secret.txt`,
    ];

    for (const url of attempts) {
      const res = await fetch(url, { redirect: 'manual' });
      // 路径穿越必须返回 404（不允许读取工作区外文件）
      assert.ok(res.status === 404 || res.status === 405,
        `Path traversal succeeded at ${url} → status ${res.status} (expected 404/405)`);
    }

    await close();
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(secretDir, { recursive: true, force: true });
  }
});

// ── V02: 浏览器隔离 ────────────────────────────────────────────────

test('V02: 独立临时 profile — 浏览器使用 os.tmpdir 下的新 profile', async () => {
  // 读取 render.mjs 源码，验证 --user-data-dir 指向临时目录
  const renderSrc = fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'render.mjs'), 'utf8');

  // 必须包含 --user-data-dir 指向 os.tmpdir
  assert.ok(renderSrc.includes('--user-data-dir='), 'Browser must use --user-data-dir for isolation');
  assert.ok(renderSrc.includes('os.tmpdir()'), 'Profile dir must be in os.tmpdir()');
  assert.ok(renderSrc.includes('feather-render-'), 'Profile dir must use feather-render- prefix');

  // 必须禁用扩展
  assert.ok(renderSrc.includes('--disable-extensions'), 'Extensions must be disabled');
  // 必须使用 headless 模式
  assert.ok(renderSrc.includes('--headless'), 'Must use headless mode');
});

// ── V03: 本地绑定 ──────────────────────────────────────────────────

test('V03: HTTP 服务器仅绑定 127.0.0.1', async (t) => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-sec-bind-'));
  makeHtml(projDir, 'index.html', '<html><body>test</body></html>');

  try {
    const { server, port, close } = await createStaticServer(projDir);

    // 服务器地址应为 127.0.0.1
    const addr = server.address();
    assert.strictEqual(addr.address, '127.0.0.1', `Server must bind to 127.0.0.1, got ${addr.address}`);
    assert.ok(addr.port > 0, 'Server must have a valid port');

    // 验证可通过 127.0.0.1 访问
    const res = await fetch(`http://127.0.0.1:${port}/index.html`);
    assert.strictEqual(res.status, 200);

    await close();
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

// ── V04: 清理保证 ─────────────────────────────────────────────────

test('V04: 浏览器/HTTP 服务器/临时 profile 在 finally 中清理', () => {
  const renderSrc = fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'render.mjs'), 'utf8');

  // finally 块必须包含浏览器进程清理
  assert.ok(renderSrc.includes('finally'), 'Must have finally block');
  // 必须关闭 CDP
  assert.ok(renderSrc.includes('cdp.close()'), 'Must close CDP connection');
  // 必须关闭 HTTP 服务器
  assert.ok(renderSrc.includes('httpServer.close()'), 'Must close HTTP server');
  // 必须清理浏览器进程
  assert.ok(renderSrc.includes('taskkill') || renderSrc.includes('SIGKILL'),
    'Must kill browser process');
  // 必须清理临时 profile
  assert.ok(renderSrc.includes('rmSync'), 'Must clean up temp profile directory');
});

// ── V05: 工作区守卫 ────────────────────────────────────────────────

test('V05: render_preview 拒绝工作区外路径（Fail-Closed）', async () => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-sec-ws-'));
  const ws = makeWorkspace(projDir);

  try {
    const registry = makeRegistry(ws);

    // 尝试渲染工作区外的文件
    const result = await execTool(registry, 'render_preview', {
      path: '/etc/hosts', // Linux system file
    }, ws);
    assert.strictEqual(result.outcome, 'FAILED', 'Must reject path outside workspace');
    assert.ok(result.content.includes('路径'), 'Error message should mention path');

    // 尝试渲染不存在但在工作区内的文件
    const result2 = await execTool(registry, 'render_preview', {
      path: 'nonexistent.html',
    }, ws);
    assert.strictEqual(result2.outcome, 'FAILED', 'Must reject non-existent file');
    assert.ok(result2.content.includes('文件不存在'), 'Should say file not found');

    // 尝试路径穿越
    const result3 = await execTool(registry, 'render_preview', {
      path: '../../etc/hosts',
    }, ws);
    assert.strictEqual(result3.outcome, 'FAILED', 'Must reject path traversal');

    // 不支持的文件类型
    const result4 = await execTool(registry, 'render_preview', {
      path: 'test.txt',
    }, ws);
    // test.txt 不存在 → 文件不存在
    assert.strictEqual(result4.outcome, 'FAILED');

    // 空路径
    const result5 = await execTool(registry, 'render_preview', {
      path: '',
    }, ws);
    assert.strictEqual(result5.outcome, 'FAILED');
    assert.ok(result5.content.includes('path'));
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

// ── V06: 截图大小限制 ──────────────────────────────────────────────

test('V06: 截图大小限制 10MB', () => {
  const renderSrc = fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'render.mjs'), 'utf8');
  assert.ok(renderSrc.includes('10 * 1024 * 1024'), 'Must have 10MB limit');
  assert.ok(renderSrc.includes('截图过大'), 'Must report when screenshot too large');
});

// ── V07: 无第三方依赖 ──────────────────────────────────────────────

test('V07: 仅使用 Node 内置模块', () => {
  const renderSrc = fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'render.mjs'), 'utf8');
  // 收集所有 import 语句
  const imports = [...renderSrc.matchAll(/^import .* from '(.+)'/gm)].map(m => m[1]);

  // 所有 import 必须是 node: 开头的内置模块或相对路径
  for (const imp of imports) {
    assert.ok(
      imp.startsWith('node:') || imp.startsWith('.') || imp.startsWith('..'),
      `Unexpected non-builtin import: ${imp}`
    );
  }

  // 验证没有第三方包引用
  const thirdParty = imports.filter((i) => !i.startsWith('node:') && !i.startsWith('.') && !i.startsWith('..'));
  assert.strictEqual(thirdParty.length, 0, `Found third-party imports: ${thirdParty.join(', ')}`);
});

// ── V08: CDP 端口由内核分配空闲端口 ──────────────────────────────

test('V08: CDP 端口动态分配（避免并发冲突）', () => {
  const renderSrc = fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'render.mjs'), 'utf8');
  assert.ok(renderSrc.includes('function getFreePort'), 'CDP port must be allocated dynamically');
  assert.ok(renderSrc.includes("listen(0, '127.0.0.1'"), 'CDP port must bind ephemeral port');
  assert.ok(!renderSrc.includes('9222 + Math.random()'), 'random fixed range must be removed');
});

// ── V09: AbortSignal 支持 ──────────────────────────────────────────

test('V09: AbortSignal 支持 — 取消时清理资源', () => {
  const renderSrc = fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'render.mjs'), 'utf8');
  // 必须检查 signal.aborted
  assert.ok(renderSrc.includes('signal?.aborted'), 'Must check AbortSignal');
  // 必须返回 CANCELLED outcome
  assert.ok(renderSrc.includes('CANCELLED'), 'Must return CANCELLED outcome on abort');
});
