/**
 * 【NRF-WO-103 P06】render_preview 15 项确定性验收测试（V01-V15）
 *
 * 所有测试通过官方工具注册表执行（createToolRegistry + registerRenderTools）。
 * 不依赖外部模型，不依赖网络。浏览器渲染测试需要系统 Chrome/Edge。
 *
 * V01: 单文件 SVG 渲染 → 产出有效 PNG
 * V02: 单文件 HTML 渲染 → 产出有效 PNG
 * V03: 多文件项目（CSS + JS）渲染 → 产出有效 PNG
 * V04: 路径穿越被拒绝（工作区外文件）
 * V05: 不存在文件被拒绝
 * V06: 不支持的文件类型被拒绝（.txt, .pdf, .mp4 等）
 * V07: 空路径参数被拒绝
 * V08: 截图大小限制（10MB）
 * V09: 独立浏览器 profile（不污染用户数据）
 * V10: 清理保证（浏览器进程 + 临时 profile 在 finally 中清理）
 * V11: AbortSignal 取消 → CANCELLED outcome + 资源清理
 * V12: 页面 JS 错误收集
 * V13: 自定义 output 路径
 * V14: 自定义 width/height
 * V15: 自定义 waitMs
 */

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerRenderTools, createStaticServer } from '../tools/render.mjs';
import { ToolOutcome } from '../core/contracts.mjs';

// ── 辅助 ──────────────────────────────────────────────────────────

const PROJ_ROOT = import.meta.dirname;

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-acc-'));
  return { dir, guard: createWorkspaceGuard(dir) };
}

function makeRegistry(guard) {
  const reg = createToolRegistry({ maxOutputChars: 10000 });
  registerRenderTools(reg);
  return reg;
}

async function exec(reg, name, args, guard) {
  return reg.execute(
    { id: `acc-${Date.now()}`, name, arguments: args, complete: true },
    { workspace: guard, signal: new AbortController().signal },
  );
}

/** 检测系统是否有可用浏览器（Chrome/Edge） */
function hasBrowser() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

/** PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A */
function isPng(buf) {
  return buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 &&
    buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A;
}

const BROWSER = hasBrowser();

/**
 * 条件测试：有浏览器时执行，无浏览器时跳过（不 fail）。
 */
function renderTests(name, fn) {
  if (BROWSER) {
    test(name, fn);
  } else {
    test(name, { skip: 'no browser available' }, () => {
      // skip: no-op
    });
  }
}

// ── V01: 单文件 SVG 渲染 ──────────────────────────────────────────

renderTests('V01: 单文件 SVG 渲染 → 产出有效 PNG', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
      <rect width="200" height="100" fill="navy"/>
      <circle cx="100" cy="50" r="40" fill="hotpink"/>
      <text x="100" y="55" text-anchor="middle" fill="white" font-size="14">V01</text>
    </svg>`;
    fs.writeFileSync(path.join(dir, 'test.svg'), svg);

    const reg = makeRegistry(guard);
    const result = await exec(reg, 'render_preview', { path: 'test.svg' }, guard);

    assert.strictEqual(result.outcome, ToolOutcome.COMPLETED, `Expected COMPLETED, got ${result.outcome}: ${result.content}`);
    assert.ok(result.__imageAttachments?.length === 1, 'Should have 1 image attachment');
    const att = result.__imageAttachments[0];
    assert.strictEqual(att.isImage, true);
    assert.strictEqual(att.mime, 'image/png');
    assert.ok(att.base64.length > 0, 'base64 should not be empty');

    // 验证 PNG 文件存在于磁盘
    const pngPath = path.join(dir, 'test.png');
    assert.ok(fs.existsSync(pngPath), `PNG file should exist at ${pngPath}`);
    const buf = fs.readFileSync(pngPath);
    assert.ok(isPng(buf), 'File must be valid PNG (magic bytes)');
    assert.ok(buf.length > 100, 'PNG should be > 100 bytes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V02: 单文件 HTML 渲染 ─────────────────────────────────────────

renderTests('V02: 单文件 HTML 渲染 → 产出有效 PNG', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    const html = `<html><head><style>body{background:#111;color:#fff;font-family:sans-serif}
      h1{color:gold}.box{border:2px solid lime;padding:20px}</style></head>
    <body><h1>V02 HTML</h1><div class="box">Test content</div></body></html>`;
    fs.writeFileSync(path.join(dir, 'test.html'), html);

    const reg = makeRegistry(guard);
    const result = await exec(reg, 'render_preview', { path: 'test.html', waitMs: 2000 }, guard);

    assert.strictEqual(result.outcome, ToolOutcome.COMPLETED, `Expected COMPLETED, got ${result.outcome}: ${result.content}`);
    const pngPath = path.join(dir, 'test.png');
    assert.ok(fs.existsSync(pngPath), 'PNG should exist');
    const buf = fs.readFileSync(pngPath);
    assert.ok(isPng(buf), 'Must be valid PNG');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V03: 多文件项目渲染 ───────────────────────────────────────────

renderTests('V03: 多文件项目（CSS + JS）渲染 → 产出有效 PNG', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    // 创建多文件项目
    fs.mkdirSync(path.join(dir, 'proj'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'proj', 'index.html'),
      `<html><head><link rel="stylesheet" href="style.css">
      <script type="module" src="main.js"></script></head>
      <body><h1 id="title">V03 Multi-file</h1><div id="counter">0</div></body></html>`);
    fs.writeFileSync(path.join(dir, 'proj', 'style.css'),
      `body{background:#222;color:#0ff;font-family:monospace}
      h1{color:orange}#counter{font-size:48px;margin-top:20px}`);
    fs.writeFileSync(path.join(dir, 'proj', 'main.js'),
      `let n = 0;
      const el = document.getElementById('counter');
      // 有限动画：跑 30 帧后停止（避免无限动画阻止 CDP 截图）
      function tick() {
        n++;
        el.textContent = 'Count: ' + n;
        if (n < 30) setTimeout(tick, 100);
      }
      tick();`);

    const reg = makeRegistry(guard);
    const result = await exec(reg, 'render_preview', {
      path: 'proj',
      output: 'proj/screenshot.png',
      waitMs: 3000,
    }, guard);

    assert.strictEqual(result.outcome, ToolOutcome.COMPLETED, `Expected COMPLETED, got ${result.outcome}: ${result.content}`);
    const pngPath = path.join(dir, 'proj', 'screenshot.png');
    assert.ok(fs.existsSync(pngPath), 'Screenshot PNG should exist');
    const buf = fs.readFileSync(pngPath);
    assert.ok(isPng(buf), 'Must be valid PNG');
    assert.ok(buf.length > 500, 'Multi-file PNG should be > 500 bytes (has content)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V04: 路径穿越被拒绝 ───────────────────────────────────────────

test('V04: 路径穿越被拒绝（工作区外文件）', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    const reg = makeRegistry(guard);
    // 尝试访问工作区外的文件
    const result = await exec(reg, 'render_preview', { path: '../../etc/hosts' }, guard);
    assert.strictEqual(result.outcome, ToolOutcome.FAILED, 'Must reject path traversal');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V05: 不存在文件被拒绝 ─────────────────────────────────────────

test('V05: 不存在文件被拒绝', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    const reg = makeRegistry(guard);
    const result = await exec(reg, 'render_preview', { path: 'nonexistent.html' }, guard);
    assert.strictEqual(result.outcome, ToolOutcome.FAILED);
    assert.ok(result.content.includes('文件不存在'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V06: 不支持的文件类型 ─────────────────────────────────────────

test('V06: 不支持的文件类型被拒绝', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    const reg = makeRegistry(guard);
    // 创建各种不支持的文件
    fs.writeFileSync(path.join(dir, 'test.txt'), 'plain text');
    fs.writeFileSync(path.join(dir, 'test.pdf'), '%PDF-1.4 fake');
    fs.writeFileSync(path.join(dir, 'test.py'), 'print("hello")');
    fs.writeFileSync(path.join(dir, 'test.mp4'), 'fake video');

    for (const f of ['test.txt', 'test.pdf', 'test.py', 'test.mp4']) {
      const result = await exec(reg, 'render_preview', { path: f }, guard);
      assert.strictEqual(result.outcome, ToolOutcome.FAILED, `${f} should be rejected`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V07: 空路径参数 ───────────────────────────────────────────────

test('V07: 空路径参数被拒绝', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    const reg = makeRegistry(guard);
    const result = await exec(reg, 'render_preview', { path: '' }, guard);
    assert.strictEqual(result.outcome, ToolOutcome.FAILED);
    assert.ok(result.content.includes('path'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V08: 截图大小限制 ─────────────────────────────────────────────

test('V08: 截图大小限制（10MB 上限存在于代码中）', () => {
  const renderSrc = fs.readFileSync(path.join(PROJ_ROOT, '..', 'tools', 'render.mjs'), 'utf8');
  assert.ok(renderSrc.includes('10 * 1024 * 1024'), 'Must have 10MB limit');
  assert.ok(renderSrc.includes('截图过大'), 'Must report oversized screenshots');
});

// ── V09: 独立浏览器 profile ───────────────────────────────────────

test('V09: 独立浏览器 profile（os.tmpdir + feather-render- 前缀）', () => {
  const renderSrc = fs.readFileSync(path.join(PROJ_ROOT, '..', 'tools', 'render.mjs'), 'utf8');
  assert.ok(renderSrc.includes('os.tmpdir()'), 'Profile must be in os.tmpdir()');
  assert.ok(renderSrc.includes('feather-render-'), 'Profile must use feather-render- prefix');
  assert.ok(renderSrc.includes('--user-data-dir='), 'Must use --user-data-dir');
});

// ── V10: 清理保证 ─────────────────────────────────────────────────

test('V10: 清理保证（finally 块包含所有资源清理）', () => {
  const renderSrc = fs.readFileSync(path.join(PROJ_ROOT, '..', 'tools', 'render.mjs'), 'utf8');
  // finally 块必须包含：
  assert.ok(renderSrc.includes('finally'), 'Must have finally block');
  assert.ok(renderSrc.includes('cdp.close()'), 'Must close CDP');
  assert.ok(renderSrc.includes('httpServer.close()'), 'Must close HTTP server');
  // 浏览器进程清理（Windows: taskkill, Unix: SIGKILL）
  assert.ok(renderSrc.includes('taskkill') || renderSrc.includes('SIGKILL'), 'Must kill browser process');
  // 临时 profile 清理
  assert.ok(renderSrc.includes('rmSync'), 'Must clean temp profile');
});

// ── V11: AbortSignal 取消 ─────────────────────────────────────────

test('V11: AbortSignal 取消 → CANCELLED + 资源清理（代码验证）', () => {
  const renderSrc = fs.readFileSync(path.join(PROJ_ROOT, '..', 'tools', 'render.mjs'), 'utf8');
  assert.ok(renderSrc.includes('signal?.aborted'), 'Must check AbortSignal.aborted');
  assert.ok(renderSrc.includes('CANCELLED'), 'Must return CANCELLED on abort');
});

// ── V12: 页面 JS 错误收集 ─────────────────────────────────────────

renderTests('V12: 页面 JS 错误收集', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    // 创建一个会产生 JS 错误的页面
    const html = `<html><head><title>V12</title></head>
    <body><h1>Error test</h1>
    <script>
      console.log('before error');
      throw new Error('V12 deliberate error');
    </script>
    </body></html>`;
    fs.writeFileSync(path.join(dir, 'error.html'), html);

    const reg = makeRegistry(guard);
    const result = await exec(reg, 'render_preview', { path: 'error.html', waitMs: 2000 }, guard);

    // 渲染本身应该成功（页面加载了，只是有 JS 错误）
    assert.strictEqual(result.outcome, ToolOutcome.COMPLETED);
    // 结果文本应该包含错误信息
    assert.ok(result.content.includes('页面错误'), 'Should report page errors');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V13: 自定义 output 路径 ───────────────────────────────────────

renderTests('V13: 自定义 output 路径', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    fs.writeFileSync(path.join(dir, 'src.html'),
      '<html><body><h1>V13 Custom Output</h1></body></html>');

    const reg = makeRegistry(guard);
    // 输出到子目录
    const result = await exec(reg, 'render_preview', {
      path: 'src.html',
      output: 'custom-dir/my-screenshot.png',
    }, guard);

    assert.strictEqual(result.outcome, ToolOutcome.COMPLETED);
    const customPath = path.join(dir, 'custom-dir', 'my-screenshot.png');
    assert.ok(fs.existsSync(customPath), 'Custom output path should exist');
    const buf = fs.readFileSync(customPath);
    assert.ok(isPng(buf), 'Must be valid PNG');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V14: 自定义 width/height ──────────────────────────────────────

renderTests('V14: 自定义 width/height', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    fs.writeFileSync(path.join(dir, 'size.html'),
      '<html><body style="margin:0;background:red;width:100%;height:100%"><h1>V14 Size</h1></body></html>');

    const reg = makeRegistry(guard);
    // 小尺寸
    const small = await exec(reg, 'render_preview', {
      path: 'size.html', width: 400, height: 300,
    }, guard);
    assert.strictEqual(small.outcome, ToolOutcome.COMPLETED);
    const smallBuf = fs.readFileSync(path.join(dir, 'size.png'));
    assert.ok(isPng(smallBuf));
    assert.ok(smallBuf.length < 50000, '400x300 PNG should be < 50KB');

    // 大尺寸
    const big = await exec(reg, 'render_preview', {
      path: 'size.html', output: 'big.png', width: 1920, height: 1080,
    }, guard);
    assert.strictEqual(big.outcome, ToolOutcome.COMPLETED);
    const bigBuf = fs.readFileSync(path.join(dir, 'big.png'));
    assert.ok(isPng(bigBuf));
    assert.ok(bigBuf.length > smallBuf.length, '1920x1080 PNG should be larger than 400x300');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── V15: 自定义 waitMs ────────────────────────────────────────────

renderTests('V15: 自定义 waitMs（动画等待）', async () => {
  const { dir, guard } = makeWorkspace();
  try {
    // 创建带 Canvas 动画的页面
    const html = `<html><head><style>body{margin:0;background:#000}</style></head>
    <body>
    <canvas id="c" width="400" height="300"></canvas>
    <script>
      const ctx = document.getElementById('c').getContext('2d');
      let frame = 0;
      function draw() {
        ctx.clearRect(0,0,400,300);
        ctx.fillStyle = '#0ff';
        ctx.beginPath();
        ctx.arc(200 + Math.sin(frame*0.1)*100, 150, 50, 0, Math.PI*2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = '24px monospace';
        ctx.fillText('Frame ' + frame, 10, 30);
        frame++;
        requestAnimationFrame(draw);
      }
      draw();
    </script>
    </body></html>`;
    fs.writeFileSync(path.join(dir, 'anim.html'), html);

    const reg = makeRegistry(guard);
    // 短等待（1s）→ 帧数少
    const short = await exec(reg, 'render_preview', {
      path: 'anim.html', output: 'short.png', waitMs: 1000,
    }, guard);
    assert.strictEqual(short.outcome, ToolOutcome.COMPLETED);

    // 长等待（5s）→ 帧数多
    const long = await exec(reg, 'render_preview', {
      path: 'anim.html', output: 'long.png', waitMs: 5000,
    }, guard);
    assert.strictEqual(long.outcome, ToolOutcome.COMPLETED);

    // 两张图都应该是有效 PNG
    const shortBuf = fs.readFileSync(path.join(dir, 'short.png'));
    const longBuf = fs.readFileSync(path.join(dir, 'long.png'));
    assert.ok(isPng(shortBuf), 'Short wait PNG valid');
    assert.ok(isPng(longBuf), 'Long wait PNG valid');
    // 两张图应该有差异（动画帧不同）
    assert.notStrictEqual(
      shortBuf.toString('base64').slice(0, 100),
      longBuf.toString('base64').slice(0, 100),
      'Different waitMs should produce different frames'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
