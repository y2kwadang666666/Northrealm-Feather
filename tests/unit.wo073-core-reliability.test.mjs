// Tests for unit.wo073-core-reliability.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { resolveAdaptiveExecution, planTaskAssignment } from '../core/adaptive.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { TaskState } from '../core/contracts.mjs';

const mkProfile = (name, b) => ({
  name, location: 'local', available: 'available', paramKnown: true,
  paramTotalB: b, paramActiveB: b, modelType: 'dense', contextWindow: 32768,
  baseURL: 'http://127.0.0.1:11434/v1', modelId: name,
});

test('A1: capabilityRank 跨作用域修复 — 3 本地模型困难任务不再崩溃，exec/rev 正确', () => {
  const profiles = [mkProfile('a-27b', 27), mkProfile('b-14b', 14), mkProfile('c-9b', 9)];
  const r = resolveAdaptiveExecution({
    goal: '实现一个复杂的分布式任务调度系统，包含多模块重构与全面测试',
    profiles, hints: {},
  });
  assert.equal(r.mode, 'dual', '困难任务应进双 Agent');
  assert.equal(r.executorName, 'a-27b', '执行者应为最强本地模型');
  assert.equal(r.reviewerName, 'b-14b', '审核者应为次强本地模型（非执行者）');
  const p = planTaskAssignment({ goal: '复杂架构重构', profiles, hints: {} });
  assert.equal(p.zone, 'hard');
  assert.equal(p.primaryName, 'a-27b');
});

test('A2: 首轮审核 FAILED(预算耗尽) 后补全返回 PASS 不得放行 → INCONCLUSIVE', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo073-a2-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'export const value = 1;\n');
  let devCount = 0;
  let revCount = 0;
  let completionSeen = false;
  const PASS = '{"verdict":"PASS","findings":[],"checks":["syntax"]}';
  const srv = await startMockModel((i, body) => {
    const msgs = body.messages || [];
    const isCompletion = msgs.some((m) => String(m.content || '').includes('did not contain a VALID machine-readable verdict'));
    if (body.model === 'rev') {
      if (isCompletion) {
        completionSeen = true;
        return { text: PASS };
      }
      revCount++;
      return { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] };
    }
    if (devCount === 0) {
      devCount++;
      return { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const value = 1;\n' } }] };
    }
    return { text: 'DEV first report: implemented value=1.' };
  });
  const base = { workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 3, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js exporting value=1', devCtx: null, revCtx: null,
      devConfig: { ...base, model: { baseURL: srv.baseURL, model: 'dev', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      revConfig: { ...base, model: { baseURL: srv.baseURL, model: 'rev', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.ok(completionSeen, '补全请求应被触发（首轮无有效裁决）');
    assert.equal(r.revResult0.state, TaskState.FAILED, '首轮审核耗尽固定预算 → FAILED');
    assert.notEqual(r.verdict, 'PASS', '首轮 FAILED 后补全的 PASS 绝不能被采信');
    assert.equal(r.verdict, 'INCONCLUSIVE', '未审完 → INCONCLUSIVE（Fail-Closed）');
    assert.ok(!r.devSecond, 'INCONCLUSIVE 不触发整改轮');
  } finally {
    await srv.close();
  }
});

test('A3: 同 modelId+端点不同 name 的别名不得被当独立审核模型', () => {
  const hardGoal = '实现一个复杂的分布式任务调度系统，包含多模块重构与全面测试';
  const aliasProfiles = [mkProfile('alpha', 27), { ...mkProfile('beta', 27), modelId: 'qwen3.5:9b' }];
  aliasProfiles[0].modelId = 'qwen3.5:9b';
  const r = resolveAdaptiveExecution({ goal: hardGoal, profiles: aliasProfiles, hints: {} });
  assert.equal(r.mode, 'dual');
  assert.equal(r.reviewerName, r.executorName,
    `别名不得被当独立审核模型，exec=${r.executorName} rev=${r.reviewerName}`);
  assert.ok(r.reasons.some((x) => x.includes('独立 Session')),
    '应明确标注"同模型 + 独立 Session"而非"另一个本地模型"');
});
