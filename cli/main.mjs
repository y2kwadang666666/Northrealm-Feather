#!/usr/bin/env node
/**
 * 【做什么】Feather CLI：run / chat / sessions / log / doctor，唯一交互入口，中英文双语。
 * 【为什么存在】P8 要求最小可用入口；且明确禁止为演示另写一套简化 Agent Loop。
 * 【如何实现】解析参数 → 组装 config → 调用 core/loop.runTask（与未来 UI 完全同一套 Core）。
 * 所有面向用户的文字经 core/i18n 取值；语言按 --lang > 配置 language > 系统区域 > zh 判定。
 * 程序根由 runtime/appRoot 推导，配置/数据/日志都跟着程序走，不依赖 cwd。
 * 【与谁关联】core/loop、core/i18n、tools/*storage/session、models/gateway、runtime/appRoot。
 * 【不可破坏的约定】
 * - 绝不打印 apiKey（只显示是否已配置）。
 * - 必须真实反映任务终态（COMPLETED/FAILED/CANCELLED），不得美化。
 * - Ctrl+C 必须触发取消并让任务落入 CANCELLED。
 * - doctor / sessions / log 在没有模型、模型离线时也必须可用。
 * - 语言只影响展示，绝不改变任何控制流。
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerDocumentTools } from '../tools/document.mjs';
import { registerDocumentCreateTools } from '../tools/document-create.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
// 【做什么】把浏览器渲染能力加入 CLI 全量工具集。
// 【为什么】CLI 与 GUI 必须共享同一创作能力，纯文本模型也能靠 render_preview 的文本证据交付 SVG/HTML 作品。
// 【关联】与 gui/server.mjs createRegistry 的注册集合保持一致。
import { registerRenderTools } from '../tools/render.mjs';
// code_intel：统一代码智能查询（符号/定义/引用/导入/诊断），让 CLI 的 Agent 也能少读源码多查结构。
// 静态词法索引为主，无语言服务器时如实降级，不侵入用户配置。
import { registerCodeIntelTools } from '../tools/code-intel.mjs';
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
import { resolveModelConfig, resolveModelByName, buildModelCapabilityProfile, ensureDefaultConfig } from '../runtime/model-config.mjs';
import { planTaskAssignment, decideReviewRisk, resolveAdaptiveExecution } from '../core/adaptive.mjs';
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
 * （CI、临时切换端点、排查问题），必须能覆盖持久化的配置文件；否则一次改配置就再也没法临时覆盖。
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

 // 模型配置统一解析
 // CLI 是产品入口，allowDefault=true：无有效配置时保留通用端点兜底（向后兼容），
 // 与 scripts/* 共用同一解析优先级（cli > env > config）。
  const mc = resolveModelConfig({
    cliBase: cliArgs['base-url'],
    cliModel: cliArgs.model,
    allowDefault: true,
  });
 // context-window 仍支持 CLI/env 覆盖（mc 只取 config 文件的 contextWindow），保持原有优先级
  const contextWindow = Number(pick(cliArgs['context-window'], process.env.FEATHER_CONTEXT_WINDOW, mc.contextWindow, 32768));
  const maxOutputTokens = Number(cliArgs['max-output'] ?? fileCfg.maxOutputTokens ?? mc.maxOutputTokens);
  const temperature = Number(cliArgs.temperature ?? fileCfg.temperature ?? mc.temperature);
  const baseURL = mc.baseURL;
  const model = mc.model;
  const apiKey = mc.apiKey;
  const maxSteps = Number(cliArgs['max-steps'] ?? fileCfg.maxSteps ?? 12);
  const timeoutMs = Number(cliArgs.timeout ?? fileCfg.requestTimeout ?? 120000);
 // workspace 是"用户任务目录"，语义上就该是 cwd；dataDir 是"灵羽自己的数据"，必须跟着程序走
  const workspace = path.resolve(cliArgs.workspace ?? fileCfg.workspace ?? process.cwd());
  const dataDir = path.resolve(cliArgs['data-dir'] ?? fileCfg.dataDir ?? hp.dataDir);
  const lang = detectLang(cliArgs.lang === true ? undefined : cliArgs.lang ?? fileCfg.language);
  const commandPolicy = fileCfg.commandPolicy ?? { mode: 'deny-list' };
  // 用户个性化指令：从配置文件读取，进入 Agent 系统提示（不覆盖安全规则）
  const persona = String(fileCfg.persona || '');

 // 核心能力开关
 // delegation 为三态（ 区分"能力存在"与"能力激活"）：
 // off → 从不注册 delegate_task（对照组 A/C）
 // on → 总是注册 delegate_task（对照组 D 全开，向后兼容旧 boolean true）
 // auto → 按需分层（模式 E）：任务启动时按目标文本做一次确定性判定，整会话保持稳定
 // —— 简单任务不注册（省常驻 schema token），复杂任务才注册（保留分层能力）。
 // 判定在 cmdRun 注册前完成，且会话内不再改变 → 不破坏 KV 前缀缓存。
 // CLI 优先级：--no-delegation → off；--delegation <off|on|auto> 或 --delegation(无值=on) → 用 CLI 值；
 // 否则回退配置文件 delegation；最后默认 on（能力可用）。
  const delegationRaw = cliArgs['no-delegation']
    ? 'off'
    : (cliArgs.delegation !== undefined ? cliArgs.delegation : fileCfg.delegation);
  const delegation =
    delegationRaw === false ? 'off'
    : delegationRaw === true ? 'on'
    : delegationRaw === 'off' || delegationRaw === 'on' || delegationRaw === 'auto' ? delegationRaw
    : 'on'; // 默认 on（能力可用），可用 auto 省简单任务成本
  const workingSet = cliArgs['no-working-set'] ? false : (fileCfg.workingSet !== false);
  const compaction = cliArgs['no-compaction'] ? false : (fileCfg.compaction !== false);
 // 最小命令授权：--allow-commands "a,b,c" 用户显式授权的可信命令前缀
 // 未授权时终端执行受黑名单最小拦截；授权仅在本进程内生效，由程序维护（非模型可自授予）。
  const allowCommands = cliArgs['allow-commands']
    ? String(cliArgs['allow-commands']).split(',').map((s) => s.trim()).filter(Boolean)
    : (Array.isArray(fileCfg.allowCommands) ? fileCfg.allowCommands : []);

  return {
    baseURL, model, apiKey, contextWindow, maxOutputTokens, temperature,
    maxSteps, timeoutMs, workspace, dataDir, cfgPath, lang,
    home, homeSource, logsDir: hp.logsDir, configDir: hp.configDir, commandPolicy,
    delegation, workingSet, compaction, allowCommands, persona,
    // 【NRF-WO-065 P01】透出 models[] 数组：双 Agent 自由模型组合必须按角色从
    // models[] 精确解析各自端点/provider/apiKey。此前 loadConfig 未导出 models，
    // 导致 CLI 双 Agent 的 dev/rev 角色解析恒失配、双双回落到活动模型的同一端点
    // （自由模型组合在 CLI 从未生效）。resolveModelConfig 已返回 models，此处透传即可。
    models: Array.isArray(mc.models) ? mc.models : [],
    // --inspect：检查/分析/确认类任务，跳过施工写入门禁
    inspect: cliArgs.inspect === true,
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
  // 创作闭环：CLI 模型同样可渲染 SVG/HTML/动态项目并读取结构化文本结果。
  registerRenderTools(registry);
  registerCodeIntelTools(registry); // 代码智能：以符号查询替代反复 read_file
  // 第四阶段：轻量 HTTP 访问（Node 内置 http/https/net/tls，零依赖）
  // 代理配置独立于模型调用：模型走本地 baseURL 直连，http_get 可通过 proxy 字段翻墙
  registry.register(createHttpGetTool({ configObj: cfg }));
  // 注册记忆检索工具（模型自主检索长期/项目记忆，小上下文友好）
  registerMemoryTools(registry, { dataDir: cfg.dataDir, workspace });
  // P4：注册蓝图检查工具（确定性外部检查，验证蓝图与代码一致性）
  registerBlueprintCheckTools(registry, { workspace });

  // P1：加载外部工具扩展（开发者自定义工具，不影响内置工具）
  // 扩展目录默认在 dataDir/extensions/，可通过 FEATHER_EXTENSIONS_DIR 覆盖。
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
 * 不是字符串路径 —— 传字符串会让所有文件工具在运行时炸掉。
 */
function buildRunConfig(cfg, workspace) {
 // 最小命令授权：把用户显式授权的命令前缀并入 commandPolicy.allow。
 // 授权由**程序**在进程内维护（来自 CLI/配置），模型无法自行授予；子任务原样继承。
 // 未授权时仍受黑名单最小拦截；授权 ≠ 操作系统级沙箱（已授权命令仍可访问当前用户有权限的资源）。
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
    // 把 dataDir 传入 runTask config，使真实聊天路径触发
    // 运行期记忆能力（drive 内 recordTaskMemoryEnd 的归档/索引、主动召回 recallCandidates
    // 都依赖 config.dataDir）。此前 buildRunConfig 不带 dataDir，导致 CLI 真实运行中
    // 日期归档/月度索引/Harness 主动召回全部不触发（"灵羽必须记得走过的路"在真实路径断裂），
    // 只有 search_memory 工具（独立 dataDir 注册）与项目记忆（靠 workspace）生效。
    dataDir: cfg.dataDir,
    apiKey: cfg.apiKey,
    commandPolicy,
    // 用户个性化指令：传入 drive，追加到系统提示末尾
    persona: cfg.persona || '',
 //
 // delegation：任务分层（delegate_task 工具 + 子任务走同一 drive）
    delegation: cfg.delegation !== false,
 // workingSet：注意力控制（Active Working Set 上下文管理）
    workingSet: cfg.workingSet !== false,
 // compaction：自适应语义压缩（压力触发）
    compaction: cfg.compaction !== false,
    // 工程意图接线：CLI --inspect 显式声明"检查/分析/确认"类任务，
    // 传给 drive 后跳过施工写入门禁。不自动猜测用户意图，不扩张关键词。
    taskIntent: cfg.inspect === true ? 'inspection' : undefined,
  };
}

/**
 * 按需分层判定（ 模式 E）。
 *
 * 【设计边界】遵守设计决策全部禁令：
 * - 不调用模型判断是否分层（这里是纯文本启发式，零额外请求成本）。
 * - 不是"大量硬编码关键词规则"——只用**两个确定性信号**：目标长度 + 是否出现
 * "多目标/多对象"结构（中英文并列连接词或项目符号）。
 * - 判定在**任务启动时做一次**，整个会话内保持不变 → 工具集合会话内稳定，
 * 不破坏 KV 前缀缓存（"必须考虑动态工具集合对前缀缓存的影响"）。
 * - 能力可发现性：复杂任务仍注册 delegate_task，模型仍可用分层；
 * 简单任务不注册只是省掉常驻 schema，不会"丢失原始目标"（目标照常进入 user 消息）。
 *
 * 【为什么用这两个信号】
 * - 短目标（< 40 字）且无并列结构 → 典型单一任务（"读这个文件"、"写 fizzbuzz"），
 * 拆分层只会徒增 schema 成本而无收益（ 基准：简单任务全开多花 ~13%）。
 * - 长目标（≥ 40 字）或含"并且/和/以及/分别/多个/每个/..."等并列信号 → 任务本身已暗示
 * 多个子目标，分层有真实收益（降低单上下文认知压力，task.mjs 注释）。
 *
 * 【不破坏的能力】此判定只影响"delegate_task 是否出现在 tools 里"。即便误判为简单，
 * 模型仍能用全部基础工具（fs/terminal）在单上下文内完成任务，不会失败——
 * 只是少了一个可选的拆分手段。反之误判为复杂最多多花一点 schema token，无正确性风险。
 *
 * @param {string} goal 用户原始目标
 * @returns {boolean} true=该任务值得分层（注册 delegate_task）；false=简单任务（不注册）
 */
export function shouldDelegate(goal) {
  const g = String(goal ?? '').trim();
  if (!g) return false;
  const len = [...g].length; // 按码点计字（中文每字 1）
 // 信号 1：明确的多目标/多对象结构。
 // 【关键：区分"并列多目标"与"顺承单任务"】
 // - 并列（值得分层）：涉及**多个独立对象/子目标**——顿号枚举多个实体（a、b、c）、
 // 量词+复数（两个模块/三个文件）、"分别"（对各自独立操作）、"各个/每个"、
 // 英文 "X and Y modules"（and 两侧都是名词性对象）。
 // - 顺承（不值得分层）：单一动作流里的步骤——"写文件**并**运行它"、"读文件**然后**
 // 告诉我"——这里的"并/然后"连接的是同一目标的先后步骤，不是独立子目标。
 // 因此并列信号必须落在"多对象"上：顿号枚举、量词复数、"分别/各个/每个"，或英文
 // "and/each/multiple/several" + 名词对象。单纯的"并/然后/and"顺承不算。
  const hasMultiObject =
    /、/.test(g)                              // 顿号枚举多个对象
    || /(两个|三个|多个|若干|各个|每个|所有|全部|不同).{0,6}(模块|文件|函数|类|目录|组件|配置|任务|部分|章节)/.test(g)
    || /\b(two|three|multiple|several|all|each|different|various)\s+\w*(module|file|function|class|dir|component|config|task|part|section)\b/i.test(g)
    || /分别/.test(g);                          // 对各自独立操作
 // 信号 2：足够长的目标（复杂任务的粗略代理；40 字以上才视为需要分层）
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

  // 【NRF-WO-067 P03】自适应执行接线（默认开启；用户显式 --model/--dual-model 优先，不擅改）。
  // WO-066 的规划只是建议、从未进入执行链；这里把 resolveAdaptiveExecution 的决策真正用于
  // 选执行模型。原则：
  //   - 用户显式指定模型（--model 或 --dual-model/--rev-model）→ 尊重用户，不做自适应替换。
  //   - 否则按任务难度自适应：简单任务选本地模型单跑；困难/高风险选本地执行 + 独立审核。
  // 只从用户已配置的 models[] 里选，不硬编码模型、不改配置、不加第二套调度中心。
  let adaptive = null;
  const userChoseModel = !!(opts.model || opts.dualModel || opts.revModel);
  if (opts.adaptive !== false && !userChoseModel && Array.isArray(cfg.models) && cfg.models.length > 0) {
    const { probeModels } = await import('../runtime/model-config.mjs');
    // 可用状态探测（短超时，失败=unreachable，不当作可用），只探测一次，避免反复请求。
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

  // 执行模型：用户显式指定优先；否则用自适应决策选中的条目（按 name 精确解析连接信息）。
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

 // 任务分层：按三态 delegation 决定是否注册 delegate_task
 // off → 从不注册（对照组 A/C）
 // on → 总是注册（对照组 D）
 // auto → 按需分层（模式 E）：启动时按目标文本判定一次，整会话稳定（不破坏前缀缓存）
 // 子任务经 core/task 不再递归（depth>0 时 registerDelegationTool 直接返回）。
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

 // R3: 双 Agent 入口（Default: SparkLLM/Spark-X2.6-4B:q8_0 dev + SparkLLM/Spark-X2.6-1.7B:q8_0 rev）
 // 仅当 --dual-agent 时启用。runtime gate 仍由 buildRunConfig 维护。
  const ac = new AbortController();
  const onSigint = () => { process.stdout.write(`\n\x1b[33m[${t('run.cancelling')}]\x1b[0m\n`); ac.abort(); };
  process.on('SIGINT', onSigint);
  // 【NRF-WO-071 P02 修复】--abort-after-ms 测试钩子必须在 dual 分支之前注册：
  // 此前它位于 dual 分支 return 之后，导致 --dual-agent 时取消钩子永远不注册，
  // 双 Agent 的自动取消无法验收。现在单/双两条路径共享同一个 AbortController 定时器。
  let abortTimer = null;
  if (opts.abortAfterMs && Number(opts.abortAfterMs) > 0) {
    abortTimer = setTimeout(() => { ac.abort(); }, Number(opts.abortAfterMs));
  }
  // 【NRF-WO-067 P03】进入双 Agent 的条件：用户显式 --dual-agent，或自适应决策判定需要协作
  // （困难区/高风险）。这是"让模型选择真正进入执行链"的关键——adaptive 不再是纯展示。
  const useDualAgent = !!opts.dualAgent || (adaptive?.mode === 'dual');
  if (useDualAgent) {
    const devGoal = goal;
    // 【NRF-WO-064 P01 自由模型组合】模型角色由用户指定（--dual-model / --rev-model 传
    // 配置条目名或真实 modelId）；未指定时回退到当前活动模型（不硬编码任何模型名）。
    // 【NRF-WO-067 P03】自适应模式下未显式选角色时，用决策选中的执行者/审核者作为 dev/rev。
    // 按名字精确解析各角色模型 → 支持 Dev/Rev 不同端点/不同 provider 的自由组合。
    const dev0 = opts.dualModel || (adaptive?.executorName) || cfg.model;
    const rev0 = opts.revModel || (adaptive?.reviewerName) || cfg.model;
    // 【NRF-WO-065 P01 修复】统一走 resolveModelByName（name 优先 + modelId 次之，歧义 Fail-Closed）。
    // 此前 CLI 自带 matchModel 走 cfg.models，但 loadConfig 未导出 models → 恒失配、双双回落到
    // 活动端点；且即使取到条目也丢弃了该条目自己的 apiKey。现在：
    //   - 按角色精确解析各自 baseURL/provider/contextWindow/apiKey（支持本地 Dev + 云端 Rev 等自由组合）；
    //   - 未命中该条目时才回退全局端点（不静默串到别的模型条目）。
    const devResolved = resolveModelByName(cfg, dev0);
    const revResolved = resolveModelByName(cfg, rev0);
    if (!opts.quiet) {
      const dBase = devResolved?.baseURL || cfg.baseURL;
      const rBase = revResolved?.baseURL || cfg.baseURL;
      process.stdout.write(`\n\x1b[35m[dual-agent] dev=${dev0} (${dBase})  rev=${rev0} (${rBase})\x1b[0m\n`);
    }

    // 最强AI 竞赛注入（--champion）：创建/加载比赛，注入游戏介绍与真实星数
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
          // 上一轮已裁决结果反馈（真实账本；无裁决时为空，不注入）。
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

    // 【NRF-WO-064 P01 / NRF-WO-065 P01 修复】每个角色的模型解析为独立连接信息：
    // 命中配置条目 → 用该条目自己的 baseURL/modelId/provider/apiKey（本地 Dev + 云端 Rev 等
    // 不同端点/不同 provider/不同认证的自由组合）；未命中 → 沿用全局端点 + 真实 modelId。
    // apiKey 语义：命中条目时用条目自己的 key（即使为空也不回退全局——避免把云端 key 发到
    // 本地端点）；未命中条目才用全局 key。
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
      // 【NRF-WO-073 P1 修复】尊重模型条目上配置的 reasoningEffort（resolveModelByName 已解析），
      // 与 GUI 双 Agent 路径保持一致；此前 CLI 双 Agent 完全忽略该字段。
      reasoningEffort: resolved?.reasoningEffort,
      dataDir: cfg.dataDir,
    });
    // 【NRF-WO-065 P02 修复】整改执行者：'developer'（默认，原 Developer 整改）|
    // 'reviewer'（用户显式授权 Reviewer 直接整改）。此前 CLI 未接该参数，导致 CLI 无法
    // 使用授权整改（与 GUI 不一致）。默认值保持旧行为不变。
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
      // 【NRF-WO-065 P06】按角色聚合 Token：云端 Reviewer 的真实成本可追踪（Dev/Rev 分归因）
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
    if (abortTimer) clearTimeout(abortTimer); // 【NRF-WO-071 P02】dual 路径完成后释放取消定时器
    return { state: TaskState.COMPLETED, result: r3Result };
  }

  process.stdout.write(`\x1b[90m${t('run.header', {
    session: session.id, model: cfg.model, window: cfg.contextWindow, maxSteps: cfg.maxSteps,
  })}\x1b[0m\n`);

  // 测试钩子 abortTimer 已在 dual 分支前注册（见 :440）；此处不再重复注册。
  // 【NRF-WO-071 P01 修复】单 Agent 执行的 config：只要执行模型命中了某个配置条目，
  // 就用该条目自己的 apiKey（本地条目为空、云端条目有自己的 key），避免把全局 key 发到
  // 错误端点 / 用户显式 --model 选云端条目却拿不到它自己的 key。
  // 此前仅在 adaptive 分支覆盖（execResolved && adaptive），导致显式 --model 时
  // adaptive=null，仍沿用全局 active 的 key，形成身份串扰。
  // 语义与 dual 路径 mkRoleCfg（:507）完全一致：命中用条目自身 key（空也不回退全局），
  // 未命中才用全局 key。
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

/**
 * 【NRF-WO-066 P03】cmdPlan —— 本地优先自适应规划（只读，不产生模型调用）。
 * 【做什么】打印：① 各模型能力档案（参数量/类型/位置/可用）② 任务难度区/风险 ③ 建议主模型与
 *   是否建议升级云端 ④ 是否建议独立审核。纯展示，不改动任何状态、不调用任何模型。
 * 【为什么】工作令要求"展示运行结果和选择原因即可，不堆砌开关"；本命令把 P03 的
 *   planTaskAssignment / decideReviewRisk 决策可视化，让用户看见"为什么选这个模型"。
 * 【与谁关联】复用 runtime/model-config 的 buildModelCapabilityProfile + probeModels（探测可用），
 *   core/adaptive 的 planTaskAssignment/decideReviewRisk。
 * 【不可破坏的约定】只读；探测用短超时且不因不可达而报错（可用状态如实标 unknown/unreachable）。
 */
async function cmdPlan(cfg, goal, opts, t) {
  const { probeModels } = await import('../runtime/model-config.mjs');
  const models = Array.isArray(cfg.models) ? cfg.models : [];

  // 探测各端点可用性（短超时，失败不致命）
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

 // 模型服务不可用不得让程序本身失败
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
  // 【首次运行】发行包不携带 config/feather.json：缺失时自动建空白默认配置；已有配置沿用。
  // 显式 FEATHER_CONFIG 指向自定义路径时尊重该路径，不在默认 home 另建。
  if (!process.env.FEATHER_CONFIG) {
    try { ensureDefaultConfig(resolveHome().home); } catch { /* 只读目录等：交由后续配置读取如实报错 */ }
  }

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
  } else if (cmd === 'revert') {
    // 【R1 P01】文件撤销命令：feather revert <sessionId> [taskId] [--file <relPath>]
    // R1 起支持第二个位置参数 taskId 指定同一会话内的特定任务
    const { snapshotDirOf, listTaskSnapshots, revertFile, revertTask } = await import('../core/task-snapshot.mjs');
    const sessionId = args._[1];
    if (!sessionId) { console.error('Usage: feather revert <sessionId> [taskId] [--file <relPath>]'); process.exit(2); }
    const { home } = { home: cfg.home };
    const { homePaths } = await import('../runtime/appRoot.mjs');
    const hp = homePaths(home);
    const dataDir = cfg.dataDir || hp.dataDir;
    // R1: 第二个位置参数可选为 taskId
    const taskId = args._[2] || null;
    let sessionDir, manifest;
    if (taskId) {
      // 显式指定 taskId
      sessionDir = snapshotDirOf(dataDir, sessionId, taskId);
      manifest = (() => { try { return JSON.parse(fs.readFileSync(path.join(sessionDir, 'manifest.json'), 'utf8')); } catch { return null; } })();
      if (!manifest) { console.error(`No snapshot found for session ${sessionId}, task ${taskId}`); process.exit(1); }
    } else {
      // 未指定 taskId：若只有 1 个任务快照则直接用；多个则提示用户选择
      const tasks = listTaskSnapshots(dataDir, sessionId);
      if (tasks.length === 0) { console.error(`No snapshot found for session ${sessionId}`); process.exit(1); }
      if (tasks.length > 1) {
        console.error(`Session ${sessionId} has ${tasks.length} task snapshots: ${tasks.join(', ')}`);
        console.error('Usage: feather revert <sessionId> <taskId> [--file <relPath>]');
        process.exit(1);
      }
      sessionDir = snapshotDirOf(dataDir, sessionId, tasks[0]);
      manifest = (() => { try { return JSON.parse(fs.readFileSync(path.join(sessionDir, 'manifest.json'), 'utf8')); } catch { return null; } })();
      if (!manifest) { console.error(`No snapshot found for session ${sessionId}`); process.exit(1); }
    }
    const wsRoot = manifest.workspaceRoot;
    if (args.file) {
      const result = await revertFile({ sessionDir, workspaceRoot: wsRoot, relPath: args.file, dataDir });
      if (result.ok) console.log(`✓ ${result.message}`);
      else { console.error(`✗ ${result.message}${result.conflict ? ' (CONFLICT)' : ''}`); process.exit(1); }
    } else {
      const result = await revertTask({ sessionDir, workspaceRoot: wsRoot, dataDir });
      console.log(`Revert: ${result.restored} restored, ${result.conflicts} conflicts, ${result.failed} failed`);
      for (const d of result.details) console.log(`  ${d.path}: ${d.status}${d.message ? ' — ' + d.message : ''}`);
      if (result.conflicts > 0 || result.failed > 0) process.exit(1);
    }
  } else if (cmd === 'changes') {
    // 【R1 P01】查看任务文件变更清单：feather changes <sessionId> [taskId]
    const { getChangeList, snapshotDirOf, listTaskSnapshots } = await import('../core/task-snapshot.mjs');
    const sessionId = args._[1];
    if (!sessionId) { console.error('Usage: feather changes <sessionId> [taskId]'); process.exit(2); }
    const { home } = { home: cfg.home };
    const { homePaths } = await import('../runtime/appRoot.mjs');
    const hp = homePaths(home);
    const dataDir = cfg.dataDir || hp.dataDir;
    const taskId = args._[2] || null;
    let sessionDir;
    if (taskId) {
      sessionDir = snapshotDirOf(dataDir, sessionId, taskId);
    } else {
      const tasks = listTaskSnapshots(dataDir, sessionId);
      if (tasks.length === 0) { console.log(`No file changes recorded for session ${sessionId}`); return; }
      if (tasks.length > 1) {
        console.log(`Session ${sessionId} has ${tasks.length} task snapshots:`);
        for (const t of tasks) {
          const d = snapshotDirOf(dataDir, sessionId, t);
          const l = getChangeList({ sessionDir: d });
          console.log(`  ${t}: ${l.total} file(s) (${l.reverted} reverted) [${l.status}]`);
        }
        console.log('Use: feather changes <sessionId> <taskId>');
        return;
      }
      sessionDir = snapshotDirOf(dataDir, sessionId, tasks[0]);
    }
    const list = getChangeList({ sessionDir });
    if (list.status === 'no_snapshot') { console.log(`No file changes recorded`); return; }
    console.log(`${list.total} file(s) changed (${list.reverted} reverted) [${list.status}]:`);
    for (const f of list.files) {
      const mark = f.reverted ? '↩' : (f.type === 'deleted' ? '✗' : f.type === 'create' ? '+' : 'M');
      console.log(`  ${mark} ${f.path}  (${f.type}${f.reverted ? ', reverted' : ''})`);
    }
  } else if (cmd === 'plan') {
    // 【NRF-WO-066 P03】本地优先自适应规划：只读，不强制要求模型，不产生任何模型调用。
    // 用法：feather plan "<goal>" [--risk low|med|high] [--difficulty easy|hard]
    // 输出：模型能力档案 + 任务难度/风险 + 建议模型与原因 + 是否建议独立审核。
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
