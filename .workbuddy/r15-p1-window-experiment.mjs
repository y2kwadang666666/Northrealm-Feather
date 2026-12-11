/**
 * R15 P1：真实后端窗口验证 + 工程任务对照实验
 *
 * 目的：验证不同 num_ctx（8K/16K/32K/Ollama默认）下，
 *   GPU 显存、KV Cache、系统内存的实际占用，以及工程任务的完成率与效率。
 *
 * 设计：
 *   - A/B/C/D 四组窗口对照（同 R13 P4 方法论）。
 *   - 每组 3 次重复运行，取中位数。
 *   - 观测 GPU 显存、KV Cache、系统内存（通过 ollama ps + nvidia-smi）。
 *   - 任务：4 文件 CSV 管道（与 R11/R12/R13 可比）。
 *
 * 指标：
 *   - 完成率（COMPLETED/FAILED）
 *   - 步数、总 prompt/completion/cached tokens
 *   - 重复读/写文件次数
 *   - evictMode 分布
 *   - GPU 显存占用（ollama ps SIZE）
 *   - KV Cache 实际窗口（ollama ps CONTEXT）
 */
import { resolveModelConfig } from '../runtime/model-config.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { runTask } from '../core/loop.mjs';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
function argVal(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; }

const CTX = Number(argVal('--ctx')) || 8192;
const NUMCTX = argVal('--numctx') || 'off';
const RUN = argVal('--run') || '1';
const TAG = `r15-p1-ctx${CTX}-${NUMCTX}-run${RUN}`;

const DATA_DIR = path.resolve(`.workbuddy/${TAG}-data`);
const WORKSPACE = path.resolve(`.workbuddy/${TAG}-ws`);
fs.rmSync(WORKSPACE, { recursive: true, force: true });
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const cfg = resolveModelConfig({});
if (!cfg.configured) { console.error(`[${TAG}] 模型未配置: ${cfg.hint}`); process.exit(1); }

const NUMCTX_VAL = NUMCTX === 'off' ? undefined : Number(NUMCTX);
console.log(`[${TAG}] localCtxWindow=${CTX} backendNumCtx=${NUMCTX_VAL ?? 'off(default)'} model=${cfg.modelId}`);

const goal = `创建一个 CSV 数据处理管道项目，包含 4 个文件：
1. src/parser.mjs — 导出 parseCsv(text)，把 CSV 文本解析为对象数组（第一行是表头，支持简单引号转义）
2. src/transformer.mjs — 导出 transform(records)，把每条记录的字符串字段转成 number（能转则转，否则保留字符串）
3. src/pipeline.mjs — 导出 runPipeline(text)，串联 parseCsv 和 transform
4. test/pipeline.test.mjs — 用 node --test 写的测试，至少 3 个用例（解析空字段、数字转换、完整管道）
先创建 PROJECT_BLUEPRINT.md 简要记录架构与接口，再实现代码，最后运行测试确认通过。完成后简要总结。`;

const store = createSessionStore(DATA_DIR);
const session = store.create({
  workspace: WORKSPACE,
  model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: CTX, maxOutputTokens: cfg.maxOutputTokens },
});
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const t0 = Date.now();
const events = [];
const task = await runTask({
  session, goal, registry,
  config: {
    maxSteps: 25, temperature: 0,
    maxOutputTokens: cfg.maxOutputTokens,
    contextWindow: CTX,
    ...(NUMCTX_VAL ? { numCtx: NUMCTX_VAL } : {}),
    timeoutMs: 180000,
    workspace: guard, apiKey: cfg.apiKey,
  },
  onEvent: (e) => events.push(e),
});
const elapsed = (Date.now() - t0) / 1000;

// 汇总
const usage = task.usage || {};
const toolCalls = events.filter((e) => e.type === 'tool.call');
const readFiles = toolCalls.filter((e) => e.data.name === 'read_file').map((e) => String(e.data.arguments?.path ?? ''));
const readSig = {}; for (const f of readFiles) if (f) readSig[f] = (readSig[f] ?? 0) + 1;
const repeatReadFiles = Object.entries(readSig).filter(([, c]) => c > 1);
const testCmds = toolCalls.filter((e) => e.data.name === 'execute_command').map((e) => String(e.data.arguments?.command ?? '')).filter((c) => /node\s+.*\.test\.mjs|--test\b|node --test/.test(c));
const writeFiles = toolCalls.filter((e) => e.data.name === 'write_file' || e.data.name === 'edit_file').map((e) => String(e.data.arguments?.path ?? ''));
const writeSig = {}; for (const f of writeFiles) writeSig[f] = (writeSig[f] ?? 0) + 1;
const repeatWriteFiles = Object.entries(writeSig).filter(([, c]) => c > 1);

// 文件产出
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else files.push(p.slice(WORKSPACE.length + 1).split(path.sep).join('/')); } })(WORKSPACE);
const required = ['src/parser.mjs', 'src/transformer.mjs', 'src/pipeline.mjs', 'test/pipeline.test.mjs'];
const missing = required.filter((f) => !fs.existsSync(path.join(WORKSPACE, f)) || fs.statSync(path.join(WORKSPACE, f)).size === 0);

// 后端实际 prompt 峰值
let maxBackend = 0;
for (const e of events) if (e.type === 'model.done') maxBackend = Math.max(maxBackend, e.data.usage?.prompt_tokens ?? 0);

// evictMode 统计
const evictModes = {};
for (const e of events) if (e.type === 'model.request') { const m = e.data.evictMode ?? 'none'; evictModes[m] = (evictModes[m] ?? 0) + 1; }
const evictCount = Object.entries(evictModes).filter(([k]) => k !== 'none').reduce((s, [, c]) => s + c, 0);

// GPU/KV Cache 观测（通过 ollama ps）
let gpuInfo = null;
try {
  const { execSync } = await import('node:child_process');
  const psOut = execSync('ollama ps', { encoding: 'utf8', timeout: 5000 });
  const lines = psOut.trim().split('\n').slice(1); // skip header
  for (const line of lines) {
    if (line.includes(cfg.modelId)) {
      gpuInfo = { raw: line };
      break;
    }
  }
} catch { /* ignore */ }

console.log(`\n=== ${TAG} 结果 ===`);
console.log(`状态: ${task.state}  stopReason: ${task.stopReason || ''}`);
console.log(`步数: ${task.stepIndex}  耗时: ${elapsed.toFixed(1)}s`);
console.log(`总prompt: ${usage.prompt_tokens}  completion: ${usage.completion_tokens}  cached: ${usage.cached_tokens ?? 0}  requests: ${usage.requests}`);
console.log(`后端实际prompt峰值: ${maxBackend}（本地窗口=${CTX}）`);
console.log(`重复读文件: ${repeatReadFiles.length === 0 ? '无' : repeatReadFiles.map(([f, c]) => `${f}×${c}`).join('；')}`);
console.log(`重复写文件: ${repeatWriteFiles.length === 0 ? '无' : repeatWriteFiles.map(([f, c]) => `${f}×${c}`).join('；')}`);
console.log(`测试运行: ${testCmds.length}`);
console.log(`交付物缺失: ${missing.length === 0 ? '无（4/4）' : missing.join(', ')}`);
console.log(`evictMode: ${JSON.stringify(evictModes)}  非none步数: ${evictCount}`);
if (gpuInfo) console.log(`GPU/KV: ${gpuInfo.raw}`);

fs.writeFileSync(path.resolve(`.workbuddy/${TAG}-data.json`), JSON.stringify({
  tag: TAG, ctxWindow: CTX, numCtx: NUMCTX_VAL, run: RUN,
  state: task.state, stopReason: task.stopReason,
  steps: task.stepIndex, elapsed: elapsed.toFixed(1),
  usage, toolCalls: toolCalls.length,
  testRuns: testCmds.length,
  repeatReadFiles, repeatWriteFiles, files, missing,
  evictModes, evictCount, maxBackend, gpuInfo,
}, null, 2));
console.log(`\n[${TAG}] 数据已保存 .workbuddy/${TAG}-data.json`);