/**
 * 【做什么】调度 AI 独立裁决：当 Developer 不认可 Reviewer 的意见时，由一次性的
 * 独立推理给出工程判断（developer 正确 / reviewer 正确 / 双方均有问题 / 证据不足）。
 * 【为什么存在】P2：争议不能由任何一方自判，也不能只靠关键词猜。
 * 需要一个既不参与开发、也不参与审核、也不参与星星竞争的第三方判断。
 * 【如何实现】
 * - 复用现有 runTask + 独立 Session + 只读工具（不新建 Agent 框架、不建常驻第三 Agent）。
 * - 只给裁决所需的工程材料：用户原始需求、Reviewer 原始意见、Developer 反驳、
 * 相关源码、测试证据。**不给双方星数**，避免比赛排名影响工程判断。
 * - 不继承 Developer 的完整施工历史（避免被施工过程说服）。
 * - 输出必须包含结构化结论行；Harness 做结构校验，无效则保持"待裁决"。
 * - 本模块**不修改账本**：只返回结论，由用户确认后调用 competition.applyVerdict。
 * 【与谁关联】core/loop.mjs runTask、tools/*（只读）、core/competition.mjs（结算）、
 * gui/server.mjs /api/champion/arbitrate。
 * 【不可破坏的约定】
 * - 不传星数、不传比赛排名。
 * - 不自动结算；用户保留最终决定权，可更正调度 AI 的结论。
 * - 结论结构无效时不得强行返回胜负。
 */
import { runTask } from './loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { mergeUsage } from './usage.mjs';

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
    'If a referenced file does not exist, do NOT keep searching for it — decide from the written evidence above and answer insufficient if it cannot settle the dispute.',
    'Do not invent facts. If the evidence is not enough to decide, answer insufficient.',
    '',
    'ANSWER FORMAT — you MUST output exactly three lines, nothing else.',
    'No prose before them, no labels, no markdown header, no bullet list.',
    'Copy the header words VERDICT, REASON, and EVIDENCE into your reply as plain text.',
    'First line: VERDICT: developer | reviewer | both-fault | insufficient',
    'Second line: REASON: one or two sentences, concrete and evidence-based',
    'Third line: EVIDENCE: semi-colon separated concrete pointers (file:line, test result)',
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
  // 【NRF-WO-073 P2 修复】裁决必须"结论与证据关联"：结构合法（valid）之外，
  // 还要求 EVIDENCE 行非空（evidenceOk）。此前只校验 REASON，缺证据指针的输出也能被采纳结算。
  // 保留既有 valid 语义（结构合法 + 结论归一化），新增 evidenceOk 供 runArbitration 做
  // Fail-Closed 判定，不破坏 parseArbiterAnswer 现有调用与测试。
  const evidenceOk = Boolean(em && em[1] && em[1].trim());
  return {
    verdict: valid ? verdict : null,
    reason: rm ? rm[1].trim().replace(/\s+/g, ' ').slice(0, 600) : '',
    evidence: em ? em[1].trim().slice(0, 800) : '',
    valid,
    evidenceOk,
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

  // 只读工具：裁决者只授予 read_file（精确读取指定文件），不授予
  // list_directory / search_files 等探索工具。理由：争议引用的源码路径不存在时，
  // 探索工具会让裁决器把预算耗在反复搜索上（实测 24 步 BUDGET EXHAUSTED），
  // 最终无有效结论。只给 read_file：文件在则能读，不在则直接以书面证据裁决。
  // 与 buildRegistry 白名单模式同构（core/task.mjs），不新建机制。
  const arbiterTools = new Set(['read_file']);
  const full = createToolRegistry({ maxOutputChars: 8000, artifactDir: session.artifactDir });
  registerFsTools(full);
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: session.artifactDir });
  for (const def of full.list()) {
    if (!arbiterTools.has(def.name)) continue;
    reg.register({
      name: def.name, description: def.description,
      parameters: def.parameters, sideEffect: def.sideEffect,
      handler: def.handler,
    });
  }

  const goal = buildArbiterGoal({
    requirement, reviewerClaim, developerRebuttal, testEvidence, filesHint,
  });

  const task = await runTask({
    session,
    goal,
    registry: reg,
    config: {
      maxSteps,
      // 裁决是有限推理，不是施工：禁用动态预算扩展（否则 6→12→24 步耗在找不存在的源码上）
      budgetExtensions: 0,
      maxTaskNudges: 1,
      temperature: 0,
      maxOutputTokens: model.maxOutputTokens ?? 4096,
      contextWindow: model.contextWindow ?? 16384,
      timeoutMs: 180000,
      workspace,
      dataDir,
      // 【NRF-WO-071 P04 修复】仲裁模型若为需认证的云端端点，必须带自己的 apiKey；
      // gateway 从 config.apiKey 取 Bearer。此前仲裁 config 无 apiKey → 云端仲裁无认证。
      apiKey: model.apiKey || '',
      // role=reviewer：只读角色，产出文本即完成（不要求写入证据）
      role: 'reviewer',
      mode: 'review-only',
    },
    signal,
    onEvent: () => {},
  });

  const raw = typeof task?.result === 'string' ? task.result : '';
  const parsed = parseArbiterAnswer(raw);
  // 执行层失败（预算耗尽/取消）不是格式错误，不重试，如实返回待裁决。
  // 只有"有文本但无 VERDICT 结构"才是格式错误，允许一次有限纠正。
  const execFailed = /^\[(BUDGET EXHAUSTED|CANCELLED)/.test(raw);
  if (!parsed.valid && raw.length > 0 && !execFailed) {
    console.log('[arbiter] first attempt invalid, retrying with repair hint');
    const retryGoal = buildArbiterGoal({ requirement, reviewerClaim, developerRebuttal, testEvidence, filesHint })
      + '\n\nREMINDER: your last response was not in the expected format. '
      + 'Output exactly three lines starting with VERDICT:, REASON:, EVIDENCE:. No preamble, no extra prose.';
    const task2 = await runTask({
      session,
      goal: retryGoal,
      registry: reg,
      config: {
        maxSteps: 2,
        budgetExtensions: 0,
        maxTaskNudges: 1,
        temperature: 0,
        maxOutputTokens: model.maxOutputTokens ?? 4096,
        contextWindow: model.contextWindow ?? 16384,
        timeoutMs: 60000,
        workspace,
        dataDir,
        // 【NRF-WO-073 P1 修复】与首次请求保持一致：重试也必须带仲裁模型自己的 apiKey。
        // WO-071 P04 只给首次 config 补了 key，重试遗漏 → 需认证的云端端点格式纠正时
        // 重试无 Bearer 必失败，仲裁拿不到有效裁决。本地模型无感知，故此前未被发现。
        apiKey: model.apiKey || '',
        role: 'reviewer',
        mode: 'review-only',
      },
      signal,
      onEvent: () => {},
    });
    const raw2 = typeof task2?.result === 'string' ? task2.result : '';
    const parsed2 = parseArbiterAnswer(raw2);
    // 【NRF-WO-073 P2】证据缺失不算有效裁决（Fail-Closed），触发重试/保持待裁决。
    if (parsed2.valid && parsed2.evidenceOk) {
      return {
        ok: true,
        verdict: parsed2.verdict,
        reason: parsed2.reason,
        evidence: parsed2.evidence,
        raw: raw2,
        sessionId: session.id,
        // 【NRF-WO-078 P01 修复】累计首次+重试的真实请求，不只取最后一次。
        // WO-077 边界：格式纠正重试成功时只返回 task2.usage，首次请求 Token 被丢弃 →
        // 仲裁成本少计。mergeUsage 逐字段累加（prompt/completion/total/requests），
        // source=measured 只在确有测量时成立；不改变 verdict/结算语义。
        usage: mergeUsage(task?.usage, task2?.usage),
        parsed: true,
      };
    }
  }
  const finalOk = parsed.valid && parsed.evidenceOk; // 【NRF-WO-073 P2】无证据指针 → 不作为有效裁决
  return {
    ok: finalOk,
    verdict: parsed.verdict,
    reason: parsed.reason,
    evidence: parsed.evidence,
    raw,
    sessionId: session.id,
    usage: task?.usage ?? null,
    parsed: finalOk,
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
