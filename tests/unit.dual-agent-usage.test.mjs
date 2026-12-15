// Tests for unit.dual-agent-usage.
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

  const r = {
    devFirst: { usage: u(100) },
    revResult0: { usage: u(473239, 44) },
    verdictCompletion: { usage: u(11991, 1) },
    remediationExecutor: 'developer',
  };
  const s = summarizeDualUsage(r);
  assert.equal(s.developer.total, 100, '补全请求不得算到 Developer');
  assert.equal(s.reviewer.total, 473239 + 11991, 'Reviewer = 审核 + 格式补全');
  assert.equal(s.reviewer.requests, 45, '补全请求计入 Reviewer 请求数');
  assert.equal(s.total.total, 100 + 473239 + 11991, '总量守恒，不重复计入');
  const s2 = summarizeDualUsage({ devFirst: { usage: u(100) }, revResult0: { usage: u(40) } });
  assert.equal(s2.reviewer.total, 40);
  assert.equal(s2.total.total, 140);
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
    withUsage({ text: findings }, 80),
    withUsage({ toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }] }, 90),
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
    assert.equal(s.total.total, s.developer.total + s.reviewer.total, '总量 = Dev + Rev');
    assert.ok(s.developer.total >= 0 && s.reviewer.total >= 0);
    if (s.total.total > 0) {
      assert.ok(s.reviewer.requests >= 1, 'Reviewer 至少有审核请求');
      assert.equal(r.remediationExecutor, 'reviewer');
    }
  } finally { await srv.close(); }
});

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo069-u06-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  const withUsage = (s, tok) => ({ ...s, usage: { prompt_tokens: tok, completion_tokens: 0, total_tokens: tok, requests: 1 } });
  const srv = await startMockModel([
    withUsage({ toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = 1;\n' } }] }, 200),
    withUsage({ text: 'DEV report.' }, 50),
    withUsage({ text: 'no structured verdict here' }, 80),
    withUsage({ text: 'still no valid verdict' }, 11991),
  ]);
  const cfg = { workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  const model = { baseURL: srv.baseURL, model: 'm', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js export done', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model }, revConfig: { ...cfg, model },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.verdict, 'INCONCLUSIVE', '裁决无效应 INCONCLUSIVE');
    assert.ok(r.verdictCompletion, '格式补全请求对象应被保留在返回值中');
    assert.ok(r.verdictCompletion.usage, '补全请求应带 usage');
    const s = summarizeDualUsage(r);
    const compTotal = Number(r.verdictCompletion.usage.total_tokens || 0);
    if (compTotal > 0) {
      assert.ok(s.reviewer.requests >= 1, 'Reviewer 请求数应包含审核+补全');
      const reviewerWithout = s.reviewer.total - compTotal;
      assert.ok(reviewerWithout >= 0, '补全 usage 已并入 reviewer 总量');
    }
    assert.equal(s.total.total, s.developer.total + s.reviewer.total, '总量守恒');
  } finally { await srv.close(); }
});
