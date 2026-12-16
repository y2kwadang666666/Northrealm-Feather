/**
 * 【做什么】WO-112 精确编辑能力验收测试：
 * A 基础编辑（10 项）、B 多处批量（7 项）、C 版本保护（4 项）、D 编码保留（3 项）
 * 【为什么存在】验证三态语义、锚点消歧、多位置编辑、批量编辑、版本保护、BOM/CRLF 保留。
 * 【与谁关联】tools/fs.mjs 的 editFile / writeFile / batchEdit
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

let tmpDir, registry, guard;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-edit-test-'));
  guard = createWorkspaceGuard(tmpDir);
  registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(tmpDir, 'artifacts') });
  registerFsTools(registry);
});

after(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function call(args) {
  return registry.execute(
    { id: `t${Math.random().toString(36).slice(2, 8)}`, name: args._tool || 'edit_file', arguments: { ...args }, complete: true },
    { workspace: guard, artifactDir: path.join(tmpDir, 'artifacts') },
  );
}

function writeFileContent(rel, content) {
  fs.writeFileSync(path.join(tmpDir, rel), content, 'utf8');
}

function readFileSync(rel) {
  return fs.readFileSync(path.join(tmpDir, rel), 'utf8');
}

// ═══════════════════════════════════════════════════════════
// A 基础编辑（10 项）
// ═══════════════════════════════════════════════════════════

test('A01 唯一匹配正常替换', async () => {
  writeFileContent('a01.txt', 'line1\nport=8080\nline3');
  const r = await call({ path: 'a01.txt', find: '8080', replace: '8085' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('a01.txt'), 'line1\nport=8085\nline3');
});

test('A02 零匹配不修改文件', async () => {
  writeFileContent('a02.txt', 'hello world');
  const before = readFileSync('a02.txt');
  const r = await call({ path: 'a02.txt', find: 'nonexistent', replace: 'x' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /未找到匹配/);
  assert.equal(readFileSync('a02.txt'), before);
});

test('A03 多次匹配默认拒绝', async () => {
  writeFileContent('a03.txt', 'foo bar\nfoo baz\nfoo qux');
  const before = readFileSync('a03.txt');
  const r = await call({ path: 'a03.txt', find: 'foo', replace: 'bar' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /拒绝修改/);
  assert.equal(readFileSync('a03.txt'), before);
});

test('A04 多次匹配 all=true 全部替换', async () => {
  writeFileContent('a04.txt', 'foo bar\nfoo baz\nfoo qux');
  const r = await call({ path: 'a04.txt', find: 'foo', replace: 'bar', all: true });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('a04.txt'), 'bar bar\nbar baz\nbar qux');
});

test('A05 锚点 context_before 消歧', async () => {
  writeFileContent('a05.txt', 'alpha\nVALUE=1\nbeta\nVALUE=2\ngamma');
  const r = await call({ path: 'a05.txt', find: 'VALUE=1', replace: 'VALUE=10', context_before: 'alpha' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('a05.txt'), 'alpha\nVALUE=10\nbeta\nVALUE=2\ngamma');
});

test('A06 锚点 context_after 消歧', async () => {
  writeFileContent('a06.txt', 'alpha\nVALUE=1\nbeta\nVALUE=2\ngamma');
  const r = await call({ path: 'a06.txt', find: 'VALUE=2', replace: 'VALUE=20', context_after: 'gamma' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('a06.txt'), 'alpha\nVALUE=1\nbeta\nVALUE=20\ngamma');
});

test('A07 line_range 限定搜索范围', async () => {
  writeFileContent('a07.txt', 'x=1\ny=2\nz=3\nx=4');
  const r = await call({ path: 'a07.txt', find: 'x=1', replace: 'x=100', line_range: [1, 3] });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('a07.txt'), 'x=100\ny=2\nz=3\nx=4');
});

test('A08 跨行 find 精确匹配', async () => {
  writeFileContent('a08.txt', 'function foo() {\n  return 1;\n}\nfunction bar() {\n  return 2;\n}');
  const r = await call({
    path: 'a08.txt',
    find: 'function foo() {\n  return 1;\n}',
    replace: 'function foo() {\n  return 99;\n}',
  });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('a08.txt'), 'function foo() {\n  return 99;\n}\nfunction bar() {\n  return 2;\n}');
});

test('A09 跨行替换（多行 find 合并行）', async () => {
  writeFileContent('a09.txt', 'line1\nline2\nline3');
  // find 跨两行（line1\nline2），replace 合并为一行
  const r = await call({ path: 'a09.txt', find: 'line1\nline2', replace: 'merged' });
  assert.equal(r.outcome, 'COMPLETED');
  const result = readFileSync('a09.txt');
  assert.ok(result.includes('merged'), 'should have merged content');
  assert.ok(result.includes('line3'), 'line3 should be preserved');
  assert.ok(!result.includes('line1\nline2'), 'original two lines should be replaced');
});

test('A10 空 replace 删除行', async () => {
  writeFileContent('a10.txt', 'line1\nline2\nline3');
  const r = await call({ path: 'a10.txt', find: 'line2', replace: 'REMOVED' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('a10.txt'), 'line1\nREMOVED\nline3');
});

// ═══════════════════════════════════════════════════════════
// B 多处批量编辑（7 项）
// ═══════════════════════════════════════════════════════════

test('B01 单文件多 edit 全部成功', async () => {
  writeFileContent('b01.txt', 'a=1\nb=2\nc=3');
  const r = await call({
    path: 'b01.txt',
    edits: [
      { find: 'a=1', replace: 'a=10' },
      { find: 'b=2', replace: 'b=20' },
      { find: 'c=3', replace: 'c=30' },
    ],
  });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('b01.txt'), 'a=10\nb=20\nc=30');
});

test('B02 单文件多 edit 一个失败则全部不写', async () => {
  writeFileContent('b02.txt', 'x=1\ny=2');
  const before = readFileSync('b02.txt');
  const r = await call({
    path: 'b02.txt',
    edits: [
      { find: 'x=1', replace: 'x=10' },
      { find: 'nonexistent', replace: 'z' },
    ],
  });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /未写入/);
  assert.equal(readFileSync('b02.txt'), before);
});

test('B03 多文件 batch_edit 全部成功', async () => {
  writeFileContent('b03a.txt', 'val=1');
  writeFileContent('b03b.txt', 'val=2');
  const r = await registry.execute(
    { id: 'b03', name: 'batch_edit', arguments: { files: [
      { path: 'b03a.txt', find: 'val=1', replace: 'val=10' },
      { path: 'b03b.txt', find: 'val=2', replace: 'val=20' },
    ] }, complete: true },
    { workspace: guard, artifactDir: path.join(tmpDir, 'artifacts') },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('b03a.txt'), 'val=10');
  assert.equal(readFileSync('b03b.txt'), 'val=20');
});

test('B04 多文件 batch_edit 一个预检失败则全部不写', async () => {
  writeFileContent('b04a.txt', 'keep=1');
  writeFileContent('b04b.txt', 'keep=2');
  const r = await registry.execute(
    { id: 'b04', name: 'batch_edit', arguments: { files: [
      { path: 'b04a.txt', find: 'keep=1', replace: 'keep=10' },
      { path: 'b04b.txt', find: 'nonexistent', replace: 'x' },
    ] }, complete: true },
    { workspace: guard, artifactDir: path.join(tmpDir, 'artifacts') },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /预检失败/);
  assert.equal(readFileSync('b04a.txt'), 'keep=1');
  assert.equal(readFileSync('b04b.txt'), 'keep=2');
});

test('B05 多文件 batch_edit 路径越界拒绝', async () => {
  writeFileContent('b05.txt', 'safe');
  const r = await registry.execute(
    { id: 'b05', name: 'batch_edit', arguments: { files: [
      { path: 'b05.txt', find: 'safe', replace: 'x' },
      { path: '../../etc/passwd', find: 'root', replace: 'x' },
    ] }, complete: true },
    { workspace: guard, artifactDir: path.join(tmpDir, 'artifacts') },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /path_denied/);
  assert.equal(readFileSync('b05.txt'), 'safe');
});

test('B06 多 edit 重叠区间检测', async () => {
  writeFileContent('b06.txt', 'hello world\nfoo bar');
  const r = await call({
    path: 'b06.txt',
    edits: [
      { find: 'hello world\nfoo', replace: 'X' },
      { find: 'world\nfoo bar', replace: 'Y' },
    ],
  });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /未写入|overlap/);
});

test('B07 多 edit 不相邻区间正常', async () => {
  writeFileContent('b07.txt', 'aaa\nbbb\nccc\nddd\neee');
  const r = await call({
    path: 'b07.txt',
    edits: [
      { find: 'aaa', replace: 'AAA' },
      { find: 'ddd', replace: 'DDD' },
    ],
  });
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('b07.txt'), 'AAA\nbbb\nccc\nDDD\neee');
});

// ═══════════════════════════════════════════════════════════
// C 版本保护（4 项）
// ═══════════════════════════════════════════════════════════

import crypto from 'node:crypto';

function sha256Short16(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

test('C01 edit_file expectedHash 匹配正常执行', async () => {
  writeFileContent('c01.txt', 'original content');
  const hash = sha256Short16('original content');
  const r = await call({ path: 'c01.txt', find: 'original', replace: 'modified', expectedHash: hash });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(readFileSync('c01.txt'), /modified/);
});

test('C02 edit_file expectedHash 不匹配拒绝', async () => {
  writeFileContent('c02.txt', 'current content');
  const r = await call({ path: 'c02.txt', find: 'current', replace: 'x', expectedHash: 'aaaaaaaaaaaaaaaa' });
  assert.equal(r.outcome, 'FAILED');
  assert.match(r.content, /文件内容已变化/);
  assert.equal(readFileSync('c02.txt'), 'current content');
});

test('C03 write_file expectedHash 不匹配拒绝', async () => {
  writeFileContent('c03.txt', 'stable content');
  const r = await registry.execute(
    { id: 'c03', name: 'write_file', arguments: { path: 'c03.txt', content: 'new', expectedHash: 'bbbbbbbbbbbbbbbb' }, complete: true },
    { workspace: guard, artifactDir: path.join(tmpDir, 'artifacts') },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.equal(readFileSync('c03.txt'), 'stable content');
});

test('C04 write_file expectedHash 匹配正常执行', async () => {
  writeFileContent('c04.txt', 'stable content');
  const hash = sha256Short16('stable content');
  const r = await registry.execute(
    { id: 'c04', name: 'write_file', arguments: { path: 'c04.txt', content: 'updated', expectedHash: hash }, complete: true },
    { workspace: guard, artifactDir: path.join(tmpDir, 'artifacts') },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(readFileSync('c04.txt'), 'updated');
});

// ═══════════════════════════════════════════════════════════
// D 编码保留（3 项）
// ═══════════════════════════════════════════════════════════

test('D01 BOM 文件保留 BOM', async () => {
  const bomBuf = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('hello world', 'utf8')]);
  fs.writeFileSync(path.join(tmpDir, 'd01.txt'), bomBuf);
  const r = await call({ path: 'd01.txt', find: 'hello', replace: 'goodbye' });
  assert.equal(r.outcome, 'COMPLETED');
  const result = fs.readFileSync(path.join(tmpDir, 'd01.txt'));
  assert.equal(result[0], 0xEF);
  assert.equal(result[1], 0xBB);
  assert.equal(result[2], 0xBF);
  assert.ok(result.toString('utf8').includes('goodbye world'));
});

test('D02 CRLF 文件保留 CRLF', async () => {
  fs.writeFileSync(path.join(tmpDir, 'd02.txt'), 'line1\r\nline2\r\nline3\r\n', 'utf8');
  const r = await call({ path: 'd02.txt', find: 'line2', replace: 'LINE2' });
  assert.equal(r.outcome, 'COMPLETED');
  const result = fs.readFileSync(path.join(tmpDir, 'd02.txt'), 'utf8');
  assert.ok(result.includes('\r\n'), 'CRLF 必须保留');
  assert.ok(result.includes('LINE2'));
});

test('D03 无 BOM 文件不添加 BOM', async () => {
  writeFileContent('d03.txt', 'no bom here');
  const r = await call({ path: 'd03.txt', find: 'no bom', replace: 'still no bom' });
  assert.equal(r.outcome, 'COMPLETED');
  const result = fs.readFileSync(path.join(tmpDir, 'd03.txt'));
  assert.notEqual(result[0], 0xEF, '不应添加 BOM');
});
