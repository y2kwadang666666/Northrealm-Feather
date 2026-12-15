// Tests for unit.task.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { planWorkingSet, assertContextProtocol, buildContext } from '../core/context.mjs';
import { groupUnits } from '../core/budget.mjs';
import { normalizeForProgress, resultHash, detectABLoop } from '../core/loop.mjs';


test('working set: 保留 system + 第一条 user（永久保护）+ 最近单元，淘汰更早的', () => {
  const messages = [
    { role: 'user', content: 'GOAL original' },
    ...[1, 2, 3, 4, 5].flatMap((i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `result ${i}` },
    ]),
    ...[6, 7, 8].flatMap((i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'write_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `wrote ${i}` },
    ]),
  ];
  const ws = planWorkingSet(messages, { recentUnits: 3 });

  const protText = ws.protected.map((m) => m.content ?? '').join('\n');
  assert.ok(protText.includes('GOAL original'), '用户原始目标必须在永久保护层');
  const keepText = ws.keep.map((m) => m.content ?? '').join('\n');
  assert.ok(protText.includes('GOAL original') || keepText.includes('GOAL original'), '用户原始目标必须保留');
  assert.ok(keepText.includes('wrote 8'), '最近工具结果应保留');
  const evictText = ws.evictable.map((m) => m.content ?? '').join('\n');
  assert.ok(evictText.includes('result 1'), '早期工具结果应进入可退出层');
  const evictUnits = groupUnits(ws.evictable);
  for (const u of evictUnits) {
    const hasCall = u.messages.some((m) => m.role === 'assistant' && m.tool_calls?.length);
    const hasTool = u.messages.some((m) => m.role === 'tool');
    assert.ok(!(hasTool && !hasCall), '不得出现无对应 call 的孤儿 tool 结果');
  }
});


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

test('protocol: 跨 step 重复 tool_call id 但成对 → 不算协议错（交给无进展检测）', () => {
  const msgs = [
    { role: 'user', content: 'u' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_x', name: 'list_directory', arguments: {} }] },
    { role: 'tool', tool_call_id: 'call_x', content: 'r1' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_x', name: 'list_directory', arguments: {} }] },
    { role: 'tool', tool_call_id: 'call_x', content: 'r2' },
  ];
  const r = assertContextProtocol(msgs);
  assert.ok(r.ok, `不应报协议错，实际: ${JSON.stringify(r.problems)}`);
});


test('compaction failure: 摘要器抛错 → buildContext 回退到裁剪并成功', async () => {
  const messages = [{ role: 'user', content: 'GOAL keep me' }];
  for (let i = 0; i < 40; i++) {
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] });
    messages.push({ role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(2000) });
  }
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
    assert.ok(e.code === 'CONTEXT_OVERFLOW', `意外错误: ${e.code} ${e.message}`);
    return;
  }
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
  assert.ok(built.messages.some((m) => (m.content ?? '').includes('GOAL keep me')));
});


test('P5.1: 用户在任务中途追加的约束不被工作集淘汰', () => {
  const messages = [
    { role: 'user', content: 'GOAL: build feature X' },
    ...Array.from({ length: 10 }, (_, i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `result ${i} ${'x'.repeat(50)}` },
    ]).flat(),
    { role: 'user', content: 'IMPORTANT CONSTRAINT: also handle edge case Y' },
    ...[10, 11].flatMap((i) => [
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'write_file', arguments: { path: `f${i}` } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: `wrote ${i}` },
    ]),
  ];
  const ws = planWorkingSet(messages, { recentUnits: 3 });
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


function cmdResult({ command, exitCode, pid, durMs, stdout = 'SAME-OUTPUT' }) {
  return [
    `命令：${command}`,
    `目录：.`,
    `进程号：${pid}`,
    `退出码：${exitCode}`,
    `耗时：${durMs}ms`,
    `\n--- stdout ---\n${stdout}`,
  ].join('\n');
}

test('§P2.1 相同 stdout + 不同退出码 → 不同哈希（业务语义不等价）', () => {
  const r0 = cmdResult({ command: 'node test.js', exitCode: 0, pid: 1111, durMs: 50 });
  const r1 = cmdResult({ command: 'node test.js', exitCode: 1, pid: 2222, durMs: 90 });
  assert.notEqual(resultHash(r0), resultHash(r1),
    '相同 stdout 但退出码 0 vs 1 必须判为不同结果（旧实现会因剥掉退出码而误判相同）');
});

test('§P2.1 相同 stdout + 相同退出码（PID/耗时不同）→ 相同哈希（遥测剥离）', () => {
  const a = cmdResult({ command: 'node test.js', exitCode: 0, pid: 1111, durMs: 50 });
  const b = cmdResult({ command: 'node test.js', exitCode: 0, pid: 2222, durMs: 90 });
  assert.equal(resultHash(a), resultHash(b),
    '相同命令+相同 stdout+相同退出码，PID/耗时不同仍应判为相同（易变遥测被剥离）');
});

test('§P2.1 相同命令 + 不同 stdout + 相同退出码 → 不同哈希（语义正文不同）', () => {
  const a = cmdResult({ command: 'ls', exitCode: 0, pid: 1, durMs: 5, stdout: 'fileA.txt' });
  const b = cmdResult({ command: 'ls', exitCode: 0, pid: 1, durMs: 5, stdout: 'fileB.txt' });
  assert.notEqual(resultHash(a), resultHash(b), '不同 stdout 正文必须判为不同结果');
});

test('§P2.1 命令/目录行不影响结果判定（对"是否重复"无业务意义）', () => {
  const a = `命令：node t.js\n目录：.\n进程号：1\n退出码：0\n耗时：5ms\n\n--- stdout ---\nOK`;
  const b = `命令：node t.js\n目录：sub\n进程号：2\n退出码：0\n耗时：8ms\n\n--- stdout ---\nOK`;
  assert.equal(resultHash(a), resultHash(b), '同命令同输出同退出码，目录/PID/耗时不同仍判相同');
});

test('§P2.1 normalizeForProgress 不破坏 fs 工具等无标记结果（情形2回归）', () => {
  const fsResult = '文件 f.txt 内容：HELLO\n耗时：3ms\n进程号：999';
  const norm = normalizeForProgress(fsResult);
  assert.ok(norm.includes('HELLO'), '正文语义必须保留');
  assert.ok(!/耗时/.test(norm) && !/进程号/.test(norm), '耗时/PID 易变行必须剥离');
});


test('§3.5 A→B→A→B 且各自结果不变 → 命中循环', () => {
  const seq = [
    { sig: 'read_file:A', rHash: 'hA' },
    { sig: 'read_file:B', rHash: 'hB' },
    { sig: 'read_file:A', rHash: 'hA' },
    { sig: 'read_file:B', rHash: 'hB' },
  ];
  assert.ok(detectABLoop(seq), 'A,B,A,B 各自结果未变必须判为循环');
});

test('§3.5 A→B→A→B 但 A 的结果变了 → 不命中（有效复核）', () => {
  const seq = [
    { sig: 'read_file:A', rHash: 'hA1' },
    { sig: 'read_file:B', rHash: 'hB' },
    { sig: 'read_file:A', rHash: 'hA2' },
    { sig: 'read_file:B', rHash: 'hB' },
  ];
  assert.equal(detectABLoop(seq), null, 'A 结果变化=有效复核，不算循环');
});

test('§3.5 单一签名重复（非交替）→ 不命中（由 progress.count 处理）', () => {
  const seq = [
    { sig: 'read_file:A', rHash: 'hA' },
    { sig: 'read_file:A', rHash: 'hA' },
    { sig: 'read_file:A', rHash: 'hA' },
    { sig: 'read_file:A', rHash: 'hA' },
  ];
  assert.equal(detectABLoop(seq), null, '同签名连续重复是单签名无进展，不是 A→B 循环');
});

test('§3.5 相邻两条同签名 → 不命中', () => {
  const seq = [
    { sig: 'read_file:A', rHash: 'hA' },
    { sig: 'read_file:A', rHash: 'hA' },
    { sig: 'read_file:B', rHash: 'hB' },
    { sig: 'read_file:B', rHash: 'hB' },
  ];
  assert.equal(detectABLoop(seq), null, 'A,A,B,B 不是交替循环');
});

test('§3.5 序列不足 4 条 → 不命中', () => {
  assert.equal(detectABLoop([{ sig: 'a', rHash: '1' }, { sig: 'b', rHash: '2' }]), null);
  assert.equal(detectABLoop([]), null);
  assert.equal(detectABLoop(null), null);
});

test('§3.5 正常重复（结果每次变化）序列 → 不命中循环', () => {
  const seq = [
    { sig: 'poll_status', rHash: 'r100' },
    { sig: 'poll_status', rHash: 'r200' },
    { sig: 'poll_status', rHash: 'r300' },
    { sig: 'poll_status', rHash: 'r400' },
  ];
  assert.equal(detectABLoop(seq), null, '结果每次变化的轮询是正常重复，不是循环');
});
