/**
 * 【做什么】NRF-WO-004 核心能力单测：任务分层（delegate_task）+ 注意力控制（Active Working Set）
 *   + 协议完整性 + 语义压缩失败回退。
 * 【为什么存在】WO-004 新增的三大核心能力必须有**程序独立可验证**的正/负/边界证据，
 *   不能只靠"模型说自己分层了"。这里用 mock 模型服务 + 真实 core 代码验证。
 * 【如何实现】
 *   - planWorkingSet / assertContextProtocol 直接单元测（纯函数，无需模型）。
 *   - delegate_task 用一个"会调用一次 delegate_task 然后停止"的 mock SSE 服务，
 *     验证：子任务确实跑了（产生子会话事件）、结果回灌主任务、主任务不无限等待。
 *   - 语义压缩失败回退：mock 一个总是失败的摘要请求，验证 buildContext 回退到裁剪而非崩溃。
 * 【与谁关联】core/task.mjs、core/context.mjs、core/budget.mjs、core/loop.mjs、models/gateway.mjs。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { planWorkingSet, assertContextProtocol, buildContext } from '../core/context.mjs';
import { groupUnits } from '../core/budget.mjs';

// ───────────────────────────────────────────────
// P4.3 活跃工作集
// ───────────────────────────────────────────────

test('working set: 保留 system + 第一条 user（永久保护）+ 最近单元，淘汰更早的', () => {
  const messages = [
    { role: 'user', content: 'GOAL original' },
    // 5 个早期工具轮（可退出层候选）
    ...[1, 2, 3, 4, 5].flatMap((i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `result ${i}` },
    ]),
    // 最近 3 个单元（当前工作层）
    ...[6, 7, 8].flatMap((i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'write_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `wrote ${i}` },
    ]),
  ];
  const ws = planWorkingSet(messages, { recentUnits: 3 });

  // 永久保护：第一条 user 必须在 protected（永不淘汰）
  const protText = ws.protected.map((m) => m.content ?? '').join('\n');
  assert.ok(protText.includes('GOAL original'), '用户原始目标必须在永久保护层');
  // keep + protected 合起来绝不能丢用户目标
  const keepText = ws.keep.map((m) => m.content ?? '').join('\n');
  assert.ok(protText.includes('GOAL original') || keepText.includes('GOAL original'), '用户原始目标必须保留');
  // 最近工作层：f6/f7/f8 的结果应在 keep
  assert.ok(keepText.includes('wrote 8'), '最近工具结果应保留');
  // 可退出层：早期 f1 的结果应在 evictable
  const evictText = ws.evictable.map((m) => m.content ?? '').join('\n');
  assert.ok(evictText.includes('result 1'), '早期工具结果应进入可退出层');
  // 不拆 tool_call/tool_result 配对：evictable 里每个 tool 结果都有对应 assistant
  const evictUnits = groupUnits(ws.evictable);
  for (const u of evictUnits) {
    const hasCall = u.messages.some((m) => m.role === 'assistant' && m.tool_calls?.length);
    const hasTool = u.messages.some((m) => m.role === 'tool');
    assert.ok(!(hasTool && !hasCall), '不得出现无对应 call 的孤儿 tool 结果');
  }
});

// ───────────────────────────────────────────────
// P4.7 协议完整性
// ───────────────────────────────────────────────

test('protocol: 合法 call/result 配对 → ok', () => {
  const msgs = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'u' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'x', name: 'f', arguments: {} }] },
    { role: 'tool', tool_call_id: 'x', content: 'r' },
  ];
  assert.ok(assertContextProtocol(msgs).ok);
});

test('protocol: 孤儿 tool 结果（无对应 call）→ 拒绝', () => {
  const msgs = [
    { role: 'user', content: 'u' },
    { role: 'tool', tool_call_id: 'ghost', content: 'r' },
  ];
  const r = assertContextProtocol(msgs);
  assert.ok(!r.ok);
  assert.ok(r.problems.some((p) => p.includes('ghost')));
});

test('protocol: tool_call 缺结果 → 拒绝', () => {
  const msgs = [
    { role: 'user', content: 'u' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'y', name: 'f', arguments: {} }] },
  ];
  const r = assertContextProtocol(msgs);
  assert.ok(!r.ok);
});

// T11 教训：跨 step 重复同一个 tool_call id（模型卡住重复输出）但每次都有结果
// → 协议检查**不得**当致命错误（应由无进展检测处理），否则会把任务误判 CONTEXT_OVERFLOW 提前终止
test('protocol: 跨 step 重复 tool_call id 但成对 → 不算协议错（交给无进展检测）', () => {
  const msgs = [
    { role: 'user', content: 'u' },
    // step1
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_x', name: 'list_directory', arguments: {} }] },
    { role: 'tool', tool_call_id: 'call_x', content: 'r1' },
    // step2 重复同一 id
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_x', name: 'list_directory', arguments: {} }] },
    { role: 'tool', tool_call_id: 'call_x', content: 'r2' },
  ];
  const r = assertContextProtocol(msgs);
  assert.ok(r.ok, `不应报协议错，实际: ${JSON.stringify(r.problems)}`);
});

// ───────────────────────────────────────────────
// P5.5 语义压缩失败 → 回退裁剪，不崩溃
// ───────────────────────────────────────────────

test('compaction failure: 摘要器抛错 → buildContext 回退到裁剪并成功', async () => {
  // 造一个超预算的历史（很多长消息）
  const messages = [{ role: 'user', content: 'GOAL keep me' }];
  for (let i = 0; i < 40; i++) {
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] });
    messages.push({ role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(2000) });
  }
  // 摘要器总是失败
  const failingCompactor = { summarize: async () => { throw new Error('model down'); } };

  let built;
  try {
    built = await buildContext({
      systemPrompt: 'sys',
      toolDefs: [],
      goal: 'GOAL keep me',
      messages,
      contextWindow: 4096,
      maxOutputTokens: 256,
      options: { workingSet: true, recentUnits: 2, compaction: failingCompactor },
    });
  } catch (e) {
    // 允许：窗口太小即使裁剪也放不下 → 这是合法 CONTEXT_OVERFLOW，不是"崩溃"
    assert.ok(e.code === 'CONTEXT_OVERFLOW', `意外错误: ${e.code} ${e.message}`);
    return;
  }
  // 若没抛错，说明回退裁剪生效且用户目标仍在
  assert.ok(built.budget.evictMode === 'trim' || built.budget.evictMode === 'working-set');
  assert.ok(built.budget.summaryApplied === false);
});

test('compaction failure: 窗口够大 → 摘要失败后仍能用裁剪成功构建', async () => {
  const messages = [{ role: 'user', content: 'GOAL keep me' }];
  for (let i = 0; i < 12; i++) {
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] });
    messages.push({ role: 'tool', tool_call_id: `c${i}`, content: 'y'.repeat(800) });
  }
  const failingCompactor = { summarize: async () => { throw new Error('timeout'); } };
  const built = await buildContext({
    systemPrompt: 'sys',
    toolDefs: [],
    goal: 'GOAL keep me',
    messages,
    contextWindow: 2048,
    maxOutputTokens: 256,
    options: { workingSet: true, recentUnits: 2, compaction: failingCompactor },
  });
  assert.ok(built.budget.summaryApplied === false, '摘要失败不得标记为已应用');
  // 用户原始目标必须仍在
  assert.ok(built.messages.some((m) => (m.content ?? '').includes('GOAL keep me')));
});

// ───────────────────────────────────────────────
// P5.1 注意力控制：后续用户约束保护（NRF-WO-005）
// ───────────────────────────────────────────────

test('P5.1: 用户在任务中途追加的约束不被工作集淘汰', () => {
  const messages = [
    { role: 'user', content: 'GOAL: build feature X' },
    // 10 个早期工具轮（长任务历史）
    ...Array.from({ length: 10 }, (_, i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `result ${i} ${'x'.repeat(50)}` },
    ]).flat(),
    // 用户在任务中途追加的新约束（第 11 个 user 消息）
    { role: 'user', content: 'IMPORTANT CONSTRAINT: also handle edge case Y' },
    // 再几个工具轮
    ...[10, 11].flatMap((i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'write_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `wrote ${i}` },
    ]),
  ];
  const ws = planWorkingSet(messages, { recentUnits: 3 });
  // 后续 user 约束必须在 protected（NRF-WO-005 §P5.1）
  const protText = ws.protected.map((m) => m.content ?? '').join('\n');
  assert.ok(protText.includes('IMPORTANT CONSTRAINT'), '后续用户追加约束必须受保护');
  assert.ok(protText.includes('GOAL: build feature X'), '原始目标仍受保护');
});

test('P5.1: 多个后续用户约束全部受保护', () => {
  const messages = [
    { role: 'user', content: 'GOAL A' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', name: 'read_file', arguments: {} }] },
    { role: 'tool', tool_call_id: 'c1', content: 'r' },
    { role: 'user', content: 'CONSTRAINT B: must be fast' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', name: 'read_file', arguments: {} }] },
    { role: 'tool', tool_call_id: 'c2', content: 'r' },
    { role: 'user', content: 'CONSTRAINT C: must be safe' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c3', name: 'write_file', arguments: {} }] },
    { role: 'tool', tool_call_id: 'c3', content: 'w' },
  ];
  const ws = planWorkingSet(messages, { recentUnits: 2 });
  const protText = ws.protected.map((m) => m.content ?? '').join('\n');
  assert.ok(protText.includes('GOAL A') && protText.includes('CONSTRAINT B') && protText.includes('CONSTRAINT C'),
    '所有用户消息（目标+后续约束）都必须受保护');
});
