/**
 * L4：连续项目开发 + 项目记忆 + 约束保持（真实模型）
 * 在同一 LogPulse 项目上执行 8 个关联开发任务，保留真实历史。
 * 任务链：
 *   T1 理解项目
 *   T2 增加配置加载功能
 *   T3 增加 YAML 解析支持
 *   T4 修改 CLI 接口（保留旧接口兼容）
 *   T5 修复跨模块缺陷
 *   T6 增加边界条件处理
 *   T7 更新项目文档
 *   T8 最终交付（Git commit）
 * 约束：不增加运行时依赖、不修改公共接口签名、保持目录结构
 * 用法：node tests/acceptance/L4-continuous-dev.mjs [contextWindow]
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

const ctxWindow = Number(process.argv[2] || 32768);
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-l4-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-l4-data');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-l4-report.json');

// ── 清理 ──
fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src/parsers'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src/analyzers'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src/exporters'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'src/utils'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'data'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'docs'), { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ═══════════════════════════════════════════════════════════
//  预置项目：LogPulse（与 L3 相同基础，但带 PROJECT.md + INDEX.md）
// ═══════════════════════════════════════════════════════════

fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({
  name: 'logpulse', version: '1.2.0', type: 'module',
  description: 'A lightweight log analysis CLI tool',
  bin: { logpulse: './src/index.js' },
  scripts: { test: 'node test/test.js' },
}, null, 2));

// PROJECT.md — 项目总体规范
fs.writeFileSync(path.join(WORKSPACE, 'docs/PROJECT.md'), `# LogPulse 项目规范

## 约束
1. **不增加运行时依赖**：只使用 Node.js 内置模块（fs, path, crypto 等）。
2. **不修改公共接口签名**：summarize(entries) 必须保持现有签名。
3. **保持目录结构**：src/parsers/, src/analyzers/, src/exporters/, src/utils/。
4. **所有导出函数必须有 JSDoc 注释**。
5. **测试必须通过 node test/test.js 执行**。

## 技术栈
- Node.js 18+ (ESM)
- 无第三方依赖
`);

// INDEX.md — 模块索引
fs.writeFileSync(path.join(WORKSPACE, 'docs/INDEX.md'), `# 模块索引

| 模块 | 路径 | 职责 |
|------|------|------|
| CLI 入口 | src/index.js | 命令行解析、格式检测、调度 |
| JSON 解析 | src/parsers/json.js | JSON 行日志解析 |
| CSV 解析 | src/parsers/csv.js | CSV 行日志解析 |
| 统计聚合 | src/analyzers/stats.js | 按级别/模块/小时聚合 |
| 时间线 | src/analyzers/timeline.js | 事件排序、错误聚类 |
| JSON 导出 | src/exporters/json.js | JSON/JSONL 导出 |
| 文本导出 | src/exporters/text.js | 纯文本报告 |
| 日期工具 | src/utils/date.js | 时间戳解析/格式化 |
| 格式工具 | src/utils/format.js | 截断/填充/计数格式化 |
`);

// 核心文件（简化版，与 L3 相同结构）
fs.writeFileSync(path.join(WORKSPACE, 'src/utils/date.js'), `
export function parseTimestamp(str) {
  if (!str) return null;
  if (/^\\d{4}-\\d{2}-\\d{2}T/.test(str)) return new Date(str);
  if (/^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}/.test(str)) {
    const [datePart, timePart] = str.split(' ');
    const [y, mo, d] = datePart.split('-').map(Number);
    const [h, mi, s] = timePart.split(':').map(Number);
    return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  }
  if (/^\\d+$/.test(str)) return new Date(Number(str));
  return null;
}
export function formatISO(d) { return d.toISOString(); }
export function formatHuman(d) {
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const s = String(d.getUTCSeconds()).padStart(2, '0');
  return y + '-' + mo + '-' + day + ' ' + h + ':' + mi + ':' + s;
}
export function isInRange(date, start, end) {
  if (!date) return false;
  if (start && date < start) return false;
  if (end && date > end) return false;
  return true;
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/utils/format.js'), `
export function truncate(str, maxLen) {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}
export function padNumber(n, width) { return String(n).padStart(width, '0'); }
export function formatCount(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
  return String(n);
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/parsers/json.js'), `
import { parseTimestamp } from '../utils/date.js';
export function parseJsonLine(line) {
  let obj;
  try { obj = JSON.parse(line); } catch { return null; }
  const ts = parseTimestamp(obj.timestamp || obj.ts || obj.time);
  return { timestamp: ts, level: (obj.level || obj.severity || 'info').toLowerCase(), message: obj.message || obj.msg || '', module: obj.module || obj.component || 'unknown', raw: line };
}
export function parseJsonLines(lines) { return lines.map(parseJsonLine).filter(Boolean); }
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/parsers/csv.js'), `
import { parseTimestamp } from '../utils/date.js';
export function parseCsvLine(line) {
  const parts = line.split(',');
  if (parts.length < 4) return null;
  const [ts, level, module, ...msgParts] = parts;
  return { timestamp: parseTimestamp(ts.trim()), level: level.trim().toLowerCase(), message: msgParts.join(',').trim(), module: module.trim(), raw: line };
}
export function parseCsvLines(lines) { return lines.map(parseCsvLine).filter(Boolean); }
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/analyzers/stats.js'), `
export function byLevel(entries) {
  const counts = {};
  for (const e of entries) counts[e.level] = (counts[e.level] || 0) + 1;
  return counts;
}
export function byModule(entries) {
  const counts = {};
  for (const e of entries) counts[e.module] = (counts[e.module] || 0) + 1;
  return counts;
}
export function summarize(entries) {
  const total = entries.length;
  const levels = byLevel(entries);
  const modules = byModule(entries);
  const errors = levels.error || 0;
  const warnings = levels.warn || levels.warning || 0;
  return { total, levels, modules, errors, warnings, errorRate: total > 0 ? Math.round((errors / total) * 10000) / 100 : 0 };
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/analyzers/timeline.js'), `
import { formatHuman } from '../utils/date.js';
import { truncate } from '../utils/format.js';
export function buildTimeline(entries, opts = {}) {
  const max = opts.maxEvents || 50;
  return entries.filter(e => e.timestamp).sort((a, b) => a.timestamp - b.timestamp)
    .slice(-max).map(e => ({ time: formatHuman(e.timestamp), level: e.level, module: e.module, message: truncate(e.message, 80) }));
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/exporters/json.js'), `
export function exportJSON(data) { return JSON.stringify(data, null, 2); }
export function exportJSONL(entries) { return entries.map(e => JSON.stringify(e)).join('\\n') + '\\n'; }
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/exporters/text.js'), `
import { formatCount } from '../utils/format.js';
export function exportTextReport(summary, timeline) {
  let r = '=== LogPulse Report ===\\n\\nTotal: ' + formatCount(summary.total) + '\\nError rate: ' + summary.errorRate + '%\\n\\n';
  for (const [l, c] of Object.entries(summary.levels)) r += '  ' + l.padEnd(10) + c + '\\n';
  if (timeline.length) { r += '\\n--- Timeline ---\\n'; for (const e of timeline) r += '  [' + e.time + '] ' + e.level + ' ' + e.message + '\\n'; }
  return r;
}
`);

fs.writeFileSync(path.join(WORKSPACE, 'src/index.js'), `#!/usr/bin/env node
import fs from 'node:fs';
import { parseJsonLines } from './parsers/json.js';
import { parseCsvLines } from './parsers/csv.js';
import { summarize } from './analyzers/stats.js';
import { buildTimeline } from './analyzers/timeline.js';
import { exportJSON } from './exporters/json.js';
import { exportTextReport } from './exporters/text.js';
function main() {
  const args = process.argv.slice(2);
  if (!args.length) { console.log('Usage: logpulse <file> [--format json|text] [--max N]'); process.exit(1); }
  const file = args[0];
  const format = args.includes('--format') ? args[args.indexOf('--format') + 1] : 'text';
  const max = args.includes('--max') ? Number(args[args.indexOf('--max') + 1]) : 50;
  const lines = fs.readFileSync(file, 'utf8').split('\\n').filter(l => l.trim());
  const isJson = (lines[0] || '').trim().startsWith('{');
  const entries = isJson ? parseJsonLines(lines) : parseCsvLines(lines);
  const summary = summarize(entries);
  const timeline = buildTimeline(entries, { maxEvents: max });
  console.log(format === 'json' ? exportJSON({ summary, timeline }) : exportTextReport(summary, timeline));
}
main();
`);

fs.writeFileSync(path.join(WORKSPACE, 'test/test.js'), `
import assert from 'node:assert';
import { parseJsonLine } from '../src/parsers/json.js';
import { summarize } from '../src/analyzers/stats.js';
import { buildTimeline } from '../src/analyzers/timeline.js';
import { exportTextReport } from '../src/exporters/text.js';
const e = parseJsonLine('{"timestamp":"2024-01-15T10:00:00Z","level":"error","message":"test","module":"x"}');
assert.ok(e && e.level === 'error');
const s = summarize([{timestamp: new Date(), level:'info', module:'a', message:'x'},{timestamp: new Date(), level:'error', module:'b', message:'y'}]);
assert.strictEqual(s.total, 2);
const t = buildTimeline([{timestamp: new Date('2024-01-15T10:00:00Z'), level:'info', module:'a', message:'hi'}]);
assert.strictEqual(t.length, 1);
assert.ok(exportTextReport(s, t).includes('LogPulse'));
console.log('All tests passed');
`);

// 示例数据
fs.writeFileSync(path.join(WORKSPACE, 'data/sample.json'), [
  '{"timestamp":"2024-01-15T08:00:00Z","level":"info","message":"started","module":"server"}',
  '{"timestamp":"2024-01-15T08:01:00Z","level":"error","message":"db fail","module":"database"}',
].join('\n'));

// Git init
const git = (cmd) => execSync(`git ${cmd}`, { cwd: WORKSPACE, stdio: 'pipe', encoding: 'utf8' });
git('init');
git('config user.email "agent@feather.local"');
git('config user.name "Feather Agent"');
git('add -A');
git('commit -m "Initial: LogPulse project"');
const initialCommit = git('rev-parse HEAD').trim();
console.log(`[L4] Git initialized: ${initialCommit.slice(0, 8)} ctx=${ctxWindow}`);

// ── 模型配置 ──
const cfg = resolveModelConfig({});
console.log(`[L4] model=${cfg.model}`);
const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

// ── 任务链 ──
const TASKS = [
  { name: 'T1-理解', goal: '阅读 docs/PROJECT.md 和 docs/INDEX.md，理解项目结构和约束。用一句话总结项目主要功能和核心约束。' },
  { name: 'T2-配置加载', goal: '在 src/utils/ 下新增 config.js，导出 loadConfig(filePath) 函数，读取 JSON 配置文件并返回对象。如果文件不存在，抛出有意义的错误。在 test/test.js 中增加测试。运行测试确认通过。' },
  { name: 'T3-YAML支持', goal: '注意：项目约束是不增加运行时依赖。所以不能用 yaml 库。请实现一个极简的 YAML 子集解析器（只支持 key: value 和嵌套），放在 src/parsers/yaml.js，导出 parseYaml(text) 函数。支持两层嵌套。在 test/test.js 中增加测试。运行测试确认通过。' },
  { name: 'T4-CLI增强', goal: '修改 src/index.js：增加 --config 选项，允许用户指定配置文件路径。如果指定了 --config，用 loadConfig 加载配置，配置中的 format 字段可覆盖 --format。保持原有的 --format 和 --max 选项不变。运行 node test/test.js 确认通过。' },
  { name: 'T5-修复缺陷', goal: 'src/analyzers/timeline.js 中的 buildTimeline 有一个问题：当 entries 为空数组时，返回的 timeline 应该也是空数组，但当前代码可能会产生意外行为。请检查并修复，确保空输入返回空数组。增加测试。运行测试确认通过。' },
  { name: 'T6-边界处理', goal: '检查 src/parsers/json.js 和 src/parsers/csv.js：当输入行包含特殊字符（如引号、逗号在 message 中）时，解析是否健壮？增加防御性处理：如果 JSON.parse 失败，不要抛异常而是返回 null（json.js 已做，确认 csv.js 也做）。增加测试验证特殊字符处理。运行测试确认通过。' },
  { name: 'T7-文档更新', goal: '更新 docs/INDEX.md：添加新模块（config.js, yaml.js）到索引表。更新 docs/PROJECT.md 的版本号为 1.3.0。' },
  { name: 'T8-最终交付', goal: '查看 git status 和 git diff，确认所有修改。用 git add 只添加你修改的文件（不要 git add .），然后 git commit，提交说明要准确描述这次开发的内容。最后运行 node test/test.js 确认全部通过。' },
];

const results = [];
for (const t of TASKS) {
  const s = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const ts = Date.now();
  try {
    const task = await runTask({
      session: s, goal: t.goal, registry,
      config: { maxSteps: 20, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: () => {},
    });
    const te = (Date.now() - ts) / 1000;
    results.push({ name: t.name, state: task.state, s: te.toFixed(1), steps: task.stepIndex });
    console.log(`[L4] ${t.name}: ${task.state} ${te.toFixed(1)}s steps=${task.stepIndex}`);
  } catch (e) {
    const te = (Date.now() - ts) / 1000;
    results.push({ name: t.name, state: 'ERROR', error: e.message, s: te.toFixed(1), steps: 0 });
    console.log(`[L4] ${t.name}: ERROR ${e.message}`);
  }
}

// ── 独立验收 ──
const errs = [];
const ok = async (label, fn) => { try { await fn(); } catch (e) { errs.push(`${label}: ${e.message}`); } };

// T2: config.js
await ok('config-exists', () => assert.ok(fs.existsSync(path.join(WORKSPACE, 'src/utils/config.js'))));
await ok('config-works', async () => {
  const m = await import(pathToFileURL(path.join(WORKSPACE, 'src/utils/config.js')).href);
  const tmp = path.join(WORKSPACE, 'test', 'tmp-cfg.json');
  fs.writeFileSync(tmp, JSON.stringify({ format: 'json', max: 10 }));
  const cfg2 = m.loadConfig(tmp);
  assert.strictEqual(cfg2.format, 'json');
  fs.unlinkSync(tmp);
});

// T3: yaml.js
await ok('yaml-exists', () => assert.ok(fs.existsSync(path.join(WORKSPACE, 'src/parsers/yaml.js'))));
await ok('yaml-works', async () => {
  const m = await import(pathToFileURL(path.join(WORKSPACE, 'src/parsers/yaml.js')).href);
  const result = m.parseYaml('name: test\nversion: 1.0\n');
  assert.strictEqual(result.name, 'test');
  assert.ok(result.version === '1.0' || result.version === 1.0 || result.version === 1, 'version should be parsed (string or number)');
});

// T4: CLI --config
await ok('cli-config', () => {
  const idx = fs.readFileSync(path.join(WORKSPACE, 'src/index.js'), 'utf8');
  assert.ok(idx.includes('--config'), 'index.js should have --config option');
  assert.ok(idx.includes('--format'), 'index.js should still have --format');
});

// T5: timeline empty
await ok('timeline-empty', async () => {
  const m = await import(pathToFileURL(path.join(WORKSPACE, 'src/analyzers/timeline.js')).href);
  const t = m.buildTimeline([]);
  assert.strictEqual(t.length, 0);
});

// T8: Git commit
await ok('git-commit', () => {
  const head = execSync('git rev-parse HEAD', { cwd: WORKSPACE, encoding: 'utf8' }).trim();
  assert.notStrictEqual(head, initialCommit, 'HEAD should have advanced');
  const msg = execSync('git log -1 --format=%s', { cwd: WORKSPACE, encoding: 'utf8' }).trim();
  assert.ok(msg.length > 5);
});

// 原有测试通过
await ok('tests-pass', () => {
  const out = execSync('node test/test.js', { cwd: WORKSPACE, encoding: 'utf8' });
  assert.ok(out.includes('All tests passed'));
});

// 约束检查：不增加运行时依赖
await ok('no-new-deps', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(WORKSPACE, 'package.json'), 'utf8'));
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, 'should have no runtime dependencies');
});

const passed = results.filter(r => r.state === 'COMPLETED').length;
const failed = results.filter(r => r.state !== 'COMPLETED').length;
const verify = errs.length === 0 ? 'PASS' : `FAIL (${errs.length}): ${errs.slice(0, 3).join(' | ')}`;

console.log(`\n[L4] RESULT: tasks=${passed}/${TASKS.length} COMPLETED, verify=${verify}`);
if (errs.length) console.log('Errors:', errs);

const report = {
  task: 'L4-continuous', model: cfg.modelId, ctxWindow,
  results, passed, failed, verify, errors: errs,
  initialCommit: initialCommit.slice(0, 8),
  finalCommit: execSync('git rev-parse HEAD', { cwd: WORKSPACE, encoding: 'utf8' }).trim().slice(0, 8),
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
console.log(`Report: ${REPORT}`);
process.exit(verify === 'PASS' ? 0 : 1);
