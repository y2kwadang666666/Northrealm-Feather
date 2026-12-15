/**
 * 综合异常与跨会话串流验收。
 *
 * 【做什么】真实浏览器覆盖：旧会话迟到 SSE 不写入新会话、会话历史乱序返回不覆盖当前会话、
 *   预览缺失文件显示错误且可恢复、聊天网络失败后界面恢复可操作。
 * 【为什么存在】异常路径如果只停留在“没崩溃”，用户仍可能看到旧内容、假空白或卡死状态。
 * 【如何实现】独立 HOME/workspace/GUI + 真实 Edge/Chrome；通过受控 fetch 制造延迟、断流和失败。
 * 【与谁关联】gui/public/static/app.js、storage/session.mjs、gui/server.mjs。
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
async function waitFor(fn, label, timeout = 20000, interval = 100) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(interval);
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
    env: { ...process.env, FEATHER_HOME: home, FEATHER_WORKSPACE: workspace, FEATHER_LANG: 'zh' },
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

function seedSession(home, workspace, text) {
  const store = createSessionStore(path.join(home, 'data'));
  const s = store.create({
    workspace,
    model: { baseURL: '', model: 'seed', provider: 'openai', contextWindow: 4096, maxOutputTokens: 256 },
  });
  store.addMessage(s, { role: 'user', content: text, taskId: `seed-${s.id}` });
  store.addMessage(s, { role: 'assistant', content: `REPLY_${text}`, taskId: `seed-${s.id}` });
  return s.id;
}

const runner = BROWSER ? test : (name, fn) => test(name, { skip: 'no browser available' }, () => {});

runner('P05: 迟到 SSE 不串会话，乱序历史不覆盖，预览与聊天异常可恢复', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix0901-p05-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'feather.json'), JSON.stringify({ activeModel: '', workspace, models: [] }, null, 2), 'utf8');
  fs.writeFileSync(path.join(workspace, 'recover.md'), '# RECOVER_OK\n\n预览异常后可恢复', 'utf8');
  const idA = seedSession(home, workspace, 'SESSION_A_OLD');
  const idB = seedSession(home, workspace, 'SESSION_B_NEW');

  const port = await freePort();
  const server = await startServer(home, workspace, port);
  let browser;
  try {
    browser = await openBrowser(server.base, profile);
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && currentSessionId.length > 0"), 'gui ready');

    // A) 旧会话 SSE 在切到新会话后迟到，不得写入新会话 DOM。
    await evaluate(`(() => {
      window.__origFetch = window.fetch;
      window.fetch = async (u, o) => {
        if (String(u) === '/api/chat') {
          return new Response(new ReadableStream({
            start(c) { window.__sseCtrl = c; },
          }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return window.__origFetch(u, o);
      };
      window.__chatPromise = runChatTask('旧会话任务');
      return true;
    })()`);
    await waitFor(() => evaluate("!!window.__sseCtrl && isRunning === true"), 'chat stream started');
    await evaluate(`(() => {
      window.__sseCtrl.enqueue(new TextEncoder().encode('event: delta\\ndata: {"text":"OLD_SESSION_TEXT"}\\n\\n'));
      return true;
    })()`);
    await waitFor(() => evaluate("document.querySelector('#chat-messages')?.textContent.includes('OLD_SESSION_TEXT')"), 'old delta rendered');
    const newId = await evaluate('(async () => { await newSession(); return currentSessionId; })()');
    assert.ok(newId && newId !== '', '应创建并切换到新会话');
    await evaluate(`(() => {
      window.__sseCtrl.enqueue(new TextEncoder().encode('event: delta\\ndata: {"text":"LATE_STALE_SSE"}\\n\\n\\nevent: done\\ndata: {"state":"COMPLETED"}\\n\\n'));
      window.__sseCtrl.close();
      return true;
    })()`);
    await evaluate('(async () => { await window.__chatPromise; return true; })()');
    const afterLate = await evaluate(`(() => ({
      text: document.querySelector('#chat-messages')?.textContent || '',
      id: currentSessionId,
      running: isRunning,
    }))()`);
    assert.equal(afterLate.id, newId, '迟到旧 SSE 不得切换当前会话');
    assert.doesNotMatch(afterLate.text, /LATE_STALE_SSE/, '迟到旧 SSE 不得写入新会话');
    assert.doesNotMatch(afterLate.text, /OLD_SESSION_TEXT/, '新会话不得残留旧会话消息');
    assert.equal(afterLate.running, false, '旧流结束后运行状态应复位');
    await evaluate('window.fetch = window.__origFetch');

    // B) 会话历史请求乱序：先点 A（慢）、再点 B（快），最终必须显示 B。
    await evaluate(`(() => {
      const orig = window.fetch;
      window.__origFetch2 = orig;
      window.fetch = async (u, o) => {
        if (String(u) === '/api/sessions/${idA}') await new Promise((r) => setTimeout(r, 650));
        return orig(u, o);
      };
    })()`);
    await evaluate(`(async () => {
      selectSession(${JSON.stringify(idA)});
      await new Promise((r) => setTimeout(r, 60));
      await selectSession(${JSON.stringify(idB)});
      return true;
    })()`);
    await sleep(900);
    const afterSelectRace = await evaluate(`(() => ({
      id: currentSessionId,
      text: document.querySelector('#chat-messages')?.textContent || '',
      active: document.querySelector('.session-item.active')?.dataset.id || '',
    }))()`);
    assert.equal(afterSelectRace.id, idB, '当前会话必须是最后选择的 B');
    assert.match(afterSelectRace.text, /SESSION_B_NEW/, 'B 会话内容必须显示');
    assert.doesNotMatch(afterSelectRace.text, /SESSION_A_OLD/, 'A 迟到历史不得覆盖 B');
    assert.equal(afterSelectRace.active, idB, '侧栏高亮必须停在 B');
    await evaluate('window.fetch = window.__origFetch2');

    // C) 预览缺失文件显示错误，后续打开可用文件恢复。
    await evaluate("openFileTab('missing-file.md')");
    await waitFor(() => evaluate("!!document.querySelector('#doc-content .doc-error-box')"), 'preview error box');
    const errPreview = await evaluate(`(() => ({
      path: document.querySelector('#doc-path')?.textContent || '',
      error: document.querySelector('#doc-content .doc-error-box')?.textContent || '',
      loading: !!document.querySelector('#doc-content .doc-loading'),
    }))()`);
    assert.equal(errPreview.path, 'missing-file.md');
    assert.ok(errPreview.error.trim().length > 0, '缺失文件应显示明确错误');
    assert.equal(errPreview.loading, false, '错误后不得停留在 loading 转圈');
    await evaluate("openFileTab('recover.md')");
    await waitFor(() => evaluate("document.querySelector('#doc-content')?.textContent.includes('RECOVER_OK')"), 'preview recovered');
    assert.equal(await evaluate("document.querySelector('#doc-path')?.textContent"), 'recover.md');

    // D) 聊天网络失败：显示错误、复位运行态，不留下伪造实时状态。
    await evaluate(`(async () => {
      const orig = window.fetch;
      window.fetch = async (u, o) => {
        if (String(u) === '/api/chat') throw new TypeError('network down');
        return orig(u, o);
      };
      try { await runChatTask('failure path'); } finally { window.fetch = orig; }
      return true;
    })()`);
    const failed = await evaluate(`(() => ({
      text: document.querySelector('#chat-messages')?.textContent || '',
      running: isRunning,
      stopDisabled: document.querySelector('#btn-stop')?.disabled,
      live: !!document.querySelector('.live-status'),
    }))()`);
    assert.match(failed.text, /network down/, '聊天失败应把错误显示给用户');
    assert.equal(failed.running, false, '失败后运行态必须复位');
    assert.equal(failed.stopDisabled, true, '失败后停止按钮应禁用');
    assert.equal(failed.live, false, '失败后不得残留实时状态条');
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server.proc);
    await removeTemp(home);
  }
});
