/**
 * 输出截断与任务恢复反例（WO-057 P04）
 *
 * 【做什么】把"非正常结束"的每条路径固定成可复现反例：输出被 token 上限截断、
 *   工具参数不完整、用户中断、模型服务异常终止。
 * 【为什么】这些路径此前没有完整覆盖：实测 finishReason=length 的回答会被判 COMPLETED，
 *   用户拿到的是半句话却显示"已完成"。断流、异常若处理不当也会静默变成成功。
 * 【如何实现】全部走真实 runTask + 真实 ToolRegistry + 脚本化模型服务；
 *   截断用 OpenAI 协议（可控制 finish_reason），不完整参数用 mock 的 raw 字段。
 * 【与谁关联】core/loop.mjs（truncatedNudged、中断与异常分支）、tools/registry.mjs（参数校验）。
 */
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

// 用 openai 协议：mock 才能控制 finish_reason（ollama NDJSON 分支固定 done_reason=stop）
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

// ── 1. 输出截断 ──

test('T01: finishReason=length 持续截断 → FAILED(length_truncated)，不交付半句', async () => {
  const { task, events } = await run([
    { text: '这是一段很长的回答，但被截断', finishReason: 'length' },
    { text: '还是被截断', finishReason: 'length' },
    { text: '仍然截断', finishReason: 'length' },
  ], '介绍一下这个项目');
  assert.equal(task.state, 'FAILED', '持续截断不得判完成');
  assert.equal(task.stopReason, 'length_truncated');
  // 必须发出过截断纠偏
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

// ── 2. 工具参数不完整 ──

test('T05: 工具参数是半截 JSON → 工具拒执行，施工任务不判完成', async () => {
  const { task, events, ctx } = await run([
    // raw：故意给半截 JSON，模拟输出被截断在参数中途
    { toolCalls: [{ name: 'write_file', raw: '{"path":"src/app.js","content":"export co' }] },
    { text: 'implemented' }, { text: 'done' }, { text: 'done' },
  ], 'implement app.js');
  assert.equal(task.state, 'FAILED', '参数不完整的写入不得判完成');
  const toolResults = events.filter((e) => e.type === 'tool.result');
  assert.ok(toolResults.length >= 1, '工具应被调用一次（然后被拒绝）');
  assert.equal(toolResults[0].data.outcome, 'FAILED', '不完整参数必须被拒绝执行');
  // 源码应保持原样
  assert.match(fs.readFileSync(path.join(ctx.ws, 'src', 'app.js'), 'utf8'), /NOT_IMPLEMENTED/,
    '被拒绝的写入不得改动源码');
});

// ── 3. 用户中断 ──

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

// ── 4. 模型服务异常终止 ──

test('T07: 模型返回 500 → 不静默判完成（WAITING 或 FAILED）', async () => {
  const { task } = await run([{ fail500: true }], '介绍一下这个项目');
  assert.ok(['WAITING', 'FAILED'].includes(task.state),
    `异常终止不得判完成，实际 ${task.state}`);
});
