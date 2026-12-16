/**
 * 右侧预览完整性浏览器回归。
 *
 * 【做什么】验证 HTML/PNG 预览切换、加载态清理、快速切换文件时的迟到响应隔离，以及新建会话清空预览。
 * 【为什么存在】图片预览未清理上一 HTML/SVG 源码状态会残留切换按钮并复活旧内容；文件读取无序返回会覆盖当前预览。
 * 【如何实现】独立 GUI + 真实 Edge/Chrome；预置 HTML/PNG/Markdown；CDP 调用预览入口并注入慢响应。
 * 【与谁关联】gui/public/static/app.js、gui/server.mjs（/api/file）。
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

const runner = BROWSER ? test : (name, fn) => test(name, { skip: 'no browser available' }, () => {});

runner('P04: 预览类型切换不复活旧内容，迟到的文件响应不得覆盖最新预览', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix0901-p04-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'feather.json'), JSON.stringify({
    activeModel: '',
    workspace,
    models: [],
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(workspace, 'old.html'), `<!doctype html><html><body><h1 id="old">OLD_HTML</h1><script>parent.postMessage('PREVIEW_SCRIPT_OK','*');</script></body></html>`, 'utf8');
  fs.writeFileSync(path.join(workspace, 'image.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ));
  fs.writeFileSync(path.join(workspace, 'slow.md'), '# SLOW_ONLY\n\n旧响应内容', 'utf8');
  fs.writeFileSync(path.join(workspace, 'fast.md'), '# FAST_OK\n\n最新文件内容', 'utf8');

  const port = await freePort();
  const server = await startServer(home, workspace, port);
  let browser;
  try {
    browser = await openBrowser(server.base, profile);
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && currentSessionId.length > 0"), 'gui ready');

    // 1) HTML 预览：独立 /api/preview 文档 + sandbox 保留脚本能力但不放开 same-origin；
    // 此前 srcdoc 继承宿主 CSP(script-src 'self')，生成页面的内联脚本/CDN 模块被拦截导致空白。
    await evaluate("window.__previewMsgs = []; window.addEventListener('message', (e) => { window.__previewMsgs.push(String(e.data)); });");
    await evaluate("openFileTab('old.html')");
    await waitFor(() => evaluate("document.querySelector('#doc-path')?.textContent === 'old.html' && !!document.querySelector('#doc-content iframe.doc-html-preview')"), 'html preview');
    const html = await evaluate(`(() => {
      const f = document.querySelector('#doc-content iframe.doc-html-preview');
      const t = document.querySelector('#doc-view-toggle');
      return { sandbox: f?.getAttribute('sandbox') || '', src: f?.getAttribute('src') || '', toggleHidden: t?.hidden };
    })()`);
    assert.match(html.sandbox, /allow-scripts/);
    assert.doesNotMatch(html.sandbox, /allow-same-origin/);
    assert.match(html.src, /^\/api\/preview\?path=old\.html$/);
    await waitFor(() => evaluate("(window.__previewMsgs || []).includes('PREVIEW_SCRIPT_OK')"), '预览页面内联脚本实际执行');
    assert.equal(html.toggleHidden, false, 'HTML 文件应显示源码/预览切换');
    const openInBrowser = await evaluate(`(() => {
      const b = document.querySelector('#pv-act-open-browser');
      if (!b) return null;
      const hidden = b.hidden;
      window.__openedUrl = null;
      const orig = window.open;
      window.open = (u) => { window.__openedUrl = String(u); return null; };
      b.click();
      window.open = orig;
      return { hidden, opened: window.__openedUrl, text: b.textContent.trim() };
    })()`);
    assert.ok(openInBrowser && openInBrowser.hidden === false, 'HTML 文件应显示“浏览器打开”操作');
    assert.equal(openInBrowser.opened, '/api/preview?path=old.html', '浏览器打开应在新标签页加载可执行预览文档');
    assert.match(openInBrowser.text || '', /浏览器打开/);
    const prevResp = await fetch(`${server.base}/api/preview?path=old.html`);
    assert.equal(prevResp.status, 200);
    assert.match(await prevResp.text(), /OLD_HTML/);
    const previewCsp = prevResp.headers.get('content-security-policy') || '';
    assert.match(previewCsp, /sandbox allow-scripts/);
    assert.doesNotMatch(previewCsp, /allow-same-origin/);
    assert.match(previewCsp, /script-src[^;]*'unsafe-inline'/);
    assert.match(previewCsp, /script-src[^;]*https:/);
    assert.equal((await fetch(`${server.base}/api/preview?path=fast.md`)).status, 415, '非 HTML 不走预览路由');
    assert.notEqual((await fetch(`${server.base}/api/preview?path=${encodeURIComponent('../package.json')}`)).status, 200, '预览路由不得越出工作区');

    // 2) 切换到 PNG：必须隐藏并清理上一 HTML 的切换源，图片真实解码。
    await evaluate("openFileTab('image.png')");
    await waitFor(() => evaluate("document.querySelector('#doc-path')?.textContent === 'image.png' && document.querySelector('#doc-content img.doc-image')?.complete"), 'png preview');
    const img = await evaluate(`(() => {
      const el = document.querySelector('#doc-content img.doc-image');
      const t = document.querySelector('#doc-view-toggle');
      return { naturalWidth: el?.naturalWidth || 0, toggleHidden: t?.hidden, htmlSource: typeof docHtmlSource === 'undefined' ? 'missing' : docHtmlSource, svgSource: typeof docSvgSource === 'undefined' ? 'missing' : docSvgSource };
    })()`);
    assert.ok(img.naturalWidth > 0, 'PNG 预览图必须成功解码');
    assert.equal(img.toggleHidden, true, '图片预览不得保留 HTML/SVG 切换按钮');
    assert.equal(await evaluate("document.querySelector('#pv-act-open-browser')?.hidden"), true, '非 HTML 文件不显示浏览器打开按钮');
    assert.equal(img.htmlSource, null, '图片预览应清理上一 HTML 源码');
    assert.equal(img.svgSource, null, '图片预览应清理上一 SVG 源码');

    // 3) 快速切换文件：慢响应迟到不得覆盖 fast.md。
    await evaluate(`(async () => {
      const orig = window.fetch;
      window.fetch = async (u, o) => {
        if (String(u).includes('/api/file') && String(u).includes('slow.md')) {
          await new Promise((r) => setTimeout(r, 700));
        }
        return orig(u, o);
      };
      window.__origFetch = orig;
      try {
        openFileTab('slow.md');
        await new Promise((r) => setTimeout(r, 60));
        await openFileTab('fast.md');
      } catch (e) {}
    })()`);
    await sleep(950);
    const race = await evaluate(`(() => ({
      path: document.querySelector('#doc-path')?.textContent || '',
      content: document.querySelector('#doc-content')?.textContent || '',
    }))()`);
    assert.equal(race.path, 'fast.md', '迟到 slow.md 响应不得覆盖当前预览路径');
    assert.match(race.content, /FAST_OK/);
    assert.doesNotMatch(race.content, /SLOW_ONLY/);
    await evaluate('window.fetch = window.__origFetch');

    // 4) 新建会话清空当前预览。
    await evaluate('newSession()');
    await waitFor(() => evaluate("(document.querySelector('#doc-path')?.textContent || '') === ''"), 'preview cleared on new session');
    const cleared = await evaluate("document.querySelector('#preview-tabs')?.hidden");
    assert.equal(cleared, true, '新建会话后预览标签必须清空');
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server.proc);
    await removeTemp(home);
  }
});
