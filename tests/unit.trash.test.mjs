/**
 * 【做什么】回收站单测：验证 moveToTrash / listTrash / restoreTrash / Git 兼容 / 路径安全。
 * 【为什么存在】NRF-WO-038 第一部分 §七：回收站测试。
 * 【与谁关联】core/trash.mjs
 *
 * 测试项（T01-T20）：
 * T01  单文件移入回收站
 * T02  目录移入回收站（保留子结构）
 * T03  多文件批量移动
 * T04  同名文件重复删除（operation-id 隔离）
 * T05  不同项目隔离
 * T06  不同对话隔离
 * T07  原始目录结构保留
 * T08  路径穿越防护（源在项目外）
 * T09  拒绝删除回收站本身
 * T10  源文件不存在
 * T11  恢复单文件
 * T12  恢复目录
 * T13  恢复路径冲突（目标已存在）
 * T14  恢复到其他位置
 * T15  恢复已恢复过的文件（拒绝重复恢复）
 * T16  listTrash 全量查看
 * T17  listTrash 按项目过滤
 * T18  listTrash 按对话过滤
 * T19  空回收站
 * T20  Git 兼容（.git/info/exclude）
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { moveToTrash, listTrash, restoreTrash, ensureGitExclude, getTrashDirName } from '../core/trash.mjs';

let tmpRoot;

before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-trash-test-'));
});

after(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
});

/** 创建测试项目结构 */
function makeProject(name, files) {
  const projDir = path.join(tmpRoot, name);
  fs.mkdirSync(projDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(projDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return projDir;
}

test('T01 单文件移入回收站', async () => {
  const proj = makeProject('t01', { 'src/app.mjs': 'console.log("hello")' });
  const result = await moveToTrash({
    projectRoot: proj,
    sourcePath: path.join(proj, 'src/app.mjs'),
    contextType: 'project',
    contextId: 't01',
  });
  assert.strictEqual(result.success, true);
  assert.ok(result.operationId);
  // 源文件已不存在
  assert.ok(!fs.existsSync(path.join(proj, 'src/app.mjs')));
  // 回收站文件存在
  assert.ok(fs.existsSync(result.trashPath));
  // 内容完整
  assert.strictEqual(fs.readFileSync(result.trashPath, 'utf8'), 'console.log("hello")');
  // metadata.json 存在（trashDir = trashPath 的父目录的父目录，即 operation 目录）
  const operationDir = path.dirname(path.dirname(result.trashPath));
  assert.ok(fs.existsSync(path.join(operationDir, 'metadata.json')));
});

test('T02 目录移入回收站（保留子结构）', async () => {
  const proj = makeProject('t02', {
    'src/index.mjs': 'export 1',
    'src/utils/helper.mjs': 'export 2',
    'src/utils/deep/leaf.mjs': 'export 3',
  });
  const result = await moveToTrash({
    projectRoot: proj,
    sourcePath: path.join(proj, 'src'),
    contextType: 'project',
    contextId: 't02',
  });
  assert.strictEqual(result.success, true);
  // 源目录不存在
  assert.ok(!fs.existsSync(path.join(proj, 'src')));
  // 回收站中保留子结构
  assert.ok(fs.existsSync(path.join(result.trashPath, 'index.mjs')));
  assert.ok(fs.existsSync(path.join(result.trashPath, 'utils/helper.mjs')));
  assert.ok(fs.existsSync(path.join(result.trashPath, 'utils/deep/leaf.mjs')));
  // 文件数
  assert.strictEqual(result.filesMoved, 3);
});

test('T03 多文件批量移动', async () => {
  const proj = makeProject('t03', {
    'a.txt': 'A',
    'b.txt': 'B',
    'c.txt': 'C',
  });
  let allOk = true;
  for (const f of ['a.txt', 'b.txt', 'c.txt']) {
    const r = await moveToTrash({
      projectRoot: proj,
      sourcePath: path.join(proj, f),
      contextType: 'project',
      contextId: 't03',
    });
    if (!r.success) allOk = false;
  }
  assert.strictEqual(allOk, true);
  // 所有文件都不在原位置
  for (const f of ['a.txt', 'b.txt', 'c.txt']) {
    assert.ok(!fs.existsSync(path.join(proj, f)));
  }
});

test('T04 同名文件重复删除（operation-id 隔离）', async () => {
  const proj = makeProject('t04', {});
  // 第一次删除
  fs.writeFileSync(path.join(proj, 'dup.txt'), 'first');
  const r1 = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'dup.txt') });
  assert.strictEqual(r1.success, true);
  // 第二次删除同名文件
  fs.writeFileSync(path.join(proj, 'dup.txt'), 'second');
  const r2 = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'dup.txt') });
  assert.strictEqual(r2.success, true);
  // 两个 operation-id 不同
  assert.notStrictEqual(r1.operationId, r2.operationId);
  // 两个回收站文件都存在且内容不同
  assert.strictEqual(fs.readFileSync(r1.trashPath, 'utf8'), 'first');
  assert.strictEqual(fs.readFileSync(r2.trashPath, 'utf8'), 'second');
});

test('T05 不同项目隔离', async () => {
  const proj1 = makeProject('t05-p1', { 'f1.txt': 'P1' });
  const proj2 = makeProject('t05-p2', { 'f2.txt': 'P2' });
  const r1 = await moveToTrash({ projectRoot: proj1, sourcePath: path.join(proj1, 'f1.txt'), contextId: 'proj1' });
  const r2 = await moveToTrash({ projectRoot: proj2, sourcePath: path.join(proj2, 'f2.txt'), contextId: 'proj2' });
  // 各自在自己的回收站
  assert.ok(r1.trashPath.startsWith(proj1));
  assert.ok(r2.trashPath.startsWith(proj2));
});

test('T06 不同对话隔离', async () => {
  const proj = makeProject('t06', {
    'conv-a.txt': 'A',
    'conv-b.txt': 'B',
  });
  const r1 = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'conv-a.txt'), contextType: 'conversation', contextId: 'conv-1' });
  const r2 = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'conv-b.txt'), contextType: 'conversation', contextId: 'conv-2' });
  assert.ok(r1.trashPath.includes(path.join('conversations', 'conv-1')));
  assert.ok(r2.trashPath.includes(path.join('conversations', 'conv-2')));
});

test('T07 原始目录结构保留', async () => {
  const proj = makeProject('t07', {
    'src/components/Button.jsx': 'btn',
    'src/components/Input.jsx': 'inp',
    'src/pages/Home.jsx': 'home',
  });
  const result = await moveToTrash({
    projectRoot: proj,
    sourcePath: path.join(proj, 'src'),
    contextType: 'project',
    contextId: 't07',
  });
  assert.strictEqual(result.success, true);
  // 验证目录结构
  const components = path.join(result.trashPath, 'components');
  assert.ok(fs.existsSync(path.join(components, 'Button.jsx')));
  assert.ok(fs.existsSync(path.join(components, 'Input.jsx')));
  assert.ok(fs.existsSync(path.join(result.trashPath, 'pages/Home.jsx')));
});

test('T08 路径穿越防护（源在项目外）', async () => {
  const proj = makeProject('t08', {});
  // 创建一个项目外的文件
  const outsideFile = path.join(tmpRoot, 'outside-t08.txt');
  fs.writeFileSync(outsideFile, 'outside');
  const result = await moveToTrash({
    projectRoot: proj,
    sourcePath: outsideFile, // 项目外
    contextType: 'project',
  });
  assert.strictEqual(result.success, false);
  assert.ok(result.error.includes('不在项目根'));
  // 源文件仍在
  assert.ok(fs.existsSync(outsideFile));
});

test('T09 拒绝删除回收站本身', async () => {
  const proj = makeProject('t09', {});
  const trashRoot = path.join(proj, getTrashDirName());
  fs.mkdirSync(trashRoot, { recursive: true });
  const result = await moveToTrash({
    projectRoot: proj,
    sourcePath: trashRoot,
    contextType: 'project',
  });
  assert.strictEqual(result.success, false);
  assert.ok(result.error.includes('回收站'));
  // 回收站仍在
  assert.ok(fs.existsSync(trashRoot));
});

test('T10 源文件不存在', async () => {
  const proj = makeProject('t10', {});
  const result = await moveToTrash({
    projectRoot: proj,
    sourcePath: path.join(proj, 'nonexistent.txt'),
    contextType: 'project',
  });
  assert.strictEqual(result.success, false);
  assert.ok(result.error.includes('不存在'));
});

test('T11 恢复单文件', async () => {
  const proj = makeProject('t11', { 'restorable.txt': 'content11' });
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'restorable.txt') });
  assert.strictEqual(del.success, true);

  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.strictEqual(res.success, true);
  assert.ok(fs.existsSync(path.join(proj, 'restorable.txt')));
  assert.strictEqual(fs.readFileSync(path.join(proj, 'restorable.txt'), 'utf8'), 'content11');
});

test('T12 恢复目录', async () => {
  const proj = makeProject('t12', {
    'dir/inner.txt': 'inner',
    'dir/sub/leaf.txt': 'leaf',
  });
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'dir') });
  assert.strictEqual(del.success, true);

  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.strictEqual(res.success, true);
  assert.ok(fs.existsSync(path.join(proj, 'dir/inner.txt')));
  assert.strictEqual(fs.readFileSync(path.join(proj, 'dir/inner.txt'), 'utf8'), 'inner');
  assert.ok(fs.existsSync(path.join(proj, 'dir/sub/leaf.txt')));
});

test('T13 恢复路径冲突（目标已存在）', async () => {
  const proj = makeProject('t13', { 'conflict.txt': 'original' });
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'conflict.txt') });
  assert.strictEqual(del.success, true);

  // 在原始位置创建同名文件
  fs.writeFileSync(path.join(proj, 'conflict.txt'), 'new-content');

  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.conflict, true);
  // 原有文件未被覆盖
  assert.strictEqual(fs.readFileSync(path.join(proj, 'conflict.txt'), 'utf8'), 'new-content');
});

test('T14 恢复到其他位置', async () => {
  const proj = makeProject('t14', { 'move.txt': 'to-be-moved' });
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'move.txt') });
  assert.strictEqual(del.success, true);

  const res = await restoreTrash({
    projectRoot: proj,
    operationId: del.operationId,
    restoreTo: path.join(proj, 'restored-other.txt'),
  });
  assert.strictEqual(res.success, true);
  assert.ok(fs.existsSync(path.join(proj, 'restored-other.txt')));
  assert.strictEqual(fs.readFileSync(path.join(proj, 'restored-other.txt'), 'utf8'), 'to-be-moved');
});

test('T15 恢复已恢复过的文件（拒绝重复恢复）', async () => {
  const proj = makeProject('t15', { 'once.txt': 'once' });
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'once.txt') });
  assert.strictEqual(del.success, true);

  const res1 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.strictEqual(res1.success, true);

  // 再次恢复同一 operation
  const res2 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.strictEqual(res2.success, false);
  assert.ok(res2.error.includes('恢复'), `error should mention 恢复, got: ${res2.error}`);
});

test('T16 listTrash 全量查看', async () => {
  const proj = makeProject('t16', {
    'l1.txt': '1',
    'l2.txt': '2',
    'l3.txt': '3',
  });
  for (const f of ['l1.txt', 'l2.txt', 'l3.txt']) {
    moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, f) });
  }
  const result = listTrash(proj, 'all');
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.entries.length, 3);
  assert.ok(result.totalBytes > 0);
});

test('T17 listTrash 按项目过滤', async () => {
  const proj = makeProject('t17', {
    'p.txt': 'P',
    'c.txt': 'C',
  });
  moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'p.txt'), contextType: 'project', contextId: 'proj-x' });
  moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'c.txt'), contextType: 'conversation', contextId: 'conv-y' });
  const projectsOnly = listTrash(proj, 'projects');
  const convsOnly = listTrash(proj, 'conversations');
  assert.strictEqual(projectsOnly.entries.length, 1);
  assert.strictEqual(convsOnly.entries.length, 1);
});

test('T18 listTrash 按对话过滤', async () => {
  const proj = makeProject('t18', {
    'cv.txt': 'CV',
  });
  moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'cv.txt'), contextType: 'conversation', contextId: 'cv-1' });
  const result = listTrash(proj, 'conversations');
  assert.strictEqual(result.entries.length, 1);
  assert.strictEqual(result.entries[0].contextType, 'conversation');
});

test('T19 空回收站', async () => {
  const proj = makeProject('t19', {});
  const result = listTrash(proj);
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.entries.length, 0);
  assert.strictEqual(result.totalBytes, 0);
});

test('T20 Git 兼容（.git/info/exclude）', async () => {
  const proj = makeProject('t20', {});
  // 模拟 Git 仓库
  const gitDir = path.join(proj, '.git');
  fs.mkdirSync(gitDir, { recursive: true });
  fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });

  ensureGitExclude(proj);

  const excludeFile = path.join(gitDir, 'info', 'exclude');
  assert.ok(fs.existsSync(excludeFile));
  const content = fs.readFileSync(excludeFile, 'utf8');
  assert.ok(content.includes('.feather-trash/'));

  // 幂等：再次调用不重复写入
  ensureGitExclude(proj);
  const content2 = fs.readFileSync(excludeFile, 'utf8');
  const count = content2.split('.feather-trash/').length - 1;
  assert.strictEqual(count, 1);
});
