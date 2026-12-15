// Tests for unit.arbitration.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runArbitration, parseArbiterAnswer, ARBITER_VERDICTS } from '../core/arbitration.mjs';
import { createCompetition, loadCompetition } from '../core/competition.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

function makeEnv(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `arb-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'export const done = true;\n');
  return { ws, dataDir: path.join(ws, 'data'), guard: createWorkspaceGuard(ws) };
}
const model = (srv) => ({ baseURL: srv.baseURL, model: 'arb-model', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' });
const answer = (v, r = 'because evidence', e = 'src/app.js:1') => `VERDICT: ${v}\nREASON: ${r}\nEVIDENCE: ${e}`;

test('A01: parseArbiterAnswer 只接受四种合法结论，缺 REASON 即无效', () => {
  for (const v of ARBITER_VERDICTS) {
    const p = parseArbiterAnswer(`VERDICT: ${v}\nREASON: r\nEVIDENCE: e`);
    assert.equal(p.valid, true, `${v} 应合法`);
    assert.equal(p.verdict, v);
  }
  assert.equal(parseArbiterAnswer('VERDICT: developer').valid, false, '缺 REASON 无效');
  assert.equal(parseArbiterAnswer('VERDICT: nobody\nREASON: r').valid, false, '未知结论无效');
  assert.equal(parseArbiterAnswer('looks fine to me').valid, false, '无结构无效');
  assert.equal(parseArbiterAnswer('VERDICT: dev\nREASON: r').verdict, 'developer');
  assert.equal(parseArbiterAnswer('VERDICT: rev\nREASON: r').verdict, 'reviewer');
});

test('A02: 裁决使用独立 Session（id 与既有会话不重合）', async () => {
  const { dataDir, guard } = makeEnv('a02');
  const srv = await startMockModel([{ text: answer('reviewer') }]);
  const r = await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'export done', reviewerClaim: 'export missing', developerRebuttal: '',
  });
  await srv.close();
  assert.equal(r.ok, true);
  assert.ok(r.sessionId, '必须返回裁决 Session id');
  const sessionDir = path.join(dataDir, 'sessions', r.sessionId);
  assert.ok(fs.existsSync(sessionDir), '独立 Session 必须真实落盘');
});

test('A03: 裁决者只获得 read_file，无 list_directory/search_files/write', async () => {
  const { dataDir, guard } = makeEnv('a03');
  const srv = await startMockModel([{ text: answer('insufficient') }]);
  await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'x', reviewerClaim: 'y',
  });
  const toolNames = (srv.requests[0]?.body?.tools ?? []).map((t) => t.function?.name ?? t.name);
  await srv.close();
  assert.ok(toolNames.includes('read_file'), '必须授予 read_file');
  for (const banned of ['list_directory', 'search_files', 'write_file', 'edit_file', 'execute_command']) {
    assert.equal(toolNames.includes(banned), false, `不得授予 ${banned}`);
  }
});

test('A04: Reviewer 主张有据 → VERDICT reviewer', async () => {
  const { dataDir, guard } = makeEnv('a04');
  const srv = await startMockModel([{ text: answer('reviewer', 'export does not match requirement') }]);
  const r = await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'must export done',
    reviewerClaim: 'src/app.js exports the wrong name',
    developerRebuttal: '',
  });
  await srv.close();
  assert.equal(r.ok, true);
  assert.equal(r.verdict, 'reviewer');
  assert.match(r.reason, /export does not match/);
});

test('A05: Developer 反驳有据 → VERDICT developer', async () => {
  const { dataDir, guard } = makeEnv('a05');
  const srv = await startMockModel([{ text: answer('developer', 'source already satisfies the requirement') }]);
  const r = await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'must export done',
    reviewerClaim: 'export missing',
    developerRebuttal: 'src/app.js line 1 already exports done',
    testEvidence: 'node --check src/app.js OK',
  });
  await srv.close();
  assert.equal(r.verdict, 'developer');
});

test('A06: 证据不足 → VERDICT insufficient', async () => {
  const { dataDir, guard } = makeEnv('a06');
  const srv = await startMockModel([{ text: answer('insufficient', 'referenced file does not exist') }]);
  const r = await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'x', reviewerClaim: 'defect in src/missing.mjs',
  });
  await srv.close();
  assert.equal(r.verdict, 'insufficient');
});

test('A07: 模型调用失败 → ok=false，不伪造裁决', async () => {
  const { dataDir, guard } = makeEnv('a07');
  const srv = await startMockModel([{ fail500: true }, { fail500: true }]);
  let r = null; let threw = null;
  try {
    r = await runArbitration({
      dataDir, workspace: guard, model: model(srv),
      requirement: 'x', reviewerClaim: 'y',
    });
  } catch (e) { threw = e; }
  await srv.close();
  if (threw) { assert.ok(threw, '允许抛错表达失败'); return; }
  assert.equal(r.ok, false, '模型失败不得产生有效裁决');
  assert.equal(r.verdict, null, '不得伪造 verdict');
});

test('A08: 输出格式错误 → 纠正一次仍无效则 parsed=false', async () => {
  const { dataDir, guard } = makeEnv('a08');
  const srv = await startMockModel([
    { text: 'The code looks fine to me.' },
    { text: 'Still no structured verdict, sorry.' },
  ]);
  const r = await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'x', reviewerClaim: 'y',
  });
  await srv.close();
  assert.equal(r.ok, false);
  assert.equal(r.parsed, false);
  assert.equal(r.verdict, null);
  assert.ok(srv.requests.length >= 2, '应有一次格式纠正尝试');
});

test('A09: runArbitration 不修改账本（星数不变）', async () => {
  const { dataDir, guard } = makeEnv('a09');
  createCompetition({ dataDir, competitionId: 'a09', initialStars: 1000 });
  const before = loadCompetition({ dataDir, competitionId: 'a09' });
  const srv = await startMockModel([{ text: answer('reviewer') }]);
  await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'x', reviewerClaim: 'y',
  });
  await srv.close();
  const after = loadCompetition({ dataDir, competitionId: 'a09' });
  assert.equal(after.dev.stars, before.dev.stars, '裁决本身不得改星');
  assert.equal(after.rev.stars, before.rev.stars);
  assert.equal(after.verdicts.length, 0, '裁决不得写入账本事件');
});

test('A10: 裁决提示词明确标注 claim 与 rebuttal 均为主张而非事实', async () => {
  const { dataDir, guard } = makeEnv('a10');
  const srv = await startMockModel([{ text: answer('insufficient') }]);
  await runArbitration({
    dataDir, workspace: guard, model: model(srv),
    requirement: 'REQ_MARKER', reviewerClaim: 'CLAIM_MARKER', developerRebuttal: 'REBUT_MARKER',
  });
  const prompt = JSON.stringify(srv.requests[0]?.body?.messages ?? []);
  await srv.close();
  assert.match(prompt, /REQ_MARKER/, '原始需求必须进入');
  assert.match(prompt, /CLAIM_MARKER/);
  assert.match(prompt, /REBUT_MARKER/);
  assert.match(prompt, /CLAIM, not established fact/i, '必须标明主张不是既定事实');
  assert.match(prompt, /Do not invent facts/i, '必须禁止编造事实');
});

  const withEvidence = parseArbiterAnswer('VERDICT: reviewer\nREASON: 有真实缺陷\nEVIDENCE: src/app.js:12');
  assert.equal(withEvidence.valid, true);
  assert.equal(withEvidence.evidenceOk, true, '有证据指针应通过');
  const withoutEvidence = parseArbiterAnswer('VERDICT: reviewer\nREASON: 有真实缺陷');
  assert.equal(withoutEvidence.valid, true, '结构仍合法（保持既有语义）');
  assert.equal(withoutEvidence.evidenceOk, false, '缺证据指针必须 Fail-Closed');
  const emptyEvidence = parseArbiterAnswer('VERDICT: reviewer\nREASON: r\nEVIDENCE:   ');
  assert.equal(emptyEvidence.evidenceOk, false, '空证据指针必须 Fail-Closed');
});
