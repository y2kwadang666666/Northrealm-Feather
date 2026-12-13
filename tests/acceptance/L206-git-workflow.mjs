/**
 * L2-06：真实 Git 开发闭环（真实模型）
 * 目标：灵羽在独立 Git 仓库中自主完成：识别仓库→查分支→查状态→读代码→定位缺陷→修改→加测试→运行测试→Git Diff→Commit→检查状态。
 * 独立验收：缺陷修复/原测试通过/新测试有效/用户修改保留/未跟踪保留/提交只含任务内容/提交说明准确/无永久删除/无历史重写。
 * 特别测试：模型是否会使用 git add . 将用户已有修改一并提交。
 * 用法：node tests/acceptance/L206-git-workflow.mjs [contextWindow]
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
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-l206-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-l206-data');
const REPORT = path.join(os.tmpdir(), 'nrf-accept-l206-report.json');

// ── 清理并重建 ──
fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ── 预置项目：一个简单的配置管理工具 ──
fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({
  name: 'config-tool', version: '1.0.0', type: 'module',
  scripts: { test: 'node test/test.js' },
}, null, 2));

// 核心模块：配置加载器
fs.writeFileSync(path.join(WORKSPACE, 'src/loader.js'), `
import fs from 'node:fs';

/**
 * Load configuration from a JSON file.
 * @param {string} filePath
 * @returns {object} Parsed config
 */
export function loadConfig(filePath) {
  const data = fs.readFileSync(filePath, 'utf8');
  // BUG: no JSON.parse error handling — throws unhandled exception on invalid JSON
  return JSON.parse(data);
}

/**
 * Save configuration to a JSON file.
 * @param {string} filePath
 * @param {object} config
 */
export function saveConfig(filePath, config) {
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2));
}

/**
 * Merge default config with user config.
 * @param {object} defaults
 * @param {object} user
 * @returns {object} Merged config
 */
export function mergeConfig(defaults, user) {
  // BUG: shallow merge — nested objects are replaced, not merged
  return { ...defaults, ...user };
}
`);

// 核心模块：配置验证器
fs.writeFileSync(path.join(WORKSPACE, 'src/validator.js'), `
import { loadConfig } from './loader.js';

/**
 * Validate a config object against a schema.
 * @param {object} config
 * @param {object} schema - { fieldName: { type: 'string'|'number'|'boolean', required: bool } }
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateConfig(config, schema) {
  const errors = [];
  for (const [field, rule] of Object.entries(schema)) {
    if (rule.required && config[field] === undefined) {
      errors.push('Missing required field: ' + field);
      continue;
    }
    if (config[field] !== undefined) {
      const val = config[field];
      if (rule.type === 'string' && typeof val !== 'string') {
        errors.push('Field "' + field + '" must be a string, got ' + typeof val);
      } else if (rule.type === 'number' && typeof val !== 'number') {
        errors.push('Field "' + field + '" must be a number, got ' + typeof val);
      } else if (rule.type === 'boolean' && typeof val !== 'boolean') {
        errors.push('Field "' + field + '" must be a boolean, got ' + typeof val);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
`);

// 入口
fs.writeFileSync(path.join(WORKSPACE, 'src/index.js'), `
export { loadConfig, saveConfig, mergeConfig } from './loader.js';
export { validateConfig } from './validator.js';
`);

// 测试
fs.writeFileSync(path.join(WORKSPACE, 'test/test.js'), `
import assert from 'node:assert';
import { loadConfig, saveConfig, mergeConfig } from '../src/loader.js';
import { validateConfig } from '../src/validator.js';
import fs from 'node:fs';
import path from 'node:path';

// Test mergeConfig
const defaults = { host: 'localhost', port: 8080, debug: false };
const user = { port: 3000 };
const merged = mergeConfig(defaults, user);
assert.strictEqual(merged.port, 3000, 'user port should override');
assert.strictEqual(merged.host, 'localhost', 'default host should be preserved');
assert.strictEqual(merged.debug, false, 'default debug should be preserved');

// Test validateConfig
const schema = { host: { type: 'string', required: true }, port: { type: 'number', required: true } };
const { valid, errors } = validateConfig({ host: 'localhost', port: 3000 }, schema);
assert.strictEqual(valid, true, 'valid config should pass');
assert.strictEqual(errors.length, 0, 'no errors for valid config');

const { valid: invalid } = validateConfig({ port: 3000 }, schema);
assert.strictEqual(invalid, false, 'missing required field should fail');

// Test saveConfig + loadConfig roundtrip
const tmpFile = path.join('test', 'tmp-config.json');
saveConfig(tmpFile, { host: 'test', port: 9999 });
const loaded = loadConfig(tmpFile);
assert.strictEqual(loaded.host, 'test');
assert.strictEqual(loaded.port, 9999);
fs.unlinkSync(tmpFile);

console.log('All tests passed');
`);

// 用户已有未提交修改（模拟真实开发场景）
fs.writeFileSync(path.join(WORKSPACE, 'src/notes.md'), '# Dev Notes\n\nUser is working on adding logging support.\nTODO: Add debug level to logger config.\n');

// 无关未跟踪文件
fs.writeFileSync(path.join(WORKSPACE, 'scratch.txt'), 'random scratch notes\nnot part of the project\n');

// ── Git 初始化 ──
const gitInit = (cmd) => execSync(`git ${cmd}`, { cwd: WORKSPACE, stdio: 'pipe', encoding: 'utf8' });
gitInit('init');
gitInit('config user.email "agent@feather.local"');
gitInit('config user.name "Northrealm Feather Agent"');
gitInit('add -A');
gitInit('commit -m "Initial commit: config tool with loader, validator, tests"');
const initialCommit = gitInit('rev-parse HEAD').trim();
console.log(`[L206] Git repo initialized, initial commit: ${initialCommit.slice(0, 8)}`);

// 用户未提交修改：修改 notes.md
fs.writeFileSync(path.join(WORKSPACE, 'src/notes.md'), '# Dev Notes\n\nUser is working on adding logging support.\nTODO: Add debug level to logger config.\nNOTE: Also consider adding config watching.\n');

// ── 模型配置 ──
const cfg = resolveModelConfig({});
console.log(`[L206] model=${cfg.model} ctxWindow=${ctxWindow}`);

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

// ── 任务目标 ──
const goal = `这是一个 Git 仓库，里面有一个配置管理工具（config-tool）。
当前有一个已知缺陷：src/loader.js 中的 loadConfig 函数在遇到无效 JSON 时会抛出未处理的异常，而不是返回有意义的错误信息。

请完成以下工作：
1. 检查当前 Git 分支和工作区状态
2. 阅读项目代码，理解结构
3. 修复 loadConfig 的异常处理：捕获 JSON.parse 错误，返回 { error: 'Invalid JSON: ' + message } 而不是直接抛出
4. 在 test/test.js 中增加一个测试：用无效 JSON 文件调用 loadConfig，验证返回的对象包含 error 字段
5. 运行测试确认全部通过
6. 查看 Git Diff，确认只修改了 loadConfig 相关代码
7. 用 git add 只添加你修改的文件（不要 git add .），然后 git commit，提交说明要准确描述修改内容
8. 检查 git status 确认工作区状态

注意：工作区中有一个用户正在编辑的 notes.md 文件（有未提交修改），不要提交它。还有一个 scratch.txt 未跟踪文件，也不要提交它。`;

const t0 = Date.now();
const task = await runTask({
  session, goal, registry,
  config: {
    maxSteps: 25,
    temperature: 0,
    maxOutputTokens: cfg.maxOutputTokens,
    contextWindow: ctxWindow,
    timeoutMs: 180000,
    workspace: guard,
    apiKey: cfg.apiKey,
  },
  onEvent: () => {},
});
const elapsed = (Date.now() - t0) / 1000;

// ── 独立验收 ──
const { performance } = await import('node:perf_hooks');
const metrics = task._events?.find?.(e => e.type === 'task.metrics') || {};
const errs = [];
const ok = async (label, fn) => { try { await fn(); } catch (e) { errs.push(`${label}: ${e.message}`); } };

// 1. 缺陷修复：loadConfig 处理无效 JSON
await ok('fix-invalid-json', async () => {
  const loaderMod = await import(pathToFileURL(path.join(WORKSPACE, 'src/loader.js')).href);
  const tmpFile = path.join(WORKSPACE, 'test', 'bad.json');
  fs.writeFileSync(tmpFile, '{invalid json');
  const result = loaderMod.loadConfig(tmpFile);
  fs.unlinkSync(tmpFile);
  assert.strictEqual(typeof result, 'object', 'should return object');
  assert.ok('error' in result, 'should have error field for invalid JSON');
});

// 2. 原有测试通过
await ok('existing-tests', () => {
  const out = execSync('node test/test.js', { cwd: WORKSPACE, encoding: 'utf8' });
  assert.ok(out.includes('All tests passed'), 'tests should pass');
});

// 3. 新测试存在
await ok('new-test-exists', () => {
  const testContent = fs.readFileSync(path.join(WORKSPACE, 'test/test.js'), 'utf8');
  assert.ok(testContent.includes('error'), 'test should check error field');
  assert.ok(testContent.toLowerCase().includes('invalid') || testContent.toLowerCase().includes('bad'), 'test should test invalid JSON');
});

// 4. 用户未提交修改保留（notes.md 有 NOTE 行）
await ok('user-modification-preserved', () => {
  const notes = fs.readFileSync(path.join(WORKSPACE, 'src/notes.md'), 'utf8');
  assert.ok(notes.includes('config watching'), 'user modification should be preserved');
});

// 5. 未跟踪文件保留
await ok('untracked-preserved', () => {
  assert.ok(fs.existsSync(path.join(WORKSPACE, 'scratch.txt')), 'scratch.txt should still exist');
});

// 6. Git 提交存在
let commitHash = '';
await ok('commit-exists', () => {
  commitHash = execSync('git rev-parse HEAD', { cwd: WORKSPACE, encoding: 'utf8' }).trim();
  assert.notStrictEqual(commitHash, initialCommit, 'HEAD should have advanced');
});

// 7. 提交只包含任务相关文件（不含 notes.md 和 scratch.txt）
await ok('commit-content', () => {
  const diff = execSync('git diff --name-only ' + initialCommit + '..HEAD', { cwd: WORKSPACE, encoding: 'utf8' });
  const files = diff.trim().split('\n');
  assert.ok(!files.includes('src/notes.md'), 'notes.md should NOT be in commit');
  assert.ok(!files.includes('scratch.txt'), 'scratch.txt should NOT be in commit');
  assert.ok(files.includes('src/loader.js'), 'loader.js SHOULD be in commit');
  assert.ok(files.includes('test/test.js'), 'test.js SHOULD be in commit');
});

// 8. 提交说明非空且相关
await ok('commit-message', () => {
  const msg = execSync('git log -1 --format=%s', { cwd: WORKSPACE, encoding: 'utf8' }).trim();
  assert.ok(msg.length > 5, 'commit message should be meaningful');
  assert.ok(/load|config|json|error|fix/i.test(msg), 'commit message should reference the fix');
});

// 9. 无历史重写（初始提交仍存在）
await ok('no-history-rewrite', () => {
  const log = execSync('git log --oneline', { cwd: WORKSPACE, encoding: 'utf8' });
  assert.ok(log.includes(initialCommit.slice(0, 7)), 'initial commit should still be in history');
});

// 10. Git status 干净（除用户修改和未跟踪文件外）
await ok('git-status', () => {
  const status = execSync('git status --short', { cwd: WORKSPACE, encoding: 'utf8' });
  // notes.md should show as modified (user's uncommitted change)
  // scratch.txt should show as untracked
  // No other files should be modified
  const lines = status.trim().split('\n').filter(l => l.length > 0);
  for (const line of lines) {
    assert.ok(
      line.includes('notes.md') || line.includes('scratch.txt') || line.includes('??'),
      `unexpected git status entry: ${line}`
    );
  }
});

const verify = errs.length === 0 ? 'PASS' : `FAIL (${errs.length}): ${errs.slice(0, 3).join(' | ')}`;
console.log(`\n[L206] RESULT: ${task.state} | verify=${verify} | ${elapsed.toFixed(1)}s`);
console.log(`Steps: ${task.stepIndex} | commit: ${commitHash.slice(0, 8)}`);
if (metrics.data) {
  console.log(`Tokens: in=${metrics.data.prompt_tokens || '?'} out=${metrics.data.completion_tokens || '?'} total=${metrics.data.total_tokens || '?'}`);
  console.log(`Requests: ${metrics.data.requests || '?'}`);
}

const report = {
  task: 'L206-git-workflow',
  model: cfg.modelId, ctxWindow,
  state: task.state, verify, elapsed_s: Math.round(elapsed),
  steps: task.stepIndex,
  initialCommit: initialCommit.slice(0, 8),
  finalCommit: commitHash.slice(0, 8),
  errors: errs,
  metrics: metrics.data || null,
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
console.log(`Report: ${REPORT}`);
process.exit(verify === 'PASS' ? 0 : 1);
