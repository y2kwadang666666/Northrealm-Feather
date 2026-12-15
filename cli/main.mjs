// CLI entry point: parses arguments, loads config, runs tasks via the shared core.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerDocumentTools } from '../tools/document.mjs';
import { registerDocumentCreateTools } from '../tools/document-create.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { registerMemoryTools } from '../tools/memory.mjs';
import { registerBlueprintCheckTools } from '../tools/blueprint-check.mjs';
import { createHttpGetTool } from '../tools/http.mjs';
import { loadExtensions } from '../tools/extension.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { runTask, resumeTask } from '../core/loop.mjs';
import { registerDelegationTool, runDualAgent, summarizeDualUsage } from '../core/task.mjs';
import {
  createCompetition, loadCompetition, competitionExists, championIntro, competitionFeedback,
} from '../core/competition.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { resolveHome, homePaths, ensureWritableDirs } from '../runtime/appRoot.mjs';
import { resolveModelConfig, resolveModelByName, buildModelCapabilityProfile } from '../runtime/model-config.mjs';
import { planTaskAssignment, decideReviewRisk, resolveAdaptiveExecution } from '../core/adaptive.mjs';
import { createI18n, detectLang } from '../core/i18n.mjs';
import { TaskState } from '../core/contracts.mjs';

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

function pick(cliVal, envVal, cfgVal, def) {
  if (cliVal !== undefined && cliVal !== true) return cliVal;
  if (envVal !== undefined && envVal !== '') return envVal;
  if (cfgVal !== undefined && cfgVal !== '') return cfgVal;
  return def;
}

function loadConfig(cliArgs) {
  const { home, source: homeSource } = resolveHome();
  const hp = homePaths(home);

  const cfgPath = cliArgs.config ? path.resolve(cliArgs.config) : hp.configFile;
  let fileCfg = {};
  if (fs.existsSync(cfgPath)) {
    try { fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); }
    catch (e) {
      console.error(`配置解析失败 / Failed to parse config ${cfgPath}: ${e.message}`);
      process.exit(2);
    }
  }

  const mc = resolveModelConfig({
    cliBase: cliArgs['base-url'],
    cliModel: cliArgs.model,
    allowDefault: true,
  });
  const contextWindow = Number(pick(cliArgs['context-window'], process.env.FEATHER_CONTEXT_WINDOW, mc.contextWindow, 32768));
  const maxOutputTokens = Number(cliArgs['max-output'] ?? fileCfg.maxOutputTokens ?? mc.maxOutputTokens);
  const temperature = Number(cliArgs.temperature ?? fileCfg.temperature ?? mc.temperature);
  const baseURL = mc.baseURL;
  const model = mc.model;
  const apiKey = mc.apiKey;
  const maxSteps = Number(cliArgs['max-steps'] ?? fileCfg.maxSteps ?? 12);
  const timeoutMs = Number(cliArgs.timeout ?? fileCfg.requestTimeout ?? 120000);
  const workspace = path.resolve(cliArgs.workspace ?? fileCfg.workspace ?? process.cwd());
  const dataDir = path.resolve(cliArgs['data-dir'] ?? fileCfg.dataDir ?? hp.dataDir);
  const lang = detectLang(cliArgs.lang === true ? undefined : cliArgs.lang ?? fileCfg.language);
  const commandPolicy = fileCfg.commandPolicy ?? { mode: 'deny-list' };
  const persona = String(fileCfg.persona || '');

  const delegationRaw = cliArgs['no-delegation']
    ? 'off'
    : (cliArgs.delegation !== undefined ? cliArgs.delegation : fileCfg.delegation);
  const delegation =
    delegationRaw === false ? 'off'
    : delegationRaw === true ? 'on'
    : delegationRaw === 'off' || delegationRaw === 'on' || delegationRaw === 'auto' ? delegationRaw
    : 'on';
  const workingSet = cliArgs['no-working-set'] ? false : (fileCfg.workingSet !== false);
  const compaction = cliArgs['no-compaction'] ? false : (fileCfg.compaction !== false);
  const allowCommands = cliArgs['allow-commands']
    ? String(cliArgs['allow-commands']).split(',').map((s) => s.trim()).filter(Boolean)
    : (Array.isArray(fileCfg.allowCommands) ? fileCfg.allowCommands : []);

  return {
    baseURL, model, apiKey, contextWindow, maxOutputTokens, temperature,
    maxSteps, timeoutMs, workspace, dataDir, cfgPath, lang,
    home, homeSource, logsDir: hp.logsDir, configDir: hp.configDir, commandPolicy,
    delegation, workingSet, compaction, allowCommands, persona,
    models: Array.isArray(mc.models) ? mc.models : [],
    inspect: cliArgs.inspect === true,
  };
}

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

async function bootstrap(cfg) {
  const workspace = createWorkspaceGuard(cfg.workspace);
  const store = createSessionStore(cfg.dataDir);

  const registry = createToolRegistry({
    maxOutputChars: Number(process.env.FEATHER_MAX_TOOL_OUTPUT ?? 8000),
    artifactDir: path.join(cfg.dataDir, 'artifacts', '_pending'),
  });
  registerFsTools(registry);
  registerDocumentTools(registry);
  registerDocumentCreateTools(registry);
  registerTerminalTools(registry);
  registry.register(createHttpGetTool({ configObj: cfg }));
  registerMemoryTools(registry, { dataDir: cfg.dataDir, workspace });
  registerBlueprintCheckTools(registry, { workspace });

  const extDir = process.env.FEATHER_EXTENSIONS_DIR || path.join(cfg.dataDir, 'extensions');
  const extResult = await loadExtensions(extDir, registry, {
    onLog: (level, msg) => {
      if (level === 'error') console.error(`  ${msg}`);
      else process.stderr.write(`  [ext] ${msg}\n`);
    },
  });
  if (extResult.loaded.length) {
    process.stderr.write(`  [ext] 已加载 ${extResult.loaded.length} 个扩展工具: ${extResult.loaded.join(', ')}\n`);
  }

  return { workspace, store, registry };
}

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

function buildRunConfig(cfg, workspace) {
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
    dataDir: cfg.dataDir,
    apiKey: cfg.apiKey,
    commandPolicy,
    persona: cfg.persona || '',
    delegation: cfg.delegation !== false,
    workingSet: cfg.workingSet !== false,
    compaction: cfg.compaction !== false,
    taskIntent: cfg.inspect === true ? 'inspection' : undefined,
  };
}

export function shouldDelegate(goal) {
  const g = String(goal ?? '').trim();
  if (!g) return false;
  const len = [...g].length;
  const hasMultiObject =
    /、/.test(g)
    || /(两个|三个|多个|若干|各个|每个|所有|全部|不同).{0,6}(模块|文件|函数|类|目录|组件|配置|任务|部分|章节)/.test(g)
    || /\b(two|three|multiple|several|all|each|different|various)\s+\w*(module|file|function|class|dir|component|config|task|part|section)\b/i.test(g)
    || /分别/.test(g);
  const isLong = len >= 40;
  return hasMultiObject || isLong;
}

function printSummary(task, session, t) {
  const rawState = typeof task.state === 'object' ? 'FAILED' : (task.state || 'UNKNOWN');
  process.stdout.write(
    `\n\n${stateColor(rawState)}=== ${t('run.summary', {
      state: t(`state.${rawState}`) || rawState,
      steps: task.stepIndex ?? 0,
      reason: task.stopReason ?? t('common.none'),
    })} ===\x1b[0m\n`,
  );
  process.stdout.write(`${t('run.sessionLine', { id: session.id })}\n`);
  process.stdout.write(`${t('run.logLine', { id: session.id })}\n`);
}

async function cmdRun(cfg, goal, opts, t) {
  const { workspace, store, registry } = await bootstrap(cfg);

  let adaptive = null;
  const userChoseModel = !!(opts.model || opts.dualModel || opts.revModel);
  if (opts.adaptive !== false && !userChoseModel && Array.isArray(cfg.models) && cfg.models.length > 0) {
    const { probeModels } = await import('../runtime/model-config.mjs');
    const probe = {};
    const bases = [...new Set(cfg.models.map((m) => m.baseURL).filter(Boolean))];
    await Promise.all(bases.map(async (b) => {
      try { probe[b] = await probeModels(b, 2500); } catch { probe[b] = { ok: false, ids: [] }; }
    }));
    const profiles = buildModelCapabilityProfile({ models: cfg.models }, probe);
    const hints = {};
    if (opts.risk && ['low', 'med', 'high'].includes(opts.risk)) hints.risk = opts.risk;
    if (opts.difficulty && ['easy', 'hard'].includes(opts.difficulty)) hints.difficulty = opts.difficulty;
    adaptive = resolveAdaptiveExecution({ goal, profiles, hints });
    adaptive.probe = probe;
    if (!opts.quiet) {
      process.stdout.write(`\x1b[36m[adaptive] ${adaptive.zone}/${adaptive.risk} · ${adaptive.mode} · 执行=${adaptive.executorName || '(无可用模型)'}${adaptive.reviewerName ? ` · 审核=${adaptive.reviewerName}` : ''}\x1b[0m\n`);
      for (const r of adaptive.reasons) process.stdout.write(`\x1b[90m  · ${r}\x1b[0m\n`);
    }
  }

  const execSelector = (userChoseModel ? (opts.dualModel || opts.model) : (adaptive?.executorName)) || cfg.model;
  const execResolved = resolveModelByName(cfg, execSelector);
  const effectiveModel = {
    baseURL: execResolved?.baseURL || cfg.baseURL,
    model: execResolved?.modelId || execSelector,
    contextWindow: execResolved?.contextWindow || cfg.contextWindow,
    maxOutputTokens: execResolved?.maxOutputTokens || cfg.maxOutputTokens,
    provider: execResolved?.provider || cfg.provider || 'openai',
  };
  const session = opts.session ? store.open(opts.session) : store.create({
    workspace: cfg.workspace,
    model: effectiveModel,
  });
  if (!session) { console.error(t('err.sessionNotFound', { id: opts.session })); process.exit(2); }
  session.artifactDir = store.artifactDirOf(session.id);

  let delegationActive = false;
  if (cfg.delegation === 'on') {
    delegationActive = true;
  } else if (cfg.delegation === 'auto') {
    delegationActive = shouldDelegate(goal);
  }
  if (delegationActive) {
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
  let abortTimer = null;
  if (opts.abortAfterMs && Number(opts.abortAfterMs) > 0) {
    abortTimer = setTimeout(() => { ac.abort(); }, Number(opts.abortAfterMs));
  }
  const useDualAgent = !!opts.dualAgent || (adaptive?.mode === 'dual');
  if (useDualAgent) {
    const devGoal = goal;
    const dev0 = opts.dualModel || (adaptive?.executorName) || cfg.model;
    const rev0 = opts.revModel || (adaptive?.reviewerName) || cfg.model;
    const devResolved = resolveModelByName(cfg, dev0);
    const revResolved = resolveModelByName(cfg, rev0);
    if (!opts.quiet) {
      const dBase = devResolved?.baseURL || cfg.baseURL;
      const rBase = revResolved?.baseURL || cfg.baseURL;
      process.stdout.write(`\n\x1b[35m[dual-agent] dev=${dev0} (${dBase})  rev=${rev0} (${rBase})\x1b[0m\n`);
    }

    let champion = null;
    let comp = null;
    if (opts.champion) {
      const cid = opts.competitionId || `project-${path.basename(cfg.workspace?.root ?? process.cwd())}`;
      try {
        comp = competitionExists({ dataDir: cfg.dataDir, competitionId: cid })
          ? loadCompetition({ dataDir: cfg.dataDir, competitionId: cid })
          : createCompetition({
            dataDir: cfg.dataDir, competitionId: cid,
            projectId: path.basename(cfg.workspace?.root ?? ''),
            initialStars: Number(opts.initialStars) >= 1000 ? Number(opts.initialStars) : 1000,
            devModel: dev0, revModel: rev0,
          });
        champion = {
          devIntro: championIntro({ role: 'developer', devStars: comp.dev.stars, revStars: comp.rev.stars }),
          revIntro: championIntro({ role: 'reviewer', devStars: comp.dev.stars, revStars: comp.rev.stars }),
          devFeedback: competitionFeedback(comp, { role: 'developer' }),
          revFeedback: competitionFeedback(comp, { role: 'reviewer' }),
        };
        if (!opts.quiet) {
          process.stdout.write(`\x1b[35m[champion] ${comp.competitionId}  Developer ${comp.dev.stars} ★  vs  Reviewer ${comp.rev.stars} ★\x1b[0m\n`);
        }
      } catch (e) {
        process.stderr.write(`\x1b[31m[champion] ${e.message}\x1b[0m\n`);
      }
    }

    const mkRoleCfg = (mdl, resolved) => ({
      ...buildRunConfig(cfg, workspace),
      model: {
        baseURL: resolved?.baseURL || cfg.baseURL,
        model: resolved?.modelId || resolved?.model || mdl,
        contextWindow: Number(resolved?.contextWindow || cfg.contextWindow),
        maxOutputTokens: Number(resolved?.maxOutputTokens || cfg.maxOutputTokens),
        provider: resolved?.provider || cfg.provider || 'ollama',
      },
      apiKey: resolved ? (resolved.apiKey || '') : cfg.apiKey,
      reasoningEffort: resolved?.reasoningEffort,
      dataDir: cfg.dataDir,
    });
    const remediateExecutor = opts.remediateExecutor === 'reviewer' ? 'reviewer' : 'developer';
    if (!opts.quiet && remediateExecutor === 'reviewer') {
      process.stdout.write(`\x1b[35m[dual-agent] remediateExecutor=reviewer（用户授权 Reviewer 接管整改）\x1b[0m\n`);
    }
    const devRoleCfg073 = mkRoleCfg(dev0, devResolved);
    const revRoleCfg073 = mkRoleCfg(rev0, revResolved);
    const r3Result = await runDualAgent({
      devGoal,
      devConfig: devRoleCfg073,
      revConfig: revRoleCfg073,
      devReasoningEffort: devRoleCfg073.reasoningEffort,
      revReasoningEffort: revRoleCfg073.reasoningEffort,
      remediateExecutor,
      signal: ac.signal,
      ...(champion ? { champion } : {}),
    });
    if (!opts.quiet) {
      const d = r3Result._diag;
      if (d) {
        process.stdout.write(`\x1b[90m[dual-agent] dev tools=${d.dev.toolCount} maxSteps=${d.dev.maxSteps} | rev tools=${d.rev.toolCount} maxSteps=${d.rev.maxSteps}\x1b[0m\n`);
      }
      process.stdout.write(`\n\x1b[33m[dual-agent] finalReport (${(r3Result.finalReport ?? '').length} chars)\x1b[0m\n`);
      {
        const u = summarizeDualUsage(r3Result);
        process.stdout.write(`\x1b[90m[dual-agent] tokens: dev=${u.developer.total} rev=${u.reviewer.total} total=${u.total.total} (reqs dev=${u.developer.requests} rev=${u.reviewer.requests})\x1b[0m\n`);
      }
      process.stdout.write(`\x1b[90m[dual-agent] stars unchanged (only real verdicts move stars)\x1b[0m\n`);
      if (comp) {
        process.stdout.write(`\x1b[35m[champion] 赛后 ${comp.competitionId}: Developer ${comp.dev.stars} ★ / Reviewer ${comp.rev.stars} ★（裁决后才会变化）\x1b[0m\n`);
      }
    }
    printSummary({ state: r3Result.devFirst?.state, stopReason: r3Result.devFirst?.stopReason }, session, t);
    process.off('SIGINT', onSigint);
    if (abortTimer) clearTimeout(abortTimer);
    return { state: TaskState.COMPLETED, result: r3Result };
  }

  process.stdout.write(`\x1b[90m${t('run.header', {
    session: session.id, model: cfg.model, window: cfg.contextWindow, maxSteps: cfg.maxSteps,
  })}\x1b[0m\n`);

  const runCfg = buildRunConfig(cfg, workspace);
  if (execResolved) {
    runCfg.apiKey = execResolved.apiKey || '';
  }
  const task = await runTask({
    session, goal, registry,
    config: runCfg,
    signal: ac.signal,
    onEvent: makeRenderer(t, { quiet: opts.quiet }),
  });

  if (abortTimer) clearTimeout(abortTimer);
  process.off('SIGINT', onSigint);
  printSummary(task, session, t);
  return task;
}

async function cmdResume(cfg, taskId, opts, t) {
  const { workspace, store, registry } = await bootstrap(cfg);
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
  const { workspace, store, registry } = await bootstrap(cfg);
  const session = store.create({
    workspace: cfg.workspace,
    model: { baseURL: cfg.baseURL, model: cfg.model, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens, provider: cfg.provider || 'openai' },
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

async function cmdPlan(cfg, goal, opts, t) {
  const { probeModels } = await import('../runtime/model-config.mjs');
  const models = Array.isArray(cfg.models) ? cfg.models : [];

  const probe = {};
  const bases = [...new Set(models.map((m) => m.baseURL).filter(Boolean))];
  await Promise.all(bases.map(async (b) => {
    try { probe[b] = await probeModels(b, 3000); } catch { probe[b] = { ok: false, ids: [], error: 'probe error' }; }
  }));

  const profiles = buildModelCapabilityProfile({ models }, probe);

  process.stdout.write('── 模型能力档案 ──\n');
  if (profiles.length === 0) process.stdout.write('（未配置任何模型）\n');
  for (const p of profiles) {
    const paramTxt = p.paramKnown ? `${p.paramTotalB}B${p.modelType === 'moe' && p.paramActiveB ? ` (active ${p.paramActiveB}B)` : ''}` : 'unknown';
    process.stdout.write(
      `  ${p.name} [${p.location}/${p.modelType}] ${p.modelId}  参数=${paramTxt}  上下文=${p.contextWindow || '—'}  可用=${p.available}\n`,
    );
  }

  const hints = {};
  if (opts.risk && ['low', 'med', 'high'].includes(opts.risk)) hints.risk = opts.risk;
  if (opts.difficulty && ['easy', 'hard'].includes(opts.difficulty)) hints.difficulty = opts.difficulty;
  if (Number.isFinite(opts.fileCount) && opts.fileCount > 0) hints.fileCount = opts.fileCount;

  const plan = planTaskAssignment({ goal, profiles, hints });
  const review = decideReviewRisk({ zone: plan.zone, risk: plan.risk, strongModelAvailable: !!plan.cloudName });

  process.stdout.write('\n── 任务规划（本地优先）──\n');
  process.stdout.write(`  难度区: ${plan.zone}    风险: ${plan.risk}\n`);
  process.stdout.write(`  建议主模型: ${plan.primaryName ?? '（无可用模型）'}${plan.primaryModelId ? ` (${plan.primaryModelId})` : ''}\n`);
  process.stdout.write(`  是否建议升级云端: ${plan.upgradeToCloud ? `是 → ${plan.cloudName}` : '否'}\n`);
  process.stdout.write(`  是否建议独立审核: ${review.needsReview ? `是${review.useStrongerModel ? '（建议更强模型复核）' : ''}` : '否'}\n`);
  process.stdout.write('\n── 选择原因 ──\n');
  for (const r of plan.reasons) process.stdout.write(`  · ${r}\n`);
  if (review.needsReview) process.stdout.write(`  · ${review.reason}\n`);
  process.stdout.write('\n（以上为本地优先建议，未调用任何模型；实际施工仍由你确认后的命令执行）\n');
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
    process.exitCode = 0;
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
    ensureWritableDirs(cfg.home);
    requireModel(cfg, t);
  }

  if (cmd === 'run') {
    const goal = args._.slice(1).join(' ').trim();
    if (!goal) { console.error(t('err.noGoal')); process.exit(2); }
    const task = await cmdRun(cfg, goal, { session: args.session, quiet: !!args.quiet, abortAfterMs: args['abort-after-ms'], model: args.model, dualModel: args['dual-model'], revModel: args['rev-model'], dualAgent: !!args['dual-agent'], remediateExecutor: args['remediate-executor'], champion: !!args.champion, competitionId: args['competition-id'], initialStars: args['initial-stars'], adaptive: args.adaptive !== false && !args['no-adaptive'], risk: args.risk, difficulty: args.difficulty }, t);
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
  } else if (cmd === 'plan') {
    const goal = args._.slice(1).join(' ').trim();
    if (!goal) { console.error('feather plan "<goal>"'); process.exit(2); }
    await cmdPlan(cfg, goal, { risk: args.risk, difficulty: args.difficulty, fileCount: args['file-count'] ? Number(args['file-count']) : undefined }, t);
  } else {
    console.error(t('err.unknownCmd', { cmd }));
    process.exit(2);
  }
}

main().catch((e) => {
  console.error('FATAL', e?.message ?? e);
  try {
    const { home } = resolveHome();
    const dir = homePaths(home).logsDir;
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `fatal-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    fs.writeFileSync(f, `${e?.stack ?? e?.message ?? String(e)}\n`, 'utf8');
    console.error(`Diagnostic log / 诊断日志: ${f}`);
  } catch {
  }
  process.exit(1);
});
