/**
 * 【做什么】NRF-WO-113-R2 P07：CLI changes/revert 真实进程验收（E 级）。
 * 【为什么】R1 的 R12 只验证了核心函数，未走真实 CLI 进程；本测试 spawn 真实
 *   cli/main.mjs，验证隔离 dataDir 下的查询/撤销/歧义拒绝/冲突拒绝。
 * 【与谁关联】cli/main.mjs changes/revert 命令、core/task-snapshot.mjs。
 * 【不可破坏】只操作临时目录，不碰真实会话/业务数据。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createTaskSnapshot, recordFileBefore, recordFileAfter, closeTaskSnapshot,
} from '../core/task-snapshot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'cli', 'main.mjs');

function env() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'p07-cli-'));
  const ws = path.join(d, 'workspace');
  const data = path.join(d, 'data');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  return { d, ws, data, clean: () => fs.rmSync(d, { recursive: true, force: true }) };
}
function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', timeout: 30000, cwd: os.tmpdir(),
  });
}

test('P07-CLI-01 changes 明确 taskId 查询真实快照', () => {
  const { ws, data, clean } = env();
  try {
    fs.writeFileSync(path.join(ws, 'a.txt'), 'original');
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's1', workspaceRoot: ws, taskId: 't1' });
    recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'a.txt' });
    fs.writeFileSync(path.join(ws, 'a.txt'), 'modified');
    recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'a.txt' });
    closeTaskSnapshot(snap.sessionDir, 'completed');

    const r = runCli(['changes', 's1', 't1', '--data-dir', data]);
    assert.equal(r.status, 0, `CLI 应成功: ${r.stderr}`);
    assert.match(r.stdout, /a\.txt/);
    assert.match(r.stdout, /modify/);
  } finally { clean(); }
});

test('P07-CLI-02 revert 明确 taskId 真实磁盘恢复', () => {
  const { ws, data, clean } = env();
  try {
    fs.writeFileSync(path.join(ws, 'b.txt'), 'ORIGINAL_B');
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's2', workspaceRoot: ws, taskId: 't2' });
    recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'b.txt' });
    fs.writeFileSync(path.join(ws, 'b.txt'), 'MODIFIED_B');
    recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'b.txt' });
    closeTaskSnapshot(snap.sessionDir, 'completed');

    const r = runCli(['revert', 's2', 't2', '--data-dir', data]);
    assert.equal(r.status, 0, `CLI revert 应成功: ${r.stderr}`);
    assert.equal(fs.readFileSync(path.join(ws, 'b.txt'), 'utf8'), 'ORIGINAL_B');
  } finally { clean(); }
});

test('P07-CLI-03 多任务 sessionId 歧义拒绝', () => {
  const { ws, data, clean } = env();
  try {
    createTaskSnapshot({ dataDir: data, sessionId: 's3', workspaceRoot: ws, taskId: 'tA' });
    createTaskSnapshot({ dataDir: data, sessionId: 's3', workspaceRoot: ws, taskId: 'tB' });
    const r = runCli(['revert', 's3', '--data-dir', data]);
    assert.notEqual(r.status, 0, '多任务无 taskId 应拒绝');
    assert.match(r.stderr + r.stdout, /tA|tB|task/i);
  } finally { clean(); }
});

test('P07-CLI-04 用户后续修改冲突拒绝覆盖', () => {
  const { ws, data, clean } = env();
  try {
    fs.writeFileSync(path.join(ws, 'c.txt'), 'ORIGINAL_C');
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's4', workspaceRoot: ws, taskId: 't4' });
    recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'c.txt' });
    fs.writeFileSync(path.join(ws, 'c.txt'), 'MODIFIED_C');
    recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'c.txt' });
    // 模拟用户在任务结束后手动修改
    fs.writeFileSync(path.join(ws, 'c.txt'), 'USER_LATER_EDIT');

    const r = runCli(['revert', 's4', 't4', '--file', 'c.txt', '--data-dir', data]);
    assert.notEqual(r.status, 0, '冲突应拒绝');
    assert.equal(fs.readFileSync(path.join(ws, 'c.txt'), 'utf8'), 'USER_LATER_EDIT', '用户修改不得被覆盖');
  } finally { clean(); }
});
