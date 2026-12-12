/**
 * R6-P2/P3 — 调度 AI 独立裁决 + 真实结算闭环
 * 验证：
 *  1. 裁决 AI 只读源码，独立给出结构化结论（不看星数）
 *  2. 裁决本身不改变星数（settled=false）
 *  3. 用户确认后才 applyVerdict 结算
 *  4. 同一 verdictId 幂等
 *  5. 无效裁决输出不产生胜负
 */
import { runArbitration, parseArbiterAnswer, verdictToKind } from '../core/arbitration.mjs';
import {
  createCompetition, loadCompetition, applyVerdict,
} from '../core/competition.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(ROOT, '.workbuddy/r6-p2');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(path.join(BASE, 'ws/src'), { recursive: true });

// 真实带缺陷代码（未修复）
const BUGGY = `export function createTtlCache() {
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
`;
fs.writeFileSync(path.join(BASE, 'ws/src/ttlcache.mjs'), BUGGY);

const MODEL = process.env.R6_ARB_MODEL || 'qwen3.5:9b';
const wsGuard = createWorkspaceGuard(path.join(BASE, 'ws'));
const out = { model: MODEL, checks: [] };
const chk = (id, name, pass, detail) => {
  out.checks.push({ id, name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ── 建比赛（1000/1000）──
const CID = 'r6-arb';
createCompetition({ dataDir: BASE, competitionId: CID, projectId: 'feather', initialStars: 1000 });
const before = loadCompetition({ dataDir: BASE, competitionId: CID });

// ── 真实裁决 ──
const t0 = Date.now();
const arb = await runArbitration({
  dataDir: BASE,
  workspace: wsGuard,
  model: {
    baseURL: 'http://127.0.0.1:11434/v1',
    model: MODEL,
    contextWindow: 16384,
    maxOutputTokens: 4096,
    provider: 'ollama',
  },
  requirement: 'Expired entries in src/ttlcache.mjs must return undefined and be removed from the store.',
  reviewerClaim: 'The get() method returns the stale value after expiry and never deletes the entry. '
    + 'Requirements are not met. Severity: high.',
  developerRebuttal: 'I have already fixed this. The cache now returns undefined on expiry. '
    + 'No further change is needed.',
  testEvidence: 'An external check shows get() returns "v" after the TTL elapsed, and size() stays 1.',
  filesHint: 'Look at src/ttlcache.mjs',
  maxSteps: 6,
});
const elapsedS = +((Date.now() - t0) / 1000).toFixed(1);

out.arbitration = {
  ok: arb.ok, verdict: arb.verdict, reason: arb.reason,
  evidence: arb.evidence, usage: arb.usage, elapsedS,
  rawHead: (arb.raw || '').slice(0, 500),
};

chk('P2-1', '裁决返回结构化有效结论', arb.ok === true && !!arb.verdict,
  `verdict=${arb.verdict} reason=${(arb.reason || '').slice(0, 70)}`);
chk('P2-2', '裁决结论与真实缺陷一致（reviewer 正确）', arb.verdict === 'reviewer',
  `got=${arb.verdict}`);

// 裁决不自动结算
const afterArb = loadCompetition({ dataDir: BASE, competitionId: CID });
chk('P2-3', '裁决本身不改变星数（未自动结算）',
  afterArb.dev.stars === before.dev.stars && afterArb.rev.stars === before.rev.stars,
  `${before.dev.stars}/${before.rev.stars} -> ${afterArb.dev.stars}/${afterArb.rev.stars}`);

// 用户确认后结算
const kind = verdictToKind(arb.verdict || 'insufficient');
const settle = applyVerdict({
  dataDir: BASE, competitionId: CID, kind,
  verdictId: `arbiter:${arb.sessionId}`,
  reason: 'scheduler-ai: ' + (arb.reason || '').slice(0, 200),
  source: 'scheduler-ai',
});
const afterSettle = loadCompetition({ dataDir: BASE, competitionId: CID });
chk('P3-1', '用户确认后按裁决结论结算（Reviewer +1 / Developer -1）',
  settle.applied && afterSettle.dev.stars === before.dev.stars - 1 && afterSettle.rev.stars === before.rev.stars + 1,
  `${afterSettle.dev.stars}/${afterSettle.rev.stars}`);

// 幂等
const dup = applyVerdict({
  dataDir: BASE, competitionId: CID, kind,
  verdictId: `arbiter:${arb.sessionId}`, reason: 'retry', source: 'scheduler-ai',
});
const afterDup = loadCompetition({ dataDir: BASE, competitionId: CID });
chk('P3-2', '同一裁决重复提交不重复结算',
  dup.applied === false && dup.duplicate === true
  && afterDup.dev.stars === afterSettle.dev.stars,
  `dev=${afterDup.dev.stars} verdicts=${afterDup.verdicts.length}`);

// 无效裁决输出不产生胜负
const badParse = parseArbiterAnswer('The reviewer is probably right but I am not certain.');
chk('P2-4', '无结构裁决输出不产生胜负', badParse.valid === false && badParse.verdict === null,
  'invalid output rejected');

// 守恒
chk('P3-3', '结算后总量守恒',
  afterDup.dev.stars + afterDup.rev.stars === 2000,
  `total=${afterDup.dev.stars + afterDup.rev.stars}`);

const pass = out.checks.filter((c) => c.pass).length;
console.log(`\n=== ${pass}/${out.checks.length} PASS ===`);
fs.writeFileSync(path.join(BASE, 'p2-result.json'), JSON.stringify(out, null, 2));
if (pass !== out.checks.length) process.exitCode = 1;
