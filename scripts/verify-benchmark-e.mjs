#!/usr/bin/env node
/**
 * 【做什么】NRF-WO-006 §P3.4 + §P10.5 按需分层（模式 E）对照基准。
 *
 * 【为什么存在】WO-006 不接受"默认全开（D）"作为最终方案：WO-005 基准显示全开在简单任务上
 *   多花 ~7–13% token 而无成功率收益。本轮实现"按需分层"（delegation=auto）：任务启动时按
 *   目标文本做一次确定性判定，简单任务不注册 delegate_task（省常驻 schema token），复杂任务
 *   才注册（保留分层能力）。本脚本用真实模型对比 A（基线）与 E（按需），回答 P3.4 的六个问题：
 *     1. 简单任务是否接近基础模式成本？（E-S vs A-S）
 *     2. 复杂任务是否保留增强能力？（E-L 是否触发 delegate_task 且完成）
 *     3. 激活成本是多少？（E 相对 A 的 token 差）
 *     4. 缓存复用是否受影响？（记录 maxContextTokens / 前缀相关）
 *     5. 任务成功率是否下降？（E vs A 成功率）
 *     6. 总执行时间是否改善？（durations 对比）
 *
 * 【对照设计（§P10.5）】A 与 E **各重复 3 次**（不是只对增强模式重复）：相同模型、相同初始
 *   文件、相同任务、相同窗口、相同采样（temperature=0 默认）、相同资源条件。记录全部结果、
 *   中位数、波动范围、成功率、总 Token、总耗时、缓存数据、实际机制触发情况。
 *
 * 【任务设计】
 *   S = 简单任务（读 2 个文件列 KEY）—— 目标短、无并列多对象 → E 判定为"不分层"
 *   L = 复杂任务（读 8 个文件，目标含"分别…并汇总"多对象信号）→ E 判定为"分层"
 *   用这两档直接对照 E 的"简单省成本 / 复杂保留能力"两个目标。
 *
 * 【独立性】指标全部从事件日志独立解析（metricsOf，与 WO-005 同口径，含子任务 token / 压缩 /
 *   淘汰 / 无进展）；模型离线 → BLOCKED（不冒充）。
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

function tmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-bmE-${tag}-`)); }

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

/** 从 data-dir 独立解析真实指标（与 WO-005 基准同口径，含子任务 token / 压缩 / 淘汰 / 无进展） */
function metricsOf(dataDir) {
  const sdir = path.join(dataDir, 'sessions');
  const out = {
    sessions: 0, modelRequests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0,
    toolCalls: 0, toolFailures: 0, subtaskSessions: 0, trimEvents: 0, compactions: 0,
    evictModes: {}, maxContextTokens: 0, ttfts: [], durations: [], childCompleted: 0, childFailed: 0, noProgress: 0,
    cachedTokens: 0,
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
          out.cachedTokens += (e.data.cached_tokens ?? 0);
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

function setupWorkspace(ws, n) {
  for (let i = 1; i <= n; i++) {
    const lines = [`FILE-${i} KEY=K${i}000`];
    for (let j = 0; j < 12; j++) lines.push(`line ${i}-${j} payload=${'z'.repeat(20)}`);
    fs.writeFileSync(path.join(ws, `m${i}.txt`), lines.join('\n'), 'utf8');
  }
}
// S 简单任务：短目标、单动作顺承 → E 判定"不分层"
const goalS = `依次读取 m1.txt 和 m2.txt 这两个文件，告诉我每个文件的 KEY 值。`;
// L 复杂任务：多对象信号（"八个文件…分别…并汇总"）→ E 判定"分层"
const goalL = `依次读取 m1.txt 到 m8.txt 这八个文件，分别记录每个文件的 KEY 值，然后比较它们的差异并汇总，最后按顺序完整列出全部八个 KEY（K1000…K8000）。必须全部八个。`;
const countHits = (stdout, n) => Array.from({ length: n }, (_, i) => i + 1).filter((i) => stdout.includes(`K${i}000`)).length;

// A = 基线（分层关 + 注意力关）；E = 按需分层（delegation=auto，注意力开）
const GROUPS = {
  A: { args: ['--no-delegation', '--no-working-set'], label: '基线(分层关+注意力关)' },
  E: { args: ['--delegation', 'auto'], label: '按需分层(auto)' },
};
const SIZES = { S: { n: 2, goal: goalS }, L: { n: 8, goal: goalL } };
const REPEATS = 3;

async function runOnce(group, size, env, runIdx) {
  const { n, goal } = SIZES[size];
  const tag = `${group}${size}-${runIdx}`;
  const ws = tmp(tag); const dataDir = tmp(`${tag}-data`);
  setupWorkspace(ws, n);
  const args = ['run', goal, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '40', '--context-window', '32768', '--max-output', '1024', ...GROUPS[group].args];
  const started = performance.now();
  const r = await runCli(args, { env, timeoutMs: 300000 });
  const wallMs = Math.round(performance.now() - started);
  const m = metricsOf(dataDir);
  const hits = countHits(r.stdout, n);
  return { r, m, hits, expected: n, ok: r.code === 0 && hits === n, wallMs };
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const spread = (a) => (a.length ? Math.max(...a) - Math.min(...a) : 0);

async function main() {
  log('北境灵羽 · NRF-WO-006 按需分层（E）对照基准 — A 基线 vs E 按需，各重复 3 次');
  const ma = await modelAvailable();
  if (!ma.ok) {
    log(`模型服务不可达（${ma.error ?? ma.base}）——全部标记 BLOCKED`);
    for (const g of Object.keys(GROUPS)) for (const s of Object.keys(SIZES)) record(`${g}-${s}`, `${g}组/${s}档`, 'BLOCKED', '模型不可达');
    flush(); return;
  }
  const env = { FEATHER_BASE: ma.base, FEATHER_MODEL: process.env.FEATHER_MODEL || ma.ids[0] };
  log(`模型: ${ma.base} · ${env.FEATHER_MODEL}`);

  const agg = {}; // key `${g}${s}` → { ok:[], tok:[], req:[], wall:[], cached:[], delegate:0/1, dur:[] }
  for (const g of Object.keys(GROUPS)) {
    for (const s of Object.keys(SIZES)) {
      const key = `${g}${s}`;
      agg[key] = { ok: [], tok: [], req: [], wall: [], cached: [], delegate: 0, dur: [], hits: [] };
      for (let i = 1; i <= REPEATS; i++) {
        const res = await runOnce(g, s, env, i);
        agg[key].ok.push(res.ok);
        agg[key].tok.push(res.m.totalTokens);
        agg[key].req.push(res.m.modelRequests);
        agg[key].wall.push(res.wallMs);
        agg[key].cached.push(res.m.cachedTokens);
        agg[key].dur.push(...res.m.durations);
        agg[key].hits.push(res.hits);
        if (res.m.subtaskSessions > 0) agg[key].delegate = 1; // E 是否真的激活了分层
        record(
          `${key}#${i}`,
          `${GROUPS[g].label}×${s}档(${SIZES[s].n}文件) 第${i}次`,
          res.ok ? 'PASS' : 'FAIL',
          `命中 ${res.hits}/${res.expected}；请求=${res.m.modelRequests} 总token=${res.m.totalTokens} 子任务=${res.m.subtaskSessions} 压缩=${res.m.compactions} 淘汰=${JSON.stringify(res.m.evictModes)} 无进展=${res.m.noProgress} 缓存token=${res.m.cachedTokens} 墙钟=${res.wallMs}ms exit=${res.r.code}`,
          res.m,
        );
      }
    }
  }

  // ── 汇总：A vs E，中位数 + 波动 + 成功率 + 缓存 ──
  log('\n──────── A 基线 vs E 按需（中位数 token / 请求 / 成功率 / 缓存）────────');
  const summary = {};
  for (const key of Object.keys(agg)) {
    const a = agg[key];
    summary[key] = {
      medTok: median(a.tok), minTok: Math.min(...a.tok), maxTok: Math.max(...a.tok), tokSpread: spread(a.tok),
      medReq: median(a.req), medWall: median(a.wall), wallSpread: spread(a.wall),
      succ: a.ok.filter(Boolean).length, n: a.ok.length,
      medCached: median(a.cached), delegate: a.delegate,
    };
    log(`${key.padEnd(3)} 总token中位=${String(summary[key].medTok).padStart(6)}(±${summary[key].tokSpread}) 请求中位=${String(summary[key].medReq).padStart(3)} 成功=${summary[key].succ}/${a.n} 缓存token中位=${summary[key].medCached} 激活分层=${summary[key].delegate ? '是' : '否'} 墙钟中位=${summary[key].medWall}ms(±${summary[key].wallSpread})`);
  }

  log('\n──────── P3.4 六问回答（E 相对 A）────────');
  for (const s of Object.keys(SIZES)) {
    const A = summary[`A${s}`], E = summary[`E${s}`];
    if (!A || !E) continue;
    const dTok = E.medTok - A.medTok;
    const dWall = E.medWall - A.medWall;
    log(`${s}档(${SIZES[s].n}文件): A中位=${A.medTok} E中位=${E.medTok}（差 ${dTok > 0 ? '+' : ''}${dTok} token，${Math.abs(dTok) / Math.max(A.medTok, 1) * 100 | 0}%）；成功率 A=${A.succ}/${A.n} E=${E.succ}/${E.n}；墙钟 A=${A.medWall}ms E=${E.medWall}ms（差 ${dWall > 0 ? '+' : ''}${dWall}ms）；E激活分层=${E.delegate ? '是' : '否'}；缓存 A=${A.medCached} E=${E.medCached}`);
  }
  flush(summary);
}

function flush(summary) {
  const tally = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  log('\n════════════ 汇总 ════════════');
  for (const [k, v] of Object.entries(tally)) log(`${k}: ${v}`);
  const out = path.join(repoRoot, 'docs', 'audits', 'NRF-WO-006-BENCHMARK-E.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), summary, results }, null, 2), 'utf8');
  log(`\n机器可读结果: ${out}`);
  process.exitCode = results.some((r) => r.status === 'FAIL') ? 1 : 0;
}

main().catch((e) => { process.stderr.write(`基准脚本异常: ${e?.stack ?? e}\n`); process.exit(1); });
