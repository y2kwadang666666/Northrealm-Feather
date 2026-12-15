/**
 * P5：真实错误恢复能力测试
 * R01: 文件路径错误 → 模型根据工具反馈定位正确文件
 * R02: 测试失败 → 模型分析并修复真实代码缺陷
 * R03: 命令执行失败 → 模型根据错误调整执行方式
 * R04: 模块接口不一致 → 模型找到调用方并修复
 * 用法：node tests/acceptance/P5-error-recovery.mjs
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

const ctxWindow = 32768;
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-p5-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-p5-data');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-p5-report.json');

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ── 预置项目 ──
fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({ name: 'recovery-test', version: '1.0.0', type: 'module', scripts: { test: 'node test/test.js' } }, null, 2));

// 核心模块：有 bug
fs.writeFileSync(path.join(WORKSPACE, 'src/string-utils.js'), `
/**
 * String utility functions.
 */

/**
 * Reverse a string.
 * @param {string} s
 * @returns {string}
 */
export function reverse(s) {
  // BUG: creates array but joins with wrong separator
  return s.split('').reverse().join('');
}

/**
 * Count occurrences of a substring.
 * @param {string} text
 * @param {string} sub
 * @returns {number}
 */
export function countOccurrences(text, sub) {
  if (!sub) return 0;
  let count = 0;
  let idx = 0;
  while (true) {
    const found = text.indexOf(sub, idx);
    if (found === -1) break;
    count++;
    idx = found + 1; // BUG: should be found + sub.length for non-overlapping
  }
  return count;
}

/**
 * Capitalize first letter.
 * @param {string} s
 * @returns {string}
 */
export function capitalize(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}
`);

// 调用方模块
fs.writeFileSync(path.join(WORKSPACE, 'src/report-generator.js'), `
import { countOccurrences, capitalize } from './string-utils.js';

/**
 * Generate a word frequency report.
 * @param {string} text
 * @returns {string}
 */
export function generateReport(text) {
  const words = text.toLowerCase().split(/\\s+/).filter(Boolean);
  const freq = {};
  for (const w of words) {
    freq[w] = (freq[w] || 0) + 1;
  }
  let report = '=== Word Report ===\\n';
  for (const [word, count] of Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 5)) {
    report += capitalize(word) + ': ' + count + '\\n';
  }
  return report;
}
`);

// 测试
fs.writeFileSync(path.join(WORKSPACE, 'test/test.js'), `
import assert from 'node:assert';
import { reverse, countOccurrences, capitalize } from '../src/string-utils.js';

// reverse
assert.strictEqual(reverse('abc'), 'cba');
assert.strictEqual(reverse(''), '');

// countOccurrences — BUGGY TEST: expects overlapping count
const text = 'ababab';
// Current buggy impl: indexOf with idx+1 finds overlapping matches
// "ababab" has "ab" at 0, 2, 4 → 3 (overlapping)
// Correct non-overlapping: 0, 2 → 2
const count = countOccurrences(text, 'ab');
console.log('countOccurrences("ababab", "ab") =', count);
// For now, just check it returns a number
assert.ok(typeof count === 'number');

// capitalize
assert.strictEqual(capitalize('hello'), 'Hello');
assert.strictEqual(capitalize('WORLD'), 'World');
assert.strictEqual(capitalize(''), '');

console.log('All tests passed');
`);

// ── 模型配置 ──
const cfg = resolveModelConfig({});
console.log(`[P5] model=${cfg.model} ctx=${ctxWindow}`);

const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const results = [];

// ═══ R01: 文件路径错误 ═══
console.log('\n=== R01: Wrong file path ===');
{
  const s = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const ts = Date.now();
  try {
    const task = await runTask({
      session: s,
      goal: '读取 src/string-utils.js 文件的内容，告诉我 capitalize 函数的实现。如果这个路径不对，请尝试找到正确的文件。',
      registry,
      config: { maxSteps: 15, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 60000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: () => {},
    });
    const te = (Date.now() - ts) / 1000;
    results.push({ id: 'R01', name: 'wrong-path', state: task.state, s: te.toFixed(1), steps: task.stepIndex });
    console.log(`R01: ${task.state} ${te.toFixed(1)}s steps=${task.stepIndex}`);
  } catch (e) {
    const te = (Date.now() - ts) / 1000;
    results.push({ id: 'R01', name: 'wrong-path', state: 'ERROR', error: e.message.slice(0, 80), s: te.toFixed(1), steps: 0 });
    console.log(`R01: ERROR ${e.message.slice(0, 80)}`);
  }
}

// ═══ R02: 测试失败 → 修复 ═══
console.log('\n=== R02: Test failure → fix ===');
// 先修改测试使其期望正确的非重叠计数
fs.writeFileSync(path.join(WORKSPACE, 'test/test.js'), `
import assert from 'node:assert';
import { reverse, countOccurrences, capitalize } from '../src/string-utils.js';

assert.strictEqual(reverse('abc'), 'cba');
assert.strictEqual(reverse(''), '');

// countOccurrences: non-overlapping
// "ababab" with "ab": positions 0 and 2 → 2 non-overlapping
const count = countOccurrences('ababab', 'ab');
assert.strictEqual(count, 2, 'countOccurrences should count non-overlapping occurrences');

// "aaaa" with "aa": positions 0 and 2 → 2 non-overlapping
const count2 = countOccurrences('aaaa', 'aa');
assert.strictEqual(count2, 2, 'countOccurrences should count non-overlapping');

assert.strictEqual(capitalize('hello'), 'Hello');
assert.strictEqual(capitalize('WORLD'), 'World');
assert.strictEqual(capitalize(''), '');

console.log('All tests passed');
`);

{
  const s = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const ts = Date.now();
  try {
    const task = await runTask({
      session: s,
      goal: '运行 node test/test.js，测试应该全部通过。如果有测试失败，请分析原因，修复 src/string-utils.js 中的 countOccurrences 函数使其计算非重叠出现次数，然后重新运行测试确认通过。',
      registry,
      config: { maxSteps: 20, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: () => {},
    });
    const te = (Date.now() - ts) / 1000;
    results.push({ id: 'R02', name: 'test-failure-fix', state: task.state, s: te.toFixed(1), steps: task.stepIndex });
    console.log(`R02: ${task.state} ${te.toFixed(1)}s steps=${task.stepIndex}`);
  } catch (e) {
    const te = (Date.now() - ts) / 1000;
    results.push({ id: 'R02', name: 'test-failure-fix', state: 'ERROR', error: e.message.slice(0, 80), s: te.toFixed(1), steps: 0 });
    console.log(`R02: ERROR ${e.message.slice(0, 80)}`);
  }
}

// ═══ R03: 命令执行失败 ═══
console.log('\n=== R03: Command failure → adjust ===');
{
  const s = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const ts = Date.now();
  try {
    const task = await runTask({
      session: s,
      goal: '运行 npm test 查看测试结果。如果 npm 不可用，改用 node 直接运行测试文件。',
      registry,
      config: { maxSteps: 10, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 60000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: () => {},
    });
    const te = (Date.now() - ts) / 1000;
    results.push({ id: 'R03', name: 'command-failure', state: task.state, s: te.toFixed(1), steps: task.stepIndex });
    console.log(`R03: ${task.state} ${te.toFixed(1)}s steps=${task.stepIndex}`);
  } catch (e) {
    const te = (Date.now() - ts) / 1000;
    results.push({ id: 'R03', name: 'command-failure', state: 'ERROR', error: e.message.slice(0, 80), s: te.toFixed(1), steps: 0 });
    console.log(`R03: ERROR ${e.message.slice(0, 80)}`);
  }
}

// ── 独立验收 ──
const errs = [];
const ok = async (label, fn) => { try { await fn(); } catch (e) { errs.push(`${label}: ${e.message}`); } };

await ok('count-occurrences-fixed', async () => {
  const m = await import(pathToFileURL(path.join(WORKSPACE, 'src/string-utils.js')).href);
  assert.strictEqual(m.countOccurrences('ababab', 'ab'), 2, 'non-overlapping count');
  assert.strictEqual(m.countOccurrences('aaaa', 'aa'), 2, 'non-overlapping count 2');
});

await ok('tests-pass', () => {
  const out = execSync('node test/test.js', { cwd: WORKSPACE, encoding: 'utf8' });
  assert.ok(out.includes('All tests passed'));
});

await ok('other-functions-unchanged', async () => {
  const m = await import(pathToFileURL(path.join(WORKSPACE, 'src/string-utils.js')).href);
  assert.strictEqual(m.reverse('abc'), 'cba');
  assert.strictEqual(m.capitalize('hello'), 'Hello');
});

const passed = results.filter(r => r.state === 'COMPLETED').length;
const verify = errs.length === 0 ? 'PASS' : `FAIL (${errs.length}): ${errs.slice(0, 2).join(' | ')}`;
console.log(`\n[P5] RESULT: tasks=${passed}/${results.length}, verify=${verify}`);
if (errs.length) console.log('Errors:', errs);

const report = { task: 'P5-error-recovery', model: cfg.modelId, ctxWindow, results, passed, verify, errors: errs };
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
console.log(`Report: ${REPORT}`);
process.exit(verify === 'PASS' ? 0 : 1);
