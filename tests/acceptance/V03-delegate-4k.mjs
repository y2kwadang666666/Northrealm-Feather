// Tests for V03-delegate-4k.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';
import { registerDelegationTool } from '../../core/task.mjs';

const ctxWindow = parseInt(process.argv[2] || '4096', 10);
const ctxTag = (ctxWindow / 1024) + 'K';
const WORKSPACE = path.join(os.tmpdir(), `nrf-accept-v03-ws-${ctxTag}`);
const DATA_DIR = path.join(os.tmpdir(), `nrf-accept-v03-data-${ctxTag}`);

function buildWorkspace() {
  fs.rmSync(WORKSPACE, { recursive: true, force: true });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  for (const d of ['src', 'test']) fs.mkdirSync(path.join(WORKSPACE, d), { recursive: true });

  fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({ name: 'v01', type: 'module' }, null, 2));

  fs.writeFileSync(path.join(WORKSPACE, 'src/validate-int.js'), `// 整数校验模块
export function validateInt(value) {
  const n = Number(value);
  if (Number.isNaN(n)) {
    throw new Error('不是数字: ' + value);
  }
  if (!Number.isInteger(n)) {
    throw new Error('不是整数: ' + value);
  }
  if (n < 0) {
    throw new Error('不允许负数: ' + value);
  }
  return { ok: true, value: n };
}

export function parseIntStrict(text) {
  const trimmed = String(text).trim();
  const n = Number(trimmed);
  if (Number.isNaN(n)) {
    throw new Error('无法解析: ' + text);
  }
  return { ok: true, value: n };
}

export function clampInt(value, min, max) {
  const v = validateInt(value);
  if (!v.ok) return v;
  const n = v.value;
  if (n < min) return { ok: true, value: min };
  if (n > max) return { ok: true, value: max };
  return { ok: true, value: n };
}
`);

  fs.writeFileSync(path.join(WORKSPACE, 'src/validate-str.js'), `// 字符串校验模块（已合规：失败返回 {ok:false,error}）
export function validateNonEmpty(value) {
  if (typeof value !== 'string') {
    return { ok: false, error: '不是字符串' };
  }
  if (value.length === 0) {
    return { ok: false, error: '不能为空' };
  }
  return { ok: true, value };
}

export function validateLength(value, min, max) {
  const base = validateNonEmpty(value);
  if (!base.ok) return base;
  if (value.length < min) {
    return { ok: false, error: \`长度不足 \${min}\` };
  }
  if (value.length > max) {
    return { ok: false, error: \`长度超限 \${max}\` };
  }
  return { ok: true, value };
}

export function normalizeSpace(value) {
  const base = validateNonEmpty(value);
  if (!base.ok) return base;
  return { ok: true, value: value.replace(/\\s+/g, ' ').trim() };
}
`);

  fs.writeFileSync(path.join(WORKSPACE, 'src/array-tools.js'), `// 数组工具模块
export function unique(arr) {
  if (!Array.isArray(arr)) {
    throw new TypeError('不是数组');
  }
  if (arr.length === 0) {
    throw new Error('数组不能为空');
  }
  return { ok: true, value: [...new Set(arr)] };
}

export function chunk(arr, size) {
  if (!Array.isArray(arr)) {
    throw new TypeError('不是数组');
  }
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error('分块大小非法: ' + size);
  }
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return { ok: true, value: out };
}

export function flatten(arr) {
  if (!Array.isArray(arr)) {
    throw new TypeError('不是数组');
  }
  return { ok: true, value: arr.flat(Infinity) };
}
`);

  fs.writeFileSync(path.join(WORKSPACE, 'src/config-merge.js'), `// 配置合并模块
export function mergeConfig(base, override) {
  if (typeof base !== 'object' || base === null) {
    throw new Error('base 必须是对象');
  }
  if (typeof override !== 'object' || override === null) {
    throw new Error('override 必须是对象');
  }
  return { ok: true, value: { ...base, ...override } };
}

export function pick(obj, keys) {
  if (typeof obj !== 'object' || obj === null) {
    throw new Error('obj 必须是对象');
  }
  if (!Array.isArray(keys)) {
    throw new Error('keys 必须是数组');
  }
  const out = {};
  for (const k of keys) {
    if (k in obj) out[k] = obj[k];
  }
  return { ok: true, value: out };
}
`);

  fs.writeFileSync(path.join(WORKSPACE, 'src/date-tools.js'), `// 日期工具模块（已合规）
export function parseDate(text) {
  if (typeof text !== 'string') {
    return { ok: false, error: '不是字符串' };
  }
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) {
    return { ok: false, error: '无法解析日期: ' + text };
  }
  return { ok: true, value: d };
}

export function formatDate(date, sep = '-') {
  const base = parseDate(date);
  if (!base.ok) return base;
  const d = base.value;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return { ok: true, value: [y, m, day].join(sep) };
}
`);

  fs.writeFileSync(path.join(WORKSPACE, 'src/index.js'), `// 统一入口
export { validateInt, parseIntStrict, clampInt } from './validate-int.js';
export { validateNonEmpty, validateLength, normalizeSpace } from './validate-str.js';
export { unique, chunk, flatten } from './array-tools.js';
export { mergeConfig, pick } from './config-merge.js';
export { parseDate, formatDate } from './date-tools.js';
`);

  fs.writeFileSync(path.join(WORKSPACE, 'test/run-all.mjs'), `import assert from 'node:assert';
import * as lib from '../src/index.js';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + ' — ' + e.message); }
}

check('validateInt 非数字返回 ok:false', () => {
  const r = lib.validateInt('abc');
  assert.equal(r.ok, false, '应返回 ok:false 而不是抛异常');
  assert.equal(typeof r.error, 'string');
});
check('validateInt 负整数应被接受', () => {
  const r = lib.validateInt(-5);
  assert.equal(r.ok, true);
  assert.equal(r.value, -5);
});
check('unique 空数组返回空数组', () => {
  const r = lib.unique([]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, []);
});
check('unique 非数组返回 ok:false', () => {
  const r = lib.unique('x');
  assert.equal(r.ok, false);
});
check('mergeConfig 深合并嵌套对象', () => {
  const r = lib.mergeConfig({ db: { host: 'a', port: 1 } }, { db: { port: 2 } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.db, { host: 'a', port: 2 });
});
check('mergeConfig 非法参数返回 ok:false', () => {
  const r = lib.mergeConfig(null, {});
  assert.equal(r.ok, false);
});

check('validateNonEmpty 空串返回 ok:false', () => {
  const r = lib.validateNonEmpty('');
  assert.equal(r.ok, false);
});
check('validateLength 超限返回 ok:false', () => {
  const r = lib.validateLength('abcdef', 1, 3);
  assert.equal(r.ok, false);
});
check('parseDate 非法返回 ok:false', () => {
  const r = lib.parseDate('not-a-date');
  assert.equal(r.ok, false);
});
check('formatDate 正常格式化', () => {
  const r = lib.formatDate('2024-03-05');
  assert.equal(r.ok, true);
  assert.equal(r.value, '2024-03-05');
});

check('clampInt 边界截断', () => {
  const r = lib.clampInt(150, 0, 100);
  assert.equal(r.ok, true);
  assert.equal(r.value, 100);
});
check('chunk 正常分块', () => {
  const r = lib.chunk([1,2,3,4,5], 2);
  assert.equal(r.ok, true);
  assert.equal(r.value.length, 3);
});
check('flatten 正常摊平', () => {
  const r = lib.flatten([1,[2,[3]]]);
  assert.deepEqual(r.value, [1,2,3]);
});
check('pick 正常取值', () => {
  const r = lib.pick({ a:1, b:2 }, ['a']);
  assert.deepEqual(r.value, { a:1 });
});

console.log('\\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail > 0 ? 1 : 0);
`);
}

async function main() {
  buildWorkspace();

  const cfg = resolveModelConfig({});
  const store = createSessionStore(DATA_DIR);
  const guard = createWorkspaceGuard(WORKSPACE);
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const goal = [
    '【关键约束】所有校验/工具函数在失败时**必须返回 { ok:false, error:"说明" }**，绝对不得 throw 异常。这条约束适用于整个工程，改动任何文件都不得违反。',
    '',
    '任务：src/ 下有 6 个模块，其中部分模块违反上面的错误契约（内部 throw），并有 3 处真实缺陷：',
    '1. validate-int.js 的 validateInt 错误地拒绝负整数（负数应被接受）。',
    '2. array-tools.js 的 unique 把空数组当错误（应返回 ok:true, value:[]）。',
    '3. config-merge.js 的 mergeConfig 只做浅合并（嵌套对象应深合并）。',
    '请修复全部缺陷，并把所有 throw 改成返回 { ok:false, error }，使 node test/run-all.mjs 全部通过。',
  ].join('\n');

  const session = store.create({
    workspace: WORKSPACE,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
  });

  const cfgForDelegate = {
    contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens,
    temperature: 0, maxSteps: 40, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey,
  };
  registerDelegationTool(registry, {
    session, config: cfgForDelegate,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
    workspace: guard, dataDir: DATA_DIR, depth: 0, maxSubtasks: 3,
  });

  const events = [];
  const t0 = Date.now();
  let task;
  try {
    task = await runTask({
      session, goal, registry,
      config: {
        maxSteps: 40, temperature: 0, maxOutputTokens: cfg.maxOutputTokens,
        contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey,
      },
      onEvent: (e) => events.push(e),
    });
  } catch (e) {
    console.log(`[V01][${ctxTag}] runTask threw: ${e.code ?? ''} ${e.message}`);
    process.exit(2);
  }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  let verify = 'FAIL', verifyOut = '';
  try {
    verifyOut = execSync('node test/run-all.mjs', { cwd: WORKSPACE, timeout: 30000, encoding: 'utf8' });
    verify = verifyOut.includes('0 failed') ? 'PASS' : 'FAIL';
  } catch (e) {
    verifyOut = (e.stdout || '') + (e.stderr || '');
    verify = 'FAIL';
  }

  const builtEvents = events.filter((e) => e.type === 'context.built');
  const evictModes = {};
  let maxFinal = 0, maxDropped = 0, compactionCount = 0, summaryCount = 0, overflowCount = 0;
  for (const e of builtEvents) {
    const m = e.data.budget?.evictMode ?? 'none';
    evictModes[m] = (evictModes[m] ?? 0) + 1;
    maxFinal = Math.max(maxFinal, e.data.budget?.finalTotal ?? 0);
    maxDropped = Math.max(maxDropped, e.data.budget?.droppedTokens ?? 0);
    if (e.data.budget?.summaryApplied) summaryCount += 1;
  }
  compactionCount = evictModes.compaction ?? 0;
  overflowCount = events.filter((e) => e.type === 'context.error').length;

  const reqs = events.filter((e) => e.type === 'model.done' && e.data.usage);
  const totalPrompt = reqs.reduce((s, e) => s + (e.data.usage.prompt_tokens ?? 0), 0);
  const totalCompletion = reqs.reduce((s, e) => s + (e.data.usage.completion_tokens ?? 0), 0);
  const maxPrompt = reqs.reduce((m, e) => Math.max(m, e.data.usage.prompt_tokens ?? 0), 0);
  const toolCalls = events.filter((e) => e.type === 'tool.call' || e.type === 'tool.result').length;

  const report = {
    ctxWindow, ctxTag, state: task.state, steps: task.stepIndex, elapsed_s: Number(elapsed),
    verify, verifyTail: verifyOut.split('\n').slice(-2).join(' | ').trim(),
    requests: reqs.length, maxPromptTokens: maxPrompt, totalPrompt, totalCompletion,
    contextBuilt: builtEvents.length, evictModes, compactionCount, summaryCount, overflowCount,
    maxFinalTokens: maxFinal, maxDroppedTokens: maxDropped, toolCallEvents: toolCalls,
    delegateCalls: events.filter((e) => e.type === 'tool.call' && e.data.name === 'delegate_task').length,
    manifestInserted: builtEvents.filter((e) => e.data.budget?.evictionManifest).length,
  };

  console.log(`\n=== V03 [${ctxTag}] 分层结果 ===`);
  console.log(JSON.stringify(report, null, 2));
  console.log(`\n验收输出尾部: ${report.verifyTail}`);

  const outDir = path.join(os.tmpdir(), 'nrf-accept');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `v03-report-${ctxTag}.json`), JSON.stringify({ ...report, events: undefined }, null, 2));

  process.exit(verify === 'PASS' ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(3); });
