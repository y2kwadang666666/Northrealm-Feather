/**
 * 【做什么】任务分层（Task Delegation）：让有限能力模型把复杂任务拆成有明确目标的子任务，
 * 每个子任务在**干净的独立上下文**里执行，结果回传主任务。
 * 【为什么存在】 §P3：任务分层的真正目的不是"多 Agent 团队"，而是**降低单次认知负担**——
 * 主任务不必在同一上下文里同时装下全部项目结构/全部源码/全部日志/全部计划/全部测试结果。
 * 把"定位故障 / 实施修复 / 独立验证"各交给一个上下文干净的子任务，模型每次只需专注一件事。
 * 【如何实现】
 * - 新增一个内置工具 `delegate_task`（注册进现有 registry，复用现有工具执行/预算/artifact 机制）。
 * - 子任务**复用同一个 drive** 执行循环（绝不另写一套子 Agent 循环，见 loop.mjs drive）。
 * - 子任务运行在自己的 Session 里（独立事件日志/独立 artifact 目录），只接收：
 * 子任务目标 + 必要约束 + 工作空间 + 权限上限 + 步数预算 + 必要的上下文提示。
 * **不继承**主任务的完整对话历史（上下文隔离，§P3.5）。
 * - 继承自父任务：取消信号(signal)、权限边界(commandPolicy)、模型配置、工作空间、总步数预算。
 * 子任务**不能**自行扩大权限或绕过全局停止条件（§P3.6）。
 * - 子任务的模型请求与 token 消耗计入整个任务的总成本（drive 返回 usage，主任务累计，§P3.8/G25）。
 * - 有限深度：depth 参数控制，默认 0（子任务不能再拆子任务），防止无限递归（§P3.7）。
 * - 子任务失败/取消**不会**让主任务无限等待：drive 总是返回终态 task，delegate_task 把它作为
 * 普通工具结果（COMPLETED 或 FAILED）回灌主任务上下文（§P3.8-7）。
 * 【与谁关联】
 * - 被 cli/main.mjs 通过 registerDelegationTool 注册（仅当 depth 允许时）。
 * - 依赖 core/loop 的 runTask（它内部就是 drive）、storage/session 建子会话、core/i18n 文案。
 * - 不依赖任何新的数据库/调度器/DAG 引擎——就是"一个受限 goal 的新 Task 走同一 drive"。
 * 【不可破坏的约定】
 * - 子任务上下文必须与主任务隔离：不复制父对话历史，只带最小必要信息。
 * - 父任务不默认接收子任务完整执行历史，只接收子任务的结果摘要与文件引用。
 * - 取消信号必须贯穿整棵任务树：父 abort → 子立刻停。
 * - 子任务权限不得超越父任务；commandPolicy/workspace 原样继承。
 * - 简单任务不应被拆分——是否拆分由模型通过调用/不调用 delegate_task 自行决定，程序不强制。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TaskState, ToolOutcome } from './contracts.mjs';
import { runTask } from './loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerDocumentTools } from '../tools/document.mjs';
import { registerDocumentCreateTools } from '../tools/document-create.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';

/**
 * 给 registry 注册 delegate_task 工具。
 * @param {object} registry 主任务的工具注册表
 * @param {object} o
 * @param {object} o.session 主任务会话（提供 artifactDir 作为子会话数据根）
 * @param {object} o.config 主任务 config（workspace 守卫、commandPolicy、模型参数、apiKey）
 * @param {object} o.model { baseURL, model, contextWindow, maxOutputTokens }（来自 session.meta.model）
 * @param {object} o.workspace 主任务 workspace 守卫（原样继承给子任务）
 * @param {string} o.dataDir 会话存储根目录（子会话建在这里）
 * @param {number} [o.depth=0] 当前深度：0=顶层（可拆子任务）；>0=已是子任务（默认不再拆）
 * @param {number} [o.maxSubtasks=1] 最多允许的子任务数（防止无限拆，§P3.7）
 */
export function registerDelegationTool(registry, {
  session, config, model, workspace, dataDir, depth = 0, maxSubtasks = 1,
}) {
 // 只有顶层（depth=0）才注册委派能力；子任务默认不能再拆（有限深度，§P3.7）
  if (depth > 0) return;

  let subtaskCount = 0;

  const handler = async (args, ctx) => {
    const goal = String(args.goal ?? '').trim();
    const constraints = String(args.constraints ?? '').trim();
    const hint = String(args.context ?? '').trim();
    if (!goal) {
      return { content: '参数错误：delegate_task 需要 goal（子任务要完成的具体目标）。' };
    }

    if (subtaskCount >= maxSubtasks) {
      return {
        content: `已达到子任务数量上限（${maxSubtasks}）。请在当前上下文内直接完成，不要再拆分。`,
      };
    }
    subtaskCount += 1;

 // 取消信号贯穿：父已被取消 → 子不再启动
    if (ctx.signal?.aborted) {
      return { content: '子任务未启动：主任务已被取消。', cancelled: true };
    }

 //  子任务在自己的 Session 里执行（独立事件日志 + 独立 artifact 目录）
 // 关键：不继承父 session.messages —— 上下文隔离（§P3.5）。
    const childStore = createSessionStore(dataDir);
    const childSession = childStore.create({
      workspace: config.workspace ? config.workspace.root : (workspace.root ?? '.'),
      model,
    });
    childSession.artifactDir = childStore.artifactDirOf(childSession.id);

 // 子任务工具集：与主任务相同的能力（fs + terminal），但不含 delegate_task（depth 已=1，不递归）
    const childRegistry = createToolRegistry({
      maxOutputChars: config.maxOutputChars ?? 8000,
      artifactDir: childSession.artifactDir,
    });
    registerFsTools(childRegistry);
    registerDocumentTools(childRegistry);
    registerDocumentCreateTools(childRegistry);
    registerTerminalTools(childRegistry);
 // 不注册 delegate_task → 子任务无法再拆（有限深度）

 // 子任务 config：继承权限边界 / 模型 / 工作空间 / 预算；步数预算受限（§P3.6 不能扩大）
    const childConfig = {
      contextWindow: config.contextWindow,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      maxSteps: Math.min(config.maxSteps ?? 12, 8), // 子任务步数预算 ≤ 主任务
      timeoutMs: config.timeoutMs ?? 120000,
      workspace,
      apiKey: config.apiKey,
      commandPolicy: config.commandPolicy, // 原样继承，不得扩大权限
      maxOutputChars: config.maxOutputChars,
    };

 // 子任务目标 = 目标 + 约束 + 必要上下文提示（最小必要信息，非父全历史）
    const childGoalParts = [goal];
    if (constraints) childGoalParts.push(`必须遵守的约束：${constraints}`);
    if (hint) childGoalParts.push(`相关背景（仅供参考，不要照搬）：${hint}`);
    childGoalParts.push(
      '这是一个子任务。聚焦完成上述目标即可；完成后用简短中文汇报：实际改了什么文件、关键结果、验证证据、未解决的问题。',
    );
    const childGoal = childGoalParts.join('\n');

 //  复用同一 drive（经 runTask）：绝不另写子 Agent 循环（§P3.4）
 // signal 原样传入 → 父取消会立刻传到子（§P3.6/P3.8-8）
    const childTask = await runTask({
      session: childSession,
      goal: childGoal,
      registry: childRegistry,
      config: childConfig,
      signal: ctx.signal,
      onEvent: (e) => {
 // 子任务事件透传给主任务的事件流（仅用于审计/渲染，不进入父上下文消息）
        ctx.onChildEvent?.(e);
      },
    });

 //  结果回传（§P3.5/P3.8-5）：只回传结果摘要 + 文件引用，不回传子任务完整历史
    const state = childTask.state;
    const ok = state === TaskState.COMPLETED;
    const resultText = childTask.result ?? '';
    const report = [
      ok ? `子任务完成（COMPLETED）` : `子任务${state === TaskState.CANCELLED ? '被取消' : '失败'}（${state}）`,
      `步数: ${childTask.stepIndex}${childTask.stopReason ? ` · 停止原因: ${childTask.stopReason}` : ''}`,
      '',
      '── 子任务汇报 ──',
      resultText || '（无文字汇报）',
      '',
      `子任务会话: ${childSession.id}（完整执行记录可用 feather log ${childSession.id} 回看）`,
    ].join('\n');

 // 子任务失败/取消按 FAILED 回灌（不是 COMPLETED），让主任务知道"没完成"，
 // 但主任务不会无限等待——这是普通工具结果，主循环据此决定下一步（§P3.8-7）。
    const outcome = ok ? ToolOutcome.COMPLETED : ToolOutcome.FAILED;
 //
 // childTask.usage 由 drive 挂上（引用绑定），含子任务自己的模型请求/Token。
    const subUsage = childTask.usage
      ? {
          prompt_tokens: childTask.usage.prompt_tokens ?? 0,
          completion_tokens: childTask.usage.completion_tokens ?? 0,
          total_tokens: childTask.usage.total_tokens ?? 0,
          requests: childTask.usage.requests ?? 0,
          source: childTask.usage.source ?? 'measured',
        }
      : null;
    return {
      content: report,
      __subtaskUsage: subUsage,   // 内部字段：父 drive 读取后累加，不进入模型可见 content
      ...(ok ? {} : { cancelled: state === TaskState.CANCELLED }),
    };
  };

  registry.register({
    name: 'delegate_task',
 // 【 §P3.2 精简】工具描述直接影响每次请求的 schema token（约 +300–500 token/请求 ×
 // 每任务多请求）。原描述约 200 字，压缩为一句英文 + 3 个参数，显著降低常驻 schema 成本，
 // 同时保留"何时用/何时不用"的边界语义，避免模型对简单任务也乱拆。能力不变，只是更省。
    description:
      'Delegate a self-contained subtask to a clean, isolated context (does not inherit this conversation). ' +
      'Use only when the subtask has a clear, bounded goal and isolating it reduces cognitive load ' +
      '(e.g. locate a fault, implement+test one function, independently verify). Do not use for trivial work. ' +
      'Returns a result summary and file references.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The subtask goal: self-contained and independently completable.' },
        constraints: { type: 'string', description: 'Constraints the subtask must follow (optional).' },
        context: { type: 'string', description: 'Minimal background the subtask needs: file refs / key facts (optional).' },
      },
      required: ['goal'],
    },
    sideEffect: true,
    timeoutMs: 300000, // 子任务是完整小任务，给足时间
    handler,
  });

 // 暴露计数供测试/审计
  registerDelegationTool._counters = { subtaskCount: () => subtaskCount };
}


/**
 * runDualAgent — 双 Agent 协作编排入口（§3.31）
 * 【职责】Deliverer 第一次施工 → Reviewer 独立审核 → Developer 第二次施工修复 →
 *   Harness 合并三部分联合交付报告。全程确定性代码编排，零常驻调度器。
 * 【实现（确定性）】
 *   ① Dev 第一次子任务（runTask，独立 session / 独立 model，工具：fs + terminal）
 *   ② Rev 独立子任务（独立 sessionId，只读调查 prompt，不继承 Appliction history）
 *   ③ Dev 第二次子任务（devFirst.result 作为反馈源，对比 Rev 报告修复）
 *   ④ 合并三部分联合交付报告（P1 Dev final / P2 Dev diff / P3 Rev 原文）
 * 【鉴权/隔离】复用 AsyncLocalStorage（parent set，registerDelegationTool 读出），
 *   子任务在独立会话，禁止 _load state 污染父上下文。
 * 【用法】runDualAgent({ devGoal, devCtx, revCtx, devConfig, revConfig, signal, onEvent })
 *   → { devSess, revSess, devFirst, revResult, finalReport, revDelta }
 */
export async function runDualAgent({
  devGoal,
  devCtx,
  revCtx,
  devConfig,
  revConfig,
  signal,
  onEvent,
  revTools,
  champion,     // 可选：最强AI 竞赛注入 { devIntro, revIntro, devFeedback, revFeedback }
  revOverride,  // 可选：可控 Reviewer 报告文本。给定则跳过真实 Rev 推理，仅用于可控实验
}) {
  const mod = await import('../storage/session.mjs');
  const createSessionStore = mod.createSessionStore;

  // 【P0.2】任务开始前的源码指纹：用于区分"首轮就改好了"与"审核后才改好"
  const fpStart = fingerprintWorkspace(devConfig?.workspace);

  /**
   * 把竞赛文本前置到角色目标（一次性注入，不写入项目记忆，不污染长期规范）。
   * 只在首轮加 intro；feedback 每轮可用。
   */
  const withChampion = (base, intro, feedback) => {
    const parts = [];
    if (intro) parts.push(intro);
    if (feedback) parts.push(feedback);
    parts.push(base);
    return parts.length > 1 ? parts.join('\n\n---\n\n') : base;
  };

  function _rt(x) {
    if (!x) return '';
    if (typeof x === 'string') return x;
    if (typeof x.result === 'string' && x.result) return x.result;
    return '';
  }

  /**
   * fingerprintWorkspace — workspace 源码指纹（用于判定"审核后是否真的改过代码"）
   * 【做什么】对 workspace 内受管源码文件做内容哈希，返回稳定摘要。
   * 【为什么】`allowPriorWrites` 让第二轮"首轮有写入"就算完成，这无法区分
   *   "Developer 真的修了 Reviewer 指出的问题" 与 "只输出了一份完成总结"。
   *   工作令 P0.2 明确：上一轮施工证据不得自动成为下一轮修复成功证据。
   *   本函数提供客观事实（文件内容变了 / 没变），由报告与 GUI 如实呈现，
   *   Harness 不替 Developer 判断"审核意见是否成立"。
   * 【边界】只扫描受管源码，限制深度与文件数（不做重量级文件监控）：
   *   跳过 node_modules / .git / data / .workbuddy / dist / logs / sessions。
   * 【与谁关联】runDualAgent 的两轮之间调用；结果进入 _diag.repair 与 finalReport。
   */
  function fingerprintWorkspace(ws) {
    const root = ws?.root ?? ws;
    if (!root) return { hash: '', files: 0, truncated: false };
    // 只扫"源码目录"：session/artifact/账本等运行时数据也在 workspace 下，
    // 若一并计入，每次任务运行都会改变指纹，导致"代码是否变更"完全失真。
    const SRC_DIRS = ['src', 'lib', 'test', 'tests', 'app', 'pkg', 'cmd', 'core', 'public', 'tools'];
    const EXTS = new Set(['.mjs', '.js', '.cjs', '.ts', '.json', '.md', '.txt', '.html', '.css', '.yml', '.yaml']);
    const acc = [];
    let files = 0;
    let truncated = false;
    const collect = (dir, depth) => {
      if (truncated || depth > 3) return;
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of ents) {
        if (truncated) return;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name === 'node_modules' || e.name === '.git') continue;
          collect(full, depth + 1);
        } else if (e.isFile()) {
          if (!EXTS.has(path.extname(e.name).toLowerCase())) continue;
          if (files >= 400) { truncated = true; return; }
          try {
            const buf = fs.readFileSync(full);
            acc.push(path.relative(root, full).split(path.sep).join('/') + ':' + crypto.createHash('md5').update(buf).digest('hex'));
            files += 1;
          } catch { /* 不可读跳过 */ }
        }
      }
    };
    const present = SRC_DIRS.filter((d) => {
      try { return fs.statSync(path.join(root, d)).isDirectory(); } catch { return false; }
    });
    if (present.length > 0) {
      for (const d of present) collect(path.join(root, d), 0);
    } else {
      // 没有约定源码目录时，只扫根层源码文件（不下钻，避免把运行时目录算进来）
      let ents = [];
      try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { /* ignore */ }
      for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (!e.isFile() || !EXTS.has(path.extname(e.name).toLowerCase())) continue;
        try {
          const buf = fs.readFileSync(path.join(root, e.name));
          acc.push(e.name + ':' + crypto.createHash('md5').update(buf).digest('hex'));
          files += 1;
        } catch { /* ignore */ }
      }
    }
    const hash = crypto.createHash('md5').update(acc.join('\n')).digest('hex');
    return { hash, files, truncated, dirs: present };
  }

  /**
   * buildRegistry — 统一构造角色工具注册表（§3.34）
   * 【做什么】先在一张临时 registry 里注册全量工具，再按 whiteSet 复制到返回的 registry。
   * 【为什么必须这样】registry 无 remove() API；且此前 innerDev 直接 createToolRegistry() 后
   *   不注册任何工具 → Developer 的 registry 为 0 个工具 → 模型无法 write_file → 3 步空转 FAILED。
   *   这是"不同模型都出现 3 步失败"的 Harness 根因，不是模型能力边界。
   * 【与谁关联】innerDev（Developer，whiteSet=null → 全量）；Reviewer 块（只读白名单）。
   * @param {Set<string>|null} whiteSet null 表示保留全量
   */
  function buildRegistry(whiteSet, { maxOutputChars, artifactDir }) {
    const full = createToolRegistry({ maxOutputChars, artifactDir });
    registerFsTools(full);
    registerTerminalTools(full);
    registerDocumentTools(full);
    registerDocumentCreateTools(full);
    if (!whiteSet) return full;   // null → 全量（Developer 需要 write/edit/execute）
    const out = createToolRegistry({ maxOutputChars, artifactDir });
    for (const def of full.list()) {
      if (!whiteSet.has(def.name)) continue;
      out.register({
        name: def.name, description: def.description,
        parameters: def.parameters, sideEffect: def.sideEffect,
        timeoutMs: def.timeoutMs, handler: def.handler,
      });
    }
    return out;
  }

  /**
   * innerDev — Developer 施工（可分两轮，第二轮复用同一 Session 保认知连续）
   * @param {object|null} reuseSession 传入 devFirst 的 session 时，第二轮在此 session 内续作 →
   *   Developer 能看到自己上一轮的施工历史（P4：Developer 连续，Reviewer 独立）。
   */
  const innerDev = async (goal, ctx, config, reuseSession = null) => {
    const store = createSessionStore(config.dataDir);
    const session = reuseSession
      ?? store.create({ workspace: config.workspace, model: config.model });
    // 【P0 修复】registry 必须注册真实工具（此前为空是 3 步失败的根因）。
    // ctx.tools 存在时才作为白名单；否则全量（Developer 需要写入能力）。
    const whitelist = Array.isArray(ctx?.tools) && ctx.tools.length ? new Set(ctx.tools) : null;
    const reg = buildRegistry(whitelist, {
      maxOutputChars: config.maxOutputChars ?? 8000,
      artifactDir: session.artifactDir,
    });
    const out = await runTask({
      session, goal, registry: reg, config,
      signal, onEvent: (ev) => { ctx?.onEvent?.(ev); onEvent?.(ev); },
    });
    // 有效配置取证（T01）：记录真正进入 AgentLoop 的工具集
    out._effectiveTools = reg.list().map((t) => t.name);
    out._session = session;   // 供第二轮复用（P4）
    return out;
  };

 const devFirst = await innerDev(
   withChampion(devGoal, champion?.devIntro, champion?.devFeedback),
   devCtx,
   { ...devConfig, role: 'developer' },
 );
 // 【P0.2 修复】首轮结束时的源码指纹：用于后续判定"审核后是否真的改了代码"
 const fpBeforeReview = fingerprintWorkspace(devConfig?.workspace);
 // P2-1：构造 Rev 输入（只读）—— Rev 工具集只注册只读调查工具，
 // 不注册写（write_file/edit_file/execute/delete）。Rev 上下文绑定到工件路径。
 const revToolList = revTools ?? revCtx?.tools ?? ['read_file', 'list_directory', 'search_files'];
 const revCtxSlim = {
   mode: 'review-only',
   goal: '[review-only] 基于已有的 Engineer Output 独立调查设计/实施/测试完成性',
   context: {
     devGoal: String(devGoal ?? ''),
     devOutput: _rt(devFirst),
     workspace: revConfig.workspace,
   },
   toolNames: revToolList,
 };
 const revSess = createSessionStore(revConfig.dataDir).create({
   workspace: revConfig.workspace, model: revConfig.model,
   createdBy: 'runDualAgent',
 });
 /** Rev 工具集：只读白名单，走统一 buildRegistry 构造（与 Dev 同一路径，避免"某角色空 registry"） */
 // 只保留 registry 中真实存在的只读工具名（旧写法含不存在的 search_content/get_index，
 // 会被 buildRegistry 过滤掉，白名单里留死名容易误导后续维护）
 const revWhiteSet = new Set([
   ...(revToolList ?? []),
   'read_file', 'list_directory', 'search_files',
 ]);
 const revReg = buildRegistry(revWhiteSet, {
   maxOutputChars: revConfig.maxOutputChars ?? 8000,
   artifactDir: revSess.artifactDir,
 });
 // 【R7 可控实验】revOverride：给定文本时跳过真实 Rev 推理，直接作为 Reviewer 报告。
 // 只用于"正确代码 + 错误审核意见"之类可控机制实验，不代表真实误报率。
 // 默认（不提供）走真实 Reviewer，行为与旧版完全一致。
 const revResult0 = (typeof revOverride === 'string' && revOverride.length > 0)
   ? { result: revOverride, state: 'COMPLETED', stepIndex: 0, _controlled: true, _session: revSess }
   : await runTask({
     session: revSess,
     goal: withChampion(
       buildReviewerGoal(devGoal, _rt(devFirst)),
       champion?.revIntro,
       champion?.revFeedback,
     ),
     registry: revReg,
     // 【P2】role: 'reviewer' → 循环内不要求"工程写入证据"，只读审核产出文本即视为完成
     config: { ...revConfig, ...revCtxSlim, role: 'reviewer' },
     signal,
     onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
   });
 revResult0._effectiveTools = revReg.list().map((t) => t.name);

 // P2-3：客观施工摘要（return 字段 _buildSummary）。写入统计由 devFirst.reestr 记录，
 // reportRenderer 在 buildFinalReport 后消费。
 const _md5 = (str) => { try { return crypto.createHash('md5').update(str).digest('hex'); } catch { return null; } };
 const revText = _rt(revResult0);
 const _buildSummary = {
   md5Dev: _md5(_rt(devFirst)),
   revisionCount: revText.split('\n').filter(Boolean).length,
   reviewerConfidence: revText.match(/confidence:\s*(\w+)/i)?.[1] ?? 'unknown',
 };

 const devSecondGoal = buildDevSecondGoal(devGoal, _rt(devFirst), revText);
 // 【P4】第二轮复用 devFirst 的 session：Developer 保有自己上一轮的施工认知
 // （原地写过的文件、读过的源码都还在 session.messages 里，受既有预算治理约束）
 const devSecond = await innerDev(
   withChampion(devSecondGoal, null, champion?.devFeedback2 ?? null),
   devCtx,
   {
     ...devConfig, role: 'developer', maxSteps: devConfig.maxSteps ?? 20,
     // 【P4】第二轮把首轮写入计入连续施工证据（同一 Session、同一项目）
     allowPriorWrites: true,
   },
   devFirst?._session ?? null,
 );

 /* ── 【P0.2 修复】审核后是否真的改了代码（客观事实，不做语义裁定）──
    区分四种情况，供联合报告与裁决使用：
      1. code-changed        ：审核后源码发生实际变化（修复有望落地）
      2. no-change-observed  ：审核有报告但源码一字未改 → 审核意见可能未被处理
      3. no-review-report    ：Reviewer 未产出报告 → 无从判断
      4. no-baseline         ：无法取指纹（非文件工程）→ 如实标记未知
    注意：本判定**不**宣称"缺陷已修复/未修复"，只报告"是否观察到代码变更"。
    是否修复由独立验收、人工裁决或调度 AI 依据真实证据决定。 */
 const fpAfterReview = fingerprintWorkspace(devConfig?.workspace);
 const repair = (() => {
   const EMPTY = 'd41d8cd98f00b204e9800998ecf8427e';
   if (!fpAfterReview.hash || fpAfterReview.hash === EMPTY) {
     return { status: 'no-baseline', changed: null, filesBefore: fpBeforeReview.files, filesAfter: fpAfterReview.files };
   }
   const firstRoundChanged = fpStart.hash !== fpBeforeReview.hash;
   const correctionChanged = fpBeforeReview.hash !== fpAfterReview.hash;
   let status;
   if (correctionChanged) status = 'code-changed';
   else if (firstRoundChanged) status = 'first-round-only';
   else status = revText ? 'no-change-observed' : 'no-review-report';
   return {
     status,
     changed: correctionChanged,
     firstRoundChanged,
     correctionChanged,
     hashStart: fpStart.hash,
     hashBefore: fpBeforeReview.hash,
     hashAfter: fpAfterReview.hash,
     filesStart: fpStart.files,
     filesBefore: fpBeforeReview.files,
     filesAfter: fpAfterReview.files,
     truncated: fpStart.truncated || fpBeforeReview.truncated || fpAfterReview.truncated,
     // Reviewer 是否产出了报告（有报告 ≠ 报告正确；无报告 ≠ 无问题）
     // 空白/纯换行报告不算有效审核报告（E04：缺失不得视为"未发现问题"）
     reviewerReportPresent: Boolean(revText?.trim()),
   };
 })();

  // 【§9 修复】删除"按任务状态直接算星星"的错误计分依据。
  // 正式星数只能由真实裁决事件（缺陷确认 / 错误指控确认 / 独立验收通过）改变，
  // 由 competition ledger 记账；此处不产生任何积分数值。
  const revDelta = null;

  // 有效配置取证（T01/T02）：双方真正进入 AgentLoop 的工具集与预算
  const _diag = {
    dev: {
      model: devConfig?.model?.model ?? null,
      provider: devConfig?.model?.provider ?? null,
      contextWindow: devConfig?.contextWindow ?? null,
      maxOutputTokens: devConfig?.maxOutputTokens ?? null,
      maxSteps: devConfig?.maxSteps ?? null,
      tools: devFirst?._effectiveTools ?? [],
      toolCount: (devFirst?._effectiveTools ?? []).length,
    },
    rev: {
      model: revConfig?.model?.model ?? null,
      provider: revConfig?.model?.provider ?? null,
      contextWindow: revConfig?.contextWindow ?? null,
      maxOutputTokens: revConfig?.maxOutputTokens ?? null,
      maxSteps: revConfig?.maxSteps ?? null,
      tools: revResult0?._effectiveTools ?? [],
      toolCount: (revResult0?._effectiveTools ?? []).length,
    },
    // 审核后代码是否真的变化（客观事实，供联合报告/裁决使用）
    repair,
  };
  const finalReport = buildFinalReport(devGoal, devFirst, revResult0, devSecond, repair);

  return {
    devFirst, revResult0, devSecond,
    finalReport,
    revDelta,          // 恒为 null：正式积分只由真实裁决事件改变（§9）
    repair,            // { status, changed, hashBefore/After, filesBefore/After }
    _buildSummary,
    _diag,             // 有效配置取证（T01）
    protocol: '3.31-v4',
  };
}

/**
 * reviewerPrompt — Rev 只读调查提示（确定性模板）
 */
 function buildReviewerGoal(devGoal, devReport) {
  const devText = devReport || '(reviewer saw no report from dev)';
  return [
    'Original requirement:',
    devGoal,
    '\n\nDeveloper first report (investigation only):',
    devText,
    '\n\nIndependently audit against the original requirement:',
    '\n- semantic fit / file existence / interface contract',
    '\n- behavioral completeness',
    '\n- coverage gaps & risky unhandled branches',
    '\n- actionable fixes',
    '\nReturn: findings [id/severity], evidence snippet, suggested fix, confidence.',
  ].join('\n');
}

function buildDevSecondGoal(devGoal, devReport, revReport) {
  return [
    'Original requirement:', devGoal,
    '\n\nYour own previous delivery (you are continuing the same work):', devReport || '(none)',
    '\n\nReviewer report on your work:', revReport || '(no report produced)',
    '\n\nContinue this work:',
    '\n- If the reviewer found actionable defects, fix exactly those and verify (tests / tools).',
    '\n- If the reviewer found no actionable defects, do NOT re-implement and do NOT re-explore the '
      + 'codebase. Reply with a short final delivery summary: what changed, how it was verified, '
      + 'and anything still open.',
  ].join('\n');
}

function buildFinalReport(devGoal, devFirst, revResult, devSecond, repair = null) {
  const t = (x) => {
    if (!x) return '(no report)';
    if (typeof x === 'string') return x;
    if (typeof x.result === 'string' && x.result) return x.result;
    // devFirst/devSecond 是 task 对象（含 state）；没产生 final text
    return x.state ? `[${x.state}] (no final text — model only issued tool calls)` : '(no report)';
  };
  // 【P0.2】第二部分如实标注"审核后是否观察到代码变更"。
  // 只陈述客观事实，不替 Reviewer/裁决宣布"缺陷已修复"或"未修复"。
  const repairNote = (() => {
    if (!repair) return '';
    switch (repair.status) {
      case 'code-changed':
        return '\n[observed] workspace files changed after the review round '
          + `(${repair.filesBefore}→${repair.filesAfter} files) — whether the change actually fixes the `
          + 'findings still requires independent verification.';
      case 'first-round-only':
        return '\n[first round only] code changed during the first delivery, but no change was observed '
          + 'after the review round. Reviewer findings raised against the corrected state are NOT '
          + 'confirmed as addressed.';
      case 'no-change-observed':
        return '\n[no change observed] no source change was detected during this run. If the reviewer '
          + 'raised actionable findings, they are NOT confirmed as fixed; if the developer disputes them, '
          + 'the dispute is pending arbitration.';
      case 'no-review-report':
        return '\n[no reviewer report] no audit text was produced, so no correction could be assessed.';
      default:
        return '\n[unknown] workspace fingerprint unavailable; correction cannot be assessed.';
    }
  })();
  return [
    'P1 (Developer first delivery):\n' + t(devFirst),
    '\n\nP2 (Developer correction after review):\n' + t(devSecond) + repairNote,
    '\n\nP3 (Reviewer original audit):\n' + t(revResult),
  ].join('\n');
}
