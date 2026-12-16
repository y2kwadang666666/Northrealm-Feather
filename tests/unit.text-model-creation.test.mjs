/**
 * 【做什么】验证纯文本模型（visionEnabled=false）仍能完成视觉作品创作闭环。
 * 【为什么存在】视觉能力只能增强"观察画面"，不是绘图、网页开发、动画开发或 Three.js 开发的前置条件。
 *   本测试用脚本化文本模型走真实 runTask → registry → render_preview → Gateway → HTTP 链，
 *   证明模型凭工具返回的文本证据（路径、尺寸、错误、耗时）即可创作与修复作品。
 * 【如何实现】T01 渲染已有 SVG；T02 自主创建静态 HTML；T03 自主创建持续动画；
 *   T04 从页面 JS 错误中修复作品。所有请求体都断言不含 image_url / PNG base64。
 * 【与谁关联】core/loop.mjs、tools/fs.mjs、tools/render.mjs、models/gateway.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runTask } from '../core/loop.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerRenderTools } from '../tools/render.mjs';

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
  return candidates.some((p) => { try { return fs.existsSync(p); } catch { return false; } });
}

const BROWSER = hasBrowser();
function creationTest(name, fn) {
  if (BROWSER) test(name, fn);
  else test(name, { skip: 'no browser available' }, () => {});
}

function isPng(buf) {
  return buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 &&
    buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A;
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">
  <rect width="320" height="200" fill="#102033"/>
  <ellipse cx="160" cy="120" rx="90" ry="55" fill="#f5a524"/>
  <circle cx="115" cy="85" r="24" fill="#fff3c4"/>
  <path d="M205 100 L265 78 L210 125 Z" fill="#ff7b54"/>
  <text x="160" y="180" text-anchor="middle" fill="white" font-size="20">PELICAN</text>
</svg>`;

const STATIC_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#0b1b2b;color:#fff;font-family:sans-serif;display:grid;place-items:center;height:100vh}
.bird{width:240px;height:140px;border-radius:60% 60% 45% 45%;background:#f5a524;position:relative}
.bird:before{content:"";position:absolute;left:30px;top:-34px;width:54px;height:54px;border-radius:50%;background:#fff3c4}
.beak{position:absolute;right:-58px;top:52px;border-left:70px solid #ff7b54;border-top:22px solid transparent;border-bottom:22px solid transparent}
</style></head><body><div><div class="bird"><div class="beak"></div></div><h2>Static Pelican</h2></div></body></html>`;

const DYNAMIC_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#081827;color:#fff;font-family:sans-serif}canvas{display:block}
</style></head><body><canvas id="c" width="640" height="400"></canvas><script>
const ctx=document.getElementById('c').getContext('2d');
let t=0;
function frame(){
  t+=0.04;
  ctx.fillStyle='#081827';ctx.fillRect(0,0,640,400);
  const x=120+Math.sin(t)*70;
  ctx.fillStyle='#f5a524';ctx.beginPath();ctx.ellipse(x,230,110,62,0,0,Math.PI*2);ctx.fill();
  ctx.fillStyle='#fff3c4';ctx.beginPath();ctx.arc(x-72,185+t*2%60,28,0,Math.PI*2);ctx.fill();
  ctx.fillStyle='#ff7b54';ctx.beginPath();ctx.moveTo(x+95,220);ctx.lineTo(x+175,195);ctx.lineTo(x+100,255);ctx.fill();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
</script></body></html>`;

const BROKEN_HTML = `<!doctype html><html><body><h1>Broken Pelican</h1><script>
throw new Error('broken pelican');
</script></body></html>`;

const FIXED_HTML = `<!doctype html><html><body style="background:#102033;color:white;font-family:sans-serif">
<h1>Fixed Pelican</h1><p id="ok">runtime error repaired</p><script>
document.getElementById('ok').textContent='fixed pelican renders without error';
</script></body></html>`;

async function runCreation({ script, goal, setup = null, maxSteps = 10 }) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo104-create-'));
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  registry.setDataDir(path.join(ws, 'data'));
  registerFsTools(registry, guard);
  registerRenderTools(registry);
  setup?.(ws);

  const srv = await startMockModel(script);
  const store = createSessionStore(path.join(ws, 'data'));
  const session = store.create({
    workspace: ws,
    model: { baseURL: srv.baseURL, model: 'mock-text', contextWindow: 16384, maxOutputTokens: 4096 },
  });
  let task;
  try {
    task = await runTask({
      session,
      goal,
      registry,
      config: {
        maxSteps,
        contextWindow: 16384,
        maxOutputTokens: 4096,
        timeoutMs: 40000,
        workspace: guard,
        dataDir: path.join(ws, 'data'),
      },
      visionEnabled: false,
      capabilities: { vision: false, tools: true, streaming: true },
    });
  } finally {
    await srv.close();
  }
  return { ws, task, requests: srv.requests };
}

function assertTextOnly(requests) {
  const all = requests.map((r) => JSON.stringify(r.body)).join('\n');
  assert.ok(!all.includes('image_url'), '纯文本模型请求不得包含 image_url');
  assert.ok(!all.includes('"__imageAttachments"'), '纯文本模型请求不得包含内部截图附件');
  assert.ok(!all.includes('"attachments"'), '纯文本模型请求不得包含附件元数据');
}

function findToolText(requests, matcher) {
  for (const r of requests) {
    for (const m of r.body.messages ?? []) {
      if (m.role === 'tool' && typeof m.content === 'string' && matcher.test(m.content)) return m.content;
    }
  }
  return null;
}

creationTest('T01: 纯文本模型调用 render_preview 渲染已有 SVG → 有效 PNG 且无图片回灌', async () => {
  const { ws, task, requests } = await runCreation({
    setup: (dir) => fs.writeFileSync(path.join(dir, 'pelican.svg'), SVG),
    script: [
      { toolCalls: [{ name: 'render_preview', arguments: { path: 'pelican.svg', output: 'out/t01.png', width: 320, height: 200 } }] },
      { text: '已渲染现有 SVG 作品' },
      { text: 'done' },
      { text: 'done' },
    ],
    goal: '渲染 pelican.svg 并报告结果',
  });

  const png = path.join(ws, 'out', 't01.png');
  assert.ok(fs.existsSync(png), 'PNG 必须落盘');
  assert.ok(isPng(fs.readFileSync(png)), 'PNG 必须是真实 PNG 文件');
  assert.ok(findToolText(requests, /渲染完成/), '模型必须收到渲染成功的文本证据');
  assertTextOnly(requests);
  assert.equal(task?.state, 'COMPLETED', '纯文本模型任务应真实完成');
});

creationTest('T02: 纯文本模型自主创建静态 HTML 作品并渲染', async () => {
  const { ws, task, requests } = await runCreation({
    script: [
      { toolCalls: [{ name: 'write_file', arguments: { path: 'static-pelican.html', content: STATIC_HTML } }] },
      { toolCalls: [{ name: 'render_preview', arguments: { path: 'static-pelican.html', output: 'out/t02.png', width: 640, height: 400 } }] },
      { text: '静态鹈鹕作品已创建并完成渲染' },
      { text: 'done' },
      { text: 'done' },
    ],
    goal: '自主创建一个静态鹈鹕网页作品并渲染预览',
  });

  assert.match(fs.readFileSync(path.join(ws, 'static-pelican.html'), 'utf8'), /Static Pelican/);
  const png = path.join(ws, 'out', 't02.png');
  assert.ok(fs.existsSync(png) && isPng(fs.readFileSync(png)), '静态作品必须产出真实 PNG');
  assert.ok(findToolText(requests, /渲染完成/), '模型必须收到渲染结果文本');
  assertTextOnly(requests);
  assert.equal(task?.state, 'COMPLETED', '静态作品任务应真实完成');
});

creationTest('T03: 纯文本模型自主创建持续动画作品并渲染', async () => {
  const { ws, task, requests } = await runCreation({
    script: [
      { toolCalls: [{ name: 'write_file', arguments: { path: 'dynamic-pelican.html', content: DYNAMIC_HTML } }] },
      { toolCalls: [{ name: 'render_preview', arguments: { path: 'dynamic-pelican.html', output: 'out/t03.png', width: 640, height: 400, waitMs: 1200 } }] },
      { text: '动态鹈鹕动画已创建并完成渲染' },
      { text: 'done' },
      { text: 'done' },
    ],
    goal: '自主创建持续运行的鹈鹕动画并渲染预览',
  });

  const source = fs.readFileSync(path.join(ws, 'dynamic-pelican.html'), 'utf8');
  assert.match(source, /requestAnimationFrame\(frame\)/, '动画必须由持续帧循环驱动');
  const png = path.join(ws, 'out', 't03.png');
  assert.ok(fs.existsSync(png) && isPng(fs.readFileSync(png)), '持续动画必须能产出真实 PNG');
  const renderText = findToolText(requests, /渲染完成/);
  assert.ok(renderText, '模型必须收到渲染结果文本');
  assert.ok(!renderText.includes('⚠️ 页面错误'), `持续动画不应产生页面错误：${renderText.slice(0, 300)}`);
  assertTextOnly(requests);
  assert.equal(task?.state, 'COMPLETED', '动态作品任务应真实完成');
});

creationTest('T04: 纯文本模型利用运行错误修复作品并二次渲染', async () => {
  const { ws, task, requests } = await runCreation({
    script: [
      { toolCalls: [{ name: 'write_file', arguments: { path: 'repair-pelican.html', content: BROKEN_HTML } }] },
      { toolCalls: [{ name: 'render_preview', arguments: { path: 'repair-pelican.html', output: 'out/t04-broken.png' } }] },
      { toolCalls: [{ name: 'write_file', arguments: { path: 'repair-pelican.html', content: FIXED_HTML } }] },
      { toolCalls: [{ name: 'render_preview', arguments: { path: 'repair-pelican.html', output: 'out/t04-fixed.png' } }] },
      { text: '已根据渲染错误修复页面并重新渲染' },
      { text: 'done' },
      { text: 'done' },
    ],
    goal: '创建鹈鹕页面，若渲染报错则根据错误修复并重新渲染',
    maxSteps: 12,
  });

  const broken = findToolText(requests, /broken pelican/);
  assert.ok(broken, '第一次渲染错误必须作为文本证据回灌模型');
  assert.match(broken, /页面错误/, '错误必须来自 render_preview 的结构化文本结果');

  const fixedSource = fs.readFileSync(path.join(ws, 'repair-pelican.html'), 'utf8');
  assert.match(fixedSource, /fixed pelican renders without error/, '修复必须真实落盘');

  const renderTexts = [];
  for (const r of requests) {
    for (const m of r.body.messages ?? []) {
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.includes('渲染完成')) renderTexts.push(m.content);
    }
  }
  const lastRender = renderTexts.at(-1);
  assert.ok(lastRender, '修复后必须有第二次渲染结果');
  assert.ok(!lastRender.includes('⚠️ 页面错误'), `修复后不应有页面错误：${lastRender.slice(0, 300)}`);

  const png = path.join(ws, 'out', 't04-fixed.png');
  assert.ok(fs.existsSync(png) && isPng(fs.readFileSync(png)), '修复后必须产出真实 PNG');
  assertTextOnly(requests);
  assert.equal(task?.state, 'COMPLETED', '错误修复任务应真实完成');
});
