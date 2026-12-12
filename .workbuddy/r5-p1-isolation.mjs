/**
 * R5-P1 — 单 Agent / 双 Agent Developer / 独立 Reviewer 三组隔离实验
 * 【目的】定位"3 步失败"是 Harness 差异还是模型能力。
 *   A 组：普通 runTask（全量工具）
 *   B 组：runDualAgent 的 Developer（同样全量工具）
 *   C 组：独立 Reviewer（只读工具，role=reviewer，审核预置缺陷）
 * 【纪律】三组使用相同模型、相同任务、相同初始工程、相同有效预算（maxSteps/contextWindow/maxOutputTokens）。
 * 【输出】每组真实 state / steps / 有效工具集 / 逐步 finishReason / 写入文件清单。
 */
import { runTask } from '../core/loop.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { registerDocumentTools } from '../tools/document.mjs';
import { registerDocumentCreateTools } from '../tools/document-create.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const BASE = path.join(root, '.workbuddy/r5-p1');
fs.rmSync(BASE, { recursive: true, force: true });

const MODEL = 'SparkLLM/Spark-X2.6-4B:q8_0';
const REV_MODEL = 'SparkLLM/Spark-X2.6-1.7B:q8_0';
const BUDGET = { maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, temperature: 0, timeoutMs: 240000 };

// ── 初始工程：TTL 缓存，含真实边界 bug（过期判断用 > 而非 >=，且过期后不清理）──
const SRC = `export function createTtlCache() {
  const store = new Map();
  return {
    set(key, value, ttlMs) {
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    get(key) {
      const e = store.get(key);
      if (!e) return undefined;
      // BUG: 边界应为 >= ；且过期后未删除 → 返回 stale 值
      if (Date.now() > e.expiresAt) return e.value;
      return e.value;
    },
    size() { return store.size; },
  };
}
`;
const TEST = `import { createTtlCache } from '../src/ttlcache.mjs';
export async function run() {
  const c = createTtlCache();
  c.set('k', 'v', 30);
  await new Promise((r) => setTimeout(r, 40));
  const afterExpiry = c.get('k');          // 期望 undefined
  const sizeAfter = c.size();              // 期望 0（过期应被清理）
  return { afterExpiry, sizeAfter, ok: afterExpiry === undefined && sizeAfter === 0 };
}
`;

const mkWorkspace = (name) => {
  const ws = path.join(BASE, name);
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src/ttlcache.mjs'), SRC);
  fs.writeFileSync(path.join(ws, 'test/ttlcache.run.mjs'), TEST);
  return ws;
};

const TASK = 'Fix the TTL cache bug in src/ttlcache.mjs: expired entries must return undefined and be removed from the store. Do not change the public API. Then run the test.';

function summarize(task, label) {
  const tools = task?._effectiveTools ?? [];
  const stepLog = task?._stepLog ?? [];
  return {
    label,
    model: task?._model ?? null,
    state: task?.state ?? 'n/a',
    stopReason: task?.stopReason ?? '',
    steps: task?.stepIndex ?? 0,
    toolCount: tools.length,
    tools: tools.slice(0, 12),
    stepLog,
    resultLen: typeof task?.result === 'string' ? task.result.length : 0,
    resultHead: (typeof task?.result === 'string' ? task.result : '').slice(0, 160),
    usage: task?.usage ?? null,
  };
}

const mkCfg = (ws, model, role) => ({
  ...BUDGET,
  workspace: createWorkspaceGuard(ws),
  dataDir: ws,
  maxOutputChars: 8000,
  model: { baseURL: 'http://127.0.0.1:11434/v1', model, contextWindow: BUDGET.contextWindow, maxOutputTokens: BUDGET.maxOutputTokens, provider: 'ollama' },
  role,
});

const mkFullRegistry = (ws, session) => {
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: session.artifactDir });
  registerFsTools(reg);
  registerTerminalTools(reg);
  registerDocumentTools(reg);
  registerDocumentCreateTools(reg);
  return reg;
};

const out = { model: MODEL, revModel: REV_MODEL, budget: BUDGET, task: TASK, groups: {} };

// ── A 组：普通 Agent（全量工具）──
{
  const ws = mkWorkspace('a');
  const cfg = mkCfg(ws, MODEL, 'developer');
  const store = createSessionStore(ws);
  const session = store.create({ workspace: cfg.workspace, model: cfg.model });
  const reg = mkFullRegistry(ws, session);
  const t0 = Date.now();
  const task = await runTask({ session, goal: TASK, registry: reg, config: cfg });
  task._effectiveTools = reg.list().map((x) => x.name);
  const files = fs.readdirSync(path.join(ws, 'src'));
  out.groups.A = { ...summarize(task, 'A:普通Agent'), elapsedS: +((Date.now() - t0) / 1000).toFixed(1), srcFiles: files };
  out.groups.A.srcAfter = fs.readFileSync(path.join(ws, 'src/ttlcache.mjs'), 'utf8');
}

// ── B 组：runDualAgent 的 Developer（同任务；Reviewer 结果忽略）──
{
  const ws = mkWorkspace('b');
  const cfg = mkCfg(ws, MODEL, 'developer');
  const t0 = Date.now();
  const r = await runDualAgent({
    devGoal: TASK,
    devCtx: {},
    revCtx: {},
    devConfig: cfg,
    revConfig: mkCfg(ws, REV_MODEL, 'reviewer'),
    revTools: ['read_file', 'list_directory', 'search_files'],
  });
  out.groups.B = {
    ...summarize(r.devFirst, 'B:双Agent的Developer'),
    elapsedS: +((Date.now() - t0) / 1000).toFixed(1),
    srcFiles: fs.readdirSync(path.join(ws, 'src')),
    diag: r._diag,
    revSummary: summarize(r.revResult0, 'B:Reviewer(忽略)'),
    protocol: r.protocol,
  };
  out.groups.B.srcAfter = fs.readFileSync(path.join(ws, 'src/ttlcache.mjs'), 'utf8');
}

// ── C 组：独立 Reviewer（只读，审核预置缺陷副本）──
{
  const ws = mkWorkspace('c');
  const cfg = mkCfg(ws, REV_MODEL, 'reviewer');
  const store = createSessionStore(ws);
  const session = store.create({ workspace: cfg.workspace, model: cfg.model });
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: session.artifactDir });
  registerFsTools(reg);
  const t0 = Date.now();
  const task = await runTask({
    session,
    goal: 'Read src/ttlcache.mjs and audit it against this requirement: expired entries must return undefined and be removed. Report findings concisely (id / severity / evidence / fix). If nothing is wrong, say so explicitly.',
    registry: reg,
    config: { ...cfg, role: 'reviewer', mode: 'review-only' },
  });
  task._effectiveTools = reg.list().map((x) => x.name);
  out.groups.C = { ...summarize(task, 'C:独立Reviewer'), elapsedS: +((Date.now() - t0) / 1000).toFixed(1) };
}

fs.writeFileSync(path.join(BASE, 'p1-result.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
