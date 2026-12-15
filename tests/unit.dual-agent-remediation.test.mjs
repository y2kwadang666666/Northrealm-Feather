// Tests for unit.dual-agent-remediation.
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
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV first report: implemented.' },
    { text: rev },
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
    assert.ok(r.devSecond, 'FINDINGS + remediateExecutor=reviewer 应启动整改轮');
    assert.equal(r.remediationExecutor, 'reviewer');
    assert.equal(r.devSecond._remediationExecutor, 'reviewer');
    assert.ok(events.some((e) => e.type === 'dual-agent:remediation-takeover'), '应发出 remediation-takeover 事件');
    assert.match(r.finalReport, /builder verification/i, '整改报告应标注 builder verification');
    assert.match(r.finalReport, /Reviewer remediation/i, 'P2 标题应标注 Reviewer remediation');
    assert.match(fs.readFileSync(path.join(ws, 'src', 'app.js'), 'utf8'), /done/);
    assert.match(r.finalReport, /Reviewer original audit/);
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
    });
    assert.equal(r.remediationExecutor, 'developer');
    assert.equal(r.devSecond._remediationExecutor, 'developer');
    assert.match(r.finalReport, /Developer correction/);
    assert.doesNotMatch(r.finalReport, /Reviewer remediation/);
    assert.doesNotMatch(r.finalReport, /builder verification/i);
  } finally { await srv.close(); }
});

test('R03: 空壳 PASS 降级 INCONCLUSIVE——审核证据完全缺失', async () => {
  const ws = makeWs('r03');
  const emptyPass = 'All good.\n{"verdict":"PASS","findings":[],"checks":[],"evidence":[]}';
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV report: clean.' },
    { text: emptyPass },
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
    assert.equal(r.verdict, 'INCONCLUSIVE', '空壳 PASS 应降级 INCONCLUSIVE');
    assert.equal(r.emptyShellPass, true);
    assert.equal(r._diag.emptyShellPass, true);
    assert.equal(r.devSecond, null);
  } finally { await srv.close(); }
});

test('R04: 有据 PASS 保留——checks/evidence/正文有实质依据不被机械拒绝', async () => {
  const ws = makeWs('r04');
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
    assert.equal(r.verdict, 'PASS', '有据 PASS 应保留');
    assert.equal(r.emptyShellPass, false);
    assert.equal(r.devSecond, null);
  } finally { await srv.close(); }
});

test('R05: classifyPassEvidence 单元——6 类边界', () => {
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: [], evidence: [] }, '').classification, 'empty-shell');
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: ['x', '-'], evidence: [] }, '').classification, 'empty-shell');
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: ['syntax checked OK'], evidence: [] }, '').classification, 'valid');
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: [], evidence: ['line 1 correct'] }, '').classification, 'valid');
  assert.equal(classifyPassEvidence({ verdict: 'PASS', checks: [], evidence: [] },
    'Audited the full workspace. All three functions verified present and correct against the original requirement text.\n' +
    '{"verdict":"PASS","findings":[],"checks":[],"evidence":[]}').classification, 'valid');
  assert.equal(classifyPassEvidence({ verdict: 'FINDINGS', findings: [{ id: 'F1' }], checks: [], evidence: [] }, '').classification, 'not-a-pass');
});

test('R06（P03）: 纯确认词 checks 不冒充审核证据；有据正文/有效短条目不误伤', () => {
  const empty = (checks) => classifyPassEvidence({ verdict: 'PASS', findings: [], checks, evidence: [] }, '').classification;
  assert.equal(empty(['looks good']), 'empty-shell');
  assert.equal(empty(['fine', 'good']), 'empty-shell');
  assert.equal(empty(['no issues']), 'empty-shell');
  assert.equal(empty(['LGTM']), 'empty-shell');
  assert.equal(empty(['all good']), 'empty-shell');
  assert.equal(empty(['tests pass']), 'valid');
  assert.equal(empty(['syntax OK']), 'valid');
  const bodyValid = classifyPassEvidence({ verdict: 'PASS', findings: [], checks: ['looks good'], evidence: [] },
    'Audited src/app.js line by line: export const done present, syntax checked with node --check, all requirements met.\n' +
    '{"verdict":"PASS","findings":[]}').classification;
  assert.equal(bodyValid, 'valid');
  assert.equal(classifyPassEvidence({ verdict: 'PASS', findings: [], checks: ['looks good'], evidence: ['src/app.js:1 export const done'] }, '').classification, 'valid');
});
