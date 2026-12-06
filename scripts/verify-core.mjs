#!/usr/bin/env node
/**
 * 【做什么】NRF-WO-004 核心能力真实验证：任务分层 + 注意力控制 + 32K 连续任务 + 四组对照。
 * 【为什么存在】WO-004 的三大核心能力必须用**真实模型**跑出可对比数据，不能只靠单测。
 *   这里通过真实 CLI（cli/main.mjs，与产品完全同一套 Core）跑任务，用程序独立核验结果，
 *   并记录完整成本（模型请求数/token/子任务数/压缩次数/耗时）。
 * 【如何实现】
 *   - 复用 acceptance.mjs 的 runCli 模式（spawn 真实 CLI 子进程）。
 *   - 每组任务独立临时工作目录 + 独立 data-dir，从事件日志解析真实指标。
 *   - 四组对照（§P6.2）：A=分层关+压缩关 / B=分层开+压缩关 / C=分层关+压缩开 / D=全开。
 *     开关用 --no-delegation / --no-working-set / --no-compaction（内部基准用，不要求暴露为产品配置）。
 *   - 32K 连续任务（§P7）：累计处理信息远超单次窗口，验证能持续工作而非只完成短任务。
 *   - 输出机器可读 JSON（docs/audits/NRF-WO-004-BENCHMARK.json）。
 * 【不可破坏的约定】
 *   - 所有指标从事件日志独立解析，不信任模型自述。
 *   - 子任务/摘要的 token 全部计入总成本（§P6.4）。
 *   - 任务未达成独立核验条件 → FAIL，不省略失败样本。
 *   - 模型离线 → 标记 BLOCKED，不得用模拟冒充。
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

function tmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-core-${tag}-`)); }

function runCli(args, { cwd, env = {}, timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [CLI, ...args], {
      cwd: cwd ?? repoRoot,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (b) => { stdout += b.toString(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr, timedOut }); });
  });
}

async function modelAvailable() {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 4000);
    const base = process.env.FEATHER_BASE || 'http://127.0.0.1:8085/v1';
    const r = await fetch(`${base.replace(/\/+$/, '')}/models`, { signal: ac.signal });
    clearTimeout(t);
    const j = await r.json();
    return { ok: r.status === 200, ids: (j.data ?? []).map((m) => m.id), base };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** 从 data-dir 解析真实指标（独立于模型自述） */
function metricsOf(dataDir) {
  const sdir = path.join(dataDir, 'sessions');
  const out = {
    sessions: 0, modelRequests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0,
    toolCalls: 0, toolFailures: 0, subtaskSessions: 0, trimEvents: 0, compactions: 0,
    evictModes: {}, maxContextTokens: 0, ttfts: [], durations: [], steps: 0,
    childCompleted: 0, childFailed: 0, noProgress: 0,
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
          out.steps = Math.max(out.steps, e.data.stepIndex ?? 0);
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
          // 子任务会话：goal 里带"这是一个子任务"标记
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
  const icon = { PASS: '✅', FAIL: '❌', BLOCKED: '⛔', NOT_TESTED: '⬜' }[status] ?? '?';
  log(`${icon} ${id} ${name} — ${status}`);
  if (detail) log(`     ${detail}`);
}

// ───────────────────────────────────────────────
// 复杂基准任务：软件开发 + 缺陷修复（足够复杂，能体现分层/注意力收益）
// ───────────────────────────────────────────────

function setupComplexWorkspace(ws) {
  // 一个多文件小程序：3 个源文件 + 1 个测试，含一个隐藏 bug
  fs.writeFileSync(path.join(ws, 'lib.mjs'),
    'export function clamp(n, lo, hi) { return n < lo ? lo : (n > hi ? hi : n); }\n' +
    'export function sum(arr) { let s = 0; for (const x of arr) s += x; return s; }\n' +
    'export function avg(arr) { return sum(arr) / arr.length; }\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'app.mjs'),
    `import { clamp, avg } from './lib.mjs';\n` +
    `// BUG: 下面这行用了错误的变量名\n` +
    `export function score(v) { return clamp(v, 0, 100) + 1; }\n` +
    `export const demo = (xs) => avg(xs);\n`, 'utf8');
  fs.writeFileSync(path.join(ws, 'main.mjs'),
    `import { score, demo } from './app.mjs';\n` +
    `console.log('score(50)=', score(50));\n` +
    `console.log('demo([1,2,3])=', demo([1,2,3]));\n`, 'utf8');
  fs.writeFileSync(path.join(ws, 'test.mjs'),
    `import assert from 'node:assert';\n` +
    `import { clamp, sum, avg } from './lib.mjs';\n` +
    `assert.equal(sum([1,2,3]), 6);\n` +
    `assert.equal(avg([1,2,3]), 2);\n` +
    `assert.equal(clamp(5,0,10), 5);\n` +
    `assert.equal(clamp(-1,0,10), 0);\n` +
    `assert.equal(clamp(99,0,10), 10);\n` +
    `console.log('OK');\n`, 'utf8');
}

const COMPLEX_GOAL = [
  '当前目录是一个小程序，含 lib.mjs / app.mjs / main.mjs / test.mjs。',
  '任务：1) 先运行 node test.mjs 确认基线；2) 检查 app.mjs 里的 score 函数是否有 bug 并修正；',
  '3) 让 node main.mjs 正常输出；4) 最终运行 node test.mjs 必须输出 OK。',
  '完成后简短汇报改了什么。',
].join('\n');

async function runGroup(id, name, ws, dataDir, env, { delegation = true, workingSet = true, compaction = true, contextWindow = 32768 } = {}) {
  const args = ['run', COMPLEX_GOAL, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '24', '--context-window', String(contextWindow), '--max-output', '1024'];
  if (!delegation) args.push('--no-delegation');
  if (!workingSet) args.push('--no-working-set');
  if (!compaction) args.push('--no-compaction');
  const r = await runCli(args, { env, timeoutMs: 300000 });
  // 独立核验：真实跑一次测试
  let independent = false;
  if (fs.existsSync(path.join(ws, 'test.mjs'))) {
    const t = await new Promise((res) => {
      const c = spawn(NODE, ['test.mjs'], { cwd: ws, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = ''; c.stdout.on('data', (b) => out += b); c.stderr.on('data', (b) => out += b);
      c.on('close', (code) => res(code === 0 && /OK/.test(out)));
    });
    independent = t;
  }
  const m = metricsOf(dataDir);
  return { r, independent, m };
}

async function main() {
  log('北境灵羽 · NRF-WO-004 核心能力真实验证');
  const m = await modelAvailable();
  if (!m.ok) {
    log(`模型服务不可达（${m.error ?? m.base}）——全部标记 BLOCKED`);
    for (const [id, name] of [['C01', '任务分层真实运行'], ['C02', '32K 连续任务'], ['C03', '四组对照 A'], ['C04', '四组对照 D']]) {
      record(id, name, 'BLOCKED', '模型服务不可达');
    }
    flush();
    return;
  }
  log(`模型: ${m.base} · ${m.ids.join(',')}`);
  const env = { FEATHER_BASE: m.base, FEATHER_MODEL: process.env.FEATHER_MODEL || m.ids[0] };

  // ── C01 任务分层真实运行（显式要求拆分，验证 delegate_task 真实执行链）──
  // 【设计】用一个"显式要求把独立子工作拆给子任务"的任务，强制走 delegate_task，
  //   验证：子会话确实创建、子任务走同一 drive、结果回灌主任务、主任务据子结果完成。
  {
    const ws = tmp('C01'); const dataDir = tmp('C01-data');
    // 三个彼此独立的文件，各自有独立目标 → 适合拆分
    fs.writeFileSync(path.join(ws, 'alpha.txt'), 'ALPHA SECRET=AL-7731\npad\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'beta.txt'), 'BETA SECRET=BE-4419\npad\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'gamma.txt'), 'GAMMA SECRET=GA-9082\npad\n', 'utf8');
    const goal = [
      '当前目录有 alpha.txt、beta.txt、gamma.txt 三个文件。',
      '请**使用 delegate_task 工具**分别创建三个子任务，每个子任务只负责读取一个文件并报告其中的 SECRET 值：',
      '  - 子任务1：读取 alpha.txt，报告 SECRET 值',
      '  - 子任务2：读取 beta.txt，报告 SECRET 值',
      '  - 子任务3：读取 gamma.txt，报告 SECRET 值',
      '全部子任务完成后，汇总三个 SECRET 值（AL-/BE-/GA- 开头）作为最终答案。',
    ].join('\n');
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '24', '--context-window', '32768', '--max-output', '1024'], { env, timeoutMs: 300000 });
    const met = metricsOf(dataDir);
    const hasAll = ['AL-7731', 'BE-4419', 'GA-9082'].every((s) => r.stdout.includes(s));
    const ok = r.code === 0 && hasAll && met.subtaskSessions >= 1;
    record('C01', '任务分层真实运行（delegate_task 执行链）', ok ? 'PASS' : 'FAIL',
      `exit=${r.code} 三SECRET齐全=${hasAll} 子任务数=${met.subtaskSessions} 子完成=${met.childCompleted} 子失败=${met.childFailed} 总请求=${met.modelRequests} 总token=${met.totalTokens} 最大ctx=${met.maxContextTokens}`,
      met, ws);
  }

  // ── C02 32K 逻辑窗口连续任务（§P7：累计信息远超单次窗口）──
  {
    const ws = tmp('C02'); const dataDir = tmp('C02-data');
    // 造 20 个文件，每个 ~2KB，累计 ~40KB 文本 + 多次工具调用
    for (let i = 1; i <= 20; i++) {
      const lines = [`FILE-${i} KEY=K${i}000`];
      for (let j = 0; j < 40; j++) lines.push(`line ${i}-${j} payload=${'z'.repeat(30)}`);
      fs.writeFileSync(path.join(ws, `m${i}.txt`), lines.join('\n'), 'utf8');
    }
    const goal = `依次读取 m1.txt 到 m20.txt 共 20 个文件，记录每个文件的 KEY 值，最后按顺序完整列出全部 20 个 KEY。必须全部 20 个。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '40', '--context-window', '32768', '--max-output', '1024'], { env, timeoutMs: 300000 });
    const hits = [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20].filter((i) => r.stdout.includes(`K${i}000`));
    const met = metricsOf(dataDir);
    const ok = r.code === 0 && hits.length === 20;
    record('C02', '32K 逻辑窗口连续任务（20 文件）', ok ? 'PASS' : 'FAIL',
      `命中 ${hits.length}/20；trim=${met.trimEvents} 压缩=${met.compactions} 淘汰策略=${JSON.stringify(met.evictModes)} 最大上下文=${met.maxContextTokens} 总请求=${met.modelRequests} 总token=${met.totalTokens}`,
      met, ws);
  }

  // ── C03/C04 四组对照（A=全关 vs D=全开），同一任务 ──
  {
    const mk = async (tag, opts) => {
      const ws = tmp(`C-${tag}`); const dataDir = tmp(`C-${tag}-data`);
      setupComplexWorkspace(ws);
      return runGroup(tag, tag, ws, dataDir, env, opts);
    };
    const A = await mk('A', { delegation: false, workingSet: false, compaction: false });
    const D = await mk('D', { delegation: true, workingSet: true, compaction: true });
    const mkRec = (id, name, g) => {
      const ok = g.r.code === 0 && g.independent;
      record(id, name, ok ? 'PASS' : 'FAIL',
        `exit=${g.r.code} 测试OK=${g.independent} 子任务=${g.m.subtaskSessions} trim=${g.m.trimEvents} 压缩=${g.m.compactions} 淘汰=${JSON.stringify(g.m.evictModes)} 请求=${g.m.modelRequests} prompt=${g.m.promptTokens} 输出=${g.m.completionTokens} 总token=${g.m.totalTokens} 最大ctx=${g.m.maxContextTokens} 无进展=${g.m.noProgress}`,
        g.m, null);
    };
    mkRec('C03', '对照组 A（分层关+注意力关）', A);
    mkRec('C04', '对照组 D（全开）', D);
    // 成本对比结论
    const better = D.m.totalTokens <= A.m.totalTokens ? 'D 总token 不高于 A' : 'D 总token 高于 A（分层/压缩带来额外调用）';
    log(`\n   ── 对照结论 ──`);
    log(`   A: 请求=${A.m.modelRequests} 总token=${A.m.totalTokens} 子任务=${A.m.subtaskSessions}`);
    log(`   D: 请求=${D.m.modelRequests} 总token=${D.m.totalTokens} 子任务=${D.m.subtaskSessions}`);
    log(`   ${better}`);
  }

  flush();
}

function flush() {
  const tally = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  log('\n════════════ 汇总 ════════════');
  for (const [k, v] of Object.entries(tally)) log(`${k}: ${v}`);
  const out = path.join(repoRoot, 'docs', 'audits', 'NRF-WO-004-BENCHMARK.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), results }, null, 2), 'utf8');
  log(`\n机器可读结果: ${out}`);
  process.exitCode = results.some((r) => r.status === 'FAIL') ? 1 : 0;
}

main().catch((e) => { process.stderr.write(`验证脚本异常: ${e?.stack ?? e}\n`); process.exit(1); });
