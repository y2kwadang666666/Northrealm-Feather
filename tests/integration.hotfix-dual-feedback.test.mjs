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
    { delayMs: 700, text: 'DEV first report. 已生成 live-check.html 供预览。' },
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
    assert.equal(immediately.detailState, '运行中', '状态详情应立刻显示中文运行中');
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
    const reportText = await evaluate("document.querySelector('#chat-messages .dual-report').textContent");
    assert.match(reportText, /P1（开发者首次交付）/);
    // 双 Agent 工具事件联动：左栏活跃文件 + 右侧自动预览 + 报告内文件可点击链接。
    await waitFor(() => evaluate(`document.querySelector('#doc-path')?.textContent === 'live-check.html' && !!document.querySelector('#active-files-list .af-item[data-path="live-check.html"]') && !!document.querySelector('.dual-report .file-link[data-path="live-check.html"]')`), 'dual tool preview/active/link', 15000);
    assert.equal(await evaluate("document.querySelector('#active-files')?.classList.contains('collapsed')"), false, '生成文件后左栏活跃文件应展开显示');
    assert.equal(await evaluate("document.querySelector('#af-count')?.textContent"), '1', '左栏活跃文件计数应为 1');
    await waitFor(() => evaluate("document.querySelector('#doc-content iframe.doc-html-preview')?.getAttribute('src') === '/api/preview?path=live-check.html'"), 'rendered HTML preview', 8000);
    const previewHtml = await (await fetch(`${gui.base}/api/preview?path=live-check.html`)).text();
    assert.ok(previewHtml.includes('live check'), '右侧应通过可执行脚本的预览路由加载生成的作品');
    // 点击文件链接仍打开右侧预览（同一文件刷新加载）。
    await evaluate("document.querySelector('.dual-report .file-link[data-path=\"live-check.html\"]')?.click()");
    await waitFor(() => evaluate("document.querySelector('#doc-path')?.textContent === 'live-check.html'"), 'click file link preview', 5000);
    assert.match(reportText, /=== 最终裁决 ===/);
    assert.match(reportText, /已跳过 — 审核通过/);
    assert.ok(!/P1 \(Developer first delivery\)|=== Final Verdict ===|skipped — review passed/.test(reportText), `中文界面报告不应残留英文模板：${reportText.slice(0, 300)}`);
    assert.ok(!/\btok \/|\breq\b/.test(reportText), `中文界面 Token 行不应混英文单位：${reportText.slice(-200)}`);
    const sysPrompt = String(srv.requests?.[0]?.body?.messages?.[0]?.content || '');
    assert.match(sysPrompt, /Simplified Chinese/, '模型系统提示应包含中文回复语言约束');

    // 旧会话中已保存的英文报告在中文界面回放时也应显示中文（不改写磁盘原文）。
    const legacyText = 'P1 (Developer first delivery):\n[HARNESS FACT SUMMARY — Developer first delivery; NOT a Developer formal report]\ntask.state = FAILED\nsteps executed = 10\n\nP2 (Developer correction after review):\n(skipped — review passed)\n\n=== Final Verdict ===\nINCONCLUSIVE — reviewer produced no valid structured verdict after format completion. Not auto-passed; submitted for human decision.\n\n[audit facts] review rounds: 1 (recheck disabled by default — no second review performed) | correction rounds: 0 | correction executor: n/a | developer execution state: FAILED | source change observed after review: unknown';
    const legacyLocalized = await evaluate(`localizeDualReportText(${JSON.stringify(legacyText)})`);
    assert.match(legacyLocalized, /P1（开发者首次交付）：/);
    assert.match(legacyLocalized, /系统事实摘要 — 开发者首次交付/);
    assert.match(legacyLocalized, /=== 最终裁决 ===/);
    assert.match(legacyLocalized, /INCONCLUSIVE — 审核者补全格式后仍未给出有效结构化裁决/);
    assert.match(legacyLocalized, /\[审核事实\] 审核轮次：1/);
    assert.ok(!/HARNESS FACT SUMMARY|Final Verdict|skipped —|\[audit facts\]|task\.state =/.test(legacyLocalized),
      `旧英文报告的显示翻译不完整：${legacyLocalized}`);

    const liveTexts = snaps.map((s) => s.live).filter(Boolean);
    assert.ok(liveTexts.some((t) => /开发者/.test(t) && /正在执行工具|write_file/.test(t)),
      `应出现开发者执行工具的实时状态：${liveTexts.join(' | ')}`);
    assert.ok(liveTexts.some((t) => /审核者/.test(t)),
      `应出现审核者阶段状态：${liveTexts.join(' | ')}`);
    assert.ok(liveTexts.some((t) => /正在生成内容|正在思考|等待模型响应/.test(t)),
      `应出现思考/生成/等待模型状态：${liveTexts.join(' | ')}`);
    assert.ok(liveTexts.every((t) => !/\bStep \d+\b/.test(t)), `中文界面实时状态不应显示英文 Step：${liveTexts.join(' | ')}`);
    assert.ok(liveTexts.some((t) => /第 \d+ 步/.test(t)), `中文界面实时状态应显示中文步数：${liveTexts.join(' | ')}`);

    const steps = [...new Set(snaps.map((s) => s.step).filter((v) => /1\s*步/.test(v)))];
    assert.ok(steps.length > 0, `底部步数应更新为 1 步：${snaps.map((s) => s.step).join(',')}`);
    const tools = [...new Set(snaps.map((s) => s.tool))];
    assert.ok(tools.some((v) => /工具 1\/1/.test(v)), `底部工具统计应更新为 1/1：${tools.join(' | ')}`);
    const reqNums = tools.map((v) => Number((v.match(/请求 (\d+)/) || [])[1] || 0));
    assert.ok(tools.every((v) => !/\breq\b/.test(v || '')), `中文界面底部统计不应显示英文 req：${tools.join(' | ')}`);
    assert.ok(Math.max(...reqNums) >= 2, `底部请求数应随真实 model.request 增长：${tools.join(' | ')}`);
    const liveToolSnaps = snaps.map((s) => s.tool).filter(Boolean);
    assert.ok(liveToolSnaps.some((v) => /请求 \d+/.test(v)), `底部工具统计应显示中文请求数：${liveToolSnaps.join(' | ')}`);
    const durs = [...new Set(snaps.map((s) => s.dur).filter((v) => v && v !== '—'))];
    assert.ok(durs.length >= 2, `底部耗时应持续跳动而非静止：${durs.join(',')}`);
    assert.ok(snaps.some((s) => s.detailState === '运行中' && s.detailStep === '1'),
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

test('普通聊天：中文界面请求携带 language=zh，系统提示要求中文回复', async () => {
  const srv = await startMockModel([{ text: '中文回答示例' }]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix-chat-zh-'));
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
  try {
    const created = await (await fetch(`${gui.base}/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    const resp = await fetch(`${gui.base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: created.id, message: '你好', language: 'zh' }),
    });
    assert.equal(resp.status, 200);
    const text = await resp.text();
    assert.match(text, /中文回答示例/);
    const sys = String(srv.requests?.[0]?.body?.messages?.[0]?.content || '');
    assert.match(sys, /Simplified Chinese/, '普通聊天系统提示应包含中文回复语言约束');
    assert.match(sys, /Response language:/);
  } finally {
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
