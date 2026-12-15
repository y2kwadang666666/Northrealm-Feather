// Tests for unit.evidence-attribution.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runTask, resumeTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const writeCmd = (content) => (process.platform === 'win32'
  ? `echo ${content}> src\\app.js`
  : `printf '%s\\n' '${content}' > src/app.js`);
const removeCmd = () => (process.platform === 'win32' ? 'del /q src\\app.js' : 'rm src/app.js');

function setup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// NOT_IMPLEMENTED\n');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  registry.setDataDir(path.join(ws, 'data'));
  registerFsTools(registry, guard);
  registerTerminalTools(registry);
  return { ws, guard, registry };
}

const model = (srv) => ({
  baseURL: srv.baseURL, model: 'm', contextWindow: 16384,
  maxOutputTokens: 4096, provider: 'ollama',
});

async function run(script, { goal = '实现 src/app.js 的功能', cfg = {}, ctx = null, onStep = null } = {}) {
  const c = ctx || setup();
  const srv = await startMockModel(script);
  const store = createSessionStore(path.join(c.ws, 'data'));
  const session = store.create({ workspace: c.ws, model: model(srv) });
  const events = [];
  const task = await runTask({
    session, goal, registry: c.registry,
    config: {
      maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 40000,
      workspace: c.guard, dataDir: path.join(c.ws, 'data'), ...cfg,
    },
    onEvent: (e) => { events.push(e); onStep?.(e, session); },
  });
  await srv.close();
  return { task, events, session, ctx: c };
}

const appSrc = (c) => fs.readFileSync(path.join(c.ws, 'src', 'app.js'), 'utf8');


test('E1: 上一个任务写过文件，本任务只输出文本 → 不得判完成', async () => {
  const ctx = setup();
  const first = await run(
    [{ toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 1;\n' } }] },
      { text: '首轮实现完成' }, { text: 'done' }, { text: 'done' }],
    { ctx, goal: '实现 src/app.js 的导出' },
  );
  assert.equal(first.task.state, 'COMPLETED', '首轮应真完成');
  assert.match(appSrc(ctx), /export const a = 1/, '首轮产物应落盘');

  const srv = await startMockModel([
    { text: '已经实现了，无需改动。' }, { text: 'done' }, { text: 'done' },
  ]);
  const session2 = createSessionStore(path.join(ctx.ws, 'data')).create({ workspace: ctx.ws, model: model(srv) });
  const events2 = [];
  const second = await runTask({
    session: session2, goal: '实现 src/app.js 的第二个函数', registry: ctx.registry,
    config: {
      maxSteps: 4, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 40000,
      workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'),
    },
    onEvent: (e) => events2.push(e),
  });
  await srv.close();
  assert.equal(second.state, 'FAILED',
    '本轮没有任何可归因产物，不得借用上一轮的写入判完成');
});


test('E2: 整改阶段未修改也未反驳 → 允许结束，但不得声称代码已变', async () => {
  const ctx = setup();
  const { task } = await run(
    [{ text: '我已仔细复核，原先的实现是正确的。' }, { text: 'done' }, { text: 'done' }],
    { ctx, goal: '按审核意见整改 src/app.js', cfg: { revision: true } },
  );
  assert.equal(task.state, 'COMPLETED', '整改阶段的产出可以是反驳文本，不要求写文件');
  assert.match(appSrc(ctx), /NOT_IMPLEMENTED/, '没有写入时源码必须保持原样，不得伪造成已改动');
});


test('E3: 同一 ID 被不同工具复用 → 该 ID 不计入成功证据', async () => {
  const ctx = setup();
  const { task } = await run([
    { toolCalls: [{ id: 'dup', name: 'execute_command', arguments: { command: writeCmd('export const a = 2;') } }] },
    { toolCalls: [{ id: 'dup', name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 3;\n' } }] },
    { text: 'implemented' }, { text: 'done' },
  ], { ctx });
  assert.equal(task.state, 'FAILED',
    '同一 ID 指向两个不同工具时无法配对，不得作为成功证据');
});

test('E4: 同一 ID 产生两条结果 → 冲突，不计入成功证据', async () => {
  const ctx = setup();
  const { task } = await run([
    { toolCalls: [{ id: 'dup', name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 4;\n' } }] },
    { toolCalls: [{ id: 'dup', name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 5;\n' } }] },
    { text: 'implemented' }, { text: 'done' },
  ], { ctx });
  assert.equal(task.state, 'FAILED', '一条 ID 两条结果无法确定哪条对应本轮，按冲突处理');
});


test('E5: 用户插话后原施工证据仍归属当前任务', async () => {
  const ctx = setup();
  let injected = false;
  const { task } = await run([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 6;\n' } }] },
    { text: 'implemented' }, { text: 'done' },
  ], {
    ctx,
    onStep: (e, session) => {
      if (!injected && e.type === 'tool.result') {
        injected = true;
        session.messages.push({ role: 'user', content: '补充要求：保持简洁。', _source: 'session-inject', taskId: e.data?.taskId });
      }
    },
  });
  assert.equal(injected, true, '插话必须真实发生');
  assert.equal(task.state, 'COMPLETED', '用户插话不得让本任务的写入证据失效');
});


test('E6: 恢复原任务后合法证据仍归属该任务', async () => {
  const ctx = setup();
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a = 7;\n' } }] },
    { text: '继续核对。' },
    { text: '已实现完毕。' },
  ]);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({ workspace: ctx.ws, model: model(srv) });
  const cfg = {
    maxSteps: 4, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 40000,
    workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'),
  };
  const t1 = await runTask({ session, goal: '实现 src/app.js 的功能', registry: ctx.registry, config: cfg });
  t1.state = 'INTERRUPTED';
  t1.stopReason = 'simulated-crash';
  const t2 = await resumeTask({ session, task: t1, registry: ctx.registry, config: cfg });
  await srv.close();
  assert.equal(t2.id, t1.id, '恢复必须沿用原任务身份');
  assert.equal(t2.state, 'COMPLETED', '恢复后同一任务的写入证据应继续有效');
  assert.match(appSrc(ctx), /export const a = 7/, '产物必须是首轮那次真实写入');
});


test('E7: 外部程序改了文件，Agent 只跑查询命令 → 不得判完成', async () => {
  const ctx = setup();
  fs.writeFileSync(path.join(ctx.ws, 'src', 'app.js'), 'export const external = true;\n');
  const { task } = await run([
    { toolCalls: [{ name: 'execute_command', arguments: { command: 'echo probe', shell: SHELL } }] },
    { text: '已实现完毕。' }, { text: 'done' }, { text: 'done' },
  ], { ctx });
  assert.equal(task.state, 'FAILED',
    '工作区有变化但与本条命令无关，不得升级为工程完成证明');
});


test('E8: 终端脚本真实生成文件 → 判完成', async () => {
  const ctx = setup();
  const { task } = await run([
    { toolCalls: [{ name: 'execute_command', arguments: { command: writeCmd('export const generated = 1;') } }] },
    { text: '已通过脚本生成实现。' }, { text: 'done' },
  ], { ctx });
  assert.equal(task.state, 'COMPLETED', '脚本产出真实文件应可作为施工证据');
  assert.match(appSrc(ctx), /generated = 1/);
});


test('E9: 删除文件改变工作区 → 判完成（合法删除任务）', async () => {
  const ctx = setup();
  const { task } = await run([
    { toolCalls: [{ name: 'delete_file', arguments: { path: 'src/app.js' } }] },
    { text: '已删除旧文件。' }, { text: 'done' },
  ], { ctx, goal: '修改项目结构：删除 src/app.js' });
  assert.equal(task.state, 'COMPLETED');
  assert.equal(fs.existsSync(path.join(ctx.ws, 'src', 'app.js')), false, '删除应真实发生');
});


test('E10: 普通问答无文件变化 → 正常完成', async () => {
  const ctx = setup();
  const before = appSrc(ctx);
  const { task } = await run(
    [{ text: 'ESM 使用 import/export，CJS 使用 require/module.exports。' }],
    { ctx, goal: '介绍一下 ESM 与 CJS 的区别' },
  );
  assert.equal(task.state, 'COMPLETED');
  assert.match(String(task.result), /ESM/);
  assert.equal(appSrc(ctx), before, '问答不应改动工作区');
});


test('E11: 只读检查任务（inspection）不要求写入证据', async () => {
  const ctx = setup();
  const { task } = await run(
    [{ toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] },
      { text: '检查结论：src/app.js 目前是空壳实现。' }],
    { ctx, goal: '检查 src/app.js 是否实现了功能', cfg: { taskIntent: 'inspection' } },
  );
  assert.equal(task.state, 'COMPLETED', '只读检查不应因没有写入而判失败');
});


test('E12: 整改阶段有证据反驳 → 正常结束且源码保持原样', async () => {
  const ctx = setup();
  const { task } = await run([
    { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.js' } }] },
    { text: '反驳：审核意见指向的导出已在 src/app.js 第 1 行存在，测得的失败来自旧构建缓存。' },
  ], { ctx, goal: '按审核意见整改 src/app.js', cfg: { revision: true } });
  assert.equal(task.state, 'COMPLETED');
  assert.match(appSrc(ctx), /NOT_IMPLEMENTED/);
  assert.match(String(task.result), /反驳/);
});


test('E13: 失败命令改变文件 + 后续只读命令成功 → 不得判完成', async () => {
  const ctx = setup();
  const failAndModify = process.platform === 'win32'
    ? `echo FAILMARK > src\\app.js & exit 1`
    : `sh -c 'echo FAILMARK > src/app.js; exit 1'`;
  const { task, events } = await run([
    { toolCalls: [{ name: 'execute_command', arguments: { command: failAndModify } }] },
    { toolCalls: [{ name: 'execute_command', arguments: { command: 'echo ok', shell: SHELL } }] },
    { text: '已实现完毕。' }, { text: 'done' }, { text: 'done' },
  ], { ctx });
  assert.match(appSrc(ctx), /FAILMARK/, '失败命令应真实改变了文件内容');
  const failedEvents = events.filter(e => e.type === 'command.attribution' && e.data?.failedWithChanges);
  assert.ok(failedEvents.length >= 1, '失败命令的文件变化应被标记为 failedWithChanges');
  assert.equal(task.state, 'FAILED',
    '失败命令产生的文件变化不得与后续只读命令的成功组合为工程完成证据');
});


test('E14: 成功命令真实改变工作区 → 判完成（P03.2 正例）', async () => {
  const ctx = setup();
  const { task, events } = await run([
    { toolCalls: [{ name: 'execute_command', arguments: { command: writeCmd('export const p03 = 1;') } }] },
    { text: '已通过脚本生成实现。' }, { text: 'done' },
  ], { ctx });
  const prodEvents = events.filter(e => e.type === 'command.attribution' && e.data?.productive);
  assert.ok(prodEvents.length >= 1, '成功命令改变工作区应标记 productive=true');
  assert.equal(task.state, 'COMPLETED', '成功命令的真实文件变化应作为工程完成证据');
  assert.match(appSrc(ctx), /p03 = 1/);
});
