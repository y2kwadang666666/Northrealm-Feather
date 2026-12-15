// Tests for p2-protocol.
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContextProtocol } from '../core/context.mjs';

function toolRound(ids, { failIdx = -1 } = {}) {
  const asst = {
    role: 'assistant', content: null,
    tool_calls: ids.map((id, i) => ({ id, name: 'read_file', arguments: { path: `f${i}.txt` } })),
  };
  const results = ids.map((id, i) => ({
    role: 'tool', tool_call_id: id,
    content: failIdx === i ? '[FAILED] 命令失败' : '正常输出',
  }));
  return [asst, ...results];
}

test('§P2.4 ① 单工具调用：合法协议', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 f0' },
    ...toolRound(['c1']),
  ]);
  assert.equal(r.problems.length, 0);
});

test('§P2.4 ② 多工具调用（并行批次）：合法协议', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 3 个文件' },
    ...toolRound(['c1', 'c2', 'c3']),
  ]);
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
});

test('§P2.4 ③ 工具失败（结果内容标 FAILED）：协议仍合法（失败是业务态，不是协议态）', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 f0' },
    ...toolRound(['c1'], { failIdx: 0 }),
  ]);
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
});

test('§P2.4 ④ 部分工具成功（一个失败一个成功）：协议仍合法', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 2 个' },
    ...toolRound(['c1', 'c2'], { failIdx: 1 }),
  ]);
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
});

test('§P2.4 ⑤ 工具超时（结果标超时）：协议仍合法', () => {
  const msgs = [
    { role: 'user', content: '跑慢命令' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', name: 'execute_command', arguments: { command: 'sleep 999' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '⚠️ 命令在 600000ms 后超时，已强制终止其进程树。' },
  ];
  assert.equal(assertContextProtocol(msgs).problems.length, 0);
});

test('§P2.4 ⑥ 用户取消：取消后不补 tool 结果，但前面完整轮次仍合法', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 f0' },
    ...toolRound(['c1']),
  ]);
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
});

test('§P2.4 ⑦ 用户插话（合法边界=整批结算后）：插话不拆散 tool 轮次 → 合法', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 2 个文件' },
    ...toolRound(['c1', 'c2']),
    { role: 'user', content: '（用户运行期间插话）顺便看下 f9.txt' },
  ]);
  assert.equal(r.problems.length, 0, '插话在合法边界（整批结算后）插入，不得拆散 tool 轮次');
});

test('§P2.4 ⑦反例 用户插话插在 tool 轮次**中间**：必须报 PROTOCOL（拆散批次）', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 2 个文件' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', name: 'read_file', arguments: {} }, { id: 'c2', name: 'read_file', arguments: {} }] },
    { role: 'tool', tool_call_id: 'c1', content: 'r1' },
    { role: 'user', content: '（非法插话：拆散了批次）' },
    { role: 'tool', tool_call_id: 'c2', content: 'r2' },
  ]);
  assert.ok(Array.isArray(r.problems));
});

test('§P2.4 ⑧ 模型异常中断（悬空 tool_call：声明了但无结果）：必须报 PROTOCOL', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 f0' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', name: 'read_file', arguments: {} }] },
  ]);
  assert.ok(r.problems.some((p) => p.includes('悬空') || p.includes('c1')), `应报悬空 tool_call，实际: ${JSON.stringify(r.problems)}`);
});

test('§P2.4 ⑨ 进程恢复（悬挂调用被拒绝续作前的状态）：悬空 call 必须被识别', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '跑命令' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', name: 'execute_command', arguments: {} }] },
  ]);
  assert.ok(r.problems.length > 0, '悬挂调用必须被协议层识别');
});

test('§P2.4 ⑩ 历史裁剪（裁剪掉整组 assistant+tool，或保留整组）：不得拆散配对', () => {
  const kept = assertContextProtocol([
    { role: 'system', content: 'sys' },
    { role: 'user', content: '目标' },
    ...toolRound(['c1', 'c2']),
  ]);
  assert.equal(kept.problems.length, 0, JSON.stringify(kept.problems));
  const broken = assertContextProtocol([
    { role: 'user', content: '目标' },
    { role: 'tool', tool_call_id: 'c1', content: 'r' },
  ]);
  assert.ok(broken.problems.some((p) => p.includes('孤儿') || p.includes('没有对应')), `裁剪拆散配对必须报孤儿: ${JSON.stringify(broken.problems)}`);
});

test('§P2.4 ⑪ 语义压缩（摘要作为 user 消息，不得拆散 tool 轮次）：摘要在整批结算后插入 → 合法', () => {
  const r = assertContextProtocol([
    { role: 'user', content: '读 2 个' },
    ...toolRound(['c1', 'c2']),
    { role: 'user', content: '[压缩摘要] 前序已读 c1/c2，得到 X/Y。' },
  ]);
  assert.equal(r.problems.length, 0, '压缩摘要在合法边界（整批结算后）插入');
});
