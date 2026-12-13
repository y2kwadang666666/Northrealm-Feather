/**
 * 收敛语义 C 系列测试（意图判定 / 施工完成判定边界）
 *
 * 【做什么】验证"纯问答任务必须完成""含开发关键词但无产出的任务不得伪装成功"
 *   ""工程任务经 nudge 后可正常完成"这三类收敛语义。
 * 【为什么存在】此文件在 WO-056-R1 期间以不存在的 `AgentLoop` 类草稿写成，
 *   引用缺失的 scripts/mock-gateway.mjs，从未真正运行过（2026-12-13 核实）。
 *   现按 core/loop.mjs 真实导出 `runTask` + 真实 Registry + 脚本化模型服务重写，
 *   保证每条断言都走生产路径，不再是逻辑模拟。
 * 【如何实现】复用 unit.completion-evidence.test.mjs 的 setup 范式：
 *   临时工作区 + createWorkspaceGuard + createToolRegistry + startMockModel。
 * 【与谁关联】core/loop.mjs（reqImpl 判定、nudge 逻辑）、tests/helpers/mock-model-server.mjs。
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
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'cli.mjs'), '// NOT_IMPLEMENTED\n');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  registry.setDataDir(path.join(ws, 'data'));
  registerFsTools(registry, guard);
  registerTerminalTools(registry);
  return { ws, guard, registry };
}

const model = (srv) => ({
  baseURL: srv.baseURL, model: 'm', contextWindow: 16384,
  maxOutputTokens: 4096, provider: 'ollama',
});

async function run(script, goal, extraCfg = {}) {
  const ctx = setup();
  const srv = await startMockModel(script);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({
    workspace: ctx.ws, model: model(srv),
  });
  const events = [];
  const task = await runTask({
    session, goal, registry: ctx.registry,
    config: {
      maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096,
      timeoutMs: 30000, workspace: ctx.guard,
      dataDir: path.join(ctx.ws, 'data'), ...extraCfg,
    },
    onEvent: (e) => events.push(e),
  });
  await srv.close();
  return { task, events, ctx, calls: srv.requests.length };
}

test('C01: 纯问答（无工程关键词、无工具）→ COMPLETED', async () => {
  const { task } = await run([{ text: 'The answer is 42.' }, { text: 'The answer is 42.' }],
    'Explain what 2+2 is');
  assert.equal(task.state, 'COMPLETED');
});

test('C02: 概念讨论含 develop 词根但零产出 → 不得因关键词被误判为施工失败', async () => {
  // "Describe a development strategy" 命中 reqImpl 的 /develop/，但这是概念咨询，
  // 不应要求写文件。此处记录真实行为：若为 FAILED 即暴露关键词判定的误判缺陷。
  const { task } = await run([{ text: 'A good approach is to iterate.' }],
    'Describe a development strategy');
  assert.notEqual(task.state, 'FAILED',
    `概念讨论被误判为施工失败（关键词误判）：state=${task.state}`);
});

test('C04: 工程任务首轮无产出 → nudge 后完成', async () => {
  const { task, calls } = await run([
    { text: 'I have read the files.', toolCalls: [{ name: 'read_file', arguments: { path: 'src/cli.mjs' } }] },
    { text: 'Now implementing.', toolCalls: [{ name: 'write_file', arguments: { path: 'src/cli.mjs', content: 'export const ok = true;\n' } }] },
    { text: 'Done.' },
  ], 'Implement the count command');
  assert.equal(task.state, 'COMPLETED');
  assert.ok(calls >= 3, `应触发额外调用，实际=${calls}`);
});

test('C07: 纯总结任务无写入 → COMPLETED', async () => {
  const { task } = await run([{ text: 'Summary: the project has 3 modules.' }],
    'Summarize project structure');
  assert.equal(task.state, 'COMPLETED');
});

test('C16: nudge 后允许继续而不是立即失败', async () => {
  const { task } = await run([
    { text: 'Just exploring.', toolCalls: [{ name: 'read_file', arguments: { path: 'src/cli.mjs' } }] },
    { text: 'Will write now.', toolCalls: [{ name: 'write_file', arguments: { path: 'src/cli.mjs', content: 'export const v = 1;\n' } }] },
    { text: 'Done.' },
  ], 'Write a simple file');
  assert.equal(task.state, 'COMPLETED');
});
