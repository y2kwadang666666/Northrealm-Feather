/**
 * 审核与账本完整性守卫（WO-057 P05）
 *
 * 【做什么】守住两件"绝不能悄悄坏掉"的事：
 *   1. runDualAgent 返回的 revDelta 恒为 null —— 正式积分只能由真实裁决事件改变，
 *      Harness 不得在任务编排里顺手加减分。
 *   2. 最强 AI 账本星星守恒 —— 每场比赛 dev+rev 恒等于 initialStars*2，
 *      触底/触顶/重复/更正都不能增发或吞掉星星。
 * 【为什么需要】P05 审计发现这两条约束此前只有注释、没有任何测试守卫。
 *   注释不是约束，测试才是。
 * 【如何实现】revDelta 用真实 runDualAgent 走 PASS / FINDINGS / 空报告 / 取消四条路径；
 *   守恒直接用 competition API 做边界操作（转移、触底、重复、更正、损坏账本）。
 * 【与谁关联】core/task.mjs（revDelta）、core/competition.mjs（assertConserved）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import {
  createCompetition, loadCompetition, applyVerdict, correctVerdict,
} from '../core/competition.mjs';

function makeWs(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `p05-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return ws;
}
const PASS_VERDICT = '{"verdict":"PASS","findings":[],"checks":["syntax"]}';
const FINDINGS_VERDICT =
  '{"verdict":"FINDINGS","findings":[{"id":"F-01","severity":"medium","file":"src/app.js",' +
  '"reason":"missing export","evidence":"line 1","fix":"add export"}],"checks":["syntax"]}';
const model = (srv, id) => ({
  baseURL: srv.baseURL, model: id, contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama',
});
const baseCfg = (ws) => ({
  workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'),
  maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000,
});

async function dual(tag, script, extra = {}) {
  const ws = makeWs(tag);
  const srv = await startMockModel(script);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') },
      revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: extra.signal ?? new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    return r;
  } finally {
    await srv.close();
  }
}

// ── 1. revDelta 恒 null（四条路径）──

test('A01: PASS 路径 revDelta 恒为 null', async () => {
  const r = await dual('a01', [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 1;\n' } }] },
    { text: 'DEV-REPORT: done' },
    { text: 'REV\n' + PASS_VERDICT },
  ]);
  assert.equal(r.revDelta, null, 'Harness 不得在编排里改积分');
  assert.equal(r.verdict, 'PASS');
});

test('A02: FINDINGS + 整改路径 revDelta 恒为 null', async () => {
  const r = await dual('a02', [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 1;\n' } }] },
    { text: 'DEV-REPORT: done' },
    { text: 'REV\n' + FINDINGS_VERDICT },
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 2;\n' } }] },
    { text: 'DEV-REPORT: fixed' },
  ]);
  assert.equal(r.revDelta, null, '整改路径同样不得改积分');
  assert.ok(['FINDINGS', 'DISPUTE', 'INCONCLUSIVE'].includes(r.verdict));
});

test('A03: Reviewer 空报告路径 revDelta 恒为 null', async () => {
  const r = await dual('a03', [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 1;\n' } }] },
    { text: 'DEV-REPORT: done' },
    { text: '' },
  ]);
  assert.equal(r.revDelta, null);
  assert.notEqual(r.verdict, 'PASS', '空裁决不得判 PASS');
});

test('A04: 取消路径 revDelta 恒为 null', async () => {
  const ac = new AbortController();
  const p = dual('a04', [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 1;\n' } }] },
    { text: 'DEV-REPORT: done' },
    { text: 'REV\n' + PASS_VERDICT },
  ], { signal: ac.signal });
  ac.abort();
  const r = await p;
  assert.equal(r.revDelta, null);
});

// ── 2. 星星守恒 ──

function tmpData(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `p05-ledger-${tag}-`));
  return d;
}
const total = (c) => c.dev.stars + c.rev.stars;

test('B01: 创建时守恒，dev+rev = initialStars*2', () => {
  const dataDir = tmpData('b01');
  const comp = createCompetition({ dataDir, competitionId: 'c1' });
  assert.equal(comp.dev.stars, 1000);
  assert.equal(comp.rev.stars, 1000);
  assert.equal(total(comp), 2000);
});

test('B02: 单次转移后总量不变（只转移，不增发）', () => {
  const dataDir = tmpData('b02');
  createCompetition({ dataDir, competitionId: 'c2' });
  const r = applyVerdict({
    dataDir, competitionId: 'c2', kind: 'rev-found-defect',
    verdictId: 'v1', reason: 'test', source: 'user',
  });
  assert.equal(r.applied, true);
  assert.equal(r.dev, 999);
  assert.equal(r.rev, 1001);
  assert.equal(r.dev + r.rev, 2000);
});

test('B03: 一方触底时按可转移量截断，总量仍守恒', () => {
  const dataDir = tmpData('b03');
  createCompetition({ dataDir, competitionId: 'c3' });
  // 连续 1000 次让 dev 扣分 → dev 触底 0，rev 触顶 2000；再扣一次不变量必须仍成立
  for (let i = 0; i < 1000; i++) {
    applyVerdict({
      dataDir, competitionId: 'c3', kind: 'rev-found-defect',
      verdictId: `v${i}`, reason: 'drain', source: 'user',
    });
  }
  let comp = loadCompetition({ dataDir, competitionId: 'c3' });
  assert.equal(comp.dev.stars, 0, 'dev 应触底为 0');
  assert.equal(comp.rev.stars, 2000, 'rev 应触顶为 initialStars*2');
  assert.equal(total(comp), 2000, '触底/触顶后总量仍守恒');

  // 再扣一次：可转移量为 0，不得出现负数或增发
  const r = applyVerdict({
    dataDir, competitionId: 'c3', kind: 'rev-found-defect',
    verdictId: 'v-extra', reason: 'over-drain', source: 'user',
  });
  comp = loadCompetition({ dataDir, competitionId: 'c3' });
  assert.equal(total(comp), 2000, '已触底再扣分仍不得破坏守恒');
  assert.equal(r.entry.delta.dev, 0, '无可转移量时实际转移为 0');
});

test('B04: 重复裁决幂等，不重复扣分', () => {
  const dataDir = tmpData('b04');
  createCompetition({ dataDir, competitionId: 'c4' });
  const first = applyVerdict({
    dataDir, competitionId: 'c4', kind: 'rev-found-defect',
    verdictId: 'same', reason: 'x', source: 'user',
  });
  const second = applyVerdict({
    dataDir, competitionId: 'c4', kind: 'rev-found-defect',
    verdictId: 'same', reason: 'x', source: 'user',
  });
  assert.equal(first.applied, true);
  assert.equal(second.applied, false);
  assert.equal(second.duplicate, true);
  const comp = loadCompetition({ dataDir, competitionId: 'c4' });
  assert.equal(comp.dev.stars, 999, '重复裁决不得二次扣分');
  assert.equal(total(comp), 2000);
});

test('B05: 人工更正押回原裁决，总量仍守恒', () => {
  const dataDir = tmpData('b05');
  createCompetition({ dataDir, competitionId: 'c5' });
  applyVerdict({
    dataDir, competitionId: 'c5', kind: 'rev-found-defect',
    verdictId: 'orig', reason: 'x', source: 'user',
  });
  let comp = loadCompetition({ dataDir, competitionId: 'c5' });
  assert.equal(comp.dev.stars, 999);

  correctVerdict({
    dataDir, competitionId: 'c5', originalVerdictId: 'orig',
    kind: 'dev-delivered-clean', reason: 'appeal accepted',
  });
  comp = loadCompetition({ dataDir, competitionId: 'c5' });
  assert.equal(comp.dev.stars, 1000, '更正后应回到初始值');
  assert.equal(comp.rev.stars, 1000);
  assert.equal(total(comp), 2000);
  assert.ok(comp.verdicts.some((v) => v.corrects === 'orig'), '更正必须留痕');
});

test('B06: 账本损坏时抛错，不静默重置比分', () => {
  const dataDir = tmpData('b06');
  createCompetition({ dataDir, competitionId: 'c6' });
  const file = path.join(dataDir, 'competition', 'c6.json');
  fs.writeFileSync(file, '{ this is not json', 'utf8');
  assert.throws(
    () => loadCompetition({ dataDir, competitionId: 'c6' }),
    /corrupted/,
    '损坏账本必须报错，不得静默重建',
  );
});

test('B07: 非零和规则（dispute / both-fault）不转移星星', () => {
  const dataDir = tmpData('b07');
  createCompetition({ dataDir, competitionId: 'c7' });
  for (const kind of ['dispute', 'insufficient-evidence', 'both-fault']) {
    const r = applyVerdict({
      dataDir, competitionId: 'c7', kind,
      verdictId: `v-${kind}`, reason: 'x', source: 'user',
    });
    assert.equal(r.entry.delta.dev, 0, `${kind} 不得改 dev`);
    assert.equal(r.entry.delta.rev, 0, `${kind} 不得改 rev`);
  }
  const comp = loadCompetition({ dataDir, competitionId: 'c7' });
  assert.equal(comp.dev.stars, 1000);
  assert.equal(comp.rev.stars, 1000);
});

// ── 3. 整改证据表述 ──

test('A05: 整改后联合报告只给客观事实，不替角色宣称"全部解决"', async () => {
  const r = await dual('a05', [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 1;\n' } }] },
    { text: 'DEV-REPORT: done' },
    { text: 'REV\n' + FINDINGS_VERDICT },
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 2;\n' } }] },
    { text: 'DEV-REPORT: fixed F-01 by adding export' },
  ]);
  // repair 必须是客观事实（指纹/是否变化），而不是"每条 finding 已解决"的布尔
  assert.ok(r.repair && typeof r.repair.changed === 'boolean',
    'repair 必须提供客观的"代码是否变化"，而不是宣称每条已解决');
  assert.equal(r.repair.changed, true, '本轮确实改了源码，changed 应为 true');
  const report = String(r.finalReport ?? '');
  assert.ok(!/已全部解决|全部修复完成|all findings (are )?resolved|fully resolved/i.test(report),
    '联合报告不得替任何角色宣称"全部解决"');
});
