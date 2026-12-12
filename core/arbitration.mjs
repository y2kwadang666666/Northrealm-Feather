/**
 * 【做什么】调度 AI 独立裁决：当 Developer 不认可 Reviewer 的意见时，由一次性的
 * 独立推理给出工程判断（developer 正确 / reviewer 正确 / 双方均有问题 / 证据不足）。
 * 【为什么存在】工作令 P2：争议不能由任何一方自判，也不能只靠关键词猜。
 * 需要一个既不参与开发、也不参与审核、也不参与星星竞争的第三方判断。
 * 【如何实现】
 * - 复用现有 runTask + 独立 Session + 只读工具（不新建 Agent 框架、不建常驻第三 Agent）。
 * - 只给裁决所需的工程材料：用户原始需求、Reviewer 原始意见、Developer 反驳、
 *   相关源码、测试证据。**不给双方星数**，避免比赛排名影响工程判断。
 * - 不继承 Developer 的完整施工历史（避免被施工过程说服）。
 * - 输出必须包含结构化结论行；Harness 做结构校验，无效则保持"待裁决"。
 * - 本模块**不修改账本**：只返回结论，由用户确认后调用 competition.applyVerdict。
 * 【与谁关联】core/loop.mjs runTask、tools/*（只读）、core/competition.mjs（结算）、
 *   gui/server.mjs /api/champion/arbitrate。
 * 【不可破坏的约定】
 * - 不传星数、不传比赛排名。
 * - 不自动结算；用户保留最终决定权，可更正调度 AI 的结论。
 * - 结论结构无效时不得强行返回胜负。
 */
import { runTask } from './loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';

/** 允许的裁决结论 */
export const ARBITER_VERDICTS = Object.freeze([
  'developer', 'reviewer', 'both-fault', 'insufficient',
]);

/**
 * 组装裁决提示词。所有材料都标注来源，避免模型把"指控"当"事实"。
 */
function buildArbiterGoal({ requirement, reviewerClaim, developerRebuttal, testEvidence, filesHint }) {
  return [
    'You are an independent arbiter in a software engineering dispute.',
    'You did not write the code and you did not review it. Decide only from evidence.',
    '',
    '## Original user requirement',
    String(requirement || '(not provided)').slice(0, 4000),
    '',
    '## Reviewer claim (this is a CLAIM, not established fact)',
    String(reviewerClaim || '(none)').slice(0, 4000),
    '',
    '## Developer rebuttal (this is also a CLAIM)',
    String(developerRebuttal || '(none)').slice(0, 4000),
    '',
    '## Test / verification evidence already collected',
    String(testEvidence || '(none)').slice(0, 2000),
    '',
    '## Where to look',
    String(filesHint || 'inspect the workspace source files yourself').slice(0, 800),
    '',
    'Use the read-only tools to inspect the actual source before deciding.',
    'Do not invent facts. If the evidence is not enough to decide, answer insufficient.',
    '',
    'Answer in exactly this format (three sections, no extra prose before them):',
    'VERDICT: developer | reviewer | both-fault | insufficient',
    'REASON: one or two sentences, concrete and evidence-based',
    'EVIDENCE: semi-colon separated concrete pointers (file:line, test result)',
  ].join('\n');
}

/**
 * 解析裁决输出。宽松但要求结构存在。
 * @returns {{verdict:string|null, reason:string, evidence:string, valid:boolean}}
 */
export function parseArbiterAnswer(text) {
  const s = String(text ?? '');
  const vm = s.match(/VERDICT\s*[:：]\s*([A-Za-z-]+)/i);
  const rm = s.match(/REASON\s*[:：]\s*([\s\S]*?)(?=\n\s*EVIDENCE\s*[:：]|$)/i);
  const em = s.match(/EVIDENCE\s*[:：]\s*([\s\S]*)$/i);
  let verdict = vm ? vm[1].toLowerCase().trim() : null;
  // 归一化常见写法
  if (verdict === 'dev' || verdict === 'developer-correct') verdict = 'developer';
  if (verdict === 'rev' || verdict === 'reviewer-correct') verdict = 'reviewer';
  if (verdict === 'both' || verdict === 'both-faults') verdict = 'both-fault';
  if (verdict === 'unknown' || verdict === 'cannot-decide') verdict = 'insufficient';
  const valid = Boolean(verdict && ARBITER_VERDICTS.includes(verdict) && rm);
  return {
    verdict: valid ? verdict : null,
    reason: rm ? rm[1].trim().replace(/\s+/g, ' ').slice(0, 600) : '',
    evidence: em ? em[1].trim().slice(0, 800) : '',
    valid,
  };
}

/**
 * 执行一次独立裁决（不写账本）。
 * @param {object} o
 * @param {string} o.dataDir 数据根（与项目共用；裁决 Session 独立）
 * @param {object} o.workspace workspace 守卫
 * @param {object} o.model { baseURL, model, contextWindow, maxOutputTokens, provider }
 * @param {string} o.requirement 用户原始需求
 * @param {string} o.reviewerClaim Reviewer 原始意见
 * @param {string} o.developerRebuttal Developer 反驳（可为空）
 * @param {string} [o.testEvidence] 已有测试/验收证据
 * @param {string} [o.filesHint] 相关源码位置提示
 * @param {AbortSignal} [o.signal]
 * @param {number} [o.maxSteps=6]
 * @returns {Promise<{ok:boolean, verdict:string|null, reason:string, evidence:string, raw:string, sessionId:string, usage:object|null, parsed:boolean}>}
 */
export async function runArbitration({
  dataDir, workspace, model, requirement, reviewerClaim, developerRebuttal = '',
  testEvidence = '', filesHint = '', signal, maxSteps = 6,
}) {
  if (!dataDir) throw new Error('runArbitration: dataDir required');
  if (!model?.model) throw new Error('runArbitration: model required');

  const store = createSessionStore(dataDir);
  const session = store.create({
    workspace: workspace?.root ?? workspace ?? '.',
    model,
    createdBy: 'arbiter',
  });
  session.artifactDir = store.artifactDirOf(session.id);

  // 只读工具：裁决者需要亲自读源码，但绝不改工程
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: session.artifactDir });
  registerFsTools(reg);

  const goal = buildArbiterGoal({
    requirement, reviewerClaim, developerRebuttal, testEvidence, filesHint,
  });

  const task = await runTask({
    session,
    goal,
    registry: reg,
    config: {
      maxSteps,
      temperature: 0,
      maxOutputTokens: model.maxOutputTokens ?? 4096,
      contextWindow: model.contextWindow ?? 16384,
      timeoutMs: 180000,
      workspace,
      dataDir,
      // role=reviewer：只读角色，产出文本即完成（不要求写入证据）
      role: 'reviewer',
      mode: 'review-only',
    },
    signal,
    onEvent: () => {},
  });

  const raw = typeof task?.result === 'string' ? task.result : '';
  const parsed = parseArbiterAnswer(raw);
  return {
    ok: parsed.valid,
    verdict: parsed.verdict,
    reason: parsed.reason,
    evidence: parsed.evidence,
    raw,
    sessionId: session.id,
    usage: task?.usage ?? null,
    parsed: parsed.valid,
  };
}

/**
 * 把调度 AI 结论映射成账本裁决 kind（供调用方显式确认后使用）。
 * 不由本模块自动结算。
 */
export function verdictToKind(verdict) {
  switch (verdict) {
    case 'reviewer': return 'rev-found-defect';
    case 'developer': return 'rev-false-accusation';
    case 'both-fault': return 'both-fault';
    default: return 'insufficient-evidence';
  }
}
