#!/usr/bin/env node
/**
 * 【做什么】Feather CLI：run / chat / sessions / log / doctor，唯一交互入口，中英文双语。
 * 【为什么存在】P8 要求最小可用入口；且明确禁止为演示另写一套简化 Agent Loop。
 * 【如何实现】解析参数 → 组装 config → 调用 core/loop.runTask（与未来 UI 完全同一套 Core）。
 *   所有面向用户的文字经 core/i18n 取值；语言按 --lang > 配置 language > 系统区域 > zh 判定。
 *   程序根由 runtime/appRoot 推导，配置/数据/日志都跟着程序走，不依赖 cwd。
 * 【与谁关联】core/loop、core/i18n、tools/*、storage/session、models/gateway、runtime/appRoot。
 * 【不可破坏的约定】
 *   - 绝不打印 apiKey（只显示是否已配置）。
 *   - 必须真实反映任务终态（COMPLETED/FAILED/CANCELLED），不得美化。
 *   - Ctrl+C 必须触发取消并让任务落入 CANCELLED。
 *   - doctor / sessions / log 在没有模型、模型离线时也必须可用（WO-002 §2.4）。
 *   - 语言只影响展示，绝不改变任何控制流。
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { runTask, resumeTask } from '../core/loop.mjs';
import { registerDelegationTool } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { resolveHome, homePaths, ensureWritableDirs } from '../runtime/appRoot.mjs';
import { createI18n, detectLang } from '../core/i18n.mjs';
import { TaskState } from '../core/contracts.mjs';

/** 版本号从 package.json 读，避免和发行包不一致 */
function readVersion() {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}
const VERSION = readVersion();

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

/**
 * 取值优先级：CLI 参数 > 环境变量（非空）> 配置文件 > 默认值。
 * 【为什么环境变量要压过配置】FEATHER_* 这类环境变量是"当前这一次运行的显式意图"
 *   （CI、临时切换端点、排查问题），必须能覆盖持久化的配置文件；否则一次改配置就再也没法临时覆盖。
 */
function pick(cliVal, envVal, cfgVal, def) {
  if (cliVal !== undefined && cliVal !== true) return cliVal;
  if (envVal !== undefined && envVal !== '') return envVal;
  if (cfgVal !== undefined && cfgVal !== '') return cfgVal;
  return def;
}

function loadConfig(cliArgs) {
  // 程序根由 runtime/appRoot 推导（env > 便携标记 > 代码根），绝不用 cwd
  const { home, source: homeSource } = resolveHome();
  const hp = homePaths(home);

  const cfgPath = cliArgs.config ? path.resolve(cliArgs.config) : hp.configFile;
  let fileCfg = {};
  if (fs.existsSync(cfgPath)) {
    try { fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); }
    catch (e) {
      // 此时 i18n 还没建立，用最简中英双语兜底，绝不用裸栈
      console.error(`配置解析失败 / Failed to parse config ${cfgPath}: ${e.message}`);
      process.exit(2);
    }
  }

  const baseURL = pick(cliArgs['base-url'], process.env.FEATHER_BASE, fileCfg.baseURL, 'http://127.0.0.1:8085/v1');
  const model = pick(cliArgs.model, process.env.FEATHER_MODEL, fileCfg.model, '');
  const apiKey = process.env.FEATHER_KEY || fileCfg.apiKey || '';
  const contextWindow = Number(pick(cliArgs['context-window'], process.env.FEATHER_CONTEXT_WINDOW, fileCfg.contextWindow, 32768));
  const maxOutputTokens = Number(cliArgs['max-output'] ?? fileCfg.maxOutputTokens ?? 4096);
  const temperature = Number(cliArgs.temperature ?? fileCfg.temperature ?? 0);
  const maxSteps = Number(cliArgs['max-steps'] ?? fileCfg.maxSteps ?? 12);
  const timeoutMs = Number(cliArgs.timeout ?? fileCfg.requestTimeout ?? 120000);
  // workspace 是"用户任务目录"，语义上就该是 cwd；dataDir 是"灵羽自己的数据"，必须跟着程序走
  const workspace = path.resolve(cliArgs.workspace ?? fileCfg.workspace ?? process.cwd());
  const dataDir = path.resolve(cliArgs['data-dir'] ?? fileCfg.dataDir ?? hp.dataDir);
  const lang = detectLang(cliArgs.lang === true ? undefined : cliArgs.lang ?? fileCfg.language);
  const commandPolicy = fileCfg.commandPolicy ?? { mode: 'deny-list' };

  // ── NRF-WO-004 核心能力开关 ──
  // 默认全开；基准对照组可用 --no-delegation / --no-working-set / --no-compaction 显式关闭
  // （parseArgs 把 --no-x 解析成 { 'no-x': true }）。
  const delegation = cliArgs['no-delegation'] ? false : (fileCfg.delegation !== false);
  const workingSet = cliArgs['no-working-set'] ? false : (fileCfg.workingSet !== false);
  const compaction = cliArgs['no-compaction'] ? false : (fileCfg.compaction !== false);
  // ── 最小命令授权（§P2.3）：--allow-commands "a,b,c" 用户显式授权的可信命令前缀 ──
  // 未授权时终端执行受黑名单最小拦截；授权仅在本进程内生效，由程序维护（非模型可自授予）。
  const allowCommands = cliArgs['allow-commands']
    ? String(cliArgs['allow-commands']).split(',').map((s) => s.trim()).filter(Boolean)
    : (Array.isArray(fileCfg.allowCommands) ? fileCfg.allowCommands : []);

  return {
    baseURL, model, apiKey, contextWindow, maxOutputTokens, temperature,
    maxSteps, timeoutMs, workspace, dataDir, cfgPath, lang,
    home, homeSource, logsDir: hp.logsDir, configDir: hp.configDir, commandPolicy,
    delegation, workingSet, compaction, allowCommands,
  };
}

/** 只有真正要调模型的命令才强制要求模型名 */
function requireModel(cfg, t) {
  if (cfg.model) return;
  console.error(t('err.noModel'));
  console.error(t('err.configPath', {
    path: cfg.cfgPath,
    suffix: fs.existsSync(cfg.cfgPath) ? '' : t('err.configMissingSuffix'),
  }));
  console.error(t('err.noModelHint'));
  process.exit(2);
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

/** 渲染事件（双语） */
function makeRenderer(t, { quiet = false } = {}) {
  return (e) => {
    switch (e.type) {
      case 'model.delta':
        if (e.data.type === 'text') process.stdout.write(e.data.delta);
        break;
      case 'step.started':
        if (!quiet) process.stdout.write(`\n\x1b[90m[${t('run.step', { n: e.data.step })}]\x1b[0m\n`);
        break;
      case 'tool.call':
        if (!quiet) process.stdout.write(`\n\x1b[36m→ ${t('run.toolCall', { name: e.data.name })}\x1b[0m ${JSON.stringify(e.data.arguments)}\n`);
        break;
      case 'tool.result': {
        if (quiet) break;
        const d = e.data;
        const color = d.outcome === 'COMPLETED' ? '\x1b[32m' : d.outcome === 'OUTCOME_UNKNOWN' ? '\x1b[33m' : '\x1b[31m';
        const shown = d.truncated ? ` (${t('run.truncated')})` : '';
        process.stdout.write(
          `${color}← ${t('run.toolResult', { outcome: d.outcome, ms: d.durationMs })}${shown}\x1b[0m\n`,
        );
        break;
      }
      case 'model.retry':
        if (!quiet) process.stdout.write(`\n\x1b[33m[${t('run.retry', { n: e.data.attempt, code: e.data.code })}]\x1b[0m\n`);
        break;
      case 'turn.no_progress':
        if (!quiet) process.stdout.write(`\n\x1b[31m[${t('run.noProgress', { n: e.data.repeats })}]\x1b[0m\n`);
        break;
      case 'context.error':
        if (!quiet) process.stdout.write(`\n\x1b[31m[${t('run.contextError')}] ${JSON.stringify(e.data.error)}\x1b[0m\n`);
        break;
      case 'model.error':
        if (!quiet) process.stdout.write(`\n\x1b[31m[${t('run.modelError')}] ${JSON.stringify(e.data.error)}\x1b[0m\n`);
        break;
      default:
        break;
    }
  };
}

const stateColor = (state) =>
  state === TaskState.COMPLETED ? '\x1b[32m' : state === TaskState.CANCELLED ? '\x1b[33m' : '\x1b[31m';

/**
 * 组装 runTask 需要的 config。
 * 【关键】workspace 必须传 runtime/paths 的**守卫对象**（提供 resolve/relative/root），
 *   不是字符串路径 —— 传字符串会让所有文件工具在运行时炸掉。
 */
function buildRunConfig(cfg, workspace) {
  // ── 最小命令授权（§P2.3）：把用户显式授权的命令前缀并入 commandPolicy.allow。
  //    授权由**程序**在进程内维护（来自 CLI/配置），模型无法自行授予；子任务原样继承。
  //    未授权时仍受黑名单最小拦截；授权 ≠ 操作系统级沙箱（已授权命令仍可访问当前用户有权限的资源）。
  const commandPolicy = {
    ...(cfg.commandPolicy ?? { mode: 'deny-list' }),
    ...(cfg.allowCommands?.length ? { allow: cfg.allowCommands } : {}),
  };
  return {
    contextWindow: cfg.contextWindow,
    maxOutputTokens: cfg.maxOutputTokens,
    temperature: cfg.temperature,
    maxSteps: cfg.maxSteps,
    timeoutMs: cfg.timeoutMs,
    workspace,
    apiKey: cfg.apiKey,
    commandPolicy,
    // ── NRF-WO-004 核心能力开关（默认开启；基准对照组可显式关闭）──
    // delegation：任务分层（delegate_task 工具 + 子任务走同一 drive）
    delegation: cfg.delegation !== false,
    // workingSet：注意力控制（Active Working Set 上下文管理）
    workingSet: cfg.workingSet !== false,
    // compaction：自适应语义压缩（压力触发）
    compaction: cfg.compaction !== false,
  };
}

function printSummary(task, session, t) {
  process.stdout.write(
    `\n\n${stateColor(task.state)}=== ${t('run.summary', {
      state: t(`state.${task.state}`),
      steps: task.stepIndex,
      reason: task.stopReason ?? t('common.none'),
    })} ===\x1b[0m\n`,
  );
  process.stdout.write(`${t('run.sessionLine', { id: session.id })}\n`);
  process.stdout.write(`${t('run.logLine', { id: session.id })}\n`);
}

async function cmdRun(cfg, goal, opts, t) {
  const { workspace, store, registry } = bootstrap(cfg);
  const session = opts.session ? store.open(opts.session) : store.create({
    workspace: cfg.workspace,
    model: { baseURL: cfg.baseURL, model: cfg.model, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  if (!session) { console.error(t('err.sessionNotFound', { id: opts.session })); process.exit(2); }
  session.artifactDir = store.artifactDirOf(session.id);

  // ── NRF-WO-004 任务分层：注册 delegate_task（仅顶层 run；子任务经 core/task 不再递归）──
  if (cfg.delegation) {
    registerDelegationTool(registry, {
      session,
      config: {
        ...buildRunConfig(cfg, workspace),
        maxOutputChars: Number(process.env.FEATHER_MAX_TOOL_OUTPUT ?? 8000),
      },
      model: session.meta.model,
      workspace,
      dataDir: cfg.dataDir,
      depth: 0,
    });
    if (!opts.quiet) {
      process.stdout.write(`\x1b[90m${t('run.delegationOn')}\x1b[0m\n`);
    }
  }

  const ac = new AbortController();
  const onSigint = () => { process.stdout.write(`\n\x1b[33m[${t('run.cancelling')}]\x1b[0m\n`); ac.abort(); };
  process.on('SIGINT', onSigint);

  process.stdout.write(`\x1b[90m${t('run.header', {
    session: session.id, model: cfg.model, window: cfg.contextWindow, maxSteps: cfg.maxSteps,
  })}\x1b[0m\n`);

  // 测试钩子：--abort-after-ms N 在 N 毫秒后走同一条 AbortController 取消路径。
  // 【为什么需要】Windows 上 child.kill('SIGINT') 会直接终止进程、不触发 JS 的 SIGINT 处理器，
  //   脚本无法投递真实 Ctrl+C。此钩子让自动化测试仍能覆盖"取消 → 杀进程树 → 落 CANCELLED"整链。
  let abortTimer = null;
  if (opts.abortAfterMs && Number(opts.abortAfterMs) > 0) {
    abortTimer = setTimeout(() => { ac.abort(); }, Number(opts.abortAfterMs));
  }

  const task = await runTask({
    session, goal, registry,
    config: buildRunConfig(cfg, workspace),
    signal: ac.signal,
    onEvent: makeRenderer(t, { quiet: opts.quiet }),
  });

  if (abortTimer) clearTimeout(abortTimer);
  process.off('SIGINT', onSigint);
  printSummary(task, session, t);
  return task;
}

async function cmdResume(cfg, taskId, opts, t) {
  const { workspace, store, registry } = bootstrap(cfg);
  // 续作必须能在所有会话里找到该任务
  const found = store.findTask(taskId);
  if (!found) { console.error(t('resume.notFound', { id: taskId })); process.exit(2); }

  const { session } = found;
  process.stdout.write(`\x1b[90m${t('resume.header', {
    taskId, state: t(`state.${found.task.state}`), steps: found.task.stepIndex,
  })}\x1b[0m\n`);

  const ac = new AbortController();
  const onSigint = () => { process.stdout.write(`\n\x1b[33m[${t('run.cancelling')}]\x1b[0m\n`); ac.abort(); };
  process.on('SIGINT', onSigint);

  const task = await resumeTask({
    session, task: found.task, registry,
    config: buildRunConfig(cfg, workspace),
    signal: ac.signal,
    onEvent: makeRenderer(t, { quiet: opts.quiet }),
  });

  process.off('SIGINT', onSigint);
  printSummary(task, session, t);
  return task;
}

async function cmdChat(cfg, t, setLang) {
  const { workspace, store, registry } = bootstrap(cfg);
  const session = store.create({
    workspace: cfg.workspace,
    model: { baseURL: cfg.baseURL, model: cfg.model, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens },
  });
  session.artifactDir = store.artifactDirOf(session.id);

  let tr = t;
  process.stdout.write(`\x1b[90m${tr('chat.header', { version: VERSION, session: session.id })}\n`);
  process.stdout.write(`${tr('chat.modelLine', { model: cfg.model, window: cfg.contextWindow })}\n`);
  process.stdout.write(`${tr('chat.tips')}\n\x1b[0m\n`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = () => new Promise((r) => rl.question(`\x1b[36m${tr('chat.prompt')}\x1b[0m `, r));

  const ac = new AbortController();
  const onSigint = () => { process.stdout.write(`\n\x1b[33m[${tr('run.cancelling')}]\x1b[0m\n`); ac.abort(); };
  process.on('SIGINT', onSigint);

  while (true) {
    const line = (await ask()).trim();
    ac.signal.aborted && ac.signal.throwIfAborted?.();
    if (!line) continue;
    if (line === '/exit' || line === '/quit') break;
    if (line === '/session') {
      process.stdout.write(`${tr('chat.sessionInfo', { id: session.id, n: session.messages.length })}\n`);
      continue;
    }
    if (line === '/lang') {
      const next = tr.lang === 'zh' ? 'en' : 'zh';
      tr = setLang(next);
      process.stdout.write(`${tr('chat.langSwitched')}\n`);
      continue;
    }
    await runTask({
      session, goal: line, registry,
      config: buildRunConfig(cfg, workspace),
      onEvent: makeRenderer(tr),
    });
    process.stdout.write('\n');
  }
  process.off('SIGINT', onSigint);
  rl.close();
  process.stdout.write(`\n${tr('chat.saved', { id: session.id })}\n`);
}

function cmdSessions(cfg, t) {
  const store = createSessionStore(cfg.dataDir);
  const list = store.list();
  if (!list.length) { process.stdout.write(`${t('sessions.empty')}\n`); return; }
  process.stdout.write(`${t('sessions.header', { n: list.length })}\n`);
  for (const s of list) {
    process.stdout.write(`${s.id}  ${s.createdAt ?? t('common.none')}  ${s.model ?? t('common.none')}\n`);
  }
}

function cmdLog(cfg, sessionId, tail, t) {
  const store = createSessionStore(cfg.dataDir);
  const session = store.open(sessionId);
  if (!session) { console.error(t('err.sessionNotFound', { id: sessionId })); process.exit(2); }
  const { events, badLines } = session.events.readAll();
  if (!events.length) { process.stdout.write(`${t('log.empty')}\n`); return; }
  const slice = tail ? events.slice(-tail) : events;
  for (const e of slice) {
    const brief = e.type === 'message'
      ? `${e.data.message.role}: ${String(e.data.message.content ?? '').slice(0, 120)}`
      : JSON.stringify(e.data).slice(0, 200);
    process.stdout.write(`${String(e.seq).padStart(4)} ${e.type.padEnd(16)} ${brief}\n`);
  }
  if (badLines) process.stdout.write(`\n⚠️ ${t('log.badLines', { n: badLines })}\n`);
  const recovered = session.recoveredFrom
    ? t('log.recovered', { from: t(`state.${session.recoveredFrom}`) })
    : '';
  process.stdout.write(`\n${t('log.summary', {
    n: session.messages.length,
    state: t(`state.${session.lastTask?.state ?? TaskState.READY}`),
  })}${recovered}\n`);
}

async function cmdDoctor(cfg, t) {
  process.stdout.write(`${t('doctor.home', { path: cfg.home, source: cfg.homeSource })}\n`);
  process.stdout.write(`${t('doctor.config', {
    path: cfg.cfgPath,
    suffix: fs.existsSync(cfg.cfgPath) ? '' : t('doctor.configMissing'),
  })}\n`);
  process.stdout.write(`${t('doctor.dataDir', { path: cfg.dataDir })}\n`);
  process.stdout.write(`${t('doctor.runtime', { version: `Node ${process.version} (bundled)` })}\n`);
  process.stdout.write(`${t('doctor.lang', { lang: cfg.lang })}\n`);
  process.stdout.write(`${t('doctor.baseURL', { url: cfg.baseURL })}\n`);
  process.stdout.write(`${t('doctor.model', { model: cfg.model || t('common.notConfigured') })}\n`);
  process.stdout.write(`${t('doctor.apiKey', { state: cfg.apiKey ? t('common.configured') : t('common.notConfigured') })}\n`);
  process.stdout.write(`${t('doctor.workspace', { path: cfg.workspace })}\n`);
  process.stdout.write(`${t('doctor.window', { n: cfg.contextWindow })}\n\n`);

  // 模型服务不可用不得让程序本身失败（WO-002 §2.4）
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const r = await fetch(`${cfg.baseURL.replace(/\/+$/, '')}/models`, { signal: ctrl.signal });
    clearTimeout(timer);
    const j = await r.json();
    const ids = (j.data ?? []).map((m) => m.id);
    process.stdout.write(`${t('doctor.modelService', { status: r.status, n: ids.length })}\n`);
    if (ids.length) process.stdout.write(`${t('doctor.modelList', { list: ids.slice(0, 8).join(', ') + (ids.length > 8 ? ' …' : '') })}\n`);
    if (!cfg.model) {
      process.stdout.write(`${t('doctor.modelEmptyHint', { model: ids[0] ?? '<model-id>' })}\n`);
    } else {
      const hit = (j.data ?? []).find((m) => m.id === cfg.model);
      if (!hit) process.stdout.write(`${t('doctor.modelNotFound', { model: cfg.model })}\n`);
      else if (hit.max_model_len) process.stdout.write(`${t('doctor.maxLen', { n: hit.max_model_len })}\n`);
    }
  } catch (e) {
    process.stdout.write(`${t('doctor.modelOffline', { msg: e.message })}\n`);
    process.stdout.write(`${t('doctor.modelOfflineHint')}\n`);
    process.exitCode = 0; // 模型离线不是灵羽自身故障
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const cmd = args._[0];

  const cfg = loadConfig(args);
  let lang = cfg.lang;
  const setLang = (l) => { lang = l; return createI18n(lang); };
  let t = createI18n(lang);

  if (!cmd || args.version || args.v || args.help || args.h) {
    process.stdout.write(`${t('app.name')} ${VERSION}\n\n`);
    process.stdout.write(`${t('help.usage')}\n`);
    process.stdout.write(`${t('help.run')}\n`);
    process.stdout.write(`${t('help.resume')}\n`);
    process.stdout.write(`${t('help.chat')}\n`);
    process.stdout.write(`${t('help.sessions')}\n`);
    process.stdout.write(`${t('help.log')}\n`);
    process.stdout.write(`${t('help.doctor')}\n`);
    process.stdout.write('  feather run "<task>" --abort-after-ms N   测试钩子：N 毫秒后触发取消\n');
    process.stdout.write(`\n${t('help.paths.title')}\n`);
    process.stdout.write(`${t('help.paths.home')}\n`);
    process.stdout.write(`${t('help.paths.data')}\n`);
    process.stdout.write(`${t('help.lang')}\n`);
    process.stdout.write(`\n${t('help.config')}\n`);
    return;
  }

  if (cmd === 'run' || cmd === 'chat' || cmd === 'resume') {
    // 可写性前置检查：目录不可写时给出人话错误，而不是让 fs 抛栈
    ensureWritableDirs(cfg.home);
    requireModel(cfg, t);
  }

  if (cmd === 'run') {
    const goal = args._.slice(1).join(' ').trim();
    if (!goal) { console.error(t('err.noGoal')); process.exit(2); }
    const task = await cmdRun(cfg, goal, { session: args.session, quiet: !!args.quiet, abortAfterMs: args['abort-after-ms'] }, t);
    process.exitCode = task.state === TaskState.COMPLETED ? 0 : 1;
  } else if (cmd === 'resume') {
    const id = args._[1];
    if (!id) { console.error('feather resume <taskId>'); process.exit(2); }
    const task = await cmdResume(cfg, id, { quiet: !!args.quiet }, t);
    process.exitCode = task.state === TaskState.COMPLETED ? 0 : 1;
  } else if (cmd === 'chat') {
    await cmdChat(cfg, t, setLang);
  } else if (cmd === 'sessions') {
    cmdSessions(cfg, t);
  } else if (cmd === 'log') {
    const id = args._[1];
    if (!id) { console.error(t('err.logUsage')); process.exit(2); }
    cmdLog(cfg, id, args.tail ? Number(args.tail) : undefined, t);
  } else if (cmd === 'doctor') {
    await cmdDoctor(cfg, t);
  } else {
    console.error(t('err.unknownCmd', { cmd }));
    process.exit(2);
  }
}

main().catch((e) => {
  console.error('FATAL', e?.message ?? e);
  // 绿色发行没有安装器，出问题时用户需要能贴给我们一份日志
  try {
    const { home } = resolveHome();
    const dir = homePaths(home).logsDir;
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `fatal-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    fs.writeFileSync(f, `${e?.stack ?? e?.message ?? String(e)}\n`, 'utf8');
    console.error(`Diagnostic log / 诊断日志: ${f}`);
  } catch {
    /* 日志写入失败不得掩盖原始错误 */
  }
  process.exit(1);
});
