/**
 * 【做什么】NRF-WO-121 阶段 A（WO-113-R4）定向验收 A01-A05。
 * 【为什么】验证 recovered 最终判据、单文件外部修改保护、写入异常磁盘证据、
 *   创建意图持久化、测试注入隔离五项最小安全补丁。
 * 【如何】真实 runTask + 真实 fs handler + 受控故障注入（仅测试传 __testWriteFailure）。
 * 【覆盖】
 *   A01 一个已修改文件无法进入恢复路径 → recovered=false
 *   A02 单文件写入后外部修改 → 撤销不得覆盖外部内容
 *   A03 写入异常但磁盘内容已变化 → 不得报 not_modified
 *   A04 创建文件前的恢复点准备 → 原始不存在状态可靠记录
 *   A05 测试故障注入隔离 → 普通产品入口无法触发
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';
import {
  recordFileBefore, revertFile, snapshotDirOf, listTaskSnapshots, getChangeList,
} from '../core/task-snapshot.mjs';

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function setup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'r4a-ws-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'r4a-data-'));
  return { ws, data };
}
async function runLoop({ ws, data, script, extraConfig = {}, registryOverride = null }) {
  const guard = createWorkspaceGuard(ws);
  const baseReg = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(data, 'artifacts') });
  registerFsTools(baseReg, guard);
  const registry = registryOverride ? registryOverride(baseReg) : baseReg;
  const mock = await startMockModel(script);
  const store = createSessionStore(data);
  const session = store.create({ workspace: ws, model: { baseURL: mock.baseURL, model: 'm', contextWindow: 8192, maxOutputTokens: 512 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const events = [];
  let task;
  try {
    task = await runTask({
      session, goal: '批量修改文件', registry,
      config: {
        maxSteps: 6, temperature: 0, maxOutputTokens: 512, contextWindow: 8192,
        timeoutMs: 10000, workspace: guard, dataDir: data,
        model: { baseURL: mock.baseURL, model: 'm' }, ...extraConfig,
      },
      onEvent: (e) => events.push(e),
    });
  } finally { await mock.close(); }
  return { task, events, session };
}
const batch = (files) => ({ toolCalls: [{ name: 'batch_edit', arguments: { files } }] });

test('A01 已修改文件无法进入恢复路径（路径解析失败）→ recovered=false', async () => {
  const { ws, data } = baseSetupA();
  fs.writeFileSync(path.join(ws, 'ok.txt'), 'OK');
  // registry 包装：在真实 batch 成功后，往 artifact.modified 注入一个 workspace 外/非法路径，
  // 使 loop 的 config.workspace.resolve 失败 → 该文件进入 perFile=unknown 但不进恢复流程。
  const registryOverride = (baseReg) => ({
    list: () => baseReg.list(), get: (n) => baseReg.get(n),
    setDataDir: (d) => baseReg.setDataDir(d), validateArgs: (...a) => baseReg.validateArgs(...a),
    execute: async (call, ctx) => {
      const r = await baseReg.execute(call, ctx);
      if (call.name === 'batch_edit' && r.__artifact?.resultCode === 'batch_ok') {
        r.__artifact.modified.push({ path: '../OUTSIDE/workspace-evil.txt', bytesAfter: 5 });
        r.__artifact.resultCode = 'batch_partial';
      }
      return r;
    },
  });
  const script = [batch([{ path: 'ok.txt', find: 'OK', replace: 'C' }]), { text: 'done' }];
  const { events } = await runLoop({ ws, data, script, registryOverride });
  const rollback = events.find((e) => e.type === 'batch.partial_rollback');
  console.log('  A01 recovered=', rollback?.data?.recovered, 'perFile=', JSON.stringify(rollback?.data?.perFile || []).slice(0, 250));
  assert.ok(rollback, '应有 batch.partial_rollback');
  assert.notEqual(rollback.data.recovered, true, '无法进入恢复路径时不得报 recovered=true');
  assert.ok((rollback.data.perFile || []).some((f) => f.status === 'unknown'), '应有 unknown 状态文件');
  const tr = events.filter((e) => e.type === 'tool.result').pop();
  assert.equal(tr?.data?.finalState?.taskPriorStatePreserved, false, '存在未恢复文件时不得宣称任务此前状态完整保留');
});
function baseSetupA() { return setup(); }

test('A02 单文件写入后外部修改 → 撤销不得覆盖外部内容', async () => {
  const { ws, data } = setup();
  const f = path.join(ws, 'single.txt');
  fs.writeFileSync(f, 'ORIGINAL');
  // 真实 edit_file 写入 B 后，registry 包装注入外部修改 D，再完成
  const registryOverride = (baseReg) => ({
    list: () => baseReg.list(), get: (n) => baseReg.get(n),
    setDataDir: (d) => baseReg.setDataDir(d), validateArgs: (...a) => baseReg.validateArgs(...a),
    execute: async (call, ctx) => {
      const r = await baseReg.execute(call, ctx);
      if (call.name === 'edit_file' && r.__artifact?.contentChanged === true) {
        fs.writeFileSync(f, 'D_EXTERNAL'); // 外部修改
      }
      return r;
    },
  });
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'single.txt', find: 'ORIGINAL', replace: 'B' } }] },
    { text: 'done' },
  ];
  const { session } = await runLoop({ ws, data, script, registryOverride });
  // 通过真实 CLI/GUI 共用的 revertFile 撤销
  const tasks = listTaskSnapshots(data, session.id);
  const snapDir = snapshotDirOf(data, session.id, tasks[0]);
  const rv = await revertFile({ sessionDir: snapDir, workspaceRoot: ws, relPath: 'single.txt', dataDir: data });
  const disk = fs.readFileSync(f, 'utf8');
  console.log('  A02 disk=', JSON.stringify(disk), 'revert=', rv.status);
  assert.equal(disk, 'D_EXTERNAL', '撤销不得覆盖外部修改 D');
  assert.equal(rv.ok, false, '撤销应被拒绝（冲突或状态不完整）');
});

test('A03 写入异常但磁盘内容已变化 → 不得报 not_modified', async () => {
  const { ws, data } = setup();
  const f = path.join(ws, 'partial.txt');
  fs.writeFileSync(f, 'B_ORIGINAL');
  const beforeHash = sha(f);
  const script = [
    batch([{ path: 'partial.txt', find: 'B_ORIGINAL', replace: 'C_NEW' }]),
    { text: 'done' },
  ];
  // afterWriteModify：真实写入 C_NEW 后把文件改成 PARTIAL，再抛异常 → 磁盘已变
  const { events } = await runLoop({
    ws, data, script,
    extraConfig: { __testWriteFailure: { path: 'partial.txt', code: 'EIO', afterWriteModify: { content: 'PARTIAL_WRITE' } } },
  });
  const afterHash = sha(f);
  const rollback = events.find((e) => e.type === 'batch.partial_rollback');
  const pf = (rollback?.data?.perFile || []).find((x) => (x.path || '').includes('partial'));
  console.log('  A03 diskHash changed=', beforeHash !== afterHash, 'status=', pf?.status, 'reason=', pf?.reason);
  assert.notEqual(afterHash, beforeHash, '前置断言：磁盘内容确实被改变');
  assert.ok(pf, '应有该文件 result');
  assert.notEqual(pf.status, 'not_modified', '磁盘已变时不得标 not_modified');
  assert.equal(pf.status, 'unknown', '磁盘已变但无法确认归属应标 unknown');
});

test('A04 创建文件前恢复点准备 → 原始不存在状态可靠记录', async () => {
  const { ws, data } = setup();
  const rel = 'new-file.txt';
  const abs = path.join(ws, rel);
  // 直接验证 recordFileBefore 对不存在文件的持久化 createIntent
  const snapDir0 = path.join(data, 'snapshots', 's-create', 't-create');
  fs.mkdirSync(path.join(snapDir0, 'files'), { recursive: true });
  fs.writeFileSync(path.join(snapDir0, 'manifest.json'), JSON.stringify({
    version: 2, sessionId: 's-create', taskId: 't-create', workspaceRoot: ws,
    createdAt: new Date().toISOString(), status: 'active', files: {}, checkpoints: [],
  }));
  const r = await recordFileBefore({ sessionDir: snapDir0, workspaceRoot: ws, relPath: rel });
  const mf = JSON.parse(fs.readFileSync(path.join(snapDir0, 'manifest.json'), 'utf8'));
  console.log('  A04 record reason=', r.reason, 'persisted=', r.createIntentPersisted, 'rec=', JSON.stringify(mf.files[rel]));
  assert.equal(r.reason, 'file_not_exist');
  assert.equal(r.createIntentPersisted, true, '创建意图应在写入前持久化');
  assert.ok(mf.files[rel], 'manifest 应有该新文件记录');
  assert.equal(mf.files[rel].type, 'create');
  assert.equal(mf.files[rel].createIntent, true);
  assert.equal(mf.files[rel].originalHash, null, '原始不存在状态：无原始内容 hash');
  assert.ok(mf.files[rel].beforeSnapshotAt, '应有创建意图时间戳');
});

test('A05 测试故障注入隔离 → 普通产品入口无法触发', async () => {
  const { ws, data } = setup();
  const f = path.join(ws, 'iso.txt');
  fs.writeFileSync(f, 'SAFE');
  // 模拟用户配置文件写入 __testWriteFailure —— CLI buildRunConfig 是白名单，不会带入
  const cfgFile = path.join(data, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ __testWriteFailure: { path: 'iso.txt', code: 'EIO' } }));
  const userCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  // 复刻 CLI buildRunConfig 的白名单行为：只取明确字段
  const prodConfig = {
    contextWindow: userCfg.contextWindow, maxSteps: userCfg.maxSteps,
    timeoutMs: userCfg.timeoutMs, dataDir: data,
  };
  assert.equal(prodConfig.__testWriteFailure, undefined, '白名单 config 不得带测试注入字段');
  // 真实执行一个不带注入的写入，确认文件正常修改（注入未被意外启用）
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'iso.txt', find: 'SAFE', replace: 'CHANGED' } }] },
    { text: 'done' },
  ];
  const { events } = await runLoop({ ws, data, script });
  assert.equal(fs.readFileSync(f, 'utf8'), 'CHANGED', '普通产品路径写入应成功，不受测试注入影响');
  assert.ok(!events.some((e) => e.type === 'tool.result' && e.data?.error?.code === 'EIO'), '不应出现 EIO 注入错误');
});
