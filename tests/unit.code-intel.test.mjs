/**
 * 【做什么】NRF-WO-110：code_intel 代码智能工具的协议与契约测试。
 * 【为什么】静态索引必须准确、路径必须 Fail-Closed、无 LSP 时不得伪造语义能力。
 * 【如何】注册真实工具，用灵羽自身源码做真实查询；不建合成代码库、不 mock 服务器。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createCodeIndexer, parseFile } from '../runtime/code-index.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerCodeIntelTools } from '../tools/code-intel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ws = createWorkspaceGuard(ROOT);

function makeRegistry() {
  const reg = createToolRegistry({ maxOutputChars: 20000 });
  registerCodeIntelTools(reg);
  return reg;
}
async function call(reg, args) {
  return reg.execute(
    { id: `ci-${Math.random()}`, name: 'code_intel', arguments: args, complete: true },
    { workspace: ws, signal: new AbortController().signal },
  );
}

test('C01 parseFile 只索引顶层声明与真实类方法，不过滤噪声', () => {
  const parsed = parseFile(path.join(ROOT, 'tools/render.mjs'), 'tools/render.mjs');
  const names = parsed.symbols.map((s) => s.name);
  assert.ok(names.includes('findBrowser'), '应有顶层函数');
  assert.ok(names.includes('CDPClient'), '应有类');
  assert.ok(names.includes('send'), '应有类方法');
  for (const noise of ['if', 'while', 'catch', 'msg', 't0', 'return']) {
    assert.ok(!names.includes(noise), `不应把 ${noise} 当符号`);
  }
  const fb = parsed.symbols.find((s) => s.name === 'findBrowser');
  assert.equal(fb.line, 52);
});

test('C02 工作区符号搜索返回真实函数且限量', async () => {
  const r = await call(makeRegistry(), { action: 'symbol_search', query: 'registerRenderTools' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /tools\/render\.mjs:545/);
  assert.match(r.content, /accuracy=static/);
});

test('C03 文件符号返回准确行列与导入关系', async () => {
  const r = await call(makeRegistry(), { action: 'document_symbols', path: 'tools/render.mjs' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /function findBrowser/);
  assert.match(r.content, /导入（/);
});

test('C04 定义定位找到跨符号定义', async () => {
  const r = await call(makeRegistry(), { action: 'goto_definition', path: 'cli/main.mjs', symbol: 'registerFsTools' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /tools\/fs\.mjs:\d+/);
});

test('C05 跨文件引用找到真实引用点', async () => {
  const r = await call(makeRegistry(), { action: 'find_references', symbol: 'createStaticServer', limit: 20 });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /tools\/render\.mjs:176/);
  assert.match(r.content, /unit\.render-acceptance\.test\.mjs/);
});

test('C06 导入关系解析到工作区内文件', async () => {
  const r = await call(makeRegistry(), { action: 'imports', path: 'cli/main.mjs' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /\.\.\/tools\/fs\.mjs → tools\/fs\.mjs/);
  assert.match(r.content, /node:fs → \(外部包/);
});

test('C07 无 LSP 时 diagnostics 降级到 node --check 并标注来源', async () => {
  const r = await call(makeRegistry(), { action: 'diagnostics', path: 'runtime/code-index.mjs' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /SYNTAX_OK/);
  assert.match(r.content, /node --check/);
  assert.match(r.content, /非 LSP/);
});

test('C08 状态如实报告 LSP 未配置与静态准确度', async () => {
  const saved = process.env.FEATHER_LSP_COMMAND;
  delete process.env.FEATHER_LSP_COMMAND;
  try {
    const r = await call(makeRegistry(), { action: 'status' });
    assert.match(r.content, /accuracy=static/);
    assert.match(r.content, /LSP：未配置（不可用）/);
    assert.match(r.content, /不是完整语义分析/);
  } finally {
    if (saved !== undefined) process.env.FEATHER_LSP_COMMAND = saved;
  }
});

test('C09 路径穿越 Fail-Closed：document_symbols 越界被拒绝', async () => {
  const r = await call(makeRegistry(), { action: 'document_symbols', path: '../outside.mjs' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /相对路径穿越出工作空间/);
  assert.ok(!r.content.includes('function'));
});

test('C10 索引器按 workspace 隔离，缓存互不串', async () => {
  const other = createWorkspaceGuard(path.join(ROOT, 'workspace'));
  const a = createCodeIndexer(ws);
  const b = createCodeIndexer(other);
  a.ensureIndex(true);
  b.ensureIndex(true);
  const sa = a.stats();
  const sb = b.stats();
  assert.ok(sa.files > sb.files, `主仓 ${sa.files} 应多于示例工作区 ${sb.files}`);
  assert.ok(sb.symbols > 0, '示例工作区也应有符号');
});

test('C11 文件修改后索引可刷新（mtime+size 失效，临时副本不碰真实工作区）', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo110-index-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    const target = path.join(tmp, 'src', 'm.js');
    fs.writeFileSync(target, 'export function alpha() { return 1; }\n');
    const idx = createCodeIndexer(createWorkspaceGuard(tmp));
    idx.ensureIndex(true);
    assert.equal(idx.workspaceSymbols('alpha').results.length, 1);
    assert.equal(idx.workspaceSymbols('beta').results.length, 0);
    fs.appendFileSync(target, 'export function beta() { return 2; }\n');
    idx.invalidate(); // 模拟跨请求：缓存失效后按 mtime+size 重建
    const after = idx.workspaceSymbols('beta');
    assert.equal(after.results.length, 1, '修改后应查到新符号');
    assert.equal(after.results[0].file, 'src/m.js');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
