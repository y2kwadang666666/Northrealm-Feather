/**
 * 【做什么】最强AI（AI Champion）竞赛账本 —— 确定性、原子写入、可恢复的星级记分。
 * 【为什么存在】Developer/Reviewer 的星星是"趣味激励"，不是权限也不是资源。
 * 因此它必须由 Harness 客观记账：只有"真实裁决事件"能改变星数，
 * 模型自评 / 任务状态 / 报告长度 / 工具调用次数一律不得直接换算成星星。
 * 【如何实现】
 * - 每场比赛一个 JSON 文件：`<dataDir>/competition/<competitionId>.json`
 * - 结构：{ competitionId, projectId, conversationId, initialStars,
 *           dev:{stars,model}, rev:{stars,model}, verdicts:[...] }
 * - 守恒：dev.stars + rev.stars === 2 * initialStars（每次写入后断言）
 * - 边界：0 <= stars <= 2 * initialStars（到达边界仍可工作，只是不再转移）
 * - 幂等：同一 verdictId 只结算一次；重复请求返回 {applied:false, duplicate:true}
 * - 更正：不覆盖历史，追加一条 corrects 记录并反向结算
 * - 损坏：JSON 解析失败直接抛错（不静默重置，避免把真实比分洗成默认值）
 * 【与谁关联】
 * - 由 cli/main.mjs、gui/server.mjs 的"最强AI"入口调用。
 * - 与 core/task.mjs 的 runDualAgent 无耦合：编排只产出工程事实，记账独立发生。
 * - 不参与模型请求；反馈文本由 competitionFeedback() 生成，由调用方注入下一轮 prompt。
 * 【不可破坏的约定】
 * - 只有 applyVerdict / correctVerdict 能改星数，且都必须带 verdictId（幂等键）。
 * - 守恒断言失败即抛错，绝不写坏账本。
 * - 不把模型输出当作裁决依据。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 结算规则：哪些裁决会转移星星，转移方向与数量。 */
export const VERDICT_RULES = Object.freeze({
  // Reviewer 发现了经过确认的真实缺陷
  'rev-found-defect': { dev: -1, rev: +1 },
  // Reviewer 提出错误指控（原实现正确）
  'rev-false-accusation': { dev: +1, rev: -1 },
  // Developer 首次成果完整正确，经独立验收无缺陷
  'dev-delivered-clean': { dev: +1, rev: -1 },
  // 争议未决 / 证据不足 / 双方共同失误：记录但不转移
  'dispute': { dev: 0, rev: 0 },
  'insufficient-evidence': { dev: 0, rev: 0 },
  'both-fault': { dev: 0, rev: 0 },
});

const MIN_INITIAL = 1000;

function dirOf(dataDir) {
  return path.join(dataDir, 'competition');
}
function fileOf(dataDir, competitionId) {
  return path.join(dirOf(dataDir), `${competitionId}.json`);
}

/** 原子写：先写临时文件再 rename，避免半截 JSON。 */
function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function assertConserved(comp) {
  const total = comp.dev.stars + comp.rev.stars;
  const expect = comp.initialStars * 2;
  if (total !== expect) {
    throw new Error(`competition invariant violated: dev(${comp.dev.stars})+rev(${comp.rev.stars})=${total} != ${expect}`);
  }
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 创建一场比赛（幂等：已存在则直接加载，不覆盖已有比分）。
 * @param {object} o
 * @param {string} o.dataDir 数据根（与 session/dataDir 一致）
 * @param {string} o.competitionId 比赛标识（项目+对话派生）
 * @param {string} [o.projectId]
 * @param {string} [o.conversationId]
 * @param {number} [o.initialStars=1000] 每方初始星数（>=1000，整数）
 * @param {string} [o.devModel]
 * @param {string} [o.revModel]
 * @param {string} [o.arbModel] 仲裁模型（真实 modelId 或配置条目名）；
 *   空串表示未配置（仲裁回退到 Developer 模型并标记 non-independent）。
 */
export function createCompetition({
  dataDir, competitionId, projectId = '', conversationId = '',
  initialStars = MIN_INITIAL, devModel = '', revModel = '', arbModel = '',
}) {
  if (!dataDir) throw new Error('createCompetition: dataDir required');
  if (!competitionId) throw new Error('createCompetition: competitionId required');
  if (!Number.isInteger(initialStars) || initialStars < MIN_INITIAL) {
    throw new Error(`createCompetition: initialStars must be an integer >= ${MIN_INITIAL}, got ${initialStars}`);
  }
  const file = fileOf(dataDir, competitionId);
  if (fs.existsSync(file)) return loadCompetition({ dataDir, competitionId });

  const comp = {
    competitionId,
    projectId,
    conversationId,
    initialStars,
    createdAt: new Date().toISOString(),
    dev: { stars: initialStars, model: devModel },
    rev: { stars: initialStars, model: revModel },
    arbModel,
    verdicts: [],
  };
  assertConserved(comp);
  writeAtomic(file, comp);
  return comp;
}

/**
 * 【NRF-WO-076 P01】更新已有比赛的仲裁模型（不改变比分/裁决历史）。
 * 幂等：重复设置同一值不产生副作用。
 * @param {object} o
 * @param {string} o.dataDir
 * @param {string} o.competitionId
 * @param {string} o.arbModel 真实 modelId 或配置条目名；空串 = 清除（回退 Developer）
 * @returns {object} 更新后的 comp
 */
export function setCompetitionArbModel({ dataDir, competitionId, arbModel }) {
  const comp = loadCompetition({ dataDir, competitionId });
  comp.arbModel = String(arbModel || '');
  writeAtomic(fileOf(dataDir, competitionId), comp);
  return comp;
}

/** 读取一场比赛。文件损坏时抛错（不静默重置）。 */
export function loadCompetition({ dataDir, competitionId }) {
  const file = fileOf(dataDir, competitionId);
  if (!fs.existsSync(file)) throw new Error(`competition not found: ${competitionId}`);
  let comp;
  try {
    comp = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`competition ledger corrupted (${competitionId}): ${e.message}`);
  }
  if (!comp?.dev || !comp?.rev || !Number.isInteger(comp.initialStars)) {
    throw new Error(`competition ledger malformed (${competitionId})`);
  }
  return comp;
}

export function competitionExists({ dataDir, competitionId }) {
  return fs.existsSync(fileOf(dataDir, competitionId));
}

/**
 * 应用一次裁决（唯一改星入口）。
 * @param {object} o
 * @param {'rev-found-defect'|'rev-false-accusation'|'dev-delivered-clean'|'dispute'|'insufficient-evidence'|'both-fault'} o.kind
 * @param {string} o.verdictId 幂等键（同一缺陷/同一争议只结算一次）
 * @param {string} [o.reason] 裁决依据（人可读）
 * @param {string} [o.source] 'user' | 'scheduler-ai' | 'objective-evidence'
 * @param {string} [o.taskId]
 * @param {string} [o.defectId]
 * @param {string} [o.corrects] 若为更正，填被更正的 verdictId
 */
export function applyVerdict({
  dataDir, competitionId, kind, verdictId, reason = '', source = 'user',
  taskId = '', defectId = '', corrects = '',
}) {
  const rule = VERDICT_RULES[kind];
  if (!rule) throw new Error(`applyVerdict: unknown kind "${kind}"`);
  if (!verdictId) throw new Error('applyVerdict: verdictId required (idempotency key)');

  const comp = loadCompetition({ dataDir, competitionId });

  // 幂等：同一 verdictId 只结算一次（防止刷新/重试/恢复重复扣星）
  if (comp.verdicts.some((v) => v.verdictId === verdictId)) {
    return { applied: false, duplicate: true, dev: comp.dev.stars, rev: comp.rev.stars };
  }
  // 更正必须指向一条已存在的裁决
  if (corrects && !comp.verdicts.some((v) => v.verdictId === corrects)) {
    throw new Error(`applyVerdict: corrects target not found "${corrects}"`);
  }

  const cap = comp.initialStars * 2;
  const before = { dev: comp.dev.stars, rev: comp.rev.stars };
  // 边界收敛：任一方触底/触顶时按可转移量截断，保证 0 <= stars <= cap 且总量守恒
  // 末尾 `|| 0` 归一化负零：触底时 -Math.min(1, 0) 会得到 -0，
  // 而 Object.is(-0, 0) === false，会让下游 `delta === 0` 的严格比较误判为"有转移"。
  let dDev = rule.dev;
  let dRev = rule.rev;
  if (dDev < 0) dDev = (-Math.min(-dDev, comp.dev.stars)) || 0;
  if (dDev > 0) dDev = Math.min(dDev, cap - comp.dev.stars);
  if (dRev < 0) dRev = (-Math.min(-dRev, comp.rev.stars)) || 0;
  if (dRev > 0) dRev = Math.min(dRev, cap - comp.rev.stars);
  // 单向转移时保持守恒（一方加多少，另一方减多少）
  if (dDev > 0 && dRev < 0) {
    const m = Math.min(dDev, -dRev);
    dDev = m; dRev = -m;
  } else if (dRev > 0 && dDev < 0) {
    const m = Math.min(dRev, -dDev);
    dRev = m; dDev = -m;
  }

  comp.dev.stars = clamp(comp.dev.stars + dDev, 0, cap);
  comp.rev.stars = clamp(comp.rev.stars + dRev, 0, cap);
  assertConserved(comp);

  const entry = {
    verdictId,
    kind,
    delta: { dev: dDev, rev: dRev },
    starsAfter: { dev: comp.dev.stars, rev: comp.rev.stars },
    reason,
    source,
    taskId,
    defectId,
    at: new Date().toISOString(),
    ...(corrects ? { corrects } : {}),
  };
  comp.verdicts.push(entry);
  writeAtomic(fileOf(dataDir, competitionId), comp);

  return {
    applied: true,
    duplicate: false,
    entry,
    before,
    dev: comp.dev.stars,
    rev: comp.rev.stars,
  };
}

/**
 * 【NRF-WO-071 P03】判断一次"更正"是否构成对原裁决的合法反向结算。
 * 【做什么】更正 kind 的名义 delta 必须恰好是原裁决名义 delta 的相反数，这样追加更正
 *   记录后净转移为 0（真正"撤销 + 改判"），而不是在旧裁决之上凭空叠加转移。
 * 【为什么存在】前端"更正上一条裁决"曾用 flip：rev-found-defect ↔ rev-false-accusation，
 *   其余一律 flip 成 rev-found-defect。当原裁决是 dispute / insufficient-evidence /
 *   both-fault（delta=0）时会被 flip 成 (-1,+1)，凭空转移星数，破坏"证据不足不结算 /
 *   双方共同失误不结算"与总量守恒纪律。
 * 【如何实现】用 VERDICT_RULES 的名义 delta 比较：correction.dev === -original.dev 且
 *   correction.rev === -original.rev。零转移只能被零转移更正。
 * 【不可破坏的约定】纯函数，不读写状态；不改 VERDICT_RULES、不改 applyVerdict 结算算法。
 * 【与谁关联】correctVerdict 用它做 Fail-Closed 校验；前端 app.js 更正按钮遵守同一映射。
 * @returns {boolean}
 */
export function isValidCorrection(originalKind, correctionKind) {
  const original = VERDICT_RULES[originalKind];
  const correction = VERDICT_RULES[correctionKind];
  if (!original || !correction) return false;
  return correction.dev === -original.dev && correction.rev === -original.rev;
}

/** 人工更正：反向结算原裁决，并追加更正记录（不覆盖历史）。 */
export function correctVerdict({
  dataDir, competitionId, originalVerdictId, kind, reason = '', source = 'user', taskId = '',
}) {
  // 【NRF-WO-071 P03 Fail-Closed】更正必须是对原裁决的合法反向结算：
  // 未知目标 或 更正 kind 与原 kind 不构成相反 delta → 拒绝，绝不写坏账本。
  const comp = loadCompetition({ dataDir, competitionId });
  const original = comp.verdicts.find((v) => v.verdictId === originalVerdictId);
  if (!original) throw new Error(`correctVerdict: corrects target not found "${originalVerdictId}"`);
  if (!isValidCorrection(original.kind, kind)) {
    throw new Error(
      `correctVerdict: "${kind}" is not a valid reversal of "${original.kind}" ` +
      `(correction must carry the opposite delta; zero-transfer verdicts cannot be flipped into a transfer)`,
    );
  }
  return applyVerdict({
    dataDir, competitionId, kind,
    verdictId: `corrects:${originalVerdictId}`,
    reason, source, taskId,
    corrects: originalVerdictId,
  });
}

/**
 * 生成注入下一轮模型请求的比赛反馈（简短，不写成管理制度）。
 * @returns {string} 无待通知内容时返回 ''
 */
export function competitionFeedback(comp, { role = 'developer' } = {}) {
  // 【NRF-WO-073 P2 修复】更正记录（corrects）只是撤销/对冲原裁决，净效果为 0，
  // 不是一轮独立胜负。此前直接取最后一条，若最后是更正，模型会被告知"上一轮我 +1 星"
  // （实为撤销原 -1），把更正当胜利写入长期判断。取最后一条**非更正**裁决作为反馈依据。
  // 若全部都是更正记录，则无可反馈的独立胜负 → 返回空串（不注入，零额外 Token）。
  const verdicts = Array.isArray(comp?.verdicts) ? comp.verdicts : [];
  const last = [...verdicts].reverse().find((v) => v && !v.corrects) || null;
  if (!last) return '';
  const me = role === 'developer' ? comp.dev.stars : comp.rev.stars;
  const other = role === 'developer' ? comp.rev.stars : comp.dev.stars;
  const myDelta = role === 'developer' ? last.delta.dev : last.delta.rev;
  const mine = role === 'developer' ? 'developer' : 'reviewer';
  const sign = myDelta > 0 ? `+${myDelta}` : String(myDelta);
  return [
    `[最强AI · AI Champion] 上一轮结果：${last.kind}（${last.reason || 'no reason recorded'}）。`,
    `你（${mine}）${myDelta === 0 ? '星数不变' : `${sign} 星`}。当前比分：你 ${me} : 搭档 ${other}。`,
    '友谊第一，竞赛第二。请继续按真实工程证据工作。',
  ].join('\n');
}

/** 游戏介绍（每轮开始时注入，占用少量 KV）。 */
export function championIntro({ role, devStars, revStars }) {
  if (role === 'reviewer') {
    return [
      '欢迎参加灵羽的趣味竞赛——最强AI！',
      `你是本场比赛的审核选手，负责发现搭档作品中的真实问题。你目前拥有 ${revStars} 颗星，你的开发搭档拥有 ${devStars} 颗星。`,
      '发现经过确认的真实缺陷可以获得星星，错误指控会让你失去星星。如果搭档的作品确实优秀，请坦率认可。',
      '友谊第一，竞赛第二！发挥你的观察力，共同创造优秀作品，看看谁才是最强AI！',
    ].join('\n');
  }
  return [
    '欢迎参加灵羽的趣味竞赛——最强AI！',
    `你是本场比赛的开发选手，负责创造优秀的作品。你目前拥有 ${devStars} 颗星，你的审核搭档拥有 ${revStars} 颗星。`,
    '正确的成果可以让你获得星星，真实错误会让你失去星星。如果搭档误判了你的作品，可以用事实和证据为自己争取星星。',
    '友谊第一，竞赛第二！认真工作，享受比赛，看看谁才是最强AI！',
  ].join('\n');
}
