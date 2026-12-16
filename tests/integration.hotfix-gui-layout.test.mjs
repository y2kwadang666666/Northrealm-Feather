/**
 * 0.9.1 GUI 完整窗口布局与文案基线回归。
 *
 * 【做什么】真实 Edge/Chrome 加载独立 GUI 实例，验证首屏布局比例、预览栏默认收起/展开/关闭/
 *   最大化恢复、底部状态栏与设置按钮样式、可见文本无内部注释泄漏、最强AI失效历史模型不显示为可用。
 * 【为什么存在】此前自动化只验证 DOM 节点存在/按钮可点，未检查整页布局与可见文案；
 *   公开源码清理误伤 HTML/CSS 导致注释裸露、三栏布局和状态栏崩坏仍能通过局部测试。
 * 【如何实现】临时 HOME + 空白/已配置模型两种配置；CDP 读取 getBoundingClientRect 与
 *   getComputedStyle，测量相对视口/原有 CSS 变量基线，不写死新像素标准；同时收集浏览器错误。
 * 【与谁关联】gui/public/index.html、gui/public/static/style.css、gui/public/static/app.js。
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
const BLANK_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'release', 'config.feather.json'), 'utf8'));
const BROWSER = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium',
].find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
const runner = BROWSER ? test : (name, fn) => test(name, { skip: 'no browser available' }, () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
async function waitFor(fn, label, timeout = 20000, interval = 120) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`timeout waiting ${label}${last ? ': ' + last.message : ''}`);
}
function stop(proc) {
  if (!proc?.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGTERM');
  } catch {}
}
async function cleanupDir(dir) {
  for (let i = 0; i < 12; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; }
    catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') return; await sleep(200); }
  }
}
async function startServer(home, workspace, port) {
  const proc = spawn(process.execPath, [GUI_SCRIPT, '--port', String(port), '--workspace', workspace], {
    env: { ...process.env, FEATHER_HOME: home, FEATHER_WORKSPACE: workspace, FEATHER_LANG: 'zh' },
    stdio: 'ignore',
  });
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${port}/api/env`)).ok; } catch { return false; }
  }, 'gui server');
  return proc;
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
  assert.ok(page, 'browser target should exist');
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
      errors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      errors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (!msg.id || !pending.has(msg.id)) return;
    const p = pending.get(msg.id); pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  const reload = async () => {
    await send('Page.reload', { ignoreCache: true });
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && !!document.querySelector('.session-item.active') && typeof document.querySelector('#btn-new-session')?.onclick === 'function'"), 'reload ready', 30000);
    await sleep(300);
  };
  return { proc, ws, evaluate, reload, errors };
}

const FORBIDDEN_VISIBLE = /(-->|<!--|【(?:做什么|为什么存在|如何实现|与谁关联|不可破坏|联动|交互)】|data-i18n|gui\/server\.mjs|app\.js\s*(?:I18N|openPreview|refreshStatusPanel)|#status-popover|GET \/api\/|POST \/api\/|DOM 元素|SSE 和 API)/;

async function layoutSnapshot(evaluate) {
  return evaluate(`(() => {
    const box = (sel) => {
      const e = document.querySelector(sel);
      if (!e) return null;
      const b = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return { x: b.x, y: b.y, w: b.width, h: b.height, display: cs.display, opacity: cs.opacity };
    };
    const btn = document.querySelector('#btn-settings');
    const bcs = btn ? getComputedStyle(btn) : null;
    const text = document.body.innerText || '';
    return {
      vw: innerWidth, vh: innerHeight,
      sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
      sidebar: box('#sidebar'), main: box('#main'), preview: box('#preview-panel'),
      statusBar: box('#status-bar'), chatView: box('#chat-view'),
      champBar: box('#champion-bar'),
      previewCollapsed: document.querySelector('#preview-panel')?.classList.contains('collapsed'),
      cssSidebarW: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 0,
      cssPreviewW: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--preview-w')) || 0,
      settings: bcs ? { radius: bcs.borderRadius, border: bcs.borderStyle, bg: bcs.backgroundColor } : null,
      text,
      hierarchy: {
        sidebarParent: document.querySelector('#sidebar')?.parentElement?.id || '',
        mainParent: document.querySelector('#main')?.parentElement?.id || '',
        previewParent: document.querySelector('#preview-panel')?.parentElement?.id || '',
        statusInMain: !!document.querySelector('#main #status-bar'),
        chatInMain: !!document.querySelector('#main #chat-view'),
      },
    };
  })()`);
}

function assertBaselineLayout(snap, { previewOpen = false } = {}) {
  assert.ok(!FORBIDDEN_VISIBLE.test(snap.text), `可见正文不得包含内部研发说明或裸露注释符：${snap.text.slice(0, 300)}`);
  assert.ok(snap.sidebar && snap.main && snap.preview && snap.statusBar, '核心容器必须存在');
  // 侧栏使用默认 CSS 变量宽度，约占视口正常左栏比例，不得半屏。
  assert.ok(snap.sidebar.w <= snap.cssSidebarW + 2 && snap.sidebar.w >= snap.cssSidebarW - 2,
    `侧栏宽度应等于默认 --sidebar-w=${snap.cssSidebarW}，实际 ${snap.sidebar.w}`);
  assert.ok(snap.sidebar.w >= 180 && snap.sidebar.w <= 460 && snap.sidebar.w < snap.vw * 0.35,
    `侧栏宽度异常：${snap.sidebar.w}/${snap.vw}`);
  // 未打开作品时预览栏收起，主聊天区获得剩余空间；打开时预览栏按原有宽度挤压中栏。
  if (!previewOpen) {
    assert.equal(snap.previewCollapsed, true, '初始无作品时预览栏应保持 collapsed');
    assert.ok(snap.preview.w <= 2, `预览栏默认收起宽度应≈0，实际 ${snap.preview.w}`);
    assert.ok(snap.main.w >= snap.vw * 0.6, `聊天区宽度不足：${snap.main.w}/${snap.vw}`);
    assert.ok(snap.preview.x + snap.preview.w >= snap.vw - 2, '预览栏收起时不应在主区外残留空白栏');
  } else {
    assert.equal(snap.previewCollapsed, false, '打开作品后预览栏应展开');
    assert.ok(snap.main.w >= snap.vw * 0.5, `预览展开后聊天区仍应保留可用宽度：${snap.main.w}/${snap.vw}`);
  }
  // 底部状态栏与设置按钮恢复样式。
  assert.ok(snap.statusBar.h >= 20 && snap.statusBar.y + snap.statusBar.h <= snap.vh + 1,
    `底部状态栏位置/高度异常：${JSON.stringify(snap.statusBar)}`);
  assert.ok(snap.settings && snap.settings.radius !== '0px' && snap.settings.border === 'solid' && snap.settings.bg !== 'rgb(240, 240, 240)',
    `设置按钮应使用产品样式而非浏览器默认控件：${JSON.stringify(snap.settings)}`);
  // 无横向溢出与核心 DOM 层级正确。
  assert.ok(snap.sw <= snap.vw + 1, `页面出现横向溢出：${snap.sw} > ${snap.vw}`);
  assert.deepEqual(snap.hierarchy, {
    sidebarParent: 'app', mainParent: 'app', previewParent: 'app', statusInMain: true, chatInMain: true,
  }, `核心 DOM 层级异常：${JSON.stringify(snap.hierarchy)}`);
}

runner('P04: GUI 完整窗口布局、可见文案、预览开合与失效模型状态一致性', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-gui-layout-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'feather.json'), JSON.stringify(BLANK_CFG, null, 2));
  fs.writeFileSync(path.join(workspace, 'layout-demo.md'), '# Layout Demo\n\n预览面板布局验证。\n');
  const port = await freePort();
  let server; let browser;
  try {
    server = await startServer(home, workspace, port);
    const base = `http://127.0.0.1:${port}`;
    browser = await openBrowser(base, profile);
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && !!document.querySelector('.session-item.active') && typeof document.querySelector('#btn-new-session')?.onclick === 'function'"), 'app ready', 30000);
    await sleep(300);

    // 1) 空白配置首屏：无注释泄漏、无半屏侧栏、预览收起、状态栏与设置按钮正常。
    const initial = await layoutSnapshot(evaluate);
    assertBaselineLayout(initial);
    assert.equal(initial.champBar.display, 'none', '未开启最强AI模式时状态条必须隐藏');
    assert.equal((await evaluate("document.querySelector('#model-badge')?.textContent || ''")), '未配置模型');

    // 2) 历史 localStorage 残留失效模型 + 曾开启最强AI：不得把旧模型名显示为可用模型。
    await evaluate("localStorage.setItem('feather-champion-mode','1'); localStorage.setItem('feather-champ-dev-model','OLD_DEV_MODEL'); localStorage.setItem('feather-champ-rev-model','OLD_REV_MODEL'); localStorage.setItem('feather-champ-arb-model','OLD_ARB_MODEL');");
    await browser.reload();
    const stale = await evaluate(`(() => ({
      dev: document.querySelector('#champ-dev-model')?.textContent || '',
      rev: document.querySelector('#champ-rev-model')?.textContent || '',
      bodyHasOld: /OLD_(DEV|REV|ARB)_MODEL/.test(document.body.innerText || ''),
      selectsDisabled: [...document.querySelectorAll('#champ-modal select')].every((s) => s.disabled),
      selectText: [...document.querySelectorAll('#champ-modal select')].map((s) => s.innerText.trim()).join('|'),
      barDisplay: getComputedStyle(document.querySelector('#champion-bar')).display,
    }))()`);
    assert.equal(stale.bodyHasOld, false, '失效历史模型名不得显示在界面');
    assert.equal(stale.dev, '未配置模型');
    assert.equal(stale.rev, '未配置模型');
    assert.equal(stale.barDisplay, 'flex');
    assert.equal(stale.selectsDisabled, true, '无配置模型时最强AI下拉应禁用');
    assert.ok(!stale.selectText.includes('OLD_'), `下拉不得残留历史失效模型：${stale.selectText}`);

    // 3) 打开作品预览：展开合理宽度、可关闭、可最大化并 ESC 恢复。
    await evaluate("localStorage.removeItem('feather-champion-mode');");
    await browser.reload();
    await evaluate("openFileTab('layout-demo.md')");
    await waitFor(async () => (await evaluate("document.querySelector('#doc-path')?.textContent || ''")).includes('layout-demo.md'), 'preview open', 15000);
    await waitFor(() => evaluate("(() => { const p=document.querySelector('#preview-panel'); const w=p.getBoundingClientRect().width; const tw=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--preview-w'))||0; return !p.classList.contains('collapsed') && Math.abs(w-tw)<=2; })()"), 'preview width settle', 5000);
    const opened = await layoutSnapshot(evaluate);
    assertBaselineLayout(opened, { previewOpen: true });
    assert.ok(opened.preview.w >= 240 && opened.preview.w <= 640 && Math.abs(opened.preview.w - opened.cssPreviewW) <= 2,
      `打开作品后预览宽度应为默认 --preview-w=${opened.cssPreviewW}，实际 ${opened.preview.w}`);
    assert.ok(opened.main.w < initial.main.w - 200, '预览展开应挤压中栏而非整体溢出');
    assert.ok(opened.sw <= opened.vw + 1, '预览展开后不得横向溢出');

    await evaluate("document.querySelector('#btn-toggle-panel')?.click()");
    await waitFor(() => evaluate("(() => { const p=document.querySelector('#preview-panel'); return p.classList.contains('collapsed') && p.getBoundingClientRect().width<=2; })()"), 'preview close', 5000);
    const closed = await layoutSnapshot(evaluate);
    assert.ok(closed.preview.w <= 2 && closed.main.w > opened.main.w + 200, '关闭预览后宽度应归还聊天区');

    await evaluate("document.querySelector('#btn-toggle-panel')?.click()");
    await waitFor(() => evaluate("(() => { const p=document.querySelector('#preview-panel'); return !p.classList.contains('collapsed') && p.getBoundingClientRect().width>=240; })()"), 'preview reopen', 5000);
    await evaluate("document.querySelector('#btn-maximize-preview')?.click()");
    await waitFor(() => evaluate("(() => { const p=document.querySelector('#preview-panel'); const r=p.getBoundingClientRect(); return document.body.classList.contains('preview-maximized') && r.width>=innerWidth-2 && r.height>=innerHeight-2; })()"), 'preview maximize', 5000);
    const max = await layoutSnapshot(evaluate);
    const maxed = await evaluate("document.body.classList.contains('preview-maximized')");
    assert.equal(maxed, true, '点击最大化应进入预览最大化');
    assert.ok(max.preview.w >= max.vw - 2 && max.preview.h >= max.vh - 2, `最大化应占满视口：${max.preview.w}x${max.preview.h}`);
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor(() => evaluate("(() => { const p=document.querySelector('#preview-panel'); const w=p.getBoundingClientRect().width; const tw=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--preview-w'))||0; return !document.body.classList.contains('preview-maximized') && !p.classList.contains('collapsed') && Math.abs(w-tw)<=2; })()"), 'preview restore', 5000);
    const restored = await layoutSnapshot(evaluate);
    assertBaselineLayout(restored, { previewOpen: true });
    assert.ok(restored.preview.w >= 240 && restored.preview.w <= 640, `恢复后预览宽度应回到正常值：${restored.preview.w}`);
    assert.deepEqual(browser.errors, [], `浏览器不应出现新的 JS 错误：${browser.errors.join(' | ')}`);
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server);
    await cleanupDir(home);
  }
});

runner('P04: 已配置模型首页布局与文案基线', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-gui-layout-cfg-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'feather.json'), JSON.stringify({
    ...BLANK_CFG,
    activeModel: 'local-test',
    models: [{ name: 'local-test', baseURL: 'http://127.0.0.1:1/v1', modelId: 'test-model', provider: 'openai' }],
  }, null, 2));
  const port = await freePort();
  let server; let browser;
  try {
    server = await startServer(home, workspace, port);
    browser = await openBrowser(`http://127.0.0.1:${port}`, profile);
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && !!document.querySelector('.session-item.active') && typeof document.querySelector('#btn-new-session')?.onclick === 'function'"), 'app ready', 30000);
    await sleep(300);
    const snap = await layoutSnapshot(evaluate);
    assertBaselineLayout(snap);
    assert.equal(await evaluate("document.querySelector('#select-model')?.value || ''"), 'local-test');
    assert.ok((await evaluate("document.querySelector('#select-model')?.innerText || ''")).includes('test-model'));
    assert.equal(snap.champBar.display, 'none', '未开启最强AI模式时状态条隐藏');
    // 历史残留的旧模型名在当前已有配置时应回退到当前可用模型，不显示失效值。
    await evaluate("localStorage.setItem('feather-champion-mode','1'); localStorage.setItem('feather-champ-dev-model','OLD_REMOVED_MODEL'); localStorage.setItem('feather-champ-rev-model','OLD_REMOVED_MODEL');");
    await browser.reload();
    const staleConfigured = await evaluate(`(() => ({
      dev: document.querySelector('#champ-dev-model')?.textContent || '',
      rev: document.querySelector('#champ-rev-model')?.textContent || '',
      bodyHasOld: (document.body.innerText || '').includes('OLD_REMOVED_MODEL'),
      devSelect: document.querySelector('#champ-dev-model-select')?.value || '',
      revSelect: document.querySelector('#champ-rev-model-select')?.value || '',
    }))()`);
    assert.equal(staleConfigured.bodyHasOld, false);
    assert.equal(staleConfigured.dev, 'test-model');
    assert.equal(staleConfigured.rev, 'test-model');
    assert.equal(staleConfigured.devSelect, 'test-model');
    assert.equal(staleConfigured.revSelect, 'test-model');
    assert.deepEqual(browser.errors, [], `浏览器不应出现新的 JS 错误：${browser.errors.join(' | ')}`);
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server);
    await cleanupDir(home);
  }
});
