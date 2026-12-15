/**
 * 竞赛反馈真实接线验证（NRF-WO-062 P05）
 *
 * 【做什么】验证最强AI的竞赛反馈（competitionFeedback）真实进入双方模型请求，
 *   且反馈来自本场比赛账本、短小、不泄漏私有推理、普通任务零注入。
 * 【为什么存在】接线前 competitionFeedback 是死代码：星数只存在于 GUI 与账本，
 *   模型完全不知道竞赛状态，因此不能称为"模型行为激励"。
 * 【边界】验证生产请求内容，不评价模型是否因激励而变强。
 * 【与谁关联】core/competition.mjs（competitionFeedback/championIntro/applyVerdict）、
 *   core/task.mjs（withChampion/runDualAgent）、gui/server.mjs 与 cli/main.mjs 的 champion 构造。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import {
  createCompetition, loadCompetition, applyVerdict,
  championIntro, competitionFeedback,
} from '../core/competition.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

const PASS_VERDICT = '{"verdict":"PASS","findings":[],"checks":["ok"]}';
const model = (srv, id) => ({ baseURL: srv.baseURL, model: id, contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' });

function makeEnv(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `cfb-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return { ws, dataDir: path.join(ws, 'data') };
}

const cfg = (ws) => ({ workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 });

/** 按 gui/server.mjs 的方式构造 champion 对象（含真实 feedback）。 */
function buildChampion(comp) {
  return {
    devIntro: championIntro({ role: 'developer', devStars: comp.dev.stars, revStars: comp.rev.stars }),
    revIntro: championIntro({ role: 'reviewer', devStars: comp.dev.stars, revStars: comp.rev.stars }),
    devFeedback: competitionFeedback(comp, { role: 'developer' }),
    revFeedback: competitionFeedback(comp, { role: 'reviewer' }),
  };
}

const devScript = () => [
  { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
  { text: 'DEV-REPORT: implemented.' },
  { text: 'REV-AUDIT: ok.\n' + PASS_VERDICT },
];

// ── C01 无裁决历史 → feedback 为空，请求不含任何反馈标记 ──
test('C01: 新比赛（无裁决历史）→ feedback 为空，不注入任何反馈内容', async () => {
  const { ws, dataDir } = makeEnv('c01');
  const comp = createCompetition({ dataDir, competitionId: 'c01', initialStars: 1000 });
  const champion = buildChampion(comp);
  assert.equal(champion.devFeedback, '', '无裁决时 developer 反馈必须为空');
  assert.equal(champion.revFeedback, '', '无裁决时 reviewer 反馈必须为空');

  const srv = await startMockModel(devScript());
  const c = cfg(ws);
  const r = await runDualAgent({
    devGoal: 'implement app.js', devCtx: null, revCtx: null,
    devConfig: { ...c, model: model(srv, 'dev') }, revConfig: { ...c, model: model(srv, 'rev') },
    champion, signal: new AbortController().signal,
  });
  assert.ok(r.verdict);
  // 请求里应有 intro（星数），但不得有"上一轮结果"反馈
  const all = JSON.stringify(srv.requests.map((q) => q.body));
  assert.match(all, /1000/, 'introduction 应含真实星数');
  assert.equal(all.includes('上一轮结果'), false, '无裁决历史时不得出现上一轮结果反馈');
  await srv.close();
});

// ── C02 有裁决历史 → 双方各自收到含真实星数与结论的反馈 ──
test('C02: 有裁决历史 → 双方请求分别含真实比分的竞赛反馈', async () => {
  const { ws, dataDir } = makeEnv('c02');
  createCompetition({ dataDir, competitionId: 'c02', initialStars: 1000 });
  // 一次真实裁决：Reviewer 发现真实缺陷 → dev 扣分给 rev
  applyVerdict({
    dataDir, competitionId: 'c02', kind: 'rev-found-defect',
    verdictId: 'v-c02-1', reason: 'export name mismatch',
  });
  const comp = loadCompetition({ dataDir, competitionId: 'c02' });
  const champion = buildChampion(comp);
  assert.ok(champion.devFeedback.includes('上一轮结果'), 'dev 反馈应含上一轮结论');
  assert.ok(champion.revFeedback.includes('上一轮结果'), 'rev 反馈应含上一轮结论');
  assert.match(champion.devFeedback, /rev-found-defect/, '反馈必须写出裁决类型');
  assert.match(champion.devFeedback, /export name mismatch/, '反馈必须写出裁决理由（真实账本）');

  const srv = await startMockModel(devScript());
  const c = cfg(ws);
  await runDualAgent({
    devGoal: 'implement app.js', devCtx: null, revCtx: null,
    devConfig: { ...c, model: model(srv, 'dev') }, revConfig: { ...c, model: model(srv, 'rev') },
    champion, signal: new AbortController().signal,
  });

  const devPayload = JSON.stringify(srv.requests.filter((q) => String(q.body?.model).includes('dev')).map((q) => q.body));
  const revPayload = JSON.stringify(srv.requests.filter((q) => String(q.body?.model).includes('rev')).map((q) => q.body));

  assert.ok(devPayload.includes('上一轮结果'), 'Developer 真实请求必须携带竞赛反馈');
  assert.ok(revPayload.includes('上一轮结果'), 'Reviewer 真实请求必须携带竞赛反馈');
  assert.ok(devPayload.includes('export name mismatch'), '反馈内容必须来自真实账本');
  // 双方视角不同：developer 说"你（developer）"，reviewer 说"你（reviewer）"
  assert.ok(devPayload.includes('你（developer）') || devPayload.includes('developer），'), 'dev 视角应自称 developer');
  assert.ok(revPayload.includes('你（reviewer）') || revPayload.includes('reviewer），'), 'rev 视角应自称 reviewer');
  await srv.close();
});

// ── C03 反馈短小：不超过必要的 token 预算（防止挤占小模型 KV） ──
test('C03: 竞赛反馈短小，单条不超过 300 字符', async () => {
  const { dataDir } = makeEnv('c03');
  createCompetition({ dataDir, competitionId: 'c03', initialStars: 1000 });
  applyVerdict({ dataDir, competitionId: 'c03', kind: 'rev-found-defect', verdictId: 'v1', reason: 'r' });
  const comp = loadCompetition({ dataDir, competitionId: 'c03' });
  const fb = competitionFeedback(comp, { role: 'developer' });
  assert.ok(fb.length > 0 && fb.length <= 300, `反馈应短小，实际 ${fb.length} 字符`);
  // intro 也应受控
  const intro = championIntro({ role: 'developer', devStars: 1000, revStars: 1000 });
  assert.ok(intro.length <= 400, `intro 应受控，实际 ${intro.length} 字符`);
});

// ── C04 普通任务（无 champion）→ 零注入、零额外内容 ──
test('C04: 普通双Agent任务（无 champion）→ 请求不含任何竞赛内容', async () => {
  const { ws } = makeEnv('c04');
  const srv = await startMockModel(devScript());
  const c = cfg(ws);
  await runDualAgent({
    devGoal: 'implement app.js', devCtx: null, revCtx: null,
    devConfig: { ...c, model: model(srv, 'dev') }, revConfig: { ...c, model: model(srv, 'rev') },
    signal: new AbortController().signal,     // 不传 champion
  });
  const all = JSON.stringify(srv.requests.map((q) => q.body));
  assert.equal(all.includes('最强AI'), false, '普通任务不得出现竞赛介绍（零额外 token）');
  assert.equal(all.includes('上一轮结果'), false, '普通任务不得出现竞赛反馈');
  await srv.close();
});

// ── C05 连续多轮：第二轮读到第一轮结算结果（真实闭环） ──
test('C05: 连续多轮竞赛 —— 第二轮读到第一轮真实结算', async () => {
  const { ws, dataDir } = makeEnv('c05');
  createCompetition({ dataDir, competitionId: 'c05', initialStars: 1000 });

  // 第一轮：无历史反馈
  const champ1 = buildChampion(loadCompetition({ dataDir, competitionId: 'c05' }));
  assert.equal(champ1.devFeedback, '', '第一轮无历史');

  // 第一轮结束后发生裁决
  applyVerdict({
    dataDir, competitionId: 'c05', kind: 'rev-found-defect',
    verdictId: 'v-c05-r1', reason: 'missing export',
  });

  // 第二轮：读到第一轮结算
  const comp2 = loadCompetition({ dataDir, competitionId: 'c05' });
  const champ2 = buildChampion(comp2);
  assert.ok(champ2.devFeedback.includes('missing export'), '第二轮必须读到第一轮裁决理由');
  assert.match(champ2.devFeedback, /missing export/);
  // 星数已按规则转移且守恒
  assert.equal(comp2.dev.stars + comp2.rev.stars, 2000, '星星总量守恒');
  assert.ok(comp2.dev.stars < 1000, '开发者因真实缺陷扣分');
  assert.ok(comp2.rev.stars > 1000, '审核者因发现真实缺陷得分');

  const srv = await startMockModel(devScript());
  const c = cfg(ws);
  await runDualAgent({
    devGoal: 'implement app.js', devCtx: null, revCtx: null,
    devConfig: { ...c, model: model(srv, 'dev') }, revConfig: { ...c, model: model(srv, 'rev') },
    champion: champ2, signal: new AbortController().signal,
  });
  const all = JSON.stringify(srv.requests.map((q) => q.body));
  assert.ok(all.includes('missing export'), '第二轮真实请求必须携带第一轮结算内容');
  await srv.close();
});

// ── C06 反馈不含对手私有推理过程 ──
test('C06: 反馈只含裁决事实，不含对手私有推理或施工细节', async () => {
  const { dataDir } = makeEnv('c06');
  createCompetition({ dataDir, competitionId: 'c06', initialStars: 1000 });
  applyVerdict({
    dataDir, competitionId: 'c06', kind: 'rev-found-defect',
    verdictId: 'v-c06', reason: 'todo left in src/app.js',
  });
  const comp = loadCompetition({ dataDir, competitionId: 'c06' });
  const fb = competitionFeedback(comp, { role: 'developer' });
  // 只含结论 + 星数 + 角色，不含任何思考链/工具调用记录
  assert.equal(/reasoning|thinking|tool_call|PRIVATE/i.test(fb), false, '反馈不得包含推理或工具记录');
  assert.ok(fb.includes('todo left in src/app.js'), '但必须含真实裁决理由');
});

// ── C07（NRF-WO-065 P05）Reviewer 接管整改不自动胜：未裁决 → 零结算、星不变 ──
// 反例来源：若接管整改会自动给 Reviewer 加分（"审计者变施工者即视为胜利"），
// 最强AI 奖惩规则就被破坏。结构上 runDualAgent 不调用 applyVerdict（revDelta 恒 null），
// 本测试用真实 runDualAgent + champion 账本把这一不变量钉死。
test('C07（P05）: Reviewer 接管整改不自动计分——champion 在场时 stars 守恒且零裁决写入', async () => {
  const { ws, dataDir } = makeEnv('c07');
  createCompetition({ dataDir, competitionId: 'c07', initialStars: 1000 });
  const comp = loadCompetition({ dataDir, competitionId: 'c07' });
  const champion = buildChampion(comp);

  const findings = 'F1: exported value wrong.\n' +
    '{"verdict":"FINDINGS","findings":[{"id":"F1","severity":"high","file":"src/app.js","reason":"wrong export","evidence":"export wrong","fix":"done"}],"checks":["read src/app.js"]}';
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV report: implemented.' },
    { text: findings },                                                   // rev 审核 FINDINGS
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }] }, // rev 接管整改
    { text: 'REMEDIATION-REPORT: fixed. files_changed: src/app.js' },
  ]);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js export done', devCtx: null, revCtx: null,
      devConfig: { ...cfg(ws), model: model(srv, 'dev-model') },
      revConfig: { ...cfg(ws), model: model(srv, 'rev-model') },
      signal: new AbortController().signal,
      remediateExecutor: 'reviewer',
      champion,
    });
    // 1. 整改确实发生（不是空跑）
    assert.equal(r.remediationExecutor, 'reviewer');
    assert.match(fs.readFileSync(path.join(ws, 'src', 'app.js'), 'utf8'), /done/);
    // 2. revDelta 恒 null —— 接管不等于胜利
    assert.equal(r.revDelta, null, '接管整改不得产生任何积分增量');
    // 3. 账本未被写入：星守恒、零裁决
    const after = loadCompetition({ dataDir, competitionId: 'c07' });
    assert.equal(after.dev.stars, 1000, 'Developer 星数不得因接管而变');
    assert.equal(after.rev.stars, 1000, 'Reviewer 不得因接管自动获胜');
    assert.equal(after.dev.stars + after.rev.stars, after.initialStars * 2, '星守恒');
    assert.equal(after.verdicts.length, 0, '未裁决不得写入任何裁决记录');
  } finally { await srv.close(); }
});

test('C08【NRF-WO-073 P2】: 反馈跳过更正记录，不把撤销当独立胜负', () => {
  const comp = {
    dev: { stars: 1000 }, rev: { stars: 1000 }, initialStars: 1000,
    verdicts: [
      { verdictId: 'v1', kind: 'dev-false-accusation', reason: 'rev 误判', delta: { dev: 1, rev: -1 }, starsAfter: { dev: 1001, rev: 999 } },
      // 更正 v1：撤销惩罚，dev 回到 1000、rev 回到 1000 —— 净效果 0，不是新一轮胜利
      { verdictId: 'v1c', corrects: 'v1', kind: 'rev-correct', reason: '撤销误判', delta: { dev: -1, rev: 1 }, starsAfter: { dev: 1000, rev: 1000 } },
    ],
  };
  const fb = competitionFeedback(comp, { role: 'developer' });
  assert.match(fb, /dev-false-accusation/, '反馈应基于原裁决');
  assert.doesNotMatch(fb, /rev-correct/, '不得把更正记录当独立胜负');
  assert.match(fb, /\+1 星/, '应如实反映原裁决的 +1（而非更正的 -1）');

  // 全部是更正记录 → 无可反馈的独立胜负 → 空串（零注入）
  const onlyCorrections = { ...comp, verdicts: [comp.verdicts[1]] };
  assert.equal(competitionFeedback(onlyCorrections, { role: 'developer' }), '', '仅有更正记录时不注入反馈');
});
