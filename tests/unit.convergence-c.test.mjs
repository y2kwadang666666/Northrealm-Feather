// Tests for unit.convergence-c.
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
