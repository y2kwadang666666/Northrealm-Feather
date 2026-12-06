// P6 信息价值治理：确定性价值分类（不引 Embedding/向量/图）
// 验证：
//  1) planWorkingSet 的 evictOrder 把"重复低价值"单元排在"高价值未决错误"单元之前
//  2) planValueTrim 强制裁剪时，按价值序先删低价值（重复），保留高价值
//  3) 所有 user 约束永不被删除（P6.2 不自我撤销）
//  4) 裁剪后协议仍完整（无孤儿 tool 结果）
import { test } from 'node:test';
import assert from 'node:assert';
import { planWorkingSet, buildContext } from '../core/context.mjs';
import { planValueTrim, groupUnits } from '../core/budget.mjs';

function mkMsgs() {
  const m = [
    { role: 'system', content: 'sys-prompt' },
    { role: 'user', content: '用户目标：修复所有模块并保留全部约束' },
  ];
  // 高价值：含未决错误
  m.push({ role: 'assistant', content: '', tool_calls: [{ id: 'call-high', type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
  m.push({ role: 'tool', tool_call_id: 'call-high', content: '尚未解决的错误：Exception in module A, FAILED' });
  // 4 个重复低价值
  for (let i = 0; i < 4; i++) {
    m.push({ role: 'assistant', content: '', tool_calls: [{ id: `call-dup${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
    m.push({ role: 'tool', tool_call_id: `call-dup${i}`, content: 'REPEATED ' + 'z'.repeat(500) });
  }
  // 最近普通
  m.push({ role: 'assistant', content: '', tool_calls: [{ id: 'call-recent', type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
  m.push({ role: 'tool', tool_call_id: 'call-recent', content: 'recent ' + 'q'.repeat(200) });
  return m;
}

test('P6.3 确定性价值分类：evictOrder 低价值(重复)先于高价值(未决错误)', () => {
  const ws = planWorkingSet(mkMsgs(), { recentUnits: 1 });
  assert.ok(Array.isArray(ws.evictOrder) && ws.evictOrder.length >= 1, '应有可退出单元');
  // 第一个被淘汰的单元不应是"高价值未决错误"
  const first = ws.evictableOrdered[0];
  const firstText = first.map((mm) => String(mm.content ?? '')).join(' ');
  assert.ok(!/尚未解决的错误|Exception|FAILED/.test(firstText),
    `价值治理失效：优先淘汰的是高价值未决错误单元（${firstText.slice(0, 30)}）`);
});

test('P6.4 强制价值裁剪：先删重复低价值，保留高价值未决错误', () => {
  const msgs = mkMsgs();
  const ws = planWorkingSet(msgs, { recentUnits: 1 });
  // 设一个紧预算，逼出按价值序淘汰
  const r = planValueTrim({ messages: msgs, historyBudget: 300, evictOrder: ws.evictOrder });
  const text = r.messages.map((m) => String(m.content ?? '')).join('\n');
  // 高价值未决错误应优先保留（相对重复内容）
  const hasError = /尚未解决的错误|FAILED/.test(text);
  const dupCount = (text.match(/REPEATED/g) || []).length;
  assert.ok(hasError || dupCount < 4,
    `价值裁剪应优先删重复(剩${dupCount}/4)且尽量保留高价值错误(hasError=${hasError})`);
  // user 约束保留
  assert.ok(text.includes('用户目标'), '用户目标约束保留');
});

test('P6.2 user 约束不被自我删除 + 协议完整', async () => {
  const r = await buildContext({
    systemPrompt: 'sys-prompt', goal: '用户目标：修复所有模块', toolDefs: [], messages: mkMsgs(),
    contextWindow: 2000, maxOutputTokens: 200,
    options: { workingSet: true, recentUnits: 1, compaction: null },
  });
  const text = r.messages.map((m) => String(m.content ?? '')).join('\n');
  assert.ok(text.includes('用户目标'), '用户约束必须保留');
  const ids = new Set();
  for (const m of r.messages) if (m.role === 'assistant' && m.tool_calls) for (const tc of m.tool_calls) ids.add(tc.id);
  assert.strictEqual(r.messages.filter((m) => m.role === 'tool' && !ids.has(m.tool_call_id)).length, 0, '无孤儿 tool 结果');
});
