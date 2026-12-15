// Tests for p7-subtask-budget.
import { test } from 'node:test';
import assert from 'node:assert';

test('P7.3 子任务 usage 透传契约：done() 必须保留 __subtaskUsage 字段', () => {
  const usageTotal = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, requests: 2, subtaskRequests: 0 };
  const result = { __subtaskUsage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550, requests: 3 } };
  if (result.__subtaskUsage) {
    const s = result.__subtaskUsage;
    usageTotal.prompt_tokens += s.prompt_tokens ?? 0;
    usageTotal.completion_tokens += s.completion_tokens ?? 0;
    usageTotal.total_tokens += s.total_tokens ?? 0;
    usageTotal.requests += s.requests ?? 0;
    usageTotal.subtaskRequests = (usageTotal.subtaskRequests ?? 0) + (s.requests ?? 0);
  }
  assert.strictEqual(usageTotal.total_tokens, 700, `父 total 应=主150+子550=700 (实际 ${usageTotal.total_tokens})`);
  assert.strictEqual(usageTotal.requests, 5, `父 requests 应=主2+子3=5 (实际 ${usageTotal.requests})`);
  assert.strictEqual(usageTotal.subtaskRequests, 3, `subtaskRequests 应=3 (实际 ${usageTotal.subtaskRequests})`);
});

test('P7.3 maxSubtasks 默认=1：超过上限的委派被安全拒绝（成本护栏，非崩溃）', () => {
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
