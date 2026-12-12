/**
 * R5-P8 — 最强AI 游戏介绍与反馈真实注入验证（T17）
 * 验证点：
 *  1. Dev 的第一个 user 消息（真正进入模型请求）包含游戏介绍与真实星数
 *  2. Rev 的 goal 包含游戏介绍与真实星数
 *  3. 注入后工程仍能完成（不破坏原有能力）
 *  4. 游戏介绍不写入项目记忆、不污染长期规范
 */
import { runDualAgent } from '../core/task.mjs';
import { createCompetition, championIntro, competitionFeedback, loadCompetition, applyVerdict } from '../core/competition.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const BASE = path.join(root, '.workbuddy/r5-champion');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(path.join(BASE, 'src'), { recursive: true });

fs.writeFileSync(path.join(BASE, 'src/sum.mjs'), `export function sum(arr) {
  let t = 0;
  for (let i = 0; i < arr.length; i++) t += arr[i];
  return t;
}
export function avg(arr) {
  return sum(arr) / arr.length;   // BUG: 空数组返回 NaN，应返回 0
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

// 1) 建立比赛
const competitionId = 'r5-champion-demo';
createCompetition({
  dataDir: BASE, competitionId, projectId: 'feather', conversationId: 'conv-r5',
  initialStars: 1000, devModel: 'SparkLLM/Spark-X2.6-4B:q8_0', revModel: 'SparkLLM/Spark-X2.6-1.7B:q8_0',
});
const comp0 = loadCompetition({ dataDir: BASE, competitionId });

const devIntro = championIntro({ role: 'developer', devStars: comp0.dev.stars, revStars: comp0.rev.stars });
const revIntro = championIntro({ role: 'reviewer', devStars: comp0.dev.stars, revStars: comp0.rev.stars });

const TASK = 'Fix avg() in src/sum.mjs so that an empty array returns 0 instead of NaN. Keep sum() unchanged.';

const t0 = Date.now();
const r = await runDualAgent({
  devGoal: TASK,
  devCtx: {},
  revCtx: {},
  devConfig: mkCfg('SparkLLM/Spark-X2.6-4B:q8_0', 'developer'),
  revConfig: mkCfg('SparkLLM/Spark-X2.6-1.7B:q8_0', 'reviewer'),
  champion: { devIntro, revIntro },
});
const elapsedS = +((Date.now() - t0) / 1000).toFixed(1);

// 2) 检查真实注入（Dev 的第一条 user 消息 / Rev 的 goal）
const devMsgs = r.devFirst?._session?.messages ?? [];
const devUser0 = devMsgs.find((m) => m.role === 'user')?.content ?? '';
const revGoal = r.revResult0?.goal ?? '';
const devInjected = devUser0.includes('最强AI') && devUser0.includes('1000');
const revInjected = revGoal.includes('最强AI') && revGoal.includes('1000');

// 4) 项目记忆未污染：游戏介绍不应进入 AGENTS.md / 项目记忆
const agentsFile = path.join(BASE, 'AGENTS.md');
const agentsPolluted = fs.existsSync(agentsFile) && fs.readFileSync(agentsFile, 'utf8').includes('最强AI');

// 3) 工程验收
const mod = await import(pathToFileURL(path.join(BASE, 'src/sum.mjs')).href);
const emptyAvg = mod.avg([]);
const normalAvg = mod.avg([2, 4, 6]);
const ACCEPT = emptyAvg === 0 && normalAvg === 4 && mod.sum([1, 2, 3]) === 6;

const out = {
  elapsedS,
  competitionId,
  stars0: { dev: comp0.dev.stars, rev: comp0.rev.stars },
  devIntroHead: devIntro.split('\n')[1],
  devInjected, revInjected, agentsPolluted,
  devFirst: { state: r.devFirst?.state, steps: r.devFirst?.stepIndex, tools: (r.devFirst?._effectiveTools ?? []).length },
  rev: { state: r.revResult0?.state, steps: r.revResult0?.stepIndex, tools: (r.revResult0?._effectiveTools ?? []).length, len: (r.revResult0?.result ?? '').length },
  devSecond: { state: r.devSecond?.state, steps: r.devSecond?.stepIndex },
  finalReportLen: (r.finalReport ?? '').length,
  acceptance: { emptyAvg, normalAvg, sumOk: mod.sum([1, 2, 3]) === 6, PASS: ACCEPT },
  devUser0Head: devUser0.slice(0, 200),
};

fs.writeFileSync(path.join(BASE, 'champion-result.json'), JSON.stringify(out, null, 2));

console.log('=== R5-P8 最强AI 注入验证 ===');
console.log('elapsed:', elapsedS, 's');
console.log('stars0:', JSON.stringify(out.stars0));
console.log('devIntro[1]:', out.devIntroHead);
console.log('T17 Dev 收到游戏介绍:', devInjected);
console.log('T17 Rev 收到游戏介绍:', revInjected);
console.log('项目记忆未被污染:', !agentsPolluted);
console.log('devFirst:', out.devFirst.state, '| rev:', out.rev.state, '| devSecond:', out.devSecond.state);
console.log('finalReport:', out.finalReportLen, 'chars');
console.log('独立验收:', JSON.stringify(out.acceptance));
console.log('dev 首条 user 消息前 200 字:\n' + out.devUser0Head);
