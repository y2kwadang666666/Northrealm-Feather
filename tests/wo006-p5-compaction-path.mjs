// P5.4 + P5.6 契约：当"保护+工作集"本身超过预算（evict 不够）时，必须触发语义压缩 S。
// 压缩后要么请求真实进入窗口，要么显式 CONTEXT_OVERFLOW（关键信息本身超限）——
// 绝不允许返回一个超出窗口的请求（P5.6 最终预算闸门）。
import { test } from 'node:test';
import assert from 'node:assert';
import { buildContext } from '../core/context.mjs';

function mkMsgs({ users, toolRounds, resultLen }) {
  const m = [{ role: 'system', content: 'sys-prompt' }];
  for (let i = 0; i < users; i++) m.push({ role: 'user', content: `user-${i}-constraint-` + 'x'.repeat(300) });
  for (let i = 0; i < toolRounds; i++) {
    m.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
    m.push({ role: 'tool', tool_call_id: `c${i}`, content: `r${i}-` + 'y'.repeat(resultLen) });
  }
  return m;
}

test('P5.4 P+K>B 触发语义压缩，压缩后进入预算且协议完整', async () => {
  // 足够小窗口 + 足够多受保护 user → evict 不够 → 必须压缩
  const msgs = mkMsgs({ users: 10, toolRounds: 10, resultLen: 400 });
  let calls = 0;
  const compaction = { summarize: async () => { calls++; return '摘要：保留全部 user 约束，已完成工作概述。'; } };
  const r = await buildContext({
    systemPrompt: 'sys-prompt', goal: 'goal', toolDefs: [], messages: msgs,
    contextWindow: 1500, maxOutputTokens: 256,
    options: { workingSet: true, recentUnits: 2, compaction },
  });
  assert.ok(calls >= 1, `压缩器应被调用 (实际 ${calls})`);
  assert.strictEqual(r.budget.evictMode, 'compaction', `evictMode=${r.budget.evictMode}`);
  assert.strictEqual(r.budget.summaryApplied, true);
  assert.ok(r.budget.finalTotal <= r.budget.window, `压缩后 final=${r.budget.finalTotal} ≤ window=${r.budget.window}`);
  // 协议完整
  const ids = new Set();
  for (const m of r.messages) if (m.role === 'assistant' && m.tool_calls) for (const tc of m.tool_calls) ids.add(tc.id);
  assert.strictEqual(r.messages.filter((m) => m.role === 'tool' && !ids.has(m.tool_call_id)).length, 0, '无孤儿 tool 结果');
  // 所有 user 约束仍在（未被压缩丢弃）
  const users = r.messages.filter((m) => m.role === 'user' && !m.__summary);
  assert.ok(users.length >= 10, `10 条 user 约束保留: 实际 ${users.length}`);
});

test('P5.6 关键信息本身超窗口 → 显式 CONTEXT_OVERFLOW，不返回超窗请求', async () => {
  // 极端小窗口：即使压缩+裁剪，受保护 user 本身也放不下 → 必须抛 CONTEXT_OVERFLOW
  const msgs = mkMsgs({ users: 15, toolRounds: 8, resultLen: 400 });
  const compaction = { summarize: async () => '短摘要' };
  await assert.rejects(
    buildContext({
      systemPrompt: 'sys-prompt', goal: 'goal', toolDefs: [], messages: msgs,
      contextWindow: 512, maxOutputTokens: 256,
      options: { workingSet: true, recentUnits: 2, compaction },
    }),
    (e) => e.code === 'CONTEXT_OVERFLOW',
    '关键信息超窗口应抛 CONTEXT_OVERFLOW',
  );
});
