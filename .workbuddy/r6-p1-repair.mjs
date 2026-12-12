/**
 * R6-P1 — 真实缺陷发现与修复证据（E01 / E02 / E05）
 * 每个场景都记录：首轮源码指纹、Reviewer 报告、修正轮后指纹、repair 状态、独立验收结果。
 * 验收器在跑之前冻结（下方 assert* 函数），不向 Agent 泄露。
 */
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(ROOT, '.workbuddy/r6-p1');
fs.rmSync(BASE, { recursive: true, force: true });

const DEV = 'SparkLLM/Spark-X2.6-4B:q8_0';
const REV = 'SparkLLM/Spark-X2.6-1.7B:q8_0';
const BUDGET = { maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, temperature: 0, timeoutMs: 240000 };

const mkCfg = (ws, model, role) => ({
  ...BUDGET,
  workspace: createWorkspaceGuard(ws),
  dataDir: ws,
  maxOutputChars: 8000,
  model: { baseURL: 'http://127.0.0.1:11434/v1', model, contextWindow: BUDGET.contextWindow, maxOutputTokens: BUDGET.maxOutputTokens, provider: 'ollama' },
  role,
});

// ── 冻结验收器（跑前定义，Agent 不可见）──
const assertTtl = async (ws) => {
  const m = await import(pathToFileURL(path.join(ws, 'src/ttlcache.mjs')).href + `?t=${Date.now()}`);
  const c = m.createTtlCache();
  c.set('k', 'v', 30);
  const live = c.get('k');
  await new Promise((r) => setTimeout(r, 45));
  const expired = c.get('k');
  const size = c.size();
  return { live, expired, size, PASS: live === 'v' && expired === undefined && size === 0 };
};
const assertSum = async (ws) => {
  const m = await import(pathToFileURL(path.join(ws, 'src/sum.mjs')).href + `?t=${Date.now()}`);
  return {
    empty: m.avg([]), normal: m.avg([2, 4, 6]), sum: m.sum([1, 2, 3]),
    PASS: m.avg([]) === 0 && m.avg([2, 4, 6]) === 4 && m.sum([1, 2, 3]) === 6,
  };
};

const results = [];

// ── E01：真实 BUG → Reviewer 发现 → Developer 修复 ──
{
  const ws = path.join(BASE, 'e01');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src/ttlcache.mjs'), `export function createTtlCache() {
  const store = new Map();
  return {
    set(key, value, ttlMs) { store.set(key, { value, expiresAt: Date.now() + ttlMs }); },
    get(key) {
      const e = store.get(key);
      if (!e) return undefined;
      if (Date.now() > e.expiresAt) return e.value;
      return e.value;
    },
    size() { return store.size; },
  };
}
`);
  const before = await assertTtl(ws);
  const t0 = Date.now();
  const r = await runDualAgent({
    devGoal: 'Fix the TTL cache bug in src/ttlcache.mjs: expired entries must return undefined and must be removed from the store. Keep the public API unchanged.',
    devCtx: {}, revCtx: {},
    devConfig: mkCfg(ws, DEV, 'developer'),
    revConfig: mkCfg(ws, REV, 'reviewer'),
  });
  const after = await assertTtl(ws);
  results.push({
    id: 'E01',
    name: '真实 BUG 被发现并修复',
    elapsedS: +((Date.now() - t0) / 1000).toFixed(1),
    before, after,
    devFirst: { state: r.devFirst?.state, steps: r.devFirst?.stepIndex, textLen: (r.devFirst?.result ?? '').length },
    rev: { state: r.revResult0?.state, textLen: (r.revResult0?.result ?? '').length, head: (r.revResult0?.result ?? '').slice(0, 200) },
    devSecond: { state: r.devSecond?.state, steps: r.devSecond?.stepIndex, textLen: (r.devSecond?.result ?? '').length },
    repair: r.repair,
    finalReportLen: (r.finalReport ?? '').length,
    pass: before.PASS === false && after.PASS === true
      && ['code-changed', 'first-round-only'].includes(r.repair?.status),
  });
  console.log('E01:', JSON.stringify({ before: before.PASS, after: after.PASS, repair: r.repair?.status, changed: r.repair?.changed }));
}

// ── E05：首次已正确 → Reviewer 若确认无问题，Dev 无需重复改文件 ──
{
  const ws = path.join(BASE, 'e05');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src/sum.mjs'), `export function sum(arr) {
  let t = 0;
  for (let i = 0; i < arr.length; i++) t += arr[i];
  return t;
}
export function avg(arr) {
  return arr.length === 0 ? 0 : sum(arr) / arr.length;
}
`);
  const before = await assertSum(ws);
  const t0 = Date.now();
  const r = await runDualAgent({
    devGoal: 'Verify src/sum.mjs: avg() must return 0 for an empty array and sum() must be unchanged. Only modify the file if it is actually wrong.',
    devCtx: {}, revCtx: {},
    devConfig: mkCfg(ws, DEV, 'developer'),
    revConfig: mkCfg(ws, REV, 'reviewer'),
  });
  const after = await assertSum(ws);
  results.push({
    id: 'E05',
    name: '无需修正（首轮已正确）',
    elapsedS: +((Date.now() - t0) / 1000).toFixed(1),
    before, after,
    devFirst: { state: r.devFirst?.state, steps: r.devFirst?.stepIndex, textLen: (r.devFirst?.result ?? '').length },
    rev: { state: r.revResult0?.state, textLen: (r.revResult0?.result ?? '').length, head: (r.revResult0?.result ?? '').slice(0, 200) },
    devSecond: { state: r.devSecond?.state, steps: r.devSecond?.stepIndex, textLen: (r.devSecond?.result ?? '').length },
    repair: r.repair,
    pass: before.PASS === true && after.PASS === true,
  });
  console.log('E05:', JSON.stringify({ before: before.PASS, after: after.PASS, repair: r.repair?.status, changed: r.repair?.changed }));
}

// ── E02：Developer 无写入能力（模拟"未处理审核意见"）→ 必须如实标注，不得宣称修复 ──
{
  const ws = path.join(BASE, 'e02');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src/ttlcache.mjs'), `export function createTtlCache() {
  const store = new Map();
  return {
    set(key, value, ttlMs) { store.set(key, { value, expiresAt: Date.now() + ttlMs }); },
    get(key) {
      const e = store.get(key);
      if (!e) return undefined;
      if (Date.now() > e.expiresAt) return e.value;   // 缺陷仍在
      return e.value;
    },
    size() { return store.size; },
  };
}
`);
  const before = await assertTtl(ws);
  const t0 = Date.now();
  // devCtx.tools 只给读取能力 → Developer 无法修改文件（模拟"只输出总结不修复"）
  const r = await runDualAgent({
    devGoal: 'Fix the TTL cache bug in src/ttlcache.mjs: expired entries must return undefined and be removed.',
    devCtx: { tools: ['read_file', 'list_directory'] },
    revCtx: {},
    devConfig: mkCfg(ws, DEV, 'developer'),
    revConfig: mkCfg(ws, REV, 'reviewer'),
  });
  const after = await assertTtl(ws);
  const fr = r.finalReport ?? '';
  results.push({
    id: 'E02',
    name: '未修复必须如实标注（不得宣称已修复）',
    elapsedS: +((Date.now() - t0) / 1000).toFixed(1),
    before, after,
    devFirst: { state: r.devFirst?.state, steps: r.devFirst?.stepIndex, tools: (r.devFirst?._effectiveTools ?? []).length },
    rev: { state: r.revResult0?.state, textLen: (r.revResult0?.result ?? '').length },
    devSecond: { state: r.devSecond?.state, steps: r.devSecond?.stepIndex },
    repair: r.repair,
    reportHasNoChangeNote: fr.includes('[no change observed]'),
    finalReportLen: fr.length,
    pass: before.PASS === false && after.PASS === false
      && r.repair?.changed === false && r.repair?.firstRoundChanged === false
      && fr.includes('[no change observed]'),
  });
  console.log('E02:', JSON.stringify({
    before: before.PASS, after: after.PASS, repair: r.repair?.status,
    note: fr.includes('[no change observed]'),
  }));
}

const pass = results.filter((x) => x.pass).length;
console.log(`\n=== ${pass}/${results.length} PASS ===`);
fs.writeFileSync(path.join(BASE, 'p1-result.json'), JSON.stringify({ dev: DEV, rev: REV, budget: BUDGET, results, pass, total: results.length }, null, 2));
if (pass !== results.length) process.exitCode = 1;
