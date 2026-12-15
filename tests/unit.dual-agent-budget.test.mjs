// Tests for unit.dual-agent-budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { TaskState } from '../core/contracts.mjs';

function makeWs(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `dual-budget-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'export const value = 1;\n');
  return ws;
}
const model = (srv, id) => ({ baseURL: srv.baseURL, model: id, contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' });

test('B01: Reviewer 固定预算 + 禁用扩展，持续调查耗尽预算 → FAILED(非 COMPLETED) → INCONCLUSIVE，不伪造 PASS/不进整改', async () => {
  const ws = makeWs('b01');
  let devCount = 0;
  const srv = await startMockModel((i, body) => {
    if (body.model === 'rev') {
      return { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] };
    }
    if (devCount === 0) { devCount++; return { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const value = 1;\n' } }] }; }
    return { text: 'DEV first report: implemented value=1.' };
  });
  const base = { workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 3, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js exporting value=1', devCtx: null, revCtx: null,
      devConfig: { ...base, model: model(srv, 'dev') },
      revConfig: { ...base, model: model(srv, 'rev') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r._diag.rev.maxSteps, 3, '审核实际生效预算 = revConfig.maxSteps（普通任务预算）');
    assert.equal(r._diag.rev.budgetExtensions, 0, '审核禁用动态扩展');
    assert.equal(r.revResult0.state, TaskState.FAILED, 'Reviewer 持续调查未收敛，耗尽固定预算后必须 FAILED');
    assert.equal(r.verdict, 'INCONCLUSIVE', '审核未收敛且无有效裁决 → INCONCLUSIVE，绝不 PASS');
    assert.ok(!r.devSecond, 'INCONCLUSIVE 不应触发整改轮');
  } finally { await srv.close(); }
});

test('B02: Reviewer 预算内一步产出有效 PASS 裁决 → COMPLETED + verdict=PASS', async () => {
  const ws = makeWs('b02');
  const pass = '{"verdict":"PASS","findings":[],"checks":["syntax"]}\nLooks good.';
  let devCount = 0;
  const srv = await startMockModel((i, body) => {
    if (body.model === 'rev') {
      return { text: pass };
    }
    if (devCount === 0) { devCount++; return { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const value = 1;\n' } }] }; }
    return { text: 'DEV first report: implemented value=1.' };
  });
  const base = { workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 3, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js exporting value=1', devCtx: null, revCtx: null,
      devConfig: { ...base, model: model(srv, 'dev') },
      revConfig: { ...base, model: model(srv, 'rev') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.revResult0.state, TaskState.COMPLETED, '预算内一步给出有效裁决应 COMPLETED');
    assert.equal(r.verdict, 'PASS', '有效 PASS 裁决应保留');
    assert.ok(!r.devSecond, 'PASS 不进整改');
  } finally { await srv.close(); }
});

test('B03: Reviewer 耗尽预算且无 JSON 裁决 → 不允许 PASS，返回 INCONCLUSIVE', async () => {
  const ws = makeWs('b03');
  let devCount = 0;
  let revCount = 0;
  const srv = await startMockModel((i, body) => {
    if (body.model === 'rev') {
      const n = revCount++;
      if (n === 0) return { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] };
      if (n === 1) return { text: 'I think the code seems okay but I am not sure.' };
      return { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] };
    }
    if (devCount === 0) { devCount++; return { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const value = 1;\n' } }] }; }
    return { text: 'DEV first report: implemented value=1.' };
  });
  const base = { workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 4, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js exporting value=1', devCtx: null, revCtx: null,
      devConfig: { ...base, model: model(srv, 'dev') },
      revConfig: { ...base, model: model(srv, 'rev') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.notEqual(r.verdict, 'PASS', '无有效 JSON 裁决绝不允许 PASS');
    assert.equal(r.verdict, 'INCONCLUSIVE', '无裁决证据 → INCONCLUSIVE');
  } finally { await srv.close(); }
});
