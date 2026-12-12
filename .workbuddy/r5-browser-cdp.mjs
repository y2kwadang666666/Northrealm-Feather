/**
 * R5-P10 — 真实浏览器验收（CDP，Chrome headless）
 * T18: 最强AI 模式开关 → 状态条显示真实星数
 * T19: 点击星星 → 裁决面板 → 裁决 → 星数真实变化 → 刷新后保持
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT = path.join(ROOT, '.workbuddy/r5-shots');
fs.rmSync(SHOT, { recursive: true, force: true });
fs.mkdirSync(SHOT, { recursive: true });

const URL_BASE = process.env.R5_URL || 'http://127.0.0.1:3111';
const PORT = 9333;
const CHROME = 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe';
const PROFILE = path.join(ROOT, '.workbuddy/r5-chrome-profile');
fs.rmSync(PROFILE, { recursive: true, force: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-first-run',
  '--disable-gpu',
  '--window-size=1440,900',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
      const j = await r.json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
    } catch { /* not ready */ }
    await sleep(300);
  }
  throw new Error('chrome devtools not ready');
}

let ws; let msgId = 0; const pending = new Map();
function send(method, params = {}, sessionId) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('cdp timeout ' + method)); } }, 30000);
  });
}

const results = [];
const check = (id, name, cond, detail = '') => {
  results.push({ id, name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? '  — ' + detail : ''}`);
};

const wsUrl = await getWsUrl();
ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result);
  }
};

// 打开页面
const { targetId } = await send('Target.createTarget', { url: URL_BASE });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await sleep(2500);

const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true,
  }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result?.value;
};

const shot = async (name) => {
  try {
    const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(path.join(SHOT, name), Buffer.from(r.data, 'base64'));
  } catch { /* ignore */ }
};

// ── T18: 初始状态（未开启最强AI，状态条隐藏）──
const barHiddenInitially = await evaluate(`document.getElementById('champion-bar').hidden`);
check('T18-0', '初始状态比赛条隐藏（普通 Agent 不显示虚假竞争）', barHiddenInitially === true, `hidden=${barHiddenInitially}`);

// ── T18: 开启最强AI ──
await evaluate(`document.getElementById('btn-champion').click()`);
await sleep(2200);
const barVisible = await evaluate(`!document.getElementById('champion-bar').hidden`);
const devStars = await evaluate(`document.getElementById('champ-dev-stars').textContent`);
const revStars = await evaluate(`document.getElementById('champ-rev-stars').textContent`);
check('T18-1', '点击最强AI 开关 → 状态条显示', barVisible === true, `visible=${barVisible}`);
const num1 = (t) => Number(String(t).replace(/[^0-9]/g, ''));
check('T18-2', '状态条显示后端真实星数且总量守恒（1000+1000=2000）',
  Number.isInteger(num1(devStars)) && Number.isInteger(num1(revStars))
  && num1(devStars) + num1(revStars) === 2000,
  `${devStars} / ${revStars}`);
await shot('01-champion-on.png');

// ── T19: 点击 Developer 星星 → 裁决面板 ──
await evaluate(`document.getElementById('champ-dev').click()`);
await sleep(900);
const modalOpen = await evaluate(`!document.getElementById('champ-modal').hidden`);
const modalScore = await evaluate(`document.getElementById('champ-modal-score').textContent`);
check('T19-1', '点击 Developer 星星打开裁决面板', modalOpen === true, `open=${modalOpen}`);
check('T19-2', '面板显示当前比分与守恒总分 2000',
  /\d+/.test(modalScore) && modalScore.includes('2000'), modalScore.replace(/\s+/g, ' ').slice(0, 90));
await shot('02-verdict-panel.png');

// ── T19: 判定 Reviewer 正确 → 真实结算（断言相对变化，不依赖账本历史）──
const numOf = (txt) => Number(String(txt).replace(/[^0-9]/g, ''));
const beforeDev = numOf(await evaluate(`document.getElementById('champ-dev-stars').textContent`));
const beforeRev = numOf(await evaluate(`document.getElementById('champ-rev-stars').textContent`));
const histBefore = await evaluate(`document.querySelectorAll('#champ-hist-list .champ-hist-item').length`);

await evaluate(`
  const b = document.querySelector('.champ-btn[data-verdict="rev-found-defect"]');
  b.click();
`);
await sleep(2400);
const afterDev = numOf(await evaluate(`document.getElementById('champ-dev-stars').textContent`));
const afterRev = numOf(await evaluate(`document.getElementById('champ-rev-stars').textContent`));
const histAfter = await evaluate(`document.querySelectorAll('#champ-hist-list .champ-hist-item').length`);
check('T19-3', '判定 Reviewer 正确 → Developer -1 / Reviewer +1（后端确认值）',
  afterDev === beforeDev - 1 && afterRev === beforeRev + 1,
  `${beforeDev}/${beforeRev} -> ${afterDev}/${afterRev}, 历史 ${histBefore}->${histAfter}`);
await shot('03-after-verdict.png');

// ── T19: 刷新后比分保持（磁盘持久化）──
await send('Page.reload', {}, sessionId);
await sleep(3200);
const afterReloadDev = numOf(await evaluate(`document.getElementById('champ-dev-stars').textContent`));
const afterReloadRev = numOf(await evaluate(`document.getElementById('champ-rev-stars').textContent`));
check('T19-4', '刷新后比分与裁决结果一致（磁盘持久化）',
  afterReloadDev === afterDev && afterReloadRev === afterRev,
  `${afterReloadDev}/${afterReloadRev} vs ${afterDev}/${afterRev}`);
await shot('04-after-reload.png');

// ── T19: 人工更正 → 反向结算回原值 ──
await evaluate(`document.getElementById('champ-rev').click()`);
await sleep(900);
await evaluate(`document.getElementById('champ-correct').click()`);
await sleep(2400);
const corrDev = numOf(await evaluate(`document.getElementById('champ-dev-stars').textContent`));
const corrRev = numOf(await evaluate(`document.getElementById('champ-rev-stars').textContent`));
check('T19-5', '人工更正 → 反向结算恢复原比分且保留历史',
  corrDev === beforeDev && corrRev === beforeRev,
  `${corrDev}/${corrRev} (原 ${beforeDev}/${beforeRev})`);
await shot('05-after-correction.png');

// ── T20: 普通 Agent 原功能未受影响 ──
await evaluate(`document.getElementById('champ-close').click()`);
await sleep(400);
await evaluate(`document.getElementById('btn-champion').click()`);   // 关掉最强AI
await sleep(900);
const barHiddenAgain = await evaluate(`document.getElementById('champion-bar').hidden`);
const inputUsable = await evaluate(`!document.getElementById('chat-input').disabled`);
check('T20', '关闭最强AI 后状态条隐藏且输入框可用（普通 Agent 不受影响）',
  barHiddenAgain === true && inputUsable === true, `hidden=${barHiddenAgain} input=${inputUsable}`);
await shot('06-normal-mode.png');

const pass = results.filter((r) => r.pass).length;
console.log(`\n=== ${pass}/${results.length} PASS ===`);
fs.writeFileSync(path.join(SHOT, 'browser-result.json'), JSON.stringify({ results, pass, total: results.length }, null, 2));

try { ws.close(); } catch { /* ignore */ }
chrome.kill();
if (pass !== results.length) process.exitCode = 1;
