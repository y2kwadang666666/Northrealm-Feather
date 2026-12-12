import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { runTask } from '../core/loop.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

/**
 * 双 Agent E2E：Dev first → Rev independent → Dev second → combined report
 * 真实执行：Spark-X2.5-4B, 11434/ollama, 16384, fsea
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const ws = path.join(root, '.workbuddy/r17-dual-agent-ws');

fs.rmSync(ws, { recursive: true, force: true });
fs.mkdirSync(ws, { recursive: true });

const WORKSPACE = ws;
const DATA_DIR = ws;
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });

// 预置 DEV TARGET（工程小项目，Dev 用于 first 构建）
fs.writeFileSync(path.join(WORKSPACE, 'src/cache.mjs'), `import { createHash } from 'node:crypto';
export function cacheKey(prefix, n) { return prefix + ':' + n; }
export function md5v(s) { return createHash('md5').update(String(s)).digest('hex'); }
`);
fs.writeFileSync(path.join(WORKSPACE, 'test/cache.test.mjs'), `import { test } from 'node:test';
import assert from 'node:assert';
import { cacheKey, md5v } from '../src/cache.mjs';
test('cacheKey works', () => assert.strictEqual(cacheKey('k', 1), 'k:1'));
test('md5v works', () => assert.ok(md5v('abc').length === 32));
`);
fs.writeFileSync(path.join(WORKSPACE, 'src/index.mjs'), `export { cacheKey, md5v } from './cache.mjs';
`);

const workspaceGuard = createWorkspaceGuard(WORKSPACE);
const baseConfig = {
  maxSteps: 20, temperature: 0, maxOutputTokens: 4096, contextWindow: 16384,
  timeoutMs: 300000, workspace: workspaceGuard, apiKey: '',
};
const devModel = { baseURL: 'http://127.0.0.1:11434/v1', model: 'SparkLLM/Spark-X2.5-4B:latest', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' };
const devConfig = { ...baseConfig, model: devModel, dataDir: DATA_DIR };
const revConfig = { ...baseConfig, model: { baseURL: devModel.baseURL, model: 'SparkLLM/Spark-X2.5-1.7B:latest', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' }, dataDir: DATA_DIR };

const t0 = Date.now();
const result = await runDualAgent({
  devGoal: `Dual-agent task. Implement:
- add src/cacheWithTtl.mjs: wraps cacheKey/md5v with ttl variant
- write test/cacheWithTtl.test.mjs exercising it
- final list of changed files + test results`,
  devCtx: { onEvent: (e) => { if (e.type === 'tool.call') evPool.push(e.payload?.name); } },
  revCtx: { onEvent: (e) => {} },
  devConfig, revConfig,
  devTools: ['read_file'],
  revTools: ['read_file'],
});
const elapsed = (Date.now() - t0) / 1000;

const evPool = [];
console.log('=== Dual Agent E2E result ===');
console.log('State: COMPLETED?');
console.log('Elapsed:', elapsed.toFixed(1), 's');
console.log('devFirst:', result.devFirst?.result?.state ?? 'n/a', '| devFirst steps:', result.devFirst?.result?.stepIndex ?? 0);
console.log('revResult0:', typeof result.revResult0, 'keys:', result.revResult0 ? Object.keys(result.revResult0).slice(0, 5) : '(none)');
console.log('devSecond:', result.devSecond?.result?.state ?? 'n/a', '| devSecond steps:', result.devSecond?.result?.stepIndex ?? 0);
console.log('revDelta:', JSON.stringify(result.revDelta));
console.log('finalReport (total length):', (result.finalReport ?? '').length);
console.log('finalReport P3 first 200:', (result.finalReport ?? '').slice(0, 200));
console.log('protocol:', result.protocol, '| _buildSummary:', JSON.stringify(result._buildSummary));
console.log('src/ count:', fs.readdirSync(path.join(WORKSPACE, 'src')).length);
console.log('test/ count:', fs.readdirSync(path.join(WORKSPACE, 'test')).length);
fs.writeFileSync(path.join(ws, 'r17-dual-agent-result.json'), JSON.stringify({ result, elapsed, evPool }, null, 2));