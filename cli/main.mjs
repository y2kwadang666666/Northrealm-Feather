#!/usr/bin/env node
/**
 * 【做什么】Feather CLI：run / chat / sessions / log / doctor，唯一交互入口。
 * 【为什么存在】P8 要求最小可用入口；且明确禁止为演示另写一套简化 Agent Loop。
 * 【如何实现】解析参数 → 组装 config → 调用 core/loop.runTask（与未来 UI 完全同一套 Core）。
 * 【与谁关联】core/loop、tools/*、storage/session、models/gateway。
 * 【不可破坏的约定】
 *   - 绝不打印 apiKey（只显示是否已配置）。
 *   - 必须真实反映任务终态（COMPLETED/FAILED/CANCELLED），不得美化。
 *   - Ctrl+C 必须触发取消并让任务落入 CANCELLED。
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { runTask, defaultSystemPrompt } from '../core/loop.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { TaskState } from '../core/contracts.mjs';

const VERSION = '0.1.0-dev';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { args[key] = true; }
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

function loadConfig(cliArgs) {
  const cfgPath = cliArgs.config ? path.resolve(cliArgs.config) : path.resolve('feather.json');
  let fileCfg = {};
  if (fs.existsSync(cfgPath)) {
    try { fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); }
    catch (e) { console.error(`配置解析失败 ${cfgPath}: ${e.message}`); process.exit(2); }
  }

  const baseURL = cliArgs['base-url'] ?? fileCfg.baseURL ?? process.env.FEATHER_BASE ?? 'http://127.0.0.1:8085/v1';
  const model = cliArgs.model ?? fileCfg.model ?? process.env.FEATHER_MODEL ?? '';
  const apiKey = process.env.FEATHER_KEY ?? fileCfg.apiKey ?? '';
  const contextWindow = Number(cliArgs['context-window'] ?? fileCfg.contextWindow ?? process.env.FEATHER_CONTEXT_WINDOW ?? 32768);
  const maxOutputTokens = Number(cliArgs['max-output'] ?? fileCfg.maxOutputTokens ?? 4096);
  const temperature = Number(cliArgs.temperature ?? fileCfg.temperature ?? 0);
  const maxSteps = Number(cliArgs['max-steps'] ?? fileCfg.maxSteps ?? 12);
  const timeoutMs = Number(cliArgs.timeout ?? fileCfg.requestTimeout ?? 120000);
  const workspace = path.resolve(cliArgs.workspace ?? fileCfg.workspace ?? process.cwd());

  if (!model) {
    console.error('缺少模型名。请在 feather.json 设置 model，或用 --model / FEATHER_MODEL 指定。');
    process.exit(2);
  }

  return {
    baseURL, model, apiKey, contextWindow, maxOutputTokens, temperature,
    maxSteps, timeoutMs, workspace, dataDir: path.resolve(fileCfg.dataDir ?? '.feather'),
    cfgPath,
  };
}

/** 构建一次运行所需的全部组件 */
function bootstrap(cfg) {
  const workspace = createWorkspaceGuard(cfg.workspace);
  const store = createSessionStore(cfg.dataDir);

  const registry = createToolRegistry({
    maxOutputChars: Number(process.env.FEATHER_MAX_TOOL_OUTPUT ?? 8000),
    artifactDir: path.join(cfg.dataDir, 'artifacts', '_pending'),
  });
  registerFsTools(registry);
  registerTerminalTools(registry);

  return { workspace, store, registry };
}

const STATUS_LABEL = {
  [TaskState.READY]: '待执行',
  [TaskState.RUNNING]: '执行中',
  [TaskState.WAITING]: '等待',
  [TaskState.COMPLETED]: '已完成',
  [TaskState.FAILED]: '失败',
  [TaskState.CANCELLED]: '已取消',
  [TaskState.INTERRUPTED]: '已中断',
};

/** 渲染事件 */
function makeRenderer({ quiet = false } = {}) {
  let wroteText = false;
  return (e) => {
    switch (e.type) {
      case 'model.delta':
        if (e.data.type === 'text') { process.stdout.write(e.data.delta); wroteText = true; }
        break;
      case 'step.started':
        if (!quiet) process.stdout.write(`\n\x1b[90m[step ${e.data.step}]\x1b[0m\n`);
        wroteText = false;
        break;
      case 'tool.call':
        if (!quiet) process.stdout.write(`\n\x1b[36m→ ${e.data.name}\x1b[0m ${JSON.stringify(e.data.arguments)}\n`);
        break;
      case 'tool.result': {
        if (quiet) break;
        const d = e.data;
        const color = d.outcome === 'COMPLETED' ? '\x1b[32m' : d.outcome === 'OUTCOME_UNKNOWN' ? '\x1b[33m' : '\x1b[31m';
        process.stdout.write(`${color}← ${d.outcome}\x1b[0m ${d.durationMs}ms${d.truncated ? ' (已截断)' : ''}\n`);
        break;
      }
      case 'model.retry':
        if (!quiet) process.stdout.write(`\n\x1b[33m[重试 ${e.data.attempt}] ${e.data.code}\x1b[0m\n`);
        break;
      case 'turn.no_progress':
        if (!quiet) process.stdout.write(`\n\x1b[31m[检测到无进展：同一调用重复 ${e.data.repeats} 次]\x1b[0m\n`);
        break;
      case 'context.error':
        if (!quiet) process.stdout.write(`\n\x1b[31m[上下文错误] ${JSON.stringify(e.data.error)}\x1b[0m\n`);
        break;
      case 'model.error':
        if (!quiet) process.stdout.write(`\n\x1b[31m[模型错误] ${JSON.stringify(e.data.error)}\x1b[0m\n`);
        break;
      default:
        break;
    }
  };
}

async function cmdRun(cfg, goal, opts) {
  const { workspace, store, registry } = bootstrap(cfg);
  const session = opts.session ? store.open(opts.session) : store.create({
    workspace: cfg.workspace,
    model: { baseURL: cfg.baseURL, model: cfg.model, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  if (!session) { console.error(`会话不存在: ${opts.session}`); process.exit(2); }
  session.artifactDir = store.artifactDirOf(session.id);

  const ac = new AbortController();
  const onSigint = () => { process.stdout.write('\n\x1b[33m[收到取消，正在停止…]\x1b[0m\n'); ac.abort(); };
  process.on('SIGINT', onSigint);

  process.stdout.write(`\x1b[90msession=${session.id} model=${cfg.model} window=${cfg.contextWindow} maxSteps=${cfg.maxSteps}\x1b[0m\n`);

  const task = await runTask({
    session, goal, registry,
    config: {
      contextWindow: cfg.contextWindow,
      maxOutputTokens: cfg.maxOutputTokens,
      temperature: cfg.temperature,
      maxSteps: cfg.maxSteps,
      timeoutMs: cfg.timeoutMs,
      workspace,
      apiKey: cfg.apiKey,
    },
    signal: ac.signal,
    onEvent: makeRenderer({ quiet: opts.quiet }),
  });

  process.off('SIGINT', onSigint);

  const label = STATUS_LABEL[task.state] ?? task.state;
  const color = task.state === TaskState.COMPLETED ? '\x1b[32m' : task.state === TaskState.CANCELLED ? '\x1b[33m' : '\x1b[31m';
  process.stdout.write(`\n\n${color}=== ${label} ===\x1b[0m  steps=${task.stepIndex}  stopReason=${task.stopReason ?? '-'}\n`);
  process.stdout.write(`session: ${session.id}\nlog: feather log ${session.id}\n`);
  return task;
}

async function cmdChat(cfg) {
  const { workspace, store, registry } = bootstrap(cfg);
  const session = store.create({
    workspace: cfg.workspace,
    model: { baseURL: cfg.baseURL, model: cfg.model, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  session.artifactDir = store.artifactDirOf(session.id);

  process.stdout.write(`\x1b[90mFeather ${VERSION} · session=${session.id}\nmodel=${cfg.model}  window=${cfg.contextWindow}\n输入任务，/exit 退出，/session 查看会话\n\x1b[0m\n`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = () => new Promise((r) => rl.question('\x1b[36m你 ›\x1b[0m ', r));

  while (true) {
    const line = (await ask()).trim();
    if (!line) continue;
    if (line === '/exit' || line === '/quit') break;
    if (line === '/session') {
      process.stdout.write(`session=${session.id}  消息数=${session.messages.length}\n`);
      continue;
    }
    await runTask({
      session, goal: line, registry,
      config: {
        contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens,
        temperature: cfg.temperature, maxSteps: cfg.maxSteps, timeoutMs: cfg.timeoutMs,
        workspace, apiKey: cfg.apiKey,
      },
      onEvent: makeRenderer(),
    });
    process.stdout.write('\n');
  }
  rl.close();
  process.stdout.write(`\n会话已保存: ${session.id}\n`);
}

function cmdSessions(cfg) {
  const store = createSessionStore(cfg.dataDir);
  const list = store.list();
  if (!list.length) { process.stdout.write('暂无会话\n'); return; }
  for (const s of list) {
    process.stdout.write(`${s.id}  ${s.createdAt ?? '-'}  ${s.model ?? '-'}\n`);
  }
}

function cmdLog(cfg, sessionId, tail) {
  const store = createSessionStore(cfg.dataDir);
  const session = store.open(sessionId);
  if (!session) { console.error(`会话不存在: ${sessionId}`); process.exit(2); }
  const { events, badLines } = session.events.readAll();
  const slice = tail ? events.slice(-tail) : events;
  for (const e of slice) {
    const brief = e.type === 'message'
      ? `${e.data.message.role}: ${String(e.data.message.content ?? '').slice(0, 120)}`
      : JSON.stringify(e.data).slice(0, 200);
    process.stdout.write(`${String(e.seq).padStart(4)} ${e.type.padEnd(16)} ${brief}\n`);
  }
  if (badLines) process.stdout.write(`\n⚠️ 有 ${badLines} 行损坏（已跳过）\n`);
  const msgs = session.messages.length;
  process.stdout.write(`\n消息 ${msgs} 条 · 最后任务状态 ${session.lastTask?.state ?? '-'}${session.recoveredFrom ? `（曾为 ${session.recoveredFrom}，已标记中断）` : ''}\n`);
}

async function cmdDoctor(cfg) {
  process.stdout.write(`配置: ${cfg.cfgPath}${fs.existsSync(cfg.cfgPath) ? '' : '（不存在，使用默认/环境变量）'}\n`);
  process.stdout.write(`baseURL: ${cfg.baseURL}\nmodel: ${cfg.model}\napiKey: ${cfg.apiKey ? '已配置（不显示）' : '未配置'}\n`);
  process.stdout.write(`workspace: ${cfg.workspace}\ncontextWindow: ${cfg.contextWindow}\n\n`);

  try {
    const r = await fetch(`${cfg.baseURL.replace(/\/+$/, '')}/models`);
    const j = await r.json();
    const ids = (j.data ?? []).map((m) => m.id);
    process.stdout.write(`模型服务: HTTP ${r.status} · 可用模型 ${ids.length} 个\n`);
    if (ids.length) process.stdout.write(`  ${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ' …' : ''}\n`);
    const found = (j.data ?? []).find((m) => m.id === cfg.model);
    if (!found) process.stdout.write(`  ⚠️ 配置的模型 "${cfg.model}" 不在服务列表中\n`);
    else if (found.max_model_len) process.stdout.write(`  max_model_len=${found.max_model_len}\n`);
  } catch (e) {
    process.stdout.write(`模型服务: 不可达 (${e.message})\n`);
    process.exitCode = 1;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const cmd = args._[0];

  if (!cmd || args.version || args.v) {
    process.stdout.write(`Feather Agent ${VERSION} — Northrealm Feather\n\n`);
    process.stdout.write('用法:\n');
    process.stdout.write('  feather run "<任务>" [--max-steps 12] [--workspace DIR] [--session ID]\n');
    process.stdout.write('  feather chat\n');
    process.stdout.write('  feather sessions\n');
    process.stdout.write('  feather log <sessionId> [--tail 50]\n');
    process.stdout.write('  feather doctor\n');
    process.stdout.write('\n配置: feather.json 或 FEATHER_BASE / FEATHER_MODEL / FEATHER_KEY\n');
    return;
  }

  const cfg = loadConfig(args);

  if (cmd === 'run') {
    const goal = args._.slice(1).join(' ').trim();
    if (!goal) { console.error('缺少任务内容: feather run "<任务>"'); process.exit(2); }
    const task = await cmdRun(cfg, goal, { session: args.session, quiet: !!args.quiet });
    process.exitCode = task.state === TaskState.COMPLETED ? 0 : 1;
  } else if (cmd === 'chat') {
    await cmdChat(cfg);
  } else if (cmd === 'sessions') {
    cmdSessions(cfg);
  } else if (cmd === 'log') {
    const id = args._[1];
    if (!id) { console.error('用法: feather log <sessionId>'); process.exit(2); }
    cmdLog(cfg, id, args.tail ? Number(args.tail) : undefined);
  } else if (cmd === 'doctor') {
    await cmdDoctor(cfg);
  } else {
    console.error(`未知命令: ${cmd}`);
    process.exit(2);
  }
}

main().catch((e) => { console.error('FATAL', e?.message ?? e); process.exit(1); });
