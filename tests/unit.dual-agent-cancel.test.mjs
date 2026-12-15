// Tests for unit.dual-agent-cancel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { TaskState } from '../core/contracts.mjs';

function makeWs() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-cancel-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return ws;
}

test('WO068-C01: 取消时 Developer 与 Reviewer 的在途请求都终止，且不再进入整改', async () => {
  const ws = makeWs();
  const epA = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }], delayMs: 1500 },
    { text: 'DEV should not be used for review.', delayMs: 1500 },
    { text: 'No remediation after cancel.', delayMs: 1500 },
  ], { modelId: 'dev-cancel-A' });
  const epB = await startMockModel([
    { text: 'Reviewer verdict should not be reached.', delayMs: 1500 },
    { text: 'No review completion after cancel.', delayMs: 1500 },
    { text: 'No recheck after cancel.', delayMs: 1500 },
  ], { modelId: 'rev-cancel-B' });

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 300);
  const cfg = {
    workspace: createWorkspaceGuard(ws),
    dataDir: path.join(ws, 'data'),
    maxSteps: 8,
    contextWindow: 16384,
    maxOutputTokens: 4096,
    timeoutMs: 20000,
  };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js with a deterministic cancel test',
      devCtx: null,
      revCtx: null,
      devConfig: { ...cfg, model: { baseURL: epA.baseURL, model: 'dev-cancel-A', contextWindow: 16384, maxOutputTokens: 4096, provider: 'openai' } },
      revConfig: { ...cfg, model: { baseURL: epB.baseURL, model: 'rev-cancel-B', contextWindow: 16384, maxOutputTokens: 4096, provider: 'openai' } },
      signal: ac.signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.devFirst.state, TaskState.CANCELLED, 'Developer 首轮应被取消');
    if (r.revResult0) {
      assert.notEqual(r.revResult0.state, TaskState.COMPLETED, 'Reviewer 不得在取消后伪装成完成');
    }
    assert.ok(!r.devSecond || r.devSecond.state === TaskState.CANCELLED || r.devSecond.state === TaskState.PENDING, '取消后不应产生已完成整改轮');
    assert.equal(r.verdict, 'INCONCLUSIVE', '取消不得伪装成 PASS');
    assert.ok(epA.requests.length >= 1, 'Developer 端点应收到真实请求');
    assert.ok(epA.requests.every((q) => q.body.model === 'dev-cancel-A'));
    if (epB.requests.length) assert.ok(epB.requests.every((q) => q.body.model === 'rev-cancel-B'));
  } finally {
    clearTimeout(timer);
    ac.abort();
    await epA.close();
    await epB.close();
  }
});

const findings = 'F1 wrong export.\n' +
  '{"verdict":"FINDINGS","findings":[{"id":"F1","severity":"high","file":"src/app.js",' +
  '"reason":"wrong export","evidence":"line 1","fix":"export done"}],"checks":["read"]}';

function baseCfg(ws) {
  return {
    workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'),
    maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 20000,
  };
}

test('WO069-P03-1: Reviewer 审核期间取消——审核在途请求终止，不进入整改，不伪造 PASS', async () => {
  const ws = makeWs();
  const ac = new AbortController();
  const epDev = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV report done.' },
  ], { modelId: 'dev-p03-1' });
  const epRev = await startMockModel([
    { text: findings, delayMs: 1500 },
  ], { modelId: 'rev-p03-1' });
  let revoked = false;
  const onEvent = (ev) => {
    if (ev.type === 'model.request' && !revoked && ev.data?.model === 'rev-p03-1') {
      revoked = true;
      setTimeout(() => ac.abort(), 100);
    }
  };
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: { baseURL: epDev.baseURL, model: 'dev-p03-1', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      revConfig: { ...cfg, model: { baseURL: epRev.baseURL, model: 'rev-p03-1', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      signal: ac.signal, onEvent, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.devFirst.state, TaskState.COMPLETED, 'Dev 首轮应已完成');
    assert.ok(revoked, 'Reviewer 审核请求应已发出');
    assert.ok(epRev.requests.length >= 1, 'Reviewer 审核端点应收到真实请求（在途证据）');
    assert.notEqual(r.revResult0.state, TaskState.COMPLETED, '被取消的审核不得伪装完成');
    assert.ok(!r.devSecond, '取消后不得进入整改');
    assert.notEqual(r.verdict, 'PASS', '取消不得伪造 PASS');
  } finally { ac.abort(); await epDev.close(); await epRev.close(); }
});

test('WO069-P03-2: Reviewer 授权接管整改期间取消——整改在途终止，不得伪造完成', async () => {
  const ws = makeWs();
  const ac = new AbortController();
  const epDev = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV report.' },
  ], { modelId: 'dev-p03-2' });
  const epRev = await startMockModel((i) => {
    if (i === 0) return { text: findings };
    return { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }], delayMs: 1500 };
  }, { modelId: 'rev-p03-2' });
  let remediationRequested = false;
  const onEvent = (ev) => {
    if (ev.type === 'model.request' && ev.data?.model === 'rev-p03-2') {
      if (epRev.requests.length >= 2 && !remediationRequested) {
        remediationRequested = true;
        setTimeout(() => ac.abort(), 100);
      }
    }
  };
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js export done', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: { baseURL: epDev.baseURL, model: 'dev-p03-2', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      revConfig: { ...cfg, model: { baseURL: epRev.baseURL, model: 'rev-p03-2', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      signal: ac.signal, onEvent, remediateExecutor: 'reviewer', revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.devFirst.state, TaskState.COMPLETED);
    assert.equal(r.remediationExecutor, 'reviewer', '接管整改执行者应为 reviewer');
    assert.ok(remediationRequested, 'Reviewer 接管整改请求应已发出');
    assert.ok(epRev.requests.length >= 2, 'Reviewer 端点应收到审核+整改两类请求');
    assert.ok(!r.devSecond || r.devSecond.state !== TaskState.COMPLETED, '被取消的整改不得伪装完成');
    assert.notEqual(r.verdict, 'PASS');
  } finally { ac.abort(); await epDev.close(); await epRev.close(); }
});

test('WO069-P03-3: 阶段之间取消（Dev 完成、Rev 未开始）——不启动审核，不伪造 PASS', async () => {
  const ws = makeWs();
  const ac = new AbortController();
  const epDev = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV report done.' },
  ], { modelId: 'dev-p03-3' });
  const epRev = await startMockModel([{ text: findings }], { modelId: 'rev-p03-3' });
  const onEvent = (ev) => {
    if (ev.type === 'task.completed') ac.abort();
  };
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: { baseURL: epDev.baseURL, model: 'dev-p03-3', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      revConfig: { ...cfg, model: { baseURL: epRev.baseURL, model: 'rev-p03-3', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      signal: ac.signal, onEvent, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.devFirst.state, TaskState.COMPLETED);
    assert.ok(epRev.requests.length === 0, '阶段之间取消后不应启动 Reviewer 请求');
    assert.ok(!r.devSecond, '不得进入整改');
    assert.notEqual(r.verdict, 'PASS', '取消不得伪造 PASS');
  } finally { ac.abort(); await epDev.close(); await epRev.close(); }
});

test('WO069-P03-4: 在途请求确实收到 AbortSignal（gateway 取消前置检查）', async () => {
  const ep = await startMockModel([{ text: 'should not be called' }], { modelId: 'never' });
  const ac = new AbortController();
  ac.abort();
  try {
    const { chatStream } = await import('../models/gateway.mjs');
    let threw = false;
    try {
      await chatStream({
        baseURL: ep.baseURL, model: 'never', provider: 'ollama',
        messages: [{ role: 'user', content: 'x' }],
        signal: ac.signal,
      });
    } catch (e) {
      threw = true;
      assert.match(String(e?.code || e?.message || e), /CANCELLED|取消/i, '应抛 CANCELLED');
    }
    assert.ok(threw, '前置取消必须抛错，不得发出请求');
    assert.equal(ep.requests.length, 0, '前置取消不应产生任何模型请求');
  } finally { await ep.close(); }
});
