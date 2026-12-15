/**
 * NRF-WO-071 P03 竞争更正结算完整性 —— 确定性测试
 *
 * 【做什么】验证人工更正必须是对原裁决的合法反向结算（delta 相反），
 *   零转移裁决（争议/证据不足/双方共同失误）不得被 flip 成转移裁决。
 * 【为什么存在】前端"更正上一条裁决"旧逻辑：rev-found-defect ↔ rev-false-accusation，
 *   其余一律 flip 成 rev-found-defect。当原裁决是 dispute/insufficient-evidence/both-fault
 *   （delta=0）时会 flip 成 (-1,+1)，凭空转移星数，破坏"证据不足不结算/双方共同失误不结算"
 *   与总量守恒纪律。后端 correctVerdict 此前无校验，直接写账本。
 * 【如何实现】core/competition.mjs 新增纯函数 isValidCorrection（名义 delta 相反），
 *   correctVerdict 用它做 Fail-Closed 校验；前端 app.js 的 CORRECTION_FLIP 映射同口径。
 * 【与谁关联】core/competition.mjs（applyVerdict/correctVerdict/isValidCorrection）、
 *   gui/public/static/app.js（更正按钮 flip 映射）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createCompetition, loadCompetition, applyVerdict,
  correctVerdict, isValidCorrection,
} from '../core/competition.mjs';

function makeEnv(tag) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `comp-correct-${tag}-`));
  return { dataDir, competitionId: `c-${tag}` };
}
function init(env, initialStars = 1000) {
  createCompetition({ dataDir: env.dataDir, competitionId: env.competitionId, initialStars });
}

// ── C1: 纯函数 isValidCorrection 规则表 ──
test('C1: isValidCorrection 只允许相反 delta；零转移只能被零转移更正', () => {
  // 合法互逆对
  assert.equal(isValidCorrection('rev-found-defect', 'rev-false-accusation'), true);
  assert.equal(isValidCorrection('rev-false-accusation', 'rev-found-defect'), true);
  assert.equal(isValidCorrection('dev-delivered-clean', 'rev-found-defect'), true);
  // 零转移裁决的更正必须是另一个零转移裁决
  assert.equal(isValidCorrection('dispute', 'insufficient-evidence'), true);
  assert.equal(isValidCorrection('both-fault', 'dispute'), true);
  // 关键回归：零星裁决 flip 成转移裁决 → 拒绝
  assert.equal(isValidCorrection('dispute', 'rev-found-defect'), false);
  assert.equal(isValidCorrection('insufficient-evidence', 'rev-found-defect'), false);
  assert.equal(isValidCorrection('both-fault', 'rev-found-defect'), false);
  // 转移裁决 flip 成零星裁决也不合法（不能"更正成不结算"来洗掉转移）
  assert.equal(isValidCorrection('rev-found-defect', 'dispute'), false);
  // 未知 kind → 拒绝
  assert.equal(isValidCorrection('rev-found-defect', 'bogus'), false);
  assert.equal(isValidCorrection('bogus', 'rev-found-defect'), false);
});

// ── C2: 合法更正真实结算，净转移为 0，守恒 ──
test('C2: 合法互逆更正真实写账本，星数回到原点且守恒', () => {
  const env = makeEnv('legal');
  init(env);
  applyVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, kind: 'rev-found-defect', verdictId: 'v1' });
  let comp = loadCompetition({ dataDir: env.dataDir, competitionId: env.competitionId });
  assert.deepEqual({ dev: comp.dev.stars, rev: comp.rev.stars }, { dev: 999, rev: 1001 });
  correctVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, originalVerdictId: 'v1', kind: 'rev-false-accusation', reason: 'correction' });
  comp = loadCompetition({ dataDir: env.dataDir, competitionId: env.competitionId });
  assert.deepEqual({ dev: comp.dev.stars, rev: comp.rev.stars }, { dev: 1000, rev: 1000 }, '合法更正后回到原点');
  assert.equal(comp.verdicts.length, 2, '更正追加记录、不覆盖历史');
  assert.equal(comp.verdicts[1].corrects, 'v1');
  assert.equal(comp.dev.stars + comp.rev.stars, 2000, '守恒');
});

// ── C3: 零星裁决 flip 成转移 → correctVerdict 抛错，账本不变 ──
test('C3: dispute/insufficient/both-fault 被 flip 成转移裁决 → 拒绝且账本不变', () => {
  for (const [tag, zeroKind] of [['d', 'dispute'], ['i', 'insufficient-evidence'], ['b', 'both-fault']]) {
    const env = makeEnv('zero-' + tag);
    init(env);
    applyVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, kind: zeroKind, verdictId: 'z1' });
    const before = loadCompetition({ dataDir: env.dataDir, competitionId: env.competitionId });
    assert.deepEqual({ dev: before.dev.stars, rev: before.rev.stars }, { dev: 1000, rev: 1000 }, '零星裁决不改变星数');
    let threw = false;
    try {
      correctVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, originalVerdictId: 'z1', kind: 'rev-found-defect' });
    } catch (e) {
      threw = true;
      assert.match(String(e.message), /valid reversal|zero-transfer/i);
    }
    assert.equal(threw, true, `${zeroKind} flip 成 rev-found-defect 必须被拒绝`);
    const after = loadCompetition({ dataDir: env.dataDir, competitionId: env.competitionId });
    assert.equal(after.verdicts.length, before.verdicts.length, '拒绝后不得写入更正记录');
    assert.deepEqual({ dev: after.dev.stars, rev: after.rev.stars }, { dev: 1000, rev: 1000 }, '拒绝后星数不变');
  }
});

// ── C4: 更正目标不存在 → 拒绝（Fail-Closed） ──
test('C4: 更正指向不存在的裁决 → 抛错，不写账本', () => {
  const env = makeEnv('notarget');
  init(env);
  let threw = false;
  try {
    correctVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, originalVerdictId: 'missing', kind: 'rev-found-defect' });
  } catch (e) { threw = true; assert.match(String(e.message), /target not found/i); }
  assert.equal(threw, true);
  assert.equal(loadCompetition({ dataDir: env.dataDir, competitionId: env.competitionId }).verdicts.length, 0);
});

// ── C5: 更正幂等（同一 original 不可重复更正） ──
test('C5: 同一原裁决重复更正 → 第二次幂等跳过，不重复转移', () => {
  const env = makeEnv('idem');
  init(env);
  applyVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, kind: 'rev-found-defect', verdictId: 'v1' });
  const first = correctVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, originalVerdictId: 'v1', kind: 'rev-false-accusation' });
  assert.equal(first.applied, true);
  const second = correctVerdict({ dataDir: env.dataDir, competitionId: env.competitionId, originalVerdictId: 'v1', kind: 'rev-false-accusation' });
  assert.equal(second.applied, false, '重复更正应幂等跳过');
  assert.equal(second.duplicate, true);
  const comp = loadCompetition({ dataDir: env.dataDir, competitionId: env.competitionId });
  assert.equal(comp.verdicts.length, 2, '幂等后不追加第三条');
  assert.equal(comp.dev.stars + comp.rev.stars, 2000);
});

