/**
 * §NRF-WO-038-R3 回收站可靠性最终审计 — 故障注入 + 最终闭环
 *
 * 覆盖工作令 §2.2 EXDEV 跨磁盘移动故障注入（8 场景）+ §2.3 回收站最终闭环 +
 * Windows Junction/符号链接平台验证。
 *
 * 核心原则：只有复制成功并验证完整后，才允许处理源文件。
 *           任何失败都不能造成源文件和回收站文件同时丢失。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { moveToTrash, restoreTrash, listTrash, ensureGitExclude, getTrashDirName } from '../core/trash.mjs';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'r3-trash-'));
}
function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** 读取回收站 metadata.json */
function readMeta(proj, operationId) {
  // 搜索 projects 和 conversations 下
  for (const cat of ['projects', 'conversations']) {
    const catDir = path.join(proj, '.feather-trash', cat);
    if (!fs.existsSync(catDir)) continue;
    for (const ctx of fs.readdirSync(catDir, { withFileTypes: true })) {
      if (!ctx.isDirectory()) continue;
      const mf = path.join(catDir, ctx.name, operationId, 'metadata.json');
      if (fs.existsSync(mf)) return JSON.parse(fs.readFileSync(mf, 'utf8'));
    }
  }
  return null;
}

// ═══════════════════════════════════════════════════════
// EXDEV 跨磁盘移动故障注入（§2.2）
// 通过 mock fs 方法模拟 rename/copyFile/unlink 的各种失败
// ═══════════════════════════════════════════════════════

/**
 * 创建一个"故障注入版"的 moveToTrash：
 * 通过 monkey-patch fs 模块的方法来模拟 EXDEV、复制失败、校验失败、unlink 失败、
 * 元数据写入失败、恢复中断等场景。
 */
function withMockedFs(mockFn, orig) {
  const saved = {};
  for (const [k, fn] of Object.entries(orig)) {
    if (typeof fn === 'function' && fs[k]) {
      saved[k] = fs[k];
      fs[k] = fn;
    }
  }
  try {
    return mockFn();
  } finally {
    for (const [k, fn] of Object.entries(saved)) {
      fs[k] = fn;
    }
  }
}

test('R3-E01: rename 正常成功（同卷）→ 移动成功', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'f.txt'), 'data');
  const result = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  assert.ok(result.success, '移动应成功: ' + (result.error || ''));
  assert.ok(!fs.existsSync(path.join(proj, 'f.txt')), '源应消失');
  assert.ok(result.filesMoved === 1);
  // 验证 metadata 中记录了 moveMethod
  const meta = readMeta(proj, result.operationId);
  assert.strictEqual(meta.moveMethod, 'rename');
  cleanup(proj);
});

test('R3-E02: rename 返回 EXDEV → 降级 copy+验证+unlink → 成功', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'f.txt'), 'exdev-data');

  // Mock: rename 抛 EXDEV
  const origRename = fs.renameSync;
  fs.renameSync = (src, dest) => {
    const err = new Error('EXDEV: cross-device link not permitted');
    err.code = 'EXDEV';
    throw err;
  };
  try {
    const result = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
    assert.ok(result.success, 'EXDEV 降级后应成功: ' + (result.error || ''));
    // 回收站文件应存在且内容正确（用 result.trashPath，因为 listTrash 不返回此字段）
    assert.ok(result.trashPath, 'result 应包含 trashPath');
    assert.ok(fs.existsSync(result.trashPath), '回收站文件应存在: ' + result.trashPath);
    assert.strictEqual(fs.readFileSync(result.trashPath, 'utf8'), 'exdev-data', '内容应完整');
    // 源应消失
    assert.ok(!fs.existsSync(path.join(proj, 'f.txt')), '源应消失（EXDEV 降级后 unlink）');
    // metadata 记录 moveMethod
    const meta = readMeta(proj, result.operationId);
    assert.strictEqual(meta.moveMethod, 'copy+unlink');
  } finally {
    fs.renameSync = origRename;
  }
  cleanup(proj);
});

test('R3-E03: 复制成功 + 校验通过 → 成功', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'f.txt'), 'verify-ok');

  const origRename = fs.renameSync;
  fs.renameSync = () => {
    const err = new Error('EXDEV'); err.code = 'EXDEV'; throw err;
  };
  try {
    const result = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
    assert.ok(result.success, '复制+校验通过应成功');
    const meta = readMeta(proj, result.operationId);
    assert.strictEqual(meta.moveMethod, 'copy+unlink');
  } finally {
    fs.renameSync = origRename;
  }
  cleanup(proj);
});

test('R3-E04: 复制失败（copyFile 抛错）→ 源保留，回收站无残留', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'f.txt'), 'copy-fail');

  const origRename = fs.renameSync;
  const origCopy = fs.copyFileSync;
  fs.renameSync = () => { const err = new Error('EXDEV'); err.code = 'EXDEV'; throw err; };
  fs.copyFileSync = () => { throw new Error('disk full'); };
  try {
    const result = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
    assert.ok(!result.success, '复制失败应返回失败');
    assert.ok(result.sourcePreserved, '源应保留');
    assert.ok(fs.existsSync(path.join(proj, 'f.txt')), '源文件应仍存在');
    assert.strictEqual(fs.readFileSync(path.join(proj, 'f.txt'), 'utf8'), 'copy-fail', '源内容应完整');
    // 回收站不应有残留
    const trashEntry = listTrash(proj);
    assert.strictEqual(trashEntry.entries.length, 0, '回收站应无条目（复制失败不记录）');
  } finally {
    fs.renameSync = origRename;
    fs.copyFileSync = origCopy;
  }
  cleanup(proj);
});

test('R3-E05: 复制后校验失败（大小不一致）→ 源保留', async () => {
  const proj = tmp();
  const srcFile = path.join(proj, 'f.txt');
  fs.writeFileSync(srcFile, 'original-content');

  const origRename = fs.renameSync;
  const origStat = fs.statSync;
  const origCopy = fs.copyFileSync;
  fs.renameSync = () => { const err = new Error('EXDEV'); err.code = 'EXDEV'; throw err; };
  // Mock: copyFile 只复制一半内容（通过截断写入模拟大小不一致）
  fs.copyFileSync = (src, dest) => {
    const content = fs.readFileSync(src);
    fs.writeFileSync(dest, content.slice(0, Math.floor(content.length / 2)));
  };
  try {
    const result = await moveToTrash({ projectRoot: proj, sourcePath: srcFile });
    assert.ok(!result.success, '校验失败应返回失败: ' + (result.error || ''));
    assert.ok(result.sourcePreserved, '源应保留');
    assert.ok(fs.existsSync(srcFile), '源文件应仍存在');
    assert.strictEqual(fs.readFileSync(srcFile, 'utf8'), 'original-content', '源内容应完整');
  } finally {
    fs.renameSync = origRename;
    fs.copyFileSync = origCopy;
    fs.copyFileSync = origCopy;
  }
  cleanup(proj);
});

test('R3-E06: unlink 失败（复制成功但源删除失败）→ 源保留（双份安全）', async () => {
  const proj = tmp();
  const srcFile = path.join(proj, 'f.txt');
  fs.writeFileSync(srcFile, 'unlink-fail');

  const origRename = fs.renameSync;
  const origUnlink = fs.unlinkSync;
  const origRm = fs.rmSync;
  fs.renameSync = () => { const err = new Error('EXDEV'); err.code = 'EXDEV'; throw err; };
  // unlink 抛错
  fs.unlinkSync = () => { throw new Error('EPERM: operation not permitted'); };
  fs.rmSync = (p, opts) => {
    // 如果是源文件的递归删除，抛错
    if (String(p) === srcFile || String(p).startsWith(srcFile)) {
      throw new Error('EPERM');
    }
    return origRm(p, opts);
  };
  try {
    const result = await moveToTrash({ projectRoot: proj, sourcePath: srcFile });
    // unlink 失败时：文件已安全移入回收站（success），但源文件也保留（双份安全）
    assert.ok(result.success, '复制成功后 unlink 失败仍应 success（文件已在回收站）');
    assert.ok(result.sourcePreserved, '源应保留（双份安全）');
    assert.ok(fs.existsSync(srcFile), '源文件应仍存在（双份安全）');
  } finally {
    fs.renameSync = origRename;
    fs.unlinkSync = origUnlink;
    fs.rmSync = origRm;
  }
  cleanup(proj);
});

test('R3-E07: 元数据写入失败 → 文件已移入回收站，预写元数据标记 MOVING', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'f.txt'), 'meta-fail');

  const origOpen = fs.openSync;
  const origRename = fs.renameSync;
  // Mock: 回收站目录内的 openSync 和 renameSync 都失败（模拟元数据写入失败）
  fs.openSync = (p, ...rest) => {
    if (String(p).includes('.feather-trash')) {
      throw new Error('EACCES: permission denied (trash dir)');
    }
    return origOpen(p, ...rest);
  };
  fs.renameSync = (p, dest) => {
    if (String(dest).includes('.feather-trash')) {
      throw new Error('EACCES: permission denied (trash dir)');
    }
    return origRename(p, dest);
  };
  try {
    const result = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
    // rename 到回收站被拦截 → EXDEV 降级 → copy 成功 → 预写元数据失败 → 最终元数据失败
    // 文件仍在回收站中（copy 成功），但无元数据
    assert.ok(result.success, '文件已移入回收站');
    const list = listTrash(proj);
    // 无元数据 → listTrash 看不到（但文件实际在回收站目录中）
    assert.strictEqual(list.entries.length, 0, '无元数据→listTrash 看不到');
  } finally {
    fs.openSync = origOpen;
    fs.renameSync = origRename;
  }
  cleanup(proj);
});

test('R3-E08: 恢复过程中断（rename 失败 + copy 失败）→ 回收站文件保留', async () => {
  const proj = tmp();
  // 先正常移入
  fs.writeFileSync(path.join(proj, 'f.txt'), 'restore-interrupt');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  assert.ok(del.success);

  // 模拟恢复时 rename 失败 + copy 失败
  const origRename = fs.renameSync;
  const origCopy = fs.copyFileSync;
  const origStat = fs.statSync;
  fs.renameSync = () => { throw new Error('EXDEV'); };
  fs.copyFileSync = () => { throw new Error('disk full'); };
  try {
    const result = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.ok(!result.success, '恢复失败');
    assert.ok(!fs.existsSync(path.join(proj, 'f.txt')), '源位置无文件（恢复失败）');
    // 回收站文件应保留（用 del.trashPath，因为 listTrash 不返回此字段）
    assert.ok(fs.existsSync(del.trashPath), '回收站文件应保留');
    assert.strictEqual(fs.readFileSync(del.trashPath, 'utf8'), 'restore-interrupt', '内容应完整');
    // 状态应仍为 STORED（恢复失败不改变状态）
    const meta = JSON.parse(fs.readFileSync(
      path.join(proj, '.feather-trash', 'projects', 'default', del.operationId, 'metadata.json'), 'utf8'));
    assert.strictEqual(meta.status, 'STORED', '状态应仍为 STORED');
  } finally {
    fs.renameSync = origRename;
    fs.copyFileSync = origCopy;
    fs.statSync = origStat;
  }
  cleanup(proj);
});

// ═══════════════════════════════════════════════════════
// 回收站最终闭环（§2.3）
// ═══════════════════════════════════════════════════════

test('R3-C01: 完整闭环 — 删除→查看→恢复→验证', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'report.txt'), 'QUARTERLY DATA 2026-Q4');

  // 1. 删除
  const del = await moveToTrash({
    projectRoot: proj,
    sourcePath: path.join(proj, 'report.txt'),
    contextType: 'project',
    contextId: 'proj-1',
    taskName: 'Q4 整理',
    reason: '清理旧报告',
  });
  assert.ok(del.success, '删除应成功');
  assert.ok(!fs.existsSync(path.join(proj, 'report.txt')), '文件应从原位置消失');

  // 2. 查看回收站
  const list = listTrash(proj);
  assert.strictEqual(list.entries.length, 1, '回收站应有 1 条记录');
  assert.strictEqual(list.entries[0].contextId, 'proj-1', '项目 ID 可追溯');
  assert.strictEqual(list.entries[0].status, 'STORED');
  // taskName/reason 在 metadata.json 中（listTrash 不返回这些字段）
  const meta = readMeta(proj, del.operationId);
  assert.strictEqual(meta.taskName, 'Q4 整理', '任务名可追溯');
  assert.strictEqual(meta.reason, '清理旧报告', '原因可追溯');

  // 3. 恢复
  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.ok(res.success, '恢复应成功');
  assert.ok(fs.existsSync(path.join(proj, 'report.txt')), '文件应恢复到原位置');

  // 4. 验证内容
  assert.strictEqual(fs.readFileSync(path.join(proj, 'report.txt'), 'utf8'), 'QUARTERLY DATA 2026-Q4', '内容应完整');

  // 5. 状态更新
  const meta2 = readMeta(proj, del.operationId);
  assert.strictEqual(meta2.status, 'restored', '状态应更新为 restored');

  cleanup(proj);
});

test('R3-C02: 不覆盖同名回收站文件', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v1');
  fs.writeFileSync(path.join(proj, 'b.txt'), 'v2');

  const d1 = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'a.txt') });
  assert.ok(d1.success);

  // 修改 a.txt 再删除（同名）
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v2-modified');
  const d2 = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'a.txt') });
  assert.ok(d2.success);

  // 两次删除的 operation-id 不同
  assert.notStrictEqual(d1.operationId, d2.operationId, 'operation-id 应不同');

  // 两次都能恢复
  const r1 = await restoreTrash({ projectRoot: proj, operationId: d1.operationId, restoreTo: path.join(proj, 'a1.txt') });
  const r2 = await restoreTrash({ projectRoot: proj, operationId: d2.operationId, restoreTo: path.join(proj, 'a2.txt') });
  assert.ok(r1.success, '第一次删除的应能恢复');
  assert.ok(r2.success, '第二次删除的应能恢复');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a1.txt'), 'utf8'), 'v1');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a2.txt'), 'utf8'), 'v2-modified');
  cleanup(proj);
});

test('R3-C03: 不允许路径穿越（恢复到项目外）', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'f.txt'), 'x');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  assert.ok(del.success);

  const outside = path.join(os.tmpdir(), 'outside-' + Date.now() + '.txt');
  const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId, restoreTo: outside });
  assert.ok(!res.success, '恢复到项目外应被拒绝');
  assert.ok(res.error.includes('不在项目根'), '错误应说明路径不在项目内');
  // 回收站文件应保留
  assert.ok(fs.existsSync(del.trashPath), '回收站文件应保留');
  cleanup(proj);
});

test('R3-C04: 不允许删除回收站自身', async () => {
  const proj = tmp();
  // 先移入一个文件，确保回收站存在
  fs.writeFileSync(path.join(proj, 'f.txt'), 'x');
  await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });

  const trashRoot = path.join(proj, getTrashDirName());
  const del = await moveToTrash({ projectRoot: proj, sourcePath: trashRoot });
  assert.ok(!del.success, '删除回收站应被拒绝');
  assert.ok(del.sourcePreserved, '回收站应保留');
  assert.ok(fs.existsSync(trashRoot), '回收站目录应仍存在');
  cleanup(proj);
});

test('R3-C05: 不允许重复恢复', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'f.txt'), 'once');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  const r1 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.ok(r1.success, '第一次恢复应成功');
  const r2 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
  assert.ok(!r2.success, '第二次恢复应失败');
  assert.ok(r2.error.includes('恢复'), '错误应说明已恢复');
  cleanup(proj);
});

test('R3-C06: 项目/对话来源可追溯', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'p.txt'), 'project');
  fs.writeFileSync(path.join(proj, 'c.txt'), 'conversation');

  const d1 = await moveToTrash({
    projectRoot: proj, sourcePath: path.join(proj, 'p.txt'),
    contextType: 'project', contextId: 'my-project', taskName: 'T1', reason: 'cleanup',
  });
  const d2 = await moveToTrash({
    projectRoot: proj, sourcePath: path.join(proj, 'c.txt'),
    contextType: 'conversation', contextId: 'conv-42', taskName: 'T2', reason: 'user request',
  });

  const list = listTrash(proj);
  assert.strictEqual(list.entries.length, 2);

  const pEntry = list.entries.find((e) => e.operationId === d1.operationId);
  assert.strictEqual(pEntry.contextType, 'project');
  assert.strictEqual(pEntry.contextId, 'my-project');

  const cEntry = list.entries.find((e) => e.operationId === d2.operationId);
  assert.strictEqual(cEntry.contextType, 'conversation');
  assert.strictEqual(cEntry.contextId, 'conv-42');

  cleanup(proj);
});

// ═══════════════════════════════════════════════════════
// Windows Junction / 符号链接平台验证（§2.2）
// ═══════════════════════════════════════════════════════

test('R3-S01: 符号链接 — 移动链接本身，不删除目标', async () => {
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'real.txt'), 'REAL CONTENT');
  let linkCreated = false;
  try {
    fs.symlinkSync(path.join(proj, 'real.txt'), path.join(proj, 'link.txt'));
    linkCreated = true;
  } catch {
    // Windows 可能需要开发者模式/管理员权限
    console.log('  (Windows 符号链接创建受限，跳过)');
  }
  if (!linkCreated) {
    cleanup(proj);
    return;
  }
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'link.txt') });
  assert.ok(del.success, '移动符号链接应成功');
  assert.ok(!fs.existsSync(path.join(proj, 'link.txt')), '链接应从原位置消失');
  assert.ok(fs.existsSync(path.join(proj, 'real.txt')), '目标文件应保留');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'real.txt'), 'utf8'), 'REAL CONTENT', '目标内容应完整');
  cleanup(proj);
});

test('R3-S02: Windows Junction（目录联接）', async () => {
  const proj = tmp();
  fs.mkdirSync(path.join(proj, 'realdir'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'realdir', 'f.txt'), 'JUNCTION TARGET');
  let junctionCreated = false;
  try {
    // Windows: mklink /J 创建 Junction（通过 fs.symlinkSync 用 junction 类型）
    fs.symlinkSync(path.join(proj, 'realdir'), path.join(proj, 'jlink'), 'junction');
    junctionCreated = true;
  } catch {
    // 非 Windows 或权限不足
    console.log('  (Junction 创建受限，跳过)');
  }
  if (!junctionCreated) {
    cleanup(proj);
    return;
  }
  // 移动 junction
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'jlink') });
  assert.ok(del.success, '移动 junction 应成功');
  assert.ok(!fs.existsSync(path.join(proj, 'jlink')), 'junction 应从原位置消失');
  // 目标目录应保留
  assert.ok(fs.existsSync(path.join(proj, 'realdir', 'f.txt')), '目标目录应保留');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'realdir', 'f.txt'), 'utf8'), 'JUNCTION TARGET');
  cleanup(proj);
});

// ═══════════════════════════════════════════════════════
// Git 兼容（§2.3 确认）
// ═══════════════════════════════════════════════════════

test('R3-G01: .git/info/exclude 自动包含 .feather-trash/', async () => {
  const proj = tmp();
  // 创建 git 仓库
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.mkdirSync(path.join(proj, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.git', 'info', 'exclude'), '# git exclude\n');

  fs.writeFileSync(path.join(proj, 'f.txt'), 'x');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  assert.ok(del.success);

  const exclude = fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8');
  assert.ok(exclude.includes('.feather-trash/'), '.git/info/exclude 应包含 .feather-trash/');
  cleanup(proj);
});

test('R3-G02: .git 为文件（worktree）→ 解析主仓库 exclude', async () => {
  const proj = tmp();
  const realGit = path.join(proj, '.git-actual');
  fs.mkdirSync(path.join(realGit, 'info'), { recursive: true });
  fs.writeFileSync(path.join(realGit, 'info', 'exclude'), '# exclude\n');
  // .git 是文件（worktree 格式）
  fs.writeFileSync(path.join(proj, '.git'), `gitdir: ${realGit}\n`);

  fs.writeFileSync(path.join(proj, 'f.txt'), 'x');
  const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'f.txt') });
  assert.ok(del.success);

  const exclude = fs.readFileSync(path.join(realGit, 'info', 'exclude'), 'utf8');
  assert.ok(exclude.includes('.feather-trash/'), '主仓库 exclude 应包含 .feather-trash/');
  cleanup(proj);
});
