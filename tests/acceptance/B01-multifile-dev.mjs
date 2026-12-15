/**
 * B01：多文件程序开发（真实模型）
 * 目标：灵羽从空目录创建 calculator 项目（3 模块 + 测试），运行测试通过。
 * 验证：真实模型能力、工具调用、文件创建、命令执行、多步任务。
 * 用法：node tests/acceptance/B01-multifile-dev.mjs [contextWindow]
 */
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

function createRegistry() {
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
  return registry;
}

const ctxWindow = Number(process.argv[2] || 32768);
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-b01-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-b01-data');

// 清理并重建
fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const cfg = resolveModelConfig({});
console.log(`[B01] model=${cfg.model} ctxWindow=${ctxWindow} maxOutput=${cfg.maxOutputTokens}`);

const store = createSessionStore(DATA_DIR);
const session = store.create({
  workspace: WORKSPACE,
  model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
});

const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const goal = `在空目录中创建一个小型 calculator 项目，包含：
1. src/add.js — 导出 add(a,b) 函数
2. src/multiply.js — 导出 multiply(a,b) 函数
3. src/index.js — 导出 add 和 multiply
4. test/test.js — 使用 node:assert 测试 add(1,2)=3 和 multiply(3,4)=12
5. package.json — 含 "test": "node test/test.js"

创建完所有文件后，运行 npm test 确认测试通过。`;

const t0 = Date.now();
const events = [];
const task = await runTask({
  session,
  goal,
  registry,
  config: {
    maxSteps: 15,
    temperature: 0,
    maxOutputTokens: cfg.maxOutputTokens,
    contextWindow: ctxWindow,
    timeoutMs: 120000,
    workspace: guard,
    apiKey: cfg.apiKey,
  },
  onEvent: (e) => events.push(e),
});
const elapsed = Date.now() - t0;

// 验证
const files = ['src/add.js', 'src/multiply.js', 'src/index.js', 'test/test.js', 'package.json'];
const missing = files.filter((f) => !fs.existsSync(path.join(WORKSPACE, f)));

const usageEvents = events.filter((e) => e.type === 'usage');
const lastUsage = usageEvents.length ? usageEvents[usageEvents.length - 1].data : {};
const toolCalls = events.filter((e) => e.type === 'tool.call').length;
const steps = task.stepIndex;

console.log(`\n[B01 RESULT] state=${task.state} steps=${steps} elapsed=${(elapsed/1000).toFixed(1)}s`);
console.log(`  prompt_tokens=${lastUsage.prompt_tokens ?? '?'} completion_tokens=${lastUsage.completion_tokens ?? '?'}`);
console.log(`  tool_calls=${toolCalls} files_created=${files.length - missing.length}/${files.length}`);
if (missing.length) console.log(`  MISSING: ${missing.join(', ')}`);
console.log(`  stopReason=${task.stopReason || ''}`);

const pass = task.state === 'COMPLETED' && missing.length === 0;
console.log(`\n[B01] ${pass ? 'PASS' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
