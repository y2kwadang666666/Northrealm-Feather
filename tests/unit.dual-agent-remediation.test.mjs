/**
 * NRF-WO-064 双 Agent 授权整改 + 空壳 PASS 最小生产治理 确定性测试
 *
 * 【做什么】用可控模型响应（startMockModel）驱动**真实生产路径**验证：
 *   - R01 Reviewer 授权整改：remediateExecutor='reviewer' 时，FINDINGS 后整改轮由
 *     Reviewer 自己的模型执行（角色转换），使用全量施工工具，整改报告标注 builder verification。
 *   - R02 默认行为不变：remediateExecutor 缺省时整改轮仍由 Developer 执行（行为与旧版一致）。
 *   - R03 空壳 PASS 降级：结构合法但审核证据完全缺失的 PASS 被降级 INCONCLUSIVE（不自动重审/加请求）。
 *   - R04 有据 PASS 保留：checks/evidence/报告正文有实质依据的 PASS 不被机械拒绝。
 *   - R05 角色模型组合：Dev/Rev 用同一端点但不同 modelId，整改轮用 Reviewer 模型（验证
 *     remediateExecutor 路径下模型身份正确到达真实请求）。
 * 【为什么存在】P02 是本工作令核心开发任务（Reviewer 授权整改），必须走真实 runDualAgent
 *   路径验证角色转换（不是只测函数）；P05 空壳 PASS 是 WO-063 发现的确定性产品缺陷，
 *   本轮完成最小生产治理。
 * 【与谁关联】tests/helpers/mock-model-server.mjs、core/task.mjs（runDualAgent/classifyPassEvidence）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent, classifyPassEvidence } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

function makeWs(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `dual-rem-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return ws;
}
const findingsVerdict = (id, reason) =>
  `{"verdict":"FINDINGS","findings":[{"id":"${id}","severity":"medium","file":"src/app.js",` +
  `"reason":"${reason}","evidence":"line 1","fix":"fix it"}],"checks":["syntax"]}`;
const model = (srv, id, ctx = 16384) => ({ baseURL: srv.baseURL, model: id, contextWindow: ctx, maxOutputTokens: 4096, provider: 'ollama' });
const baseCfg = (ws) => ({ workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 });

test('R01: Reviewer 授权整改——角色转换用 Reviewer 模型，报告标注 builder verification', async () => {
  const ws = makeWs('r01');
  const rev = 'F1 found: wrong export.\n' + findingsVerdict('F1', 'wrong export');
  const srv = await startMockModel([
    // Dev 首轮：写文件（用错值）+ 报告
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV first report: implemented.' },
    // Reviewer 独立审核：FINDINGS
    { text: rev },
    // Reviewer 授权整改轮（角色转换）：用 Reviewer 模型修 + 整改报告
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }] },
    { text: 'REMEDIATION-REPORT: F1 FIXED. Changed wrong→done. files_changed: src/app.js' },
  ]);
  const cfg = baseCfg(ws);
  try {
    const events = [];
    const r = await runDualAgent({
      devGoal: 'implement app.js to export done', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev-model') },
      revConfig: { ...cfg, model: model(srv, 'rev-model') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
      remediateExecutor: 'reviewer',
      onEvent: (e) => events.push(e),
    });
    // 1. 整改轮确实启动
    assert.ok(r.devSecond, 'FINDINGS + remediateExecutor=reviewer 应启动整改轮');
    // 2. 整改执行者标记为 reviewer
    assert.equal(r.remediationExecutor, 'reviewer');
    assert.equal(r.devSecond._remediationExecutor, 'reviewer');
    // 3. 角色转换事件发出
    assert.ok(events.some((e) => e.type === 'dual-agent:remediation-takeover'), '应发出 remediation-takeover 事件');
    // 4. 整改报告标注 builder verification
    assert.match(r.finalReport, /builder verification/i, '整改报告应标注 builder verification');
    assert.match(r.finalReport, /Reviewer remediation/i, 'P2 标题应标注 Reviewer remediation');
    // 5. 源码确实被修改
    assert.match(fs.readFileSync(path.join(ws, 'src', 'app.js'), 'utf8'), /done/);
    // 6. 原始审核报告（P3）完整保留
    assert.match(r.finalReport, /Reviewer original audit/);
    // 7. 审核证据：整改轮请求应携带审核 findings
    const remediationReq = srv.requests.find((q) => JSON.stringify(q.body.messages || []).includes('wrong export'));
    assert.ok(remediationReq, '整改轮请求必须携带 Reviewer 的 findings');
  } finally { await srv.close(); }
});

test('R02: 默认行为不变——remediateExecutor 缺省时整改由 Developer 执行', async () => {
  const ws = makeWs('r02');
  const rev = 'F1 found.\n' + findingsVerdict('F1', 'wrong export');
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV first.' },
    { text: rev },
    // Developer 整改（默认）
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }] },
    { text: 'CORRECTION REPORT: F1 ACCEPT' },
  ]);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev-model') },
      revConfig: { ...cfg, model: model(srv, 'rev-model') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
      // 不传 remediateExecutor → 默认 'developer'
    });
    assert.equal(r.remediationExecutor, 'developer');
    assert.equal(r.devSecond._remediationExecutor, 'developer');
    // P2 标题是 Developer correction（不是 Reviewer remediation）
    assert.match(r.finalReport, /Developer correction/);
    assert.doesNotMatch(r.finalReport, /Reviewer remediation/);
    assert.doesNotMatch(r.finalReport, /builder verification/i);
  } finally { await srv.close(); }
});

test('R03: 空壳 PASS 降级 INCONCLUSIVE——审核证据完全缺失', async () => {
  const ws = makeWs('r03');
  // Reviewer 输出结构合法的 PASS，但 checks/evidence 全空、正文无实质、未调用只读工具
  const emptyPass = 'All good.\n{"verdict":"PASS","findings":[],"checks":[],"evidence":[]}';
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV report: clean.' },
    { text: emptyPass }, // 空壳 PASS
  ]);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev-model') },
      revConfig: { ...cfg, model: model(srv, 'rev-model') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    // 空壳 PASS 被降级为 INCONCLUSIVE（不自动 PASS、不自动重审）
    assert.equal(r.verdict, 'INCONCLUSIVE', '空壳 PASS 应降级 INCONCLUSIVE');
    assert.equal(r.emptyShellPass, true);
    assert.equal(r._diag.emptyShellPass, true);
    // 不自动启动第二轮（INCONCLUSIVE 无整改）
    assert.equal(r.devSecond, null);
  } finally { await srv.close(); }
});

test('R04: 有据 PASS 保留——checks/evidence/正文有实质依据不被机械拒绝', async () => {
  const ws = makeWs('r04');
  // 有实质 checks + evidence + 正文依据的 PASS
  const substantivePass = 'Audited src/app.js. Verified export exists, syntax OK, no logic gaps. ' +
    'Cross-checked against requirement. All 3 functions present and correct.\n' +
    '{"verdict":"PASS","findings":[],"checks":["export exists","syntax OK","requirement met"],"evidence":["line 1: export const done"] }';
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV report: clean.' },
    { text: substantivePass },
  ]);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev-model') },
      revConfig: { ...cfg, model: model(srv, 'rev-model') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    // 有据 PASS 保留（不机械拒绝）
    assert.equal(r.verdict, 'PASS', '有据 PASS 应保留');
    assert.equal(r.emptyShellPass, false);
    assert.equal(r.devSecond, null);
  } finally { await srv.close(); }
});

test('R05: classifyPassEvidence 单元——6 类边界', () => {
  // 空壳：全空
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: [], evidence: [] }, '').classification, 'empty-shell');
  // 只有 checks 占位符（<3 字符）→ 不算实质
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: ['x', '-'], evidence: [] }, '').classification, 'empty-shell');
  // 有 checks 实质条目
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: ['syntax checked OK'], evidence: [] }, '').classification, 'valid');
  // 有 evidence
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: [], evidence: ['line 1 correct'] }, '').classification, 'valid');
  // 报告正文有实质（>=40 字符）
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: [], evidence: [] },
    'Audited the full workspace. All three functions verified present and correct against the original requirement text.\n' +
    '{"verdict":"PASS","findings":[],"checks":[],"evidence":[]}').classification, 'valid');
  // 非 PASS（FINDINGS）→ not-a-pass
  assert.equal(classifyPassEvidence({ verdict: 'FINDINGS', findings: [{ id: 'F1' }], checks: [], evidence: [] }, '').classification, 'not-a-pass');
});

/**
 * R06（NRF-WO-065 P03）: "有 checks 但没有真实验证"——纯确认词不得冒充审核证据。
 * 反例来源：真实 classifyPassEvidence 实测 checks=['looks good'] / ['fine','good'] / ['no issues']
 * 被判 valid，但这些都是无验证信息的确认词（工作令 P03 点名的错误放行）。
 * 同时必须不误伤含验证语义的短条目（如 'tests pass'），且正文有据时应被救回。
 */
test('R06（P03）: 纯确认词 checks 不冒充审核证据；有据正文/有效短条目不误伤', () => {
  const empty = (checks) => classifyPassEvidence({ verdict: 'PASS', findings: [], checks, evidence: [] }, '').classification;
  // 无信息确认词 → 空壳（修复前误判 valid）
  assert.equal(empty(['looks good']), 'empty-shell');
  assert.equal(empty(['fine', 'good']), 'empty-shell');
  assert.equal(empty(['no issues']), 'empty-shell');
  assert.equal(empty(['LGTM']), 'empty-shell');
  assert.equal(empty(['all good']), 'empty-shell');
  // 不误伤：含实际验证语义的短条目仍是有效证据
  assert.equal(empty(['tests pass']), 'valid');
  assert.equal(empty(['syntax OK']), 'valid');
  // 正文有实质依据时，即便 checks 是确认词也应保留 PASS（不机械拒绝）
  const bodyValid = classifyPassEvidence({ verdict: 'PASS', findings: [], checks: ['looks good'], evidence: [] },
    'Audited src/app.js line by line: export const done present, syntax checked with node --check, all requirements met.\n' +
    '{"verdict":"PASS","findings":[]}').classification;
  assert.equal(bodyValid, 'valid');
  // evidence 指向具体行 → 有效
  assert.equal(classifyPassEvidence({ verdict: 'PASS', findings: [], checks: ['looks good'], evidence: ['src/app.js:1 export const done'] }, '').classification, 'valid');
});
