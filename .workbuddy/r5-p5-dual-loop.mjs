/**
 * R5-P5 / D组 — 完整双 Agent 闭环（Developer → Reviewer → Developer → 联合报告）
 * 【目的】验证：Rev 审核意见真实回传 → Dev 二次施工 → 联合报告三部分完整保留 Rev 原文。
 * 【模型】Dev = Spark-X2.6-4B:q8_0，Rev = Spark-X2.6-1.7B:q8_0
 * 【验收】独立运行 src/ttlcache.mjs 行为测试（实验前冻结口径）
 */
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const BASE = path.join(root, '.workbuddy/r5-p5');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(path.join(BASE, 'src'), { recursive: true });
fs.mkdirSync(path.join(BASE, 'test'), { recursive: true });

// 初始工程：含两个缺陷（边界 >= 缺失；过期不清理）
fs.writeFileSync(path.join(BASE, 'src/ttlcache.mjs'), `export function createTtlCache() {
  const store = new Map();
  return {
    set(key, value, ttlMs) {
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    get(key) {
      const e = store.get(key);
      if (!e) return undefined;
      if (Date.now() > e.expiresAt) return e.value;   // 两个缺陷：边界与未删除
      return e.value;
    },
    size() { return store.size; },
  };
}
`);

const BUDGET = { maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, temperature: 0, timeoutMs: 240000 };
const mkCfg = (model, role) => ({
  ...BUDGET,
  workspace: createWorkspaceGuard(BASE),
  dataDir: BASE,
  maxOutputChars: 8000,
  model: { baseURL: 'http://127.0.0.1:11434/v1', model, contextWindow: BUDGET.contextWindow, maxOutputTokens: BUDGET.maxOutputTokens, provider: 'ollama' },
  role,
});

const TASK = 'Fix the TTL cache bug in src/ttlcache.mjs: expired entries must return undefined and be removed from the store. Keep the public API unchanged.';

const t0 = Date.now();
const r = await runDualAgent({
  devGoal: TASK,
  devCtx: {},
  revCtx: {},
  devConfig: mkCfg('SparkLLM/Spark-X2.6-4B:q8_0', 'developer'),
  revConfig: mkCfg('SparkLLM/Spark-X2.6-1.7B:q8_0', 'reviewer'),
});
const elapsedS = +((Date.now() - t0) / 1000).toFixed(1);

const srcAfter = fs.readFileSync(path.join(BASE, 'src/ttlcache.mjs'), 'utf8');

// 独立验收（实验前冻结标准）
const mod = await import(pathToFileURL(path.join(BASE, 'src/ttlcache.mjs')).href);
const c = mod.createTtlCache();
c.set('k', 'v', 30);
const before = c.get('k');
await new Promise((res) => setTimeout(res, 45));
const after = c.get('k');
const sizeAfter = c.size();
const ACCEPT = before === 'v' && after === undefined && sizeAfter === 0;

const brief = (t) => ({
  state: t?.state ?? 'n/a',
  steps: t?.stepIndex ?? 0,
  stopReason: t?.stopReason ?? '',
  resultLen: typeof t?.result === 'string' ? t.result.length : 0,
  toolCount: (t?._effectiveTools ?? []).length,
  usage: t?.usage ?? null,
  stepLog: t?._stepLog ?? [],
});

const out = {
  elapsedS,
  devFirst: brief(r.devFirst),
  revResult0: brief(r.revResult0),
  devSecond: brief(r.devSecond),
  devFirstText: typeof r.devFirst?.result === 'string' ? r.devFirst.result : '',
  revText: typeof r.revResult0?.result === 'string' ? r.revResult0.result : '',
  devSecondText: typeof r.devSecond?.result === 'string' ? r.devSecond.result : '',
  finalReport: r.finalReport ?? '',
  revDelta: r.revDelta,
  _diag: r._diag,
  protocol: r.protocol,
  srcAfter,
  acceptance: { before, after: after === undefined ? null : after, sizeAfter, PASS: ACCEPT },
};

fs.writeFileSync(path.join(BASE, 'p5-result.json'), JSON.stringify(out, null, 2));

// ── 控制台摘要 ──
console.log('=== R5-P5 完整双 Agent 闭环 ===');
console.log('elapsed:', elapsedS, 's');
for (const k of ['devFirst', 'revResult0', 'devSecond']) {
  const b = out[k];
  console.log(`${k.padEnd(11)}: ${b.state} | steps ${b.steps} | tools ${b.toolCount} | text ${b.resultLen}`);
}
console.log('revDelta:', JSON.stringify(r.revDelta));
console.log('finalReport:', (r.finalReport ?? '').length, 'chars');
const p1 = (r.finalReport ?? '').includes('P1 (Developer first delivery)');
const p2 = (r.finalReport ?? '').includes('P2 (Developer correction after review)');
const p3 = (r.finalReport ?? '').includes('P3 (Reviewer original audit)');
const revIncluded = !!out.revText && (r.finalReport ?? '').includes(out.revText.slice(0, 80));
console.log('report sections P1/P2/P3:', p1, p2, p3, '| Rev原文完整附加:', revIncluded);
console.log('独立验收:', JSON.stringify(out.acceptance));
