// Adaptive decision: determines single vs dual-agent mode based on task complexity and risk profile.

import { summarizeDualUsage } from './task.mjs';

const capabilityRank = (p) => {
  if (!p) return -1;
  const known = p.paramKnown && p.paramTotalB > 0;
  const primaryB = !known ? -1 : (p.modelType === 'moe' ? (p.paramActiveB || 0) : p.paramTotalB);
  const secondaryB = known ? (p.modelType === 'moe' ? p.paramTotalB : 0) : 0;
  const ctxScore = Math.min(1, (Number(p.contextWindow) || 0) / 131072);
  const availScore = p.available === 'available' ? 0.5 : (p.available === 'unlisted' ? 0.2 : 0);
  return primaryB * 100 + secondaryB * 0.1 + ctxScore + availScore;
};

export function planTaskAssignment({ goal = '', profiles = [], hints = {} } = {}) {
  const reasons = [];

  let difficulty = hints.difficulty;
  if (difficulty !== 'easy' && difficulty !== 'hard') {
    const t = String(goal || '').toLowerCase();
    const hardSignals = [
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
  const zone = difficulty;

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

  const local = profiles.filter((p) => p.location === 'local' && p.available !== 'unreachable');
  const cloud = profiles.filter((p) => p.location === 'cloud' && p.available !== 'unreachable');
  const anyAvailable = profiles.filter((p) => p.available !== 'unreachable');

  const byStrength = (list) => [...list].sort((a, b) => capabilityRank(b) - capabilityRank(a));
  const localStrongest = byStrength(local)[0] || null;
  const localSmallest = byStrength(local).slice(-1)[0] || null;

  let primary = null;
  let upgradeToCloud = false;
  let cloudName = null;

  if (zone === 'easy') {
    primary = localSmallest || localStrongest || anyAvailable[0] || null;
    if (primary && primary.location !== 'local') {
      reasons.push('本地无可用模型，回退到可用模型');
    } else if (primary) {
      reasons.push('容易区 → 本地最小够用模型（省资源，不贪大）');
    }
  } else {
    primary = localStrongest || anyAvailable[0] || null;
    if (primary && primary.location === 'local') {
      reasons.push('难度区 → 本地最强模型承担主体');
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

export function decideEscalation(s = {}) {
  const max = Number(s.maxEscalations ?? 1);
  const used = Number(s.escalationsUsed ?? 0);
  const budgetLeft = used < max;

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

  if (!budgetLeft) {
    return {
      action: 'local-continue',
      reason: `升级次数已达上限(${used}/${max})，不再升级（循环终止条件），就地解决或报告`,
      escalated: false,
    };
  }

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

  if (!s.stuck && !s.complexProblem && !s.majorArchitecture) {
    return { action: 'local-continue', reason: '正常推进，继续本地施工', escalated: false };
  }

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

export function buildRunCostRecord(r, meta = {}) {
  const dual = summarizeDualUsage(r);

  const devIsLocal = meta.devIsLocal !== false;
  const reviewerIsLocal = meta.reviewerIsLocal !== false;

  const phases = {
    build: { local: { ...zero() }, cloud: { ...zero() } },
    review: { local: { ...zero() }, cloud: { ...zero() } },
    remediate: { local: { ...zero() }, cloud: { ...zero() } },
    plan: { local: { ...zero() }, cloud: { ...zero() } },
  };
  const addPhase = (ph, u, isLocal) => {
    const t = u || { prompt: 0, completion: 0, total: 0, requests: 0 };
    const target = isLocal ? phases[ph].local : phases[ph].cloud;
    target.prompt += t.prompt || 0;
    target.completion += t.completion || 0;
    target.total += t.total || 0;
    target.requests += t.requests || 0;
  };
  addPhase('build', pickUsage(r?.devFirst), devIsLocal);
  addPhase('review', pickUsage(r?.revResult0), reviewerIsLocal);
  addPhase('review', pickUsage(r?.verdictCompletion), reviewerIsLocal);
  addPhase('review', pickUsage(r?.recheck), reviewerIsLocal);
  const executor = r?.remediationExecutor || 'developer';
  addPhase('remediate', pickUsage(r?.devSecond), executor === 'developer' ? devIsLocal : reviewerIsLocal);
  if (meta.planUsage) {
    addPhase('plan', meta.planUsage, devIsLocal);
  }

  const localTotal = sumBuckets(phases, 'local');
  const cloudTotal = sumBuckets(phases, 'cloud');

  return {
    byRole: { developer: dual.developer, reviewer: dual.reviewer, total: dual.total },
    local: localTotal,
    cloud: cloudTotal,
    phases,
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
    source: { tokenSource: r?.devFirst?.usage?.source || 'measured' },
  };
}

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
function countFilesHint(text) {
  const m = String(text || '').match(/(\d+)\s*(files?|个文件|files)/i);
  if (m) return Number(m[1]);
  const fileRefs = (String(text || '').match(/\b[\w/.\-]+\.(js|mjs|ts|py|json|md|html|css|sh)\b/g) || []).length;
  return Math.min(20, fileRefs);
}

export function resolveAdaptiveExecution({ goal = '', profiles = [], hints = {} } = {}) {
  const plan = planTaskAssignment({ goal, profiles, hints });
  const review = decideReviewRisk({
    zone: plan.zone, risk: plan.risk, strongModelAvailable: !!plan.cloudName,
  });

  const find = (name) => (name ? profiles.find((p) => p.name === name || p.modelId === name) || null : null);
  const primary = find(plan.primaryName);
  const reasons = [...(plan.reasons || [])];

  const needCollab = plan.zone === 'hard' || plan.risk === 'high';
  const mode = needCollab ? 'dual' : 'single';
  if (mode === 'single') reasons.push('简单任务（容易区/非高风险）→ 本地单模型执行，不调用第二模型/云端（省成本）');
  else reasons.push(`困难区/高风险 → 双 Agent：本地施工 + 独立审核（${review.useStrongerModel ? '建议更强模型复核' : '本地审核即可'}）`);

  let reviewer = null;
  if (mode === 'dual') {
    if (plan.upgradeToCloud && plan.cloudName) {
      reviewer = find(plan.cloudName);
      if (reviewer) reasons.push(`审核用云端高级模型[${plan.cloudName}]做关键判断`);
    }
    if (!reviewer) {
      const samePhysical = (a, b) => Boolean(a && b && a.modelId && b.modelId &&
        a.modelId === b.modelId && a.baseURL === b.baseURL);
      const localOthers = profiles
        .filter((p) => p.location === 'local' && p.available !== 'unreachable' && !samePhysical(p, primary))
        .sort((a, b) => capabilityRank(b) - capabilityRank(a));
      reviewer = localOthers[0] || primary;
      if (reviewer && !plan.upgradeToCloud) {
        reasons.push(samePhysical(reviewer, primary)
          ? '仅一个本地可用模型 → 审核用独立 Session + 只读工具（同模型，非同上下文）'
          : `审核用另一个本地模型[${reviewer.name}]（与施工模型不同，避免自己审自己；不调用云端）`);
      }
    }
  }

  let escalation = null;
  let handoff = null;
  if (plan.upgradeToCloud && plan.cloudName) {
    const cloudProfile = find(plan.cloudName);
    const cloudAvailable = !!cloudProfile && cloudProfile.available !== 'unreachable';
    const d = decideEscalation({
      complexProblem: true,
      cloudAvailable,
      escalationsUsed: 0,
      maxEscalations: 1,
    });
    const escalateNow = d.escalated && (d.action === 'escalate' || d.action === 'cloud-analysis' || d.action === 'takeover');
    escalation = {
      action: escalateNow ? d.action : 'local-continue',
      to: escalateNow ? plan.cloudName : null,
      escalated: escalateNow,
      reason: escalateNow
        ? (reasons.find((r) => r.includes('升级云端')) || d.reason)
        : `升级被拒：${d.reason}`,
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
    handoff,
    zone: plan.zone,
    risk: plan.risk,
    reasons,
    plan,
    review,
  };
}
