/**
 * 聊天滚动不被锁底 + 预览向左拖拽全屏 回归。
 *
 * 【做什么】真实 GUI + 真实浏览器：
 *  1) 最强AI流式输出期间，用户向上滚动后新事件不得把视口拽回底部；回到底部后恢复跟随。
 *  2) 右侧预览分隔带向左拖动可超过原 640px 上限；继续拖到窗口左缘进入全屏预览，
 *     松开保持全屏，ESC 恢复并还原并排宽度。
 * 【为什么存在】流式输出/工具事件强制 scrollTop=bottom 会锁定阅读位置；预览拖拽上限过低无法全屏。
 * 【与谁关联】gui/public/static/app.js（chatAutoFollow/scrollChatToBottom、initResizeHandles、
 *   setPreviewMaximized），tests/integration.hotfix-scroll-preview-drag.test.mjs。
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
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(70);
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

async function startGui({ home, workspace, port }) {
  const proc = spawn(process.execPath, [GUI_SCRIPT, '--port', String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      FEATHER_HOME: home,
      FEATHER_GUI_PORT: String(port),
      FEATHER_WORKSPACE: workspace,
    },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetch(`${base}/api/sessions`)).ok, 'gui server');
  return { proc, base };
}

async function openBrowser(base, profile) {
  const cdpPort = await freePort();
  const proc = spawn(BROWSER, [
    '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,900', base,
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
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params?.exceptionDetails?.exception?.description || 'exception');
    }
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
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  return { proc, ws, evaluate, errors };
}

const runner = BROWSER ? test : (name, fn) => test(name, { skip: 'no browser available' }, () => {});

runner('流式输出不锁底：用户上滚后不被拽回，回到底部恢复跟随；预览可向左拖到全屏并恢复', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix-scroll-prev-'));
  const workspace = path.join(home, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'demo.html'), '<!doctype html><html><body><h1>demo preview</h1></body></html>', 'utf8');
  fs.writeFileSync(path.join(home, 'config', 'feather.json'), JSON.stringify({
    activeModel: 'mock',
    models: [{ name: 'mock', baseURL: 'http://127.0.0.1:9/v1', modelId: 'mock-model', provider: 'openai', contextWindow: 16384, maxOutputTokens: 2048 }],
    workspace, maxSteps: 8, language: 'zh',
  }, null, 2), 'utf8');
  const port = await freePort();
  const gui = await startGui({ home, workspace, port });
  let browser;
  try {
    browser = await openBrowser(gui.base, path.join(home, 'profile'));
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && currentSessionId.length > 0 && modelsCache.length > 0"), 'gui ready');

    // 拦截 /api/dual-agent：可控 SSE 流，真实走最强AI 前端任务循环。
    await evaluate(`(() => {
      const orig = window.fetch;
      window.fetch = async (u, o) => {
        if (String(u) === '/api/dual-agent') {
          const enc = new TextEncoder();
          return new Response(new ReadableStream({
            start(c) {
              window.__dualPush = (s) => c.enqueue(enc.encode(s));
              window.__dualClose = () => c.close();
            },
          }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return orig(u, o);
      };
    })()`);
    await evaluate("document.querySelector('#btn-champion').click()");
    await waitFor(() => evaluate("champion.enabled === true && !!champion.competitionId"), 'champion enabled');
    await evaluate(`(() => {
      const i = document.querySelector('#chat-input');
      i.value = '生成长内容并检查滚动';
      i.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#btn-send').click();
    })()`);
    try {
      await waitFor(() => evaluate("typeof window.__dualPush === 'function'"), 'dual stream hooked', 5000);
    } catch (e) {
      const diag = await evaluate("JSON.stringify({disabled: document.querySelector('#btn-send')?.disabled, val: document.querySelector('#chat-input')?.value, running: isRunning, champ: champion.enabled, comp: champion.competitionId, body: (document.querySelector('#chat-messages')?.innerText||'').slice(0,160), push: typeof window.__dualPush})");
      throw new Error(e.message + ' DIAG=' + diag + ' ERR=' + browser.errors.join('|'));
    }

    const sseText = (lines) => lines.map((text, i) => `event: model.delta\ndata: ${JSON.stringify({ type: 'text', delta: text, dualRole: 'developer' })}\n\n`).join('');
    await evaluate(`window.__dualPush(${JSON.stringify('event: started\ndata: {"devModel":"mock-model","revModel":"mock-model","dualRole":"developer"}\n\n')})`);
    const block = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行输出内容，用于测试长文本滚动行为。\n`).join('');
    await evaluate(`window.__dualPush(${JSON.stringify(sseText([block]))})`);
    await waitFor(() => evaluate("(() => { const m=document.querySelector('#chat-messages'); return m.scrollHeight > m.clientHeight + 250 && !!document.querySelector('#chat-messages .live-status'); })()"), 'long streaming content');

    // 临时关闭 CSS smooth 以便测试精准捕获用户滚动位置；不影响跟随逻辑本身。
    await evaluate("document.querySelector('#chat-messages').style.scrollBehavior = 'auto'");
    await evaluate("(() => { const m=document.querySelector('#chat-messages'); m.scrollTop = 40; m.dispatchEvent(new Event('scroll')); })()");
    await sleep(120);
    const before = await evaluate("(() => { const m=document.querySelector('#chat-messages'); return { top: m.scrollTop, height: m.scrollHeight }; })()");
    assert.ok(before.top <= 60, `用户上滚后位置应保持在顶部附近：${before.top}`);
    assert.equal(await evaluate('chatAutoFollow'), false, '用户离开底部后应暂停自动跟随');

    const more = Array.from({ length: 24 }, (_, i) => `追加第 ${i + 1} 行，不应把用户拽回底部。\n`).join('');
    await evaluate(`window.__dualPush(${JSON.stringify(sseText([more]))})`);
    await sleep(260);
    const after = await evaluate("(() => { const m=document.querySelector('#chat-messages'); return { top: m.scrollTop, height: m.scrollHeight, gap: m.scrollHeight - m.scrollTop - m.clientHeight }; })()");
    assert.ok(after.height > before.height + 100, `追加输出应增长内容高度：${before.height} -> ${after.height}`);
    assert.ok(after.top <= 80, `上滚后新输出不得把页面锁回底部：scrollTop=${after.top}, gap=${after.gap}`);
    assert.ok(after.gap > 100, '应保持在用户阅读位置而非底部');

    // 用户回到底部：恢复自动跟随。
    await evaluate("(() => { const m=document.querySelector('#chat-messages'); m.scrollTop = m.scrollHeight; m.dispatchEvent(new Event('scroll')); })()");
    await sleep(100);
    const tail = Array.from({ length: 6 }, (_, i) => `回到底部后的跟随输出 ${i + 1}。\n`).join('');
    await evaluate(`window.__dualPush(${JSON.stringify(sseText([tail]))})`);
    await sleep(220);
    const followed = await evaluate("(() => { const m=document.querySelector('#chat-messages'); return { gap: m.scrollHeight - m.scrollTop - m.clientHeight, follow: chatAutoFollow }; })()");
    assert.equal(followed.follow, true, '回到底部应恢复自动跟随');
    assert.ok(followed.gap <= 80, `回到底部后新输出应跟随到底部：gap=${followed.gap}`);

    await evaluate(`window.__dualPush(${JSON.stringify('event: final\ndata: {"finalReport":"P1（开发者首次交付）：\\n完成"}\n\n')})`);
    await evaluate("window.__dualClose()");
    await waitFor(() => evaluate("!isRunning && !!document.querySelector('#chat-messages .dual-report')"), 'stream finished');

    // 右侧预览：向左拖动超过原 640px 上限，再拖到左缘触发全屏，松开保持，ESC 恢复。
    await evaluate("openFileTab('demo.html')");
    await waitFor(() => evaluate("document.querySelector('#doc-path')?.textContent === 'demo.html' && !!document.querySelector('#doc-content iframe.doc-html-preview')"), 'preview open');
    const startW = await evaluate("parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--preview-w')) || 340");
    const innerW = await evaluate('window.innerWidth');
    const dragX = Math.max(40, innerW - 2 - 500);
    await evaluate(`(() => {
      const handle = document.querySelector('#divider-right');
      const fire = (type, x, target) => (target || document).dispatchEvent(new MouseEvent(type, { button: 0, clientX: x, clientY: 400, bubbles: true }));
      handle.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: ${innerW - 2}, clientY: 400, bubbles: true }));
      fire('mousemove', ${dragX});
      fire('mousemove', ${Math.max(30, dragX - 120)});
      fire('mouseup', ${Math.max(30, dragX - 120)});
    })()`);
    // 等待宽度过渡结束，记录稳定的并排宽度。
    await waitFor(() => evaluate("Math.abs(document.querySelector('#preview-panel').getBoundingClientRect().width - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--preview-w')) || 0)) <= 2"), 'drag width settled', 5000);
    const grown = await evaluate("(() => { const p=document.querySelector('#preview-panel'); return { w: p.getBoundingClientRect().width, maxed: document.body.classList.contains('preview-maximized') }; })()");
    assert.ok(grown.w > 640, `向左拖拽应能超过原 640px 上限：实际 ${grown.w} (start=${startW})`);
    assert.equal(grown.maxed, false, '未拖到左缘时保持并排');

    await evaluate(`(() => {
      const handle = document.querySelector('#divider-right');
      handle.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: ${innerW - 2}, clientY: 400, bubbles: true }));
      document.dispatchEvent(new MouseEvent('mousemove', { button: 0, clientX: 10, clientY: 400, bubbles: true }));
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 10, clientY: 400, bubbles: true }));
    })()`);
    await sleep(150);
    const maxed = await evaluate("(() => { const p=document.querySelector('#preview-panel'); const r=p.getBoundingClientRect(); return { maxed: document.body.classList.contains('preview-maximized'), w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, saved: localStorage.getItem('feather-preview-w') }; })()");
    assert.equal(maxed.maxed, true, '拖到窗口左缘应进入全屏预览');
    assert.ok(maxed.w >= maxed.vw - 2 && maxed.h >= maxed.vh - 2, `全屏预览应占满视口：${maxed.w}x${maxed.h} / ${maxed.vw}x${maxed.vh}`);
    assert.ok(!maxed.saved || Number(maxed.saved) <= maxed.vw, '全屏宽度不应写入并排宽度记忆');

    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor(() => evaluate("document.body.classList.contains('preview-maximized') === false"), 'esc restores preview');
    // 恢复有 CSS 宽度过渡，等待宽度回到拖拽后的并排宽度。
    await waitFor(() => evaluate(`(() => { const w=document.querySelector('#preview-panel').getBoundingClientRect().width; return Math.abs(w - ${grown.w}) <= 3; })()`), 'restored inline width', 5000);
    const restored = await evaluate("(() => { const p=document.querySelector('#preview-panel'); return { w: p.getBoundingClientRect().width, path: document.querySelector('#doc-path')?.textContent }; })()");
    assert.ok(restored.w > 640 && restored.w < innerW - 100, `ESC 恢复后回到并排宽度：${restored.w}，期望≈${grown.w}`);
    assert.equal(restored.path, 'demo.html', '全屏与恢复不得丢失当前预览文件');

    assert.deepEqual(browser.errors, [], `浏览器不应出现 JS 异常：${browser.errors.join(' | ')}`);
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(gui.proc);
    await removeTemp(home);
  }
});
