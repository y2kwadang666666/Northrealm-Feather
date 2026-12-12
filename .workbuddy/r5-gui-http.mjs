/**
 * R5-P10 — 最强AI GUI 接口真实 HTTP 验收（T18/T19）
 * 直接对运行中的 GUI 服务发真实 HTTP 请求，不测函数。
 */
const BASE = process.env.R5_BASE || 'http://127.0.0.1:3111';
const CID = process.env.R5_CID || `http-verify-${Date.now()}`;

const req = async (method, p, body) => {
  const r = await fetch(BASE + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let j = null;
  try { j = await r.json(); } catch { /* non-json */ }
  return { status: r.status, body: j };
};

const out = [];
const check = (id, name, cond, detail = '') => {
  out.push({ id, name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? '  — ' + detail : ''}`);
};

// 0) 清场：确保不存在（用随机 id 自然满足）
const g0 = await req('GET', `/api/champion?competitionId=${CID}`);
check('T18a', 'GET /api/champion 对未创建比赛返回 exists:false', g0.status === 200 && g0.body?.exists === false, `status=${g0.status} exists=${g0.body?.exists}`);

// 1) 创建比赛
const c1 = await req('POST', '/api/champion/create', {
  competitionId: CID, projectId: 'feather', conversationId: 'conv-http',
  initialStars: 1000, devModel: 'SparkLLM/Spark-X2.6-4B:q8_0', revModel: 'SparkLLM/Spark-X2.6-1.7B:q8_0',
});
check('T18b', '创建比赛 1000/1000',
  c1.status === 200 && c1.body?.dev?.stars === 1000 && c1.body?.rev?.stars === 1000,
  `dev=${c1.body?.dev?.stars} rev=${c1.body?.rev?.stars}`);

// 2) 初始值 < 1000 被拒
const bad = await req('POST', '/api/champion/create', { competitionId: CID + '-bad', initialStars: 999 });
check('T18c', '拒绝初始值 <1000',
  bad.status === 400 && bad.body?.error === 'create_failed', `status=${bad.status} err=${bad.body?.error}`);

// 3) 读取比赛
const g1 = await req('GET', `/api/champion?competitionId=${CID}`);
check('T19a', 'GET 返回比分与规则表',
  g1.status === 200 && g1.body?.exists === true && g1.body?.dev?.stars === 1000 && !!g1.body?.rules?.['rev-found-defect'],
  `exists=${g1.body?.exists} dev=${g1.body?.dev?.stars}`);

// 4) 人工裁决：Reviewer 正确（发现真实缺陷）
const v1 = await req('POST', '/api/champion/verdict', {
  competitionId: CID, kind: 'rev-found-defect', verdictId: 'HTTP-D1',
  reason: 'boundary >= missing, verified by test', source: 'objective-evidence', taskId: 'task-demo',
});
check('T19b', '人工裁决 Reviewer 正确 → 999/1001',
  v1.status === 200 && v1.body?.applied === true && v1.body?.dev === 999 && v1.body?.rev === 1001,
  `dev=${v1.body?.dev} rev=${v1.body?.rev}`);

// 5) 重复裁决（刷新/重试）不重复扣星
const v2 = await req('POST', '/api/champion/verdict', {
  competitionId: CID, kind: 'rev-found-defect', verdictId: 'HTTP-D1', reason: 'retry',
});
check('T19c', '重复裁决不重复结算（幂等）',
  v2.status === 200 && v2.body?.applied === false && v2.body?.duplicate === true && v2.body?.dev === 999,
  `applied=${v2.body?.applied} dup=${v2.body?.duplicate} dev=${v2.body?.dev}`);

// 6) 人工更正
const v3 = await req('POST', '/api/champion/verdict', {
  competitionId: CID, corrects: 'HTTP-D1', kind: 'rev-false-accusation',
  reason: 'user: original implementation was correct', source: 'user',
});
check('T19d', '人工更正后恢复 1000/1000',
  v3.status === 200 && v3.body?.applied === true && v3.body?.dev === 1000 && v3.body?.rev === 1000,
  `dev=${v3.body?.dev} rev=${v3.body?.rev}`);

// 7) 争议不结算
const v4 = await req('POST', '/api/champion/verdict', {
  competitionId: CID, kind: 'dispute', verdictId: 'HTTP-DSP', reason: 'pending user decision',
});
check('T19e', '争议裁决不改变星数',
  v4.status === 200 && v4.body?.applied === true && v4.body?.dev === 1000 && v4.body?.rev === 1000,
  `dev=${v4.body?.dev} rev=${v4.body?.rev}`);

// 8) 刷新后一致（再次 GET）
const g2 = await req('GET', `/api/champion?competitionId=${CID}`);
check('T19f', '刷新后比分与历史一致',
  g2.status === 200 && g2.body?.dev?.stars === 1000 && g2.body?.rev?.stars === 1000 && g2.body?.verdicts?.length === 3,
  `dev=${g2.body?.dev?.stars} verdicts=${g2.body?.verdicts?.length}`);

// 9) 双 Agent SSE 端点存在且能启动（不发真实任务，只验证参数校验）
const d0 = await req('POST', '/api/dual-agent', {});
check('T18d', '/api/dual-agent 缺 goal 时返回 400',
  d0.status === 400 && d0.body?.error === 'goal required', `status=${d0.status}`);

const pass = out.filter((x) => x.pass).length;
console.log(`\n=== ${pass}/${out.length} PASS ===`);
if (pass !== out.length) process.exitCode = 1;
