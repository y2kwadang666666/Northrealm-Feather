// Benchmark: A/B comparison of agent configurations under controlled conditions.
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
  const { resolveModelConfig, probeModels } = await import('../runtime/model-config.mjs');
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) return { ok: false, error: mc.hint };
  const r = await probeModels(mc.baseURL, 4000);
  return { ok: r.ok, ids: r.ids, base: mc.baseURL, model: mc.model };
}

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
const goalS = `依次读取 m1.txt 和 m2.txt 这两个文件，告诉我每个文件的 KEY 值。`;
const goalL = `依次读取 m1.txt 到 m8.txt 这八个文件，分别记录每个文件的 KEY 值，然后比较它们的差异并汇总，最后按顺序完整列出全部八个 KEY（K1000…K8000）。必须全部八个。`;
const countHits = (stdout, n) => Array.from({ length: n }, (_, i) => i + 1).filter((i) => stdout.includes(`K${i}000`)).length;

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
  log('北境灵羽 · 按需分层（E）对照基准 — A 基线 vs E 按需，各重复 3 次');
  const ma = await modelAvailable();
  if (!ma.ok) {
    log(`模型服务不可达（${ma.error ?? ma.base}）——全部标记 BLOCKED`);
    for (const g of Object.keys(GROUPS)) for (const s of Object.keys(SIZES)) record(`${g}-${s}`, `${g}组/${s}档`, 'BLOCKED', '模型不可达');
    flush(); return;
  }
  const env = { FEATHER_BASE: ma.base, FEATHER_MODEL: ma.model || ma.ids[0] };
  log(`模型: ${ma.base} · ${env.FEATHER_MODEL}`);

  const agg = {};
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
        if (res.m.subtaskSessions > 0) agg[key].delegate = 1;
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
  const out = path.join(repoRoot, 'docs', 'audits', 'BENCHMARK-E.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), summary, results }, null, 2), 'utf8');
  log(`\n机器可读结果: ${out}`);
  process.exitCode = results.some((r) => r.status === 'FAIL') ? 1 : 0;
}

main().catch((e) => { process.stderr.write(`基准脚本异常: ${e?.stack ?? e}\n`); process.exit(1); });
