/**
 * 【做什么】任务分层（Task Delegation）：让有限能力模型把复杂任务拆成有明确目标的子任务，
 * 每个子任务在**干净的独立上下文**里执行，结果回传主任务。
 * 【为什么存在】 任务分层的真正目的不是"多 Agent 团队"，而是**降低单次认知负担**——
 * 主任务不必在同一上下文里同时装下全部项目结构/全部源码/全部日志/全部计划/全部测试结果。
 * 把"定位故障 / 实施修复 / 独立验证"各交给一个上下文干净的子任务，模型每次只需专注一件事。
 * 【如何实现】
 * - 新增一个内置工具 `delegate_task`（注册进现有 registry，复用现有工具执行/预算/artifact 机制）。
 * - 子任务**复用同一个 drive** 执行循环（绝不另写一套子 Agent 循环，见 loop.mjs drive）。
 * - 子任务运行在自己的 Session 里（独立事件日志/独立 artifact 目录），只接收：
 * 子任务目标 + 必要约束 + 工作空间 + 权限上限 + 步数预算 + 必要的上下文提示。
 * **不继承**主任务的完整对话历史（上下文隔离，）。
 * - 继承自父任务：取消信号(signal)、权限边界(commandPolicy)、模型配置、工作空间、总步数预算。
 * 子任务**不能**自行扩大权限或绕过全局停止条件。
 * - 子任务的模型请求与 token 消耗计入整个任务的总成本（drive 返回 usage，主任务累计，/G25）。
 * - 有限深度：depth 参数控制，默认 0（子任务不能再拆子任务），防止无限递归。
 * - 子任务失败/取消**不会**让主任务无限等待：drive 总是返回终态 task，delegate_task 把它作为
 * 普通工具结果（COMPLETED 或 FAILED）回灌主任务上下文（-7）。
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
// 【做什么】Developer 全量工具集加入 render_preview。
// 【为什么】双 Agent 的 Developer 需要能渲染并核验视觉作品；Reviewer 走只读白名单，不能获得该工具。
// 【关联】buildRegistry(whiteSet=null) 给 Developer 返回 full；reviewMode 时不会注册，保持 Fail-Closed。
import { registerRenderTools } from '../tools/render.mjs';
// code_intel：只读代码智能查询。Developer 全量可用；Reviewer 加入只读白名单（它不写文件、不执行任意命令，
// 只是查询符号/引用/诊断，与 read_file/search_files 同类，能提升审核效率且无副作用）。
import { registerCodeIntelTools } from '../tools/code-intel.mjs';
import { registerReviewTools, hashWorkspaceSources } from '../tools/review.mjs';
import { workspaceFingerprint } from '../runtime/workspace-fingerprint.mjs';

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
 * @param {number} [o.maxSubtasks=1] 最多允许的子任务数（防止无限拆，）
 */
export function registerDelegationTool(registry, {
  session, config, model, workspace, dataDir, depth = 0, maxSubtasks = 1,
}) {
 // 只有顶层（depth=0）才注册委派能力；子任务默认不能再拆（有限深度，）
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

 // 子任务在自己的 Session 里执行（独立事件日志 + 独立 artifact 目录）
 // 关键：不继承父 session.messages —— 上下文隔离。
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

 // 子任务 config：继承权限边界 / 模型 / 工作空间 / 预算；步数预算受限（不能扩大）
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

 // 复用同一 drive（经 runTask）：绝不另写子 Agent 循环
 // signal 原样传入 → 父取消会立刻传到子（/-8）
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

 // 结果回传（/-5）：只回传结果摘要 + 文件引用，不回传子任务完整历史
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
 // 但主任务不会无限等待——这是普通工具结果，主循环据此决定下一步（-7）。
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
 // 【 精简】工具描述直接影响每次请求的 schema token（约 +300–500 token/请求 ×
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
 * _rt — 从 task 对象或字符串提取报告文本（模块级，供 runDualAgent 和 buildFinalReport 共用）
 */
function _rt(x) {
  if (!x) return '';
  if (typeof x === 'string') return x;
  if (typeof x.result === 'string' && x.result) return x.result;
  return '';
}

/**
 * parseStructuredVerdict — Reviewer 结构化裁决的**唯一可信入口**
 * 【做什么】从 reviewer 报告中提取并严格校验 JSON 裁决对象。
 * 【为什么】R1 明确：禁止"结构化解析失败 → 回退正文关键词 → 自动 PASS"。
 * 本函数是新版生产流程中唯一决定流程走向的裁决来源；返回 null = 裁决无效，
 * 由调用方走"格式补全 → 仍无效则 INCONCLUSIVE"，绝不进入自动 PASS。
 * 【确定性校验清单】（R1 ，全部必须满足）
 * 1. verdict 合法（PASS / FINDINGS / INCONCLUSIVE）
 * 2. findings 必须是数组
 * 3. Finding ID 唯一
 * 4. 必要字段存在（id；FINDINGS 时还要求 reason/evidence 至少其一）
 * 5. PASS 不得与非空 findings 冲突
 * 6. FINDINGS 不得缺少具体问题（findings 非空）
 * 7. JSON 完整（能 parse）
 * 8. 不得存在多个相互冲突的 verdict（报告里出现多个裁决块）
 * 【与谁关联】runDualAgent 在 revResult0 / recheck 之后调用；返回 null 时流程不放行。
 * @param {string} revText Reviewer 报告全文
 * @param {string} taskState Reviewer 任务的最终状态（FAILED 时即便有 PASS 也不采信）
 * @returns {{verdict:string, findings:array, checks:array, evidence:array}|null}
 */
export function parseStructuredVerdict(revText, taskState = null) {
  if (!revText || !revText.trim()) return null;
  // R1 -8：任务 FAILED 但输出过 PASS → 不采信
  if (taskState && String(taskState).toUpperCase() === 'FAILED') return null;

  // 【多裁决冲突检测】用正则找出所有含 "verdict" 的 JSON 对象候选，
  // 若出现两个及以上不同 verdict → 判为冲突，返回 null。
  const verdictMatches = [...revText.matchAll(/"verdict"\s*:\s*"(PASS|FINDINGS|INCONCLUSIVE)"/g)]
    .map((m) => m[1]);
  if (verdictMatches.length > 1 && new Set(verdictMatches).size > 1) return null;
  if (verdictMatches.length === 0) return null; // 无裁决字段

  // 提取裁决对象：优先取包含 verdict 的最内层 {...}。
  // 用栈扫描找第一个平衡的、且含 verdict 的 JSON 对象块。
  let obj = null;
  const candidates = [];
  for (let i = 0; i < revText.length; i++) {
    if (revText[i] !== '{') continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < revText.length; j++) {
      const ch = revText[j];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const slice = revText.slice(i, j + 1);
          if (/"verdict"\s*:/.test(slice)) candidates.push(slice);
          break;
        }
      }
    }
  }
  for (const c of candidates) {
    try { const o = JSON.parse(c); if (o && typeof o === 'object' && 'verdict' in o) { obj = o; break; } } catch {}
  }
  if (!obj) return null; // JSON 截断/不完整 → 无效

  const VALID = ['PASS', 'FINDINGS', 'INCONCLUSIVE'];
  if (typeof obj.verdict !== 'string' || !VALID.includes(obj.verdict)) return null;
  if (!Array.isArray(obj.findings)) return null;

  // ID 唯一 + 必要字段
  const ids = new Set();
  for (const f of obj.findings) {
    if (!f || typeof f !== 'object') return null;
    const id = f.id ?? f.ID ?? f.findingId;
    if (id == null || String(id).trim() === '') return null; // 必要字段：id
    const idKey = String(id);
    if (ids.has(idKey)) return null; // ID 重复
    ids.add(idKey);
    // FINDINGS 的具体问题至少要 reason 或 evidence 之一
    if (obj.verdict === 'FINDINGS') {
      const hasDetail = (f.reason && String(f.reason).trim()) || (f.evidence && String(f.evidence).trim());
      if (!hasDetail) return null;
    }
  }

  // PASS 与非空 findings 冲突 → 无效
  if (obj.verdict === 'PASS' && obj.findings.length > 0) return null;
  // FINDINGS 但无具体问题 → 无效
  if (obj.verdict === 'FINDINGS' && obj.findings.length === 0) return null;

  const checks = Array.isArray(obj.checks) ? obj.checks : [];
  const evidence = Array.isArray(obj.evidence) ? obj.evidence : [];
  return { verdict: obj.verdict, findings: obj.findings, checks, evidence, raw: obj };
}

/**
 * 【NRF-WO-064 P05 空壳 PASS 最小生产治理】
 * classifyPassEvidence — 判断一个结构合法的 PASS 是否有"用户可核查的审核依据"。
 *
 * 【为什么存在】WO-063 P03 发现：`{"verdict":"PASS","findings":[],"checks":[]}` 结构完全
 * 合法，parseStructuredVerdict 判为有效 PASS，但审核证据可能完全缺失（"空壳 PASS"）。
 * 结构合法 ≠ 审核充分。本函数把 WO-063 实验侧判定（6 反例 12/12 全绿）移植到生产。
 *
 * 【最小策略（不自动重审/不自动加请求/不建语义裁判）】
 * 综合两个确定性信号判断"是否给出了用户可核查的审核依据"：
 *   1. 结构化事实：checks / evidence 数组是否含**实质**条目（非空、非占位符、
 *      非纯确认词如 ok/looks good/no issues —— 这些是无验证信息的确认，不算证据）。
 *   2. 报告正文：human-readable 部分是否有实质内容（非空、非仅 verdict 行/无信息确认行）。
 * 两者都空 → 空壳 PASS → 产品语义上降级为 INCONCLUSIVE（不足以作为交付结论）。
 * 任一有实质依据 → 保留 PASS（合法审核，不机械拒绝）。
 *
 * 【硬约束（P05/P03 边界）】
 * - 审核充分性不靠"字数/检查项数量/工具调用次数"机械判定：40 字与 ≥3 字只是
 *   "是否有实质内容"的保守下限，不是充分性阈值；调用了只读工具 ≠ 审核有效（不单独加分）。
 * - 报告正文有依据时，不机械拒绝仅因 checks 数组为空（或仅含确认词）。
 * - Harness 只判断"证据是否存在 + 协议是否完整"，不理解代码语义。
 * - 不自动加模型请求、不自动复审、不建复杂语义裁判。
 *
 * 【与谁关联】runDualAgent 在 structuredVerdict.verdict==='PASS' 时调用；
 * 空壳 → finalVerdict 降级 INCONCLUSIVE。复用 WO-063 反例集验证。
 *
 * @param {object} sv parseStructuredVerdict 的返回（{verdict,findings,checks,evidence}）
 * @param {string} revText Reviewer 报告全文
 * @returns {{classification:'valid'|'empty-shell'|'not-a-pass'|'invalid-protocol', reasons:string[]}}
 */
export function classifyPassEvidence(sv, revText) {
  // 【NRF-WO-065 P03】"有 checks 但没有真实验证"不得冒充审核证据。
  // 纯确认/无信息词（ok / looks good / no issues / all good / lgtm …）是结构上的占位，
  // 不是用户可核查的验证依据。整条精确匹配才过滤——'tests pass'、'syntax OK' 这类
  // 含实际验证语义的条目不受影响（不误伤）。这是确定性黑名单，零模型调用、无语义裁判。
  const TRIVIAL = /^(n\/?a|none|no\.?|na|-+|x|✓|ok|okay|yes|yep|lgtm|fine|good|great|nice|pass(?:ed)?|done|success(?:ful)?|looks?\s+(?:good|fine|ok|okay)|all\s+(?:good|fine|ok)|no\s+(?:issues?|problems?|defects?|errors?|bugs?))\s*[.!]?$/i;
  const countSubstantive = (arr) => {
    if (!Array.isArray(arr)) return 0;
    let n = 0;
    for (const x of arr) {
      if (typeof x !== 'string') continue;
      const t = x.trim();
      if (t.length >= 3 && !TRIVIAL.test(t)) n++;
    }
    return n;
  };
  const evidence = {
    checksSubstantive: countSubstantive(sv?.checks),
    evidenceSubstantive: countSubstantive(sv?.evidence),
  };
  // 报告正文实质度：去掉末尾 JSON 裁决块 + 纯 verdict 标记行 / 无信息确认行后的有效正文
  let hasReportBody = false;
  if (typeof revText === 'string' && revText.length > 0) {
    let body = revText;
    const start = revText.search(/\{\s*"verdict"\s*:/);
    if (start >= 0) body = revText.slice(0, start);
    const lines = body.split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^(PASS|FINDINGS|INCONCLUSIVE)[\s:：]*$/i.test(l) && !/^no (?:issues|defects|problems)/i.test(l));
    hasReportBody = lines.join('\n').trim().length >= 40;
  }
  const reasons = [];
  if (!sv || typeof sv !== 'object') return { classification: 'invalid-protocol', reasons: ['no structured verdict'] };
  if (sv.verdict !== 'PASS') return { classification: 'not-a-pass', reasons: [`verdict=${sv.verdict}`] };
  if (evidence.checksSubstantive === 0 && evidence.evidenceSubstantive === 0 && !hasReportBody) {
    reasons.push('no substantive checks / evidence / report body');
    return { classification: 'empty-shell', reasons };
  }
  if (evidence.checksSubstantive > 0) reasons.push(`${evidence.checksSubstantive} checks`);
  if (evidence.evidenceSubstantive > 0) reasons.push(`${evidence.evidenceSubstantive} evidence items`);
  if (hasReportBody) reasons.push('report body has substance');
  return { classification: 'valid', reasons };
}

/**
 * runDualAgent — 双 Agent 协作编排入口
 * 【职责】Deliverer 第一次施工 → Reviewer 独立审核 → Developer 第二次施工修复 →
 * Harness 合并三部分联合交付报告。全程确定性代码编排，零常驻调度器。
 * 【实现（确定性）】
 * ① Dev 第一次子任务（runTask，独立 session / 独立 model，工具：fs + terminal）
 * ② Rev 独立子任务（独立 sessionId，只读调查 prompt，不继承 Appliction history）
 * ③ Dev 第二次子任务（devFirst.result 作为反馈源，对比 Rev 报告修复）
 * ④ 合并三部分联合交付报告（P1 Dev final / P2 Dev diff / P3 Rev 原文）
 * 【鉴权/隔离】复用 AsyncLocalStorage（parent set，registerDelegationTool 读出），
 * 子任务在独立会话，禁止 _load state 污染父上下文。
 * 【用法】runDualAgent({ devGoal, devCtx, revCtx, devConfig, revConfig, signal, onEvent,
 * devReasoningEffort, revReasoningEffort })
 * → { devSess, revSess, devFirst, revResult, finalReport, revDelta }
 * 【可选参数】
 * devReasoningEffort: Developer 推理强度（low/medium/high/xhigh），透传给 runTask。
 * revReasoningEffort: Reviewer 推理强度（low/medium/high/xhigh），透传给 runTask。
 * 两者均可为 undefined（默认行为不变，由模型/网关自行决定）。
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
  devReasoningEffort,  // 可选：Developer 推理强度（low/medium/high/xhigh），透传给 runTask
  revReasoningEffort,  // 可选：Reviewer 推理强度（low/medium/high/xhigh），透传给 runTask
  enableRecheck = false,  // 【R1 】复审默认关闭：默认只审核一次。显式 true 才启用第二轮复审。
  verdictCompletion = true, // 【R1 】裁决无效时是否允许一次格式补全（不重新审核）
  devReuseSession = false, // 【R1 】A/B 对照用：true=Dev 第二轮复用首轮 Session（施工连续性），默认 false=独立 Session
  reviewAllowScripts = false, // 是否给 Reviewer 开放 run_test（执行任意脚本）。默认 false=禁用（无可靠隔离）
  remediateExecutor = 'developer', // 【NRF-WO-064 P02】整改执行者：'developer'（默认，原 Developer）
  //   | 'reviewer'（用户授权 Reviewer 直接整改，只读角色→施工角色的显式转换）
  remediateScope = 'findings', // 【NRF-WO-064 P02.4】整改范围：'findings'（聚焦已发现的问题，默认）
  //   | 'all'（Reviewer 接管时全量重审；仅在 remediateExecutor='reviewer' 且有明确授权时使用）
  language = 'en',  // 界面语言（zh/en）：联合报告与系统事实摘要按此本地化，默认英文兼容既有协议
}) {
  const mod = await import('../storage/session.mjs');
  const createSessionStore = mod.createSessionStore;

  // 任务开始前的源码指纹：用于区分"首轮就改好了"与"审核后才改好"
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

  /**
   * fingerprintWorkspace — workspace 源码指纹（用于判定"审核后是否真的改过代码"）
   * 【做什么】对 workspace 内受管源码文件做内容哈希，返回稳定摘要。
   * 【为什么】`allowPriorWrites` 让第二轮"首轮有写入"就算完成，这无法区分
   * "Developer 真的修了 Reviewer 指出的问题" 与 "只输出了一份完成总结"。
   * 明确：上一轮施工证据不得自动成为下一轮修复成功证据。
   * 本函数提供客观事实（文件内容变了 / 没变），由报告与 GUI 如实呈现，
   * Harness 不替 Developer 判断"审核意见是否成立"。
   * 【边界】只扫描受管源码，限制深度与文件数（不做重量级文件监控）：
   * 跳过 node_modules / .git / data / .workbuddy / dist / logs / sessions。
   * 【与谁关联】runDualAgent 的两轮之间调用；结果进入 _diag.repair 与 finalReport。
   */
  function fingerprintWorkspace(ws) {
    // 统一到 runtime/workspace-fingerprint.mjs。
    // 此前是内嵌实现：注释声称跳过 data/.workbuddy/dist/logs/sessions，实际只跳了
    // node_modules/.git，session json 等运行时数据被计入指纹；且目录表与扩展名表与
    // core/loop.mjs 的 snapshotWorkspace 不一致，同一任务可能在两处得出相反结论。
    // 规则只保留一份，本函数仅做转发（返回结构 hash/files/truncated/dirs 保持不变）。
    return workspaceFingerprint(ws);
  }

  /**
   * buildRegistry — 统一构造角色工具注册表
   * 【做什么】先在一张临时 registry 里注册全量工具，再按 whiteSet 复制到返回的 registry。
   * 【为什么必须这样】registry 无 remove API；且此前 innerDev 直接 createToolRegistry 后
   * 不注册任何工具 → Developer 的 registry 为 0 个工具 → 模型无法 write_file → 3 步空转 FAILED。
   * 这是"不同模型都出现 3 步失败"的 Harness 根因，不是模型能力边界。
   * 【与谁关联】innerDev（Developer，whiteSet=null → 全量）；Reviewer 块（只读白名单）。
   * @param {Set<string>|null} whiteSet null 表示保留全量
   * @param {boolean} reviewMode true 时禁用通用 execute_command（R1 Reviewer 不注册任意命令执行）
   */
  function buildRegistry(whiteSet, { maxOutputChars, artifactDir }, reviewMode = false, reviewAllowScripts = false) {
    const full = createToolRegistry({ maxOutputChars, artifactDir });
    registerFsTools(full);
    // 【R1 】Reviewer 模式不注册通用 execute_command（实测可通过 shell 重定向改源码）。
    if (!reviewMode) registerTerminalTools(full);
    registerDocumentTools(full);
    registerDocumentCreateTools(full);
    //  Developer 全量工具集可渲染作品；Reviewer 不注册，避免只读角色产生 PNG 副作用。
    if (!reviewMode) registerRenderTools(full);
    // code_intel 只读无副作用：Developer 与 Reviewer 都需要。注册到 full 后由下方白名单过滤，
    // Reviewer 是否能用取决于 revWhiteSet 是否包含 code_intel（见下方，已加入）。
    registerCodeIntelTools(full);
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
    // 【R1 / P8】Reviewer 专用受限验证工具：
    // 默认只注册 verify_syntax（node --check，不执行代码，安全）。
    // run_test 执行任意脚本，实测可越权，默认禁用；仅 reviewAllowScripts:true 时开放（用户显式授权的可信环境）。
    if (reviewMode) registerReviewTools(out, { allowScriptExecution: reviewAllowScripts === true });
    return out;
  }

  /**
   * innerDev — Developer 施工（可分两轮，第二轮复用同一 Session 保认知连续）
   * @param {object|null} reuseSession 传入 devFirst 的 session 时，第二轮在此 session 内续作 →
   * Developer 能看到自己上一轮的施工历史（P4：Developer 连续，Reviewer 独立）。
   * @param {string} [reasoningEffort] 推理强度（low/medium/high/xhigh），透传给 runTask。
   * 为 undefined 时与旧行为一致（由模型/网关自行决定）。
   */
  const innerDev = async (goal, ctx, config, reuseSession = null, reasoningEffort = undefined) => {
    const store = createSessionStore(config.dataDir);
    const session = reuseSession
      ?? store.create({ workspace: config.workspace, model: config.model });
    // registry 必须注册真实工具（此前为空是 3 步失败的根因）。
    // ctx.tools 存在时才作为白名单；否则全量（Developer 需要写入能力）。
    const whitelist = Array.isArray(ctx?.tools) && ctx.tools.length ? new Set(ctx.tools) : null;
    const reg = buildRegistry(whitelist, {
      maxOutputChars: config.maxOutputChars ?? 8000,
      artifactDir: session.artifactDir,
    });
    const out = await runTask({
      session, goal, registry: reg, config,
      signal, onEvent: (ev) => { ctx?.onEvent?.(ev); onEvent?.(ev); },
      reasoningEffort,
    });
    // 有效配置取证（T01）：记录真正进入 AgentLoop 的工具集
    out._effectiveTools = reg.list().map((t) => t.name);
    out._session = session;   // 供第二轮复用
    return out;
  };

 const devFirst = await innerDev(
   withChampion(devGoal, champion?.devIntro, champion?.devFeedback),
   devCtx,
   { ...devConfig, role: 'developer' },
   null,
   devReasoningEffort,
 );
 // 首轮结束时的源码指纹：用于后续判定"审核后是否真的改了代码"
 const fpBeforeReview = fingerprintWorkspace(devConfig?.workspace);
 // P2-1：构造 Rev 输入（只读）—— Rev 工具集只注册只读调查工具，
 // 不注册写（write_file/edit_file/execute/delete）。Rev 上下文绑定到工件路径。
 const revToolList = revTools ?? revCtx?.tools ?? ['read_file', 'list_directory', 'search_files'];
 const devFirstReport = effectiveDevReport(devFirst, 'Developer first delivery', null, language);
 const revCtxSlim = {
   mode: 'review-only',
   goal: '[review-only] 基于已有的 Engineer Output 独立调查设计/实施/测试完成性',
   context: {
     devGoal: String(devGoal ?? ''),
     devOutput: devFirstReport,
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
 // 【R1 权限收口】不再给 Reviewer 注册通用 execute_command（实测 shell 重定向可改源码）。
 // 改用受限的 verify_syntax / run_test（参数化、不经 shell、源码哈希可审计），
 // 由 buildRegistry(reviewMode=true) 在 out 上额外注册。
const revWhiteSet = new Set([
  ...(revToolList ?? []),
  'read_file', 'list_directory', 'search_files',
  'code_intel', // 只读代码智能查询：提升 Reviewer 跨文件核验效率，无写入/无命令执行副作用
]);
 const revReg = buildRegistry(revWhiteSet, {
   maxOutputChars: revConfig.maxOutputChars ?? 8000,
   artifactDir: revSess.artifactDir,
 }, true, reviewAllowScripts === true); // reviewMode=true；run_test 默认禁用
 // 【R1 完整性证据】审核开始前的源码哈希，审核后比对，检测 Reviewer 是否越权改源码
 const revSrcHashBefore = hashWorkspaceSources(revConfig?.workspace?.root ?? revConfig?.workspace);
 // 【R7 可控实验】revOverride：给定文本时跳过真实 Rev 推理，直接作为 Reviewer 报告。
 // 只用于"正确代码 + 错误审核意见"之类可控机制实验，不代表真实误报率。
 // 默认（不提供）走真实 Reviewer，行为与旧版完全一致。
 const revResult0 = (typeof revOverride === 'string' && revOverride.length > 0)
   ? { result: revOverride, state: 'COMPLETED', stepIndex: 0, _controlled: true, _session: revSess }
   : await runTask({
     session: revSess,
     goal: withChampion(
       buildReviewerGoal(devGoal, devFirstReport),
       champion?.revIntro,
       champion?.revFeedback,
     ),
     registry: revReg,
     // role: 'reviewer' → 循环内不要求"工程写入证据"，只读审核产出文本即视为完成
     // 【R1 】memory:false → 禁用主动历史召回，防止 Reviewer 经共享 dataDir 召回 Developer 内部记录
     // 【NRF-WO-070 P01 执行边界收口】Reviewer 审核使用"普通任务初始预算"，不因审核角色
     //   自动扩大：maxSteps 取 revConfig.maxSteps ?? 12（与 Developer 普通任务一致），
     //   budgetExtensions: 0 禁用动态扩展（loop.mjs 的 hasProgress 信号对只读审核极易命中——
     //   读不同文件→不同结果哈希、调用≥8次零失败，此前导致审核 12→24→48 步扩展）。
     //   达到该上限时 runTask 返回 FAILED(step_budget_exhausted) → parseStructuredVerdict
     //   对 FAILED 状态返回 null → 走 INCONCLUSIVE（不伪造 PASS），复用现有 no_progress/终止机制，
     //   不新增预算系统、不无限续期、不自动重新审核。
     config: { ...revConfig, ...revCtxSlim, role: 'reviewer', memory: false, maxSteps: revConfig.maxSteps ?? 12, budgetExtensions: 0 },
     signal,
     onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
     reasoningEffort: revReasoningEffort,
   });
 revResult0._effectiveTools = revReg.list().map((t) => t.name);
 // 【R1 】Reviewer 审核后源码完整性：若正式源码在审核阶段被修改 → 记录违规。
 // 即使 Reviewer 输出 PASS，也不得据此放行（Fail-Closed）。
 const revSrcHashAfter = hashWorkspaceSources(revConfig?.workspace?.root ?? revConfig?.workspace);
 const reviewSourceIntegrityViolation = Boolean(revSrcHashBefore) && revSrcHashBefore !== revSrcHashAfter;
 if (reviewSourceIntegrityViolation) {
   onEvent?.({ type: 'dual-agent:integrity-violation', data: { phase: 'review', before: revSrcHashBefore, after: revSrcHashAfter } });
 }

 // P2-3：客观施工摘要（return 字段 _buildSummary）。写入统计由 devFirst.reestr 记录，
 // reportRenderer 在 buildFinalReport 后消费。
 const _md5 = (str) => { try { return crypto.createHash('md5').update(str).digest('hex'); } catch { return null; } };
 const revText = _rt(revResult0);
 const _buildSummary = {
   md5Dev: _md5(_rt(devFirst)),
   revisionCount: revText.split('\n').filter(Boolean).length,
   reviewerConfidence: revText.match(/confidence:\s*(\w+)/i)?.[1] ?? 'unknown',
 };

 const devSecondGoal = buildDevSecondGoal(devGoal, devFirstReport, revText);

 /* ── R1 裁决分流：结构化裁决是唯一可信入口，无文本降级 ──
    1. parseStructuredVerdict(revText, taskState) 严格校验
    2. 无效 → 允许一次"格式补全"请求（同一 reviewer session，只补全裁决，不重新审核）
    3. 仍无效 → INCONCLUSIVE（绝不自动 PASS）
    4. PASS → 跳过 Dev 第二轮；FINDINGS → 整改一次；INCONCLUSIVE → 如实交付 */
 let devSecond = null;
 let structuredVerdict = parseStructuredVerdict(revText, revResult0.state);
 let verdictSource = structuredVerdict ? 'structured' : null;
 let completionAttempted = false;
 // 【NRF-WO-069 P02】裁决格式补全是一次真实的 Reviewer 模型请求，但此前其 usage
 // 只被局部 completion 变量持有、取完文本即丢弃，导致 Token 归因少算（真实任务漏计 11991）。
 // 这里显式保存整个 task 对象，供 summarizeDualUsage / buildRunCostRecord 归入 Reviewer 审核成本。
 // 注意：不与上方布尔参数 verdictCompletion（是否允许补全）同名，内部变量用 completionTask。
 let completionTask = null;

 // 【R1 】裁决无效时的一次格式补全：不重新审核、不再次读取源码，
 // 只把已有报告交给同一 reviewer session，要求把结论规范化为唯一 JSON 裁决。
 if (!structuredVerdict && verdictCompletion && !(typeof revOverride === 'string' && revOverride.length > 0)) {
   completionAttempted = true;
   onEvent?.({ type: 'dual-agent:verdict-completion', data: { reason: 'invalid-or-missing-verdict' } });
   try {
     const completionGoal = [
       'Your previous audit report did not contain a VALID machine-readable verdict object.',
       'Do NOT re-audit. Do NOT re-read source files. Only restate your existing conclusion',
       'as ONE JSON object on its own line, with this exact schema:',
       '{"verdict":"PASS|FINDINGS|INCONCLUSIVE","findings":[],"checks":[]}',
       'Rules: PASS requires findings=[]; FINDINGS requires >=1 finding with id/reason or id/evidence;',
       'if you cannot decide, use INCONCLUSIVE with findings=[]. Output ONLY the JSON object.',
       '\n\nYour previous report:\n' + revText.slice(0, 2000),
     ].join('\n');
     const completion = await runTask({
       session: revSess, goal: completionGoal,
       registry: revReg,
       // 【NRF-WO-073 P0 修复】补全请求同样受 WO-070 固定审核预算约束：budgetExtensions:0，
       // 杜绝"首轮 12 步 + 补全 3→15 步"绕过审核上限。只规范化裁决，不重新审核/不扩展预算。
       config: { ...revConfig, ...revCtxSlim, role: 'reviewer', memory: false, maxSteps: 3, budgetExtensions: 0 },
       signal,
       onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
       reasoningEffort: revReasoningEffort,
     });
    const completionText = _rt(completion);
    completionTask = completion; // 【NRF-WO-069 P02】保留usage，不丢弃真实请求成本
    // 【NRF-WO-073 P0 修复】Fail-Closed 击穿：首轮审核若因预算耗尽/失败被判 FAILED，
    // 原 parseStructuredVerdict 会用 FAILED 拦截；但补全任务自身通常是 COMPLETED，
    // 此前传 completion.state 使这道防线失效 → 未审完的报告被补全请求"洗白"成 PASS。
    // 修复：把首轮审核状态 revResult0.state 一并传入，只要首轮 FAILED 就继续拦截。
    const effectiveReviewState = (revResult0?.state === 'FAILED')
      ? 'FAILED'
      : completion.state;
    structuredVerdict = parseStructuredVerdict(completionText, effectiveReviewState);
    if (structuredVerdict) verdictSource = 'structured-after-completion';
   } catch (e) {
     onEvent?.({ type: 'dual-agent:verdict-completion-failed', data: { error: String(e?.message ?? e).slice(0, 120) } });
   }
 }

 let passVerdict = false;
 let isFindings = false;
 let isInconclusive = false;
 if (structuredVerdict) {
   passVerdict = structuredVerdict.verdict === 'PASS';
   isFindings = structuredVerdict.verdict === 'FINDINGS';
   isInconclusive = structuredVerdict.verdict === 'INCONCLUSIVE';
 } else {
   // 【R1 】无有效裁决一律 INCONCLUSIVE，绝不回退正文关键词自动 PASS
   isInconclusive = true;
 }
 // 【R1 Fail-Closed】Reviewer 阶段源码完整性被破坏 → 不得放行，强制 INCONCLUSIVE
 if (reviewSourceIntegrityViolation) {
   passVerdict = false;
   isFindings = false;
   isInconclusive = true;
 }
 // 【NRF-WO-064 P05 空壳 PASS 最小生产治理】结构合法的 PASS 若审核证据完全缺失
 // （无 checks / 无 evidence / 无报告正文实质 / 未调用只读工具）→ 降级 INCONCLUSIVE。
 // 不强制 checks 数量/字数，正文有依据则不机械拒绝；不自动重审、不自动加请求。
 let emptyShellPass = false;
 if (passVerdict) {
   const cls = classifyPassEvidence(structuredVerdict, revText);
   if (cls.classification === 'empty-shell') {
     emptyShellPass = true;
     passVerdict = false;
     isInconclusive = true;
   }
 }
 if (passVerdict) {
   onEvent?.({ type: 'dual-agent:pass', data: { reason: 'review-passed', source: verdictSource, revText: revText.slice(0, 200) } });
 } else if (isInconclusive) {
   onEvent?.({
     type: 'dual-agent:inconclusive',
     data: {
       reason: emptyShellPass ? 'empty-shell-pass' : (completionAttempted ? 'verdict-invalid-after-completion' : 'reviewer-inconclusive'),
       revText: revText.slice(0, 200),
     },
   });
 } else if (isFindings) {
   // Dev 整改使用**独立 Session**，通过 goal 注入报告 + 审核报告 + 完整源码。
   onEvent?.({ type: 'dual-agent:findings', data: { reason: 'review-findings', findings: structuredVerdict.findings.length, source: verdictSource, executor: remediateExecutor } });
   if (remediateExecutor === 'reviewer') {
     // 【NRF-WO-064 P02 角色转换】用户授权 Reviewer 直接整改：
     // Reviewer 从只读审核者转为施工者（builder），用**自己的**模型（revConfig.model），
     // 走与 Developer 相同的 innerDev 执行路径（全量工具集），在同一个受控 workspace 内。
     // 角色转换不授予隐式写权限——它显式复用 Developer 的施工工具机制（同一 drive 循环），
     // 不建第三套执行器。其整改报告标注为"builder verification"而非"独立审核"。
     onEvent?.({ type: 'dual-agent:remediation-takeover', data: { executor: 'reviewer', reason: 'user-authorized-reviewer-remediation' } });
     const revRemediationGoal = buildReviewerRemediationGoal(devGoal, revText);
     devSecond = await innerDev(
       withChampion(revRemediationGoal, null, null),
       // 使用 Reviewer 的模型与上下文（角色转换后由 Reviewer 执行施工）
       revCtx,
       {
         ...revConfig, role: 'developer', maxSteps: revConfig.maxSteps ?? 20,
         revision: true,
       },
       null, // 独立 Session（角色转换是新上下文，不复用审核 Session）
       revReasoningEffort,
     );
     // 标记：本轮整改由 Reviewer 执行（角色转换），不是 Developer
     devSecond._remediationExecutor = 'reviewer';
   } else {
     // 默认：原 Developer 整改（行为与旧版完全一致）
     devSecond = await innerDev(
       withChampion(devSecondGoal, null, champion?.devFeedback2 ?? null),
       devCtx,
       {
         ...devConfig, role: 'developer', maxSteps: devConfig.maxSteps ?? 20,
         revision: true,
       },
       devReuseSession ? (devFirst?._session ?? null) : null,
       devReasoningEffort,
     );
     devSecond._remediationExecutor = 'developer';
   }
 }

 /* ── R1 复审默认关闭（用户原始设计只审核一次）──
    仅当调用方显式 enableRecheck=true 且 Dev 整改后代码确有变化时，才启动第二轮 Reviewer。
    "Developer 已修复" 与 "Reviewer 已确认修复" 严格区分：默认不复审，finalReport 如实标注
    "首次审核结论 + Developer 整改结果 + 独立测试结果 + 是否经过再次审核"。 */
 let recheck = null;
 let fpAfterCorrection = null;
 if (devSecond && enableRecheck) {
   fpAfterCorrection = fingerprintWorkspace(devConfig?.workspace);
   const codeChangedAfterCorrection = fpBeforeReview.hash !== fpAfterCorrection.hash;
   if (codeChangedAfterCorrection) {
     // 代码有变化 → 需要复审
     onEvent?.({ type: 'dual-agent:recheck', data: { reason: 'code-changed-after-correction' } });
     const recheckSess = createSessionStore(revConfig.dataDir).create({
       workspace: revConfig.workspace, model: revConfig.model,
       createdBy: 'runDualAgent:recheck',
     });
     recheck = await runTask({
       session: recheckSess,
       goal: buildRecheckGoal(devGoal, _rt(devSecond)),
       registry: revReg,
       // 【NRF-WO-075 P03 修复】复审(recheck)与首轮审核同属 Reviewer，必须遵守 WO-070 固定预算：
       // 此处未设 budgetExtensions 会回落 loop.mjs 默认 2 → 12→24→48 步动态扩展，绕过固定审核上限。
       // 补 budgetExtensions:0 与首轮(revResult0)/补全一致，保持"有限推理 + Fail-Closed"语义。
       // 不改 enableRecheck 默认值（默认关闭属产品决策），仅在显式开启复审时约束预算。
       config: { ...revConfig, mode: 'review-only', role: 'reviewer', memory: false, budgetExtensions: 0 },
       signal,
       onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
       reasoningEffort: revReasoningEffort,
     });
     recheck._effectiveTools = revReg.list().map((t) => t.name);
   }
 }

 /* ── 审核后是否真的改了代码（客观事实，不做语义裁定）──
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

  // 【修复】删除"按任务状态直接算星星"的错误计分依据。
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
      // 【NRF-WO-070】记录审核**实际生效**的预算：固定 maxSteps（不扩展），
      // 与 revConfig.maxSteps（用户配置原始值）区分，供验收对比修改前后执行边界。
      maxSteps: revConfig?.maxSteps ?? 12,
      budgetExtensions: 0,   // 审核禁用动态扩展（NRF-WO-070 P01）
      tools: revResult0?._effectiveTools ?? [],
      toolCount: (revResult0?._effectiveTools ?? []).length,
    },
    // 审核后代码是否真的变化（客观事实，供联合报告/裁决使用）
    repair,
    // 【NRF-WO-064 P05】空壳 PASS 降级取证
    emptyShellPass,
  };
  // 【R1 】最终裁决逻辑：全程只用结构化裁决，无文本降级。
  // 有 recheck → 复审结构化裁决；复审无有效裁决 → DISPUTE（不自动 PASS）
  // 无 recheck → 用首轮分流结果
  const recheckVerdict = recheck ? parseStructuredVerdict(_rt(recheck), recheck.state) : null;
  let finalVerdict;
  if (recheck) {
    if (recheckVerdict) {
      finalVerdict = recheckVerdict.verdict === 'PASS' ? 'PASS' : recheckVerdict.verdict === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'DISPUTE';
    } else {
      finalVerdict = 'DISPUTE'; // 复审裁决无效 → 提交人工，不自动 PASS
    }
  } else if (isInconclusive) {
    finalVerdict = 'INCONCLUSIVE';
  } else {
    finalVerdict = passVerdict ? 'PASS' : 'FINDINGS';
  }

  // 【NRF-WO-064 P04 联合报告区分审核 vs 施工】
  // remediationExecutor：'developer'（默认）| 'reviewer'（角色转换）。
  // 当 Reviewer 执行整改时，其"整改报告"是 builder verification（自己改了自己验），
  // 不是独立审核；联合报告与 _diag 据此如实区分。
  const remediationExecutor = devSecond?._remediationExecutor || 'developer';

  const finalReport = buildFinalReport(devGoal, devFirst, revResult0, devSecond, repair, recheck, finalVerdict, remediationExecutor, language);

  return {
    devFirst, revResult0, devSecond, recheck,
    verdictCompletion: completionTask, // 【NRF-WO-069 P02】裁决格式补全请求（含 usage），用于完整 Token 归因
    finalReport,
    verdict: finalVerdict,
    structuredVerdict,   // 首轮结构化裁决（可能为 null）
    recheckVerdict,      // 复审结构化裁决（可能为 null）
    reviewSourceIntegrityViolation, // 【R1 】Reviewer 阶段是否越权改了源码
    revSrcHashBefore, revSrcHashAfter,
    devReuseSession,     // 【R1 】第二轮 Session 策略（A/B 对照记录）
    remediationExecutor, // 【NRF-WO-064 P02/P04】整改执行者：'developer'|'reviewer'
    emptyShellPass,      // 【NRF-WO-064 P05】空壳 PASS 被降级 INCONCLUSIVE（true 时表示已降级）
    revDelta,            // 恒为 null：正式积分只由真实裁决事件改变
    repair,              // { status, changed, hashBefore/After, filesBefore/After }
    _buildSummary,
    _diag,               // 有效配置取证（T01）
    protocol: '3.31-v6',
  };
}

/**
 * isPassReview — 确定性判定 Reviewer 报告是否为 PASS
 * 【做什么】检查 reviewer 文本是否表达"通过"结论。
 * 【判定规则】（全部满足才为 PASS）：
 * 1. 文本中包含 "PASS"（大小写不敏感，作为独立词）
 * 2. 文本中**不包含** "FINDINGS"（大小写不敏感）
 * 3. 文本**不包含** "DEFECT" 或 "BUG" 作为独立词（表明发现了具体问题）
 * 【为什么】 阶段 B：PASS → 直接交付，不触发 Dev 第二轮。
 * 用确定性文本匹配而非语义理解——Reviewer 的输出格式由 buildReviewerGoal 约束，
 * PASS/FINDINGS 是明确的结论标记。
 * 【与谁关联】runDualAgent 在 revResult0 之后调用；决定流程走向。
 * @param {string} revText Reviewer 报告文本
 * @returns {boolean} true = PASS（无需整改），false = 有 findings（需整改或分歧）
 */
function isPassReview(revText) {
  if (!revText || !revText.trim()) return false;  // 空报告不算 PASS
  const upper = revText.toUpperCase();
  if (!upper.includes('PASS')) return false;
  if (upper.includes('FINDINGS')) return false;
  // DEFECT/BUG 只在 FINDINGS 上下文中才表示"发现了问题"
  // "No defects found" 是 PASS 的表达，不应阻止 PASS 判定
  return true;
}

/**
 * buildReviewerGoal — Rev 只读调查提示（确定性模板）
 * 要求输出结构化 JSON 裁决对象 + 人类可读报告。
 * 【输出格式】报告末尾必须包含一个 JSON 块：
 * {"verdict":"PASS|FINDINGS|INCONCLUSIVE","findings":[...],"checks":[...],"evidence":[...]}
 * 【为什么】 不得仅凭正文是否包含 PASS 字样决定通过。
 * Harness 用 parseStructuredVerdict 解析并校验结构。
 */
function buildReviewerGoal(devGoal, devReport) {
  const devText = devReport || '(reviewer saw no report from dev)';
  return [
    'Original requirement:',
    devGoal,
    '\n\nDeveloper first report (investigation only):',
    devText,
    '\n\nIndependently audit the COMPLETE workspace source code against the original requirement.',
    '\n- Check semantic fit, file existence, interface contract, behavioral completeness',
    '\n- Check for syntax errors, logic gaps, cross-file dependency issues',
    '\n- Check exception handling and edge cases',
    '\n- Check test coverage of critical paths',
    '\n\nYou MAY use read_file, list_directory, search_files, and verify_syntax (node --check on a file).',
    '\nverify_syntax does not execute code. You cannot run arbitrary project scripts in this environment.',
    '\n\nOUTPUT FORMAT — your report MUST contain a human-readable section followed by a JSON verdict block:',
    '\n\nFirst, write a brief audit summary in plain text.',
    '\nIf you found issues, list each with: [F1] severity, file, line, evidence, reason, suggested fix.',
    '\nIf no issues, state clearly why the code is correct.',
    '\n\nThen, at the VERY END, output this exact JSON structure (on its own line):',
    '\n{"verdict":"PASS","findings":[],"checks":["<what you checked>"],"evidence":["<key evidence>"]}',
    '\n- verdict: "PASS" (no defects) | "FINDINGS" (defects found) | "INCONCLUSIVE" (cannot determine)',
    '\n- findings: array of {id,severity,file,line,evidence,reason,fix} — empty for PASS/INCONCLUSIVE',
    '\n- checks: array of strings describing what you verified',
    '\n- evidence: array of strings with key code snippets or test output',
    '\n\nDo NOT fabricate problems. If the code is correct, output PASS with empty findings.',
  ].join('\n');
}

/**
 * buildDevSecondGoal — Developer 整改目标
 * 要求逐项 ACCEPT/REJECT/PARTIAL + 结构化整改报告。
 * 【做什么】Developer 收到 Reviewer 报告后，必须对每个 finding 给出明确立场：
 * ACCEPT（认可并修复）/ REJECT（不认可，附技术依据）/ PARTIAL（部分认可）
 * 【约束】不得静默忽略；REJECT 必须附源码或运行证据；不得无关重写整个工程。
 */
function buildDevSecondGoal(devGoal, devReport, revReport) {
  return [
    'Original requirement:', devGoal,
    '\n\nYour own previous delivery (you are continuing the same work):', devReport || '(none)',
    '\n\nReviewer report on your work:', revReport || '(no report produced)',
    '\n\nYOUR TASK — process EVERY review finding with a structured response:',
    '\n\nFor EACH finding [F1, F2, ...] in the reviewer report, you MUST respond with one of:',
    '\n  ACCEPT:    You agree the finding is valid. Analyze root cause, make the minimal sufficient fix,',
    '\n                run relevant tests, and describe what you changed (file, line, before→after).',
    '\n  REJECT:    You disagree the finding is valid. Provide SPECIFIC technical evidence',
    '\n                (code snippet, execution output, or logical proof) for why it is not a real defect.',
    '\n                Do NOT reject without concrete evidence.',
    '\n  PARTIAL:   You partially agree. Explain exactly which part you fix and which you dispute, with evidence.',
    '\n\nRULES:',
    '\n- Do NOT silently ignore any finding. Every finding gets an explicit response.',
    '\n- Do NOT re-implement from scratch. Work on the existing code.',
    '\n- Do NOT rewrite unrelated code to "fix" one issue.',
    '\n- Cross-file fixes are allowed when the root cause spans multiple files.',
    '\n- Run relevant tests (execute_command) to verify your fixes before reporting.',
    '\n\nCORRECTION REPORT FORMAT (at the end of your response):',
    '\n---CORRECTION-REPORT---',
    '\nF1: ACCEPT | REJECT | PARTIAL',
    '\n  action: <what you did or why you disagree>',
    '\n  evidence: <code snippet / test output / reasoning>',
    '\n  files_changed: <list>',
    '\nF2: ...',
    '\n---END-CORRECTION-REPORT---',
    '\n\nReply DONE when finished.',
  ].join('\n');
}

/**
 * buildReviewerRemediationGoal — Reviewer 授权整改目标（NRF-WO-064 P02 角色转换）
 * 【做什么】用户授权 Reviewer 直接整改时，给它"整改者"（builder）目标：
 * 聚焦原始需求 + 其自己的审核 findings + 现有代码，逐项 ACCEPT/FIX，输出整改报告。
 * 【为什么】P02.3 角色转换：Reviewer 从只读审核者转为施工者时，必须明确"你现在是
 * 整改者，只改你审核发现的问题，不动原本正确的部分"。P02.4 整改范围聚焦已发现的
 * 未解决问题，不默认重开发整个工程、不做无意义重构。
 * 【关键约束】
 * - 继承原 Developer 的施工工具集（write/edit/execute），在同一个受控 workspace 内。
 * - 不覆盖用户其他未授权的修改；保留修改证据；可取消可恢复。
 * - 输出独立整改报告（不复用审核报告格式，明确标注"整改者验证"而非"独立审核"）。
 * 【与谁关联】runDualAgent 在 remediateExecutor='reviewer' 时调用；复用 innerDev 执行
 * 同一 drive 循环（不建第三套执行器）。
 * @param {string} devGoal 原始需求
 * @param {string} revFindingsText Reviewer 自己审核报告的全文（含 findings）
 * @returns {string} 整改目标 prompt
 */
function buildReviewerRemediationGoal(devGoal, revFindingsText) {
  return [
    'Original requirement:', devGoal,
    '\n\nYOUR PREVIOUS AUDIT REPORT (you are now the remediation executor for the findings you found):',
    revFindingsText || '(no findings reported)',
    '\n\nYOUR TASK — you have been AUTHORIZED by the user to directly remediate the findings you identified in your own audit.',
    '\nFor EACH finding [F1, F2, ...] in your audit report:',
    '\n  FIX:    Analyze the root cause, make the minimal sufficient fix, run relevant tests,',
    '\n          and report what you changed (file, line, before→after).',
    '\nRULES:',
    '\n- ONLY modify code related to the findings you reported. Do NOT rewrite unrelated code.',
    '\n- Do NOT re-implement from scratch. Work on the existing code.',
    '\n- Do NOT do "show-off" refactoring — fix the specific issues, nothing else.',
    '\n- Keep originally-correct code unchanged.',
    '\n- Run relevant tests to verify your fixes before reporting.',
    '\n\nREMEDIATION REPORT FORMAT (at the end of your response):',
    '\n---REMEDIATION-REPORT---',
    '\nF1: FIXED',
    '\n  action: <what you changed>',
    '\n  evidence: <code snippet / test output>',
    '\n  files_changed: <list>',
    '\nF2: ...',
    '\n---END-REMEDIATION-REPORT---',
    '\n\nNote: this report is a BUILDER VERIFICATION (you made the change). It is NOT an independent review.',
    '\nReply DONE when finished.',
  ].join('\n');
}

/**
 * buildRecheckGoal — 复审目标（ 阶段 D / 结构化增强）
 * 【做什么】Reviewer 第二轮审核：检查整改后的完整源码 + 整改报告。
 * 【与首轮的区别】不再传 devReport，改为传 correctionReport；要求同样结构化 JSON 裁决。
 */
function buildRecheckGoal(devGoal, correctionReport) {
  return [
    'RECHECK — second review of corrected code.',
    '\nOriginal requirement:',
    devGoal,
    '\n\nDeveloper correction report:',
    correctionReport || '(no correction report)',
    '\n\nIndependently re-audit the COMPLETE workspace source code.',
    '\n- Verify that previously reported findings have been addressed.',
    '\n- Check for new issues introduced by the corrections.',
    '\n\nOUTPUT FORMAT — human-readable summary + JSON verdict block at the very end:',
    '\n{"verdict":"PASS|FINDINGS|INCONCLUSIVE","findings":[...],"checks":[...],"evidence":[...]}',
    '\n\nIf all previously reported issues are resolved and no new defects: PASS with empty findings.',
    '\nDo NOT fabricate problems.',
  ].join('\n');
}

/**
 * buildFinalReport — 联合交付报告
 * 【做什么】按原始设计整合双方正式报告 + 客观事实，不替任何角色宣布"问题已解决"。
 * 【R1 结构】
 * PASS → P1 Developer 报告 + P3 Reviewer 原文 + 裁决
 * FINDINGS → P1 + P2(逐项处理) + P3 原文 + 裁决
 * 报告缺失 → 明确标注 Harness 事实摘要来源，不编造实现原理/测试结果
 * 分歧 → 完整附加双方意见 + 待裁决事项
 * 【为什么不用 isPassReview】R1 要求结构化裁决唯一入口；文本匹配不得决定通过。
 * 【与谁关联】runDualAgent 在最终裁决后调用；finalVerdict 由结构化裁决推导。
 */
/**
 * makeHarnessFactSummary — Harness 客观事实摘要（ / P7）
 * 【做什么】Developer 未产出正式文字报告时，用 task 的客观记录生成交接摘要。
 * 【为什么】4B 模型"写了文件但没输出文本"是可预见运行态；Harness 只报告确实观察到的事实，
 * 不编造实现原理/设计依据/测试结果，也不伪造 Developer 正式报告。
 * 【与谁关联】buildFinalReport（最终报告）+ runDualAgent（注入 Reviewer 请求， P7 修复）。
 * @param {object} task Developer task 对象
 * @param {string} label 角色标签
 * @param {object|null} repair 可选的源码变化事实
 */
function reportLabelZh(label) {
  const map = {
    'Developer first delivery': '开发者首次交付',
    'Developer correction': '开发者修正',
    'Reviewer remediation': '审核者整改',
    'Developer': '开发者',
    'Reviewer': '审核者',
  };
  return map[label] || label;
}

function stateTextZh(state) {
  const map = { COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消', RUNNING: '执行中', WAITING: '等待中' };
  return map[String(state ?? '').toUpperCase()] || String(state ?? '');
}

function makeHarnessFactSummary(task, label, repair = null, language = 'en') {
  const zh = language === 'zh';
  const labelText = zh ? reportLabelZh(label) : label;
  if (!task) return zh ? `[${labelText}：无任务记录]` : `[${label}: no task record]`;
  const state = task.state ?? 'UNKNOWN';
  const steps = Number.isFinite(task.stepIndex) ? task.stepIndex : (task.metrics?.steps ?? '?');
  const writes = task.metrics?.writes;
  const m = task.metrics;
  const parts = zh ? [
    `[系统事实摘要 — ${labelText}；非开发者正式报告]`,
    `任务状态 = ${stateTextZh(state)}（${state}）`,
    `已执行步骤 = ${steps}`,
  ] : [
    `[HARNESS FACT SUMMARY — ${label}; NOT a Developer formal report]`,
    `task.state = ${state}`,
    `steps executed = ${steps}`,
  ];
  if (Number.isFinite(writes)) parts.push(zh ? `观察到的写入/编辑工具调用 = ${writes}` : `write/edit tool calls observed = ${writes}`);
  if (m && Number.isFinite(m.calls)) {
    parts.push(zh ? `工具调用 = ${m.calls}，失败 = ${m.failures ?? 0}` : `tool calls = ${m.calls}, failures = ${m.failures ?? 0}`);
  }
  if (repair) {
    if (zh) {
      parts.push(`审核前工作区文件数 = ${repair.filesBefore ?? '?'}，审核后 = ${repair.filesAfter ?? '?'}`);
      parts.push(`审核后观察到源码变化 = ${repair.changed === true ? '是' : repair.changed === false ? '否' : '未知'}`);
    } else {
      parts.push(`workspace files before review = ${repair.filesBefore ?? '?'}, after = ${repair.filesAfter ?? '?'}`);
      parts.push(`source change observed after review = ${repair.changed === true ? 'yes' : repair.changed === false ? 'no' : 'unknown'}`);
    }
  }
  if (zh) {
    parts.push('模型未输出正式书面报告；实现理由与设计决策未提供。');
    parts.push('不要把本摘要当作任何问题已修复的确认；验证仍需独立测试。');
  } else {
    parts.push('No formal written report was produced by the model; implementation rationale and design decisions were NOT supplied.');
    parts.push('Do NOT treat this summary as confirmation that any finding was fixed; verification requires independent tests.');
  }
  return parts.join('\n');
}

/**
 * effectiveDevReport — Developer 的有效交接报告（正式报告优先，缺失则 Harness 事实摘要）
 * 关键修复：事实摘要必须真正进入 Reviewer 请求，不能只出现在最终联合报告。
 * 【与谁关联】runDualAgent 在构造 buildReviewerGoal / buildDevSecondGoal 时使用。
 */
function effectiveDevReport(task, label = 'Developer first delivery', repair = null, language = 'en') {
  const formal = _rt(task);
  return formal.trim() ? formal : makeHarnessFactSummary(task, label, repair, language);
}

function buildFinalReport(devGoal, devFirst, revResult, devSecond, repair = null, recheck = null, finalVerdict = null, remediationExecutor = 'developer', language = 'en') {
  const zh = language === 'zh';
  const t = (x, label = 'Developer') => {
    if (!x) return zh ? '（无报告）' : '(no report)';
    if (typeof x === 'string') return x;
    if (typeof x.result === 'string' && x.result) return x.result;
    return x.state ? makeHarnessFactSummary(x, label, repair, language) : (zh ? '（无报告）' : '(no report)');
  };
  // 第二部分如实标注"审核后是否观察到代码变更"。
  // 只陈述客观事实，不替 Reviewer/裁决宣布"缺陷已修复"或"未修复"。
  const repairNote = (() => {
    if (!repair) return '';
    if (zh) {
      switch (repair.status) {
        case 'code-changed':
          return `\n[观察到] 审核轮后工作区文件发生变化（${repair.filesBefore}→${repair.filesAfter} 个文件）— 变化是否确实修复问题仍需独立验证。`;
        case 'first-round-only':
          return '\n[仅首轮] 首次交付期间代码有变化，但审核轮后未观察到变化；针对修正后状态提出的审核问题不能视为已解决。';
        case 'no-change-observed':
          return '\n[未观察到变化] 本次运行未检测到源码变化。若审核者提出可操作问题，不能视为已修复；若开发者提出异议，争议等待仲裁。';
        case 'no-review-report':
          return '\n[无审核报告] 未产生审核文本，无法评估修正。';
        default:
          return '\n[未知] 工作区指纹不可用，无法评估修正。';
      }
    }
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
  // P2 的"跳过原因"必须与 finalVerdict 一致。旧实现无条件写 "review passed"，
  // 于是双方都因配置/模型失败时报告仍宣称"审核通过"，与 Final Verdict 的
  // INCONCLUSIVE 自相矛盾（真实浏览器验收中实测到该输出）。
  const correctionSkipNote = (() => {
    if (devSecond) return '';
    if (zh) {
      switch (finalVerdict) {
        case 'PASS': return '（已跳过 — 审核通过）';
        case 'INCONCLUSIVE': return '（已跳过 — 审核未产生可用裁决，未启动修正轮）';
        case 'DISPUTE': return '（已跳过 — 争议等待仲裁）';
        case 'FINDINGS': return '（已跳过 — 审核发现未进入修正轮）';
        default: return '（已跳过 — 原因未知）';
      }
    }
    switch (finalVerdict) {
      case 'PASS': return '(skipped — review passed)';
      case 'INCONCLUSIVE': return '(skipped — the review produced no usable verdict, so no correction round was started)';
      case 'DISPUTE': return '(skipped — the dispute is pending arbitration)';
      case 'FINDINGS': return '(skipped — findings were not handed to a correction round)';
      default: return '(skipped — reason unknown)';
    }
  })();
  const p2Title = zh
    ? (remediationExecutor === 'reviewer'
      ? 'P2（用户授权后审核者整改 — 构建者自检，非独立审核）：'
      : 'P2（审核后开发者修正）：')
    : (remediationExecutor === 'reviewer'
      ? 'P2 (Reviewer remediation after user authorization — builder verification, NOT independent review):'
      : 'P2 (Developer correction after review):');
  const p2Content = devSecond
    ? (remediationExecutor === 'reviewer'
        ? t(devSecond, 'Reviewer remediation') + (zh
          ? '\n[整改说明] 审核者经用户授权直接修复其发现的问题。本报告属于构建者自检（同一模型修改并自检），不构成对修正产物的独立审核。'
          : '\n[remediation note] The Reviewer was user-authorized to directly fix its own findings. '
            + 'This report is a builder verification (the same model made and checked its own changes). '
            + 'It does NOT constitute an independent review of the corrected artifact.')
        : t(devSecond, 'Developer correction'))
    : correctionSkipNote;
  const verdictLines = (() => {
    const devState = String(devFirst?.state ?? 'UNKNOWN').toUpperCase();
    const devNotCompleted = devState !== 'COMPLETED';
    if (zh) {
  // 【P02 三层语义】Developer 执行状态 / Reviewer 审核结论 / 整体交付 必须分别陈述。
  // 只凭 finalVerdict 说 "Code delivered as-is" 会在 devFirst 执行失败时误导用户，
  // 让人以为 Developer 一次做对。执行失败不等于产物错误，也不等于没失败过。
      switch (finalVerdict) {
        case 'PASS':
          return ['PASS — 结构化裁决：审核未发现问题。'
            + (devNotCompleted
              ? `开发者执行状态为 ${devState}（见 P1）；本次交付裁决依据审核者的独立证据，而非开发者的执行状态。`
              : '代码按原样交付。')];
        case 'INCONCLUSIVE':
          return ['INCONCLUSIVE — 审核者补全格式后仍未给出有效结构化裁决，不自动通过，交由人工判断。'];
        case 'DISPUTE':
          return ['DISPUTE — 一轮修正后仍存在审核发现（或复审裁决无效），两份报告均保留供人工复核。'];
        case 'FINDINGS':
        default:
          return ['FINDINGS — 审核发现的问题已交给开发者进行一轮修正。每项问题是否解决仍需独立验证，见上方修正报告。'];
      }
    }
    switch (finalVerdict) {
      case 'PASS':
        return ['PASS — structured verdict: no findings on review. '
          + (devNotCompleted
            ? `Developer execution state was ${devState} (see P1); this delivery verdict rests on the `
              + "Reviewer's independent evidence, not on the Developer's execution status."
            : 'Code delivered as-is.')];
      case 'INCONCLUSIVE':
        return ['INCONCLUSIVE — reviewer produced no valid structured verdict after format completion. Not auto-passed; submitted for human decision.'];
      case 'DISPUTE':
        return ['DISPUTE — findings remain (or recheck verdict invalid) after one correction round. Both reports preserved for human review.'];
      case 'FINDINGS':
      default:
        return ['FINDINGS — review findings were handed to Developer for one correction round. '
          + 'Whether each finding is resolved requires independent verification; see correction report above.'];
    }
  })();
  const auditFacts = zh
    ? '\n\n[审核事实] 审核轮次：1' + (recheck ? ' + 1 次复审（显式启用）' : '（默认未启用复审，未执行第二轮审核）')
      + ' | 修正轮次：' + (devSecond ? 1 : 0)
      + ' | 修正执行者：' + (devSecond ? (remediationExecutor === 'reviewer' ? '审核者' : '开发者') : '不适用')
      + ' | 开发者执行状态：' + stateTextZh(devFirst?.state ?? 'UNKNOWN')
      + ' | 审核后观察到源码变化：' + (repair?.changed === true ? '是' : repair?.changed === false ? '否' : '未知')
    : '\n\n[audit facts] review rounds: 1' + (recheck ? ' + 1 recheck (explicitly enabled)' : ' (recheck disabled by default — no second review performed)')
      + ' | correction rounds: ' + (devSecond ? 1 : 0)
      + ' | correction executor: ' + (devSecond ? remediationExecutor : 'n/a')
      + ' | developer execution state: ' + String(devFirst?.state ?? 'UNKNOWN')
      + ' | source change observed after review: ' + (repair?.changed === true ? 'yes' : repair?.changed === false ? 'no' : 'unknown');
  return [
    (zh ? 'P1（开发者首次交付）：\n' : 'P1 (Developer first delivery):\n') + t(devFirst),
    '\n\n' + p2Title + '\n' + p2Content + repairNote,
    '\n\n' + (zh ? 'P3（审核者原始审核）：\n' : 'P3 (Reviewer original audit):\n') + t(revResult),
    ...(recheck ? ['\n\n' + (zh ? 'P4（修正后审核者复审）：\n' : 'P4 (Reviewer recheck after correction):\n') + t(recheck)] : []),
    '\n\n' + (zh ? '=== 最终裁决 ===' : '=== Final Verdict ==='),
    ...verdictLines,
    auditFacts,
  ].join('\n');
}

/**
 * 【NRF-WO-065 P06】summarizeDualUsage — 按角色（Developer / Reviewer）聚合双 Agent 的 Token 消耗。
 *
 * 【做什么】把 runDualAgent 的返回值（各阶段任务的 .usage）按"谁执行"归因到两个角色：
 *   - Developer = 首轮施工(devFirst) + 整改(devSecond，仅当 remediationExecutor='developer')
 *   - Reviewer  = 独立审核(revResult0) + 复审(recheck) + 接管整改(devSecond，仅当 'reviewer')
 * 【为什么存在】云端付费成本必须能按角色追踪：Reviewer 可选云端模型，用户要能分辨
 *   "Dev 花了多少 / Rev 花了多少"。本函数只做纯聚合、不发起请求。注意 runDualAgent 在裁决
 *   无效时会额外发起一次"格式补全"请求（verdictCompletion，用 Reviewer 模型/session），
 *   这也是真实成本，必须归入 Reviewer，否则少算（NRF-WO-069 P02 修复）。
 * 【如何实现】纯函数读取各子任务 task.usage（drive 实测挂载；mock/env 未提供时为 0），
 *   不发起任何模型调用、不写盘、不改账本。
 * 【与谁关联】gui/server.mjs（/api/dual-agent final 事件）、cli/main.mjs（dual-agent 收尾打印）。
 * 【不可破坏的约定】零网络、零副作用；usage 缺失一律按 0，绝不伪造数字。
 * @param {object} r runDualAgent 返回值
 * @returns {{developer:object, reviewer:object, total:object}} 各含 prompt/completion/total/requests
 */
export function summarizeDualUsage(r) {
  const pick = (t) => {
    const u = t?.usage || {};
    // 【NRF-WO-078 P01】保留旧字段（prompt/completion/total/requests）兼容现有消费者，
    // 附 source/status 严格区分 measured/unavailable/pending（不把零值伪标 measured）。
    const measured = u.source === 'measured' && Number(u.total_tokens) > 0;
    return {
      prompt: Number(u.prompt_tokens ?? 0),
      completion: Number(u.completion_tokens ?? 0),
      total: Number(u.total_tokens ?? 0),
      requests: Number(u.requests ?? 0),
      source: measured ? 'measured' : 'unavailable',
      status: measured ? 'measured' : (Number(u.requests) > 0 ? 'unavailable' : 'pending'),
    };
  };
  // 【NRF-WO-078 P01】add 合并时保留 source/status：任一来源 measured 则结果 measured；
  // 否则有请求但无测量 → unavailable；完全无请求 → pending。
  const add = (a, b) => {
    const anyMeasured = a.source === 'measured' || b.source === 'measured';
    const anyRequests = (a.requests || 0) + (b.requests || 0) > 0;
    return {
      prompt: a.prompt + b.prompt, completion: a.completion + b.completion,
      total: a.total + b.total, requests: a.requests + b.requests,
      source: anyMeasured ? 'measured' : 'unavailable',
      status: anyMeasured ? 'measured' : (anyRequests ? 'unavailable' : 'pending'),
    };
  };
  const zero = { prompt: 0, completion: 0, total: 0, requests: 0, source: 'unavailable', status: 'pending' };
  const executor = r?.remediationExecutor || 'developer';
  const devFirst = pick(r?.devFirst);
  const revAudit = pick(r?.revResult0);
  const completion = pick(r?.verdictCompletion); // 【NRF-WO-069 P02】格式补全=Reviewer真实请求
  const recheck = pick(r?.recheck);
  const remediation = pick(r?.devSecond);
  const developer = add(devFirst, executor === 'developer' ? remediation : zero);
  // Reviewer = 审核 + 裁决格式补全 + 复审 +（接管整改 when executor=reviewer）
  const reviewer = add(add(add(revAudit, completion), recheck), executor === 'reviewer' ? remediation : zero);
  return { developer, reviewer, total: add(developer, reviewer) };
}
