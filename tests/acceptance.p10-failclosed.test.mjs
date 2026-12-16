/**
 * 【做什么】NRF-WO-113-R2 P10：快照 Fail-Closed 真实 Loop 验收（T01/T02/T03）。
 * 【为什么】R1 的 R02 只测 recordFileBefore 返回结构化错误，未走真实 loop 的
 *   "配置快照但恢复点无法建立 → 阻止写入"路径。
 * 【如何】真实 runTask + 脚本模型；让 dataDir 指向一个文件（createTaskSnapshot 必失败），
 *   验证：受保护文件写入被阻止（原始字节不变）+ tool.result 报 SNAPSHOT_BLOCKED。
 *   对比：无 dataDir 兼容模式允许写入但发 snapshot.disabled 事件。
 * 【不可破坏】只操作临时目录。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';

function setup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'p10-fc-ws-'));
  const dataParent = fs.mkdtempSync(path.join(os.tmpdir(), 'p10-fc-data-'));
  return { ws, dataParent };
}

async function runWith(dataDir, target, script, extraCfg = {}) {
  const guard = createWorkspaceGuard(target.ws);
  const reg = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(dataParentSafe(target), 'a') });
  registerFsTools(reg, guard);
  const mock = await startMockModel(script);
  const store = createSessionStore(dataDir && fs.existsSync(dataDir) && fs.statSync(dataDir).isDirectory() ? dataDir : target.dataParent);
  const session = store.create({ workspace: target.ws, model: { baseURL: mock.baseURL, model: 'm', contextWindow: 8192, maxOutputTokens: 256 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const config = {
    maxSteps: 5, temperature: 0, maxOutputTokens: 256, contextWindow: 8192, timeoutMs: 8000,
    workspace: guard, model: { baseURL: mock.baseURL, model: 'm' },
    ...(dataDir !== null ? { dataDir } : {}),
    ...extraCfg,
  };
  const events = [];
  let task;
  try {
    task = await runTask({ session, goal: '修改文件', registry: reg, config, onEvent: (e) => events.push(e) });
  } finally {
    await mock.close();
  }
  return { task, events };
}
function dataParentSafe(target) { return target.dataParent; }

test('P10-T02 快照恢复点无法建立 → 阻止写入，原始字节不变（Fail-Closed）', async () => {
  const { ws, dataParent } = setup();
  const target = path.join(ws, 'protected.txt');
  fs.writeFileSync(target, 'ORIGINAL_PROTECTED');
  // dataDir 指向一个"文件"而非目录 → createTaskSnapshot 的 mkdir 必失败
  const badDataDir = path.join(dataParent, 'not-a-dir');
  fs.writeFileSync(badDataDir, 'i am a file');

  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'protected.txt', find: 'ORIGINAL', replace: 'MUTATED' } }] },
    { text: 'done' },
  ];
  const { task, events } = await runWith(badDataDir, { ws, dataParent }, script);

  const disk = fs.readFileSync(target, 'utf8');
  console.log('  disk =', JSON.stringify(disk), 'state =', task.state);
  assert.equal(disk, 'ORIGINAL_PROTECTED', '恢复点无法建立时原始文件必须不变');
  assert.ok(events.some((e) => e.type === 'snapshot.failed' && e.data?.blocked), '应有 blocked 快照失败事件');
  const tr = events.find((e) => e.type === 'tool.result' && e.data?.error?.code === 'SNAPSHOT_BLOCKED');
  assert.ok(tr, '写入工具应返回 SNAPSHOT_BLOCKED');
});

test('P10-T02b 无 dataDir 兼容模式 → 允许写入但如实标注不可撤销', async () => {
  const { ws, dataParent } = setup();
  const target = path.join(ws, 'compat.txt');
  fs.writeFileSync(target, 'ORIGINAL_COMPAT');

  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'compat.txt', find: 'ORIGINAL', replace: 'CHANGED' } }] },
    { text: 'done' },
  ];
  const { events } = await runWith(null, { ws, dataParent }, script);

  const disk = fs.readFileSync(target, 'utf8');
  console.log('  disk =', JSON.stringify(disk));
  assert.equal(disk, 'CHANGED_COMPAT', '兼容模式应允许写入');
  const disabled = events.find((e) => e.type === 'snapshot.disabled');
  assert.ok(disabled, '兼容模式必须发 snapshot.disabled 如实标注不可撤销');
});
