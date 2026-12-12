/**
 * R3 E2E — Default:
 *  Development: SparkLLM/Spark-X2.6-4B:q8_0
 *  Reviewer:    SparkLLM/Spark-X2.6-1.7B:q8_0
 *
 * 真跑一次  号码最终  返回 4B dev  几事件 + rev 1.7B
 * 	keys 反查 prints all 3 job fields
 */
import { runDualAgent } from '../core/task.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const ws = path.join(root, '.workbuddy/r3-ws');

fs.rmSync(ws, { recursive: true, force: true });
fs.mkdirSync(ws, { recursive: true });
const WORKSPACE = ws;
const DATA_DIR = ws;
fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });

const workspaceGuard = createWorkspaceGuard(WORKSPACE);
const baseConfig = {
  maxSteps: 20, temperature: 0, maxOutputTokens: 4096, contextWindow: 16384,
  timeoutMs: 300000, workspace: workspaceGuard, apiKey: '',
};

const devModel = { baseURL: 'http://127.0.0.1:11434/v1', model: 'SparkLLM/Spark-X2.6-4B:q8_0', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' };
const revModel = { baseURL: 'http://127.0.0.1:11434/v1', model: 'SparkLLM/Spark-X2.6-1.7B:q8_0', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' };
const devConfig = { ...baseConfig, model: devModel, dataDir: DATA_DIR };
const revConfig = { ...baseConfig, model: revModel, dataDir: DATA_DIR };

const evPool = [];
const t0 = Date.now();
const result = await runDualAgent({
  devGoal: `Dual-agent task. Implement:
- add src/cacheWithTtl.mjs: wraps cacheKey/md5v with ttl variant
- write test/cacheWithTtl.test.mjs exercising it
- final list of changed files + test results`,
  devCtx: { onEvent: (e) => { if (e.type === 'tool.call') evPool.push(e.payload?.name); } },
  revCtx: { onEvent: (e) => { if (e.type === 'tool.call') evPool.push(e.payload?.name); } },
  devConfig,
  revConfig,
  devTools: ['read_file'],
  revTools: ['read_file', 'search_project'],
});
const elapsed = (Date.now() - t0) / 1000;

console.log('=== R3 Dual Agent E2E (4B dev + 1.7B rev) ===');
console.log('Elapsed:', elapsed.toFixed(1), 's');
console.log('dev state:', result.devFirst?.result?.state ?? 'n/a', 'steps:', result.devFirst?.result?.stepIndex ?? 0);
console.log('rev state:', typeof result.revResult0, 'keys:', result.revResult0 ? Object.keys(result.revResult0).slice(0, 5) : '(none)');
console.log('dev2 state:', result.devSecond?.result?.state ?? 'n/a', 'steps:', result.devSecond?.result?.stepIndex ?? 0);
console.log('revDelta:', JSON.stringify(result.revDelta));
console.log('finalReport (total):', (result.finalReport ?? '').length);
console.log('protocol:', result.protocol);
console.log('_buildSummary:', JSON.stringify(result._buildSummary));
console.log('evPool length:', evPool.length, '| names:', evPool.join(', ') || '(none)');
console.log('src/ count:', fs.readdirSync(path.join(WORKSPACE, 'src')).length);
console.log('test/ count:', fs.readdirSync(path.join(WORKSPACE, 'test')).length);

fs.writeFileSync(path.join(ws, 'r3-dual-agent-result.json'), JSON.stringify({
  result, elapsed, evPool, srcCount: fs.readdirSync(path.join(WORKSPACE, 'src')).length,
}, null, 2));