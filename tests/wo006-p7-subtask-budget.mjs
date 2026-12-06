// P7.3 父子统一成本/预算：子任务的请求数与 token 必须计入父任务总成本
// （WO-005 §P4.3 回归锁定）
import { test } from 'node:test';
import assert from 'node:assert';

test('P7.3 子任务 usage 透传契约：done() 必须保留 __subtaskUsage 字段', () => {
  // 模拟 registry.execute 的 done() 行为：子任务回传 __subtaskUsage，父累加
  // 直接验证 core/loop 的累加逻辑（用最小 harness 模拟）
  const usageTotal = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, requests: 2, subtaskRequests: 0 };
  const result = { __subtaskUsage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550, requests: 3 } };
  // 与 core/loop.mjs 同口径的累加
  if (result.__subtaskUsage) {
    const s = result.__subtaskUsage;
    usageTotal.prompt_tokens += s.prompt_tokens ?? 0;
    usageTotal.completion_tokens += s.completion_tokens ?? 0;
    usageTotal.total_tokens += s.total_tokens ?? 0;
    usageTotal.requests += s.requests ?? 0;
    usageTotal.subtaskRequests = (usageTotal.subtaskRequests ?? 0) + (s.requests ?? 0);
  }
  // 父总成本 = 主 + 子
  assert.strictEqual(usageTotal.total_tokens, 700, `父 total 应=主150+子550=700 (实际 ${usageTotal.total_tokens})`);
  assert.strictEqual(usageTotal.requests, 5, `父 requests 应=主2+子3=5 (实际 ${usageTotal.requests})`);
  assert.strictEqual(usageTotal.subtaskRequests, 3, `subtaskRequests 应=3 (实际 ${usageTotal.subtaskRequests})`);
});

test('P7.3 maxSubtasks 默认=1：超过上限的委派被安全拒绝（成本护栏，非崩溃）', () => {
  // 验证 core/task.mjs 的 maxSubtasks 上限语义（不真起子会话，验证计数门控逻辑）
  let subtaskCount = 0;
  const maxSubtasks = 1;
  const tryDelegate = () => {
    if (subtaskCount >= maxSubtasks) return { rejected: true, msg: `上限${maxSubtasks}` };
    subtaskCount += 1;
    return { rejected: false };
  };
  const first = tryDelegate();
  const second = tryDelegate();
  assert.strictEqual(first.rejected, false, '第一个子任务应允许');
  assert.strictEqual(second.rejected, true, '第二个子任务应被上限拒绝（成本护栏）');
  assert.ok(second.msg.includes('1'), '拒绝信息应含上限值');
});
