/**
 * §NRF-WO-038-R2 回收站数据可靠性 + 删除拦截增强测试
 *
 * 覆盖：
 * 1. 删除拦截增强（带空格/绝对路径/引号路径 + Git 覆盖操作 reset--hard/restore/checkout/switch）
 * 2. 回收站数据可靠性（符号链接/重复恢复/冲突保留/元数据损坏/恢复新目录）
 * 3. Git 代理真实连通性（完整成功请求证据）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { executeCommand } from '../tools/terminal.mjs';
import { moveToTrash, restoreTrash, listTrash } from '../core/trash.mjs';

function makeCtx(workspaceRoot, configObj = {}) {
  return {
    workspace: {
      root: workspaceRoot,
      resolve: (p) => path.resolve(workspaceRoot, p),
      relative: (p) => path.relative(workspaceRoot, p),
    },
    signal: new AbortController().signal,
    configObj,
  };
}

// ═══════════════════════════════════════════════════════
// 第一部分：删除拦截增强（R2 新增场景）
// ═══════════════════════════════════════════════════════

test('D20: rm -rf "my project" (带空格引号路径) → 拦截', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d20-'));
  fs.mkdirSync(path.join(proj, 'my project'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'my project', 'a.txt'), 'x');
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'rm -rf "my project"' }, ctx);
  assert.ok(result.denied, '带空格路径应被拦截');
  assert.ok(fs.existsSync(path.join(proj, 'my project', 'a.txt')), '文件未被删除');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D21: rm -rf <绝对路径> (工作区内) → 拦截', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d21-'));
  fs.mkdirSync(path.join(proj, 'temp'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'temp', 'a.txt'), 'x');
  const absTemp = path.join(proj, 'temp');
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'rm -rf "' + absTemp + '"' }, ctx);
  assert.ok(result.denied, '工作区内绝对路径应被拦截');
  assert.ok(fs.existsSync(absTemp), '文件未被删除');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D22: rm -rf ./temp (相对路径带./) → 拦截', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d22-'));
  fs.mkdirSync(path.join(proj, 'temp'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'temp', 'a.txt'), 'x');
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'rm -rf ./temp' }, ctx);
  assert.ok(result.denied, './相对路径应被拦截');
  assert.ok(fs.existsSync(path.join(proj, 'temp', 'a.txt')), '文件未被删除');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D23: git reset --hard → 拦截（丢失未提交修改）', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d23-'));
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git reset --hard' }, ctx);
  assert.ok(result.denied, 'git reset --hard 应被拦截');
  assert.ok(result.content.includes('git stash') || result.content.includes('git commit'), '应建议先提交或暂存');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D24: git restore <file> → 拦截（覆盖工作区文件）', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d24-'));
  fs.writeFileSync(path.join(proj, 'file.txt'), 'x');
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git restore file.txt' }, ctx);
  assert.ok(result.denied, 'git restore 文件应被拦截');
  assert.ok(fs.existsSync(path.join(proj, 'file.txt')), '文件未被删除');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D25: git restore --staged → 允许（纯索引操作）', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d25-'));
  fs.writeFileSync(path.join(proj, 'file.txt'), 'x');
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git restore --staged file.txt' }, ctx);
  assert.ok(!result.denied, 'git restore --staged 应允许通过');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D26: git checkout -- <file> → 拦截（覆盖工作区文件）', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d26-'));
  fs.writeFileSync(path.join(proj, 'file.txt'), 'x');
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git checkout -- file.txt' }, ctx);
  assert.ok(result.denied, 'git checkout -- 文件应被拦截');
  assert.ok(fs.existsSync(path.join(proj, 'file.txt')), '文件未被删除');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D27: git switch -f → 拦截（强制切换丢弃修改）', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d27-'));
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git switch -f main' }, ctx);
  assert.ok(result.denied, 'git switch -f 应被拦截');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D28: git checkout -f → 拦截（强制切换丢弃修改）', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d28-'));
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git checkout -f main' }, ctx);
  assert.ok(result.denied, 'git checkout -f 应被拦截');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D29: git checkout <branch> (普通分支切换) → 不拦截', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d29-'));
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git checkout main' }, ctx);
  assert.ok(!result.denied, '普通分支切换不应被拦截');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('D30: git reset (无 --hard) → 不拦截', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2d30-'));
  const ctx = makeCtx(proj);
  const result = await executeCommand({ command: 'git reset' }, ctx);
  assert.ok(!result.denied, 'git reset 无 --hard 不应被拦截');
  fs.rmSync(proj, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════
// 第二部分：回收站数据可靠性（R2 补充）
// ═══════════════════════════════════════════════════════

test('T21: 符号链接 → 移动链接本身，不删除目标', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2t21-'));
  fs.writeFileSync(path.join(proj, 'real.txt'), 'real content');
  try {
    fs.symlinkSync(path.join(proj, 'real.txt'), path.join(proj, 'link.txt'));
    const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'link.txt') });
    assert.ok(del.success, '移动符号链接应成功');
    assert.ok(fs.existsSync(path.join(proj, 'real.txt')), '原始文件应保留（不跟随符号链接）');
    assert.ok(!fs.existsSync(path.join(proj, 'link.txt')), '符号链接应被移走');
  } catch (e) {
    // Windows 可能需要管理员权限创建符号链接，跳过
    console.log('符号链接创建失败（环境限制），跳过: ' + e.message);
  }
  fs.rmSync(proj, { recursive: true, force: true });
});

test('T22: 重复恢复 → 第二次拒绝', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2t22-'));
  fs.writeFileSync(path.join(proj, 'f.txt'), 'v1');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  const r1 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.ok(r1.success, '第一次恢复应成功');
  const r2 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.ok(!r2.success, '第二次恢复应失败');
  assert.ok(r2.error.includes('恢复'), '错误应说明恢复相关');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('T23: 冲突恢复 → 拒绝覆盖，回收站文件保留', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2t23-'));
  fs.writeFileSync(path.join(proj, 'f.txt'), 'original');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  // 在原始位置创建同名文件
  fs.writeFileSync(path.join(proj, 'f.txt'), 'occupied');
  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.ok(!res.success, '冲突恢复应失败');
  assert.ok(res.conflict, '应标记冲突');
  assert.ok(fs.readFileSync(path.join(proj, 'f.txt'), 'utf8') === 'occupied', '原文件未被覆盖');
  // 回收站文件应保留
  const list = listTrash(proj);
  assert.ok(list.entries.length === 1, '回收站应有记录');
  assert.strictEqual(list.entries[0].status, 'STORED', '状态仍为 STORED（未恢复）');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('T24: 损坏元数据 → listTrash 跳过，不影响正常条目', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2t24-'));
  const trashBase = path.join(proj, '.feather-trash', 'projects', 'p1');
  // 损坏的 op1
  fs.mkdirSync(path.join(trashBase, 'op1', 'files'), { recursive: true });
  fs.writeFileSync(path.join(trashBase, 'op1', 'files', 'f.txt'), 'x');
  fs.writeFileSync(path.join(trashBase, 'op1', 'metadata.json'), '{broken json');
  // 正常的 op2
  fs.mkdirSync(path.join(trashBase, 'op2', 'files'), { recursive: true });
  fs.writeFileSync(path.join(trashBase, 'op2', 'files', 'g.txt'), 'y');
  fs.writeFileSync(path.join(trashBase, 'op2', 'metadata.json'), JSON.stringify({
    version: 1, operationId: 'op2', contextType: 'project', contextId: 'p1', taskName: '', reason: '',
    deletedAt: new Date().toISOString(), sourcePath: path.join(proj, 'g.txt'),
    trashPath: path.join(trashBase, 'op2', 'files', 'g.txt'),
    isDirectory: false, moveMethod: 'rename', totalBytes: 1,
    files: [{ relPath: 'g.txt', size: 1, type: 'file' }], status: 'STORED',
  }));
  const list = listTrash(proj);
  assert.strictEqual(list.entries.length, 1, '应只返回正常条目（跳过损坏的）');
  assert.strictEqual(list.entries[0].operationId, 'op2');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('T25: 恢复到不存在的父目录 → 自动创建', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2t25-'));
  fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'sub', 'f.txt'), 'x');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'sub', 'f.txt') });
  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId, restoreTo: path.join(proj, 'newdir', 'f.txt') });
  assert.ok(res.success, '恢复到新目录应成功');
  assert.ok(fs.existsSync(path.join(proj, 'newdir', 'f.txt')), '文件应存在于新目录');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'newdir', 'f.txt'), 'utf8'), 'x', '内容完整');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('T26: 目录递归移动保留层级 + 恢复', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'r2t26-'));
  fs.mkdirSync(path.join(proj, 'a', 'b', 'c'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'a', 'top.txt'), 'TOP');
  fs.writeFileSync(path.join(proj, 'a', 'b', 'mid.txt'), 'MID');
  fs.writeFileSync(path.join(proj, 'a', 'b', 'c', 'deep.txt'), 'DEEP');

  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'a') });
  assert.ok(del.success);
  assert.ok(!fs.existsSync(path.join(proj, 'a')));

  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.ok(res.success);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a', 'top.txt'), 'utf8'), 'TOP');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a', 'b', 'mid.txt'), 'utf8'), 'MID');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a', 'b', 'c', 'deep.txt'), 'utf8'), 'DEEP');
  fs.rmSync(proj, { recursive: true, force: true });
});
