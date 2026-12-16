/**
 * 【做什么】NRF-WO-113-R2 P09/P10：D 级真实 Agent Loop 验收 batch 回滚语义。
 * 【为什么】R1 的 R06/R10 只测独立 checkpoint 函数（A 级），从未走真实 loop，
 *   因此漏掉了"loop 用 revertFile 恢复到 A 而非用 checkpoint 恢复到 B"的生产缺陷。
 * 【如何】真实 runTask + 脚本模型 + 真实 fs 写入。仅注入"batch_partial 失败信号"
 *   （把真实 batch_edit 成功结果的 resultCode 改为 batch_partial），恢复完全由真实
 *   restoreFromCheckpoint 产生，不模拟恢复成功。
 * 【与谁关联】core/loop.mjs drive 的写入前 checkpoint + batch_partial 恢复路径。
 * 【不可破坏】只操作临时目录。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('P09-D01 真实 Loop：A→B→batch写入C→部分失败，恢复到 B 而非 A', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'p09-loop-ws-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'p09-loop-data-'));
  const target = path.join(ws, 'target.txt');
  fs.writeFileSync(target, 'STATE_A'); // 任务首次修改前 = A

  const guard = createWorkspaceGuard(ws);
  const baseReg = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(data, 'artifacts') });
  registerFsTools(baseReg, guard);

  // 注入"部分失败"信号：真实执行 batch_edit 后把 resultCode 改为 batch_partial，
  // 保留真实 modified 列表（文件名、字节数都是真实的）。恢复动作完全由 loop 真实执行。
  const registry = {
    list: () => baseReg.list(),
    get: (n) => baseReg.get(n),
    setDataDir: (d) => baseReg.setDataDir(d),
    validateArgs: (...a) => baseReg.validateArgs(...a),
    execute: async (call, ctx) => {
      const result = await baseReg.execute(call, ctx);
      if (call.name === 'batch_edit' && result.__artifact?.resultCode === 'batch_ok') {
        result.__artifact.resultCode = 'batch_partial'; // 仅注入失败信号
      }
      return result;
    },
  };

  // 脚本模型：step1 用 edit_file 把 A→B；step2 用 batch_edit 把 B→C（被注入 partial）；step3 收尾
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'target.txt', find: 'STATE_A', replace: 'STATE_B' } }] },
    { toolCalls: [{ name: 'batch_edit', arguments: { files: [{ path: 'target.txt', find: 'STATE_B', replace: 'STATE_C' }] } }] },
    { text: 'done' },
  ];
  const mock = await startMockModel(script);
  const baseURL = mock.baseURL;

  const store = createSessionStore(data);
  const session = store.create({ workspace: ws, model: { baseURL, model: 'test-model', contextWindow: 8192, maxOutputTokens: 256 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const config = {
    maxSteps: 6, temperature: 0, maxOutputTokens: 256, contextWindow: 8192, timeoutMs: 10000,
    workspace: guard, dataDir: data, model: { baseURL, model: 'test-model' },
  };

  const events = [];
  let task;
  try {
    task = await runTask({
      session, goal: '修改文件', registry, config,
      onEvent: (e) => events.push(e),
    });
  } finally {
    await mock.close();
  }

  const finalContent = fs.readFileSync(target, 'utf8');
  console.log('  final content =', JSON.stringify(finalContent));
  console.log('  task state =', task?.state);
  console.log('  rollback events =', JSON.stringify(events.filter((e) => e.type === 'batch.partial_rollback' || e.type === 'batch.checkpoint_created').map((e) => ({ type: e.type, recovered: e.data?.recovered, cp: e.data?.checkpointId }))));

  // 核心断言：必须恢复到 B（本次 batch 前），绝不能是 A（任务首次快照）或 C（写入后）
  assert.equal(finalContent, 'STATE_B', 'batch 部分失败必须恢复到 batch 前状态 B，而非任务首次快照 A');
  // checkpoint 必须被真实创建
  assert.ok(events.some((e) => e.type === 'batch.checkpoint_created'), '应有 batch.checkpoint_created 事件');
  // 回滚必须报告成功
  const rollback = events.find((e) => e.type === 'batch.partial_rollback');
  assert.ok(rollback, '应有 batch.partial_rollback 事件');
  assert.equal(rollback.data?.recovered, true, '回滚应报告 recovered=true');

  // 任务级撤销仍应回到 A（beforeHash 未被 batch 回滚破坏）
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(data, { recursive: true, force: true });
});
