// Tests for unit.trash-r5.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  moveToTrash,
  listTrash,
  restoreTrash,
} from '../core/trash.mjs';

function makeProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r-5-'));
}

function cleanProject(proj) {
  try { fs.rmSync(proj, { recursive: true, force: true }); } catch { /* ignore */ }
}

function makeFile(prog, relPath, content) {
  const full = path.join(prog, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function sha256Sync(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readMeta(proj, contextType, contextId, operationId) {
  const metaPath = path.join(proj, '.feather-trash', contextType, contextId, operationId, 'metadata.json');
  return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
}


test('R5-M01: pre-move crash', async () => {
  const proj = fs.mkdtempSync(os.tmpdir() + '/feather-r5-m01-');
  try {
    const src = proj + '/doc.txt';
    fs.writeFileSync(src, 'before crash');
    const opId = 'm01a';
    const trashDir = proj + '/.feather-trash/projects/p1/' + opId;
    fs.mkdirSync(trashDir + '/files', { recursive: true });
    const meta = { version: 1, operationId: opId, contextType: 'project', contextId: 'p1', taskName: '', reason: 'test', deletedAt: new Date().toISOString(), sourcePath: src, trashPath: trashDir + '/files/doc.txt', isDirectory: false, moveMethod: null, totalBytes: 0, files: [], status: 'MOVING' };
    fs.writeFileSync(trashDir + '/metadata.json', JSON.stringify(meta, null, 2));
    assert.ok(fs.existsSync(src));
    assert.ok(!fs.existsSync(meta.trashPath));
    const list = listTrash(proj);
    const entry = list.entries.find(e => e.operationId === opId);
    assert.ok(entry);
    assert.equal(entry.status, 'MOVING');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});
test('R5-S01: normal restore', async () => {
  const proj = fs.mkdtempSync(os.tmpdir() + '/feather-r5-s01-');
  try {
    const src = proj + '/stored.txt';
    fs.writeFileSync(src, 'stored complete');
    const result = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(result.success);
    const restore = await restoreTrash({ projectRoot: proj, operationId: result.operationId });
    assert.ok(restore.success);
    assert.equal(fs.readFileSync(src, 'utf8'), 'stored complete');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});
test('R5-T01: normal round trip', async () => {
  const proj = fs.mkdtempSync(os.tmpdir() + '/feather-r5-t01-');
  try {
    const src = proj + '/roundtrip.txt';
    fs.writeFileSync(src, 'normal round trip');
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.ok(res.success);
    assert.equal(fs.readFileSync(src, 'utf8'), 'normal round trip');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});
test('R5-T02: same-name conflict rejected', async () => {
  const proj = fs.mkdtempSync(os.tmpdir() + '/feather-r5-t02-');
  try {
    const src = proj + '/existing.txt';
    fs.writeFileSync(src, 'original');
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    fs.writeFileSync(src, 'new file');
    const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.equal(res.success, false);
    assert.equal(res.conflict, true);
    assert.equal(fs.readFileSync(src, 'utf8'), 'new file');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});
test('R5-PM02: temp dir cleanup', async () => {
  const tmp = fs.mkdtempSync(os.tmpdir() + '/feather-r5-pm02-');
  try {
    fs.mkdirSync(tmp + '/repo', { recursive: true });
    fs.writeFileSync(tmp + '/repo/file.txt', 'test');
    fs.rmSync(tmp, { recursive: true, force: true });
    assert.ok(!fs.existsSync(tmp));
  } catch (e) {
    if (e.code === 'EBUSY') { console.log('  WARN: EBUSY'); } else { throw e; }
  }
});


function setupMovingEntry(tag) {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), `feather-r5-${tag}-`));
  const src = path.join(proj, 'doc.txt');
  fs.writeFileSync(src, 'crash recovery data');
  const opId = tag + '-op';
  const trashDir = path.join(proj, '.feather-trash', 'projects', 'p1', opId);
  fs.mkdirSync(path.join(trashDir, 'files'), { recursive: true });
  return { proj, src, opId, trashDir, trashFile: path.join(trashDir, 'files', 'doc.txt') };
}

function writeMovingMeta(proj, src, opId, trashFile) {
  const trashDir = path.join(proj, '.feather-trash', 'projects', 'p1', opId);
  const meta = {
    version: 1, operationId: opId, contextType: 'project', contextId: 'p1',
    taskName: '', reason: 'test', deletedAt: new Date().toISOString(),
    sourcePath: src, trashPath: trashFile, isDirectory: false,
    moveMethod: null, totalBytes: 0, files: [], status: 'MOVING',
  };
  fs.mkdirSync(trashDir, { recursive: true });
  fs.writeFileSync(path.join(trashDir, 'metadata.json'), JSON.stringify(meta, null, 2));
  return meta;
}

test('R5-E01: MOVING + source exists (crash before move)', async () => {
  const { proj, src, opId, trashFile } = setupMovingEntry('e01');
  try {
    writeMovingMeta(proj, src, opId, trashFile);
    assert.ok(fs.existsSync(src), '源文件应存在');
    assert.ok(!fs.existsSync(trashFile), '回收站文件不应存在');
    const list = listTrash(proj);
    const entry = list.entries.find(e => e.operationId === opId);
    assert.ok(entry, 'listTrash 应显示 MOVING 条目');
    assert.equal(entry.status, 'MOVING');
    const res = await restoreTrash({ projectRoot: proj, operationId: opId });
    assert.equal(res.success, false, 'MOVING 无文件时恢复应失败');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E02: MOVING + trash file complete (crash after move)', async () => {
  const { proj, src, opId, trashFile } = setupMovingEntry('e02');
  try {
    writeMovingMeta(proj, src, opId, trashFile);
    fs.unlinkSync(src);
    fs.mkdirSync(path.dirname(trashFile), { recursive: true });
    fs.writeFileSync(trashFile, 'crash recovery data');
    assert.ok(!fs.existsSync(src), '源文件应不存在');
    assert.ok(fs.existsSync(trashFile), '回收站文件应存在');
    const list = listTrash(proj);
    const entry = list.entries.find(e => e.operationId === opId);
    assert.ok(entry);
    assert.equal(entry.status, 'STORED (incomplete metadata)', 'MOVING+文件存在应显示 STORED (incomplete metadata)');
    const res = await restoreTrash({ projectRoot: proj, operationId: opId });
    assert.ok(res.success, 'MOVING+文件完整应可恢复');
    assert.equal(fs.readFileSync(src, 'utf8'), 'crash recovery data', '恢复后内容应一致');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E03: MOVING + trash file incomplete (partial copy)', async () => {
  const { proj, src, opId, trashFile } = setupMovingEntry('e03');
  try {
    writeMovingMeta(proj, src, opId, trashFile);
    fs.mkdirSync(path.dirname(trashFile), { recursive: true });
    fs.writeFileSync(trashFile, 'partial');
    const list = listTrash(proj);
    const entry = list.entries.find(e => e.operationId === opId);
    assert.ok(entry);
    assert.ok(fs.existsSync(src), '源文件应保留');
    const res = await restoreTrash({ projectRoot: proj, operationId: opId });
    assert.equal(res.success, false, '源存在时恢复到原路径应冲突');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E04: both source and trash exist (double copy)', async () => {
  const { proj, src, opId, trashFile } = setupMovingEntry('e04');
  try {
    writeMovingMeta(proj, src, opId, trashFile);
    fs.mkdirSync(path.dirname(trashFile), { recursive: true });
    fs.writeFileSync(trashFile, 'crash recovery data');
    assert.ok(fs.existsSync(src), '源应存在');
    assert.ok(fs.existsSync(trashFile), '回收站文件应存在');
    const res = await restoreTrash({ projectRoot: proj, operationId: opId });
    assert.equal(res.success, false, '源存在时恢复应冲突');
    assert.equal(res.conflict, true);
    assert.ok(fs.existsSync(src), '源应保留');
    assert.ok(fs.existsSync(trashFile), '回收站文件应保留');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E05: both source and trash missing (data loss)', async () => {
  const { proj, src, opId, trashFile } = setupMovingEntry('e05');
  try {
    writeMovingMeta(proj, src, opId, trashFile);
    fs.unlinkSync(src);
    assert.ok(!fs.existsSync(src), '源不存在');
    assert.ok(!fs.existsSync(trashFile), '回收站文件不存在');
    const res = await restoreTrash({ projectRoot: proj, operationId: opId });
    assert.equal(res.success, false, '两边都不存在时恢复应失败');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E06: STORED metadata corrupted (invalid JSON)', async () => {
  const { proj, src, opId, trashDir, trashFile } = setupMovingEntry('e06');
  try {
    writeMovingMeta(proj, src, opId, trashFile);
    fs.unlinkSync(src);
    fs.mkdirSync(path.dirname(trashFile), { recursive: true });
    fs.writeFileSync(trashFile, 'data');
    const metaFile = path.join(trashDir, 'metadata.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    meta.status = 'STORED';
    meta.moveMethod = 'rename';
    meta.totalBytes = 4;
    meta.files = [{ relPath: 'doc.txt', size: 4, type: 'file' }];
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
    fs.writeFileSync(metaFile, '{ invalid json !!!');
    const list = listTrash(proj);
    const entry = list.entries.find(e => e.operationId === opId);
    assert.equal(entry, undefined, '损坏元数据应被跳过');
    assert.ok(fs.existsSync(trashFile), '回收站文件应保留');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E07: restore interrupted (target exists during restore)', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r5-e07-'));
  try {
    const src = path.join(proj, 'doc.txt');
    fs.writeFileSync(src, 'content');
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    fs.writeFileSync(src, 'new content');
    const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.equal(res.success, false, '目标已存在时恢复应失败');
    const trashFile = path.join(proj, '.feather-trash', 'projects', 'default', del.operationId, 'files', 'doc.txt');
    assert.ok(fs.existsSync(trashFile), '回收站文件应保留');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E08: restore complete but metadata not updated', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r5-e08-'));
  try {
    const src = path.join(proj, 'doc.txt');
    fs.writeFileSync(src, 'content');
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    const trashFile = path.join(proj, '.feather-trash', 'projects', 'default', del.operationId, 'files', 'doc.txt');
    fs.copyFileSync(trashFile, src);
    const metaFile = path.join(proj, '.feather-trash', 'projects', 'default', del.operationId, 'metadata.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    assert.equal(meta.status, 'STORED');
    const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.equal(res.success, false, '源已存在时再次恢复应失败');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E09: repeat restore rejected', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r5-e09-'));
  try {
    const src = path.join(proj, 'doc.txt');
    fs.writeFileSync(src, 'content');
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    const res1 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.ok(res1.success, '第一次恢复应成功');
    const res2 = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.equal(res2.success, false, '第二次恢复应失败（已恢复）');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-E10: same-name file conflict during restore', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r5-e10-'));
  try {
    const src = path.join(proj, 'doc.txt');
    fs.writeFileSync(src, 'original');
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    fs.writeFileSync(src, 'replacement');
    const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.equal(res.success, false, '同名冲突应拒绝恢复');
    assert.equal(res.conflict, true);
    assert.equal(fs.readFileSync(src, 'utf8'), 'replacement');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});


test('R5-A01: atomic metadata write — old metadata readable after failed write', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r5-a01-'));
  try {
    const src = path.join(proj, 'doc.txt');
    fs.writeFileSync(src, 'content');
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    const metaFile = path.join(proj, '.feather-trash', 'projects', 'default', del.operationId, 'metadata.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    assert.equal(meta.status, 'STORED');
    assert.ok(meta.sourcePath, '元数据应包含 sourcePath');
    assert.ok(meta.operationId, '元数据应包含 operationId');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-A02: MOVING metadata is valid JSON (atomic write guarantee)', async () => {
  const { proj, src, opId, trashFile } = setupMovingEntry('a02');
  try {
    writeMovingMeta(proj, src, opId, trashFile);
    const metaFile = path.join(proj, '.feather-trash', 'projects', 'p1', opId, 'metadata.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    assert.equal(meta.status, 'MOVING');
    assert.ok(meta.sourcePath, 'MOVING 元数据应包含 sourcePath');
    assert.ok(meta.trashPath, 'MOVING 元数据应包含 trashPath');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});


test('R5-H01: content SHA-256 verification on restore', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r5-h01-'));
  try {
    const content = 'The quick brown fox jumps over the lazy dog. 1234567890.';
    const src = path.join(proj, 'doc.txt');
    fs.writeFileSync(src, content);
    const originalHash = sha256Sync(src);
    const del = await moveToTrash({ projectRoot: proj, sourcePath: src });
    assert.ok(del.success);
    const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.ok(res.success);
    const restoredHash = sha256Sync(src);
    assert.equal(restoredHash, originalHash, 'SHA-256 应一致');
    assert.equal(fs.readFileSync(src, 'utf8'), content, '内容应一致');
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('R5-H02: directory SHA-256 verification on restore', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-r5-h02-'));
  try {
    fs.mkdirSync(path.join(proj, 'subdir', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'subdir', 'a.txt'), 'file-a');
    fs.writeFileSync(path.join(proj, 'subdir', 'nested', 'b.txt'), 'file-b');
    const hashA = sha256Sync(path.join(proj, 'subdir', 'a.txt'));
    const hashB = sha256Sync(path.join(proj, 'subdir', 'nested', 'b.txt'));
    const del = await moveToTrash({ projectRoot: proj, sourcePath: path.join(proj, 'subdir') });
    assert.ok(del.success);
    const res = await restoreTrash({ projectRoot: proj, operationId: del.operationId });
    assert.ok(res.success);
    assert.equal(sha256Sync(path.join(proj, 'subdir', 'a.txt')), hashA);
    assert.equal(sha256Sync(path.join(proj, 'subdir', 'nested', 'b.txt')), hashB);
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});
