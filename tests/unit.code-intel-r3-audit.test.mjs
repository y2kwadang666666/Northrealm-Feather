/**
 * 【做什么】NRF-WO-121 阶段 B（WO-111-R3）代码智能独立质量审计定向测试。
 * 【为什么】验证静态解析器正确性、符号绑定作用域遮蔽、依赖图与影响面、缓存一致性。
 * 【覆盖】
 *   S01 作用域遮蔽：函数参数同名调用不得报 confirmed（核心缺陷修复）
 *   S02 alias 导入调用仍正确 confirmed
 *   S03 无分号语句/多行 import 解析不卡死、位置单调
 *   S04 注释/字符串中的括号与符号不误提取
 *   S05 依赖图：多行 import + alias 的 relative 目标真实存在
 *   S06 影响面：A import B，改 B 影响 A；改 A 不把 B 当受影响
 *   S07 缓存一致性：同尺寸内容修改后立即查询反映新符号
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFile, createCodeIndexer, stripCommentsAndStrings } from '../runtime/code-index.mjs';
import { invalidateCodeIntelCache } from '../tools/code-intel.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

function ws() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-r3-'));
  return { d, clean: () => fs.rmSync(d, { recursive: true, force: true }) };
}

test('S01 函数参数遮蔽：同名调用不得报 confirmed，标为 shadowed', () => {
  const { d, clean } = ws();
  try {
    fs.writeFileSync(path.join(d, 'server.mjs'), 'export function createServer() { return 1; }\n');
    fs.writeFileSync(path.join(d, 'consumer.mjs'), `import { createServer } from './server.mjs';
export function execute(createServer) {
  return createServer();
}
export function normal() {
  return createServer();
}
`);
    const idx = createCodeIndexer(createWorkspaceGuard(d));
    const cr = idx.callRelationships('createServer', { depth: 1 });
    const shadowed = cr.callers.find((c) => c.line === 3);
    const real = cr.callers.find((c) => c.line === 6);
    assert.ok(shadowed, '应有遮蔽调用点');
    assert.equal(shadowed.type, 'shadowed');
    assert.equal(shadowed.confirmed, false);
    assert.match(shadowed.evidence || '', /shadowed_by_parameter/);
    assert.ok(real, '应有真实导入调用点');
    assert.equal(real.type, 'confirmed');
    assert.equal(real.confirmed, true);
  } finally { clean(); }
});

test('S02 alias 导入调用仍正确 confirmed（不因遮蔽修复误伤）', () => {
  const { d, clean } = ws();
  try {
    fs.writeFileSync(path.join(d, 'util.mjs'), 'export function helper() { return 1; }\n');
    fs.writeFileSync(path.join(d, 'app.mjs'), `import { helper as h } from './util.mjs';
export function run() {
  return h();
}
`);
    const idx = createCodeIndexer(createWorkspaceGuard(d));
    const cr = idx.callRelationships('helper', { depth: 1 });
    const caller = cr.callers.find((c) => c.file === 'app.mjs');
    assert.ok(caller, 'alias 调用应被找到');
    assert.equal(caller.confirmed, true, 'alias 绑定调用应 confirmed');
  } finally { clean(); }
});

test('S03 无分号语句/多行 import 解析不卡死、行号单调', () => {
  const { d, clean } = ws();
  try {
    const src = `import {
  a,
  b as c
} from './mod.mjs'
const x = 1
function f() {
  return a + c
}
`;
    fs.writeFileSync(path.join(d, 'mod.mjs'), 'export const a = 1\nexport const b = 2\n');
    fs.writeFileSync(path.join(d, 'ns.mjs'), src);
    const t0 = Date.now();
    const pf = parseFile(path.join(d, 'ns.mjs'), 'ns.mjs');
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 3000, `解析应在 3s 内完成（无死循环），实际 ${elapsed}ms`);
    assert.equal(pf.imports.length, 2, '多行 import 两个绑定都应解析');
    assert.ok(pf.imports.every((im) => im.source === './mod.mjs'));
    const names = pf.symbols.map((s) => s.name);
    assert.ok(names.includes('x') && names.includes('f'), '无分号顶层声明应被索引');
    // 符号行号单调不倒退
    const lines = pf.symbols.map((s) => s.line);
    assert.deepEqual(lines, [...lines].sort((a, b) => a - b), '符号行号应单调');
  } finally { clean(); }
});

test('S04 注释/字符串中的括号与符号不误提取', () => {
  const { d, clean } = ws();
  try {
    const src = `// function fakeCall() { }
const s = "function hidden() {}"
/* const commentSym = 1 */
export function real() { return 1; }
`;
    fs.writeFileSync(path.join(d, 'c.mjs'), src);
    const pf = parseFile(path.join(d, 'c.mjs'), 'c.mjs');
    const names = pf.symbols.map((s) => s.name);
    assert.ok(names.includes('real'));
    assert.ok(!names.includes('fakeCall'), '注释里的函数不应进符号表');
    assert.ok(!names.includes('hidden'), '字符串里的函数不应进符号表');
    assert.ok(!names.includes('commentSym'), '块注释里的变量不应进符号表');
    // stripCommentsAndStrings 保留行数和位置
    const stripped = stripCommentsAndStrings(src.split(/\r?\n/));
    assert.equal(stripped.length, src.split(/\r?\n/).length, '屏蔽后行数应不变');
  } finally { clean(); }
});

test('S05 依赖图：多行 import + alias 的 relative 目标真实存在、分类正确', () => {
  const { d, clean } = ws();
  try {
    fs.writeFileSync(path.join(d, 'a.mjs'), 'export const A = 1\n');
    fs.writeFileSync(path.join(d, 'b.mjs'), 'import {\n A as AA\n} from "./a.mjs"\nexport const B = AA\n');
    fs.writeFileSync(path.join(d, 'c.mjs'), "import x from 'node:fs'\nexport const C = x\n");
    const idx = createCodeIndexer(createWorkspaceGuard(d));
    const g = idx.buildDependencyGraph();
    const edges = g.edges || [];
    assert.ok(edges.some((e) => e.from === 'b.mjs' && e.to === 'a.mjs'), '多行 import 边应存在');
    assert.ok((g.externalDeps || []).some((x) => String(x.source).includes('node:fs')), '外部包应归 externalDeps');
    assert.ok(!edges.some((e) => e.to === 'no-such.mjs'), '不存在的相对路径不应作为真实边');
  } finally { clean(); }
});

test('S06 影响面方向：改被依赖者影响依赖者，反之不成立', () => {
  const { d, clean } = ws();
  try {
    fs.writeFileSync(path.join(d, 'lib.mjs'), 'export function lib() { return 1; }\n');
    fs.writeFileSync(path.join(d, 'app.mjs'), "import { lib } from './lib.mjs'\nexport function app() { return lib(); }\n");
    const idx = createCodeIndexer(createWorkspaceGuard(d));
    const impactLib = idx.impactAnalysis({ file: 'lib.mjs', depth: 2 });
    const impactApp = idx.impactAnalysis({ file: 'app.mjs', depth: 2 });
    const libAffected = JSON.stringify(impactLib.affectedFiles || []);
    const appAffected = JSON.stringify(impactApp.affectedFiles || []);
    assert.match(libAffected, /app\.mjs/, '改 lib 应影响 app');
    assert.doesNotMatch(appAffected, /"lib\.mjs"/, '改 app 不应把 lib 当受影响模块');
  } finally { clean(); }
});

test('S07 缓存一致性：受保护文件操作后 invalidate → 同尺寸修改立即反映新符号', async () => {
  const { d, clean } = ws();
  try {
    const f = path.join(d, 'm.mjs');
    fs.writeFileSync(f, 'export function alpha() { return 1; }\n');
    const guard = createWorkspaceGuard(d);
    // 通过真实 code_intel 工具查询（contextFor 管理的索引器才是 invalidate 能清的实例）
    const { createToolRegistry } = await import('../tools/registry.mjs');
    const { registerCodeIntelTools } = await import('../tools/code-intel.mjs');
    const reg = createToolRegistry({ maxOutputChars: 20000 });
    registerCodeIntelTools(reg);
    const call = (query) => reg.execute(
      { id: 'ci', name: 'code_intel', arguments: { action: 'symbol_search', query }, complete: true },
      { workspace: guard },
    );
    const before = await call('alpha');
    assert.match(before.content, /alpha/, '修改前应有 alpha');
    // 同尺寸、内容不同：alpha → beta；保持 mtime 不变以模拟极端边界
    const stat = fs.statSync(f);
    fs.writeFileSync(f, 'export function beta()  { return 1; }\n');
    try { fs.utimesSync(f, stat.atime, stat.mtime); } catch { /* 平台不支持则忽略 */ }
    // 生产路径：文件操作后 invalidateCodeIntelCache（loop/GUI/CLI 均调用）
    invalidateCodeIntelCache(guard);
    const afterOld = await call('alpha');
    const afterNew = await call('beta');
    assert.doesNotMatch(afterOld.content, /function alpha/, 'invalidate 后旧符号不应残留');
    assert.match(afterNew.content, /beta/, 'invalidate 后新符号应立即出现');
  } finally { clean(); }
});
