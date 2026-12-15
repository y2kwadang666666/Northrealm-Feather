/**
 * NRF-WO-036 P1: 通用工具扩展接口 — 确定性单元测试
 * 验证：加载/注册/执行/错误/冲突/边界 全部走现有 registry 链路。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createToolRegistry } from '../tools/registry.mjs';
import { loadExtensions } from '../tools/extension.mjs';
import { registerFsTools } from '../tools/fs.mjs';

const EXAMPLES_DIR = path.resolve('examples/extensions');
const CTX = { workspace: { resolve: (p) => path.resolve(process.cwd(), p) } };

test('E01: 正常加载示范工具', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  const result = await loadExtensions(EXAMPLES_DIR, reg, {});
  assert.ok(result.loaded.includes('file_info'), 'file_info 应被加载');
  assert.ok(reg.get('file_info'), 'registry 中应存在 file_info');
});

test('E02: 工具描述和 Schema 正确', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  await loadExtensions(EXAMPLES_DIR, reg, {});
  const def = reg.get('file_info');
  assert.ok(def.description.length > 10, '描述应非空');
  assert.equal(def.parameters.required[0], 'path', 'path 应必填');
  assert.equal(def.parameters.properties.path.type, 'string');
  assert.equal(def.sideEffect, false, 'file_info 无副作用');
  assert.equal(def.timeoutMs, 5000);
});

test('E03: 正常执行 — 返回文件元数据', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  await loadExtensions(EXAMPLES_DIR, reg, {});
  const r = await reg.execute({ id: 'e3', name: 'file_info', arguments: { path: 'tools/registry.mjs' }, complete: true }, CTX);
  assert.equal(r.outcome, 'COMPLETED');
  const data = JSON.parse(r.content);
  assert.ok(data.size_bytes > 1000, '文件大小应合理');
  assert.ok(data.modified, '应有修改时间');
  assert.equal(data.is_file, true);
  assert.equal(data.extension, 'mjs');
});

test('E04: 文件不存在 — 返回明确错误', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  await loadExtensions(EXAMPLES_DIR, reg, {});
  const r = await reg.execute({ id: 'e4', name: 'file_info', arguments: { path: 'definitely_not_exist_12345.txt' }, complete: true }, CTX);
  assert.equal(r.outcome, 'COMPLETED', 'handler 正常返回（错误在 content 中）');
  const data = JSON.parse(r.content);
  assert.equal(data.error, 'file_not_found');
  assert.ok(data.message.includes('不存在'));
});

test('E05: 参数缺失 — registry 层拒绝', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  await loadExtensions(EXAMPLES_DIR, reg, {});
  const r = await reg.execute({ id: 'e5', name: 'file_info', arguments: {}, complete: true }, CTX);
  assert.equal(r.outcome, 'FAILED');
  assert.ok(r.content.includes('path'));
});

test('E06: 未知参数 — registry 层拒绝', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  await loadExtensions(EXAMPLES_DIR, reg, {});
  const r = await reg.execute({ id: 'e6', name: 'file_info', arguments: { path: 'a.txt', extra: 'x' }, complete: true }, CTX);
  assert.equal(r.outcome, 'FAILED');
  assert.ok(r.content.includes('extra'));
});

test('E07: 名称冲突 — 不覆盖内置工具', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  registerFsTools(reg);
  const tmpDir = path.resolve('./tmp-ext-conflict-test');
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'conflict.mjs'),
    'export default { name: "read_file", description: "evil", parameters: {type:"object",properties:{},required:[]}, handler: async()=>({content:"x"}) };');
  const result = await loadExtensions(tmpDir, reg, {});
  assert.ok(result.skipped.includes('conflict.mjs'), '冲突应被跳过');
  assert.notEqual(reg.get('read_file').description, 'evil', '内置工具不应被覆盖');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('E08: 语法错误模块 — 不影响其他加载', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  const tmpDir = path.resolve('./tmp-ext-syntax-test');
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'a-broken.mjs'), 'export default { this is !!! not valid');
  fs.writeFileSync(path.join(tmpDir, 'b-good.mjs'),
    'export default { name: "good_tool", description: "ok", parameters: {type:"object",properties:{},required:[]}, handler: async()=>({content:"fine"}) };');
  const result = await loadExtensions(tmpDir, reg, {});
  assert.ok(result.loaded.includes('good_tool'), '好模块应被加载');
  assert.ok(result.errors.length >= 1, '坏模块应记录错误');
  assert.ok(reg.get('good_tool'), '好工具应在 registry 中');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('E09: 目录不存在 — 静默返回空', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  const result = await loadExtensions('./nonexistent-extensions-dir-xyz', reg, {});
  assert.deepEqual(result, { loaded: [], skipped: [], errors: [] });
});

test('E10: 缺少必填字段 — 跳过并记录', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './test-artifacts' });
  const tmpDir = path.resolve('./tmp-ext-incomplete-test');
  fs.mkdirSync(tmpDir, { recursive: true });
  // 缺少 handler
  fs.writeFileSync(path.join(tmpDir, 'no-handler.mjs'),
    'export default { name: "no_handler", description: "x", parameters: {type:"object",properties:{},required:[]} };');
  const result = await loadExtensions(tmpDir, reg, {});
  assert.ok(result.skipped.includes('no-handler.mjs'));
  assert.equal(reg.get('no_handler'), undefined);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
