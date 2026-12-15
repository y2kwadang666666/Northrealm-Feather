/**
 * 真实普通 CHAT 模型编程体验验收。
 *
 * 【做什么】在显式指定真实模型时，启动隔离 GUI，走浏览器输入 → /api/chat → 真实模型 → write_file → 文件与预览。
 * 【为什么存在】脚本化 SSE 只能验证界面接线；本测试必须验证普通本地 CHAT 模型真实完成一次编程交付。
 * 【如何实现】设置 FEATHER_LIVE_MODEL（以及可选 FEATHER_LIVE_BASE_URL）后运行；默认跳过，避免依赖外部模型拖慢常规测试。
 * 【与谁关联】gui/public/static/app.js、core/loop.mjs、models/gateway.mjs、gui/server.mjs。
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
const LIVE_MODEL = process.env.FEATHER_LIVE_MODEL || '';
const LIVE_BASE_URL = process.env.FEATHER_LIVE_BASE_URL || 'http://127.0.0.1:11434/v1';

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

const run = LIVE_MODEL && BROWSER;
const runner = run ? test : test.skip;

runner('P03: 真实普通 CHAT 模型完成一次文件创建并在 GUI 预览', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix0901-p03-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'feather.json'), JSON.stringify({
    activeModel: 'live',
    workspace,
    maxSteps: 6,
    language: 'zh',
    models: [{
      name: 'live',
      baseURL: LIVE_BASE_URL,
      modelId: LIVE_MODEL,
      provider: 'openai',
      contextWindow: 16384,
      maxOutputTokens: 4096,
      timeoutMs: 180000,
    }],
  }, null, 2), 'utf8');

  const port = await freePort();
  const server = await startServer(home, workspace, port);
  let browser;
  try {
    browser = await openBrowser(server.base, profile);
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && currentSessionId.length > 0"), 'gui ready');
    const modelReady = await evaluate(`(() => {
      const s = document.querySelector('#select-model');
      return s ? s.value + '|' + [...s.options].map((o) => o.textContent).join(',') : '';
    })()`);
    assert.match(modelReady, /live\|/, `GUI 应选中配置的真实模型条目，实际：${modelReady}`);
    assert.match(modelReady, new RegExp(LIVE_MODEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `GUI 模型选项应显示真实模型名，实际：${modelReady}`);

    const prompt = 'Use the write_file tool to create live_acceptance.svg in the workspace. ' +
      'It must be a valid standalone 320x200 SVG with a blue circle and visible text REAL_MODEL_OK. ' +
      'After the file is written, reply in one short sentence.';
    await evaluate(`(() => {
      const input = document.querySelector('#chat-input');
      input.value = ${JSON.stringify(prompt)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#btn-send').click();
    })()`);

    const seen = {
      liveStatus: new Set(),
      statusBar: new Set(),
      maxSteps: 0,
    };
    const target = path.join(workspace, 'live_acceptance.svg');
    await waitFor(async () => {
      const snap = await evaluate(`(() => ({
        running: typeof isRunning === 'boolean' ? isRunning : null,
        live: document.querySelector('.live-status')?.textContent || '',
        bar: (document.querySelector('#sb-tool-calls')?.textContent || '') + ' | ' + (document.querySelector('#sb-token')?.textContent || ''),
        path: document.querySelector('#doc-path')?.textContent || '',
      }))()`);
      if (snap.live.trim()) seen.liveStatus.add(snap.live.trim());
      seen.statusBar.add(snap.bar);
      if (fs.existsSync(target)) {
        const svg = fs.readFileSync(target, 'utf8');
        return svg.includes('<svg') && svg.includes('REAL_MODEL_OK') && /<circle\b/i.test(svg);
      }
      return false;
    }, 'real model to write SVG', 240000, 250);

    await waitFor(async () => !(await evaluate('isRunning === true')), 'chat task to finish', 240000, 250);
    await waitFor(async () => {
      const p = await evaluate("document.querySelector('#doc-path')?.textContent || ''");
      return p.length > 0;
    }, 'preview opened', 30000, 200);

    const svg = fs.readFileSync(target, 'utf8');
    assert.match(svg, /<svg\b/i);
    assert.match(svg, /REAL_MODEL_OK/);
    assert.match(svg, /<circle\b/i);

    const final = await evaluate(`(() => ({
      docPath: document.querySelector('#doc-path')?.textContent || '',
      preview: document.querySelector('#doc-content')?.textContent || document.querySelector('#doc-content')?.innerHTML || '',
      group: document.querySelector('#chat-messages .tool-group-label')?.textContent || '',
      toolRows: document.querySelectorAll('#chat-messages .tool-grouped').length,
      assistant: [...document.querySelectorAll('#chat-messages .msg.assistant .content')].map((e) => e.textContent).join('\\n'),
      statusBar: document.querySelector('#sb-tool-calls')?.textContent || '',
      token: document.querySelector('#sb-token')?.textContent || '',
    }))()`);

    assert.match(final.docPath, /live_acceptance\.svg/, `右侧预览应自动打开目标文件，实际：${final.docPath}`);
    assert.ok(final.preview.length > 0, '预览内容不得为空');
    assert.ok(final.toolRows >= 1, '应显示真实工具调用记录');
    assert.match(final.group, /成功[1-9]/, `工具组应记录成功调用，实际：${final.group}`);
    assert.ok(seen.liveStatus.size > 0, '运行期间聊天区应出现真实执行状态');
    assert.ok([...seen.liveStatus].some((s) => /思考|等待模型|执行工具|生成/.test(s)), `实时状态应包含真实阶段，采样：${[...seen.liveStatus].join(' / ')}`);
    assert.ok(seen.statusBar.size >= 2, `底部统计应在运行期间变化，采样：${[...seen.statusBar].join(' / ')}`);
    assert.match(final.statusBar, /工具\s+\d+\/\d+/, `任务结束后底部统计应显示工具次数，实际：${final.statusBar}`);
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server.proc);
    await removeTemp(home);
  }
});
