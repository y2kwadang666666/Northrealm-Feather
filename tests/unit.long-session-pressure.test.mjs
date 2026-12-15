// Tests for unit.long-session-pressure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, planWorkingSet } from '../core/context.mjs';
import { estimateMessages, estimateText } from '../core/budget.mjs';


function makeOldTaskMessages(n, taskId = 'old-task') {
  const msgs = [];
  for (let i = 0; i < n; i++) {
    msgs.push({ role: 'user', content: `旧任务 ${i}：读取文件 data-${i}.js 并分析`, taskId });
    msgs.push({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: `call-${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `data-${i}.js` }) } }],
    });
    msgs.push({ role: 'tool', tool_call_id: `call-${i}`, content: `文件 data-${i}.js 内容：export const value = ${i}; // 注释说明第 ${i} 行` });
    msgs.push({ role: 'assistant', content: `已读取 data-${i}.js，值为 ${i}` });
  }
  return msgs;
}

function makeCurrentTaskMessages(taskId = 'current-task') {
  return [
    { role: 'user', content: '当前任务：实现认证模块，必须用 bcrypt 哈希密码，禁止明文存储', taskId },
  ];
}

function makeSystemPrompt() {
  return [
    'You are a helpful AI assistant.',
    '',
    '## Project Rules (permanent constraints, do NOT override)',
    '- 密码必须用 bcrypt 哈希，禁止明文存储',
    '- 项目代号 ZEPHYR-7842',
    '- API 必须用 REST 风格 [已失效: 被 2026-12-09T11:00:00 新要求替换]',
    '- API 改用 GraphQL [用户] 2026-12-09T11:00:00',
    '- Requirements marked [已失效] are historical reference only — do NOT follow them for current work.',
  ].join('\n');
}


for (const [label, nOld, window] of [
  ['8K / 50 条旧任务', 50, 8192],
  ['8K / 100 条旧任务', 100, 8192],
  ['16K / 100 条旧任务', 100, 16384],
  ['16K / 200 条旧任务', 200, 16384],
  ['32K / 200 条旧任务', 200, 32768],
]) {
  test(`B05-压力 ${label}：约束保留 + 旧任务淘汰 + 不超窗`, async () => {
    const systemPrompt = makeSystemPrompt();
    const oldMsgs = makeOldTaskMessages(nOld);
    const currentMsgs = makeCurrentTaskMessages();

    const history = [...oldMsgs, ...currentMsgs];

    const result = await buildContext({
      systemPrompt,
      toolDefs: [],
      goal: '实现认证模块，必须用 bcrypt 哈希密码',
      messages: history,
      contextWindow: window,
      maxOutputTokens: 1024,
      options: {
        workingSet: true,
        recentUnits: 3,
        activeTaskId: 'current-task',
      },
    });

    const finalMessages = result.messages;
    const finalTokens = result.budget.finalTotal;

    assert.ok(finalTokens <= window, `最终 token ${finalTokens} 应 ≤ 窗口 ${window}`);

    const sysMsg = finalMessages.find((m) => m.role === 'system');
    assert.ok(sysMsg, 'system 消息应存在');
    assert.ok(sysMsg.content.includes('bcrypt'), 'system 应含 bcrypt 约束');
    assert.ok(sysMsg.content.includes('ZEPHYR-7842'), 'system 应含项目代号');
    assert.ok(sysMsg.content.includes('GraphQL'), 'system 应含新 GraphQL 要求');
    assert.ok(sysMsg.content.includes('已失效'), 'system 应含失效标记');

    const currentMsg = finalMessages.find((m) => m.role === 'user' && m.content?.includes('当前任务'));
    assert.ok(currentMsg, '当前任务 user 消息应保留');
    assert.ok(currentMsg.content.includes('bcrypt'), '当前任务约束应保留');

    const oldUserMsgs = finalMessages.filter((m) => m.role === 'user' && m.taskId === 'old-task');
    const allKeptTokens = estimateMessages(history);
    if (allKeptTokens > window) {
      assert.ok(oldUserMsgs.length < nOld, `窗口不足应淘汰：保留 ${oldUserMsgs.length} < 总数 ${nOld}`);
    }

    if (result.budget.evictMode && result.budget.evictMode !== 'none') {
      assert.ok(result.budget.droppedUnits > 0, '触发了淘汰模式则应有淘汰单元');
      assert.ok(result.budget.droppedTokens > 0, '触发了淘汰模式则应有淘汰 token');
    }

    if (result.budget.evictMode && result.budget.evictMode !== 'none') {
      const hasManifest = finalMessages.some((m) => m.__evictionManifest);
      if (hasManifest) {
        const manifest = finalMessages.find((m) => m.__evictionManifest);
        assert.ok(manifest.content.includes('换出') || manifest.content.includes('读') || manifest.content.includes('跑'),
          '换出清单应含操作记录');
      }
    }
  });
}


test('B05-多任务 同一 session 3 个任务（各 30 条消息），8K 窗口', async () => {
  const systemPrompt = makeSystemPrompt();

  const taskA = makeOldTaskMessages(30, 'task-A');
  const taskB = makeOldTaskMessages(30, 'task-B');
  const taskC = makeCurrentTaskMessages('task-C');

  const history = [...taskA, ...taskB, ...taskC];

  const result = await buildContext({
    systemPrompt,
    toolDefs: [],
    goal: '实现认证模块，必须用 bcrypt',
    messages: history,
    contextWindow: 8192,
    maxOutputTokens: 1024,
    options: { workingSet: true, recentUnits: 3, activeTaskId: 'task-C' },
  });

  const finalTokens = result.budget.finalTotal;
  assert.ok(finalTokens <= 8192, `8K 不超窗：${finalTokens}`);

  const cMsg = result.messages.find((m) => m.role === 'user' && m.taskId === 'task-C');
  assert.ok(cMsg, '当前任务 C 应保留');

  const oldA = result.messages.filter((m) => m.role === 'user' && m.taskId === 'task-A');
  const oldB = result.messages.filter((m) => m.role === 'user' && m.taskId === 'task-B');
  assert.ok(oldA.length < 30, '任务 A 旧消息应大部分淘汰');
  assert.ok(oldB.length < 30, '任务 B 旧消息应大部分淘汰');

  const sysMsg = result.messages.find((m) => m.role === 'system');
  assert.ok(sysMsg?.content?.includes('bcrypt'), 'bcrypt 约束应保留');
  assert.ok(sysMsg?.content?.includes('ZEPHYR-7842'), '项目代号应保留');
});


test('B05-失效不复活 长会话中失效要求保持失效状态', async () => {
  const systemPrompt = makeSystemPrompt();

  const oldMsgs = makeOldTaskMessages(100);
  const currentMsgs = makeCurrentTaskMessages();
  const history = [...oldMsgs, ...currentMsgs];

  for (let i = 0; i < 3; i++) {
    const result = await buildContext({
      systemPrompt,
      toolDefs: [],
      goal: '实现认证模块',
      messages: history,
      contextWindow: 16384,
      maxOutputTokens: 1024,
      options: { workingSet: true, recentUnits: 3, activeTaskId: 'current-task' },
    });
    const sysMsg = result.messages.find((m) => m.role === 'system');
    assert.ok(sysMsg?.content?.includes('REST'), `第 ${i + 1} 次：REST 历史应保留`);
    assert.ok(sysMsg?.content?.includes('已失效'), `第 ${i + 1} 次：失效标记应保持`);
    assert.ok(sysMsg?.content?.includes('GraphQL'), `第 ${i + 1} 次：GraphQL 当前有效`);
  }
});


test('B05-资源 200 条消息的上下文构建耗时与 token 分布', async () => {
  const systemPrompt = makeSystemPrompt();
  const oldMsgs = makeOldTaskMessages(200);
  const currentMsgs = makeCurrentTaskMessages();
  const history = [...oldMsgs, ...currentMsgs];

  const t0 = performance.now();
  const result = await buildContext({
    systemPrompt,
    toolDefs: [],
    goal: '实现认证模块',
    messages: history,
    contextWindow: 16384,
    maxOutputTokens: 1024,
    options: { workingSet: true, recentUnits: 3, activeTaskId: 'current-task' },
  });
  const elapsed = performance.now() - t0;

  console.log(`  构建耗时: ${elapsed.toFixed(1)}ms`);
  console.log(`  最终 token: ${result.budget.finalTotal}`);
  console.log(`  淘汰模式: ${result.budget.evictMode}`);
  console.log(`  淘汰单元: ${result.budget.droppedUnits}`);
  console.log(`  淘汰 token: ${result.budget.droppedTokens}`);
  console.log(`  换出清单: ${result.budget.evictionManifest ? '是' : '否'} (${result.budget.manifestItems} 项, ${result.budget.manifestTokens} tokens)`);

  assert.ok(elapsed < 5000, `构建耗时应 < 5s，实际 ${elapsed.toFixed(1)}ms`);
  assert.ok(result.budget.finalTotal <= 16384, `不超窗：${result.budget.finalTotal}`);
});
