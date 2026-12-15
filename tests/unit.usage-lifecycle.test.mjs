// Tests for unit.usage-lifecycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyUsage, mergeUsage, normalizeUsageStatus, toDisplayUsage, UsageStatus } from '../core/usage.mjs';
import { summarizeDualUsage } from '../core/task.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('T1: emptyUsage 初始为 pending，不是 measured', () => {
  const u = emptyUsage();
  assert.equal(u.status, UsageStatus.PENDING);
  assert.equal(u.source, 'unavailable', '旧 source 字段不伪称 measured');
  assert.equal(u.total_tokens, 0);
  assert.equal(u.requests, 0);
  const d = toDisplayUsage(u);
  assert.equal(d.status, 'pending');
  assert.equal(d.totalTokens, 0);
});

test('T2: 失败请求状态 failed，不标 measured', () => {
  const u = normalizeUsageStatus(emptyUsage(), { requestIssued: true, failed: true, hasMeasuredUsage: false });
  assert.equal(u.status, UsageStatus.FAILED);
  assert.equal(u.source, 'unavailable');
});

test('T3: 成功但无 usage → unavailable（非 measured、非 pending）', () => {
  const u = normalizeUsageStatus(emptyUsage(), { requestIssued: true, hasMeasuredUsage: false });
  assert.equal(u.status, UsageStatus.UNAVAILABLE);
});

test('T4: 多次请求部分有 usage → partial', () => {
  const u = normalizeUsageStatus(
    { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, requests: 2 },
    { requestIssued: true, hasMeasuredUsage: true, measuredCount: 1, totalCount: 2 }
  );
  assert.equal(u.status, UsageStatus.PARTIAL);
  assert.equal(u.source, 'measured', 'source 保留兼容语义（部分测量仍标 measured）');
});

test('T5: mergeUsage 单次请求 measured', () => {
  const u = mergeUsage({ prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, requests: 1, source: 'measured' });
  assert.equal(u.total_tokens, 30);
  assert.equal(u.requests, 1);
  assert.equal(u.status, UsageStatus.MEASURED);
});

test('T6: mergeUsage 多次请求逐字段累加（格式重试场景）', () => {
  const first = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, requests: 2, source: 'measured' };
  const retry = { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60, requests: 1, source: 'measured' };
  const u = mergeUsage(first, retry);
  assert.equal(u.prompt_tokens, 150);
  assert.equal(u.completion_tokens, 30);
  assert.equal(u.total_tokens, 180);
  assert.equal(u.requests, 3, '首次2次 + 重试1次 = 3');
  assert.equal(u.status, UsageStatus.MEASURED);
});

test('T7: mergeUsage 首次有 usage、重试无 usage → partial 不丢首次', () => {
  const first = { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100, requests: 1, source: 'measured' };
  const retry = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 1, source: 'unavailable' };
  const u = mergeUsage(first, retry);
  assert.equal(u.total_tokens, 100, '首次 usage 不丢');
  assert.equal(u.requests, 2);
  assert.equal(u.status, UsageStatus.PARTIAL);
});

test('T8: mergeUsage 全无 usage → unavailable（零值不伪 measured）', () => {
  const u = mergeUsage({ requests: 1, source: 'unavailable' }, { requests: 1, source: 'unavailable' });
  assert.equal(u.total_tokens, 0);
  assert.equal(u.source, 'unavailable');
  assert.equal(u.status, UsageStatus.UNAVAILABLE);
});

test('T9: toDisplayUsage 输出统一 camelCase 结构 + 状态', () => {
  const d = toDisplayUsage({ prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, requests: 1, source: 'measured' });
  assert.deepEqual(d, {
    promptTokens: 10, completionTokens: 20, totalTokens: 30,
    requests: 1, source: 'measured', status: 'measured',
  });
});

test('T10: summarizeDualUsage 分角色聚合 + 状态字段不破坏兼容', () => {
  const s = summarizeDualUsage({
    devFirst: { usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60, requests: 1, source: 'measured' } },
    revResult0: { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25, requests: 1, source: 'measured' } },
    remediationExecutor: 'developer',
  });
  assert.equal(s.developer.total, 60, '旧字段 total 保留');
  assert.equal(s.reviewer.total, 25);
  assert.equal(s.total.total, 85);
  assert.equal(s.developer.source, 'measured', '新增 source 字段');
  assert.equal(s.reviewer.status, 'measured', '新增 status 字段');
  const s0 = summarizeDualUsage({});
  assert.equal(s0.total.status, 'pending', '零值不标 measured');
});

test('T11: summarizeDualUsage 部分无 usage → partial/unavailable 状态正确', () => {
  const s = summarizeDualUsage({
    devFirst: { usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60, requests: 2, source: 'measured' } },
    revResult0: { usage: { requests: 1, source: 'unavailable' } },
  });
  assert.equal(s.developer.total, 60);
  assert.equal(s.developer.status, 'measured');
  assert.equal(s.reviewer.total, 0);
  assert.equal(s.reviewer.status, 'unavailable', 'Reviewer 请求失败不标 measured');
});

test('T12: loop.mjs 初始 usage 用 emptyUsage（不硬编码 measured）', () => {
  const loop = fs.readFileSync(path.join(repoRoot, 'core/loop.mjs'), 'utf8');
  assert.ok(/const usageTotal = emptyUsage\(\)/.test(loop), '初始 usage 必须用 emptyUsage()');
  assert.ok(!/requests: 0, source: 'measured'/.test(loop), '不得出现零值标 measured 的硬编码');
});

test('T13: arbitration.mjs 重试累计（不只用 task2）', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'core/arbitration.mjs'), 'utf8');
  assert.ok(/mergeUsage\(task\?\.usage,\s*task2\?\.usage\)/.test(src),
    '重试必须累计首次 task.usage + 重试 task2.usage');
});

test('T14: GUI 分角色 Token 展示接线', () => {
  const app = fs.readFileSync(path.join(repoRoot, 'gui/public/static/app.js'), 'utf8');
  assert.ok(app.includes('usageDisplay'), '仲裁面板展示仲裁 usage');
  assert.ok(/fmt\(t\('champ\.tokDev'\), usage\.developer\)/.test(app), '展示 Developer Token');
  assert.ok(/fmt\(t\('champ\.tokRev'\), usage\.reviewer\)/.test(app), '展示 Reviewer Token');
  assert.ok(/fmt\(t\('champ\.tokTotal'\), usage\.total\)/.test(app), '展示 Total Token');
  assert.ok(app.includes("tokDev: '开发者'") && app.includes("tokRev: '审核者'") && app.includes("tokTotal: '总计'"),
    '中文词条为全中文角色名');
});

test('T15: 超时/HTTP失败/取消 → failed 或 pending，绝不 measured', () => {
  for (const scenario of [
    { requestIssued: false, failed: false },
    { requestIssued: true, failed: true },
  ]) {
    const u = normalizeUsageStatus(emptyUsage(), scenario);
    assert.notEqual(u.status, UsageStatus.MEASURED, '失败/取消不得标 measured');
  }
});

test('T16: 真实仲裁格式重试——首次+重试 usage 全部累计（不漏算首次）', async () => {
  const { startMockModel } = await import('./helpers/mock-model-server.mjs');
  const { runArbitration } = await import('../core/arbitration.mjs');
  const { createWorkspaceGuard } = await import('../runtime/paths.mjs');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo078-arb-retry-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'export const done = true;\n');
  const withUsage = (s, tok) => ({ ...s, usage: { prompt_tokens: tok, completion_tokens: 0, total_tokens: tok, requests: 1, source: 'measured' } });
  const srv = await startMockModel([
    withUsage({ text: 'this is not a structured verdict' }, 111),
    withUsage({ text: 'VERDICT: reviewer\nREASON: bug confirmed\nEVIDENCE: src/app.js:1 test failed' }, 222),
  ]);
  try {
    const r = await runArbitration({
      dataDir: path.join(ws, 'data'), workspace: createWorkspaceGuard(ws),
      model: { baseURL: srv.baseURL, model: 'arb-model', contextWindow: 16384, maxOutputTokens: 4096, provider: 'openai' },
      requirement: 'export done', reviewerClaim: 'export missing', developerRebuttal: '',
    });
    assert.equal(r.ok, true, '重试应得到有效裁决');
    assert.equal(r.verdict, 'reviewer');
    assert.ok(r.usage, 'usage 应存在');
    assert.equal(r.usage.total_tokens, 333, '首次+重试 Token 累计，不漏算首次');
    assert.equal(r.usage.requests, 2, '两次真实请求都计入');
    assert.equal(r.usage.status, UsageStatus.MEASURED);
  } finally {
    await srv.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
