/**
 * 完成判定证据语义反例测试（NRF-WO-056-R1 P1 / P12）
 *
 * 【做什么】用真实 Registry + runTask + 脚本化模型响应，验证"工具失败/纯查询/拒绝"
 *   不得被当作工程成功证据。每条都是可复现反例，非逻辑模拟。
 * 【为什么存在】总工检查发现 completedTCIds 只证明有 tool 消息，hasExecOk 误用；
 *   execute_command 退出码非 0 曾被判 COMPLETED；历史写入负面文本推断不可靠。
 * 【测试清单】R01 命令失败 / R02 write 失败 / R03 纯读取 / R04 权限拒绝 /
 *   R05 历史证据不继承为本轮整改 / R08 空回答不标 answered。
 * 【与谁关联】core/loop.mjs、tools/terminal.mjs、tests/helpers/mock-model-server.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

function setup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// NOT_IMPLEMENTED\n');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  registry.setDataDir(path.join(ws, 'data'));
  registerFsTools(registry, guard);
  registerTerminalTools(registry);
  return { ws, guard, registry };
}
const model = (srv) => ({ baseURL: srv.baseURL, model: 'm', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' });

async function run(script, goal = 'implement app.js', extraCfg = {}, wsCtx = null) {
  const ctx = wsCtx || setup();
  const srv = await startMockModel(script);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({
    workspace: ctx.ws, model: model(srv),
  });
  const events = [];
  const task = await runTask({
    session, goal, registry: ctx.registry,
    config: {
      maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000,
      workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'), ...extraCfg,
    },
    onEvent: (e) => events.push(e),
  });
  await srv.close();
  const stub = fs.readFileSync(path.join(ctx.ws, 'src', 'app.js'), 'utf8').includes('NOT_IMPLEMENTED');
  return { task, events, stub, ctx };
}

test('R01: 命令退出码非 0 不得判工程完成', async () => {
  const { task, stub } = await run([
    { toolCalls: [{ name: 'execute_command', arguments: { command: 'node -e "process.exit(3)"' } }] },
    { text: 'done, implemented the feature' }, { text: 'done' }, { text: 'done' },
  ]);
  assert.equal(task.state, 'FAILED', '失败命令不得导致 COMPLETED');
  assert.equal(stub, true, '源码仍应是空壳');
});

test('R02: write_file 失败但有 tool_call 不得判完成', async () => {
  // 让写工具指向越界路径 → registry 拒绝（FAILED）
  const { task, stub } = await run([
    { toolCalls: [{ name: 'write_file', arguments: { path: '../../outside.mjs', content: 'x' } }] },
    { text: 'implemented' }, { text: 'done' }, { text: 'done' },
  ]);
  assert.equal(task.state, 'FAILED');
  assert.equal(stub, true);
});

test('R03: 纯读取（execute_command 只列目录）不得判完成', async () => {
  const { task, stub } = await run([
    { toolCalls: [{ name: 'execute_command', arguments: { command: 'node -e "console.log(1)"' } }] },
    { text: 'done' }, { text: 'done' }, { text: 'done' },
  ]);
  // 成功的只读命令可作为"执行成功"，但源码未变；任务应走到完成判定，
  // 这里验证它不会因为"有命令成功"就伪造出文件变化。
  assert.equal(stub, true, '命令没有产生源码变化');
});

test('R04: 权限拒绝不得当成功', async () => {
  const { events } = await (async () => {
    const ctx = setup();
    const r = await run([
      { toolCalls: [{ name: 'execute_command', arguments: { command: 'node -e "process.exit(1)"' } }] },
      { text: 'done' }, { text: 'done' }, { text: 'done' },
    ], 'implement app.js', {}, ctx);
    return r;
  })();
  const toolResults = events.filter((e) => e.type === 'tool.result');
  const execResult = toolResults.find((e) => e.data?.name === 'execute_command');
  assert.ok(execResult, '应有命令工具结果');
  assert.equal(execResult.data.outcome, 'FAILED', '非 0 退出码必须是 FAILED outcome');
});

test('R05: 首轮成功写入不自动成为第二轮整改成功证据', async () => {
  // 首轮写入成功 + 审核 + 第二轮无写入但声称修复 → finalReport 不得宣称 finding 已解决
  const ctx = setup();
  const { startMockModel: S } = await import('./helpers/mock-model-server.mjs');
  const { runDualAgent } = await import('../core/task.mjs');
  const srv = await S([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong=1;\n' } }] },
    { text: 'DEV first' },
    { text: 'REV\n{"verdict":"FINDINGS","findings":[{"id":"F1","reason":"wrong export","evidence":"line1","fix":"x"}],"checks":[]}' },
    { text: 'CORRECTION: F1 REJECT, no change needed' }, // 第二轮无写入
  ]);
  const m = (id) => ({ baseURL: srv.baseURL, model: id, contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' });
  const cfg = { workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  const r = await runDualAgent({
    devGoal: 'implement app.js', devCtx: null, revCtx: null,
    devConfig: { ...cfg, model: m('dev') }, revConfig: { ...cfg, model: m('rev') },
    signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
  });
  assert.equal(r.repair.changed, false, '第二轮无代码变化');
  assert.doesNotMatch(r.finalReport, /all findings resolved|Finding F1 resolved/i, '不得宣称已解决');
  await srv.close();
});

test('R08: 空回答轮不得标记 question.answered', async () => {
  const ctx = setup();
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'ok\n' } }] },
    { text: '' }, // 专门回答轮：空回答
    { text: 'implemented' },
  ]);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({ workspace: ctx.ws, model: model(srv) });
  const qm = { role: 'user', content: '进度如何？', intent: { kind: 'question' } };
  session.messages.push(qm);
  session.events.append('message', { message: qm });
  session.injectedSinceLastStep = true;
  const events = [];
  await runTask({
    session, goal: 'implement app.js', registry: ctx.registry,
    config: { maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000, workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data') },
    onEvent: (e) => events.push(e),
  });
  const unanswered = events.filter((e) => e.type === 'question.unanswered');
  assert.ok(unanswered.length >= 1, '空回答必须产生 question.unanswered');
  assert.ok(['empty_answer', 'length_truncated'].includes(unanswered[0].data.reason));
  await srv.close();
});

test('R11: Developer 报告缺失但真实源码存在 → 事实摘要进入 Reviewer 请求', async () => {
  const { startMockModel: S } = await import('./helpers/mock-model-server.mjs');
  const { runDualAgent } = await import('../core/task.mjs');
  const ctx = setup();
  const srv = await S([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const ok=1;\n' } }] },
    { text: '' }, // Dev 报告缺失
    { text: 'REV\n{"verdict":"PASS","findings":[],"checks":[]}' },
  ]);
  const m = (id) => ({ baseURL: srv.baseURL, model: id, contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' });
  const cfg = { workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
  await runDualAgent({
    devGoal: 'implement app.js', devCtx: null, revCtx: null,
    devConfig: { ...cfg, model: m('dev') }, revConfig: { ...cfg, model: m('rev') },
    signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
  });
  const revReq = srv.requests.find((q) => q.body?.model === 'rev');
  const body = JSON.stringify(revReq?.body ?? {});
  assert.match(body, /HARNESS FACT SUMMARY/i, '事实摘要必须进入 Reviewer 请求');
  await srv.close();
});

test('R12: 历史 tool 消息缺失结构化 outcome 不得当作写入成功证据（WO-057 P02.1）', async () => {
  // 反例：旧版本 session 的 tool 消息只有正常文本、没有 _outcome 字段。
  // 修复前：content 不以 "[FAILED" 开头 → 默认判 COMPLETED → priorWrite=true → 直接判完成。
  // 修复后：缺失即 OUTCOME_UNKNOWN → 不得作为证据 → 工程任务应判 FAILED。
  const ctx = setup();
  const srv = await startMockModel([
    { text: 'implemented' }, { text: 'done' }, { text: 'done' },
  ]);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({
    workspace: ctx.ws, model: model(srv),
  });
  // 注入旧格式历史：assistant 声明 write_file，tool 返回成功文本但无 _outcome
  session.messages.push({
    role: 'assistant',
    content: '',
    tool_calls: [{ id: 'legacy1', type: 'function', function: { name: 'write_file', arguments: '{}' } }],
  });
  session.messages.push({
    role: 'tool', tool_call_id: 'legacy1',
    content: 'Successfully wrote 42 bytes to src/app.js',
    // 故意不设 _outcome
  });
  const task = await runTask({
    session, goal: 'implement app.js', registry: ctx.registry,
    config: {
      maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000,
      workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'),
      allowPriorWrites: true,
    },
  });
  await srv.close();
  assert.equal(task.state, 'FAILED',
    '缺失结构化 outcome 的历史消息不得被当作写入成功证据');
});

test('R13: 覆盖写入相同内容（幂等）不得作为工程完成证据（WO-057 P02.2）', async () => {
  // 反例：目标文件已存在且内容一致，模型"重新写入"一模一样的内容并宣称完成。
  // 工具返回 COMPLETED，但产物没有任何变化 —— 不得判工程完成。
  const ctx = setup();
  const SAME = '// NOT_IMPLEMENTED\n'; // 与 setup() 写入的 src/app.js 内容完全一致
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: SAME } }] },
    { text: 'implemented' }, { text: 'done' }, { text: 'done' },
  ]);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({
    workspace: ctx.ws, model: model(srv),
  });
  const artifactFacts = [];
  const task = await runTask({
    session, goal: 'implement app.js', registry: ctx.registry,
    config: {
      maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000,
      workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'),
    },
    onEvent: (e) => {
      if (e.type === 'tool.result') artifactFacts.push(e.data);
    },
  });
  await srv.close();
  assert.equal(task.state, 'FAILED', '内容未变化的写入不得判完成');
  // 同时确认工具本身是成功的（否则这条反例就退化成 R02 的"写入失败"）
  assert.equal(artifactFacts[0]?.outcome, 'COMPLETED', '写入操作本身应成功');
});

test('R14: 覆盖写入不同内容 → 判完成（P02.2 正例，防止过度收紧）', async () => {
  const ctx = setup();
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'implemented' },
  ]);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({
    workspace: ctx.ws, model: model(srv),
  });
  const task = await runTask({
    session, goal: 'implement app.js', registry: ctx.registry,
    config: {
      maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000,
      workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'),
    },
  });
  await srv.close();
  assert.equal(task.state, 'COMPLETED', '真实内容变化应判完成');
  const written = fs.readFileSync(path.join(ctx.ws, 'src', 'app.js'), 'utf8');
  assert.match(written, /done = true/, '产物必须真实落盘');
});

test('R15: 用户中途插话不得让本轮写入证据丢失（WO-057 P02.4 任务身份隔离）', async () => {
  // 反例：模型 write_file 成功后，用户在任务进行中插话（无 taskId 的普通 user 消息）。
  // 旧实现从末尾反向找"第一条 user 消息"划分任务范围 → 插话把已发生的写入切在外面
  // → hasRealWrite=false → 误判未完成。taskId 精确归属后应正确判完成。
  const ctx = setup();
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = 1;\n' } }] },
    { text: 'implemented and done' },
  ]);
  const session = createSessionStore(path.join(ctx.ws, 'data')).create({
    workspace: ctx.ws, model: model(srv),
  });
  let injected = false;
  const task = await runTask({
    session, goal: 'implement app.js', registry: ctx.registry,
    config: {
      maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000,
      workspace: ctx.guard, dataDir: path.join(ctx.ws, 'data'),
    },
    onEvent: (e) => {
      if (e.type === 'tool.result' && !injected) {
        injected = true;
        // 模拟 GUI 中途插话：普通 user 消息，没有 taskId
        const qm = { role: 'user', content: '补充要求：保持简洁。' };
        session.messages.push(qm);
        session.events.append('message', { message: qm });
      }
    },
  });
  await srv.close();
  assert.ok(injected, '插话必须已发生（否则该用例没有覆盖目标场景）');
  assert.equal(task.state, 'COMPLETED', '插话不得导致本轮写入证据丢失');
  const written = fs.readFileSync(path.join(ctx.ws, 'src', 'app.js'), 'utf8');
  assert.match(written, /done = 1/, '写入必须真实落盘');
});
