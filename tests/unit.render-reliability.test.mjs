/**
 * 【做什么】NRF-WO-104 P03：render_preview 可靠性收口。
 * 【为什么存在】WO-103 只证明"能出 PNG"，但产品入口、像素精度、持续动画、
 *   本地 WebGL 与副作用语义尚未闭环。本测试逐项验证真实工具契约与真实渲染结果。
 * 【如何实现】
 *   - 注册矩阵：CLI / GUI / Arena / 双 Agent Developer 必须有 render_preview；
 *     Reviewer / 仲裁者按只读白名单不得获得该工具。
 *   - SVG：解析 PNG 像素，验证关键区域颜色与尺寸。
 *   - 持续动画：同一页面不同等待时刻截图字节不同，证明动画仍在运行。
 *   - 本地 WebGL：无 CDN 依赖的 canvas 场景可渲染出指定清屏色。
 *   - 副作用：工具声明 sideEffect=false；PNG 写入不得冒充工程写入证据。
 * 【与谁关联】tools/render.mjs、tools/registry.mjs、cli/main.mjs、core/task.mjs、gui/server.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerRenderTools } from '../tools/render.mjs';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function browserAvailable() {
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
  return candidates.some((p) => { try { return fs.existsSync(p); } catch { return false; } });
}
const BROWSER = browserAvailable();
function renderTest(name, fn) {
  if (BROWSER) test(name, fn);
  else test(name, { skip: 'no browser available' }, () => {});
}

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo104-render-rel-'));
  return { dir, guard: createWorkspaceGuard(dir) };
}

function makeRegistry() {
  const reg = createToolRegistry({ maxOutputChars: 12000 });
  registerRenderTools(reg);
  return reg;
}

async function render(reg, guard, args) {
  return reg.execute(
    { id: `rel-${Date.now()}-${Math.random()}`, name: 'render_preview', arguments: args, complete: true },
    { workspace: guard, signal: new AbortController().signal },
  );
}

/** Minimal PNG decoder for 8-bit RGB/RGBA, non-interlaced screenshots. */
function decodePng(file) {
  const buf = fs.readFileSync(file);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.subarray(0, 8).equals(sig), '不是有效 PNG');
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  assert.equal(bitDepth, 8, '仅支持 8-bit PNG');
  assert.equal(interlace, 0, '不支持隔行 PNG');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(channels, `不支持 colorType=${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos++];
    const src = raw.subarray(pos, pos + stride);
    pos += stride;
    const dst = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? dst[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = src[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += Math.floor((a + b) / 2);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      } else {
        assert.equal(filter, 0, `未知 PNG filter=${filter}`);
      }
      dst[i] = v & 0xff;
    }
  }
  function pixel(x, y) {
    const i = y * stride + x * channels;
    return [out[i], out[i + 1], out[i + 2]];
  }
  return { width, height, pixel };
}

const SVG_PRECISE = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
  <rect x="0" y="0" width="120" height="80" fill="rgb(0,0,255)"/>
  <rect x="0" y="0" width="50" height="30" fill="rgb(255,0,0)"/>
  <rect x="70" y="50" width="50" height="30" fill="rgb(0,180,0)"/>
</svg>`;

const ANIMATED = `<!doctype html><html><body style="margin:0;background:#000">
<canvas id="c" width="240" height="160"></canvas><script>
const ctx=document.getElementById('c').getContext('2d');
let t=0;
function frame(){ t+=0.3; ctx.fillStyle='#000';ctx.fillRect(0,0,240,160);
ctx.fillStyle='#ff0000';ctx.fillRect(20+(t*7)%180,60,40,40); requestAnimationFrame(frame); }
requestAnimationFrame(frame);
</script></body></html>`;

const WEBGL_LOCAL = `<!doctype html><html><body style="margin:0"><canvas id="g" width="80" height="60"></canvas><script>
const gl=document.getElementById('g').getContext('webgl');
gl.clearColor(0,0.5,1,1); gl.clear(gl.COLOR_BUFFER_BIT);
</script></body></html>`;

test('P03-01: 工具契约——render_preview 为只读声明、60s 超时、path 必填', () => {
  const reg = makeRegistry();
  const def = reg.get('render_preview');
  assert.ok(def, 'render_preview 必须已注册');
  assert.equal(def.sideEffect, false, '源文件不应被声明为写操作');
  assert.equal(def.timeoutMs, 60000);
  assert.deepEqual(def.parameters.required, ['path']);
});

test('P03-02: 注册矩阵——GUI/Arena/CLI/Developer 有 render，Reviewer/仲裁无 render', () => {
  const gui = readSrc('gui/server.mjs');
  assert.ok(/function createRegistry\(\)[\s\S]*?registerRenderTools\(registry\)/.test(gui), 'GUI 普通 registry 应注册 render');
  assert.ok(/function createArenaRegistry\(ws\)[\s\S]*?registerRenderTools\(registry\)/.test(gui), 'GUI Arena registry 应注册 render');

  const cli = readSrc('cli/main.mjs');
  assert.ok(cli.includes("import { registerRenderTools } from '../tools/render.mjs';"), 'CLI 应导入 render');
  assert.ok(/bootstrap[\s\S]*?registerRenderTools\(registry\)/.test(cli), 'CLI bootstrap 应注册 render');

  const task = readSrc('core/task.mjs');
  assert.ok(task.includes("import { registerRenderTools } from '../tools/render.mjs';"), '双 Agent 应导入 render');
  assert.ok(/if \(!reviewMode\) registerRenderTools\(full\)/.test(task), 'Developer 全量 registry 应注册 render');

  const arbitration = readSrc('core/arbitration.mjs');
  assert.ok(!arbitration.includes('registerRenderTools'), '仲裁者不应获得渲染写副作用工具');
});

renderTest('P03-03: SVG 精确转换——尺寸与关键像素颜色正确', async () => {
  const { dir, guard } = makeWorkspace();
  fs.writeFileSync(path.join(dir, 'precise.svg'), SVG_PRECISE);
  const reg = makeRegistry();
  const res = await render(reg, guard, { path: 'precise.svg', output: 'precise.png', width: 120, height: 80, waitMs: 200 });
  assert.equal(res.outcome, 'COMPLETED', res.content);
  const png = decodePng(path.join(dir, 'precise.png'));
  assert.equal(png.width, 120);
  assert.equal(png.height, 80);
  const red = png.pixel(10, 10);
  const blue = png.pixel(90, 10);
  const green = png.pixel(90, 65);
  assert.ok(red[0] > 200 && red[1] < 60 && red[2] < 60, `左上应为红色，实际=${red}`);
  assert.ok(blue[2] > 200 && blue[0] < 60, `右上应为蓝色，实际=${blue}`);
  assert.ok(green[1] > 120 && green[0] < 60, `右下应为绿色，实际=${green}`);
});

renderTest('P03-04: 持续动画——不同等待时刻截图不同，证明动画未停止', async () => {
  const { dir, guard } = makeWorkspace();
  fs.writeFileSync(path.join(dir, 'animated.html'), ANIMATED);
  const reg = makeRegistry();
  const a = await render(reg, guard, { path: 'animated.html', output: 'a.png', width: 240, height: 160, waitMs: 300 });
  const b = await render(reg, guard, { path: 'animated.html', output: 'b.png', width: 240, height: 160, waitMs: 1200 });
  assert.equal(a.outcome, 'COMPLETED', a.content);
  assert.equal(b.outcome, 'COMPLETED', b.content);
  assert.ok(!a.content.includes('⚠️ 页面错误'), `第一次渲染不应报错：${a.content.slice(0, 200)}`);
  assert.ok(!b.content.includes('⚠️ 页面错误'), `第二次渲染不应报错：${b.content.slice(0, 200)}`);
  const ba = fs.readFileSync(path.join(dir, 'a.png'));
  const bb = fs.readFileSync(path.join(dir, 'b.png'));
  assert.ok(!ba.equals(bb), '持续动画在两个等待时刻应产生不同 PNG');
});

renderTest('P03-05: 本地 WebGL 场景——无 CDN 依赖即可渲染指定清屏色', async () => {
  const { dir, guard } = makeWorkspace();
  fs.writeFileSync(path.join(dir, 'webgl.html'), WEBGL_LOCAL);
  const reg = makeRegistry();
  const res = await render(reg, guard, { path: 'webgl.html', output: 'webgl.png', width: 80, height: 60, waitMs: 300 });
  assert.equal(res.outcome, 'COMPLETED', res.content);
  const png = decodePng(path.join(dir, 'webgl.png'));
  const px = png.pixel(40, 30);
  assert.ok(px[2] > 200 && px[1] > 90 && px[0] < 60, `WebGL 清屏色应为蓝绿色，实际=${px}`);
});

renderTest('P03-06: PNG 写入不冒充工程写入证据——只渲染不写源码不得判工程完成', async () => {
  const { dir, guard } = makeWorkspace();
  fs.writeFileSync(path.join(dir, 'only.svg'), SVG_PRECISE);
  const registry = createToolRegistry({ artifactDir: path.join(dir, 'art') });
  registerRenderTools(registry);
  const srv = await startMockModel([
    { toolCalls: [{ name: 'render_preview', arguments: { path: 'only.svg', output: 'only.png' } }] },
    { text: '已渲染' },
    { text: 'done' },
    { text: 'done' },
  ]);
  const store = createSessionStore(path.join(dir, 'data'));
  const session = store.create({
    workspace: dir,
    model: { baseURL: srv.baseURL, model: 'mock', contextWindow: 16384, maxOutputTokens: 4096 },
  });
  let task;
  try {
    task = await runTask({
      session,
      goal: '实现 only.svg 的新版本并完成工程交付',
      registry,
      config: {
        maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 40000,
        workspace: guard, dataDir: path.join(dir, 'data'),
      },
      visionEnabled: false,
      capabilities: { vision: false, tools: true, streaming: true },
    });
  } finally {
    await srv.close();
  }
  assert.ok(fs.existsSync(path.join(dir, 'only.png')), 'PNG 应真实写入');
  assert.notEqual(task?.state, 'COMPLETED', '只读渲染产生的 PNG 不得冒充工程源码写入');
});
