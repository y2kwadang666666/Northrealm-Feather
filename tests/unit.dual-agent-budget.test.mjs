/**
 * NRF-WO-070 P02 执行边界收口 —— 确定性测试
 *
 * 【做什么】用可控模型响应驱动**真实生产路径**（runDualAgent → runTask → loop）验证：
 *   - B01 Reviewer 审核使用"普通任务固定预算"：实际生效预算 = revConfig.maxSteps，
 *     且 budgetExtensions=0（禁用动态扩展）。Reviewer 持续调查（反复 read_file）耗尽
 *     该固定预算后，runTask 返回 FAILED（非 COMPLETED），verdict 必须 INCONCLUSIVE，
 *     绝不伪造 PASS、不进入整改（审核无法完成 → 如实交付）。
 *   - B02 Reviewer 在预算内一步产出有效 PASS 裁决 → 正常 COMPLETED，verdict=PASS。
 *   - B03 Reviewer 耗尽预算且无任何 JSON 裁决 → 不允许 PASS，返回 INCONCLUSIVE。
 * 【为什么存在】WO-069 发现 Reviewer 审核被动态扩展至 44 步（12→24→48），原因是
 *   detectWorkProgress 的只读信号（读不同文件→不同结果哈希、调用≥8次零失败）对只读审核极易命中。
 *   本测试验证 P01 修复：审核用固定预算（不扩展）、达上限走 FAILED→INCONCLUSIVE，
 *   复用现有 step_budget / 空回答终止机制，不新增预算系统。
 * 【契约要点】不依赖内部终止原因的具体值（step_budget_exhausted 或 empty_answer 都是
 *   "预算/空回答耗尽"的 FAILED 终态）；关键是 Reviewer 不收敛时不得 COMPLETED+PASS。
 * 【与谁关联】core/task.mjs::runDualAgent、core/loop.mjs 的动态预算扩展与空回答守卫、
 *   tests/helpers/mock-model-server.mjs（fn 形态动态响应）。
 */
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
  // 按 model 区分 dev/rev 各自独立计数（Developer 步数不固定：write_file 后 loop 会再确认）。
  // Developer：第一步写文件，之后完成报告；Reviewer：反复 read_file 持续调查 → 耗尽固定预算。
  let devCount = 0;
  const srv = await startMockModel((i, body) => {
    if (body.model === 'rev') {
      return { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] }; // 持续调查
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
    // 1. 审核实际生效预算 = 固定 maxSteps，且禁用扩展（修复的核心契约）
    assert.equal(r._diag.rev.maxSteps, 3, '审核实际生效预算 = revConfig.maxSteps（普通任务预算）');
    assert.equal(r._diag.rev.budgetExtensions, 0, '审核禁用动态扩展');
    // 2. Reviewer 未收敛 → 必须 FAILED（不是 COMPLETED）
    assert.equal(r.revResult0.state, TaskState.FAILED, 'Reviewer 持续调查未收敛，耗尽固定预算后必须 FAILED');
    // 3. 绝不伪造 PASS：verdict 必须 INCONCLUSIVE
    assert.equal(r.verdict, 'INCONCLUSIVE', '审核未收敛且无有效裁决 → INCONCLUSIVE，绝不 PASS');
    // 4. 不进入整改轮（无 FINDINGS）
    assert.ok(!r.devSecond, 'INCONCLUSIVE 不应触发整改轮');
  } finally { await srv.close(); }
});

test('B02: Reviewer 预算内一步产出有效 PASS 裁决 → COMPLETED + verdict=PASS', async () => {
  const ws = makeWs('b02');
  const pass = '{"verdict":"PASS","findings":[],"checks":["syntax"]}\nLooks good.';
  // 用 fn 形态按 model 字段区分 dev/rev 各自独立计数，避免"Developer 步数不定"导致
  // 共享全局 index 错位（Developer write_file 后 loop 会再问"完成吗"，步数不固定）。
  // Developer：第一步写文件，之后给完成报告；Reviewer：直接给有效 PASS（文本即完成）。
  let devCount = 0;
  const srv = await startMockModel((i, body) => {
    if (body.model === 'rev') {
      return { text: pass }; // Reviewer 一步给出有效 PASS
    }
    // Developer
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
      if (n === 1) return { text: 'I think the code seems okay but I am not sure.' }; // 无 verdict JSON
      return { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] }; // 继续调查 → 耗尽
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
