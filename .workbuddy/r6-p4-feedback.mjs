/**
 * R6-P4 — 跨轮次游戏反馈真实注入
 * Round1: 1000/1000 + intro，跑双 Agent；结算 rev-found-defect → 999/1001
 * Round2: 用 competitionFeedback 注入，跑双 Agent；验证双方第一个请求都含新比分与原因
 * Round3: 反向结算 → 反馈更新，验证不再是旧比分
 */
import { runDualAgent } from '../core/task.mjs';
import {
  createCompetition, loadCompetition, applyVerdict, championIntro, competitionFeedback,
} from '../core/competition.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(ROOT, '.workbuddy/r6-p4');
fs.rmSync(BASE, { recursive: true, force: true });

const DEV = 'SparkLLM/Spark-X2.6-4B:q8_0';
const REV = 'SparkLLM/Spark-X2.6-1.7B:q8_0';
const BUDGET = { maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, temperature: 0, timeoutMs: 240000 };
const mkCfg = (ws, model, role) => ({
  ...BUDGET,
  workspace: createWorkspaceGuard(ws),
  dataDir: ws,
  maxOutputChars: 8000,
  model: { baseURL: 'http://127.0.0.1:11434/v1', model, contextWindow: BUDGET.contextWindow, maxOutputTokens: BUDGET.maxOutputTokens, provider: 'ollama' },
  role,
});
const mkWs = (name, buggy) => {
  const ws = path.join(BASE, name);
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src/mod.mjs'), buggy
    ? 'export function clamp01(v) { return v > 1 ? 1 : v; }\n'   // 缺下界
    : 'export function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }\n');
  return ws;
};

const out = { checks: [] };
const chk = (id, name, pass, detail) => {
  out.checks.push({ id, name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? '  — ' + detail : ''}`);
};

const CID = 'r6-fb';
createCompetition({
  dataDir: BASE, competitionId: CID, projectId: 'feather', initialStars: 1000,
  devModel: DEV, revModel: REV,
});

// ── Round 1：1000/1000 + intro ──
const ws1 = mkWs('r1', true);
const c1 = loadCompetition({ dataDir: BASE, competitionId: CID });
const r1 = await runDualAgent({
  devGoal: 'Fix src/mod.mjs: clamp01 must clamp below 0 as well as above 1.',
  devCtx: {}, revCtx: {},
  devConfig: mkCfg(ws1, DEV, 'developer'),
  revConfig: mkCfg(ws1, REV, 'reviewer'),
  champion: {
    devIntro: championIntro({ role: 'developer', devStars: c1.dev.stars, revStars: c1.rev.stars }),
    revIntro: championIntro({ role: 'reviewer', devStars: c1.dev.stars, revStars: c1.rev.stars }),
  },
});
const r1DevMsg = (r1.devFirst?._session?.messages ?? []).find((m) => m.role === 'user')?.content ?? '';
chk('P4-1', 'Round1 双方收到含 1000/1000 的游戏介绍',
  r1DevMsg.includes('1000') && (r1.revResult0?.goal ?? '').includes('1000'),
  `dev首条含1000=${r1DevMsg.includes('1000')} rev含1000=${(r1.revResult0?.goal ?? '').includes('1000')}`);
out.round1 = { devFirst: r1.devFirst?.state, rev: r1.revResult0?.state, devSecond: r1.devSecond?.state, repair: r1.repair?.status };

// 结算：Reviewer 发现真实缺陷
const settle1 = applyVerdict({
  dataDir: BASE, competitionId: CID, kind: 'rev-found-defect',
  verdictId: 'P4-D1', reason: 'clamp01 missing lower bound; verified by test',
  source: 'objective-evidence',
});
const c2 = loadCompetition({ dataDir: BASE, competitionId: CID });
chk('P4-2', '结算后 999/1001', c2.dev.stars === 999 && c2.rev.stars === 1001,
  `${c2.dev.stars}/${c2.rev.stars}`);

// ── Round 2：注入真实反馈 ──
const devFb = competitionFeedback(c2, { role: 'developer' });
const revFb = competitionFeedback(c2, { role: 'reviewer' });
const ws2 = mkWs('r2', false);
const r2 = await runDualAgent({
  devGoal: 'Review src/mod.mjs and confirm clamp01 handles both bounds correctly.',
  devCtx: {}, revCtx: {},
  devConfig: mkCfg(ws2, DEV, 'developer'),
  revConfig: mkCfg(ws2, REV, 'reviewer'),
  champion: { devFeedback: devFb, revFeedback: revFb },
});
const r2DevMsg = (r2.devFirst?._session?.messages ?? []).find((m) => m.role === 'user')?.content ?? '';
const r2RevGoal = r2.revResult0?.goal ?? '';
const devGotNewScore = r2DevMsg.includes('999') && r2DevMsg.includes('1001');
const revGotNewScore = r2RevGoal.includes('999') && r2RevGoal.includes('1001');
chk('P4-3', 'Round2 Developer 收到新比分 999/1001 与原因',
  devGotNewScore && /上一轮|上一场|last round|previous/i.test(r2DevMsg),
  `score=${devGotNewScore}`);
chk('P4-4', 'Round2 Reviewer 收到新比分 999/1001',
  revGotNewScore, `score=${revGotNewScore}`);
chk('P4-5', 'Round2 不再注入初始化的 1000/1000',
  !r2DevMsg.includes('1000 颗星，你的审核搭档拥有 1000'), 'no stale init text');
out.round2 = {
  devGotNewScore, revGotNewScore,
  devFeedbackHead: devFb.split('\n')[1]?.slice(0, 90),
  devMsgHead: r2DevMsg.slice(0, 160),
};

// ── Round 3：反向结算 → 反馈更新 ──
applyVerdict({
  dataDir: BASE, competitionId: CID, kind: 'rev-false-accusation',
  verdictId: 'P4-F1', reason: 'user: original implementation was correct',
});
const c3 = loadCompetition({ dataDir: BASE, competitionId: CID });
const fb3 = competitionFeedback(c3, { role: 'developer' });
chk('P4-6', 'Round3 结算后比分回到 1000/1000', c3.dev.stars === 1000 && c3.rev.stars === 1000,
  `${c3.dev.stars}/${c3.rev.stars}`);
chk('P4-7', 'Round3 反馈文本同步为新比分（不是旧值）',
  fb3.includes('1000') && !fb3.includes('999'), fb3.split('\n')[1]?.slice(0, 90));
out.round3 = { stars: `${c3.dev.stars}/${c3.rev.stars}`, feedback: fb3 };

const pass = out.checks.filter((c) => c.pass).length;
console.log(`\n=== ${pass}/${out.checks.length} PASS ===`);
fs.writeFileSync(path.join(BASE, 'p4-result.json'), JSON.stringify(out, null, 2));
if (pass !== out.checks.length) process.exitCode = 1;
