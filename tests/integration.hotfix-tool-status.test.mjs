/**
 * 工具失败语义浏览器回归。
 *
 * 【做什么】用真实 Edge/Chrome 加载 0.9.1 GUI，注入真实 SSE 协议事件，检查工具组摘要只按结构化 outcome/error 统计。
 * 【为什么存在】旧界面用“文件不存在/错误”等自然语言关键词判断失败，会把成功输出误计为失败，也会漏掉真正的结构化失败。
 * 【如何实现】独立 HOME/workspace/端口；覆盖 /api/chat 返回受控 SSE；断言成功/失败计数与展开内容。
 * 【与谁关联】gui/public/static/app.js、tools/fs.mjs、tools/registry.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GUI_SCRIPT = path.join(ROOT, 'gui', 'server.mjs');

function browserPath() {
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
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
}
const BROWSER = browserPath();

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(100);
  }
  throw new Error(`timeout waiting ${label}`);
}
async function removeTemp(dir) {
  for (let i = 0; i < 12; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; }
    catch (e) {
      if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e;
      await sleep(250);
    }
  }
}
function stop(proc) {
  if (!proc?.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGTERM');
  } catch {}
}

async function startServer(home, workspace, port) {
  const proc = spawn(process.execPath, [GUI_SCRIPT, '--port', String(port)], {
    env: { ...process.env, FEATHER_HOME: home, FEATHER_WORKSPACE: workspace },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetch(`${base}/api/sessions`)).ok, 'gui server');
  return { proc, base };
}

async function openBrowser(base, profile) {
  const cdpPort = await freePort();
  const proc = spawn(BROWSER, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1440,900',
    base,
  ], { stdio: 'ignore' });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).ok, 'cdp');
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page' && t.url.includes(String(new URL(base).port)));
  assert.ok(page, 'browser page target should exist');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (!msg.id || !pending.has(msg.id)) return;
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  return { proc, ws, evaluate };
}

const runner = BROWSER ? test : (name, fn) => test(name, { skip: 'no browser available' }, () => {});

runner('P02: 工具成败按结构化 outcome/error 统计，不按输出关键词猜测', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix0901-p02-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(workspace, { recursive: true });
  const port = await freePort();
  const server = await startServer(home, workspace, port);
  let browser;
  try {
    browser = await openBrowser(server.base, profile);
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && currentSessionId.length > 0"), 'gui ready');

    const sse = [
      'event: step.started\ndata: {"step":1}',
      'event: tool.call\ndata: {"id":"c1","name":"read_file","arguments":{"path":"a.txt"},"step":1}',
      'event: tool.result\ndata: {"id":"c1","name":"read_file","outcome":"COMPLETED","content":"文件不存在：a.txt","step":1,"durationMs":5}',
      'event: tool.call\ndata: {"id":"c2","name":"write_file","arguments":{"path":"out.html"},"step":1}',
      'event: tool.result\ndata: {"id":"c2","name":"write_file","outcome":"FAILED","error":{"code":"TOOL_FAILED","message":"forced failure"},"content":"一切正常，没有错误","step":1,"durationMs":7}',
      'event: done\ndata: {"state":"COMPLETED"}',
    ].join('\n\n') + '\n\n';

    const label = await evaluate(`(async () => {
      const orig = window.fetch;
      window.fetch = async (u, o) => {
        if (String(u) === '/api/chat') {
          const bytes = new TextEncoder().encode(${JSON.stringify(sse)});
          return new Response(new ReadableStream({
            start(c) { c.enqueue(bytes); c.close(); },
          }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return orig(u, o);
      };
      try {
        await runChatTask('probe');
      } finally {
        window.fetch = orig;
      }
      const el = document.querySelector('#chat-messages .tool-group-label');
      return el ? el.textContent : null;
    })()`);

    assert.ok(label, '应渲染工具调用分组摘要');
    assert.match(label, /工具调用 · 2次 · 成功1 · 失败1 · 执行中0/, `摘要必须按结构化结果统计，实际：${label}`);
    const rows = await evaluate("document.querySelectorAll('#chat-messages .tool-grouped').length");
    assert.equal(rows, 2, '两个调用按 ID 各占一行，不把 call/result 重复计为四次');
    const bodyText = await evaluate("document.querySelector('#chat-messages .tool-group-body')?.textContent || ''");
    assert.match(bodyText, /文件不存在：a\.txt/);
    assert.match(bodyText, /一切正常，没有错误/);
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server.proc);
    await removeTemp(home);
  }
});
