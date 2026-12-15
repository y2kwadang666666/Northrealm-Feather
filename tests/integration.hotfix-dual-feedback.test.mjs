/**
 * 最强AI / 双 Agent 实时反馈回归（R3 后续修复）。
 *
 * 【做什么】真实 GUI 服务器 + 真实浏览器 + 可控模型服务（延迟响应），以最强AI模式发送任务，
 * 断言发送后立刻出现实时状态条、底部状态栏耗时/步骤/工具/请求数持续变化、角色阶段可见，
 * 任务结束后恢复并渲染最终报告；另以原始 HTTP 校验 /api/dual-agent SSE 附带真实角色字段与阶段事件。
 * 【为什么存在】dual-agent 在独立临时会话执行，不写当前会话 events；此前最强AI模式没有消费
 * step/tool/reasoning 事件，也没有实时状态条与底部统计，长任务看起来像卡死。
 * 【与谁关联】gui/server.mjs（/api/dual-agent dualRole/onEvent）、gui/public/static/app.js
 * （startDualLive/updateDualLive/applyDualLiveEvent/runChampionTask）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startMockModel } from './helpers/mock-model-server.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GUI_SCRIPT = path.join(ROOT, 'gui', 'server.mjs');
const PASS_VERDICT = '{"verdict":"PASS","findings":[],"checks":["syntax"]}';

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
    await sleep(80);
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

async function startGui({ home, configPath, workspace, port }) {
  const proc = spawn(process.execPath, [GUI_SCRIPT, '--port', String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      FEATHER_HOME: home,
      FEATHER_CONFIG: configPath,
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

runner('Dual-Agent 最强AI：发送即显示实时状态，底部统计持续跳动并随阶段更新', async () => {
  const writePage = '<!doctype html><html><body><h1>live check</h1></body></html>';
  const srv = await startMockModel([
    { delayMs: 450, toolCalls: [{ name: 'write_file', arguments: { path: 'live-check.html', content: writePage } }] },
    { delayMs: 700, text: 'DEV first report.' },
    { delayMs: 700, text: 'REV checked.\n' + PASS_VERDICT },
  ]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix-dual-fb-'));
  const workspace = path.join(home, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  const configPath = path.join(home, 'config', 'feather.json');
  fs.writeFileSync(configPath, JSON.stringify({
    activeModel: 'mock',
    models: [{
      name: 'mock', baseURL: srv.baseURL, modelId: 'mock-model', provider: 'openai',
      contextWindow: 16384, maxOutputTokens: 2048,
    }],
    workspace,
    maxSteps: 8,
    language: 'zh',
  }, null, 2), 'utf8');
  const port = await freePort();
  const gui = await startGui({ home, configPath, workspace, port });
  let browser;
  try {
    browser = await openBrowser(gui.base, path.join(home, 'profile'));
    const { evaluate } = browser;
    await waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && currentSessionId.length > 0 && Array.isArray(modelsCache) && modelsCache.length > 0"), 'gui ready');

    // 走真实入口：点击最强AI开关，配置输入并点击发送。
    await evaluate("document.querySelector('#btn-champion').click()");
    await waitFor(() => evaluate("champion.enabled === true && !!champion.competitionId"), 'champion enabled');

    const snapExpr = `(() => {
      const live = document.querySelector('#chat-messages .live-status');
      const txt = (sel) => document.querySelector(sel)?.textContent || '';
      const hidden = (sel) => { const el = document.querySelector(sel); return el ? el.hidden : null; };
      return {
        running: isRunning === true,
        live: live ? live.textContent : null,
        step: txt('#sb-step'),
        tool: txt('#sb-tool-calls'),
        dur: txt('#sb-dur'),
        stepHidden: hidden('#grp-step'),
        toolHidden: hidden('#grp-tool'),
        durHidden: hidden('#grp-dur'),
        report: document.querySelectorAll('#chat-messages .dual-report').length,
        detailState: txt('#st-task-state'),
        detailStep: txt('#st-step'),
        detailTool: txt('#st-tool'),
        detailDur: txt('#st-duration'),
        detailGoal: txt('#st-goal'),
        detailReqs: txt('#st-reqs'),
      };
    })()`;

    await evaluate(`(() => {
      const input = document.querySelector('#chat-input');
      input.value = 'build a tiny page';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#btn-send').click();
    })()`);

    const immediately = await evaluate(snapExpr);
    assert.ok(immediately.running, '点击发送后应进入运行态');
    assert.ok(immediately.live && immediately.live.includes('最强AI'),
      `发送后应立即出现最强AI实时状态条，实际：${JSON.stringify(immediately)}`);
    assert.equal(immediately.durHidden, false, '发送后底部耗时应立即可见');
    assert.equal(immediately.stepHidden, false, '发送后底部步数应立即可见');
    assert.equal(immediately.toolHidden, false, '发送后底部工具/请求统计应立即可见');
    assert.equal(immediately.detailState, 'RUNNING', '状态详情应立刻显示运行中');
    assert.equal(immediately.detailGoal, 'build a tiny page', '状态详情目标应显示本次任务');

    const snaps = [immediately];
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      const s = await evaluate(snapExpr);
      snaps.push(s);
      if (!s.running && s.live === null && s.report > 0) break;
      await sleep(70);
    }
    const final = snaps[snaps.length - 1];
    assert.equal(final.running, false, '任务应正常结束');
    assert.equal(final.live, null, '任务结束后实时状态条应移除');
    assert.ok(final.report > 0, '应渲染三部分联合报告');
    assert.match(await evaluate("document.querySelector('#chat-messages .dual-report').textContent"), /P1|DEV first report/);

    const liveTexts = snaps.map((s) => s.live).filter(Boolean);
    assert.ok(liveTexts.some((t) => /开发者/.test(t) && /正在执行工具|write_file/.test(t)),
      `应出现开发者执行工具的实时状态：${liveTexts.join(' | ')}`);
    assert.ok(liveTexts.some((t) => /审核者/.test(t)),
      `应出现审核者阶段状态：${liveTexts.join(' | ')}`);
    assert.ok(liveTexts.some((t) => /正在生成内容|正在思考|等待模型响应/.test(t)),
      `应出现思考/生成/等待模型状态：${liveTexts.join(' | ')}`);

    const steps = [...new Set(snaps.map((s) => s.step).filter((v) => /1\s*步/.test(v)))];
    assert.ok(steps.length > 0, `底部步数应更新为 1 步：${snaps.map((s) => s.step).join(',')}`);
    const tools = [...new Set(snaps.map((s) => s.tool))];
    assert.ok(tools.some((v) => /工具 1\/1/.test(v)), `底部工具统计应更新为 1/1：${tools.join(' | ')}`);
    const reqNums = tools.map((v) => Number((v.match(/req (\d+)/) || [])[1] || 0));
    assert.ok(Math.max(...reqNums) >= 2, `底部请求数应随真实 model.request 增长：${tools.join(' | ')}`);
    const durs = [...new Set(snaps.map((s) => s.dur).filter((v) => v && v !== '—'))];
    assert.ok(durs.length >= 2, `底部耗时应持续跳动而非静止：${durs.join(',')}`);
    assert.ok(snaps.some((s) => s.detailState === 'RUNNING' && s.detailStep === '1'),
      `状态详情应显示运行中与步骤：${JSON.stringify(snaps.map((s) => [s.detailState, s.detailStep]))}`);
    assert.ok(snaps.some((s) => s.detailTool && s.detailTool !== '—' && (/write_file|开发者|审核者/.test(s.detailTool))),
      `状态详情当前工具/阶段应显示真实进展：${[...new Set(snaps.map((s) => s.detailTool))].join(' | ')}`);
    const detailReqs = snaps.map((s) => Number(s.detailReqs)).filter((n) => Number.isFinite(n));
    assert.ok(Math.max(...detailReqs) >= 2, `状态详情请求数应增长：${snaps.map((s) => s.detailReqs).join(',')}`);

    assert.deepEqual(browser.errors, [], `浏览器不应出现 JS 异常：${browser.errors.join(' | ')}`);
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(gui.proc);
    srv.close?.();
    await removeTemp(home);
  }
});

test('Dual-Agent SSE：真实服务端事件带 dualRole，并下发阶段事件', async () => {
  const writePage = '<!doctype html><html><body>sse check</body></html>';
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'sse-check.html', content: writePage } }] },
    { text: 'DEV first report.' },
    { text: 'REV checked.\n' + PASS_VERDICT },
  ]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix-dual-sse-'));
  const workspace = path.join(home, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  const configPath = path.join(home, 'config', 'feather.json');
  fs.writeFileSync(configPath, JSON.stringify({
    activeModel: 'mock',
    models: [{
      name: 'mock', baseURL: srv.baseURL, modelId: 'mock-model', provider: 'openai',
      contextWindow: 16384, maxOutputTokens: 2048,
    }],
    workspace,
    maxSteps: 8,
  }, null, 2), 'utf8');
  const port = await freePort();
  const gui = await startGui({ home, configPath, workspace, port });
  try {
    const created = await (await fetch(`${gui.base}/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    const resp = await fetch(`${gui.base}/api/dual-agent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'write page', devModel: 'mock', revModel: 'mock', sessionId: created.id,
      }),
    });
    assert.equal(resp.status, 200);
    const text = await resp.text();
    const events = [];
    let curEv = '';
    for (const line of text.split('\n')) {
      if (line.startsWith('event:')) curEv = line.slice(6).trim();
      else if (line.startsWith('data:')) {
        try { events.push({ ev: curEv, d: JSON.parse(line.slice(5).trim()) }); } catch {}
      }
    }
    assert.ok(events.some((e) => e.ev === 'tool.call' && e.d.dualRole === 'developer'),
      `developer 工具事件应带 dualRole=developer：${events.filter((e) => e.ev === 'tool.call').map((e) => JSON.stringify(e.d)).join(' | ')}`);
    assert.ok(events.some((e) => e.d.dualRole === 'reviewer' && /model\.|step\.|delta|tool/.test(e.ev)),
      `reviewer 事件应带 dualRole=reviewer：${events.map((e) => `${e.ev}:${e.d.dualRole || ''}`).join(',')}`);
    assert.ok(events.some((e) => e.ev === 'dual-agent:pass'), `应下发审核通过阶段事件：${events.map((e) => e.ev).join(',')}`);
    assert.ok(events.some((e) => e.ev === 'final' && e.d.verdict === 'PASS'));
  } finally {
    stop(gui.proc);
    srv.close?.();
    await removeTemp(home);
  }
});
