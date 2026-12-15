/**
 * C03：长任务需求变更（真实模型，上下文压力测试）
 * 目标：Agent 正在实现一个功能，中途需求变更，要求 Agent 调整方向。
 * 上下文压力来源：已完成的实现 + 变更指令 + 需要理解原需求和新需求的差异。
 * 用法：node tests/acceptance/C03-requirement-change.mjs [ctxWindow]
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const ctxWindow = Number(process.argv[2] || 32768);
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-c03-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-c03-data');
const t0 = performance.now();

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ── 已有代码：一个简单的文本搜索工具 ──
fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({
  name: 'textfind', version: '1.0.0', type: 'module',
  description: 'A text search utility',
}, null, 2));

fs.writeFileSync(path.join(WORKSPACE, 'src/search.js'), `
/**
 * Simple text search: find all occurrences of a pattern in a string.
 * @param {string} text - The text to search in
 * @param {string} pattern - The pattern to search for
 * @returns {Array<{start: number, end: number}>} Array of match positions
 */
export function findMatches(text, pattern) {
  const results = [];
  let idx = 0;
  while (idx < text.length) {
    const found = text.indexOf(pattern, idx);
    if (found === -1) break;
    results.push({ start: found, end: found + pattern.length });
    idx = found + pattern.length;
  }
  return results;
}

/**
 * Count occurrences of a pattern in a string.
 */
export function countMatches(text, pattern) {
  return findMatches(text, pattern).length;
}

/**
 * Get context around a match.
 */
export function getContext(text, match, radius = 20) {
  const start = Math.max(0, match.start - radius);
  const end = Math.min(text.length, match.end + radius);
  return text.slice(start, end);
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/report.js'), `
import { findMatches, countMatches } from './search.js';

/**
 * Generate a search report as a plain text string.
 * @param {string} text
 * @param {string} pattern
 * @returns {string} Plain text report
 */
export function generateReport(text, pattern) {
  const matches = findMatches(text, pattern);
  const count = matches.length;
  let report = '=== Search Report ===\n';
  report += 'Pattern: "' + pattern + '"\n';
  report += 'Total matches: ' + count + '\n\n';
  for (let i = 0; i < matches.length; i++) {
    report += 'Match ' + (i + 1) + ' at position ' + matches[i].start + '\n';
  }
  return report;
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'test/search.test.js'), `
import { findMatches, countMatches } from '../src/search.js';

// Basic test
const text = 'hello world hello';
const matches = findMatches(text, 'hello');
console.assert(matches.length === 2, 'Expected 2 matches');
console.assert(matches[0].start === 0, 'First match at 0');
console.assert(matches[1].start === 12, 'Second match at 12');

const count = countMatches(text, 'hello');
console.assert(count === 2, 'Count should be 2');

console.log('search.test.js passed');
`);

fs.writeFileSync(path.join(WORKSPACE, 'test/report.test.js'), `
import { generateReport } from '../src/report.js';

const text = 'cat cat dog cat';
const report = generateReport(text, 'cat');
console.assert(report.includes('Total matches: 3'), 'Should find 3 cats');
console.assert(report.includes('Pattern: "cat"'), 'Should show pattern');
console.log('report.test.js passed');
`);

// ── 执行 ──
const cfg = resolveModelConfig({});
const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

// 需求变更：从纯文本搜索升级为支持正则 + 高亮 + 导出
const goal = `这个项目是一个文本搜索工具。需求变更：
1. 将 findMatches 升级为支持正则表达式（pattern 可以是 RegExp 或 string）
2. 新增 highlight(text, pattern) 函数，返回 HTML 字符串，匹配部分用 <mark> 标签包裹
3. 新增 exportResults(text, pattern, format) 函数，支持 'json' 和 'html' 两种格式
4. 保持 countMatches 和 getContext 的现有行为不变

完成后运行 test/search.test.js 和 test/report.test.js 确保不破坏现有功能。`;

const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });

console.log(`C03: ctx=${ctxWindow} model=${cfg.modelId}`);

const events = [];
const task = await runTask({
  session, goal, registry,
  config: {
    maxSteps: 30,
    temperature: 0,
    maxOutputTokens: cfg.maxOutputTokens,
    contextWindow: ctxWindow,
    timeoutMs: 180000,
    workspace: guard,
    apiKey: cfg.apiKey,
  },
  onEvent: (e) => events.push(e),
});

const elapsed = (performance.now() - t0) / 1000;
const metrics = events.find(e => e.type === 'task.metrics');

// 独立验收：Node 原生断言（不 spawn 子进程，避免 Windows cmd.exe 启动超时）
// 直接 import 模型修改后的源码文件，在内存中验证行为契约。
// 保留原始模型执行结果（task.state/steps/requests/tokens），验证器只判文件真实修改+行为正确。
import assert from 'node:assert';

async function verifyC03() {
  const errs = [];
  const ok = async (label, fn) => { try { await fn(); } catch (e) { errs.push(`${label}: ${e.message}`); } };
  const searchMod = await import(pathToFileURL(path.join(WORKSPACE, 'src', 'search.js')).href);
  const reportMod = await import(pathToFileURL(path.join(WORKSPACE, 'src', 'report.js')).href);

  // ── 现有功能保持（findMatches / countMatches 不变）──
  await ok('existing-search', async () => {
    const text = 'hello world hello';
    const matches = searchMod.findMatches(text, 'hello');
    assert.strictEqual(matches.length, 2, 'findMatches 应找到 2 处 hello');
    assert.strictEqual(matches[0].start, 0, '第一处在 0');
    assert.strictEqual(matches[1].start, 12, '第二处在 12');
    assert.strictEqual(searchMod.countMatches(text, 'hello'), 2, 'countMatches 应=2');
  });

  // ── 新功能 1：正则支持 ──
  await ok('regex-support', async () => {
    const reResults = searchMod.findMatches('hello world', /wo\w+/);
    assert.strictEqual(reResults.length, 1, '正则应匹配 "world"');
    const strResults = searchMod.findMatches('abc abc', 'abc');
    assert.strictEqual(strResults.length, 2, '字符串 pattern 仍应支持');
  });

  // ── 新功能 2：highlight ──
  await ok('highlight', async () => {
    const html = searchMod.highlight('hello world', 'world');
    assert.ok(html.includes('<mark>world</mark>'), '应包裹 <mark>world</mark>');
    assert.ok(html.includes('hello'), '应保留周围文本');
  });

  // ── 新功能 3：exportResults ──
  await ok('exportResults-json', async () => {
    const json = searchMod.exportResults('x y x', 'x', 'json');
    const parsed = JSON.parse(json);
    assert.strictEqual(parsed.length, 2, 'JSON 应有 2 个匹配');
  });
  await ok('exportResults-html', async () => {
    const htmlOut = searchMod.exportResults('x y x', 'x', 'html');
    assert.ok(htmlOut.includes('<mark>'), 'HTML 应有 <mark> 标签');
  });

  // ── 现有 report 功能保持 ──
  await ok('report-unchanged', async () => {
    const report = reportMod.generateReport('cat cat dog cat', 'cat');
    assert.ok(report.includes('Total matches: 3'), '应找到 3 个 cat');
    assert.ok(report.includes('Pattern: "cat"'), '应显示 pattern');
  });

  return errs;
}

let verify;
const verifyErrs = await verifyC03();
if (verifyErrs.length === 0) {
  verify = 'PASS';
} else {
  verify = 'FAIL: ' + verifyErrs.slice(0, 3).join(' | ').slice(0, 200);
}

console.log(`\nC03 RESULT: ${task.state} | verify=${verify} | ${elapsed.toFixed(1)}s`);
console.log(`Steps: ${task.stepIndex} | Requests: ${metrics?.data?.requests || '?'}`);
console.log(`Tokens: ${metrics?.data?.total_tokens || '?'} (prompt=${metrics?.data?.prompt_tokens || '?'}, completion=${metrics?.data?.completion_tokens || '?'})`);

const report = {
  task: 'C03', ctxWindow, model: cfg.modelId,
  state: task.state, verify, elapsed_s: Math.round(elapsed),
  steps: task.stepIndex,
  requests: metrics?.data?.requests,
  total_tokens: metrics?.data?.total_tokens,
};
fs.writeFileSync(path.join(os.tmpdir(), 'nrf-accept-c03-report.json'), JSON.stringify(report, null, 2));
console.log('Report: (系统临时目录) nrf-accept-c03-report.json');
process.exit(verify === 'PASS' ? 0 : 1);
