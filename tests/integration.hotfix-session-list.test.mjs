/**
 * 新建对话后历史会话列表稳定性。
 *
 * 【做什么】用真实 Edge/Chrome 操作独立 0.9.1 GUI 实例，验证新建对话不会让历史列表消失。
 * 【为什么存在】v0.9.0 可复现：搜索过滤条件残留时，新建对话按旧条件渲染，侧栏显示为空；
 *   同时 newSession 未等待 loadSessions，存在短暂空白竞态。会话磁盘数据并未丢失。
 * 【如何实现】
 *   - 独立 HOME / workspace / 端口，不接触用户安装与数据；
 *   - 预置 5 个带中文标记的会话，再在浏览器里新建、切换、刷新、重启、制造创建失败；
 *   - 每次用 DOM 计数、标题、聊天内容和磁盘目录交叉验证。
 * 【与谁关联】gui/public/static/app.js、gui/server.mjs、storage/session.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createSessionStore } from '../storage/session.mjs';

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

function seedSessions(home, workspace) {
  const store = createSessionStore(path.join(home, 'data'));
  const ids = [];
  for (let i = 1; i <= 5; i += 1) {
    const s = store.create({
      workspace,
      model: { baseURL: '', model: 'seed', provider: 'openai', contextWindow: 16384, maxOutputTokens: 1024 },
    });
    store.addMessage(s, { role: 'user', content: `历史会话${i} 标记SEED${i}`, taskId: `seed-${i}` });
    store.addMessage(s, { role: 'assistant', content: `这是历史会话${i}的回复`, taskId: `seed-${i}` });
    ids.push(s.id);
  }
  return ids;
}

async function startServer(home, workspace, port) {
  const proc = spawn(process.execPath, [GUI_SCRIPT, '--port', String(port)], {
    env: { ...process.env, FEATHER_HOME: home, FEATHER_WORKSPACE: workspace },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    const r = await fetch(`${base}/api/sessions`);
    return r.ok;
  }, 'gui server');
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
  return { proc, ws, send, evaluate };
}

const runner = BROWSER ? test : (name, fn) => test(name, { skip: 'no browser available' }, () => {});

runner('S01-S12: 新建对话后历史列表保持完整，并拒绝迟到与失败响应', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix0901-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(workspace, { recursive: true });
  const port = await freePort();
  const seededIds = seedSessions(home, workspace);
  let server = await startServer(home, workspace, port);
  let browser;

  try {
    browser = await openBrowser(server.base, profile);
    const { evaluate, send } = browser;
    const count = async () => evaluate("document.querySelectorAll('.session-item').length");
    const titles = async () => evaluate("[...document.querySelectorAll('.session-item .session-title')].map(e=>e.textContent)");
    const newChat = async () => evaluate("document.querySelector('#btn-new-session').click()");

    await waitFor(() => evaluate("document.readyState === 'complete'"), 'page ready');
    // 等待 init 完成事件绑定与首屏会话恢复：首屏自动新建/恢复会话会改变列表数量，
    // 过早读取 initial 会在并发负载下与首次自动会话交错，导致按 exact count 等待时误超时。
    await waitFor(() => evaluate(
      "typeof document.querySelector('#btn-new-session').onclick === 'function' && !!document.querySelector('.session-item.active')"
    ), 'app initialized');
    await waitFor(async () => (await count()) >= 5, 'initial sessions');
    const initial = await count();
    assert.ok((await titles()).some((x) => x.includes('历史会话3 标记SEED3')), '中文历史标题应可见');

    await newChat();
    await waitFor(async () => (await count()) === initial + 1, 'S01 new chat keeps history');
    await newChat();
    await newChat();
    await waitFor(async () => (await count()) === initial + 3, 'S02 consecutive new chats');

    await evaluate(`(() => { const el=[...document.querySelectorAll('.session-item')].find(e=>e.textContent.includes('历史会话3')); if(!el) return false; el.click(); return true; })()`);
    await waitFor(() => evaluate("document.querySelector('#chat-messages').textContent.includes('历史会话3')"), 'S03 switch old session');
    assert.ok((await count()) >= initial + 3, '切换旧会话不得清空列表');

    await send('Page.reload', { ignoreCache: true });
    await waitFor(() => evaluate("document.readyState === 'complete'"), 'reload ready');
    await waitFor(async () => (await count()) >= initial + 3, 'S04 reload restores list');

    // S05 重启 GUI 后历史会话仍在磁盘并可列表恢复。
    stop(server.proc);
    await waitFor(async () => {
      try { await fetch(`${server.base}/api/sessions`); return false; }
      catch { return true; }
    }, 'old GUI port released');
    server = await startServer(home, workspace, port);
    await send('Page.reload', { ignoreCache: true });
    await waitFor(() => evaluate("document.readyState === 'complete'"), 'restart reload ready');
    await waitFor(async () => (await count()) >= initial + 3, 'S05 restart keeps sessions');

    // S11 迟到的旧列表响应不得覆盖较新的列表。
    await evaluate(`(() => {
      if (!window.__origFetch) window.__origFetch = window.fetch;
      let n = 0;
      window.fetch = async (u, o) => {
        const method = (o && o.method) || 'GET';
        if (String(u) === '/api/sessions' && method === 'GET') {
          n += 1;
          if (n === 1) {
            await new Promise((r) => setTimeout(r, 900));
            return new Response(JSON.stringify({ sessions: [{ id: 'stale-only', title: 'STALE_ONLY' }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
        return window.__origFetch(u, o);
      };
    })()`);
    const beforeRace = await count();
    await evaluate("(() => { const i = document.querySelector('#session-search'); i.value = '历史'; i.dispatchEvent(new Event('input')); })()");
    await sleep(80);
    await newChat();
    await sleep(1100);
    assert.ok((await count()) >= beforeRace + 1, '迟到旧响应不得覆盖最新会话列表');
    assert.equal((await titles()).some((x) => x.includes('STALE_ONLY')), false, '迟到旧数据不得出现在列表');
    assert.ok((await titles()).some((x) => x.includes('历史会话5 标记SEED5')), '真实历史会话必须保留');

    // S12 GET 非 2xx 不得按空列表覆盖已有历史。
    await evaluate(`(() => {
      const orig = window.__origFetch;
      window.fetch = async (u, o) => {
        const method = (o && o.method) || 'GET';
        if (String(u) === '/api/sessions' && method === 'GET') {
          return new Response(JSON.stringify({ sessions: [] }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(u, o);
      };
    })()`);
    const before500 = await count();
    await evaluate('loadSessions()');
    await sleep(250);
    assert.equal(await count(), before500, '列表接口失败不得清空已有历史');
    await evaluate('window.fetch = window.__origFetch');

    // S06 创建失败保留原列表。
    const beforeFail = await count();
    await evaluate("window.__origFetch=window.fetch; window.fetch=(u,o)=> (String(u).includes('/api/sessions') && o && o.method==='POST') ? Promise.reject(new Error('forced POST failure')) : window.__origFetch(u,o)");
    await newChat();
    await sleep(500);
    assert.equal(await count(), beforeFail, '创建失败不得清空历史列表');

    // S07/S08/S09：任务状态存在时新建、中文标记、空会话与有内容会话并存。
    await evaluate("document.querySelector('#task-status').textContent='RUNNING'");
    await newChat();
    await sleep(500);
    assert.ok((await count()) >= beforeFail, '任务状态存在时新建不得清空列表');
    assert.ok((await titles()).some((x) => x.includes('历史会话5 标记SEED5')));
    assert.ok((await titles()).some((x) => /^\d{2}-\d{2} \d{2}:\d{2}$/.test(x)), '空会话应有时 labelled title');

    // S10 磁盘原始文件仍完整。
    const dirs = fs.readdirSync(path.join(home, 'data', 'sessions')).filter((n) => fs.statSync(path.join(home, 'data', 'sessions', n)).isDirectory());
    for (const id of seededIds) assert.ok(dirs.includes(id), `磁盘会话 ${id} 不得丢失`);
    const api = await (await fetch(`${server.base}/api/sessions`)).json();
    assert.ok((api.sessions || []).length >= dirs.length - 1, '后端列表与磁盘一致');
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server.proc);
    await removeTemp(home);
  }
});
