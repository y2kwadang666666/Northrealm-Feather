// P5.2 形式化审计：P(保护)/K(工作集)/E(可退出)/B(预算)/S(摘要) 的互斥恒等式
// 核心：只删 E 能让请求进入预算 ⟺ E ≥ (P+K+E) − B ⟺ P+K ≤ B
// 推论：若 P+K > B（保护+工作集本身超预算），只删 E 数学上不可能，必须升级语义压缩 S 或安全失败。
import { test } from 'node:test';
import assert from 'node:assert';
import { planWorkingSet, buildContext } from '../core/context.mjs';
import { computeBudget, estimateMessages, estimateMessage, planTrim } from '../core/budget.mjs';

// 每个 tool 轮次 = 1 个 assistant(tool_calls) + N 个 tool 结果
function mkMsgs({ sys, users, userLen, toolRounds, resultLen }) {
  const m = [{ role: 'system', content: sys }];
  for (let i = 0; i < users; i++) m.push({ role: 'user', content: `user-${i}-` + 'x'.repeat(userLen) });
  for (let i = 0; i < toolRounds; i++) {
    m.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
    m.push({ role: 'tool', tool_call_id: `c${i}`, content: `result-${i}-` + 'y'.repeat(resultLen) });
  }
  return m;
}

function pkE(msgs) {
  const ws = planWorkingSet(msgs, { recentUnits: 3 });
  return { P: estimateMessages(ws.protected), K: estimateMessages(ws.keep), E: estimateMessages(ws.evictable), sysTok: estimateMessage(msgs[0]) };
}

test('P5.2 恒等式：(P+K ≤ B) ⟺ (只删 E 能进入预算)', async () => {
  // 小历史：P+K 远低于 B → 只删 E 应够
  const msgs = mkMsgs({ sys: 'sys', users: 2, userLen: 50, toolRounds: 5, resultLen: 50 });
  const { P, K, E, sysTok } = pkE(msgs);
  const total = P + K + E;
  const B = computeBudget({ window: 32768, systemTokens: sysTok, toolsTokens: 0, goalTokens: 0, historyTokens: total }).historyBudget;
  assert.strictEqual(E >= (total - B), (P + K) <= B, `恒等式不成立 P=${P} K=${K} E=${E} B=${B}`);
});

test('P5.2 互斥：P+K > B 时缺口 > E（只删 E 数学上不够）', async () => {
  // 小窗口 + 大量长 user 约束 → 保护层本身超预算
  const msgs = mkMsgs({ sys: 's', users: 15, userLen: 400, toolRounds: 5, resultLen: 100 });
  const { P, K, E, sysTok } = pkE(msgs);
  const window = 2048;
  const total = P + K + E;
  const B = computeBudget({ window, systemTokens: sysTok, toolsTokens: 0, goalTokens: 0, historyTokens: total }).historyBudget;
  assert.ok(P + K > B, `前提：P+K=${P + K} 应 > B=${B}`);
  assert.ok((total - B) > E, `互斥核心：缺口=${total - B} 应 > E=${E}`);
  const trim = planTrim({ messages: msgs, historyBudget: B });
  assert.ok(trim.overflow === true || estimateMessages(trim.messages) > B, `planTrim 兜底仍应溢出 kept=${estimateMessages(trim.messages)} B=${B}`);
});

test('P5 触发顺序：溢出时进入递进式淘汰，所有 user 约束被保护', async () => {
  // 小窗口 + 大量大结果 tool 轮次 → 真实溢出
  const msgs = mkMsgs({ sys: 'sys', users: 3, userLen: 80, toolRounds: 30, resultLen: 400 });
  const r = await buildContext({
    systemPrompt: 'sys', goal: 'goal', toolDefs: [], messages: msgs,
    contextWindow: 4096, maxOutputTokens: 512,
    options: { workingSet: true, recentUnits: 3, compaction: null },
  });
  assert.ok(['working-set', 'trim', 'compaction'].includes(r.budget.evictMode),
    `溢出时 evictMode=${r.budget.evictMode} finalTotal=${r.budget.finalTotal} historyBudget=${r.budget.historyBudget}`);
  const users = r.messages.filter((m) => m.role === 'user' && !m.__summary);
  assert.ok(users.length >= 3, `所有 user 约束保留: 实际 ${users.length}`);
});
