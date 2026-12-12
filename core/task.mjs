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
}) {
  const mod = await import('../storage/session.mjs');
  const createSessionStore = mod.createSessionStore;
  // 工具注册：renderedDevTools / renderedRevTools 由调用方注入（见 participantTools）
  const innerDev = async (goal, ctx, config) => {
    const store = createSessionStore(config.dataDir);
    const session = store.create({ workspace: config.workspace, model: config.model });
    const reg = createToolRegistry({ maxOutputChars: config.maxOutputChars ?? 8000, artifactDir: session.artifactDir });
    applyToolFilter(reg, ctx?.tools, config);
    const out = await runTask({
      session, goal, registry: reg, config,
      signal, onEvent: (ev) => { ctx?.onEvent?.(ev); onEvent?.(ev); },
    });
    return { session, result: out.result ?? out };
  };

  // 提取工具：取 .result 中的文本字段（若为 task 对象则读 .result string）
 function _rt(x) {
   if (!x) return '';
   if (typeof x === 'string') return x;
   // x.result 可能是 string 或 task 对象（object）
   if (typeof x.result === 'string' && x.result) return x.result;
   if (x.result && typeof x.result === 'object' && 'state' in x.result) {
     // innerDev 返回 { session, result: task } → task.result 是 string 或 undefined
     if (typeof x.result.result === 'string' && x.result.result) return x.result.result;
     // 回到 session.messages 最后一个 assistant
     const sess = x.session;
     if (sess?.messages) {
       const lastAsst = sess.messages.filter(m => m.role === 'assistant').pop();
       if (lastAsst?.content) return String(lastAsst.content).slice(0, 4000);
     }
     return '';
   }
   // 无 session 或无 messages → 返回空
   const sess = x.session;
   if (sess?.messages) {
     const lastAsst = sess.messages.filter(m => m.role === 'assistant').pop();
     if (lastAsst?.content) return String(lastAsst.content).slice(0, 4000);
   }
   return '';
 }

 const devFirst = await innerDev(devGoal, devCtx, devConfig);
 // P2-1：构造 Rev 输入（只读）—— Rev 工具集只注册只读工具（get_index/describe_project），
 // 不注册写（write_file/edit_file/execute/delete）。Rev 上下文绑定到工件路径。
 const revToolList = revTools ?? revCtx?.tools ?? ['get_index', 'describe_project'];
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
 /** Rev 工具集：先注册所有工具到 revPreReg，再按 revWhiteSet 选择注册到 revReg */
 const revReg = createToolRegistry({ maxOutputChars: revConfig.maxOutputChars ?? 8000, artifactDir: revSess.artifactDir });
 const revPreReg = createToolRegistry({ maxOutputChars: revConfig.maxOutputChars ?? 8000, artifactDir: revSess.artifactDir });
 registerFsTools(revPreReg);
 registerTerminalTools(revPreReg);
 // Rev 工具白名单：read_file 及额外允许的工具
 const revWhiteSet = new Set([
   ...(revToolList ?? []),
   'read_file', 'list_directory', 'search_files', 'search_content',
 ]);
 for (const def of revPreReg.list()) {
   if (revWhiteSet.has(def.name)) {
     revReg.register({
       name: def.name, description: def.description,
       parameters: def.parameters, sideEffect: def.sideEffect,
       timeoutMs: def.timeoutMs, handler: def.handler,
     });
   }
 }
 const revResult0 = await runTask({
   session: revSess,
   goal: buildReviewerGoal(devGoal, _rt(devFirst)),
   registry: revReg,
   config: { ...revConfig, ...revCtxSlim },
   signal,
   onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
 });

 // P2-3：客观施工摘要（return 字段 _buildSummary）。写入统计由 devFirst.reestr 记录，
 // reportRenderer 在 buildFinalReport 后消费。
 const _md5 = (str) => { try { return crypto.createHash('md5').update(str).digest('hex'); } catch { return null; } };
 const _buildSummary = {
   md5Dev: _md5(_rt(devFirst)),
   revisionCount: (_rt(revResult0)).split('\n').filter(Boolean).length,
   reviewerConfidence: _rt(revResult0).match(/confidence:\s*(\w+)/i)?.[1] ?? 'unknown',
 };

 const devSecondGoal = buildDevSecondGoal(devGoal, _rt(devFirst), _rt(revResult0));
 const devSecond = await innerDev(devSecondGoal, devCtx, {
   ...devConfig, maxSteps: devConfig.maxSteps ?? 20,
 });

  const revDelta = { Rev: 2, Dev: -2 };  // 确定性双工星数：Rev 审核后 +2，Dev 修复 -2
  const finalReport = buildFinalReport(devGoal, devFirst, revResult0, devSecond);

  return {
    devFirst, revResult0, devSecond,
    finalReport,
    revDelta,
    _buildSummary,
    protocol: '3.31-v2',
  };
}

/**
 * reviewerPrompt — Rev 只读调查提示（确定性模板）
 */
function buildReviewerGoal(devGoal, devReport) {
  return [
    'Original requirement:',
    devGoal,
    '\n\nDeveloper first report (investigation only):',
    devReport ?? '(empty)',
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
    '\n\nPrevious developer report:', devReport ?? '(empty)',
    '\n\nReviewer report:', revReport ?? '(empty)',
    '\n\nIncorporate reviewer findings; rebuild or fix; confirm with evidence (tests, tools).',
  ].join('\n');
}

function buildFinalReport(devGoal, devFirst, revResult, devSecond) {
  const t = (x) => {
    if (!x) return '(no text)';
    if (typeof x === 'string') return x;
    if (typeof x.result === 'string' && x.result) return x.result;
    // Fallback: session.messages 最后一个 assistant content
    const sess = x.session;
    if (sess?.messages) {
      const lastAsst = sess.messages.filter(m => m.role === 'assistant').pop();
      if (lastAsst?.content) return String(lastAsst.content).slice(0, 4000);
    }
    return '(no text)';
  };
  return [
    'P1 (Developer first delivery):\n' + t(devFirst),
    '\n\nP2 (Developer correction after review):\n' + t(devSecond),
    '\n\nP3 (Reviewer original audit):\n' + t(revResult),
  ].join('\n');
}

/**
 * 按 list 过滤 registry 中的工具。list 为 null/空数组时跳过过滤（全部保留）。
 * 只保留 list 中存在且在 registry 中已注册的工具。
 */
function applyToolFilter(reg, list, config) {
  // list 为 null/空 → 全部保留
  if (!list || list.length === 0) return;
  // 检查 list 中哪些在 registry 里已有
  const existing = reg.list().map(t => t.name);
  const keep = list.filter(t => existing.includes(t));
  const missing = list.filter(t => !existing.includes(t));
  if (missing.length > 0 && config?.registerFallback) {
    // 未注册工具由 fallback 回调创建
    config.registerFallback(missing, config);
  }
}
