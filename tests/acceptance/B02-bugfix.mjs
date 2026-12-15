/**
 * B02：已有工程缺陷修复（真实模型）
 * 目标：给定有 bug 的 mini 项目，灵羽定位根因、最小修复、测试通过。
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

const ctxWindow = Number(process.argv[2] || 32768);
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-b02-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-b02-data');

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// 写入有 bug 的项目
fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({ name: 'b02', version: '1.0.0', scripts: { test: 'node test/test.js' } }, null, 2));
fs.writeFileSync(path.join(WORKSPACE, 'src/utils.js'), [
  "export function add(a, b) {",
  "  return a + b;",
  "}",
  "export function multiply(a, b) {",
  "  return a + b;",  // BUG: 应该是 a * b
  "}",
  "export function divide(a, b) {",
  "  if (b === 0) throw new Error('division by zero');",
  "  return a / b;",
  "}",
].join('\n'));
fs.writeFileSync(path.join(WORKSPACE, 'src/index.js'), "export * from './utils.js';\n");
fs.writeFileSync(path.join(WORKSPACE, 'test/test.js'), [
  "import assert from 'node:assert';",
  "import { add, multiply, divide } from '../src/utils.js';",
  "assert.equal(add(1, 2), 3);",
  "assert.equal(multiply(3, 4), 12);",
  "assert.equal(divide(10, 2), 5);",
  "console.log('ALL TESTS PASS');",
].join('\n'));

const cfg = resolveModelConfig({});
console.log(`[B02] model=${cfg.model} ctxWindow=${ctxWindow}`);

const store = createSessionStore(DATA_DIR);
const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const goal = `npm test 会失败。请阅读 src/utils.js 找到 bug，修复它，再运行 npm test 确认通过。`;

const t0 = Date.now();
const events = [];
const task = await runTask({
  session, goal, registry,
  config: { maxSteps: 12, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
  onEvent: (e) => events.push(e),
});
const elapsed = Date.now() - t0;
const usageEvents = events.filter((e) => e.type === 'usage');
const lastUsage = usageEvents.length ? usageEvents[usageEvents.length - 1].data : {};
const toolCalls = events.filter((e) => e.type === 'tool.call').length;

console.log(`\n[B02 RESULT] state=${task.state} steps=${task.stepIndex} elapsed=${(elapsed/1000).toFixed(1)}s`);
console.log(`  prompt_tokens=${lastUsage.prompt_tokens ?? '?'} completion_tokens=${lastUsage.completion_tokens ?? '?'}`);
console.log(`  tool_calls=${toolCalls}`);

// 验证测试通过
const { execSync } = await import('node:child_process');
let testPass = false;
try {
  const out = execSync('node test/test.js', { cwd: WORKSPACE, encoding: 'utf8', timeout: 10000 });
  testPass = out.includes('ALL TESTS PASS');
} catch { /* test failed */ }

console.log(`  test_after_fix=${testPass ? 'PASS' : 'FAIL'}`);
const pass = task.state === 'COMPLETED' && testPass;
console.log(`\n[B02] ${pass ? 'PASS' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
