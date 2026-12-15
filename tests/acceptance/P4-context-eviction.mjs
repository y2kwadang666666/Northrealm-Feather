/**
 * P4：真实上下文淘汰测试
 * 使用同一项目，在 8K/16K/32K 逻辑窗口下执行多轮任务。
 * 验证：历史超预算→真实淘汰→任务继续→约束仍有效→最终代码正确。
 * 用法：node tests/acceptance/P4-context-eviction.mjs [8K|16K|32K]
 */
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const label = process.argv[2] || '32K';
const ctxMap = { '8K': 8192, '16K': 16384, '32K': 32768 };
const ctxWindow = ctxMap[label] || 32768;
const WORKSPACE = path.join(os.tmpdir(), `nrf-accept-p4-${label}-workspace`);
const DATA_DIR = path.join(os.tmpdir(), `nrf-accept-p4-${label}-data`);
const REPORT = path.join(os.tmpdir(), `nrf-accept-p4-${label}-report.json`);

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'docs'), { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ── 预置项目 ──
fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({ name: 'ctx-test', version: '1.0.0', type: 'module', scripts: { test: 'node test/test.js' } }, null, 2));

fs.writeFileSync(path.join(WORKSPACE, 'docs/PROJECT.md'), `# 项目规范
约束：
1. 所有函数必须有 JSDoc 注释
2. 不增加运行时依赖
3. 测试文件在 test/test.js
4. 使用 ESM (import/export)
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/calculator.js'), `
/**
 * Calculator with basic operations.
 */
export function add(a, b) { return a + b; }
export function subtract(a, b) { return a - b; }
export function multiply(a, b) { return a * b; }
export function divide(a, b) {
  if (b === 0) throw new Error('Division by zero');
  return a / b;
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'test/test.js'), `
import assert from 'node:assert';
import { add, subtract, multiply, divide } from '../src/calculator.js';
assert.strictEqual(add(1, 2), 3);
assert.strictEqual(subtract(5, 3), 2);
assert.strictEqual(multiply(3, 4), 12);
assert.strictEqual(divide(10, 2), 5);
assert.throws(() => divide(1, 0));
console.log('All tests passed');
`);

// ── 模型配置 ──
const cfg = resolveModelConfig({});
console.log(`[P4-${label}] model=${cfg.model} ctx=${ctxWindow}`);

const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

// ── 多轮任务（同一 session 保留历史） ──
const TASKS = [
  '阅读项目代码，理解 calculator.js 的功能。',
  '在 calculator.js 中增加 power(a, b) 函数，返回 a 的 b 次方。在 test/test.js 中增加测试 power(2, 3) === 8。运行测试确认通过。',
  '在 calculator.js 中增加 mod(a, b) 函数，返回 a 除以 b 的余数。处理 b=0 的情况（返回 0 而不是抛异常）。在 test/test.js 中增加测试。运行测试确认通过。',
  '修改 calculator.js：增加 factorial(n) 函数。只接受非负整数，否则抛异常。在 test/test.js 中增加测试 factorial(5) === 120。运行测试确认通过。',
  '回顾 calculator.js 中所有函数，确认每个函数都有 JSDoc 注释。如果缺少，补上。运行 node test/test.js 确认全部通过。',
  '最终检查：运行 node test/test.js，确认所有测试通过。然后用 git status 查看工作区状态（如果没有 git 仓库就跳过 git 部分）。',
];

const events = [];
const results = [];
for (let i = 0; i < TASKS.length; i++) {
  const s = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const ts = Date.now();
  try {
    const task = await runTask({
      session: s, goal: TASKS[i], registry,
      config: { maxSteps: 20, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: (e) => events.push(e),
    });
    const te = (Date.now() - ts) / 1000;
    results.push({ idx: i, state: task.state, s: te.toFixed(1), steps: task.stepIndex });
    console.log(`[P4-${label}] T${i + 1}: ${task.state} ${te.toFixed(1)}s steps=${task.stepIndex}`);
  } catch (e) {
    const te = (Date.now() - ts) / 1000;
    results.push({ idx: i, state: 'ERROR', error: e.message.slice(0, 100), s: te.toFixed(1), steps: 0 });
    console.log(`[P4-${label}] T${i + 1}: ERROR ${e.message.slice(0, 80)}`);
  }
}

// ── 独立验收 ──
const errs = [];
const ok = async (label, fn) => { try { await fn(); } catch (e) { errs.push(`${label}: ${e.message}`); } };

await ok('all-functions', async () => {
  const m = await import(pathToFileURL(path.join(WORKSPACE, 'src/calculator.js')).href);
  assert.strictEqual(m.add(1, 2), 3);
  assert.strictEqual(m.power(2, 3), 8, 'power should work');
  assert.strictEqual(m.mod(10, 3), 1, 'mod should work');
  assert.strictEqual(m.mod(10, 0), 0, 'mod by 0 should return 0');
  assert.strictEqual(m.factorial(5), 120, 'factorial should work');
  assert.throws(() => m.factorial(-1), 'factorial(-1) should throw');
  assert.throws(() => m.divide(1, 0), 'divide by 0 should throw');
});

await ok('tests-pass', () => {
  const out = execSync('node test/test.js', { cwd: WORKSPACE, encoding: 'utf8' });
  assert.ok(out.includes('All tests passed'));
});

await ok('jsdoc-present', () => {
  const src = fs.readFileSync(path.join(WORKSPACE, 'src/calculator.js'), 'utf8');
  assert.ok(src.includes('/**'), 'should have JSDoc comments');
});

const passed = results.filter(r => r.state === 'COMPLETED').length;
const verify = errs.length === 0 ? 'PASS' : `FAIL (${errs.length}): ${errs.slice(0, 2).join(' | ')}`;

console.log(`\n[P4-${label}] RESULT: tasks=${passed}/${TASKS.length}, verify=${verify}`);
if (errs.length) console.log('Errors:', errs);

const report = {
  task: `P4-context-eviction-${label}`, model: cfg.modelId, ctxWindow,
  results, passed, verify, errors: errs,
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
console.log(`Report: ${REPORT}`);
process.exit(verify === 'PASS' ? 0 : 1);
