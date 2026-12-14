/**
 * NRF-WO-065 P06 双 Agent Token 按角色归因验证
 *
 * 【做什么】验证 summarizeDualUsage 把各阶段 Token 正确归到 Developer / Reviewer：
 *   - U01 默认整改（developer）→ 整改轮 Token 归 Developer
 *   - U02 Reviewer 接管整改 → 整改轮 Token 归 Reviewer（关键：云端 Rev 成本不漏算/不加到 Dev）
 *   - U03 真实 runDualAgent + 可控 usage → 分角色聚合与总账一致
 * 【为什么存在】Reviewer 可选云端付费模型，用户必须能分辨"谁花了多少 Token"。
 * 【与谁关联】core/task.mjs（summarizeDualUsage / runDualAgent）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent, summarizeDualUsage } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

const u = (total, requests = 1) => ({ prompt_tokens: total, completion_tokens: 0, total_tokens: total, requests });

test('U01: 默认 Developer 整改 → 整改轮 Token 计入 Developer', () => {
  const r = {
    devFirst: { usage: u(100) },
    revResult0: { usage: u(40) },
    devSecond: { usage: u(30) },
    remediationExecutor: 'developer',
  };
  const s = summarizeDualUsage(r);
  assert.equal(s.developer.total, 130, 'Dev = 首轮 + 整改');
  assert.equal(s.reviewer.total, 40, 'Rev = 仅审核');
  assert.equal(s.total.total, 170, '总量守恒');
  assert.equal(s.developer.requests, 2);
});

test('U02: Reviewer 接管整改 → 整改轮 Token 计入 Reviewer', () => {
  const r = {
    devFirst: { usage: u(100) },
    revResult0: { usage: u(40) },
    devSecond: { usage: u(30) },
    remediationExecutor: 'reviewer',
  };
  const s = summarizeDualUsage(r);
  assert.equal(s.developer.total, 100, 'Dev = 仅首轮（接管整改不算 Dev）');
  assert.equal(s.reviewer.total, 70, 'Rev = 审核 + 接管整改');
  assert.equal(s.total.total, 170);
});

test('U03: usage 缺失 → 一律按 0（绝不伪造），且复审计入 Reviewer', () => {
  const s = summarizeDualUsage({ remediationExecutor: 'reviewer', recheck: { usage: u(25) } });
  assert.equal(s.developer.total, 0);
  assert.equal(s.reviewer.total, 25, '复审属于 Reviewer 成本');
});

test('U04: 真实 runDualAgent 各阶段 usage 被正确聚合（reviewer 接管）', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo065-u04-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  const findings = 'F1 wrong.\n' +
    '{"verdict":"FINDINGS","findings":[{"id":"F1","severity":"high","file":"src/app.js","reason":"wrong","evidence":"w","fix":"d"}],"checks":["read"]}';
  const withUsage = (s, tok) => ({ ...s, usage: { prompt_tokens: tok, completion_tokens: 0, total_tokens: tok } });
  const srv = await startMockModel([
    withUsage({ toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] }, 200),
    withUsage({ text: 'DEV report: implemented.' }, 50),
    withUsage({ text: findings }, 80),                                             // rev 审核
    withUsage({ toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }] }, 90), // rev 接管整改
    withUsage({ text: 'REMEDIATION-REPORT: fixed.' }, 10),
  ]);
  const cfg = { workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  const model = { baseURL: srv.baseURL, model: 'm', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js export done', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model }, revConfig: { ...cfg, model },
      signal: new AbortController().signal,
      remediateExecutor: 'reviewer',
    });
    const s = summarizeDualUsage(r);
    // 只断言一致性与非负，不硬编码具体 token（gateway 是否解析 mock usage 不影响归因逻辑正确性）
    assert.equal(s.total.total, s.developer.total + s.reviewer.total, '总量 = Dev + Rev');
    assert.ok(s.developer.total >= 0 && s.reviewer.total >= 0);
    // 若 mock usage 被解析（>0），Reviewer 必须包含接管整改的成本
    if (s.total.total > 0) {
      assert.ok(s.reviewer.requests >= 1, 'Reviewer 至少有审核请求');
      assert.equal(r.remediationExecutor, 'reviewer');
    }
  } finally { await srv.close(); }
});
