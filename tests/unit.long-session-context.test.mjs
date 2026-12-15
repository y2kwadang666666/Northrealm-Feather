/**
 * §NRF-WO-025 §6 长会话上下文治理确定性压力回归（无需真实模型在线）
 *
 * 构造 10/50/100/368/1000 任务历史（user 目标 + assistant + tool 轮次），
 * 在 8K/16K/32K 窗口下调用真实 buildContext，验证：
 *   1. 历史任务数量增加，实际请求 token 不无限增长（受窗口约束）
 *   2. 当前任务目标（最新 user）不被裁掉
 *   3. 旧任务 user 消息可被换出（不再全部永久保护）
 *   4. tool_call/tool_result 配对合法（协议通过）
 *   5. 不抛 CONTEXT_OVERFLOW（旧任务历史不再撑爆窗口）
 *
 * 【为什么这是确定性测试】全部用构造的本地消息 + 本地预算/裁剪函数，
 *   不调用任何推理后端，因此 Ollama 不可用时也能验证 Harness 上下文治理机制。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext } from '../core/context.mjs';
import { estimateMessages } from '../core/budget.mjs';

const SYSTEM = 'You are a coding agent. Use tools to accomplish the goal.';
const TOOLS = [
  { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'write_file', description: 'Write a file', parameters: { type: 'object', properties: { path: { type: 'string', content: { type: 'string' } }, required: ['path', 'content'] } } },
  { name: 'execute_command', description: 'Run a command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
];

/**
 * 构造 nTask 个任务的会话历史：
 * 每个任务 = 1 条 user（目标，带 taskId）+ 1 条 assistant(tool_calls) + 1 条 tool 结果。
 * 返回 messages 数组（含所有历史任务 + 当前任务）。
 */
function buildHistory(nTask, currentGoal) {
  const messages = [];
  for (let t = 0; t < nTask; t++) {
    const isCurrent = t === nTask - 1;
    const goal = isCurrent ? currentGoal : `Task ${t}: create file f${t}.js with content "data-${t}".`;
    const taskId = `task-${t}`;
    messages.push({ role: 'user', content: goal, taskId });
    // assistant 声明一个工具调用
    messages.push({
      role: 'assistant',
      content: isCurrent ? '' : 'Writing file.',
      tool_calls: [{ id: `call-${t}`, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: `f${t}.js`, content: `data-${t}` }) } }],
    });
    // tool 结果
    messages.push({ role: 'tool', tool_call_id: `call-${t}`, content: `OK wrote f${t}.js` });
  }
  return messages;
}

const WINDOWS = [8192, 16384, 32768];
const TASK_COUNTS = [10, 50, 100, 368, 1000];
const CURRENT_GOAL = 'Create the final report summarizing all files.';

for (const window of WINDOWS) {
  for (const n of TASK_COUNTS) {
    test(`长会话 ${n} 任务 @ ${window} 窗口: 请求受控且当前目标保留`, async () => {
      const messages = buildHistory(n, CURRENT_GOAL);
      // 修复前：所有 user 保护 → 大 n 时 CONTEXT_OVERFLOW
      // 修复后：只保护当前任务 user，旧任务可换出 → 应成功构建
      let built;
      try {
        built = await buildContext({
          systemPrompt: SYSTEM,
          toolDefs: TOOLS,
          goal: CURRENT_GOAL,
          messages,
          contextWindow: window,
          maxOutputTokens: 4096,
          options: { workingSet: true, recentUnits: 3, compaction: null, activeTaskId: 'task-' + (n - 1) },
        });
      } catch (e) {
        // 修复后不应再 CONTEXT_OVERFLOW（旧任务可换出）。若仍抛，说明治理未生效。
        assert.fail(`n=${n} window=${window} 不应 CONTEXT_OVERFLOW，但抛出: ${e.message}`);
      }
      const finalTok = estimateMessages(built.messages);
      // 1. 请求受控：最终 token 不超过窗口
      assert.ok(finalTok <= window, `最终请求 ${finalTok} 应 ≤ 窗口 ${window}`);
      // 2. 当前任务目标保留
      const hasCurrentGoal = built.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('final report'));
      assert.ok(hasCurrentGoal, '当前任务目标应保留在请求中');
      // 4. 协议合法
      assert.ok(built.protocol.ok, `协议应合法: ${built.protocol.problems.join('; ')}`);
    });
  }
}

test('对照：无 activeTaskId 时保留旧行为（保护所有 user）', async () => {
  // 小历史（10 任务）@ 32K：即使保护所有 user 也应能构建（历史不大）
  const messages = buildHistory(10, CURRENT_GOAL);
  const built = await buildContext({
    systemPrompt: SYSTEM, toolDefs: TOOLS, goal: CURRENT_GOAL, messages, contextWindow: 32768,
    maxOutputTokens: 4096, options: { workingSet: true, recentUnits: 3, compaction: null },
  });
  const finalTok = estimateMessages(built.messages);
  assert.ok(finalTok <= 32768, '小历史保护所有 user 应能构建');
});

test('当前任务约束不被裁掉（追加约束保护）', async () => {
  // 当前任务含追加约束 user 消息（同 taskId）
  const messages = [];
  for (let t = 0; t < 200; t++) {
    messages.push({ role: 'user', content: `Task ${t} goal.`, taskId: `task-${t}` });
    messages.push({ role: 'assistant', content: 'done', tool_calls: [{ id: `c${t}`, type: 'function', function: { name: 'write_file', arguments: '{}' } }] });
    messages.push({ role: 'tool', tool_call_id: `c${t}`, content: 'ok' });
  }
  // 当前任务 task-200 的目标 + 追加约束
  messages.push({ role: 'user', content: 'Final: make it robust.', taskId: 'task-200' });
  messages.push({ role: 'user', content: 'Also: add error handling.', taskId: 'task-200' }); // 追加约束
  const built = await buildContext({
    systemPrompt: SYSTEM, toolDefs: TOOLS, goal: 'Final: make it robust.', messages, contextWindow: 16384,
    maxOutputTokens: 4096, options: { workingSet: true, recentUnits: 3, compaction: null, activeTaskId: 'task-200' },
  });
  const hasConstraint = built.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('add error handling'));
  assert.ok(hasConstraint, '当前任务的追加约束应保留');
});
