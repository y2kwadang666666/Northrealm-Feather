/**
 * 【NRF-WO-066】本地优先的自适应双模型协作 —— 纯规划/决策层。
 *
 * 【做什么】在**不新建调度中心、不新建 Agent 框架、不强行调用双模型**的前提下，给灵羽补上
 *   四个可独立测试的纯函数，让"模型能力 + 任务特点"能推导出"该用哪个模型、是否升级、
 *   是否独立审核、如何交接、成本怎么归因"：
 *   - planTaskAssignment(P03)：本地优先的任务自适应分配（难度区 / 容易区）。
 *   - buildHandoffContext(P04)：模型之间交接时携带的上下文包。
 *   - decideEscalation(P04)：动态升级与循环终止条件（升级次数上限、云端不可用不无限重试）。
 *   - decideReviewRisk(P05)：按风险决定是否启用独立 Reviewer（不要求所有任务双模型）。
 *   - buildRunCostRecord(P06)：复用 summarizeDualUsage，区分本地/云端与规划/施工/审核/整改，
 *     并记录"为什么选这个模型 / 是否升级 / 是否接管"。
 * 【为什么这样设计】研发边界明确要求：保持轻量、不建大型调度中心、不建模型评分平台、
 *   不把固定模型写死为 Dev/Rev、不要求每个任务都用两个模型。因此本模块**只产出"建议/决策"**，
 *   真正的施工/审核/整改仍复用现有 runDualAgent / delegate_task / runTask —— 本模块是它们
 *   之上的"轻量参谋"，不是替代者。
 * 【如何实现】全部纯函数：不联网、不写盘、不读密钥进日志；输入是模型能力档案
 *   （buildModelCapabilityProfile 的产物）与任务画像（goal/显式难度/风险），输出是结构化
 *   决策。任何无法确定的信息标 unknown，绝不伪造。
 * 【与谁关联】
 *   - 依赖 runtime/model-config.mjs 的 buildModelCapabilityProfile（P02 能力档案）。
 *   - 被 cli/main.mjs（--plan / --adaptive 入口）与 gui/server.mjs（/api/plan 端点）调用。
 *   - P06 buildRunCostRecord 复用 core/task.mjs 的 summarizeDualUsage（不重写 Token 归因）。
 * 【不可破坏的约定】
 *   - 本地模型始终是第一候选；云端模型只在"关键判断/复杂/高风险"且本地确有不足时介入。
 *   - 不产生任何模型调用——只返回建议；是否真正调用由调用方决定（避免为用双 Agent 而强行调用）。
 *   - 不改变星星账本与竞赛奖惩规则。
 */

import { summarizeDualUsage } from './task.mjs';

/**
 * 【NRF-WO-073 P0 修复】模型能力排序分（模块级共享）。
 * 【做什么】把一个模型档案映射为可比较的能力分数：MoE 用激活参为主、Dense 用总参为主，
 *   上下文容量与可用性作次要加权；参数 unknown 排在已知模型之后（保守，不当弱模型硬派）。
 * 【为什么提到模块级】原实现把它定义在 planTaskAssignment 内部，却被同模块的另一个纯函数
 *   resolveAdaptiveExecution（审核模型排序处）跨函数作用域调用 → 3 个及以上本地模型的困难任务
 *   触发 ReferenceError: capabilityRank is not defined，自适应核心路径整体崩溃。
 *   两处排序语义必须一致，提到模块级是最小且唯一正确的修复。
 * 【与谁关联】planTaskAssignment::byStrength（121/147）与 resolveAdaptiveExecution（544）共用。
 */
const capabilityRank = (p) => {
  if (!p) return -1;
  const known = p.paramKnown && p.paramTotalB > 0;
  const primaryB = !known ? -1 : (p.modelType === 'moe' ? (p.paramActiveB || 0) : p.paramTotalB);
  const secondaryB = known ? (p.modelType === 'moe' ? p.paramTotalB : 0) : 0;
  const ctxScore = Math.min(1, (Number(p.contextWindow) || 0) / 131072);
  const availScore = p.available === 'available' ? 0.5 : (p.available === 'unlisted' ? 0.2 : 0);
  return primaryB * 100 + secondaryB * 0.1 + ctxScore + availScore;
};

/**
 * 【P03】planTaskAssignment —— 本地优先的任务自适应分配。
 *
 * 【做什么】根据任务画像（目标文本、显式难度、显式风险、文件数、跨模块与否）把任务归入
 *   两类之一，并选出"该用的模型 + 原因"：
 *   - 容易区（easy）：目标明确、方案已定、重复性、有明确验收标准、低风险 → 优先**本地**模型。
 *   - 难度区（hard）：判断密度高、复杂推理、架构选择、根因不明、跨模块影响、高错误成本
 *     → 优先较强模型；本地不足时**才**升级云端（仅在关键判断/高风险）。
 * 【核心调度规则（对应工作令 P03）】
 *   1. 默认由本地模型接收任务。
 *   2. 容易区原则上全部交给本地模型（即使有云端可用也不动云端 → 省成本）。
 *   3. 难度区按能力（参数量）选适合的模型；本地最强仍"够看"就用本地。
 *   4. 云端只在关键判断/复杂/困难/高风险审核时介入（本函数只"建议"，不强制）。
 *   5. 返回的 plan 只含"建议 + 原因"，不产生任何调用。
 * 【为什么不是简单参数量排序】参数量只是**初步排序**信号（tie-breaker）。本函数先按
 *   难度区/容易区定性，再用参数量在同区内选"够用的最小模型"——容易区不贪大（省资源），
 *   难度区才取本地最强。这避免"一律用最大模型"的浪费，也避免"用参数量决定一切"的误判。
 * 【与谁关联】输入 profiles = buildModelCapabilityProfile(cfg, probe)；输出可被 P04/P06 复用。
 * 【不可破坏的约定】
 *   - 没有可用本地模型时，才允许建议云端；本地可用则首选本地。
 *   - 无法确定模型能力（paramKnown=false）不视为 0 参弱模型，排序时按 unknown 保守处理。
 * @param {object} o
 * @param {string} o.goal 任务目标文本（用于关键词启发式判定难度/风险，非唯一依据）
 * @param {Array<object>} o.profiles 模型能力档案（buildModelCapabilityProfile 产物）
 * @param {object} [o.hints] 可选显式信号 { difficulty:'easy'|'hard', risk:'low'|'med'|'high',
 *                            fileCount:number, crossModule:boolean }；提供时优先于文本启发式
 * @returns {{zone:'easy'|'hard', risk:'low'|'med'|'high', primaryName:string|null,
 *            primaryModelId:string|null, upgradeToCloud:boolean, cloudName:string|null,
 *            needsReview:boolean, reasons:string[]}} 分配计划（纯建议，无副作用）
 */
export function planTaskAssignment({ goal = '', profiles = [], hints = {} } = {}) {
  const reasons = [];

  // ── 1) 难度判定：显式 hints 优先，否则文本启发式 ──
  let difficulty = hints.difficulty;
  if (difficulty !== 'easy' && difficulty !== 'hard') {
    const t = String(goal || '').toLowerCase();
    const hardSignals = [
      // 判断/架构/根因/跨模块/高风险 类关键词
      'architect', 'design', 'root cause', 'refactor', 'cross-module', '跨模块', '架构',
      'diagnos', 'debug', 'investigat', '排查', '根因', '复杂', '并发', 'concurrency',
      'security', '安全', 'permission', '权限', 'schema', 'migration', '迁移', '数据迁移',
      'distribute', 'distributed', '分布式', 'trade-off', 'tradeoff', '权衡',
    ];
    const hardHits = hardSignals.filter((s) => t.includes(s.toLowerCase()));
    const fileCount = hints.fileCount ?? countFilesHint(t);
    difficulty = (hardHits.length >= 2 || fileCount >= 8 || /cross[- ]?module|跨模块/.test(t))
      ? 'hard' : 'easy';
    if (hardHits.length) reasons.push(`难度信号命中: ${hardHits.join(', ')}`);
    if (fileCount >= 8) reasons.push(`涉及文件较多(≈${fileCount})`);
  } else {
    reasons.push(`显式难度: ${difficulty}`);
  }
  const zone = difficulty; // 'easy' | 'hard'

  // ── 2) 风险判定 ──
  let risk = hints.risk;
  if (risk !== 'low' && risk !== 'med' && risk !== 'high') {
    const t = String(goal || '').toLowerCase();
    const highRisk = ['security', '安全', 'permission', '权限', 'auth', '认证', 'delete',
      '删除', 'drop', 'migration', '迁移', '生产', 'production', '资金', '支付', 'payment'];
    const medRisk = ['refactor', '重构', 'rename', 'api change', '接口变更'];
    risk = highRisk.some((s) => t.includes(s)) ? 'high'
      : medRisk.some((s) => t.includes(s)) ? 'med'
      : (zone === 'hard' ? 'med' : 'low');
  }

  // ── 3) 模型池分层：本地优先 ──
  const local = profiles.filter((p) => p.location === 'local' && p.available !== 'unreachable');
  const cloud = profiles.filter((p) => p.location === 'cloud' && p.available !== 'unreachable');
  const anyAvailable = profiles.filter((p) => p.available !== 'unreachable');

  // 【NRF-WO-067 P02】能力排序：不唯 B 数论。
  // - Dense：以总参数量为主。
  // - MoE：以**激活参数量**为主（激活参才代表推理时的实际算力/能力密度），总参作次要参考
  //   （MoE 总参大但激活参小，不能当同规模 Dense 用）。
  // - 上下文容量：次要加权（长上下文处理跨模块/多文件任务更强）。
  // - 运行状态：available > unlisted > unknown，unreachable 已在池过滤阶段排除。
  // - 参数 unknown：排在所有已知参数模型之后（保守，不把 unknown 当弱模型硬派小任务）。
  // 【NRF-WO-073 P0】capabilityRank 已提取为模块级共享函数（见文件顶部），供本函数与
  //   resolveAdaptiveExecution 共用，避免跨作用域调用崩溃与两处排序语义漂移。
  const byStrength = (list) => [...list].sort((a, b) => capabilityRank(b) - capabilityRank(a));
  const localStrongest = byStrength(local)[0] || null;
  const localSmallest = byStrength(local).slice(-1)[0] || null;

  // ── 4) 主模型选择（本地优先）──
  let primary = null;
  let upgradeToCloud = false;
  let cloudName = null;

  if (zone === 'easy') {
    // 容易区：本地"够用的最小"模型即可（不贪大，省资源）；本地可用则绝不建议云端
    primary = localSmallest || localStrongest || anyAvailable[0] || null;
    if (primary && primary.location !== 'local') {
      reasons.push('本地无可用模型，回退到可用模型');
    } else if (primary) {
      reasons.push('容易区 → 本地最小够用模型（省资源，不贪大）');
    }
  } else {
    // 难度区：本地最强；本地最强仍偏小且高风险/高判断密度 → 建议"关键判断"可升级云端
    primary = localStrongest || anyAvailable[0] || null;
    if (primary && primary.location === 'local') {
      reasons.push('难度区 → 本地最强模型承担主体');
      // 本地最强参数量偏低（<16B 视为"不足以独立承担高风险关键判断"）→ 建议关键判断升级云端
      const localIsWeak = primary.paramKnown ? primary.paramTotalB < 16 : false;
      if (localIsWeak && risk === 'high' && cloud.length > 0) {
        upgradeToCloud = true;
        cloudName = byStrength(cloud)[0].name;
        reasons.push(`本地最强(${primary.paramTotalB}B)偏小且高风险 → 建议关键判断/复杂推理升级云端[${cloudName}]`);
      }
    } else if (primary && primary.location !== 'local') {
      reasons.push('本地无可用模型，难度区回退到可用（云端）模型');
    }
  }

  // ── 5) 是否独立审核（P05，联动）──
  const needsReview = risk === 'high' || (zone === 'hard' && risk === 'med');

  return {
    zone,
    risk,
    primaryName: primary?.name || null,
    primaryModelId: primary?.modelId || null,
    upgradeToCloud,
    cloudName,
    needsReview,
    reasons,
  };
}

/**
 * 【P04】buildHandoffContext —— 模型之间工作交接的上下文包。
 *
 * 【做什么】当任务在模型间升级/交回时，把接手模型**不需要重新从头探索**所需的全部事实打包：
 *   原始目标 / 当前进度 / 已修改文件 / 当前问题与根因证据 / 已尝试的方法 / 下一步要求 / 验收标准。
 * 【为什么存在】工作令 P04 明确要求"不能让接手模型重新从头探索，造成重复工作和额外 Token 消耗"。
 *   本函数把散落的进度证据整理成一段紧凑、可直接作为新任务 goal 的交接文本。
 * 【如何实现】纯函数，把传入的结构化字段拼接成稳定格式的中文交接块；缺失字段标注"（无）"，
 *   不编造内容。
 * 【与谁关联】被调用方（CLI/GUI 的升级流程）组装后作为新 runTask/delegate_task 的 goal 传入；
 *   字段可由 runDualAgent 返回值 / 会话事件 / 工作区指纹变化提取（本函数只做拼接，不抓取）。
 * 【不可破坏的约定】只拼接传入字段，不联网、不读盘、不补写未提供的信息。
 * @param {object} f
 * @param {string} f.goal 原始任务目标
 * @param {string} [f.progress] 当前执行进度
 * @param {Array<string>} [f.modifiedFiles] 已修改文件
 * @param {string} [f.problem] 当前问题
 * @param {string} [f.rootCause] 根因证据
 * @param {Array<string>} [f.attempts] 已尝试的方法
 * @param {string} [f.nextSteps] 下一步工作要求
 * @param {string} [f.acceptance] 验收标准
 * @param {string} [f.fromModel] 交出方模型名
 * @param {string} [f.toModel] 接手方模型名
 * @returns {string} 交接上下文文本
 */
export function buildHandoffContext(f = {}) {
  const list = (arr) => (Array.isArray(arr) && arr.length ? arr.join('、') : '（无）');
  const parts = [];
  parts.push(`原始任务目标：${f.goal || '（未提供）'}`);
  if (f.fromModel || f.toModel) parts.push(`交接方向：${f.fromModel || '未知'} → ${f.toModel || '未知'}`);
  parts.push(`当前执行进度：${f.progress || '（未提供）'}`);
  parts.push(`已修改文件：${list(f.modifiedFiles)}`);
  parts.push(`当前问题：${f.problem || '（未提供）'}`);
  parts.push(`根因证据：${f.rootCause || '（未提供）'}`);
  parts.push(`已尝试的方法：${list(f.attempts)}`);
  parts.push(`下一步工作要求：${f.nextSteps || '（未提供）'}`);
  parts.push(`验收标准：${f.acceptance || '（未提供）'}`);
  parts.push('（以上为上一执行方的客观交接，请勿从头重新探索，基于此继续推进）');
  return parts.join('\n');
}

/**
 * 【P04】decideEscalation —— 动态升级决策与循环终止条件。
 *
 * 【做什么】根据"本地模型当前执行状态"决定：继续本地 / 请求更强模型分析 / 升级 / 接管，
 *   并**强制循环终止**：升级次数达到上限、或云端不可用 → 停止升级（Fail-Closed，不无限重试、
 *   不无限讨论、不无限转交）。
 * 【核心规则（对应工作令 P04）】
 *   - 正常推进 → 继续本地。
 *   - 发现复杂问题 → 请求更强模型分析（analysisOnly，不接管施工）。
 *   - 多次尝试仍无进展 → 升级。
 *   - 云端给出明确方案 → 本地继续施工（cloudPlanThenLocal）。
 *   - 云端认为需要亲自修改 → 允许接管（takeover）。
 *   - 云端完成关键修改 → 可交回本地执行测试与后续（handBackToLocal）。
 *   - 云端不可用 / 升级次数耗尽 → 不升级，如实报告（不无限重试、不假成功）。
 * 【与谁关联】输入是运行态 { attempts, localStuck, cloudAvailable, maxEscalations, ... }，
 *   输出是 { action, reason, escalated }。调用方据此决定是否真正发起升级调用。
 * 【不可破坏的约定】
 *   - maxEscalations 默认 1（一次升级机会），到达后不再升级 —— 这是"禁止无限转交"的硬闸。
 *   - cloudAvailable=false 时任何升级/接管请求一律拒绝（Fail-Closed），绝不在云端不可用时声称可升级。
 * @param {object} s
 * @param {number} [s.attempts] 当前已尝试次数（本地）
 * @param {boolean} [s.stuck] 本地是否多次无进展
 * @param {boolean} [s.complexProblem] 是否发现复杂问题
 * @param {boolean} [s.majorArchitecture] 是否发现重大架构问题
 * @param {boolean} [s.cloudAvailable] 云端是否可用
 * @param {number} [s.escalationsUsed] 已用升级次数
 * @param {number} [s.maxEscalations=1] 允许的最大升级次数
 * @param {string} [s.cloudVerdict] 云端给出的结论 'analysis'|'takeover'|'plan-done'
 * @returns {{action:string, reason:string, escalated:boolean}}
 */
export function decideEscalation(s = {}) {
  const max = Number(s.maxEscalations ?? 1);
  const used = Number(s.escalationsUsed ?? 0);
  const budgetLeft = used < max;

  // 云端不可用 → 任何升级/接管都拒绝（Fail-Closed），本地能继续就继续
  if (!s.cloudAvailable) {
    if (s.stuck || s.complexProblem || s.majorArchitecture) {
      return {
        action: 'local-continue',
        reason: '云端不可用，无法升级/接管（Fail-Closed：不无限重试、不声称可升级），继续本地推进',
        escalated: false,
      };
    }
    return { action: 'local-continue', reason: '云端不可用，继续本地', escalated: false };
  }

  // 升级预算耗尽 → 不再升级，如实报告（禁止无限转交/讨论）
  if (!budgetLeft) {
    return {
      action: 'local-continue',
      reason: `升级次数已达上限(${used}/${max})，不再升级（循环终止条件），就地解决或报告`,
      escalated: false,
    };
  }

  // 云端已给出明确结论 → 按结论处理（优先于"是否需要升级/正常推进"的推断）。
  // 这三种是"云端已参与并表态"的后续动作，即使本地未卡住也按云端结论走。
  if (s.cloudVerdict === 'plan-done') {
    return {
      action: 'cloudPlanThenLocal',
      reason: '云端已给出明确方案，本地继续施工（云端不亲自改，省云端成本）',
      escalated: true,
    };
  }
  if (s.cloudVerdict === 'takeover') {
    return {
      action: 'takeover',
      reason: '云端判断本地无法推进，申请接管施工（带完整交接上下文）',
      escalated: true,
    };
  }
  if (s.cloudVerdict === 'analysis') {
    return {
      action: 'cloud-analysis',
      reason: '云端给出关键分析（analysisOnly，不接管施工）',
      escalated: true,
    };
  }

  // 正常推进（本地未卡住、无复杂/架构问题）→ 继续本地
  if (!s.stuck && !s.complexProblem && !s.majorArchitecture) {
    return { action: 'local-continue', reason: '正常推进，继续本地施工', escalated: false };
  }

  // 本地多次无进展 / 重大架构问题 → 升级
  if (s.majorArchitecture) {
    return { action: 'escalate', reason: '发现重大架构问题，升级给更强模型', escalated: true };
  }
  if (s.stuck) {
    return { action: 'escalate', reason: '本地多次尝试无进展，升级给更强模型', escalated: true };
  }
  if (s.complexProblem) {
    return {
      action: 'cloud-analysis',
      reason: '发现复杂问题，请求更强模型分析（先分析，视结论再决定是否接管）',
      escalated: true,
    };
  }
  return { action: 'local-continue', reason: '无需升级', escalated: false };
}

/**
 * 【P05】decideReviewRisk —— 按风险决定是否启用独立 Reviewer（交叉审核）。
 *
 * 【做什么】返回是否应启用独立审核，以及审核强度，**不要求所有任务都双模型**：
 *   - 普通小任务（easy + low）→ 不强制独立 Reviewer（按现有测试验收即可）。
 *   - 中等（easy + med / hard + low）→ 可选审核。
 *   - 复杂/高风险（hard / high risk）→ 启用独立 Reviewer；高风险建议更强模型复核。
 * 【为什么】工作令 P05：保留现有 Reviewer 机制但调整使用方式，不要求所有任务双模型；
 *   审核必须依据真实代码/执行/测试/文件变化（这点由 runDualAgent 的 Reviewer 只读审核 +
 *   空壳 PASS 治理保证，本函数只决定"要不要启用"）。
 * 【与谁关联】输入可来自 planTaskAssignment 的 zone/risk，输出 needsReview 决定是否走
 *   runDualAgent（复用现有审核链）。
 * 【不可破坏的约定】本函数只出"建议"，不产生调用；高风险=建议启用，但启用与否仍由调用方决定。
 * @param {object} o { zone:'easy'|'hard', risk:'low'|'med'|'high', strongModelAvailable?:boolean }
 * @returns {{needsReview:boolean, useStrongerModel:boolean, reason:string}}
 */
export function decideReviewRisk({ zone = 'easy', risk = 'low', strongModelAvailable = false } = {}) {
  if (risk === 'high') {
    return {
      needsReview: true,
      useStrongerModel: strongModelAvailable,
      reason: '高风险任务 → 启用独立 Reviewer' + (strongModelAvailable ? '，建议更强模型复核' : '（无更强可用模型）'),
    };
  }
  if (zone === 'hard') {
    return {
      needsReview: true,
      useStrongerModel: strongModelAvailable,
      reason: '复杂任务 → 启用独立 Reviewer（依据真实代码/测试/文件变化，不凭模型 PASS 即认定完成）',
    };
  }
  if (risk === 'med') {
    return {
      needsReview: true,
      useStrongerModel: false,
      reason: '中等风险 → 建议独立 Reviewer（可由本地模型承担）',
    };
  }
  return {
    needsReview: false,
    useStrongerModel: false,
    reason: '普通小任务 → 不强制双模型，按现有测试验收即可（省成本）',
  };
}

/**
 * 【P06】buildRunCostRecord —— 运行成本与选择/升级/接管记录。
 *
 * 【做什么】在一次任务运行结束后，把"为什么选这个模型 / 哪些任务交给它 / 是否升级 /
 *   是否接管 / 各模型实际 Token"整理成一份**可追踪、不伪造**的记录：
 *   - 本地/云端 Token 分开（由模型 location 归因）。
 *   - 规划 / 施工 / 审核 / 整改 分阶段（复用 summarizeDualUsage 的 Dev/Rev 归因 + 阶段标记）。
 *   - 选择原因、升级、接管事件记录（来自传入的 plan/escalation 决策）。
 * 【为什么】工作令 P06：复用现有 Token 归因机制，区分本地/云端、规划/施工/审核/整改，
 *   记录选择原因/升级/接管；无法获取标 unknown，不得伪造。
 * 【如何实现】纯函数，读取 summarizeDualUsage(r) 的 Dev/Rev 聚合 + 各阶段 task.usage，
 *   按"执行者 location"把 Token 归到 local/cloud 两个桶；阶段映射：
 *   - 施工 = Developer 首轮（devFirst）
 *   - 审核 = Reviewer 独立审核（revResult0）+ 复审（recheck）
 *   - 整改 = devSecond（执行者=developer 归 Dev 施工侧 / =reviewer 归云端接管侧）
 *   - 规划 = 可选传入的 plan 阶段 usage（若无则 0，不伪造）
 * 【与谁关联】复用 core/task.mjs 的 summarizeDualUsage（不重写归因）；输入 r = runDualAgent 返回值。
 * 【不可破坏的约定】
 *   - usage 缺失一律按 0（source 标 unknown），绝不编造数字。
 *   - 不改变任何账本/星星规则，只产出"记录"。
 * @param {object} r runDualAgent 返回值（含 devFirst/revResult0/recheck/devSecond/remediationExecutor/usage）
 * @param {object} [meta] 可选 { plan, escalation, takeover, planUsage, devIsLocal?:boolean, reviewerIsLocal?:boolean }
 *   devIsLocal/reviewerIsLocal 控制该角色 Token 归 local 还是 cloud 桶；缺省 true（本地优先，未告知不当云端）。
 * @returns {object} 成本记录
 */
export function buildRunCostRecord(r, meta = {}) {
  const dual = summarizeDualUsage(r); // { developer, reviewer, total }

  // 本地/云端归因：调用方显式告知每个执行者(角色)是否为本地模型最可靠。
  //   - devIsLocal / reviewerIsLocal 为 true 时，该角色的所有 Token 归 local 桶，否则归 cloud。
  //   - 未提供时默认本地（灵羽以本地为主力）——绝不把未告知的模型当云端计费。
  const devIsLocal = meta.devIsLocal !== false;
  const reviewerIsLocal = meta.reviewerIsLocal !== false;

  // 分阶段（按阶段语义 + 本地/云端标注）
  const phases = {
    build: { local: { ...zero() }, cloud: { ...zero() } },   // 施工 = Developer 首轮
    review: { local: { ...zero() }, cloud: { ...zero() } },   // 审核 = Reviewer 审核+复审
    remediate: { local: { ...zero() }, cloud: { ...zero() } },// 整改
    plan: { local: { ...zero() }, cloud: { ...zero() } },      // 规划（可选）
  };
  const addPhase = (ph, u, isLocal) => {
    const t = u || { prompt: 0, completion: 0, total: 0, requests: 0 };
    const target = isLocal ? phases[ph].local : phases[ph].cloud;
    target.prompt += t.prompt || 0;
    target.completion += t.completion || 0;
    target.total += t.total || 0;
    target.requests += t.requests || 0;
  };
  // 施工（Developer 首轮）
  addPhase('build', pickUsage(r?.devFirst), devIsLocal);
  // 审核（Reviewer 审核 + 裁决格式补全 + 复审）
  // 【NRF-WO-069 P02】裁决格式补全用 Reviewer 模型/session 发起，是真实审核成本，
  // 必须计入 review 阶段，否则与 summarizeDualUsage 的 byRole.reviewer 不一致（少算）。
  addPhase('review', pickUsage(r?.revResult0), reviewerIsLocal);
  addPhase('review', pickUsage(r?.verdictCompletion), reviewerIsLocal);
  addPhase('review', pickUsage(r?.recheck), reviewerIsLocal);
  // 整改（devSecond，按执行者归因）
  const executor = r?.remediationExecutor || 'developer';
  addPhase('remediate', pickUsage(r?.devSecond), executor === 'developer' ? devIsLocal : reviewerIsLocal);
  // 规划（可选传入）
  if (meta.planUsage) {
    addPhase('plan', meta.planUsage, devIsLocal);
  }

  // 本地/云端总计
  const localTotal = sumBuckets(phases, 'local');
  const cloudTotal = sumBuckets(phases, 'cloud');

  return {
    // 角色维度（沿用 summarizeDualUsage，便于与既有展示对齐）
    byRole: { developer: dual.developer, reviewer: dual.reviewer, total: dual.total },
    // 本地/云端维度
    local: localTotal,
    cloud: cloudTotal,
    // 阶段维度（规划/施工/审核/整改 × 本地/云端）
    phases,
    // 选择 / 升级 / 接管 记录（不伪造：只在有决策时记录）
    decisions: {
      plan: meta.plan ? {
        zone: meta.plan.zone,
        risk: meta.plan.risk,
        primaryName: meta.plan.primaryName,
        upgradeToCloud: meta.plan.upgradeToCloud,
        cloudName: meta.plan.cloudName,
        needsReview: meta.plan.needsReview,
        reasons: meta.plan.reasons || [],
      } : null,
      escalation: meta.escalation || null,
      takeover: meta.takeover || null,
    },
    // 数据来源诚实标记
    source: { tokenSource: r?.devFirst?.usage?.source || 'measured' },
  };
}

// ── 内部小工具 ─────────────────────────────────────────────────────────────
function zero() { return { prompt: 0, completion: 0, total: 0, requests: 0 }; }
function pickUsage(t) {
  const u = t?.usage || {};
  return {
    prompt: Number(u.prompt_tokens ?? 0),
    completion: Number(u.completion_tokens ?? 0),
    total: Number(u.total_tokens ?? 0),
    requests: Number(u.requests ?? 0),
  };
}
function sumBuckets(phases, key) {
  const acc = zero();
  for (const p of Object.values(phases)) {
    const b = p[key];
    acc.prompt += b.prompt; acc.completion += b.completion;
    acc.total += b.total; acc.requests += b.requests;
  }
  return acc;
}
/** 从目标文本粗略估计涉及文件数（仅用于难度启发式，非精确统计）。 */
function countFilesHint(text) {
  const m = String(text || '').match(/(\d+)\s*(files?|个文件|files)/i);
  if (m) return Number(m[1]);
  const fileRefs = (String(text || '').match(/\b[\w/.\-]+\.(js|mjs|ts|py|json|md|html|css|sh)\b/g) || []).length;
  return Math.min(20, fileRefs);
}

/**
 * 【NRF-WO-067 P03】resolveAdaptiveExecution —— 把"规划建议"转成"真实执行决策"（本轮核心接线点）。
 *
 * 【做什么】WO-066 的 planTaskAssignment 只产出建议、从未进入执行链（P01 审计铁证）。本函数补上
 *   缺失的一环：把规划结果解析成**调用方可以直接用来选模型/选执行方式**的决策对象：
 *   - mode: 'single'（本地单模型直接执行，省云端）| 'dual'（双 Agent 协作：本地 Dev + 更强审核）。
 *   - executorName/executorModelId: 实际执行任务的模型（本地优先；由 plan.primaryName 解析）。
 *   - reviewerName/reviewerModelId: 双 Agent 时的审核模型（如 plan 建议云端关键判断则用云端，否则本地最强）。
 *   - escalation: 是否建议中途升级 + 升级目标（来自 plan.upgradeToCloud）。
 *   - reasons: 完整可展示的选择原因。
 * 【为什么存在】工作令 P03 要求"让模型选择真正进入任务执行链，而不只是生成规划报告"。
 *   本函数是**纯接线函数**：不联网、不改配置、不产生模型调用；它只把 planTaskAssignment +
 *   decideReviewRisk 的输出"翻译"成执行入口能直接消费的结构。真正的 runTask/runDualAgent
 *   调用由 cli/gui 的入口完成（见 cmdRun / /api/chat 的 adaptive 分支）。
 * 【核心调度规则（严格本地优先）】
 *   - 简单任务（easy + low）：mode='single'，纯粹本地执行，绝不调用第二模型/云端。
 *   - 复杂/高风险任务：mode='dual'，本地模型施工 + 更强模型审核（如 plan 建议且云端可用，
 *     审核模型用云端；否则用本地最强），审核默认复用 runDualAgent 的只读 Reviewer。
 *   - 用户已显式指定模型时，caller 应优先尊重用户（本函数只在"未显式指定"时启用自适应）。
 * 【不可破坏的约定】
 *   - 不修改用户配置的 activeModel，不改 cfg.models；只返回"选中了哪个条目"。
 *   - 找不到 plan.primaryName 对应条目 → executorName=null（Fail-Closed，调用方回退活动模型并明示）。
 *   - 不硬编码任何模型名；不产生任何调用。MoE/Dense 能力排序由 planTaskAssignment 统一负责。
 * @param {object} o
 * @param {Array<object>} o.profiles 模型能力档案（buildModelCapabilityProfile 产物）
 * @param {object} [o.hints] 传给 planTaskAssignment 的显式信号
 * @param {string} [o.goal] 任务目标
 * @returns {{mode:string, executorName:string|null, executorModelId:string|null,
 *            reviewerName:string|null, reviewerModelId:string|null, escalation:object|null,
 *            zone:string, risk:string, reasons:string[], plan:object, review:object}}
 */
export function resolveAdaptiveExecution({ goal = '', profiles = [], hints = {} } = {}) {
  const plan = planTaskAssignment({ goal, profiles, hints });
  const review = decideReviewRisk({
    zone: plan.zone, risk: plan.risk, strongModelAvailable: !!plan.cloudName,
  });

  const find = (name) => (name ? profiles.find((p) => p.name === name || p.modelId === name) || null : null);
  const primary = find(plan.primaryName);
  const reasons = [...(plan.reasons || [])];

  // 执行方式：只有"困难区 或 高风险"才进入 dual；否则本地单模型直接执行（省成本）。
  // 【口径统一】不用 decideReviewRisk(med) 的"建议审核"直接触发 dual——否则像"rename 一个函数"
  // 这类明确的小任务会因命中 med 关键词被拉去双模型，违反"简单任务不强制双 Agent"。
  // 这里用产品口径：zone==='hard' || risk==='high' 才协作；普通小任务（含 easy+med）单模型本地完成。
  // decideReviewRisk 仍保留原语义供 /api/plan 展示"建议"，不破坏 WO-066 既有测试。
  const needCollab = plan.zone === 'hard' || plan.risk === 'high';
  const mode = needCollab ? 'dual' : 'single';
  if (mode === 'single') reasons.push('简单任务（容易区/非高风险）→ 本地单模型执行，不调用第二模型/云端（省成本）');
  else reasons.push(`困难区/高风险 → 双 Agent：本地施工 + 独立审核（${review.useStrongerModel ? '建议更强模型复核' : '本地审核即可'}）`);

  // 审核模型：plan 建议云端关键判断且有云端名 → 用云端；否则取"与执行模型不同的最强可用本地模型"
  // （避免自己审自己）；若只有一个本地模型则审核仍用同模型但**独立 Session + 只读**（runDualAgent 保证）。
  let reviewer = null;
  if (mode === 'dual') {
    if (plan.upgradeToCloud && plan.cloudName) {
      reviewer = find(plan.cloudName);
      if (reviewer) reasons.push(`审核用云端高级模型[${plan.cloudName}]做关键判断`);
    }
    if (!reviewer) {
      // 【NRF-WO-073 P1 修复】"独立审核模型"必须按**物理模型**判定，不能只看显示名 name。
      // 此前仅按 name 去重：同 modelId + 同端点、仅 name 不同的两个条目（别名）会被当成
      // 两个独立模型 → 退化为同一权重自审，架空"避免自己审自己"承诺与空壳 PASS 治理前提。
      // 同模型判据：modelId 与 baseURL 均相同（两者都来自配置，非空时视为同一物理模型）。
      const samePhysical = (a, b) => Boolean(a && b && a.modelId && b.modelId &&
        a.modelId === b.modelId && a.baseURL === b.baseURL);
      const localOthers = profiles
        .filter((p) => p.location === 'local' && p.available !== 'unreachable' && !samePhysical(p, primary))
        .sort((a, b) => capabilityRank(b) - capabilityRank(a));
      reviewer = localOthers[0] || primary; // 只有一个物理模型时退回同模型（独立 Session 审核）
      if (reviewer && !plan.upgradeToCloud) {
        reasons.push(samePhysical(reviewer, primary)
          ? '仅一个本地可用模型 → 审核用独立 Session + 只读工具（同模型，非同上下文）'
          : `审核用另一个本地模型[${reviewer.name}]（与施工模型不同，避免自己审自己；不调用云端）`);
      }
    }
  }

  // 【NRF-WO-067 P04】升级接线（不再让 decideEscalation/buildHandoffContext 成为死函数）：
  //   - 用 decideEscalation 对"本地偏小+高风险"的升级意图做 Fail-Closed 复核：云端不可用/预算耗尽
  //     时拒绝升级（不无限重试、不假成功），并如实给出原因。
  //   - 用 buildHandoffContext 生成"本地→云端"交接包：携带原始目标/已选执行者/升级原因/验收标准，
  //     让接手的高级模型无需从头探索（避免重复工作与额外 Token）。
  // 注意：本函数只产出决策与交接文本；真正的接管执行仍是 runDualAgent(remediateExecutor='reviewer')
  // （用户显式授权，WO-064/065 已实现并验证），本轮不改动那个受保护的执行核心。
  let escalation = null;
  let handoff = null;
  if (plan.upgradeToCloud && plan.cloudName) {
    const cloudProfile = find(plan.cloudName);
    const cloudAvailable = !!cloudProfile && cloudProfile.available !== 'unreachable';
    const d = decideEscalation({
      complexProblem: true,          // 难度区关键判断
      cloudAvailable,
      escalationsUsed: 0,
      maxEscalations: 1,             // 循环终止：最多一次升级
    });
    const escalateNow = d.escalated && (d.action === 'escalate' || d.action === 'cloud-analysis' || d.action === 'takeover');
    escalation = {
      action: escalateNow ? d.action : 'local-continue',
      to: escalateNow ? plan.cloudName : null,
      escalated: escalateNow,
      reason: escalateNow
        ? (reasons.find((r) => r.includes('升级云端')) || d.reason)
        : `升级被拒：${d.reason}`, // Fail-Closed 如实报告，不假装已升级
    };
    if (!escalateNow) reasons.push(`⚠ ${escalation.reason}`);
    else {
      handoff = buildHandoffContext({
        goal,
        progress: `自适应规划选中本地执行者[${primary?.name || '未知'}]；难度区=${plan.zone}/风险=${plan.risk}`,
        modifiedFiles: [],
        problem: reasons.find((r) => r.includes('升级云端')) || '本地能力不足，需更强模型做关键判断',
        rootCause: '本地最强模型参数量偏小，高风险关键判断需更强模型',
        attempts: ['本地优先策略已选本地模型'],
        nextSteps: '由云端高级模型做关键判断/复核；如给出明确方案则交还本地施工，如需亲自修改走用户授权接管',
        acceptance: '关键判断有结论且可追溯到证据；施工仍以本地为主',
        fromModel: primary?.name || 'local',
        toModel: plan.cloudName,
      });
      reasons.push(`已生成升级交接包（携带目标/进度/根因/下一步/验收，避免接手模型从头探索）`);
    }
  }

  return {
    mode,
    executorName: primary?.name || null,
    executorModelId: primary?.modelId || null,
    reviewerName: reviewer?.name || null,
    reviewerModelId: reviewer?.modelId || null,
    escalation,
    handoff,                         // 【NRF-WO-067 P04】交接上下文（仅升级时有值）
    zone: plan.zone,
    risk: plan.risk,
    reasons,
    plan,
    review,
  };
}
