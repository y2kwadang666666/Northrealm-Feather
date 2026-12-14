/**
 * 调度 AI 独立裁决验证（NRF-WO-062 P06）
 *
 * 【做什么】验证 runArbitration 的真实行为：独立 Session、只读工具、只用客观材料，
 *   以及在各类主张组合下的裁决结果与失败语义。
 * 【为什么存在】接线前 runArbitration 零测试覆盖；独立性若只靠"换模型"判断会误判，
 *   真正决定独立性的是独立 Session、独立上下文与客观工程事实。
 * 【边界】用可控模型验证仲裁协议与隔离；不评价仲裁智力。
 * 【与谁关联】core/arbitration.mjs（runArbitration/parseArbiterAnswer）、
 *   gui/server.mjs（/api/champion/arbitrate）、core/competition.mjs（账本只读）。
 */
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

// ── A01 解析器：合法/非法结论 ──
test('A01: parseArbiterAnswer 只接受四种合法结论，缺 REASON 即无效', () => {
  for (const v of ARBITER_VERDICTS) {
    const p = parseArbiterAnswer(`VERDICT: ${v}\nREASON: r\nEVIDENCE: e`);
    assert.equal(p.valid, true, `${v} 应合法`);
    assert.equal(p.verdict, v);
  }
  assert.equal(parseArbiterAnswer('VERDICT: developer').valid, false, '缺 REASON 无效');
  assert.equal(parseArbiterAnswer('VERDICT: nobody\nREASON: r').valid, false, '未知结论无效');
  assert.equal(parseArbiterAnswer('looks fine to me').valid, false, '无结构无效');
  // 归一化
  assert.equal(parseArbiterAnswer('VERDICT: dev\nREASON: r').verdict, 'developer');
  assert.equal(parseArbiterAnswer('VERDICT: rev\nREASON: r').verdict, 'reviewer');
});

// ── A02 独立 Session：与双方 Session 不同 ──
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
  // 会话目录真实存在且独立
  const sessionDir = path.join(dataDir, 'sessions', r.sessionId);
  assert.ok(fs.existsSync(sessionDir), '独立 Session 必须真实落盘');
});

// ── A03 只读工具：仅 read_file，无探索工具 ──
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

// ── A04 Reviewer 真实缺陷 → 裁 developer 败 ──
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

// ── A05 错误指控 + 有效反驳 → 裁 developer 对 ──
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

// ── A06 证据不足 → insufficient ──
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

// ── A07 模型异常 → 不产生有效裁决 ──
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

// ── A08 格式错误 → 一次纠正后仍无效则 parsed=false ──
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

// ── A09 裁决不写账本（积分只由真实裁决事件改变） ──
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

// ── A10 输入材料标注来源：指控不是事实 ──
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

test('A11【NRF-WO-073 P2】: 裁决结构合法但缺 EVIDENCE → evidenceOk=false（Fail-Closed）', () => {
  const withEvidence = parseArbiterAnswer('VERDICT: reviewer\nREASON: 有真实缺陷\nEVIDENCE: src/app.js:12');
  assert.equal(withEvidence.valid, true);
  assert.equal(withEvidence.evidenceOk, true, '有证据指针应通过');
  const withoutEvidence = parseArbiterAnswer('VERDICT: reviewer\nREASON: 有真实缺陷');
  assert.equal(withoutEvidence.valid, true, '结构仍合法（保持既有语义）');
  assert.equal(withoutEvidence.evidenceOk, false, '缺证据指针必须 Fail-Closed');
  const emptyEvidence = parseArbiterAnswer('VERDICT: reviewer\nREASON: r\nEVIDENCE:   ');
  assert.equal(emptyEvidence.evidenceOk, false, '空证据指针必须 Fail-Closed');
});
