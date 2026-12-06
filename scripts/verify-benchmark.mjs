#!/usr/bin/env node
/**
 * 【做什么】NRF-WO-005 §P7 四组 A/B/C/D × S/M/L 任务规模对照基准。
 * 【为什么存在】WO-005 P7 要求：独立工作目录、关键对照重复 ≥3 次、完整成本（含子任务/摘要/重试），
 *   用真实收益决定默认策略，而不是拍脑袋。WO-004 只跑了 A/D 两端，B/C 中间组缺失（G24 PARTIAL）。
 * 【四组开关】
 *   A = 分层关 + 注意力关（--no-delegation --no-working-set）—— 最小基线
 *   B = 分层开 + 注意力关（--no-working-set）
 *   C = 分层关 + 注意力开（--no-delegation）
 *   D = 全开（默认）
 *   压缩(compaction)在本轮基准中保持开启（它是"必要时才触发"的安全网，不参与 A/B/C/D 的主对照维度，
 *   避免把"注意力开关"和"压缩开关"两个变量混在一个维度里；注意力=working-set 才是 P7 的主对照轴）。
 * 【三档任务规模】
 *   S = 小任务（读 2 个文件并汇总）—— 测"简单任务是否承受不必要的机制开销"
 *   M = 中任务（读 6 个文件并汇总）
 *   L = 大任务（读 15 个文件并汇总）—— 累计信息压力递增，测注意力控制/压缩的真实收益
 * 【重复】D 组（默认策略候选）S/M/L 各重复 3 次取均值，其余组各 1 次（关键对照重复落在默认候选上）。
 * 【独立核验】每组跑完后程序自己数 stdout 里 KEY 命中数，不信任模型自述。
 * 【输出】docs/audits/NRF-WO-005-BENCHMARK.json（机器可读）+ 控制台摘要。
 * 【不可破坏的约定】所有指标从事件日志独立解析；模型离线 → BLOCKED（不冒充）；独立核验不达标 → FAIL。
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
const log = (s = '') => process.stdout.write(`${s}\n`);

function tmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-bm-${tag}-`)); }

function runCli(args, { cwd, env = {}, timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [CLI, ...args], { cwd: cwd ?? repoRoot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (b) => { stdout += b.toString(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
  });
}

async function modelAvailable() {
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 4000);
    const base = process.env.FEATHER_BASE || 'http://127.0.0.1:8085/v1';
    const r = await fetch(`${base.replace(/\/+$/, '')}/models`, { signal: ac.signal });
    clearTimeout(t); const j = await r.json();
    return { ok: r.status === 200, ids: (j.data ?? []).map((m) => m.id), base };
  } catch (e) { return { ok: false, error: e.message }; }
}

/** 从 data-dir 独立解析真实指标（与 verify-core.mjs 同口径，含子任务 token/无进展/压缩/淘汰） */
function metricsOf(dataDir) {
  const sdir = path.join(dataDir, 'sessions');
  const out = {
    sessions: 0, modelRequests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0,
    toolCalls: 0, toolFailures: 0, subtaskSessions: 0, trimEvents: 0, compactions: 0,
    evictModes: {}, maxContextTokens: 0, ttfts: [], durations: [], childCompleted: 0, childFailed: 0, noProgress: 0,
  };
  if (!fs.existsSync(sdir)) return out;
  for (const id of fs.readdirSync(sdir)) {
    const f = path.join(sdir, id, 'events.jsonl');
    if (!fs.existsSync(f)) continue;
    out.sessions += 1;
    let subtask = false;
    for (const ln of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      let e; try { e = JSON.parse(ln); } catch { continue; }
      switch (e.type) {
        case 'model.request':
          out.modelRequests += 1;
          if (e.data.estimatedTokens) out.maxContextTokens = Math.max(out.maxContextTokens, e.data.estimatedTokens);
          break;
        case 'usage':
          out.promptTokens += e.data.prompt_tokens ?? 0;
          out.completionTokens += e.data.completion_tokens ?? 0;
          out.totalTokens += e.data.total_tokens ?? 0;
          break;
        case 'tool.call': out.toolCalls += 1; break;
        case 'tool.result': if (e.data.outcome === 'FAILED') out.toolFailures += 1; break;
        case 'context.built':
          if (e.data.trimmed) out.trimEvents += 1;
          if (e.data.budget?.evictMode) out.evictModes[e.data.budget.evictMode] = (out.evictModes[e.data.budget.evictMode] ?? 0) + 1;
          if (e.data.budget?.summaryApplied) out.compactions += 1;
          if (e.data.budget?.finalTotal) out.maxContextTokens = Math.max(out.maxContextTokens, e.data.budget.finalTotal);
          break;
        case 'model.done': if (e.data.ttftMs) out.ttfts.push(e.data.ttftMs); if (e.data.durationMs) out.durations.push(e.data.durationMs); break;
        case 'turn.no_progress': out.noProgress += 1; break;
        case 'task.created':
          if (String(e.data.task?.goal ?? '').includes('这是一个子任务')) { subtask = true; out.subtaskSessions += 1; }
          break;
        case 'task.state':
          if (e.data.to === 'COMPLETED' && subtask) out.childCompleted += 1;
          if ((e.data.to === 'FAILED' || e.data.to === 'CANCELLED') && subtask) out.childFailed += 1;
          break;
      }
    }
  }
  return out;
}

function record(id, name, status, detail, metrics, evidence) {
  results.push({ id, name, status, detail, metrics, evidence });
  const icon = { PASS: '✅', FAIL: '❌', BLOCKED: '⛔', NOT_TESTED: '⬜', PARTIAL: '⬜' }[status] ?? '?';
  log(`${icon} ${id} ${name} — ${status}`);
  if (detail) log(`     ${detail}`);
}

/** 造 N 个文件，每个含一个 KEY=KnXXX，累计信息量随 N 递增 */
function setupWorkspace(ws, n) {
  for (let i = 1; i <= n; i++) {
    const lines = [`FILE-${i} KEY=K${i}000`];
    for (let j = 0; j < 12; j++) lines.push(`line ${i}-${j} payload=${'z'.repeat(20)}`);
    fs.writeFileSync(path.join(ws, `m${i}.txt`), lines.join('\n'), 'utf8');
  }
}
const goalFor = (n) =>
  `依次读取 m1.txt 到 m${n}.txt 共 ${n} 个文件，记录每个文件的 KEY 值，最后按顺序完整列出全部 ${n} 个 KEY（K1000…K${n}000）。必须全部 ${n} 个。`;
const countHits = (stdout, n) => Array.from({ length: n }, (_, i) => i + 1).filter((i) => stdout.includes(`K${i}000`)).length;

const GROUPS = {
  A: { delegation: false, workingSet: false },
  B: { delegation: true, workingSet: false },
  C: { delegation: false, workingSet: true },
  D: { delegation: true, workingSet: true },
};
const SIZES = { S: 2, M: 6, L: 15 };

async function runOnce(group, size, env, runIdx) {
  const n = SIZES[size];
  const tag = `${group}${size}${runIdx ? `-${runIdx}` : ''}`;
  const ws = tmp(tag); const dataDir = tmp(`${tag}-data`);
  setupWorkspace(ws, n);
  const g = GROUPS[group];
  const args = ['run', goalFor(n), '--workspace', ws, '--data-dir', dataDir, '--max-steps', '40', '--context-window', '32768', '--max-output', '1024'];
  if (!g.delegation) args.push('--no-delegation');
  if (!g.workingSet) args.push('--no-working-set');
  const r = await runCli(args, { env, timeoutMs: 300000 });
  const m = metricsOf(dataDir);
  const hits = countHits(r.stdout, n);
  return { r, m, hits, expected: n, ok: r.code === 0 && hits === n };
}

async function main() {
  log('北境灵羽 · NRF-WO-005 四组 A/B/C/D × S/M/L 对照基准');
  const ma = await modelAvailable();
  if (!ma.ok) {
    log(`模型服务不可达（${ma.error ?? ma.base}）——全部标记 BLOCKED`);
    for (const g of Object.keys(GROUPS)) for (const s of Object.keys(SIZES)) record(`${g}-${s}`, `${g}组/${s}档`, 'BLOCKED', '模型不可达');
    flush(); return;
  }
  const env = { FEATHER_BASE: ma.base, FEATHER_MODEL: process.env.FEATHER_MODEL || ma.ids[0] };
  log(`模型: ${ma.base} · ${env.FEATHER_MODEL}`);

  const agg = {}; // key `${g}${s}` → { runs:[], totalTokens:[], requests:[], hits:[] }
  const runAndRecord = async (g, s, idx) => {
    const key = `${g}${s}`;
    const res = await runOnce(g, s, env, idx);
    (agg[key] ??= { runs: [], totalTokens: [], requests: [], hits: [] });
    agg[key].runs.push(res.ok);
    agg[key].totalTokens.push(res.m.totalTokens);
    agg[key].requests.push(res.m.modelRequests);
    agg[key].hits.push(res.hits);
    record(
      `${key}${idx ? `#${idx}` : ''}`,
      `${g}组（${g === 'A' ? '分层关+注意力关' : g === 'B' ? '分层开+注意力关' : g === 'C' ? '分层关+注意力开' : '全开'}）×${s}档(${SIZES[s]}文件)`,
      res.ok ? 'PASS' : 'FAIL',
      `命中 ${res.hits}/${res.expected}；请求=${res.m.modelRequests} 总token=${res.m.totalTokens} 子任务=${res.m.subtaskSessions} 压缩=${res.m.compactions} 淘汰=${JSON.stringify(res.m.evictModes)} 无进展=${res.m.noProgress} 工具调用=${res.m.toolCalls} exit=${res.r.code}`,
      res.m, null,
    );
  };

  // 完整 4×3 矩阵，每组 1 次；D 组（默认候选）额外 2 次重复 → D 每档共 3 次
  for (const g of Object.keys(GROUPS)) {
    for (const s of Object.keys(SIZES)) {
      await runAndRecord(g, s, 1);
      if (g === 'D') {
        await runAndRecord('D', s, 2);
        await runAndRecord('D', s, 3);
      }
    }
  }

  // ── 汇总：按组比较（D 取 3 次均值，A/B/C 取单次）──
  log('\n──────── 对照汇总（总token / 请求 / 成功率）────────');
  const summary = {};
  for (const key of Object.keys(agg)) {
    const a = agg[key];
    const avgTok = Math.round(a.totalTokens.reduce((x, y) => x + y, 0) / a.totalTokens.length);
    const avgReq = Math.round((a.requests.reduce((x, y) => x + y, 0) / a.requests.length) * 10) / 10;
    const succ = a.runs.filter(Boolean).length;
    summary[key] = { avgTok, avgReq, succ, n: a.runs.length, hits: a.hits };
    log(`${key.padEnd(3)} 总token均值=${String(avgTok).padStart(6)} 请求均值=${String(avgReq).padStart(4)} 成功=${succ}/${a.runs.length}`);
  }
  // 默认策略决策：D(全开) vs A(基线) 在各档的成本对比
  log('\n──────── 默认策略决策（D 全开 vs A 基线）────────');
  for (const s of Object.keys(SIZES)) {
    const A = summary[`A${s}`], D = summary[`D${s}`];
    if (!A || !D) continue;
    const d = D.avgTok - A.avgTok;
    log(`${s}档(${SIZES[s]}文件): A=${A.avgTok} → D=${D.avgTok}（差 ${d > 0 ? '+' : ''}${d} token，${Math.abs(d) / Math.max(A.avgTok, 1) * 100 | 0}%）；成功率 A=${A.succ}/${A.n} D=${D.succ}/${D.n}`);
  }
  flush(summary);
}

function flush(summary) {
  const tally = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  log('\n════════════ 汇总 ════════════');
  for (const [k, v] of Object.entries(tally)) log(`${k}: ${v}`);
  const out = path.join(repoRoot, 'docs', 'audits', 'NRF-WO-005-BENCHMARK.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), summary, results }, null, 2), 'utf8');
  log(`\n机器可读结果: ${out}`);
  process.exitCode = results.some((r) => r.status === 'FAIL') ? 1 : 0;
}

main().catch((e) => { process.stderr.write(`基准脚本异常: ${e?.stack ?? e}\n`); process.exit(1); });
