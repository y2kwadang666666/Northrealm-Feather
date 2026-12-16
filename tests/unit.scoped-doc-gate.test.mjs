/**
 * 【做什么】RELEASE-095 P02 目录级 AGENTS.md 写入前门禁定向测试。
 * 【覆盖】工作令 P02.4 五项最小验收：
 *   1) 首次直接 edit_file 前获得目标目录规范（写入暂缓 + 规范随配对 tool result 返回）；
 *   2) batch_edit 正确发现多个目录的规范（files[] 多 scope）；
 *   3) 规范修改后使用新内容（同任务内 hash 失效）；
 *   4) 规范删除后不再作为当前有效要求（hash 清空，旧规范不再拦截）；
 *   5) 不破坏正常工具调用及模型 API 协议（tool.call/tool.result 配对完整、任务正常收尾）。
 *   另含 extractWriteTargetPaths / scopedDocsFingerprint 纯函数单测。
 * 【为何 D 级】上述验收必须走真实 runTask → Registry → fs 工具 → Session 链路，
 *   只测纯函数无法证明"写入前告知"。
 * 【边界】只操作临时目录；脚本模型确定性响应，不依赖真实模型随机行为。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { extractWriteTargetPaths, scopedDocsFingerprint } from '../runtime/project-doc.mjs';

// ---------- 纯函数单测 ----------
describe('extractWriteTargetPaths', () => {
  test('U01: 单 path', () => {
    assert.deepEqual(extractWriteTargetPaths({ path: 'a/b.js' }), ['a/b.js']);
  });
  test('U02: batch_edit files[] 多路径 + 去重 + 保序', () => {
    const args = { files: [{ path: 'frontend/a.js' }, { path: 'backend/b.js' }, { path: 'frontend/a.js' }] };
    assert.deepEqual(extractWriteTargetPaths(args), ['frontend/a.js', 'backend/b.js']);
  });
  test('U03: path + file + files[] 合并，忽略非字符串', () => {
    const args = { path: 'x.js', file: 42, files: [{ path: 'y.js' }, {}, { path: null }] };
    assert.deepEqual(extractWriteTargetPaths(args), ['x.js', 'y.js']);
  });
  test('U04: 空参数 → 空数组', () => {
    assert.deepEqual(extractWriteTargetPaths(null), []);
    assert.deepEqual(extractWriteTargetPaths({}), []);
  });
});

describe('scopedDocsFingerprint', () => {
  test('H01: 空数组 → 空字符串', () => {
    assert.equal(scopedDocsFingerprint([]), '');
  });
  test('H02: 内容相同（顺序不同）→ 相同指纹', () => {
    const a = [{ source: 'a/AGENTS.md', text: 'A' }, { source: 'b/AGENTS.md', text: 'B' }];
    const b = [a[1], a[0]];
    assert.equal(scopedDocsFingerprint(a), scopedDocsFingerprint(b));
  });
  test('H03: 内容变化 → 指纹变化（失效判据）', () => {
    const v1 = [{ source: 'a/AGENTS.md', text: 'indent=2' }];
    const v2 = [{ source: 'a/AGENTS.md', text: 'indent=4' }];
    assert.notEqual(scopedDocsFingerprint(v1), scopedDocsFingerprint(v2));
  });
});

// ---------- D 级真实 Loop 测试 ----------
function setup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ws-'));
  const dataParent = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-data-'));
  fs.mkdirSync(path.join(ws, 'frontend'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'backend'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Root\n- root rule\n');
  fs.writeFileSync(path.join(ws, 'frontend', 'AGENTS.md'), '# Frontend\n- FRONTEND_MARKER v1\n');
  fs.writeFileSync(path.join(ws, 'backend', 'AGENTS.md'), '# Backend\n- BACKEND_MARKER\n');
  fs.writeFileSync(path.join(ws, 'frontend', 'app.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(ws, 'backend', 'db.js'), 'const b = 1;\n');
  return { ws, dataDir: path.join(dataParent, 'data') };
}

async function runGate({ ws, dataDir, script, goal = '修改文件' }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const guard = createWorkspaceGuard(ws);
  const reg = createToolRegistry({ maxOutputChars: 6000, artifactDir: path.join(dataDir, 'artifacts') });
  registerFsTools(reg, guard);
  const mock = await startMockModel(script);
  const store = createSessionStore(dataDir);
  const session = store.create({ workspace: ws, model: { baseURL: mock.baseURL, model: 'm', contextWindow: 16384, maxOutputTokens: 256 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const config = {
    maxSteps: 8, temperature: 0, maxOutputTokens: 256, contextWindow: 16384, timeoutMs: 12000,
    workspace: guard, model: { baseURL: mock.baseURL, model: 'm' }, dataDir,
  };
  const events = [];
  let task;
  try {
    task = await runTask({ session, goal, registry: reg, config, onEvent: (e) => events.push(e) });
  } finally {
    await mock.close();
  }
  return { task, events };
}

test('G01 首次直接 edit_file：写入暂缓，规范随配对 tool result 返回，磁盘不变', async () => {
  const { ws, dataDir } = setup();
  const target = path.join(ws, 'frontend', 'app.js');
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'frontend/app.js', find: 'const a = 1;', replace: 'const a = 2;' } }] },
    { text: 'done' },
  ];
  const { task, events } = await runGate({ ws, dataDir, script });

  assert.equal(fs.readFileSync(target, 'utf8'), 'const a = 1;\n', '首次写入应被门禁暂缓，文件不变');
  const gateResult = events.find((e) => e.type === 'tool.result' && e.data?.error?.code === 'SCOPED_DOCS_FIRST');
  assert.ok(gateResult, '应返回 SCOPED_DOCS_FIRST 配对 tool result');
  assert.match(gateResult.data.content, /FRONTEND_MARKER/, '门禁结果应含目标目录规范内容');
  assert.match(gateResult.data.content, /scope: frontend/, '门禁结果应标注作用域');
  assert.ok(events.some((e) => e.type === 'context.scoped-docs' && e.data?.gate === 'pre-write'), '应发 pre-write 门禁事件');
});

test('G01b 门禁后重新发起写入：同目录 hash 已获知 → 放行，真实写入成功', async () => {
  const { ws, dataDir } = setup();
  const target = path.join(ws, 'frontend', 'app.js');
  const edit = { name: 'edit_file', arguments: { path: 'frontend/app.js', find: 'const a = 1;', replace: 'const a = 2;' } };
  const script = [
    { toolCalls: [edit] },  // 第一次：门禁暂缓
    { toolCalls: [edit] },  // 第二次：已获知规范 → 放行
    { text: 'done' },
  ];
  const { task, events } = await runGate({ ws, dataDir, script });
  assert.equal(fs.readFileSync(target, 'utf8'), 'const a = 2;\n', '第二次写入应成功');
  assert.equal(events.filter((e) => e.type === 'tool.result' && e.data?.error?.code === 'SCOPED_DOCS_FIRST').length, 1, '只应门禁一次');
});

test('G02 batch_edit 多目录：一次发现 frontend + backend 两个 scope', async () => {
  const { ws, dataDir } = setup();
  const f = path.join(ws, 'frontend', 'app.js');
  const b = path.join(ws, 'backend', 'db.js');
  const script = [
    { toolCalls: [{ name: 'batch_edit', arguments: { files: [
      { path: 'frontend/app.js', edits: [{ find: 'const a = 1;', replace: 'const a = 9;' }] },
      { path: 'backend/db.js', edits: [{ find: 'const b = 1;', replace: 'const b = 9;' }] },
    ] } }] },
    { text: 'done' },
  ];
  const { events } = await runGate({ ws, dataDir, script });
  assert.equal(fs.readFileSync(f, 'utf8'), 'const a = 1;\n', 'frontend 文件应被暂缓');
  assert.equal(fs.readFileSync(b, 'utf8'), 'const b = 1;\n', 'backend 文件应被暂缓');
  const gate = events.find((e) => e.type === 'context.scoped-docs' && e.data?.gate === 'pre-write');
  assert.ok(gate, '应有门禁事件');
  assert(gate.data.scopes.includes('frontend') && gate.data.scopes.includes('backend'), '应同时发现两个目录 scope');
});

test('G03 规范修改后使用新内容：同任务内 AGENTS.md 变更 → 旧 hash 失效，注入新内容', async () => {
  const { ws, dataDir } = setup();
  const agents = path.join(ws, 'frontend', 'AGENTS.md');
  const target = path.join(ws, 'frontend', 'app.js');
  const script = (i) => {
    if (i === 0) return { toolCalls: [{ name: 'read_file', arguments: { path: 'frontend/app.js' } }] };
    if (i === 1) {
      // 在两次请求之间把 AGENTS.md 改成 v2（模拟规范更新）
      fs.writeFileSync(agents, '# Frontend\n- FRONTEND_MARKER v2 UPDATED\n');
      return { toolCalls: [{ name: 'edit_file', arguments: { path: 'frontend/app.js', find: 'const a = 1;', replace: 'const a = 3;' } }] };
    }
    return { text: 'done' };
  };
  const { events } = await runGate({ ws, dataDir, script });
  const gateResult = events.find((e) => e.type === 'tool.result' && e.data?.error?.code === 'SCOPED_DOCS_FIRST' && /UPDATED/.test(e.data.content));
  assert.ok(gateResult, '规范变更后应再次门禁并注入 v2 新内容');
  assert(!/v1/.test(gateResult.data.content), '不应注入旧版本内容');
});

test('G04 规范删除后不再作为当前有效要求：删除 AGENTS.md → 旧规范不再拦截写入', async () => {
  const { ws, dataDir } = setup();
  const agents = path.join(ws, 'frontend', 'AGENTS.md');
  const target = path.join(ws, 'frontend', 'app.js');
  const script = (i) => {
    if (i === 0) return { toolCalls: [{ name: 'read_file', arguments: { path: 'frontend/app.js' } }] };
    if (i === 1) {
      fs.rmSync(agents); // 删除目录规范
      return { toolCalls: [{ name: 'edit_file', arguments: { path: 'frontend/app.js', find: 'const a = 1;', replace: 'const a = 4;' } }] };
    }
    return { text: 'done' };
  };
  const { events } = await runGate({ ws, dataDir, script });
  assert.equal(fs.readFileSync(target, 'utf8'), 'const a = 4;\n', '规范删除后写入应放行（旧规范不再作为有效要求）');
  const gatesAfterDelete = events.filter((e) => e.type === 'tool.result' && e.data?.error?.code === 'SCOPED_DOCS_FIRST');
  assert.equal(gatesAfterDelete.length, 0, '删除不应触发旧规范的门禁拦截');
});

test('G06 普通项目无 AGENTS.md：首次写入直接成功，无门禁（保持正常行为）', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-plain-'));
  const dataParent = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-plain-data-'));
  const dataDir = path.join(dataParent, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  const target = path.join(ws, 'src', 'a.txt');
  fs.writeFileSync(target, 'hello');
  const guard = createWorkspaceGuard(ws);
  const reg = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(dataDir, 'a') });
  registerFsTools(reg, guard);
  const mock = await startMockModel([
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/a.txt', find: 'hello', replace: 'world' } }] },
    { text: 'done' },
  ]);
  const store = createSessionStore(dataDir);
  const session = store.create({ workspace: ws, model: { baseURL: mock.baseURL, model: 'm', contextWindow: 16384, maxOutputTokens: 256 } });
  session.artifactDir = store.artifactDirOf(session.id);
  const config = { maxSteps: 6, temperature: 0, maxOutputTokens: 256, contextWindow: 16384, timeoutMs: 10000, workspace: guard, model: { baseURL: mock.baseURL, model: 'm' }, dataDir };
  const events = [];
  try {
    await runTask({ session, goal: '修改文件', registry: reg, config, onEvent: (e) => events.push(e) });
  } finally {
    await mock.close();
  }
  assert.equal(fs.readFileSync(target, 'utf8'), 'world', '无 AGENTS.md 的普通项目首次写入应直接成功');
  assert.equal(events.filter((e) => e.data?.error?.code === 'SCOPED_DOCS_FIRST').length, 0, '不应有误触发的门禁');
});

test('G05 协议完整：每个 tool.call 都有配对 tool.result，任务正常收尾', async () => {
  const { ws, dataDir } = setup();
  const script = [
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'frontend/app.js', find: 'const a = 1;', replace: 'const a = 2;' } }] },
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'frontend/app.js', find: 'const a = 1;', replace: 'const a = 2;' } }] },
    { text: 'done' },
  ];
  const { task, events } = await runGate({ ws, dataDir, script });
  const calls = events.filter((e) => e.type === 'tool.call');
  const results = events.filter((e) => e.type === 'tool.result');
  assert.equal(results.length, calls.length, 'tool.result 数量必须等于 tool.call 数量');
  const resultIds = new Set(results.map((e) => e.data?.id));
  for (const c of calls) assert(resultIds.has(c.data?.id), `tool.call ${c.data?.id} 必须配对 result`);
  assert.equal(task.state, 'COMPLETED', '任务应正常完成，协议未被拆散');
});
