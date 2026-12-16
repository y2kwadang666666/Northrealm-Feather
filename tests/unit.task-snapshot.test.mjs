/**
 * 【做什么】任务级快照与撤销能力的定向测试。
 * 【覆盖】P03-P07 全部核心路径：
 *   S01 快照创建
 *   S02 文件修改前快照 + 修改后记录
 *   S03 单文件撤销（恢复原始内容）
 *   S04 新建文件撤销（移入回收站）
 *   S05 删除文件撤销（从回收站恢复）
 *   S06 冲突检测（用户手动修改后拒绝撤销）
 *   S07 幂等性（已撤销文件再次撤销）
 *   S08 整任务撤销
 *   S09 批量编辑检查点 + 回滚
 *   S10 变更清单查询
 *   S11 BOM/EOL 保留验证
 *   S12 快照完整性校验（损坏快照拒绝恢复）
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createTaskSnapshot, recordFileBefore, recordFileAfter, recordFileCreate,
  recordFileDelete, revertFile, revertTask, getChangeList,
  createCheckpoint, restoreFromCheckpoint, closeTaskSnapshot,
} from '../core/task-snapshot.mjs';

// ── 测试辅助 ──
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-snap-'));
  const ws = path.join(d, 'workspace');
  const data = path.join(d, 'data');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  return { root: d, ws, data, clean: () => fs.rmSync(d, { recursive: true, force: true }) };
}

function writeFile(ws, rel, content) {
  const p = path.join(ws, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

function readContent(ws, rel) {
  return fs.readFileSync(path.join(ws, rel), 'utf8');
}

// ── S01 快照创建 ──
test('S01 createTaskSnapshot 创建目录和 manifest', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 'sess-001', workspaceRoot: ws });
    assert.ok(fs.existsSync(path.join(snap.sessionDir, 'manifest.json')));
    assert.ok(fs.existsSync(path.join(snap.sessionDir, 'files')));
    assert.equal(snap.manifest.status, 'active');
    assert.equal(snap.manifest.sessionId, 'sess-001');
    // 幂等：再次创建返回已有
    const snap2 = createTaskSnapshot({ dataDir: data, sessionId: 'sess-001', workspaceRoot: ws });
    assert.equal(snap2.manifest.sessionId, 'sess-001');
  } finally { clean(); }
});

// ── S02 修改前快照 + 修改后记录 ──
test('S02 recordFileBefore + recordFileAfter', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's02', workspaceRoot: ws });
    writeFile(ws, 'a.txt', 'original content\nline2');

    // 修改前快照
    const before = await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'a.txt' });
    assert.equal(before.recorded, true);

    // 修改文件
    writeFile(ws, 'a.txt', 'MODIFIED content\nline2');

    // 修改后记录
    const after = await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'a.txt' });
    assert.equal(after.ok, true);

    // 验证 manifest 中 afterHash ≠ originalHash
    const mf = JSON.parse(fs.readFileSync(path.join(snap.sessionDir, 'manifest.json'), 'utf8'));
    assert.notEqual(mf.files['a.txt'].originalHash, mf.files['a.txt'].afterHash);
    assert.equal(mf.files['a.txt'].type, 'modify');

    // 重复 recordFileBefore 不覆盖
    const before2 = await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'a.txt' });
    assert.equal(before2.recorded, false);
    assert.equal(before2.reason, 'already_recorded');
  } finally { clean(); }
});

// ── S03 单文件撤销 ──
test('S03 revertFile 恢复原始内容', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's03', workspaceRoot: ws });
    const original = 'function hello() {\n  console.log("hi");\n}\n';
    writeFile(ws, 'code.js', original);

    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'code.js' });
    writeFile(ws, 'code.js', 'function hello() {\n  console.log("CHANGED");\n}\n');
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'code.js' });

    // 撤销
    const result = await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'code.js', dataDir: data });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'restored');
    assert.equal(readContent(ws, 'code.js'), original);

    // manifest 标记已撤销
    const mf = JSON.parse(fs.readFileSync(path.join(snap.sessionDir, 'manifest.json'), 'utf8'));
    assert.equal(mf.files['code.js'].reverted, true);
  } finally { clean(); }
});

// ── S04 新建文件撤销（移入回收站） ──
test('S04 revertFile 新建文件移入回收站', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's04', workspaceRoot: ws });
    writeFile(ws, 'new-file.txt', 'I am new');

    await recordFileCreate({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'new-file.txt' });

    const result = await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'new-file.txt', dataDir: data });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'moved_to_trash');
    // 文件不再存在
    assert.ok(!fs.existsSync(path.join(ws, 'new-file.txt')));
    // 回收站中有
    assert.ok(fs.existsSync(path.join(ws, '.feather-trash')));
  } finally { clean(); }
});

// ── S05 删除文件撤销（从回收站恢复） ──
test('S05 revertFile 删除文件从回收站恢复', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's05', workspaceRoot: ws });
    const original = 'delete me later';
    writeFile(ws, 'todelete.txt', original);

    // 快照 + 模拟删除（直接标记）
    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'todelete.txt' });
    // 模拟 trash 操作：手动创建回收站结构
    const { moveToTrash } = await import('../core/trash.mjs');
    const trashResult = await moveToTrash({
      projectRoot: ws, sourcePath: path.join(ws, 'todelete.txt'),
      contextType: 'project', contextId: 'test', taskName: 's05', reason: 'test delete',
    });
    assert.ok(trashResult.success);
    await recordFileDelete({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'todelete.txt', trashOperationId: trashResult.operationId });

    // 撤销
    const result = await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'todelete.txt', dataDir: data });
    assert.equal(result.ok, true);
    assert.equal(readContent(ws, 'todelete.txt'), original);
  } finally { clean(); }
});

// ── S06 冲突检测 ──
test('S06 revertFile 冲突检测（用户修改后拒绝）', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's06', workspaceRoot: ws });
    writeFile(ws, 'conflict.txt', 'task version');
    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'conflict.txt' });
    writeFile(ws, 'conflict.txt', 'task modified');
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'conflict.txt' });

    // 模拟用户手动修改
    writeFile(ws, 'conflict.txt', 'user manual change after task');

    // 撤销应被拒绝
    const result = await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'conflict.txt', dataDir: data });
    assert.equal(result.ok, false);
    assert.equal(result.conflict, true);
    // 文件未被覆盖
    assert.equal(readContent(ws, 'conflict.txt'), 'user manual change after task');
  } finally { clean(); }
});

// ── S07 幂等性 ──
test('S07 revertFile 幂等（已撤销再撤销）', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's07', workspaceRoot: ws });
    writeFile(ws, 'idem.txt', 'original');
    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'idem.txt' });
    writeFile(ws, 'idem.txt', 'changed');
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'idem.txt' });

    await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'idem.txt', dataDir: data });
    const second = await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'idem.txt', dataDir: data });
    assert.equal(second.ok, true);
    assert.equal(second.status, 'already_reverted');
    // 文件内容不变
    assert.equal(readContent(ws, 'idem.txt'), 'original');
  } finally { clean(); }
});

// ── S08 整任务撤销 ──
test('S08 revertTask 整任务撤销', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's08', workspaceRoot: ws });
    writeFile(ws, 'a.js', 'const a = 1;');
    writeFile(ws, 'b.js', 'const b = 2;');

    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'a.js' });
    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'b.js' });
    writeFile(ws, 'a.js', 'const a = 99;');
    writeFile(ws, 'b.js', 'const b = 99;');
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'a.js' });
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'b.js' });

    const result = await revertTask({ sessionDir: snap.sessionDir, workspaceRoot: ws, dataDir: data });
    assert.equal(result.ok, true);
    assert.equal(result.restored, 2);
    assert.equal(readContent(ws, 'a.js'), 'const a = 1;');
    assert.equal(readContent(ws, 'b.js'), 'const b = 2;');
  } finally { clean(); }
});

// ── S09 批量编辑检查点 + 回滚 ──
test('S09 createCheckpoint + restoreFromCheckpoint', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's09', workspaceRoot: ws });
    writeFile(ws, 'x.js', 'const x = 1;');
    writeFile(ws, 'y.js', 'const y = 2;');

    // 检查点
    const cp = await createCheckpoint({
      sessionDir: snap.sessionDir, workspaceRoot: ws,
      filePaths: ['x.js', 'y.js'], label: 'batch-start',
    });
    assert.equal(cp.ok, true);

    // 模拟部分修改
    writeFile(ws, 'x.js', 'const x = 99;');
    writeFile(ws, 'y.js', 'const y = 99;');

    // 回滚
    const result = await restoreFromCheckpoint({
      sessionDir: snap.sessionDir, workspaceRoot: ws,
      checkpointId: cp.checkpointId, filePaths: ['x.js', 'y.js'],
    });
    assert.equal(result.ok, true);
    assert.equal(result.restored.length, 2);
    assert.equal(readContent(ws, 'x.js'), 'const x = 1;');
    assert.equal(readContent(ws, 'y.js'), 'const y = 2;');
  } finally { clean(); }
});

// ── S10 变更清单 ──
test('S10 getChangeList 返回变更摘要', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's10', workspaceRoot: ws });
    writeFile(ws, 'f1.txt', 'hello');
    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'f1.txt' });
    writeFile(ws, 'f1.txt', 'hello world');
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'f1.txt' });

    const list = getChangeList({ sessionDir: snap.sessionDir });
    assert.equal(list.total, 1);
    assert.equal(list.files[0].path, 'f1.txt');
    assert.equal(list.files[0].type, 'modify');
    assert.equal(list.reverted, 0);
  } finally { clean(); }
});

// ── S11 BOM/EOL 保留 ──
test('S11 BOM 和 CRLF 保留验证', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's11', workspaceRoot: ws });
    // 写入带 BOM + CRLF 的文件
    const bomBuf = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('line1\r\nline2\r\n', 'utf8')]);
    const p = path.join(ws, 'bom.txt');
    fs.writeFileSync(p, bomBuf);

    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'bom.txt' });
    // 修改（保留 BOM+CRLF）
    const modifiedBuf = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('line1\r\nCHANGED\r\n', 'utf8')]);
    fs.writeFileSync(p, modifiedBuf);
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'bom.txt' });

    // 撤销
    const result = await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'bom.txt', dataDir: data });
    assert.equal(result.ok, true);

    // 验证 BOM + CRLF 保留
    const restored = fs.readFileSync(p);
    assert.equal(restored[0], 0xEF);
    assert.equal(restored[1], 0xBB);
    assert.equal(restored[2], 0xBF);
    const text = restored.slice(3).toString('utf8');
    assert.ok(text.includes('\r\n'));
    assert.equal(text, 'line1\r\nline2\r\n');
  } finally { clean(); }
});

// ── S12 快照完整性校验 ──
test('S12 损坏快照拒绝恢复', async () => {
  const { ws, data, clean } = tmpDir();
  try {
    const snap = createTaskSnapshot({ dataDir: data, sessionId: 's12', workspaceRoot: ws });
    writeFile(ws, 'intact.txt', 'original data');
    await recordFileBefore({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'intact.txt' });
    writeFile(ws, 'intact.txt', 'modified data');
    await recordFileAfter({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'intact.txt' });

    // 故意损坏快照文件
    const storageKey = path.join(snap.sessionDir, 'files');
    const filesInDir = fs.readdirSync(storageKey);
    for (const f of filesInDir) {
      fs.writeFileSync(path.join(storageKey, f), 'CORRUPTED');
    }

    const result = await revertFile({ sessionDir: snap.sessionDir, workspaceRoot: ws, relPath: 'intact.txt', dataDir: data });
    assert.equal(result.ok, false);
    assert.ok(result.message.includes('校验失败'));
  } finally { clean(); }
});
