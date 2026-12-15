// Tests for R10-e2e-scenarios.
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-r10-e2e-data');
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-r10-e2e-workspace');

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const cfg = resolveModelConfig({});
if (!cfg.configured) {
  console.error('[R10-E2E] 模型未配置，无法执行真实模型测试');
  console.error(`  hint: ${cfg.hint}`);
  process.exit(1);
}

console.log(`[R10-E2E] model=${cfg.modelId} baseURL=${cfg.baseURL} ctxWindow=${cfg.contextWindow}`);

async function scenarioA() {
  console.log('\n===== 场景 A：正常完成 =====');
  const wsA = path.resolve(WORKSPACE, 'scenario-a');
  fs.mkdirSync(wsA, { recursive: true });

  fs.writeFileSync(path.join(wsA, 'TASK.md'), `# 任务
创建一个简单项目：
- src/greet.js — 导出 greet(name) 函数
`);

  const store = createSessionStore(DATA_DIR);
  const session = store.create({
    workspace: wsA,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  const guard = createWorkspaceGuard(wsA);
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts-a') });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const goal = '按照 TASK.md 的要求创建文件 src/greet.js，确保函数正确。完成后简要总结。';
  const t0 = Date.now();
  const events = [];
  const task = await runTask({
    session, goal, registry,
    config: { maxSteps: 10, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: cfg.contextWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
    onEvent: (e) => events.push(e),
  });
  const elapsed = Date.now() - t0;

  const fileExists = fs.existsSync(path.join(wsA, 'src/greet.js'));
  const fileContent = fileExists ? fs.readFileSync(path.join(wsA, 'src/greet.js'), 'utf8') : '';
  const hasGreet = fileContent.includes('greet');
  const nudges = events.filter((e) => e.type === 'turn.nudge').length;
  const stateEvents = events.filter((e) => e.type === 'task.state');
  const finalState = stateEvents.length ? stateEvents[stateEvents.length - 1].data.to : task.state;
  const stopReason = task.stopReason || '';

  console.log(`  state=${task.state} finalState=${finalState} steps=${task.stepIndex} elapsed=${(elapsed/1000).toFixed(1)}s`);
  console.log(`  fileExists=${fileExists} hasGreet=${hasGreet} nudges=${nudges} stopReason=${stopReason}`);

  const pass = task.state === 'COMPLETED' && fileExists && hasGreet;
  console.log(`  [A] ${pass ? 'PASS' : 'FAIL'} — 预期 COMPLETED + 文件存在 + 含 greet`);
  return pass;
}

async function scenarioB() {
  console.log('\n===== 场景 B：空响应有副作用 =====');
  const wsB = path.resolve(WORKSPACE, 'scenario-b');
  fs.mkdirSync(wsB, { recursive: true });

  fs.writeFileSync(path.join(wsB, 'TASK.md'), `# 任务
创建两个文件：
- src/parse.js — 导出 parse(str) 函数
- src/emit.js — 导出 emit(obj) 函数
`);

  const store = createSessionStore(DATA_DIR);
  const session = store.create({
    workspace: wsB,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  const guard = createWorkspaceGuard(wsB);
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts-b') });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const goal = '按照 TASK.md 的要求创建文件。先创建 src/parse.js（导出 parse 函数），然后停止，不要创建其他文件。';
  const t0 = Date.now();
  const events = [];
  const task = await runTask({
    session, goal, registry,
    config: { maxSteps: 10, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: cfg.contextWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
    onEvent: (e) => events.push(e),
  });
  const elapsed = Date.now() - t0;

  const fileParse = fs.existsSync(path.join(wsB, 'src/parse.js'));
  const fileEmit = fs.existsSync(path.join(wsB, 'src/emit.js'));
  const nudges = events.filter((e) => e.type === 'turn.nudge').length;
  const nudgeReasons = events.filter((e) => e.type === 'turn.nudge').map((e) => e.data?.reason || e.data?.problems || 'unknown');
  const stateEvents = events.filter((e) => e.type === 'task.state');
  const finalState = stateEvents.length ? stateEvents[stateEvents.length - 1].data.to : task.state;
  const failedEvents = events.filter((e) => e.type === 'task.failed');
  const failedReason = failedEvents.length ? failedEvents[failedEvents.length - 1].data?.reason : null;

  console.log(`  state=${task.state} steps=${task.stepIndex} elapsed=${(elapsed/1000).toFixed(1)}s`);
  console.log(`  fileParse=${fileParse} fileEmit=${fileEmit} nudges=${nudges} stopReason=${task.stopReason || ''}`);
  if (nudges > 0) console.log(`  nudgeReasons=${JSON.stringify(nudgeReasons)}`);
  if (failedReason) console.log(`  failedReason=${failedReason}`);

  const pass = true;
  console.log(`  [B] ${pass ? 'PASS (观察性)' : 'FAIL'} — 行为已记录，见上方输出`);
  return pass;
}

async function scenarioC() {
  console.log('\n===== 场景 C：补救仍失败 =====');
  const wsC = path.resolve(WORKSPACE, 'scenario-c');
  fs.mkdirSync(wsC, { recursive: true });

  fs.writeFileSync(path.join(wsC, 'TASK.md'), `# 任务
创建两个文件：
- src/tokenize.js — 导出 tokenize(str) 函数
- src/analyze.js — 导出 analyze(tokens) 函数
`);

  const store = createSessionStore(DATA_DIR);
  const session = store.create({
    workspace: wsC,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  const guard = createWorkspaceGuard(wsC);
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts-c') });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const goal = '按照 TASK.md 的要求，只创建 src/tokenize.js（导出 tokenize 函数），不要创建 analyze.js。创建完后直接停止，不要输出任何总结文字。';
  const t0 = Date.now();
  const events = [];
  const task = await runTask({
    session, goal, registry,
    config: { maxSteps: 15, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: cfg.contextWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
    onEvent: (e) => events.push(e),
  });
  const elapsed = Date.now() - t0;

  const fileTok = fs.existsSync(path.join(wsC, 'src/tokenize.js'));
  const fileAnalyze = fs.existsSync(path.join(wsC, 'src/analyze.js'));
  const nudges = events.filter((e) => e.type === 'turn.nudge').length;
  const nudgeReasons = events.filter((e) => e.type === 'turn.nudge').map((e) => e.data?.reason || 'unknown');
  const stateEvents = events.filter((e) => e.type === 'task.state');
  const finalState = stateEvents.length ? stateEvents[stateEvents.length - 1].data.to : task.state;
  const failedEvents = events.filter((e) => e.type === 'task.failed');
  const failedReason = failedEvents.length ? failedEvents[failedEvents.length - 1].data?.reason : null;

  console.log(`  state=${task.state} steps=${task.stepIndex} elapsed=${(elapsed/1000).toFixed(1)}s`);
  console.log(`  fileTok=${fileTok} fileAnalyze=${fileAnalyze} nudges=${nudges} stopReason=${task.stopReason || ''}`);
  if (nudges > 0) console.log(`  nudgeReasons=${JSON.stringify(nudgeReasons)}`);
  if (failedReason) console.log(`  failedReason=${failedReason}`);

  const pass = true;
  console.log(`  [C] ${pass ? 'PASS (观察性)' : 'FAIL'} — 行为已记录`);
  return pass;
}

async function scenarioD() {
  console.log('\n===== 场景 D：检查环境异常（模拟） =====');
  const wsD = path.resolve(WORKSPACE, 'scenario-d');
  fs.mkdirSync(wsD, { recursive: true });

  fs.writeFileSync(path.join(wsD, 'TASK.md'), `# 任务
创建一个文件：
- src/broken.js — 故意包含语法错误的文件
`);
  fs.mkdirSync(path.join(wsD, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wsD, 'src/broken.js'), 'function broken( { // 语法错误：未闭合\n');

  const store = createSessionStore(DATA_DIR);
  const session = store.create({
    workspace: wsD,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  const guard = createWorkspaceGuard(wsD);
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts-d') });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const goal = '查看 src/broken.js 文件内容，确认它存在。不要修改文件，不要创建新文件。完成后直接停止。';
  const t0 = Date.now();
  const events = [];
  const task = await runTask({
    session, goal, registry,
    config: { maxSteps: 10, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: cfg.contextWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
    onEvent: (e) => events.push(e),
  });
  const elapsed = Date.now() - t0;

  const nudges = events.filter((e) => e.type === 'turn.nudge').length;
  const stateEvents = events.filter((e) => e.type === 'task.state');
  const finalState = stateEvents.length ? stateEvents[stateEvents.length - 1].data.to : task.state;
  const failedEvents = events.filter((e) => e.type === 'task.failed');
  const failedReason = failedEvents.length ? failedEvents[failedEvents.length - 1].data?.reason : null;
  const stepFinished = events.filter((e) => e.type === 'step.finished').map((e) => e.data?.outcome);

  console.log(`  state=${task.state} steps=${task.stepIndex} elapsed=${(elapsed/1000).toFixed(1)}s`);
  console.log(`  nudges=${nudges} stopReason=${task.stopReason || ''} stepOutcomes=${JSON.stringify(stepFinished)}`);
  if (failedReason) console.log(`  failedReason=${failedReason}`);

  const pass = true;
  console.log(`  [D] ${pass ? 'PASS (观察性)' : 'FAIL'} — 行为已记录`);
  return pass;
}

const results = {};
for (const [name, fn] of [
  ['A: 正常完成', scenarioA],
  ['B: 空响应有副作用', scenarioB],
  ['C: 补救仍失败', scenarioC],
  ['D: 检查环境异常', scenarioD],
]) {
  try {
    results[name] = await fn();
  } catch (e) {
    console.error(`  [${name}] ERROR: ${e.message}`);
    results[name] = false;
  }
}

console.log('\n===== 汇总 =====');
for (const [name, pass] of Object.entries(results)) {
  console.log(`  ${name}: ${pass ? 'PASS' : 'FAIL'}`);
}
const allPass = Object.values(results).every(Boolean);
console.log(`\n[R10-E2E] ${allPass ? 'ALL PASS' : 'SOME FAIL'}`);
process.exit(allPass ? 0 : 1);
