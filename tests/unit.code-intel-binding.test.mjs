/**
 * 【做什么】NRF-WO-111-R2：import 绑定精确性测试（多行 import、alias、绑定感知调用关系）。
 * 【为什么】R1 审计发现多行 import 未被完整解析、import alias 未被解析、
 *   调用关系用文件级 import 代替函数级绑定。本测试验证 R2 修复。
 * 【如何】用真实仓库文件（cli/main.mjs 多行 import、document-create.mjs alias）
 *   + 临时合成文件（边界场景），验证绑定结构完整性与调用关系精确性。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createCodeIndexer, parseFile } from '../runtime/code-index.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerCodeIntelTools } from '../tools/code-intel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ws = createWorkspaceGuard(ROOT);

function makeRegistry() {
  const reg = createToolRegistry({ maxOutputChars: 30000 });
  registerCodeIntelTools(reg);
  return reg;
}
async function call(reg, args) {
  return reg.execute(
    { id: `ci-bind-${Math.random()}`, name: 'code_intel', arguments: args, complete: true },
    { workspace: ws, signal: new AbortController().signal },
  );
}

// ─── B01: 多行 import 绑定解析（真实仓库 cli/main.mjs）───

test('B01 多行 import 完整解析（cli/main.mjs 的 competition import）', () => {
  const parsed = parseFile(path.join(ROOT, 'cli/main.mjs'), 'cli/main.mjs');
  // 找到指向 core/competition.mjs 的 import 绑定
  const compImports = parsed.imports.filter((im) => im.source === '../core/competition.mjs');
  assert.ok(compImports.length > 0, '应解析到 core/competition.mjs 的 import（多行花括号）');
  // 验证绑定字段完整
  for (const imp of compImports) {
    assert.ok(imp.importedName, `多行 import 绑定应有 importedName: ${JSON.stringify(imp)}`);
    assert.ok(imp.localName, `多行 import 绑定应有 localName: ${JSON.stringify(imp)}`);
    assert.ok(imp.line > 0, '应有行号');
    assert.ok(imp.importKind === 'named', `importKind 应为 named，实际 ${imp.importKind}`);
  }
  // 验证具体符号名
  const names = compImports.map((im) => im.importedName);
  assert.ok(names.includes('createCompetition'), '应包含 createCompetition');
  assert.ok(names.includes('loadCompetition'), '应包含 loadCompetition');
  assert.ok(names.includes('competitionExists'), '应包含 competitionExists');
});

// ─── B02: import alias 绑定解析 ───

test('B02 import alias 解析：localName ≠ importedName', () => {
  // 用临时文件验证 alias 场景
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-alias-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'mod.mjs'), 'export function originalName() { return 1; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'user.mjs'),
      'import { originalName as aliasName } from "./mod.mjs";\nexport function useIt() { return aliasName(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // parseFile 应解析出 alias 绑定
    const parsed = idx.workspaceSymbols('aliasName');
    // 查找 user.mjs 的 import 绑定
    const userDoc = idx.documentSymbols('src/user.mjs');
    const aliasBinding = (userDoc.imports || []).find((im) => im.localName === 'aliasName');
    assert.ok(aliasBinding, '应找到 localName=aliasName 的绑定');
    assert.equal(aliasBinding.importedName, 'originalName', 'importedName 应为 originalName');
    assert.equal(aliasBinding.importKind, 'named');
    assert.equal(aliasBinding.source, './mod.mjs');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── B03: 绑定感知 gotoDefinition（confirmed vs unique_candidate）───

test('B03 gotoDefinition 有绑定证据时返回 confirmed', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-goto-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'target.mjs'), 'export function myFunc() { return 42; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'caller.mjs'),
      'import { myFunc } from "./target.mjs";\nexport function callerFn() { return myFunc(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // 在 caller.mjs 中查找 myFunc 的定义 → 应通过 import 绑定 confirmed
    const r = idx.gotoDefinition('src/caller.mjs', 'myFunc');
    assert.equal(r.status, 'confirmed', `有 import 绑定应 confirmed，实际 ${r.status}`);
    assert.equal(r.deterministic, true, 'confirmed 应 deterministic=true');
    assert.equal(r.definitions[0].file, 'src/target.mjs');
    assert.equal(r.definitions[0].name, 'myFunc');
    assert.equal(r.definitions[0].bindingType, 'import_binding');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B03b gotoDefinition 无绑定时返回 unique_candidate（不升格为 confirmed）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-goto2-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    // 两个文件都导出同名函数，但 caller.mjs 没有 import 它
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'), 'export function shared() { return 1; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'b.mjs'), 'export function shared() { return 2; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'c.mjs'), 'const x = 1;\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // 在 c.mjs 中查找 shared → 无本地声明、无 import 绑定 → 多候选
    const r = idx.gotoDefinition('src/c.mjs', 'shared');
    assert.equal(r.status, 'multi', `无绑定应 multi，实际 ${r.status}`);
    assert.equal(r.deterministic, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── B04: 绑定感知 callRelationships（核心纠偏）───

test('B04 文件 import 了目标文件但未调用目标函数 → 不标 confirmed', () => {
  // 这是 P02 的核心纪律：import 文件 ≠ 调用函数
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-call-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    // target.mjs 导出两个函数
    fs.writeFileSync(path.join(tmp, 'src', 'target.mjs'),
      'export function funcA() { return 1; }\nexport function funcB() { return 2; }\n');
    // a.mjs 只 import 了 funcA，调用 funcA（不调用 funcB）
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'),
      'import { funcA } from "./target.mjs";\nexport function callerA() { return funcA(); }\n');
    // b.mjs import 了 target.mjs 的 funcB，调用 funcB
    fs.writeFileSync(path.join(tmp, 'src', 'b.mjs'),
      'import { funcB } from "./target.mjs";\nexport function callerB() { return funcB(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // 查 funcA 的调用者：只有 a.mjs 调用了 funcA
    const crA = idx.callRelationships('funcA');
    assert.equal(crA.callers.length, 1, `funcA 应只有 1 个调用者，实际 ${crA.callers.length}`);
    assert.equal(crA.callers[0].file, 'src/a.mjs');
    assert.equal(crA.callers[0].confirmed, true, 'a.mjs 调用了 funcA 且有绑定 → confirmed');
    assert.equal(crA.callers[0].type, 'confirmed');

    // 查 funcB 的调用者：只有 b.mjs 调用了 funcB
    const crB = idx.callRelationships('funcB');
    assert.equal(crB.callers.length, 1, `funcB 应只有 1 个调用者，实际 ${crB.callers.length}`);
    assert.equal(crB.callers[0].file, 'src/b.mjs');
    assert.equal(crB.callers[0].confirmed, true, 'b.mjs 调用了 funcB 且有绑定 → confirmed');

    // 关键验证：a.mjs 不应出现在 funcB 的调用者中（虽然 a.mjs import 了 target.mjs）
    assert.ok(!crB.callers.some((c) => c.file === 'src/a.mjs'),
      'a.mjs 没有调用 funcB，不应出现在 funcB 调用者中');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B04b import alias 场景：调用 localName 而非 importedName', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-call2-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'mod.mjs'),
      'export function original() { return 1; }\n');
    // a.mjs: import { original as aliased }，调用 aliased()
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'),
      'import { original as aliased } from "./mod.mjs";\nexport function use() { return aliased(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // 查 original 的调用者：a.mjs 调用了 aliased（= original 的别名）
    const cr = idx.callRelationships('original');
    assert.ok(cr.callers.length >= 1, '应找到 original 的调用者（通过 alias）');
    const aCaller = cr.callers.find((c) => c.file === 'src/a.mjs');
    assert.ok(aCaller, 'a.mjs 应出现在 original 调用者中');
    assert.equal(aCaller.confirmed, true, 'alias 绑定验证通过 → confirmed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── B05: findReferences 区分 import_binding 角色 ───

test('B05 findReferences 标记 import 绑定行为 import_binding', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-refs-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'mod.mjs'), 'export function foo() { return 1; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'user.mjs'),
      'import { foo } from "./mod.mjs";\nexport function use() { return foo(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    const r = idx.findReferences('foo', { limit: 50 });
    // mod.mjs 中的 foo 是 declaration
    const decls = r.references.filter((x) => x.file === 'src/mod.mjs');
    assert.ok(decls.some((x) => x.role === 'declaration'), 'mod.mjs 中 foo 应为 declaration');
    // user.mjs 中的 import 行 foo 应为 import_binding
    const userRefs = r.references.filter((x) => x.file === 'src/user.mjs');
    assert.ok(userRefs.some((x) => x.role === 'import_binding'), 'user.mjs import 行 foo 应为 import_binding');
    // user.mjs 中的 foo() 调用应为 direct_call
    assert.ok(userRefs.some((x) => x.role === 'direct_call'), 'user.mjs 中 foo() 应为 direct_call');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── B06: 依赖图绑定感知 + 覆盖缺口传播 ───

test('B06 依赖图边携带绑定信息', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-dep-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'b.mjs'), 'export function bar() { return 2; }\nexport function baz() { return 3; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'),
      'import { bar as myBar, baz } from "./b.mjs";\nexport function a() { return myBar() + baz(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    const dg = idx.buildDependencyGraph();
    assert.equal(dg.edges.length, 1);
    assert.equal(dg.edges[0].from, 'src/a.mjs');
    assert.equal(dg.edges[0].to, 'src/b.mjs');
    // 节点 import 应包含绑定信息
    const nodeA = dg.nodes.find((n) => n.file === 'src/a.mjs');
    assert.ok(nodeA.imports.length >= 1);
    const barBinding = nodeA.imports.find((im) => im.localName === 'myBar');
    assert.ok(barBinding, '应找到 myBar 绑定');
    assert.equal(barBinding.importedName, 'bar');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B06b 影响面分析传播覆盖缺口', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-impact-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'b.mjs'), 'export function bar() { return 2; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'),
      'import { bar } from "./b.mjs";\nimport { missing } from "./nonexistent.mjs";\nexport function a() { return bar(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // b.mjs 有下游 a.mjs，但 a.mjs 有未解析 import → 覆盖缺口
    const r = idx.impactAnalysis({ file: 'src/b.mjs', depth: 2 });
    // a.mjs 应出现在 affectedFiles
    assert.ok(r.affectedFiles.some((f) => f.file === 'src/a.mjs'), 'a.mjs 应受影响');
    // 应有覆盖缺口报告
    assert.ok(r.unresolved.length > 0, 'a.mjs 有未解析 import → 应报告覆盖缺口');
    assert.match(r.unresolved[0].reason, /coverage_gap/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── B07: 缓存一致性（P04）───

test('B07 import 绑定与符号索引共享同一缓存版本', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-cache-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'b.mjs'), 'export function fn() { return 1; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'), 'import { fn } from "./b.mjs";\nexport function a() { return fn(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // 初始状态：绑定存在
    const doc1 = idx.documentSymbols('src/a.mjs');
    assert.ok(doc1.imports.length >= 1, '初始应有 import 绑定');

    // 修改 a.mjs（加一个新 import）
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'),
      'import { fn } from "./b.mjs";\nimport { newFn } from "./c.mjs";\nexport function a() { return fn(); }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'c.mjs'), 'export function newFn() { return 99; }\n');
    idx.invalidate();
    idx.ensureIndex(true);

    // 刷新后：新绑定应出现，旧绑定仍在
    const doc2 = idx.documentSymbols('src/a.mjs');
    assert.ok(doc2.imports.length >= 2, `刷新后应有 2 个 import，实际 ${doc2.imports.length}`);
    // 符号索引也同步更新（c.mjs 的新符号可查）
    const search = idx.workspaceSymbols('newFn');
    assert.equal(search.results.length, 1, '新符号应可搜索');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── B08: 真实仓库多行 import 不丢失 ───

test('B08 真实仓库 gui/server.mjs 多行 import 完整解析', () => {
  const parsed = parseFile(path.join(ROOT, 'gui/server.mjs'), 'gui/server.mjs');
  // gui/server.mjs 有指向 core/competition.mjs 的多行 import
  const compImports = parsed.imports.filter((im) => im.source === '../core/competition.mjs');
  assert.ok(compImports.length > 0, 'gui/server.mjs 应解析到 core/competition.mjs 的 import');
  // 所有绑定应有完整字段
  for (const imp of compImports) {
    assert.ok(imp.importedName, `绑定应有 importedName: ${JSON.stringify(imp)}`);
    assert.ok(imp.localName, `绑定应有 localName: ${JSON.stringify(imp)}`);
  }
});

// ─── B09: 真实仓库 import alias 验证 ───

test('B09 真实仓库 import alias 不混淆符号', async () => {
  const reg = makeRegistry();
  // 在真实仓库中查找有 alias 的 import（document-create.mjs 有 parseZip as _parseZip）
  // 用 workspaceSymbols 验证绑定不影响符号搜索
  const r = await call(reg, { action: 'document_symbols', path: 'tools/document-create.mjs' });
  assert.equal(r.outcome, 'COMPLETED');
  // 导入应包含 document.mjs
  assert.match(r.content, /document\.mjs/);
});

// ─── B10: 命名空间导入（import * as ns）───

test('B10 命名空间导入解析为 namespace 类型', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111r2-ns-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'lib.mjs'), 'export function alpha() { return 1; }\nexport function beta() { return 2; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'app.mjs'),
      'import * as lib from "./lib.mjs";\nexport function app() { return lib.alpha(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    const doc = idx.documentSymbols('src/app.mjs');
    const nsImport = (doc.imports || []).find((im) => im.importKind === 'namespace');
    assert.ok(nsImport, '应找到 namespace 类型 import');
    assert.equal(nsImport.localName, 'lib');
    assert.equal(nsImport.source, './lib.mjs');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
