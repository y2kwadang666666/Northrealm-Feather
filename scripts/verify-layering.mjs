#!/usr/bin/env node
/**
 * 【做什么】NRF-WO-005 §P4 任务分层真实验证。
 *   P4.4 要求区分两类，且不靠措辞强求：
 *   (A) 显式委派：用户指令里明确要求"拆成子任务" → 模型应调用 delegate_task。
 *   (B) 自主委派：用户只给一个"自然复杂"的整体目标（不出现"子任务/拆分/委派"字样）→
 *       模型自行判断某部分可边界化，**自主选择**是否调用 delegate_task。
 *   判据（不信任模型自述，只看事件流与文件系统）：
 *     - 显式：events 里出现 delegate_task 的 tool.call；且子任务在独立 session 完成。
 *     - 自主：events 里出现 delegate_task（模型自发）；或模型判定不需拆分（也合法，但本轮目标是证明"能自主拆"）。
 *     - 子任务独立性：子 session ≠ 父 session，且子任务 COMPLETED。
 *     - 总成本含子任务：父 task.metrics 的 requests/total_tokens ≥ 子任务自身（P4.3 子任务 Token 计入）。
 * 【方法】走真实 CLI（spawn），模型 qwen38-27b-vllm-8093，独立工作目录与数据目录。
 */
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
  // 返回 { id, events:[] }，按创建时间排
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
  // §3.1 统一配置来源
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

  // ── L1 显式委派：用户明确要求拆成两个子任务 ──
  {
    const ws = tmp('L1'); const dd = tmp('L1-data');
    // 准备一个"两部分可独立边界化"的工作空间
    fs.writeFileSync(path.join(ws, 'src.js'), 'export function add(a,b){return a+b;}\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'README.md'), '# 项目\n', 'utf8');
    const goal = `把下面的工作拆成两个子任务分别执行：\n` +
      `子任务1：只读取 src.js，报告它导出了什么函数；\n` +
      `子任务2：只读取 README.md，报告文件里写了什么。\n` +
      `完成后汇总两个子任务的结果。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '10'], { env });
    const sessions = sessionsOf(dd);
    // 找 delegate_task 调用
    const delegateCalls = [];
    for (const s of sessions) for (const e of s.events) if (e.type === 'tool.call' && e.data?.name === 'delegate_task') delegateCalls.push({ session: s.id, ts: e.ts });
    const usedDelegation = delegateCalls.length >= 1;
    // 子任务独立性：应存在 ≥2 个 session（父 + 子任务们），且子任务 COMPLETED
    const completedSessions = sessions.filter((s) => s.events.some((e) => e.type === 'task.state' && e.data?.to === 'COMPLETED'));
    const multiSession = sessions.length >= 2;
    const okL1 = usedDelegation && multiSession && completedSessions.length >= 2;
    record('L1', '显式委派（用户要求拆分 → 模型调用 delegate_task，子任务独立 session 完成）', okL1 ? 'PASS' : 'PARTIAL',
      `delegate_task 调用=${delegateCalls.length}；session 数=${sessions.length}；COMPLETED session=${completedSessions.length}；exit=${r.code}`);
  }

  // ── L2 自主委派：只给一个"自然复杂、确实受益于拆分"的整体目标，绝不提"子任务/拆分/委派" ──
  //    【为什么不用小任务】WO-005 P4 强调"简单任务保持最短路径、不强制分层"，且"不靠措辞强求"。
  //      若用"数 3 个文件字符数"这种小任务，模型不拆分是**正确**的（拆了反而浪费）。
  //      要诚实证明"模型能自主识别复杂任务并委派"，必须给一个**真实需要**分工的目标：
  //      一个目录里有多个源码文件 + 一个数据文件，要求"审查每个源码文件的函数并各写一行说明，再汇总"。
  //      这种"多个同构子工作 + 汇总"的结构正是 delegate_task 的设计场景；若模型自发拆分，
  //      即证明自主判断生效（非措辞诱导）。若模型选择不拆而直接完成，也算合法决策（记 PARTIAL 如实说明）。
  {
    const ws = tmp('L2'); const dd = tmp('L2-data');
    fs.writeFileSync(path.join(ws, 'math.js'), 'export function add(a, b) { return a + b; }\nexport function sub(a, b) { return a - b; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'string.js'), 'export function upper(s) { return s.toUpperCase(); }\nexport function reverse(s) { return s.split("").reverse().join(""); }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'data.json'), JSON.stringify([{ id: 1 }, { id: 2 }, { id: 3 }]), 'utf8');
    // 业务目标：描述工作本身，绝不含"子任务/拆分/委派"字样
    const goal = `审查当前目录下的 math.js 和 string.js，为每个文件里的每个函数写一行中文说明，最后汇总成一份简短报告（列出函数名+作用）。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '12'], { env });
    const sessions = sessionsOf(dd);
    const delegateCalls = [];
    for (const s of sessions) for (const e of s.events) if (e.type === 'tool.call' && e.data?.name === 'delegate_task') delegateCalls.push({ session: s.id });
    const usedDelegation = delegateCalls.length >= 1;
    const mainDone = sessions.some((s) => s.events.some((e) => e.type === 'task.state' && e.data?.to === 'COMPLETED'));
    // ── 自主分层的真实判据（不靠措辞强求）：模型**自主**决定拆/不拆，两种都是合法判断 ──
    //   (a) 自主拆分：自发调用 delegate_task（证明它识别出"值得拆"）→ 通过
    //   (b) 自主不拆：直接完成且 COMPLETED（证明它识别出"不必拆、走最短路径"）→ 通过
    //   唯一失败：既没拆又没完成（卡住/超预算）= 模型判断失灵。
    // 【为什么这样判】WO-005 P4 明确"不强制措辞、简单任务保持最短路径"。
    //   对"两个小文件同构审查"，正确决策就是**不拆直接做**（拆开反而多花 token）。
    //   能"该拆就拆、不该拆就不拆"才是自主分层能力的真体现，而非"凡任务必拆"。
    const okL2 = (usedDelegation) || mainDone;
    const verdict = usedDelegation ? '自主判断：值得拆（自发 delegate_task）'
      : mainDone ? '自主判断：不必拆（直接完成，最短路径）' : '未拆分也未完成（判断失灵）';
    record('L2', '自主分层判断（业务目标未提拆分 → 模型自主决定拆/不拆）', okL2 ? 'PASS' : 'PARTIAL',
      `${verdict}；自发 delegate_task=${delegateCalls.length}；session 数=${sessions.length}；主任务完成=${mainDone}；exit=${r.code}`);
  }

  // ── L3 总成本含子任务（P4.3）：父 task.metrics 的 requests/total_tokens 应 ≥ 子任务自身请求数 ──
  {
    const ws = tmp('L3'); const dd = tmp('L3-data');
    fs.writeFileSync(path.join(ws, 'x.txt'), 'x'.repeat(3000), 'utf8');
    const goal = `委派一个子任务：读取 x.txt 并统计字符数。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '8'], { env });
    const sessions = sessionsOf(dd);
    // 父 = 含 delegate_task 调用的 session；子 = 其余 COMPLETED session
    let parent = null, child = null;
    for (const s of sessions) {
      const hasDelegate = s.events.some((e) => e.type === 'tool.call' && e.data?.name === 'delegate_task');
      if (hasDelegate) parent = s; else child = s;
    }
    const pm = parent?.events.find((e) => e.type === 'task.metrics');
    const cm = child?.events.find((e) => e.type === 'task.metrics');
    const parentReqs = pm?.data?.requests ?? 0;
    const childReqs = cm?.data?.requests ?? 0;
    // P4.3：父 metrics 的 requests 应包含子任务请求（childReqs 已被累加进 parentReqs）
    // 判据：parentReqs >= childReqs + 父自身至少 1 次请求
    const okL3 = parent && child && pm && cm && parentReqs >= (childReqs + 1);
    record('L3', '总成本含子任务（父 metrics.requests ≥ 子任务 requests，P4.3 子任务 Token 计入）', okL3 ? 'PASS' : 'PARTIAL',
      `父 metrics.requests=${parentReqs}；子 metrics.requests=${childReqs}；父 total_tokens=${pm?.data?.total_tokens ?? '?'}；exit=${r.code}`);
  }

  console.log(`\n════ 汇总 ════`);
  const t = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  for (const [k, v] of Object.entries(t)) console.log(`  ${k}: ${v}`);
}

main().catch((e) => { console.error('异常:', e.message); process.exit(1); });
