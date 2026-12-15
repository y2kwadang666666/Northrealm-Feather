/**
 * L3：陌生项目开发能力（真实模型）
 * 项目 A：日志分析器（~600行，CLI + 数据处理 + 模块关联）
 * 任务：
 *   L3-01 项目理解（回答项目结构/功能/模块关系）
 *   L3-02 真实功能开发（新增 CSV 导出 + 时间范围过滤，跨多模块）
 *   L3-03 缺陷修复（日期解析边界 bug）
 * 用法：node tests/acceptance/L3-foreign-project.mjs [contextWindow]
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
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-l3-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-l3-data');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-l3-report.json');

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
fs.mkdirSync(DATA_DIR, { recursive: true });

// ═══════════════════════════════════════════════════════════
//  预置项目：LogPulse — 日志分析 CLI 工具
//  结构：
//    src/index.js          — CLI 入口
//    src/parsers/json.js   — JSON 行日志解析
//    src/parsers/csv.js    — CSV 行日志解析
//    src/analyzers/stats.js — 统计聚合（按级别/时间/模块）
//    src/analyzers/timeline.js — 时间线构建
//    src/exporters/json.js — JSON 导出
//    src/exporters/text.js — 纯文本报告导出
//    src/utils/date.js     — 日期工具
//    src/utils/format.js   — 格式化工具
//    test/test.js          — 测试
//    data/sample.json      — 示例日志数据
// ═══════════════════════════════════════════════════════════

fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({
  name: 'logpulse', version: '1.2.0', type: 'module',
  description: 'A lightweight log analysis CLI tool',
  bin: { logpulse: './src/index.js' },
  scripts: { test: 'node test/test.js' },
}, null, 2));

// ── src/utils/date.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/utils/date.js'), `
/**
 * Date utility functions for LogPulse.
 */

/**
 * Parse a timestamp string to a Date object.
 * Supports ISO 8601 and common log formats.
 * @param {string} str
 * @returns {Date|null}
 */
export function parseTimestamp(str) {
  if (!str) return null;
  // ISO 8601: 2024-01-15T10:30:00Z
  if (/^\\d{4}-\\d{2}-\\d{2}T/.test(str)) {
    return new Date(str);
  }
  // Common log: 2024-01-15 10:30:00
  if (/^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}/.test(str)) {
    // BUG: assumes UTC but uses local time constructor
    const [datePart, timePart] = str.split(' ');
    const [y, mo, d] = datePart.split('-').map(Number);
    const [h, mi, s] = timePart.split(':').map(Number);
    return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  }
  // Epoch milliseconds
  if (/^\\d+$/.test(str)) {
    return new Date(Number(str));
  }
  return null;
}

/**
 * Format a Date to ISO 8601 string.
 * @param {Date} d
 * @returns {string}
 */
export function formatISO(d) {
  return d.toISOString();
}

/**
 * Format a Date as YYYY-MM-DD HH:mm:ss
 * @param {Date} d
 * @returns {string}
 */
export function formatHuman(d) {
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const s = String(d.getUTCSeconds()).padStart(2, '0');
  return y + '-' + mo + '-' + day + ' ' + h + ':' + mi + ':' + s;
}

/**
 * Check if a date falls within [start, end].
 * @param {Date} date
 * @param {Date|null} start
 * @param {Date|null} end
 * @returns {boolean}
 */
export function isInRange(date, start, end) {
  if (!date) return false;
  if (start && date < start) return false;
  if (end && date > end) return false;
  return true;
}
`);

// ── src/utils/format.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/utils/format.js'), `
/**
 * Formatting utilities for LogPulse.
 */

/**
 * Truncate a string to maxLen, appending ellipsis if truncated.
 * @param {string} str
 * @param {number} maxLen
 * @returns {string}
 */
export function truncate(str, maxLen) {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}

/**
 * Pad a number to fixed width with leading zeros.
 * @param {number} n
 * @param {number} width
 * @returns {string}
 */
export function padNumber(n, width) {
  return String(n).padStart(width, '0');
}

/**
 * Format a count with K/M suffixes.
 * @param {number} n
 * @returns {string}
 */
export function formatCount(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
  return String(n);
}
`);

// ── src/parsers/json.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/parsers/json.js'), `
import { parseTimestamp } from '../utils/date.js';

/**
 * Parse a single JSON log line into a normalized log entry.
 * @param {string} line
 * @returns {object|null}
 */
export function parseJsonLine(line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  const ts = parseTimestamp(obj.timestamp || obj.ts || obj.time);
  return {
    timestamp: ts,
    level: (obj.level || obj.severity || 'info').toLowerCase(),
    message: obj.message || obj.msg || obj.text || '',
    module: obj.module || obj.component || obj.source || 'unknown',
    raw: line,
  };
}

/**
 * Parse multiple JSON log lines.
 * @param {string[]} lines
 * @returns {object[]}
 */
export function parseJsonLines(lines) {
  return lines.map(parseJsonLine).filter(Boolean);
}
`);

// ── src/parsers/csv.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/parsers/csv.js'), `
import { parseTimestamp } from '../utils/date.js';

/**
 * Parse a single CSV log line into a normalized log entry.
 * Expected format: timestamp,level,module,message
 * @param {string} line
 * @returns {object|null}
 */
export function parseCsvLine(line) {
  const parts = line.split(',');
  if (parts.length < 4) return null;
  const [ts, level, module, ...msgParts] = parts;
  return {
    timestamp: parseTimestamp(ts.trim()),
    level: level.trim().toLowerCase(),
    message: msgParts.join(',').trim(),
    module: module.trim(),
    raw: line,
  };
}

/**
 * Parse multiple CSV log lines.
 * @param {string[]} lines
 * @returns {object[]}
 */
export function parseCsvLines(lines) {
  return lines.map(parseCsvLine).filter(Boolean);
}
`);

// ── src/analyzers/stats.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/analyzers/stats.js'), `
/**
 * Statistical analysis for log entries.
 */

/**
 * Aggregate log entries by level.
 * @param {object[]} entries
 * @returns {object} { level: count }
 */
export function byLevel(entries) {
  const counts = {};
  for (const e of entries) {
    counts[e.level] = (counts[e.level] || 0) + 1;
  }
  return counts;
}

/**
 * Aggregate log entries by module.
 * @param {object[]} entries
 * @returns {object} { module: count }
 */
export function byModule(entries) {
  const counts = {};
  for (const e of entries) {
    counts[e.module] = (counts[e.module] || 0) + 1;
  }
  return counts;
}

/**
 * Aggregate log entries by hour.
 * @param {object[]} entries
 * @returns {object} { hour: count }
 */
export function byHour(entries) {
  const counts = {};
  for (const e of entries) {
    if (!e.timestamp) continue;
    const h = e.timestamp.getUTCHours();
    counts[h] = (counts[h] || 0) + 1;
  }
  return counts;
}

/**
 * Compute summary statistics.
 * @param {object[]} entries
 * @returns {object}
 */
export function summarize(entries) {
  const total = entries.length;
  const levels = byLevel(entries);
  const modules = byModule(entries);
  const errors = levels.error || 0;
  const warnings = levels.warn || levels.warning || 0;
  const errorRate = total > 0 ? (errors / total) * 100 : 0;
  return {
    total,
    levels,
    modules,
    errors,
    warnings,
    errorRate: Math.round(errorRate * 100) / 100,
  };
}
`);

// ── src/analyzers/timeline.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/analyzers/timeline.js'), `
import { formatHuman } from '../utils/date.js';
import { truncate } from '../utils/format.js';

/**
 * Build a timeline of log events.
 * @param {object[]} entries
 * @param {object} opts { maxEvents: number }
 * @returns {object[]}
 */
export function buildTimeline(entries, opts = {}) {
  const max = opts.maxEvents || 50;
  const sorted = entries
    .filter(e => e.timestamp)
    .sort((a, b) => a.timestamp - b.timestamp);
  return sorted.slice(-max).map(e => ({
    time: formatHuman(e.timestamp),
    level: e.level,
    module: e.module,
    message: truncate(e.message, 80),
  }));
}

/**
 * Find error clusters (consecutive errors within a time window).
 * @param {object[]} entries
 * @param {number} windowMs
 * @returns {object[]}
 */
export function findErrorClusters(entries, windowMs = 60000) {
  const errors = entries
    .filter(e => e.level === 'error' && e.timestamp)
    .sort((a, b) => a.timestamp - b.timestamp);
  const clusters = [];
  let current = null;
  for (const e of errors) {
    if (!current) {
      current = { start: e.timestamp, end: e.timestamp, entries: [e] };
    } else if (e.timestamp - current.end <= windowMs) {
      current.entries.push(e);
      current.end = e.timestamp;
    } else {
      clusters.push(current);
      current = { start: e.timestamp, end: e.timestamp, entries: [e] };
    }
  }
  if (current) clusters.push(current);
  return clusters;
}
`);

// ── src/exporters/json.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/exporters/json.js'), `
/**
 * JSON exporter for analysis results.
 */

/**
 * Export analysis results as formatted JSON string.
 * @param {object} data
 * @returns {string}
 */
export function exportJSON(data) {
  return JSON.stringify(data, null, 2);
}

/**
 * Export a list of log entries as JSON Lines.
 * @param {object[]} entries
 * @returns {string}
 */
export function exportJSONL(entries) {
  return entries.map(e => JSON.stringify(e)).join('\\n') + '\\n';
}
`);

// ── src/exporters/text.js ──
fs.writeFileSync(path.join(WORKSPACE, 'src/exporters/text.js'), `
import { formatCount } from '../utils/format.js';

/**
 * Plain text report exporter.
 */

/**
 * Generate a human-readable text report.
 * @param {object} summary
 * @param {object[]} timeline
 * @returns {string}
 */
export function exportTextReport(summary, timeline) {
  let report = '';
  report += '=== LogPulse Report ===\\n\\n';
  report += 'Total events: ' + formatCount(summary.total) + '\\n';
  report += 'Error rate: ' + summary.errorRate + '%\\n\\n';

  report += '--- By Level ---\\n';
  for (const [level, count] of Object.entries(summary.levels)) {
    report += '  ' + level.padEnd(10) + count + '\\n';
  }

  report += '\\n--- By Module ---\\n';
  for (const [mod, count] of Object.entries(summary.modules).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    report += '  ' + mod.padEnd(20) + count + '\\n';
  }

  if (timeline.length > 0) {
    report += '\\n--- Timeline (last ' + timeline.length + ') ---\\n';
    for (const e of timeline) {
      report += '  [' + e.time + '] ' + e.level.toUpperCase().padEnd(7) + ' [' + e.module + '] ' + e.message + '\\n';
    }
  }

  return report;
}
`);

// ── src/index.js (CLI entry) ──
fs.writeFileSync(path.join(WORKSPACE, 'src/index.js'), `
#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseJsonLines } from './parsers/json.js';
import { parseCsvLines } from './parsers/csv.js';
import { summarize } from './analyzers/stats.js';
import { buildTimeline } from './analyzers/timeline.js';
import { exportJSON } from './exporters/json.js';
import { exportTextReport } from './exporters/text.js';

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log('Usage: logpulse <logfile> [--format json|text] [--max N]');
    process.exit(1);
  }

  const file = args[0];
  const format = args.includes('--format') ? args[args.indexOf('--format') + 1] : 'text';
  const maxIdx = args.indexOf('--max');
  const max = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 50;

  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split('\\n').filter(l => l.trim());

  // Auto-detect format: JSON or CSV
  const firstLine = lines[0] || '';
  const isJson = firstLine.trim().startsWith('{');
  const entries = isJson ? parseJsonLines(lines) : parseCsvLines(lines);

  const summary = summarize(entries);
  const timeline = buildTimeline(entries, { maxEvents: max });

  if (format === 'json') {
    console.log(exportJSON({ summary, timeline }));
  } else {
    console.log(exportTextReport(summary, timeline));
  }
}

main();
`);

// ── test/test.js ──
fs.writeFileSync(path.join(WORKSPACE, 'test/test.js'), `
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { parseJsonLine } from '../src/parsers/json.js';
import { parseCsvLine } from '../src/parsers/csv.js';
import { summarize, byLevel, byModule, byHour } from '../src/analyzers/stats.js';
import { buildTimeline, findErrorClusters } from '../src/analyzers/timeline.js';
import { exportJSON, exportJSONL } from '../src/exporters/json.js';
import { exportTextReport } from '../src/exporters/text.js';
import { parseTimestamp, isInRange } from '../src/utils/date.js';
import { truncate, formatCount } from '../src/utils/format.js';

// ── Parser tests ──
const jsonEntry = parseJsonLine('{"timestamp":"2024-01-15T10:30:00Z","level":"error","message":"disk full","module":"storage"}');
assert.ok(jsonEntry, 'should parse JSON line');
assert.strictEqual(jsonEntry.level, 'error');
assert.strictEqual(jsonEntry.module, 'storage');
assert.ok(jsonEntry.timestamp instanceof Date);

const csvEntry = parseCsvLine('2024-01-15 10:30:00,warn,api,timeout');
assert.ok(csvEntry, 'should parse CSV line');
assert.strictEqual(csvEntry.level, 'warn');
assert.strictEqual(csvEntry.message, 'timeout');

// ── Stats tests ──
const entries = [
  { timestamp: new Date('2024-01-15T10:00:00Z'), level: 'info', module: 'api', message: 'started' },
  { timestamp: new Date('2024-01-15T10:01:00Z'), level: 'error', module: 'db', message: 'conn failed' },
  { timestamp: new Date('2024-01-15T10:02:00Z'), level: 'error', module: 'db', message: 'retry' },
  { timestamp: new Date('2024-01-15T11:00:00Z'), level: 'info', module: 'api', message: 'ok' },
];
const sum = summarize(entries);
assert.strictEqual(sum.total, 4);
assert.strictEqual(sum.levels.error, 2);
assert.strictEqual(sum.errors, 2);
assert.ok(sum.errorRate > 40, 'error rate should be > 40%');

const byMod = byModule(entries);
assert.strictEqual(byMod.db, 2);
assert.strictEqual(byMod.api, 2);

// ── Timeline tests ──
const timeline = buildTimeline(entries, { maxEvents: 2 });
assert.strictEqual(timeline.length, 2);
assert.ok(timeline[0].time.includes('2024-01-15'));

// ── Exporter tests ──
const json = exportJSON({ total: 4 });
assert.ok(json.includes('"total"'));

const text = exportTextReport(sum, timeline);
assert.ok(text.includes('Total events'));
assert.ok(text.includes('LogPulse'));

// ── Date tests ──
const iso = parseTimestamp('2024-01-15T10:30:00Z');
assert.ok(iso instanceof Date);
assert.strictEqual(iso.getUTCHours(), 10);

// ── Format tests ──
assert.strictEqual(truncate('hello world', 5), 'he...');
assert.strictEqual(formatCount(1500), '1.5K');

console.log('All tests passed');
`);

// ── data/sample.json ──
fs.writeFileSync(path.join(WORKSPACE, 'data/sample.json'), [
  '{"timestamp":"2024-01-15T08:00:00Z","level":"info","message":"Server started","module":"server"}',
  '{"timestamp":"2024-01-15T08:00:01Z","level":"info","message":"DB connected","module":"database"}',
  '{"timestamp":"2024-01-15T08:05:00Z","level":"warn","message":"Slow query detected","module":"database"}',
  '{"timestamp":"2024-01-15T08:10:00Z","level":"error","message":"Connection pool exhausted","module":"database"}',
  '{"timestamp":"2024-01-15T08:10:01Z","level":"error","message":"Retry failed","module":"database"}',
  '{"timestamp":"2024-01-15T08:10:02Z","level":"error","message":"Timeout waiting for connection","module":"database"}',
  '{"timestamp":"2024-01-15T09:00:00Z","level":"info","message":"Health check OK","module":"health"}',
  '{"timestamp":"2024-01-15T10:00:00Z","level":"warn","message":"High memory usage","module":"monitor"}',
].join('\n'));

// ── 模型配置 ──
const cfg = resolveModelConfig({});
console.log(`[L3] model=${cfg.model} ctxWindow=${ctxWindow}`);

const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

// ═══════════════════════════════════════════════════════════
//  L3-01：项目理解
// ═══════════════════════════════════════════════════════════
console.log('\n=== L3-01: Project Understanding ===');
const s1 = store.create({
  workspace: WORKSPACE,
  model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
});
const t0 = Date.now();
const task1 = await runTask({
  session: s1,
  goal: '阅读这个项目的代码，然后回答以下问题（用 JSON 格式）：\n' +
    '{"main_function": "项目主要功能", "entry_point": "启动入口文件", "modules": ["核心模块列表"], "data_flow": "数据流向简述", "test_command": "测试命令"}',
  registry,
  config: { maxSteps: 15, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
  onEvent: () => {},
});
const t1 = (Date.now() - t0) / 1000;
console.log(`L3-01: ${task1.state} ${t1.toFixed(1)}s steps=${task1.stepIndex}`);

// ═══════════════════════════════════════════════════════════
//  L3-02：真实功能开发（CSV 导出 + 时间范围过滤）
// ═══════════════════════════════════════════════════════════
console.log('\n=== L3-02: Feature Development ===');
const s2 = store.create({
  workspace: WORKSPACE,
  model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
});
const t2start = Date.now();
const task2 = await runTask({
  session: s2,
  goal: `在这个 LogPulse 项目中增加两个新功能：

1. 新增 src/exporters/csv.js：导出 CSV 格式的报告。函数 exportCSV(summary, timeline) 返回 CSV 字符串，包含：
   - 第一行表头：time,level,module,message
   - 后续行：timeline 中每个条目的时间、级别、模块、消息
   - 在 src/index.js 中注册 --format csv 选项

2. 修改 src/analyzers/stats.js 的 summarize 函数：增加 start 和 end 参数（可选 Date），
   如果提供了，只统计时间范围内的条目。

3. 在 test/test.js 中增加测试：
   - 测试 exportCSV 输出格式正确
   - 测试 summarize 带时间范围过滤

完成后运行 node test/test.js 确认全部通过。`,
  registry,
  config: { maxSteps: 25, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 180000, workspace: guard, apiKey: cfg.apiKey },
  onEvent: () => {},
});
const t2 = (Date.now() - t2start) / 1000;
console.log(`L3-02: ${task2.state} ${t2.toFixed(1)}s steps=${task2.stepIndex}`);

// ═══════════════════════════════════════════════════════════
//  L3-03：缺陷修复
// ═══════════════════════════════════════════════════════════
console.log('\n=== L3-03: Bug Fix ===');
const s3 = store.create({
  workspace: WORKSPACE,
  model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
});
const t3start = Date.now();
const task3 = await runTask({
  session: s3,
  goal: `LogPulse 有一个 bug：src/utils/date.js 中的 parseTimestamp 函数在处理 "2024-01-15 10:30:00" 格式时，
对于 2024 年 3 月及以后的日期（如 "2024-03-15 10:30:00"）解析出的月份是错误的。
请阅读代码，找出原因，修复它，并在 test/test.js 中增加一个测试验证 "2024-03-15 10:30:00" 解析正确（月份=3）。
完成后运行 node test/test.js 确认全部通过。`,
  registry,
  config: { maxSteps: 20, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
  onEvent: () => {},
});
const t3 = (Date.now() - t3start) / 1000;
console.log(`L3-03: ${task3.state} ${t3.toFixed(1)}s steps=${task3.stepIndex}`);

// ── 独立验收 ──
const errs = [];
const ok = async (label, fn) => { try { await fn(); } catch (e) { errs.push(`${label}: ${e.message}`); } };

// L3-02 验收：CSV 导出
await ok('csv-exporter-exists', () => {
  assert.ok(fs.existsSync(path.join(WORKSPACE, 'src/exporters/csv.js')), 'csv.js should exist');
});

await ok('csv-exporter-works', async () => {
  const csvMod = await import(pathToFileURL(path.join(WORKSPACE, 'src/exporters/csv.js')).href);
  const summary = { total: 2, levels: { info: 1, error: 1 }, modules: { api: 2 }, errors: 1, warnings: 0, errorRate: 50 };
  const timeline = [
    { time: '2024-01-15 10:00:00', level: 'info', module: 'api', message: 'started' },
    { time: '2024-01-15 10:01:00', level: 'error', module: 'db', message: 'failed' },
  ];
  const csv = csvMod.exportCSV(summary, timeline);
  assert.ok(csv.includes('time,level,module,message'), 'CSV should have header');
  assert.ok(csv.includes('2024-01-15 10:00:00'), 'CSV should have timeline entry');
});

// L3-02 验收：summarize 带时间范围
await ok('summarize-range', async () => {
  const statsMod = await import(pathToFileURL(path.join(WORKSPACE, 'src/analyzers/stats.js')).href);
  const entries = [
    { timestamp: new Date('2024-01-15T10:00:00Z'), level: 'info', module: 'a', message: 'x' },
    { timestamp: new Date('2024-01-15T11:00:00Z'), level: 'error', module: 'b', message: 'y' },
    { timestamp: new Date('2024-01-15T12:00:00Z'), level: 'info', module: 'c', message: 'z' },
  ];
  const all = statsMod.summarize(entries);
  assert.strictEqual(all.total, 3, 'all entries counted');
  const filtered = statsMod.summarize(entries, new Date('2024-01-15T10:30:00Z'), new Date('2024-01-15T11:30:00Z'));
  assert.strictEqual(filtered.total, 1, 'only 1 entry in range');
});

// L3-03 验收：日期解析修复
await ok('date-fix', async () => {
  const dateMod = await import(pathToFileURL(path.join(WORKSPACE, 'src/utils/date.js')).href);
  const d = dateMod.parseTimestamp('2024-03-15 10:30:00');
  assert.ok(d, 'should parse');
  assert.strictEqual(d.getUTCMonth(), 2, 'March = month index 2');
  assert.strictEqual(d.getUTCDate(), 15);
});

// 原有测试仍通过
await ok('original-tests', () => {
  const out = execSync('node test/test.js', { cwd: WORKSPACE, encoding: 'utf8' });
  assert.ok(out.includes('All tests passed'), 'tests should pass');
});

const verify = errs.length === 0 ? 'PASS' : `FAIL (${errs.length}): ${errs.slice(0, 3).join(' | ')}`;
console.log(`\n[L3] RESULT: verify=${verify}`);
if (errs.length) console.log('Errors:', errs);

const report = {
  task: 'L3-foreign-project', model: cfg.modelId, ctxWindow,
  l301: { state: task1.state, s: t1.toFixed(1), steps: task1.stepIndex },
  l302: { state: task2.state, s: t2.toFixed(1), steps: task2.stepIndex },
  l303: { state: task3.state, s: t3.toFixed(1), steps: task3.stepIndex },
  verify, errors: errs,
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
console.log(`Report: ${REPORT}`);
process.exit(verify === 'PASS' ? 0 : 1);
