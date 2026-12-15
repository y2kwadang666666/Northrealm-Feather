// Tests for unit.long-session-context.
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

function buildHistory(nTask, currentGoal) {
  const messages = [];
  for (let t = 0; t < nTask; t++) {
    const isCurrent = t === nTask - 1;
    const goal = isCurrent ? currentGoal : `Task ${t}: create file f${t}.js with content "data-${t}".`;
    const taskId = `task-${t}`;
    messages.push({ role: 'user', content: goal, taskId });
    messages.push({
      role: 'assistant',
      content: isCurrent ? '' : 'Writing file.',
      tool_calls: [{ id: `call-${t}`, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: `f${t}.js`, content: `data-${t}` }) } }],
    });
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
        assert.fail(`n=${n} window=${window} 不应 CONTEXT_OVERFLOW，但抛出: ${e.message}`);
      }
      const finalTok = estimateMessages(built.messages);
      assert.ok(finalTok <= window, `最终请求 ${finalTok} 应 ≤ 窗口 ${window}`);
      const hasCurrentGoal = built.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('final report'));
      assert.ok(hasCurrentGoal, '当前任务目标应保留在请求中');
      assert.ok(built.protocol.ok, `协议应合法: ${built.protocol.problems.join('; ')}`);
    });
  }
}

test('对照：无 activeTaskId 时保留旧行为（保护所有 user）', async () => {
  const messages = buildHistory(10, CURRENT_GOAL);
  const built = await buildContext({
    systemPrompt: SYSTEM, toolDefs: TOOLS, goal: CURRENT_GOAL, messages, contextWindow: 32768,
    maxOutputTokens: 4096, options: { workingSet: true, recentUnits: 3, compaction: null },
  });
  const finalTok = estimateMessages(built.messages);
  assert.ok(finalTok <= 32768, '小历史保护所有 user 应能构建');
});

test('当前任务约束不被裁掉（追加约束保护）', async () => {
  const messages = [];
  for (let t = 0; t < 200; t++) {
    messages.push({ role: 'user', content: `Task ${t} goal.`, taskId: `task-${t}` });
    messages.push({ role: 'assistant', content: 'done', tool_calls: [{ id: `c${t}`, type: 'function', function: { name: 'write_file', arguments: '{}' } }] });
    messages.push({ role: 'tool', tool_call_id: `c${t}`, content: 'ok' });
  }
  messages.push({ role: 'user', content: 'Final: make it robust.', taskId: 'task-200' });
  messages.push({ role: 'user', content: 'Also: add error handling.', taskId: 'task-200' });
  const built = await buildContext({
    systemPrompt: SYSTEM, toolDefs: TOOLS, goal: 'Final: make it robust.', messages, contextWindow: 16384,
    maxOutputTokens: 4096, options: { workingSet: true, recentUnits: 3, compaction: null, activeTaskId: 'task-200' },
  });
  const hasConstraint = built.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('add error handling'));
  assert.ok(hasConstraint, '当前任务的追加约束应保留');
});
