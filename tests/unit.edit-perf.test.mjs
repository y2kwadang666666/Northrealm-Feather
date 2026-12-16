/**
 * 【做什么】WO-112 P10 性能与资源基准：
 * 测量 edit_file / batch_edit / write_file 在不同文件大小下的耗时，
 * 以及 SHA-256 摘要计算成本。
 * 【为什么存在】工作令要求记录编辑耗时与摘要成本，确认无性能回归。
 * 【与谁关联】tools/fs.mjs 的 editFile / batchEdit / writeFile
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

let tmpDir, registry, guard;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-edit-perf-'));
  guard = createWorkspaceGuard(tmpDir);
  registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(tmpDir, 'artifacts') });
  registerFsTools(registry);
});

after(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function call(toolName, args) {
  return registry.execute(
    { id: `t${Math.random().toString(36).slice(2, 8)}`, name: toolName, arguments: { ...args }, complete: true },
    { workspace: guard, artifactDir: path.join(tmpDir, 'artifacts') },
  );
}

function writeRaw(rel, content) {
  fs.writeFileSync(path.join(tmpDir, rel), content, 'utf8');
}

// 生成指定行数的文件（每行约 80 字符 ≈ 4KB/50 行，可控）
function makeFile(rel, lineCount) {
  const lines = [];
  for (let i = 0; i < lineCount; i++) {
    lines.push(`function module_${i}() { return "value_${i}"; } // line ${i}`);
  }
  writeRaw(rel, lines.join('\n'));
}

// ═══════════════════════════════════════════════════════════
// 1. SHA-256 摘要成本
// ═══════════════════════════════════════════════════════════

test('P10-01 SHA-256 摘要成本：不同文件大小', async () => {
  const sizes = [
    { label: '1KB', bytes: 1024 },
    { label: '10KB', bytes: 10 * 1024 },
    { label: '100KB', bytes: 100 * 1024 },
    { label: '1MB', bytes: 1024 * 1024 },
    { label: '10MB', bytes: 10 * 1024 * 1024 },
  ];
  const results = [];
  for (const s of sizes) {
    const buf = crypto.randomBytes(s.bytes);
    const t0 = process.hrtime.bigint();
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.equal(hash.length, 16);
    results.push(`${s.label}: ${ms.toFixed(2)}ms`);
  }
  // 仅输出测量结果，不断言具体数值（硬件相关）
  console.log(`  SHA-256 摘要成本:\n  ${results.join('\n  ')}`);
});

// ═══════════════════════════════════════════════════════════
// 2. edit_file 单 edit 耗时
// ═══════════════════════════════════════════════════════════

test('P10-02 edit_file 单 edit：1KB / 100KB / 1MB', async () => {
  const cases = [
    { label: '1KB', lines: 12 },
    { label: '100KB', lines: 1250 },
    { label: '1MB', lines: 12500 },
  ];
  const results = [];
  for (const c of cases) {
    const rel = `perf-edit-${c.label}.txt`;
    makeFile(rel, c.lines);
    // 找文件中间某行做替换（唯一匹配）
    const midLine = Math.floor(c.lines / 2);
    const findText = `function module_${midLine}()`;
    const replaceText = `function module_${midLine}_edited()`;
    const r = await call('edit_file', { path: rel, find: findText, replace: replaceText });
    assert.equal(r.outcome, 'COMPLETED');
    assert.ok(r.content.includes('已修改'));
    results.push(`${c.label} (${c.lines}行): ${r.durationMs}ms`);
  }
  console.log(`  edit_file 单 edit:\n  ${results.join('\n  ')}`);
});

// ═══════════════════════════════════════════════════════════
// 3. edit_file 多 edit 耗时
// ═══════════════════════════════════════════════════════════

test('P10-03 edit_file 多 edit（10 处）：100KB', async () => {
  const rel = 'perf-multi-edit.txt';
  makeFile(rel, 1250);
  const edits = [];
  for (let i = 0; i < 10; i++) {
    const ln = 100 + i * 100;
    edits.push({ find: `function module_${ln}()`, replace: `function module_${ln}_edited()` });
  }
  const r = await call('edit_file', { path: rel, edits });
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.content.includes('已修改'));
  assert.ok(r.content.includes('替换 10 处'));
  console.log(`  edit_file 10 处 edit (100KB): ${r.durationMs}ms`);
});

// ═══════════════════════════════════════════════════════════
// 4. batch_edit 多文件耗时
// ═══════════════════════════════════════════════════════════

test('P10-04 batch_edit：5 文件 × 100KB', async () => {
  const files = [];
  for (let i = 0; i < 5; i++) {
    const rel = `perf-batch-${i}.txt`;
    makeFile(rel, 1250);
    files.push({ path: rel, find: 'function module_625()', replace: 'function module_625_edited()' });
  }
  const r = await call('batch_edit', { files });
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.content.includes('批量编辑完成'));
  assert.ok(r.content.includes('5/5'));
  console.log(`  batch_edit 5×100KB: ${r.durationMs}ms`);
});

test('P10-05 batch_edit：5 文件 × 1MB', async () => {
  const files = [];
  for (let i = 0; i < 5; i++) {
    const rel = `perf-batch-big-${i}.txt`;
    makeFile(rel, 12500);
    files.push({ path: rel, find: 'function module_6250()', replace: 'function module_6250_edited()' });
  }
  const r = await call('batch_edit', { files });
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.content.includes('批量编辑完成'));
  assert.ok(r.content.includes('5/5'));
  console.log(`  batch_edit 5×1MB: ${r.durationMs}ms`);
});

// ═══════════════════════════════════════════════════════════
// 5. write_file 带版本保护耗时
// ═══════════════════════════════════════════════════════════

test('P10-06 write_file 带 expectedHash：100KB', async () => {
  const rel = 'perf-write-hash.txt';
  makeFile(rel, 1250);
  const buf = fs.readFileSync(path.join(tmpDir, rel));
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  const r = await call('write_file', { path: rel, content: 'updated', expectedHash: hash });
  assert.equal(r.outcome, 'COMPLETED');
  console.log(`  write_file 带 hash (100KB): ${r.durationMs}ms`);
});

// ═══════════════════════════════════════════════════════════
// 6. 性能回归门槛断言
// ═══════════════════════════════════════════════════════════

test('P10-07 性能门槛：100KB edit 应 < 500ms', async () => {
  const rel = 'perf-threshold.txt';
  makeFile(rel, 1250);
  const r = await call('edit_file', { path: rel, find: 'function module_625()', replace: 'function module_625_edited()' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.durationMs < 500, `100KB edit 耗时 ${r.durationMs}ms，超过 500ms 门槛`);
});

test('P10-08 性能门槛：5×1MB batch_edit 应 < 5000ms', async () => {
  const files = [];
  for (let i = 0; i < 5; i++) {
    const rel = `perf-thr-batch-${i}.txt`;
    makeFile(rel, 12500);
    files.push({ path: rel, find: 'function module_6250()', replace: 'function module_6250_edited()' });
  }
  const r = await call('batch_edit', { files });
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.durationMs < 5000, `5×1MB batch_edit 耗时 ${r.durationMs}ms，超过 5000ms 门槛`);
});
