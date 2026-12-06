// 复现真实 PROTOCOL_INVALID：模型在单条 assistant 里发起多个并行 tool_call，
// trim 淘汰该轮 + dedupe 折叠重复结果后，是否产生孤儿 tool 结果。
import { test } from 'node:test';
import assert from 'node:assert';
import { buildContext } from '../core/context.mjs';

function mkMsgs({ rounds, toolsPerRound, resultLen, duplicateContent = false }) {
  const m = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'goal' }];
  let n = 0;
  for (let r = 0; r < rounds; r++) {
    const calls = [];
    for (let t = 0; t < toolsPerRound; t++) {
      const id = `call-${n}`;
      calls.push({ id, type: 'function', function: { name: 'read_file', arguments: `{"path":"f${n}.txt"}` } });
      m.push({ role: 'tool', tool_call_id: id, content: (duplicateContent ? 'SAME-SAME-SAME' : `file ${n} content`) + 'X'.repeat(resultLen) });
      n++;
    }
    m[m.length - 1 - toolsPerRound + 1]; // no-op
    // 重新组织：assistant 放在其 tool 结果之前
    const toolMsgs = m.splice(m.length - toolsPerRound, toolsPerRound);
    m.push({ role: 'assistant', content: '', tool_calls: calls });
    m.push(...toolMsgs);
  }
  return m;
}

test('P5 多并行 tool_call + 重复结果：trim+dedupe 后协议必须完整', async () => {
  // 模拟真实：每轮 3 个并行 read_file，结果内容部分重复，小窗口逼出 trim
  const msgs = mkMsgs({ rounds: 6, toolsPerRound: 3, resultLen: 150, duplicateContent: true });
  let threw = null, r = null;
  try {
    r = await buildContext({ systemPrompt: 'sys', goal: 'goal', toolDefs: [], messages: msgs, contextWindow: 2048, maxOutputTokens: 512, options: { workingSet: true, recentUnits: 2, compaction: null } });
  } catch (e) { threw = e; }
  if (threw) throw new Error(`协议被破坏: ${threw.message}`);
  const toolCallIds = new Set();
  for (const m of r.messages) if (m.role === 'assistant' && m.tool_calls) for (const tc of m.tool_calls) toolCallIds.add(tc.id);
  const orphans = r.messages.filter((m) => m.role === 'tool' && !toolCallIds.has(m.tool_call_id)).length;
  assert.strictEqual(orphans, 0, `${orphans} 个孤儿 tool 结果`);
  const toolResultIds = new Set(r.messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id));
  const dangling = r.messages.filter((m) => m.role === 'assistant' && m.tool_calls).flatMap((m) => m.tool_calls).filter((tc) => !toolResultIds.has(tc.id));
  assert.strictEqual(dangling.length, 0, `${dangling.length} 个悬空 tool_call`);
});
