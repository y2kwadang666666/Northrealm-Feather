// Tests for unit.long-session-context.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildContext } from '../core/context.mjs';
import { createProjectMemory } from '../core/project-memory.mjs';

function fillHistory(n, perLen) {
  const msgs = [];
  for (let i = 0; i < n; i++) {
    msgs.push({ role: 'user', content: `历史消息 ${i}: ` + 'x'.repeat(perLen) });
    msgs.push({ role: 'assistant', content: `回应 ${i}: ` + 'y'.repeat(perLen) });
  }
  return msgs;
}

test('§8.1 长历史触发裁剪后系统提示(项目规范)完整保留 + 请求不超窗', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lsc-'));
  const pm = createProjectMemory(ws, 'lsc1');
  pm.recordUserRequirements(
    [{ scope: 'project', text: '所有 API 必须使用 HTTPS', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  const mem = pm.loadProjectMemory({ contextWindow: 4096 });
  const projectMemText = pm.formatProjectMemory(mem);
  assert.ok(projectMemText.includes('HTTPS'), '项目记忆含强约束');

  const systemPrompt = 'You are Feather. ' + projectMemText;
  const toolDefs = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
  const goal = '完成当前任务';
  const messages = fillHistory(20, 150);

  const result = await buildContext({
    systemPrompt,
    toolDefs,
    goal,
    messages,
    contextWindow: 4096,
    maxOutputTokens: 256,
    options: { workingSet: true },
  });

  const finalTotal = result.budget?.finalTotal ?? 0;
  assert.ok(finalTotal <= 4096, `最终 token ${finalTotal} ≤ 窗口 4096`);
  const sysMsg = result.messages.find((m) => m.role === 'system');
  assert.ok(sysMsg, 'system 消息存在');
  assert.ok(sysMsg.content.includes('HTTPS'), '系统提示含项目强约束（未被淘汰）');
  assert.ok('evictMode' in (result.budget ?? {}), 'budget 含 evictMode 字段（裁剪策略已运行）');
  assert.ok(result.messages[0]?.role === 'system', 'messages 第一项是 system');
  fs.rmSync(ws, { recursive: true, force: true });
});

test('§8.2 已失效要求在长会话注入中不复活（supersedes 状态保持）', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lsc2-'));
  const pm = createProjectMemory(ws, 'lsc2');
  pm.recordUserRequirements(
    [{ scope: 'project', text: '用 REST API', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  pm.recordUserRequirements(
    [{ scope: 'project', text: '改用 GraphQL', source: '用户', ts: '2026-12-08T11:00:00', supersedes: '用 REST API' }],
    [],
    '2026-12-08T11:00:00',
  );
  for (let i = 0; i < 3; i++) {
    const mem = pm.loadProjectMemory({ contextWindow: 4096 });
    const text = pm.formatProjectMemory(mem);
    assert.ok(text.includes('用 REST API') && text.includes('[已失效'), `第${i + 1}次读取: REST 仍失效`);
    assert.ok(text.includes('改用 GraphQL'), `第${i + 1}次读取: GraphQL 仍当前有效`);
  }
  fs.rmSync(ws, { recursive: true, force: true });
});

test('§8.3 上下文不足时优先淘汰普通历史，不淘汰当前有效强约束', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lsc3-'));
  const pm = createProjectMemory(ws, 'lsc3');
  pm.recordUserRequirements(
    [{ scope: 'project', text: '代码必须通过 lint 检查', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  const mem = pm.loadProjectMemory({ contextWindow: 2048 });
  const projectMemText = pm.formatProjectMemory(mem);
  const systemPrompt = 'System prompt. ' + projectMemText;
  const toolDefs = [];
  const goal = 'do it';
  const messages = fillHistory(10, 150);

  const result = await buildContext({
    systemPrompt,
    toolDefs,
    goal,
    messages,
    contextWindow: 2048,
    maxOutputTokens: 128,
    options: { workingSet: true },
  });
  const sysMsg = result.messages.find((m) => m.role === 'system');
  assert.ok(sysMsg && sysMsg.content.includes('lint'), '小窗口下强约束仍保留（优先淘汰普通历史）');
  assert.ok((result.budget?.finalTotal ?? 0) <= 2048, '不超窗');
  fs.rmSync(ws, { recursive: true, force: true });
});
