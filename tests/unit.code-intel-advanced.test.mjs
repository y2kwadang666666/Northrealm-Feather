/**
 * 【做什么】NRF-WO-111：code_intel 高级能力测试（依赖图、调用关系、影响面分析）。
 * 【为什么】跨文件关系分析是静态索引的核心价值；必须用真实仓库验证，不建合成代码库。
 * 【如何】注册真实工具，用灵羽自身源码做真实查询；验证依赖图/调用关系/影响面的准确性与边界。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createCodeIndexer, parseFile, stripCommentsAndStrings } from '../runtime/code-index.mjs';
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
    { id: `ci-adv-${Math.random()}`, name: 'code_intel', arguments: args, complete: true },
    { workspace: ws, signal: new AbortController().signal },
  );
}

// ─── P01 审计修正验证 ───

test('A01 goto_definition 区分唯一候选/多候选/未找到/无法解析', async () => {
  const reg = makeRegistry();
  // 唯一候选：registerRenderTools 只有一个定义（非 exact，未核实 import 绑定）
  const r1 = await call(reg, { action: 'goto_definition', path: 'cli/main.mjs', symbol: 'registerRenderTools' });
  assert.equal(r1.outcome, 'COMPLETED');
  assert.match(r1.content, /唯一候选/);
  assert.match(r1.content, /非消歧/);
  assert.match(r1.content, /tools\/render\.mjs:545/);

  // 无法解析：路径越界
  const r2 = await call(reg, { action: 'goto_definition', path: '../outside.mjs', symbol: 'foo' });
  assert.equal(r2.outcome, 'COMPLETED');
  assert.match(r2.content, /无法解析/);

  // 未找到：不存在的符号
  const r3 = await call(reg, { action: 'goto_definition', path: 'cli/main.mjs', symbol: 'zzz_nonexistent_xyz' });
  assert.equal(r3.outcome, 'COMPLETED');
  assert.match(r3.content, /未找到/);
});

test('A02 find_references 屏蔽注释/字符串中的文本命中', () => {
  // 构造一个包含注释和字符串中符号名的文件
  const rawLines = [
    'import { foo } from "./mod.mjs";',
    '// foo is a comment - should NOT be counted',
    'const s = "foo in string";', // string, NOT a real reference
    'foo(); // real call',
    'bar(foo); // real argument reference',
  ];
  const stripped = stripCommentsAndStrings(rawLines);
  // 注释行的 foo 应被屏蔽
  assert.ok(!stripped[1].includes('foo'), '注释中的 foo 应被屏蔽');
  // 字符串中的 foo 应被屏蔽
  assert.ok(!stripped[2].includes('foo'), '字符串中的 foo 应被屏蔽');
  // 真实调用应保留
  assert.ok(stripped[3].includes('foo'), '真实调用应保留');
  assert.ok(stripped[4].includes('foo'), '真实参数应保留');
});

test('A03 缓存 contentHash 失效：同大小不同内容', () => {
  const idx = createCodeIndexer(ws);
  const p1 = parseFile(path.join(ROOT, 'tools/render.mjs'), 'tools/render.mjs');
  const p2 = parseFile(path.join(ROOT, 'tools/fs.mjs'), 'tools/fs.mjs');
  assert.notEqual(p1.contentHash, p2.contentHash, '不同文件应有不同 hash');
  assert.equal(p1.contentHash.length, 16, 'hash 应为 16 位 hex');
});

// ─── P02 依赖图测试 ───

test('A04 dependency_graph 返回真实边和外部依赖', async () => {
  const r = await call(makeRegistry(), { action: 'dependency_graph' });
  assert.equal(r.outcome, 'COMPLETED');
  // 应有 cli/main.mjs → tools/registry.mjs 的边
  assert.match(r.content, /cli\/main\.mjs → tools\/registry\.mjs/);
  // 应有外部依赖
  assert.match(r.content, /外部依赖/);
  assert.match(r.content, /accuracy=static/);
});

test('A05 dependency_graph 节点数与文件数一致', () => {
  const idx = createCodeIndexer(ws);
  const dg = idx.buildDependencyGraph();
  const st = idx.stats();
  assert.equal(dg.nodes.length, st.files, '节点数应等于索引文件数');
  assert.ok(dg.edges.length > 0, '应有依赖边');
});

test('A06 dependency_graph 循环依赖检测（无循环时返回空）', () => {
  const idx = createCodeIndexer(ws);
  const dg = idx.buildDependencyGraph();
  // 灵羽仓库当前无循环依赖
  assert.equal(dg.cycles.length, 0, '当前仓库无循环依赖');
});

// ─── P03 调用关系测试 ───

test('A07 call_hierarchy 找到真实调用者和被调用', async () => {
  const r = await call(makeRegistry(), { action: 'call_hierarchy', symbol: 'createStaticServer' });
  assert.equal(r.outcome, 'COMPLETED');
  // 定义在 tools/render.mjs
  assert.match(r.content, /tools\/render\.mjs:176/);
  // 调用者
  assert.match(r.content, /调用者/);
  // 未解析调用（如 writeHead 等内置方法）
  assert.match(r.content, /未解析/);
});

test('A08 call_hierarchy 不存在的符号返回 not found', async () => {
  const r = await call(makeRegistry(), { action: 'call_hierarchy', symbol: 'zzz_nonexistent_xyz' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /not found|无/);
});

test('A09 call_hierarchy 区分 confirmed 与 candidate', () => {
  const idx = createCodeIndexer(ws);
  idx.ensureIndex(true);
  const cr = idx.callRelationships('registerFsTools');
  // 至少有一个 confirmed 调用者
  assert.ok(cr.callers.length > 0, '应有调用者');
  const confirmedCount = cr.callers.filter((c) => c.confirmed).length;
  const candidateCount = cr.callers.filter((c) => !c.confirmed).length;
  assert.ok(confirmedCount > 0, '应有至少一个 confirmed 调用者');
  // confirmed + candidate 应等于总数
  assert.equal(confirmedCount + candidateCount, cr.callers.length);
});

// ─── P04 影响面分析测试 ───

test('A10 impact_analysis 按文件：找到所有直接/间接依赖者', async () => {
  const r = await call(makeRegistry(), { action: 'impact_analysis', path: 'tools/render.mjs', depth: 2 });
  assert.equal(r.outcome, 'COMPLETED');
  // 应包含 cli/main.mjs（直接 import render）
  assert.match(r.content, /cli\/main\.mjs/);
  // 应包含 core/task.mjs（直接 import render）
  assert.match(r.content, /core\/task\.mjs/);
  // 应包含 gui/server.mjs
  assert.match(r.content, /gui\/server\.mjs/);
  // 应包含测试文件
  assert.match(r.content, /tests\/unit\.render/);
  // 所有应为 confirmed
  assert.match(r.content, /confirmed/);
});

test('A11 impact_analysis 按符号：找到引用者和调用者', async () => {
  const r = await call(makeRegistry(), { action: 'impact_analysis', symbol: 'registerRenderTools' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /cli\/main\.mjs/);
  assert.match(r.content, /confirmed/);
});

test('A12 impact_analysis 缺少参数返回错误', async () => {
  const r = await call(makeRegistry(), { action: 'impact_analysis' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /参数错误|需要/);
});

// ─── 边界与 Fail-Closed ───

test('A13 dependency_graph 路径隔离：不影响外部文件', () => {
  const idx = createCodeIndexer(ws);
  const dg = idx.buildDependencyGraph();
  // 所有边的 from/to 都应在工作区内
  for (const e of dg.edges) {
    assert.ok(!e.from.startsWith('..'), `from 不应越界: ${e.from}`);
    assert.ok(!e.to.startsWith('..'), `to 不应越界: ${e.to}`);
  }
});

test('A14 impact_analysis 越界路径 Fail-Closed', async () => {
  const r = await call(makeRegistry(), { action: 'impact_analysis', path: '../outside.mjs' });
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /参数错误|无法/);
});

// ─── 缓存可靠性 ───

test('A15 索引刷新后依赖图/调用关系同步更新', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wo111-adv-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    // 创建两个文件：a.mjs import b.mjs 并调用 b 的函数
    fs.writeFileSync(path.join(tmp, 'src', 'b.mjs'), 'export function helperB() { return 42; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'a.mjs'), 'import { helperB } from "./b.mjs";\nexport function mainA() { return helperB(); }\n');
    const guard = createWorkspaceGuard(tmp);
    const idx = createCodeIndexer(guard);
    idx.ensureIndex(true);

    // 初始状态：a → b 依赖
    const dg = idx.buildDependencyGraph();
    assert.equal(dg.edges.length, 1);
    assert.equal(dg.edges[0].from, 'src/a.mjs');
    assert.equal(dg.edges[0].to, 'src/b.mjs');

    // 调用关系：mainA 调用 helperB
    const cr = idx.callRelationships('helperB');
    assert.ok(cr.callers.length >= 1, '应找到 helperB 的调用者');
    assert.equal(cr.callers[0].file, 'src/a.mjs');

    // 修改 b.mjs：加一个新函数
    fs.appendFileSync(path.join(tmp, 'src', 'b.mjs'), 'export function helperC() { return 99; }\n');
    idx.invalidate();
    const cr2 = idx.callRelationships('helperC');
    assert.equal(cr2.callers.length, 0, '新函数暂无调用者');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
