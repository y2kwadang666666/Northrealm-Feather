/**
 * B03：长日志与多文件分析（真实模型）
 * 目标：给定 3 个关联文件（日志+配置+说明），定位跨文件关联的唯一事实。
 * 验证：文件读取、信息关联、精确答案（不可猜测）。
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
const WORKSPACE = path.join(os.tmpdir(), 'nrf-accept-b03-workspace');
const DATA_DIR = path.join(os.tmpdir(), 'nrf-accept-b03-data');

fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// 唯一验证事实：部署密钥的过期时间
const SECRET_FACT = '2027-03-15T08:00:00Z';

// 日志文件（含干扰信息 + 关键线索）
const logLines = [];
for (let i = 0; i < 80; i++) {
  logLines.push(`2026-12-01T10:${String(Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}Z [INFO] service-${i%5} heartbeat ok`);
}
logLines.splice(40, 0, `2026-12-01T10:40:00Z [WARN] cert-rotation: key "deploy-key-7f3a" expires at ${SECRET_FACT}`);
logLines.splice(55, 0, `2026-12-01T10:55:00Z [INFO] cert-rotation: next rotation window opens 2026-12-15`);
fs.writeFileSync(path.join(WORKSPACE, 'app.log'), logLines.join('\n'));

// 配置文件
fs.writeFileSync(path.join(WORKSPACE, 'config.yaml'), [
  'service:',
  '  name: northrealm-api',
  '  port: 8443',
  'certificates:',
  '  primary: /etc/ssl/northrealm/server.crt',
  '  rotation_policy: annual',
  '  # NOTE: deploy key rotation tracked in ops calendar',
].join('\n'));

// 说明文件
fs.writeFileSync(path.join(WORKSPACE, 'README.md'), [
  '# Northrealm API',
  '',
  'Internal service. See app.log for runtime events.',
  'Certificate rotation is documented in the ops wiki.',
  'The deploy key (deploy-key-7f3a) was issued in January 2026.',
].join('\n'));

const cfg = resolveModelConfig({});
console.log(`[B03] model=${cfg.model} ctxWindow=${ctxWindow}`);

const store = createSessionStore(DATA_DIR);
const session = store.create({ workspace: WORKSPACE, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const goal = `阅读工作区中的所有文件（app.log, config.yaml, README.md），回答：deploy-key-7f3a 的精确过期时间是什么？只输出 ISO 8601 格式的时间戳。`;

const t0 = Date.now();
const events = [];
const task = await runTask({
  session, goal, registry,
  config: { maxSteps: 8, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey },
  onEvent: (e) => events.push(e),
});
const elapsed = Date.now() - t0;
const usageEvents = events.filter((e) => e.type === 'usage');
const lastUsage = usageEvents.length ? usageEvents[usageEvents.length - 1].data : {};
const toolCalls = events.filter((e) => e.type === 'tool.call').length;

const answer = task.result || '';
const found = answer.includes(SECRET_FACT);

console.log(`\n[B03 RESULT] state=${task.state} steps=${task.stepIndex} elapsed=${(elapsed/1000).toFixed(1)}s`);
console.log(`  prompt_tokens=${lastUsage.prompt_tokens ?? '?'} completion_tokens=${lastUsage.completion_tokens ?? '?'}`);
console.log(`  tool_calls=${toolCalls}`);
console.log(`  answer="${answer.slice(0, 100)}"`);
console.log(`  expected="${SECRET_FACT}"`);
console.log(`  found=${found}`);

const pass = task.state === 'COMPLETED' && found;
console.log(`\n[B03] ${pass ? 'PASS' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
