// Tests for unit.truncation-recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

function setup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'p04-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// NOT_IMPLEMENTED\n');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  registry.setDataDir(path.join(ws, 'data'));
  registerFsTools(registry, guard);
  registerTerminalTools(registry);
  return { ws, guard, registry };
}

const model = (srv) => ({
  baseURL: srv.baseURL, model: 'm', contextWindow: 16384,
  maxOutputTokens: 32, provider: 'openai',
});

async function run(script, goal, { onEvent, signal } = {}) {
  const ctx = setup();
  const srv = await startMockModel(script);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({
    workspace: ctx.ws, model: model(srv),
  });
  const events = [];
  const task = await runTask({
    session, goal, registry: ctx.registry,
    config: {
      maxSteps: 4, contextWindow: 16384, maxOutputTokens: 32,
      timeoutMs: 20000, workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'),
    },
    onEvent: (e) => { events.push(e); onEvent?.(e, { session, task: null }); },
    signal,
  });
  await srv.close();
  return { task, events, ctx };
}


test('T01: finishReason=length 持续截断 → FAILED(length_truncated)，不交付半句', async () => {
  const { task, events } = await run([
    { text: '这是一段很长的回答，但被截断', finishReason: 'length' },
    { text: '还是被截断', finishReason: 'length' },
    { text: '仍然截断', finishReason: 'length' },
  ], '介绍一下这个项目');
  assert.equal(task.state, 'FAILED', '持续截断不得判完成');
  assert.equal(task.stopReason, 'length_truncated');
  assert.ok(events.some((e) => e.type === 'turn.nudge' && e.data.reason === 'output_truncated'),
    '首次截断必须触发 output_truncated 纠偏');
});

test('T02: 截断后补答完整 → COMPLETED，且结果不含半句前缀', async () => {
  const { task } = await run([
    { text: '半句被截断的回答', finishReason: 'length' },
    { text: '这是完整简洁的结论。', finishReason: 'stop' },
  ], '介绍一下这个项目');
  assert.equal(task.state, 'COMPLETED');
  assert.equal(task.result, '这是完整简洁的结论。',
    '最终结果不得拼接被截断的半句');
});

test('T03: finishReason=max_tokens 与 length 同等处理', async () => {
  const { task } = await run([
    { text: '被 max_tokens 截断', finishReason: 'max_tokens' },
    { text: '被 max_tokens 截断', finishReason: 'max_tokens' },
  ], '介绍一下这个项目');
  assert.equal(task.state, 'FAILED');
  assert.equal(task.stopReason, 'length_truncated');
});

test('T04: 正常结束（stop）仍判完成，不受截断逻辑影响', async () => {
  const { task } = await run([{ text: '一个完整的回答。', finishReason: 'stop' }], '介绍一下这个项目');
  assert.equal(task.state, 'COMPLETED');
  assert.equal(task.result, '一个完整的回答。');
});


test('T05: 工具参数是半截 JSON → 工具拒执行，施工任务不判完成', async () => {
  const { task, events, ctx } = await run([
    { toolCalls: [{ name: 'write_file', raw: '{"path":"src/app.js","content":"export co' }] },
    { text: 'implemented' }, { text: 'done' }, { text: 'done' },
  ], 'implement app.js');
  assert.equal(task.state, 'FAILED', '参数不完整的写入不得判完成');
  const toolResults = events.filter((e) => e.type === 'tool.result');
  assert.ok(toolResults.length >= 1, '工具应被调用一次（然后被拒绝）');
  assert.equal(toolResults[0].data.outcome, 'FAILED', '不完整参数必须被拒绝执行');
  assert.match(fs.readFileSync(path.join(ctx.ws, 'src', 'app.js'), 'utf8'), /NOT_IMPLEMENTED/,
    '被拒绝的写入不得改动源码');
});


test('T06: 用户中断 → CANCELLED，不被判完成也不判失败', async () => {
  const ac = new AbortController();
  const { task } = await run(
    [
      { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] },
      { text: 'done' }, { text: 'done' },
    ],
    'implement app.js',
    { signal: ac.signal, onEvent: (e) => { if (e.type === 'tool.result') ac.abort(); } },
  );
  assert.equal(task.state, 'CANCELLED', '中断必须体现为 CANCELLED');
});


test('T07: 模型返回 500 → 不静默判完成（WAITING 或 FAILED）', async () => {
  const { task } = await run([{ fail500: true }], '介绍一下这个项目');
  assert.ok(['WAITING', 'FAILED'].includes(task.state),
    `异常终止不得判完成，实际 ${task.state}`);
});
