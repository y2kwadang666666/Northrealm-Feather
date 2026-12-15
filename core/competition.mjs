// AI Champion competition: multiple models solve the same task; an arbitrator picks the best result.
import fs from 'node:fs';
import path from 'node:path';

export const VERDICT_RULES = Object.freeze({
  'rev-found-defect': { dev: -1, rev: +1 },
  'rev-false-accusation': { dev: +1, rev: -1 },
  'dev-delivered-clean': { dev: +1, rev: -1 },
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

export function setCompetitionArbModel({ dataDir, competitionId, arbModel }) {
  const comp = loadCompetition({ dataDir, competitionId });
  comp.arbModel = String(arbModel || '');
  writeAtomic(fileOf(dataDir, competitionId), comp);
  return comp;
}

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

export function applyVerdict({
  dataDir, competitionId, kind, verdictId, reason = '', source = 'user',
  taskId = '', defectId = '', corrects = '',
}) {
  const rule = VERDICT_RULES[kind];
  if (!rule) throw new Error(`applyVerdict: unknown kind "${kind}"`);
  if (!verdictId) throw new Error('applyVerdict: verdictId required (idempotency key)');

  const comp = loadCompetition({ dataDir, competitionId });

  if (comp.verdicts.some((v) => v.verdictId === verdictId)) {
    return { applied: false, duplicate: true, dev: comp.dev.stars, rev: comp.rev.stars };
  }
  if (corrects && !comp.verdicts.some((v) => v.verdictId === corrects)) {
    throw new Error(`applyVerdict: corrects target not found "${corrects}"`);
  }

  const cap = comp.initialStars * 2;
  const before = { dev: comp.dev.stars, rev: comp.rev.stars };
  let dDev = rule.dev;
  let dRev = rule.rev;
  if (dDev < 0) dDev = (-Math.min(-dDev, comp.dev.stars)) || 0;
  if (dDev > 0) dDev = Math.min(dDev, cap - comp.dev.stars);
  if (dRev < 0) dRev = (-Math.min(-dRev, comp.rev.stars)) || 0;
  if (dRev > 0) dRev = Math.min(dRev, cap - comp.rev.stars);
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

export function isValidCorrection(originalKind, correctionKind) {
  const original = VERDICT_RULES[originalKind];
  const correction = VERDICT_RULES[correctionKind];
  if (!original || !correction) return false;
  return correction.dev === -original.dev && correction.rev === -original.rev;
}

export function correctVerdict({
  dataDir, competitionId, originalVerdictId, kind, reason = '', source = 'user', taskId = '',
}) {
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

export function competitionFeedback(comp, { role = 'developer' } = {}) {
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
