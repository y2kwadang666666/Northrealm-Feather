// Script: verify-layering.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(repoRoot, 'cli', 'main.mjs');
const NODE = process.execPath;
const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  console.log(`${status === 'PASS' ? '✅' : status === 'FAIL' ? '❌' : status === '⬜' ? '⬜' : '⛔'} ${id} ${name} — ${status}\n   ${detail}`);
}
function tmp(t) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-verify-${t}-`)); }
function runCli(args, { cwd, env = {}, timeoutMs = 180000 } = {}) {
  return new Promise((resolve) => {
    const c = spawn(NODE, [CLI, ...args], { cwd: cwd ?? repoRoot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    const t = setTimeout(() => c.kill('SIGKILL'), timeoutMs);
    c.stdout.on('data', (b) => out += b);
    c.stderr.on('data', (b) => err += b);
    c.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
}
function sessionsOf(dataDir) {
  const sdir = path.join(dataDir, 'sessions'); const out = [];
  if (!fs.existsSync(sdir)) return out;
  for (const id of fs.readdirSync(sdir)) {
    const f = path.join(sdir, id, 'events.jsonl');
    if (!fs.existsSync(f)) continue;
    const events = fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    out.push({ id, events });
  }
  return out.sort((a, b) => (a.events[0]?.ts ?? '').localeCompare(b.events[0]?.ts ?? ''));
}

async function main() {
  const { resolveModelConfig, probeModels } = await import('../runtime/model-config.mjs');
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) {
    for (const id of ['L1', 'L2', 'L3']) record(id, '任务分层', 'BLOCKED', mc.hint);
    return;
  }
  const m = await probeModels(mc.baseURL);
  const ok = m.ok && m.ids.length > 0;
  const env = ok ? { FEATHER_BASE: mc.baseURL, FEATHER_MODEL: mc.model || m.ids[0] } : {};
  console.log(`模型在线=${ok}（${mc.baseURL}）\n`);
  if (!ok) { for (const id of ['L1', 'L2', 'L3']) record(id, '任务分层', 'BLOCKED', `模型不可达：${m.error || '无模型'}`); return; }

  {
    const ws = tmp('L1'); const dd = tmp('L1-data');
    fs.writeFileSync(path.join(ws, 'src.js'), 'export function add(a,b){return a+b;}\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'README.md'), '# 项目\n', 'utf8');
    const goal = `把下面的工作拆成两个子任务分别执行：\n` +
      `子任务1：只读取 src.js，报告它导出了什么函数；\n` +
      `子任务2：只读取 README.md，报告文件里写了什么。\n` +
      `完成后汇总两个子任务的结果。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '10'], { env });
    const sessions = sessionsOf(dd);
    const delegateCalls = [];
    for (const s of sessions) for (const e of s.events) if (e.type === 'tool.call' && e.data?.name === 'delegate_task') delegateCalls.push({ session: s.id, ts: e.ts });
    const usedDelegation = delegateCalls.length >= 1;
    const completedSessions = sessions.filter((s) => s.events.some((e) => e.type === 'task.state' && e.data?.to === 'COMPLETED'));
    const multiSession = sessions.length >= 2;
    const okL1 = usedDelegation && multiSession && completedSessions.length >= 2;
    record('L1', '显式委派（用户要求拆分 → 模型调用 delegate_task，子任务独立 session 完成）', okL1 ? 'PASS' : 'PARTIAL',
      `delegate_task 调用=${delegateCalls.length}；session 数=${sessions.length}；COMPLETED session=${completedSessions.length}；exit=${r.code}`);
  }

  {
    const ws = tmp('L2'); const dd = tmp('L2-data');
    fs.writeFileSync(path.join(ws, 'math.js'), 'export function add(a, b) { return a + b; }\nexport function sub(a, b) { return a - b; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'string.js'), 'export function upper(s) { return s.toUpperCase(); }\nexport function reverse(s) { return s.split("").reverse().join(""); }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'data.json'), JSON.stringify([{ id: 1 }, { id: 2 }, { id: 3 }]), 'utf8');
    const goal = `审查当前目录下的 math.js 和 string.js，为每个文件里的每个函数写一行中文说明，最后汇总成一份简短报告（列出函数名+作用）。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '12'], { env });
    const sessions = sessionsOf(dd);
    const delegateCalls = [];
    for (const s of sessions) for (const e of s.events) if (e.type === 'tool.call' && e.data?.name === 'delegate_task') delegateCalls.push({ session: s.id });
    const usedDelegation = delegateCalls.length >= 1;
    const mainDone = sessions.some((s) => s.events.some((e) => e.type === 'task.state' && e.data?.to === 'COMPLETED'));
    const okL2 = (usedDelegation) || mainDone;
    const verdict = usedDelegation ? '自主判断：值得拆（自发 delegate_task）'
      : mainDone ? '自主判断：不必拆（直接完成，最短路径）' : '未拆分也未完成（判断失灵）';
    record('L2', '自主分层判断（业务目标未提拆分 → 模型自主决定拆/不拆）', okL2 ? 'PASS' : 'PARTIAL',
      `${verdict}；自发 delegate_task=${delegateCalls.length}；session 数=${sessions.length}；主任务完成=${mainDone}；exit=${r.code}`);
  }

  {
    const ws = tmp('L3'); const dd = tmp('L3-data');
    fs.writeFileSync(path.join(ws, 'x.txt'), 'x'.repeat(3000), 'utf8');
    const goal = `委派一个子任务：读取 x.txt 并统计字符数。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '8'], { env });
    const sessions = sessionsOf(dd);
    let parent = null, child = null;
    for (const s of sessions) {
      const hasDelegate = s.events.some((e) => e.type === 'tool.call' && e.data?.name === 'delegate_task');
      if (hasDelegate) parent = s; else child = s;
    }
    const pm = parent?.events.find((e) => e.type === 'task.metrics');
    const cm = child?.events.find((e) => e.type === 'task.metrics');
    const parentReqs = pm?.data?.requests ?? 0;
    const childReqs = cm?.data?.requests ?? 0;
    const okL3 = parent && child && pm && cm && parentReqs >= (childReqs + 1);
    record('L3', '总成本含子任务（父 metrics.requests ≥ 子任务 requests，P4.3 子任务 Token 计入）', okL3 ? 'PASS' : 'PARTIAL',
      `父 metrics.requests=${parentReqs}；子 metrics.requests=${childReqs}；父 total_tokens=${pm?.data?.total_tokens ?? '?'}；exit=${r.code}`);
  }

  console.log(`\n════ 汇总 ════`);
  const t = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  for (const [k, v] of Object.entries(t)) console.log(`  ${k}: ${v}`);
}

main().catch((e) => { console.error('异常:', e.message); process.exit(1); });
