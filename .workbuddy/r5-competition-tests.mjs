/**
 * R5-P9 — 最强AI 账本确定性测试（T09-T16）
 * 不依赖模型，纯账本行为验收。
 */
import {
  createCompetition, loadCompetition, competitionExists, applyVerdict, correctVerdict,
  starsOf, competitionFeedback, championIntro,
} from '../core/competition.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = path.join(path.resolve(__dirname, '..'), '.workbuddy/r5-comp');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(BASE, { recursive: true });

const results = [];
const check = (id, name, cond, detail = '') => {
  results.push({ id, name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? '  — ' + detail : ''}`);
};

// T09: 初始 1000 / 5000
{
  const a = createCompetition({ dataDir: BASE, competitionId: 'c1000', initialStars: 1000 });
  const b = createCompetition({ dataDir: BASE, competitionId: 'c5000', initialStars: 5000 });
  check('T09', '默认 1000 与 5000 正确初始化',
    a.dev.stars === 1000 && a.rev.stars === 1000 && b.dev.stars === 5000 && b.rev.stars === 5000,
    `1000:${a.dev.stars}/${a.rev.stars} 5000:${b.dev.stars}/${b.rev.stars}`);
}

// T10: 拒绝 < 1000 / 非整数
{
  let e1 = false; let e2 = false;
  try { createCompetition({ dataDir: BASE, competitionId: 'bad999', initialStars: 999 }); } catch { e1 = true; }
  try { createCompetition({ dataDir: BASE, competitionId: 'badf', initialStars: 1000.5 }); } catch { e2 = true; }
  check('T10', '拒绝低于 1000 及非整数初始值', e1 && e2, `999->${e1 ? 'reject' : 'ACCEPT'} 1000.5->${e2 ? 'reject' : 'ACCEPT'}`);
}

// T11: 真实缺陷结算 rev +1 / dev -1
{
  createCompetition({ dataDir: BASE, competitionId: 'c11', initialStars: 1000 });
  const r = applyVerdict({ dataDir: BASE, competitionId: 'c11', kind: 'rev-found-defect', verdictId: 'D-001', reason: 'boundary >= missing', source: 'objective-evidence' });
  check('T11', '真实缺陷 → Reviewer +1 / Developer -1',
    r.applied && r.dev === 999 && r.rev === 1001, `dev=${r.dev} rev=${r.rev}`);
}

// T12: 错误指控结算 dev +1 / rev -1
{
  createCompetition({ dataDir: BASE, competitionId: 'c12', initialStars: 1000 });
  const r = applyVerdict({ dataDir: BASE, competitionId: 'c12', kind: 'rev-false-accusation', verdictId: 'F-001', reason: 'original impl verified correct' });
  check('T12', '错误指控 → Developer +1 / Reviewer -1',
    r.applied && r.dev === 1001 && r.rev === 999, `dev=${r.dev} rev=${r.rev}`);
}

// T13: 争议不提前扣星
{
  createCompetition({ dataDir: BASE, competitionId: 'c13', initialStars: 1000 });
  const r = applyVerdict({ dataDir: BASE, competitionId: 'c13', kind: 'dispute', verdictId: 'DSP-1', reason: 'pending user arbitration' });
  check('T13', '争议 → 星数不变',
    r.applied && r.dev === 1000 && r.rev === 1000, `dev=${r.dev} rev=${r.rev}`);
}

// T14: 人工裁决 + 更正
{
  createCompetition({ dataDir: BASE, competitionId: 'c14', initialStars: 1000 });
  applyVerdict({ dataDir: BASE, competitionId: 'c14', kind: 'rev-found-defect', verdictId: 'D-9', reason: 'claimed defect' });
  const afterFirst = loadCompetition({ dataDir: BASE, competitionId: 'c14' });
  const corrected = correctVerdict({ dataDir: BASE, competitionId: 'c14', originalVerdictId: 'D-9', kind: 'rev-false-accusation', reason: 'user: original impl was correct' });
  const finalComp = loadCompetition({ dataDir: BASE, competitionId: 'c14' });
  const hasBoth = finalComp.verdicts.length === 2 && finalComp.verdicts[1].corrects === 'D-9';
  check('T14', '人工裁决可更正且保留历史',
    afterFirst.dev.stars === 999 && corrected.applied && finalComp.dev.stars === 1000 && finalComp.rev.stars === 1000 && hasBoth,
    `after=${afterFirst.dev.stars}/${afterFirst.rev.stars} final=${finalComp.dev.stars}/${finalComp.rev.stars} verdicts=${finalComp.verdicts.length}`);
}

// T15: 重复裁决不重复结算（幂等）
{
  createCompetition({ dataDir: BASE, competitionId: 'c15', initialStars: 1000 });
  const a = applyVerdict({ dataDir: BASE, competitionId: 'c15', kind: 'rev-found-defect', verdictId: 'SAME', reason: 'x' });
  const b = applyVerdict({ dataDir: BASE, competitionId: 'c15', kind: 'rev-found-defect', verdictId: 'SAME', reason: 'retry' });
  const c = applyVerdict({ dataDir: BASE, competitionId: 'c15', kind: 'rev-found-defect', verdictId: 'SAME', reason: 'refresh' });
  const comp = loadCompetition({ dataDir: BASE, competitionId: 'c15' });
  check('T15', '重复裁决只结算一次',
    a.applied && !b.applied && b.duplicate && !c.applied && comp.dev.stars === 999 && comp.verdicts.length === 1,
    `dev=${comp.dev.stars} verdicts=${comp.verdicts.length}`);
}

// T16: 重启后比分一致（重新从磁盘加载）
{
  createCompetition({ dataDir: BASE, competitionId: 'c16', initialStars: 5000 });
  applyVerdict({ dataDir: BASE, competitionId: 'c16', kind: 'rev-found-defect', verdictId: 'R1' });
  applyVerdict({ dataDir: BASE, competitionId: 'c16', kind: 'dev-delivered-clean', verdictId: 'R2' });
  const reloaded = loadCompetition({ dataDir: BASE, competitionId: 'c16' });
  const expected = { dev: 5000 - 1 + 1, rev: 5000 + 1 - 1 };
  check('T16', '重启后比分一致（磁盘为准）',
    reloaded.dev.stars === expected.dev && reloaded.rev.stars === expected.rev && reloaded.verdicts.length === 2,
    `dev=${reloaded.dev.stars} rev=${reloaded.rev.stars} verdicts=${reloaded.verdicts.length}`);
}

// 附加：守恒与边界
{
  createCompetition({ dataDir: BASE, competitionId: 'cBound', initialStars: 1000 });
  // 连续 1200 次缺陷裁决 → dev 应触底 0，rev 应触顶 2000，总量恒 2000
  for (let i = 0; i < 1200; i++) {
    applyVerdict({ dataDir: BASE, competitionId: 'cBound', kind: 'rev-found-defect', verdictId: `B-${i}` });
  }
  const comp = loadCompetition({ dataDir: BASE, competitionId: 'cBound' });
  check('T11b', '星星边界与总量守恒',
    comp.dev.stars === 0 && comp.rev.stars === 2000 && (comp.dev.stars + comp.rev.stars) === 2000,
    `dev=${comp.dev.stars} rev=${comp.rev.stars} total=${comp.dev.stars + comp.rev.stars}`);
}

// 附加：项目/比赛隔离
{
  createCompetition({ dataDir: BASE, competitionId: 'projA', initialStars: 1000 });
  createCompetition({ dataDir: BASE, competitionId: 'projB', initialStars: 1000 });
  applyVerdict({ dataDir: BASE, competitionId: 'projA', kind: 'rev-found-defect', verdictId: 'X1' });
  const a = loadCompetition({ dataDir: BASE, competitionId: 'projA' });
  const b = loadCompetition({ dataDir: BASE, competitionId: 'projB' });
  check('T11c', '比赛之间积分隔离',
    a.dev.stars === 999 && b.dev.stars === 1000, `A=${a.dev.stars} B=${b.dev.stars}`);
}

// 附加：账本损坏不静默重置
{
  const f = path.join(BASE, 'competition', 'broken.json');
  fs.writeFileSync(f, '{ not valid json', 'utf8');
  let threw = false;
  try { loadCompetition({ dataDir: BASE, competitionId: 'broken' }); } catch { threw = true; }
  check('T11d', '账本损坏抛错不静默重置', threw, threw ? 'throws' : 'silently reset');
}

// 附加：游戏介绍与反馈
{
  const intro = championIntro({ role: 'developer', devStars: 998, revStars: 1002 });
  const introRev = championIntro({ role: 'reviewer', devStars: 998, revStars: 1002 });
  createCompetition({ dataDir: BASE, competitionId: 'cFb', initialStars: 1000 });
  applyVerdict({ dataDir: BASE, competitionId: 'cFb', kind: 'rev-found-defect', verdictId: 'FB1', reason: 'boundary bug' });
  const comp = loadCompetition({ dataDir: BASE, competitionId: 'cFb' });
  const fb = competitionFeedback(comp, { role: 'developer' });
  const okIntro = intro.includes('998') && intro.includes('1002') && intro.includes('友谊第一')
    && introRev.includes('审核选手');
  const okFb = fb.includes('-1') && fb.includes('999') && fb.includes('1001');
  check('T17a', '游戏介绍含真实星数与规则', okIntro, intro.split('\n')[1]?.slice(0, 60) ?? '');
  check('T17b', '比赛反馈含变化/原因/比分', okFb, fb.split('\n')[1]?.slice(0, 70) ?? '');
}

const pass = results.filter((r) => r.pass).length;
console.log(`\n=== ${pass}/${results.length} PASS ===`);
fs.writeFileSync(path.join(BASE, 'tests-result.json'), JSON.stringify({ results, pass, total: results.length }, null, 2));
if (pass !== results.length) process.exitCode = 1;
