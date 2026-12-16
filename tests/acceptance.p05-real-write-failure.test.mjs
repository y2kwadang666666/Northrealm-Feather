/**
 * 【做什么】NRF-WO-113-R3 P05：真实文件写入中途失败验收 F01-F04。
 * 【为什么】R2 的 D 级测试是"真实写入成功后篡改 resultCode"，未验证真实写入异常。
 * 【如何】真实 runTask → registry.execute → 真实 fs.batch_edit。
 *   通过 config.__testWriteFailure 在 fs.batchEdit 的真实 fs.writeFileSync 调用边界
 *   注入 EIO（生产路径不传该字段）。恢复由真实 checkpoint 完成，不伪造任何结果。
 * 【覆盖】
 *   F01 三文件：file1 写入成功、file2 真实 EIO 失败、file3 未执行；file1 恢复 B1
 *   F02 写入后恢复前外部修改 D1：D1 不被覆盖，recovered=false
 *   F03 未知快照失败状态：Fail-Closed，文件未改，模型收到失败
 *   F04 恢复结果一致性：本次不算新增产物，A→B 成果保留
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { listTaskSnapshots, snapshotDirOf, getChangeList } from '../core/task-snapshot.mjs';

function baseSetup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-f01-ws-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-f01-data-'));
  return { ws, data };
}

async function runLoop({ ws, data, script, extraConfig = {} }) {
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(data, 'artifacts') });
  registerFsTools(registry, guard);
  const mock = await startMockModel(script);
  const store = createSessionStore(data);
  const session = store.create({ workspace: ws, model: { baseURL: mock.baseURL, model: 'm', contextWindow: 8192, maxOutputTokens: 512 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const events = [];
  let task;
  try {
    task = await runTask({
      session,
      goal: '批量修改文件',
      registry,
      config: {
        maxSteps: 6, temperature: 0, maxOutputTokens: 512, contextWindow: 8192,
        timeoutMs: 10000, workspace: guard, dataDir: data,
        model: { baseURL: mock.baseURL, model: 'm' },
        ...extraConfig,
      },
      onEvent: (e) => events.push(e),
    });
  } finally { await mock.close(); }
  return { task, events, session };
}
const batchCall = (files) => ({ toolCalls: [{ name: 'batch_edit', arguments: { files } }] });

test('F01 真实写入中途 EIO：file1 恢复 B1，file2 保持 B2，file3 未写', async () => {
  const { ws, data } = baseSetup();
  const f1 = path.join(ws, 'file1.txt'), f2 = path.join(ws, 'file2.txt'), f3 = path.join(ws, 'file3.txt');
  fs.writeFileSync(f1, 'B1'); fs.writeFileSync(f2, 'B2'); fs.writeFileSync(f3, 'B3');

  // step1: 任务内先把 file1 从 A1 改成 B1（合法前置修改，证明恢复到 B1 而非 A1）
  fs.writeFileSync(f1, 'A1');
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'file1.txt', find: 'A1', replace: 'B1' } }] },
    batchCall([
      { path: 'file1.txt', find: 'B1', replace: 'C1' },
      { path: 'file2.txt', find: 'B2', replace: 'C2' },
      { path: 'file3.txt', find: 'B3', replace: 'C3' },
    ]),
    { text: 'done' },
  ];
  const { task, events, session } = await runLoop({
    ws, data, script,
    extraConfig: { __testWriteFailure: { path: 'file2.txt', code: 'EIO' } },
  });

  const d1 = fs.readFileSync(f1, 'utf8'), d2 = fs.readFileSync(f2, 'utf8'), d3 = fs.readFileSync(f3, 'utf8');
  console.log('  F01 disk:', { d1, d2, d3 }, 'state=', task.state);
  const rollback = events.find((e) => e.type === 'batch.partial_rollback');
  console.log('  F01 rollback:', JSON.stringify(rollback?.data || {}).slice(0, 400));

  // 核心断言
  assert.equal(d1, 'B1', 'file1 必须恢复到本次 batch 前的 B1（不是 A1，也不是 C1）');
  assert.equal(d2, 'B2', 'file2 写入阶段 EIO，应保持 B2');
  assert.equal(d3, 'B3', 'file3 在 file2 失败后未执行，应保持 B3');
  assert.ok(rollback, '应有 batch.partial_rollback 事件');
  const pf = rollback.data?.perFile || [];
  const f2entry = pf.find((x) => (x.path || '').includes('file2'));
  assert.ok(f2entry && f2entry.status === 'not_modified', 'file2 应标记为 not_modified（EIO 写入失败）');
  const f3entry = pf.find((x) => (x.path || '').includes('file3'));
  assert.ok(f3entry && f3entry.status === 'not_attempted', 'file3 应标记为 not_attempted（失败后停止）');
  // 原始任务快照仍保留（可从 B1 撤回到 A1）
  const tasks = listTaskSnapshots(data, session.id);
  assert.ok(tasks.length > 0, '原始任务快照应保留');
  const snapDir = snapshotDirOf(data, session.id, tasks[0]);
  const list = getChangeList({ sessionDir: snapDir });
  assert.ok(JSON.stringify(list).includes('file1.txt'), 'file1 变更记录应保留');
});

test('F02 外部修改 D1 保护：写入后恢复前被外部改，D1 不被覆盖且非 recovered', async () => {
  const { ws, data } = baseSetup();
  const f1 = path.join(ws, 'f1.txt');
  fs.writeFileSync(f1, 'B1');

  // 用自定义 registry 在 batch_edit 真实写入 C1 后、返回前注入外部修改 D1
  const guard = createWorkspaceGuard(ws);
  const baseReg = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(data, 'artifacts') });
  registerFsTools(baseReg, guard);
  const registry = {
    list: () => baseReg.list(), get: (n) => baseReg.get(n),
    setDataDir: (d) => baseReg.setDataDir(d), validateArgs: (...a) => baseReg.validateArgs(...a),
    execute: async (call, ctx) => {
      const r = await baseReg.execute(call, ctx);
      if (call.name === 'batch_edit' && r.__artifact?.resultCode === 'batch_ok') {
        // 真实写入 C1 已完成；注入外部修改 D1（模拟外部进程）
        fs.writeFileSync(f1, 'D1_EXTERNAL');
        r.__artifact.resultCode = 'batch_partial';
      }
      return r;
    },
  };
  const script = [
    batchCall([{ path: 'f1.txt', find: 'B1', replace: 'C1' }]),
    { text: 'done' },
  ];
  const mock = await startMockModel(script);
  const store = createSessionStore(data);
  const session = store.create({ workspace: ws, model: { baseURL: mock.baseURL, model: 'm', contextWindow: 8192, maxOutputTokens: 512 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const events = [];
  await runTask({
    session, goal: '修改文件', registry,
    config: { maxSteps: 5, temperature: 0, maxOutputTokens: 512, contextWindow: 8192, timeoutMs: 10000, workspace: guard, dataDir: data, model: { baseURL: mock.baseURL, model: 'm' } },
    onEvent: (e) => events.push(e),
  });
  await mock.close();

  const d = fs.readFileSync(f1, 'utf8');
  const rollback = events.find((e) => e.type === 'batch.partial_rollback');
  console.log('  F02 disk:', JSON.stringify(d), 'recovered=', rollback?.data?.recovered, 'basis=', JSON.stringify(rollback?.data?.perFile || []).slice(0, 200));
  assert.equal(d, 'D1_EXTERNAL', '外部修改 D1 绝不能被回滚覆盖成 B1');
  assert.notEqual(rollback?.data?.recovered, true, '不得报告 recovered=true（存在外部修改）');
  const f1entry = (rollback?.data?.perFile || []).find((x) => (x.path || '').includes('f1'));
  assert.ok(f1entry && ['conflict'].includes(f1entry.status), 'file1 应标记 conflict');
  // 恢复证据仍在（checkpoint 保留供诊断）
  assert.ok(events.some((e) => e.type === 'batch.checkpoint_created'), 'checkpoint 创建证据应保留');
});

test('F03 未知快照失败状态：Fail-Closed，文件未改，模型收到失败', async () => {
  const { ws, data } = baseSetup();
  const f = path.join(ws, 't.txt');
  fs.writeFileSync(f, 'ORIGINAL');
  const beforeHash = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

  // 注入一个"未知"recordFileBefore 返回状态：用坏 dataDir 触发初始化失败（未知类）
  const badData = path.join(data, 'bad');
  fs.writeFileSync(badData, 'file not dir');
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 't.txt', find: 'ORIGINAL', replace: 'MUTATED' } }] },
    { text: 'done' },
  ];
  const { events } = await runLoop({ ws, data, script, extraConfig: { dataDir: badData } });
  const afterHash = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const tr = events.find((e) => e.type === 'tool.result' && e.data?.error?.code === 'SNAPSHOT_BLOCKED');
  console.log('  F03 hash unchanged:', beforeHash === afterHash, 'blocked=', !!tr);
  assert.equal(afterHash, beforeHash, '未知快照失败时原始文件 SHA-256 必须不变');
  assert.ok(tr, '模型/事件应收到 SNAPSHOT_BLOCKED 失败结果');
});

test('F04 恢复一致性：本次不算新增产物，A→B 成果保留，模型收到真实结论', async () => {
  const { ws, data } = baseSetup();
  const f = path.join(ws, 'x.txt');
  fs.writeFileSync(f, 'A');
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'x.txt', find: 'A', replace: 'B' } }] },
    batchCall([{ path: 'x.txt', find: 'B', replace: 'C' }]), // 不注入失败，batch 全成功
    { text: 'done' },
  ];
  // 让 batch 变成 partial 且已恢复：注入失败信号（本测试只验证结果一致性，不验证写入异常）
  const guard = createWorkspaceGuard(ws);
  const baseReg = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(data, 'artifacts') });
  registerFsTools(baseReg, guard);
  const registry = {
    list: () => baseReg.list(), get: (n) => baseReg.get(n),
    setDataDir: (d) => baseReg.setDataDir(d), validateArgs: (...a) => baseReg.validateArgs(...a),
    execute: async (call, ctx) => {
      const r = await baseReg.execute(call, ctx);
      if (call.name === 'batch_edit' && r.__artifact?.resultCode === 'batch_ok') r.__artifact.resultCode = 'batch_partial';
      return r;
    },
  };
  const mock = await startMockModel(script);
  const store = createSessionStore(data);
  const session = store.create({ workspace: ws, model: { baseURL: mock.baseURL, model: 'm', contextWindow: 8192, maxOutputTokens: 512 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const events = [];
  const task = await runTask({
    session, goal: '修改文件', registry,
    config: { maxSteps: 5, temperature: 0, maxOutputTokens: 512, contextWindow: 8192, timeoutMs: 10000, workspace: guard, dataDir: data, model: { baseURL: mock.baseURL, model: 'm' } },
    onEvent: (e) => events.push(e),
  });
  await mock.close();

  const disk = fs.readFileSync(f, 'utf8');
  const rollback = events.find((e) => e.type === 'batch.partial_rollback');
  const toolResult = events.filter((e) => e.type === 'tool.result').pop();
  console.log('  F04 disk:', JSON.stringify(disk), 'recovered=', rollback?.data?.recovered, 'finalState=', JSON.stringify(toolResult?.data?.finalState || {}).slice(0, 200));
  assert.equal(disk, 'B', 'batch 回滚后应保留任务此前 B 成果（不是 A，也不是 C）');
  assert.equal(rollback?.data?.recovered, true, 'batch 应报告已恢复');
  assert.equal(toolResult?.data?.finalState?.attemptedWrite, true, '最终状态应如实记录本次发生过写入');
  assert.equal(toolResult?.data?.finalState?.netChanges?.length, 0, '成功回滚后净变化应为 0');
  assert.equal(toolResult?.data?.finalState?.taskPriorStatePreserved, true, '任务此前 B 成果应保留');
});
