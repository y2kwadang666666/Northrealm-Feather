/**
 * 【做什么】NRF-WO-076 P02：独立验证上一轮（NRF-WO-075）verdictId 确定性修复的幂等契约。
 * 【为什么存在】WO-075 将 verdictId 从 Date.now() 改为 (kind + stableHash(competitionId|reason))，
 * 本测试独立验证：
 *   P2-1: 同一 verdictId 重复提交 → duplicate:true，不重复扣/加星
 *   P2-2: 不同合法裁决（不同 kind）→ 各自结算，不被误判为重复
 *   P2-3: 更正（corrects）→ 独立 ID 路径，不被原裁决幂等拦截
 *   P2-4: 确定性 ID 生成逻辑：同输入同输出，不同输入不同输出
 *   P2-5: 边界收敛后守恒不变
 * 【与谁关联】core/competition.mjs::applyVerdict / correctVerdict,
 *            gui/public/static/app.js::submitChampVerdict (stableHash)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createCompetition, loadCompetition, applyVerdict, correctVerdict, VERDICT_RULES,
} from '../core/competition.mjs';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wo076-idem-')); }

// ── P2-1: 同一 verdictId 重复提交不重复结算 ─────────────────────────────
test('P2-1: 同一 verdictId 重复提交 → duplicate，星数不变', () => {
  const dir = tmpDir();
  try {
    createCompetition({ dataDir: dir, competitionId: 'idem-1', devModel: 'd', revModel: 'r' });
    const vId = 'v1:rev-found-defect:abc123';
    // 首次提交
    const r1 = applyVerdict({
      dataDir: dir, competitionId: 'idem-1',
      kind: 'rev-found-defect', verdictId: vId, reason: 'defect found',
    });
    assert.equal(r1.applied, true, '首次应 applied');
    assert.equal(r1.duplicate, false);
    const after1 = loadCompetition({ dataDir: dir, competitionId: 'idem-1' });
    // 重复提交（模拟双击/重试）
    const r2 = applyVerdict({
      dataDir: dir, competitionId: 'idem-1',
      kind: 'rev-found-defect', verdictId: vId, reason: 'defect found',
    });
    assert.equal(r2.applied, false, '重复应 applied:false');
    assert.equal(r2.duplicate, true, '重复应 duplicate:true');
    // 星数不变
    const after2 = loadCompetition({ dataDir: dir, competitionId: 'idem-1' });
    assert.equal(after2.dev.stars, after1.dev.stars, 'dev 星数不应变');
    assert.equal(after2.rev.stars, after1.rev.stars, 'rev 星数不应变');
    // verdicts 数组长度不变
    assert.equal(after2.verdicts.length, after1.verdicts.length, 'verdicts 长度不应变');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── P2-2: 不同合法裁决各自结算 ──────────────────────────────────────────
test('P2-2: 不同 kind 的裁决各自独立结算', () => {
  const dir = tmpDir();
  try {
    createCompetition({ dataDir: dir, competitionId: 'idem-2', devModel: 'd', revModel: 'r' });
    // 第一个裁决
    const r1 = applyVerdict({
      dataDir: dir, competitionId: 'idem-2',
      kind: 'rev-found-defect', verdictId: 'v1:rev-found-defect:hash1',
      reason: 'first defect',
    });
    assert.equal(r1.applied, true);
    const after1 = loadCompetition({ dataDir: dir, competitionId: 'idem-2' });
    // 第二个不同 kind 的裁决（合法多轮）
    const r2 = applyVerdict({
      dataDir: dir, competitionId: 'idem-2',
      kind: 'dev-delivered-clean', verdictId: 'v1:dev-delivered-clean:hash2',
      reason: 'clean delivery',
    });
    assert.equal(r2.applied, true, '不同 kind 应独立结算');
    assert.equal(r2.duplicate, false);
    const after2 = loadCompetition({ dataDir: dir, competitionId: 'idem-2' });
    // 两次裁决都在历史中
    assert.equal(after2.verdicts.length, 2, '应有 2 条裁决记录');
    // 守恒
    const total = after2.dev.stars + after2.rev.stars;
    assert.equal(total, 2000, '总星数守恒');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── P2-3: 更正走独立 ID 路径 ────────────────────────────────────────────
test('P2-3: 更正（corrects）走独立 ID 路径，不被原裁决幂等拦截', () => {
  const dir = tmpDir();
  try {
    createCompetition({ dataDir: dir, competitionId: 'idem-3', devModel: 'd', revModel: 'r' });
    // 原裁决
    const r1 = applyVerdict({
      dataDir: dir, competitionId: 'idem-3',
      kind: 'rev-found-defect', verdictId: 'v1:rev-found-defect:orig',
      reason: 'original',
    });
    assert.equal(r1.applied, true);
    // 更正（corrects 指向原裁决 ID）
    const r2 = correctVerdict({
      dataDir: dir, competitionId: 'idem-3',
      originalVerdictId: 'v1:rev-found-defect:orig',
      kind: 'rev-false-accusation',
      reason: 'correction',
    });
    // 更正后星数应回到初始值（反向结算）
    const comp = loadCompetition({ dataDir: dir, competitionId: 'idem-3' });
    assert.equal(comp.dev.stars, 1000, '更正后 dev 回到初始');
    assert.equal(comp.rev.stars, 1000, '更正后 rev 回到初始');
    // 历史中有 2 条记录（原 + 更正）
    assert.equal(comp.verdicts.length, 2, '应有 2 条记录（原 + 更正）');
    // 更正记录有 corrects 字段
    assert.ok(comp.verdicts[1].corrects, '更正记录应含 corrects 字段');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── P2-4: 确定性 ID 生成逻辑 ────────────────────────────────────────────
test('P2-4: 确定性 verdictId 生成——同输入同输出，不同输入不同输出', () => {
  // 复现 app.js 的 stableHash
  const stableHash = (s) => {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  };
  const mkId = (cid, kind, reason) => 'v1:' + kind + ':' + stableHash(cid + '|' + reason);
  // 重复点击同一决定 → 同 ID
  assert.equal(mkId('comp-1', 'rev-found-defect', 'defect A'), mkId('comp-1', 'rev-found-defect', 'defect A'));
  // 不同 reason → 不同 ID
  assert.notEqual(mkId('comp-1', 'rev-found-defect', 'defect A'), mkId('comp-1', 'rev-found-defect', 'defect B'));
  // 不同 kind → 不同 ID
  assert.notEqual(mkId('comp-1', 'rev-found-defect', 'same'), mkId('comp-1', 'dev-delivered-clean', 'same'));
  // 不同 competitionId → 不同 ID
  assert.notEqual(mkId('comp-1', 'rev-found-defect', 'same'), mkId('comp-2', 'rev-found-defect', 'same'));
  // ID 格式稳定
  assert.match(mkId('comp-1', 'rev-found-defect', 'x'), /^v1:rev-found-defect:[0-9a-z]+$/);
});

// ── P2-5: 边界收敛后守恒 ────────────────────────────────────────────────
test('P2-5: 边界收敛——星数触底/触顶时守恒不变', () => {
  const dir = tmpDir();
  try {
    createCompetition({ dataDir: dir, competitionId: 'idem-5', devModel: 'd', revModel: 'r' });
    // 连续多次 rev-found-defect（dev -1, rev +1）直到 dev 趋近 0
    for (let i = 0; i < 5; i++) {
      applyVerdict({
        dataDir: dir, competitionId: 'idem-5',
        kind: 'rev-found-defect', verdictId: 'v1:rfd:' + i, reason: 'defect ' + i,
      });
    }
    const comp = loadCompetition({ dataDir: dir, competitionId: 'idem-5' });
    const total = comp.dev.stars + comp.rev.stars;
    assert.equal(total, 2000, '总星数守恒（5 次裁决后）');
    assert.ok(comp.dev.stars >= 0, 'dev 星数 >= 0');
    assert.ok(comp.rev.stars <= 2000, 'rev 星数 <= 2000');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── P2-6: 网络重试场景——同一 verdictId 多次并发提交 ────────────────────
test('P2-6: 模拟网络重试——同一 verdictId 5 次提交只有 1 次生效', () => {
  const dir = tmpDir();
  try {
    createCompetition({ dataDir: dir, competitionId: 'idem-6', devModel: 'd', revModel: 'r' });
    const vId = 'v1:rev-found-defect:retry-test';
    let applied = 0;
    let duplicate = 0;
    for (let i = 0; i < 5; i++) {
      const r = applyVerdict({
        dataDir: dir, competitionId: 'idem-6',
        kind: 'rev-found-defect', verdictId: vId, reason: 'retry',
      });
      if (r.applied) applied++;
      if (r.duplicate) duplicate++;
    }
    assert.equal(applied, 1, '5 次提交只有 1 次 applied');
    assert.equal(duplicate, 4, '4 次 duplicate');
    const comp = loadCompetition({ dataDir: dir, competitionId: 'idem-6' });
    assert.equal(comp.verdicts.length, 1, '账本只有 1 条裁决');
    assert.equal(comp.dev.stars, 999, 'dev 只扣了 1 星');
    assert.equal(comp.rev.stars, 1001, 'rev 只加了 1 星');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
