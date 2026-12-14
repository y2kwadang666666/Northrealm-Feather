/**
 * NRF-WO-066 本地优先自适应双模型协作——纯函数确定性验证（P02–P06）
 *
 * 【做什么】对 core/adaptive.mjs 与 runtime/model-config.mjs 的纯规划/决策函数做确定性断言，
 *   覆盖工作令 P07 的 12 场景中"可离线确定"的核心逻辑：
 *   A 系列(P03) 本地优先分配：容易区→本地最小、难度区→本地最强、本地偏小+高风险→建议云端、
 *     只有云端→回退云端、无模型→null（不假成功）。
 *   B 系列(P04) 升级/交接：云端不可用→Fail-Closed、升级预算耗尽→停止、正常推进→本地、
 *     接管/方案/分析各分支、交接上下文携带完整字段。
 *   C 系列(P05) 风险审核：low→不强制、hard→启用、high→启用+更强模型。
 *   D 系列(P06) 成本记录：本地/云端归因、整改按执行者归因、usage 缺失→0 不伪造。
 *   E 系列(P02) 模型能力档案：参数量推导、MoE 总/激活分记、位置 local/cloud、可用状态、unknown 不伪造。
 * 【为什么存在】本轮核心是"本地为主力、云端按需"，纯函数是可确定性验证的部分；
 *   真实模型调用在 P07 用真实本地模型另行验收（不在此文件）。
 * 【与谁关联】core/adaptive.mjs、runtime/model-config.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { planTaskAssignment, decideEscalation, decideReviewRisk, buildHandoffContext, buildRunCostRecord, resolveAdaptiveExecution } from '../core/adaptive.mjs';
import { buildModelCapabilityProfile } from '../runtime/model-config.mjs';

// ── 共享 fixture：两个本地 + 一个云端 ─────────────────────────────────────
const CFG = {
  models: [
    { name: 'local-small', baseURL: 'http://127.0.0.1:11434/v1', modelId: 'qwen3.5:4b' },
    { name: 'local-strong', baseURL: 'http://127.0.0.1:8085/v1', modelId: 'qwen38-27b' },
    { name: 'cloud', baseURL: 'https://api.example.com/v1', modelId: 'gpt-4o', paramTotalB: 120 },
  ],
};
const PROBE = {
  'http://127.0.0.1:11434/v1': { ok: true, ids: ['qwen3.5:4b'] },
  'http://127.0.0.1:8085/v1': { ok: true, ids: ['qwen38-27b'] },
};
const profiles = buildModelCapabilityProfile(CFG, PROBE);

// ═══ A 系列：本地优先自适应分配（P03）══════════════════════════════════

test('A01: 容易区 → 本地最小模型（不贪大，不碰云端）', () => {
  const p = planTaskAssignment({ goal: 'rename a local helper and update its 2 call sites', profiles });
  assert.equal(p.zone, 'easy');
  assert.equal(p.primaryName, 'local-small');      // 最小够用
  assert.equal(p.upgradeToCloud, false);           // 容易区绝不建议云端
  assert.equal(p.needsReview, false);              // 低风险不强制审核
});

test('A02: 难度区 → 本地最强模型承担主体', () => {
  const p = planTaskAssignment({ goal: 'refactor the cross-module session scheduler', profiles, hints: { risk: 'med' } });
  assert.equal(p.zone, 'hard');
  assert.equal(p.primaryName, 'local-strong');     // 本地最强(27B)
  assert.equal(p.needsReview, true);               // hard → 启用独立审核
});

test('A03: 本地最强偏小(<16B) + 高风险 + 有云端 → 建议关键判断升级云端', () => {
  // 只有一个小本地模型(4B) + 一个真实云端(openai)
  const cloudModel = { name: 'cloud', baseURL: 'https://api.openai.com/v1', modelId: 'gpt-4o', paramTotalB: 120 };
  const cfg = { models: [CFG.models[0], cloudModel] }; // local-small + cloud
  const prof = buildModelCapabilityProfile(cfg, PROBE);
  const p = planTaskAssignment({ goal: 'fix the payment reconciliation concurrency bug', profiles: prof, hints: { risk: 'high', fileCount: 10 } });
  assert.equal(p.zone, 'hard');
  assert.equal(p.primaryName, 'local-small');       // 主模型仍是本地（本地优先）
  assert.equal(p.upgradeToCloud, true);             // 但建议关键判断升级云端
  assert.equal(p.cloudName, 'cloud');
});

test('A04: 只有云端模型可用（无本地）→ 回退云端（不假装本地）', () => {
  const prof = buildModelCapabilityProfile({ models: [CFG.models[2]] }, {});
  const p = planTaskAssignment({ goal: 'rename a function', profiles: prof });
  assert.equal(p.primaryName, 'cloud');
  assert.equal(p.upgradeToCloud, false);
});

test('A05: 没有任何可用模型 → primaryName=null（不假成功）', () => {
  const prof = buildModelCapabilityProfile({ models: [CFG.models[0]] }, { 'http://127.0.0.1:11434/v1': { ok: false, ids: [] } });
  const p = planTaskAssignment({ goal: 'rename a function', profiles: prof });
  assert.equal(p.primaryName, null);
});

test('A06: 本地全不可达 + 云端可用 → 回退云端（本地优先但本地不可用）', () => {
  const prof = buildModelCapabilityProfile(CFG, {
    'http://127.0.0.1:11434/v1': { ok: false, ids: [] },
    'http://127.0.0.1:8085/v1': { ok: false, ids: [] },
  });
  const p = planTaskAssignment({ goal: 'rename a function', profiles: prof });
  // 本地 unreachable 被排除，cloud 无 probe → available=unknown（仍可用）
  assert.equal(p.primaryName, 'cloud');
});

// ═══ B 系列：动态升级与交接（P04）══════════════════════════════════════

test('B01: 云端不可用 → 即使本地卡住也 Fail-Closed（不升级、不无限重试）', () => {
  const d = decideEscalation({ stuck: true, cloudAvailable: false, escalationsUsed: 0, maxEscalations: 2 });
  assert.equal(d.action, 'local-continue');
  assert.equal(d.escalated, false);
  assert.match(d.reason, /云端不可用/);
});

test('B02: 升级预算耗尽 → 停止升级（禁止无限转交/讨论）', () => {
  const d = decideEscalation({ stuck: true, cloudAvailable: true, escalationsUsed: 1, maxEscalations: 1 });
  assert.equal(d.action, 'local-continue');
  assert.equal(d.escalated, false);
  assert.match(d.reason, /上限/);
});

test('B03: 正常推进 → 继续本地（不无谓升级）', () => {
  const d = decideEscalation({ stuck: false, complexProblem: false, majorArchitecture: false, cloudAvailable: true, escalationsUsed: 0 });
  assert.equal(d.action, 'local-continue');
  assert.equal(d.escalated, false);
});

test('B04: 本地多次无进展 + 云端可用 + 有预算 → 升级', () => {
  const d = decideEscalation({ stuck: true, cloudAvailable: true, escalationsUsed: 0, maxEscalations: 1 });
  assert.equal(d.action, 'escalate');
  assert.equal(d.escalated, true);
});

test('B05: 云端已给出明确方案 → 本地继续施工（cloudPlanThenLocal，省云端成本）', () => {
  const d = decideEscalation({ cloudVerdict: 'plan-done', cloudAvailable: true, escalationsUsed: 0, maxEscalations: 1 });
  assert.equal(d.action, 'cloudPlanThenLocal');
  assert.equal(d.escalated, true);
});

test('B06: 云端申请接管 / 仅分析 各分支', () => {
  assert.equal(decideEscalation({ cloudVerdict: 'takeover', cloudAvailable: true, escalationsUsed: 0 }).action, 'takeover');
  assert.equal(decideEscalation({ cloudVerdict: 'analysis', cloudAvailable: true, escalationsUsed: 0 }).action, 'cloud-analysis');
  assert.equal(decideEscalation({ majorArchitecture: true, cloudAvailable: true, escalationsUsed: 0 }).action, 'escalate');
});

test('B07: 交接上下文携带全部必要字段（不从头探索）', () => {
  const txt = buildHandoffContext({
    goal: '实现订单对账', progress: '已完成 2/5 模块',
    modifiedFiles: ['src/reconcile.js', 'src/db.js'],
    problem: '跨月对账金额不一致', rootCause: '时区处理 bug（见 src/db.js:42）',
    attempts: ['改用 UTC', '加索引'], nextSteps: '修时区并补单测', acceptance: '对账误差=0',
    fromModel: 'local-strong', toModel: 'cloud',
  });
  for (const frag of ['实现订单对账', 'src/reconcile.js', '时区处理 bug', '改用 UTC', '修时区', '对账误差=0', 'local-strong → cloud']) {
    assert.ok(txt.includes(frag), `交接上下文应含: ${frag}`);
  }
});

// ═══ C 系列：交叉审核（P05）════════════════════════════════════════════

test('C01: 普通小任务（easy+low）→ 不强制双模型', () => {
  const d = decideReviewRisk({ zone: 'easy', risk: 'low' });
  assert.equal(d.needsReview, false);
});

test('C02: 复杂任务（hard）→ 启用独立 Reviewer', () => {
  const d = decideReviewRisk({ zone: 'hard', risk: 'med' });
  assert.equal(d.needsReview, true);
});

test('C03: 高风险 → 启用 + 有更强模型则建议复核', () => {
  const withStrong = decideReviewRisk({ zone: 'hard', risk: 'high', strongModelAvailable: true });
  assert.equal(withStrong.needsReview, true);
  assert.equal(withStrong.useStrongerModel, true);
  const without = decideReviewRisk({ zone: 'hard', risk: 'high', strongModelAvailable: false });
  assert.equal(without.useStrongerModel, false);
});

// ═══ D 系列：成本与 Token 归因（P06）═══════════════════════════════════

const fakeR = {
  devFirst: { usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, requests: 2, source: 'measured' } },
  revResult0: { usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280, requests: 3 } },
  recheck: null,
  devSecond: { usage: { prompt_tokens: 60, completion_tokens: 40, total_tokens: 100, requests: 2 } },
  remediationExecutor: 'developer',
};

test('D01: 全本地（Dev+Rev 都本机）→ 本地 Token 全量、云端 0', () => {
  const rec = buildRunCostRecord(fakeR, { devIsLocal: true, reviewerIsLocal: true });
  assert.equal(rec.local.total, 530);
  assert.equal(rec.cloud.total, 0);
});

test('D02: Dev 本地 + Reviewer 云端 → 审核 Token 归云端', () => {
  const rec = buildRunCostRecord(fakeR, { devIsLocal: true, reviewerIsLocal: false });
  // review 阶段(280) 归云端；build(150)+remediate(100, executor=dev→local) 归本地
  assert.equal(rec.cloud.total, 280);
  assert.equal(rec.phases.review.cloud.total, 280);
  assert.equal(rec.local.total, 250);
});

test('D03: 云端接管整改（remediationExecutor=reviewer 且 reviewer 云端）→ 整改 Token 归云端', () => {
  const rec = buildRunCostRecord({ ...fakeR, remediationExecutor: 'reviewer' }, { devIsLocal: true, reviewerIsLocal: false });
  assert.equal(rec.phases.remediate.cloud.total, 100);
  assert.equal(rec.phases.remediate.local.total, 0);
});

test('D04: usage 缺失 → 0，不伪造数字', () => {
  const rec = buildRunCostRecord({ devFirst: null, revResult0: null, devSecond: null });
  assert.equal(rec.local.total, 0);
  assert.equal(rec.cloud.total, 0);
  assert.equal(rec.byRole.total.total, 0);
});

test('D06: 【NRF-WO-069 P02】裁决格式补全 usage 计入 review 阶段（与 byRole 一致）', () => {
  const r = {
    ...fakeR,
    verdictCompletion: { usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, requests: 1 } },
  };
  const rec = buildRunCostRecord(r, { devIsLocal: true, reviewerIsLocal: false });
  // byRole.reviewer 与 phases.review.cloud 必须都含补全的 120 token，不能一边算一边漏
  // executor=developer → reviewer = revResult0(280) + completion(120) + recheck(0) = 400
  assert.equal(rec.byRole.reviewer.total, fakeR.revResult0.usage.total_tokens + 120);
  assert.equal(rec.phases.review.cloud.total, fakeR.revResult0.usage.total_tokens + 120);
  assert.equal(rec.cloud.total, rec.phases.review.cloud.total, '补全属云端 Reviewer → 归 review/云端');
  // 无补全时向后兼容
  const rec2 = buildRunCostRecord(fakeR, { devIsLocal: true, reviewerIsLocal: false });
  assert.equal(rec2.phases.review.cloud.total, fakeR.revResult0.usage.total_tokens);
});

test('D05: 选择/升级/接管记录如实写入（有则记，无则 null）', () => {
  const plan = planTaskAssignment({ goal: 'refactor payment', profiles, hints: { risk: 'high' } });
  const rec = buildRunCostRecord(fakeR, { plan, escalation: { action: 'escalate' }, takeover: { to: 'cloud' } });
  assert.equal(rec.decisions.plan.risk, 'high');
  assert.equal(rec.decisions.escalation.action, 'escalate');
  assert.equal(rec.decisions.takeover.to, 'cloud');
  const rec2 = buildRunCostRecord(fakeR, {});
  assert.equal(rec2.decisions.plan, null);
  assert.equal(rec2.decisions.escalation, null);
});

// ═══ E 系列：模型能力档案（P02）═══════════════════════════════════════

test('E01: 参数量从 modelId 推导 + 位置 local + 可用状态', () => {
  const p = profiles.find((x) => x.name === 'local-strong');
  assert.equal(p.paramTotalB, 27);
  assert.equal(p.location, 'local');
  assert.equal(p.available, 'available');
  assert.equal(p.modelType, 'dense');
});

test('E02: MoE 总参数量与激活参数量分别记录（不把激活当总数）', () => {
  const cfg = { models: [{ name: 'moe', baseURL: 'http://127.0.0.1:9090/v1', modelId: 'mixtral-moe', modelType: 'moe', paramTotalB: 46, paramActiveB: 12 }] };
  const p = buildModelCapabilityProfile(cfg, {})[0];
  assert.equal(p.modelType, 'moe');
  assert.equal(p.paramTotalB, 46);
  assert.equal(p.paramActiveB, 12);
  assert.notEqual(p.paramTotalB, p.paramActiveB); // 总≠激活
});

test('E03: 云端模型位置=cloud（非 local），私有/未知端点=unknown（不臆断）', () => {
  const cloud = buildModelCapabilityProfile({ models: [{ name: 'c', baseURL: 'https://api.openai.com/v1', modelId: 'gpt-4o', paramTotalB: 120 }] }, {})[0];
  assert.equal(cloud.location, 'cloud');
  // 私有内网/未知域名 → unknown（不臆断为 cloud，符合"无法获取标 unknown"边界）
  const unknown = buildModelCapabilityProfile({ models: [{ name: 'p', baseURL: 'http://10.0.0.5:9000/v1', modelId: 'x' }] }, {})[0];
  assert.equal(unknown.location, 'unknown');
});

test('E04: 参数量无法解析 → paramKnown=false（不伪造为 0 参弱模型）', () => {
  const cfg = { models: [{ name: 'x', baseURL: 'http://127.0.0.1:1/v1', modelId: 'mystery-model' }] };
  const p = buildModelCapabilityProfile(cfg, {})[0];
  assert.equal(p.paramTotalB, 0);
  assert.equal(p.paramKnown, false);
});

test('E05: 端点不可达 → available=unreachable（如实标，不当作可用）', () => {
  const cfg = { models: [{ name: 'd', baseURL: 'http://127.0.0.1:2/v1', modelId: 'qwen3.5:9b' }] };
  const p = buildModelCapabilityProfile(cfg, { 'http://127.0.0.1:2/v1': { ok: false, ids: [] } })[0];
  assert.equal(p.available, 'unreachable');
});

// ═══ F 系列：resolveAdaptiveExecution 执行接线（NRF-WO-067 P03）════════════

test('F01: 简单任务 → 单本地模型执行，不启动审核/云端（省成本）', () => {
  const d = resolveAdaptiveExecution({ goal: 'rename a local helper and update its 2 call sites', profiles });
  assert.equal(d.zone, 'easy');
  assert.equal(d.mode, 'single');
  assert.equal(d.executorName, 'local-small');   // 本地最小够用
  assert.equal(d.reviewerName, null);            // 不启动第二模型
  assert.equal(d.escalation, null);              // 不升级云端
});

test('F02: 困难区任务 → 双 Agent（本地执行 + 独立审核），审核用另一个本地模型（不调用云端）', () => {
  const d = resolveAdaptiveExecution({ goal: 'refactor the cross-module session scheduler', profiles, hints: { risk: 'med' } });
  assert.equal(d.zone, 'hard');
  assert.equal(d.mode, 'dual');
  assert.equal(d.executorName, 'local-strong');  // 本地最强
  assert.equal(d.reviewerName, 'local-small');   // 另一个本地模型审核，避免自己审自己
  assert.ok(d.reasons.some((r) => r.includes('不调用云端')));
  // 审核模型与执行模型不同（避免自己审自己），文案如实（不谎称"更强"）
  assert.notEqual(d.reviewerName, d.executorName);
  assert.ok(!d.reasons.some((r) => r.includes('更强的本地模型')), '审核模型较弱时不得谎称更强');
});

test('F03: 本地偏小 + 高风险 + 有云端 → 执行留本地，升级/审核用云端关键判断', () => {
  const cloudModel = { name: 'cloud', baseURL: 'https://api.openai.com/v1', modelId: 'gpt-4o', paramTotalB: 120 };
  const prof = buildModelCapabilityProfile({ models: [CFG.models[0], cloudModel] }, PROBE);
  const d = resolveAdaptiveExecution({ goal: 'fix the payment reconciliation concurrency bug', profiles: prof, hints: { risk: 'high', fileCount: 10 } });
  assert.equal(d.mode, 'dual');
  assert.equal(d.executorName, 'local-small');   // 施工仍本地（本地优先）
  assert.equal(d.reviewerName, 'cloud');         // 关键判断交云端
  assert.ok(d.escalation && d.escalation.to === 'cloud');
});

test('F04: 只有一个本地模型 → 审核退回同模型但标注独立 Session（不假造第二模型）', () => {
  const prof = buildModelCapabilityProfile({ models: [CFG.models[0]] }, PROBE);
  const d = resolveAdaptiveExecution({ goal: 'refactor cross-module auth', profiles: prof, hints: { risk: 'high' } });
  assert.equal(d.mode, 'dual');
  assert.equal(d.executorName, 'local-small');
  assert.equal(d.reviewerName, 'local-small');
  assert.ok(d.reasons.some((r) => r.includes('独立 Session')));
});

test('F05: 无可用模型 → executorName=null（Fail-Closed，不硬编码默认模型）', () => {
  const prof = buildModelCapabilityProfile({ models: [CFG.models[0]] }, { 'http://127.0.0.1:11434/v1': { ok: false, ids: [] } });
  const d = resolveAdaptiveExecution({ goal: 'rename a function', profiles: prof });
  assert.equal(d.executorName, null);
});

test('F06: 决策对象包含完整可展示原因（GUI started 事件可直接下发）', () => {
  const d = resolveAdaptiveExecution({ goal: 'rename a function', profiles });
  assert.ok(Array.isArray(d.reasons) && d.reasons.length > 0);
  assert.ok(d.plan && d.review, '应携带原始 plan/review 供审计');
  assert.equal(typeof d.mode, 'string');
});

test('F07: 升级 Fail-Closed —— 云端不可达时不升级、如实报告、不生成假交接包', () => {
  const cloudModel = { name: 'cloud', baseURL: 'https://api.openai.com/v1', modelId: 'gpt-4o', paramTotalB: 120 };
  // 云端探测不可达
  const prof = buildModelCapabilityProfile({ models: [CFG.models[0], cloudModel] }, {
    'http://127.0.0.1:11434/v1': { ok: true, ids: ['qwen3.5:4b'] },
    'https://api.openai.com/v1': { ok: false, ids: [] },
  });
  const d = resolveAdaptiveExecution({ goal: 'fix payment concurrency bug', profiles: prof, hints: { risk: 'high', fileCount: 10 } });
  // 云端不可达 → plan 阶段就把云端排除出可用池 → 根本不产生升级意图（Fail-Closed）
  assert.equal(d.escalation, null, '云端不可达 → 不产生升级决策（不假升级）');
  assert.equal(d.handoff, null, '未升级 → 不生成交接包');
  assert.equal(d.reviewerName, 'local-small', '云端不可用时审核退回本地模型');
});

test('F08: 升级成功时生成交接包（携带目标/进度/根因/下一步/验收）', () => {
  const cloudModel = { name: 'cloud', baseURL: 'https://api.openai.com/v1', modelId: 'gpt-4o', paramTotalB: 120 };
  const prof = buildModelCapabilityProfile({ models: [CFG.models[0], cloudModel] }, PROBE);
  const d = resolveAdaptiveExecution({ goal: 'fix payment concurrency bug', profiles: prof, hints: { risk: 'high', fileCount: 10 } });
  assert.equal(d.escalation.escalated, true);
  assert.ok(d.handoff, '升级成功应生成交接包');
  for (const frag of ['fix payment concurrency bug', '根因证据', 'local-small', 'cloud', '验收标准']) {
    assert.ok(d.handoff.includes(frag), `交接包应含: ${frag}`);
  }
});
