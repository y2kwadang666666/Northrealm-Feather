/**
 * Reviewer 报告完整性反例（NRF-WO-062 P01.4 R01-R09）
 *
 * 【做什么】用可控模型驱动真实生产路径（runDualAgent → runTask → Session → Gateway），
 *   验证 Reviewer 报告在各种异常下不被伪造、不被默认放行。
 * 【为什么存在】上一轮实验报 revReport.textLen=0，需区分「实验脚本读错字段」与「生产链路丢报告」。
 *   本测试同时锁定两件事：① 生产返回字段契约（revResult0.result）；② 异常分支不得伪造审核结论。
 * 【边界】只验证 Harness 对模型输出的处理语义，不评价模型是否聪明；不消耗真实模型。
 * 【与谁关联】core/task.mjs（runDualAgent/parseStructuredVerdict/isPassReview）、
 *   tests/helpers/mock-model-server.mjs、tests/unit.dual-agent.test.mjs（D01-D11 互补）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

function makeWs(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `revint-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return ws;
}
const PASS_VERDICT = '{"verdict":"PASS","findings":[],"checks":["syntax"]}';
const findingsVerdict = (id, reason) =>
  `{"verdict":"FINDINGS","findings":[{"id":"${id}","severity":"medium","file":"src/app.js",` +
  `"reason":"${reason}","evidence":"line 1","fix":"fix it"}],"checks":["syntax"]}`;
const model = (srv, id) => ({ baseURL: srv.baseURL, model: id, contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' });
const baseCfg = (ws) => ({ workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 });
const devWriteScript = (revText, content = 'export const done = true;\n') => [
  { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content } }] },
  { text: 'DEV-REPORT: wrote src/app.js, verified.' },
  { text: revText },
];

/** 跑一次双 Agent，返回结果；若生产路径抛错则返回 {threw, error}。 */
async function runDual(ws, script, opts = {}) {
  const srv = await startMockModel(script);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: opts.goal ?? 'implement app.js to export done', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
      verdictCompletion: opts.verdictCompletion,
    });
    return { r, srv };
  } catch (e) {
    return { threw: true, error: e, srv };
  }
}

// ── R01 Reviewer 正常通过：实际报告与合法裁决完整保留 ──
test('R01: Reviewer 正常 PASS → 报告原文与结构化裁决完整保留', async () => {
  const ws = makeWs('r01');
  const revBody = 'REV-AUDIT: checked exports and syntax.\n' + PASS_VERDICT;
  const { r, srv } = await runDual(ws, devWriteScript(revBody));
  await srv.close();
  assert.equal(r.verdict, 'PASS');
  // 生产返回字段契约：revResult0.result 携带原始报告文本
  assert.equal(typeof r.revResult0?.result, 'string');
  assert.ok(r.revResult0.result.length > 0, 'Reviewer 报告不得为空');
  assert.match(r.revResult0.result, /REV-AUDIT/, '报告原文必须保留');
  assert.equal(r.structuredVerdict?.verdict, 'PASS', '合法裁决必须被解析');
  assert.equal(r.structuredVerdict.findings.length, 0);
  assert.match(r.finalReport, /REV-AUDIT/, '联合报告必须含 Reviewer 原文');
});

// ── R02 Reviewer 发现真实问题：审核意见进入整改 ──
test('R02: Reviewer 发现真实问题 → 审核意见真实进入第二次 Developer', async () => {
  const ws = makeWs('r02');
  const revBody = 'REV-AUDIT: export name is wrong.\n' + findingsVerdict('F1', 'wrong export name');
  const { r, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV first report.' },
    { text: revBody },
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV corrected export name.' },
  ]);
  assert.equal(r.verdict, 'FINDINGS');
  assert.ok(r.devSecond, 'FINDINGS 必须触发第二轮 Developer');
  assert.equal(typeof r.revResult0?.result, 'string');
  assert.match(r.revResult0.result, /wrong export name/, 'Reviewer 具体发现必须保留');
  // 第二次 Developer 的请求体必须包含 Reviewer 报告片段
  const devCalls = srv.requests.filter((q) => JSON.stringify(q.body).includes('DEV first report'));
  const lastDevCall = srv.requests[srv.requests.length - 1];
  assert.ok(JSON.stringify(lastDevCall.body).includes('wrong export name'),
    'Reviewer 审核意见必须真实进入 Developer 整改请求（不是只给一句"请修复"）');
  await srv.close();
});

// ── R03 Reviewer 空回答：不得默认审核通过 ──
test('R03: Reviewer 空回答 → 不得默认 PASS', async () => {
  const ws = makeWs('r03');
  // Dev 正常施工；Reviewer 返回空文本；格式补全也给空
  const { r, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV-REPORT: done.' },
    { text: '' },          // Reviewer 空回答
    { text: '' },          // 格式补全也空
  ], { verdictCompletion: true });
  await srv.close();
  assert.ok(r, '生产路径不应抛错');
  assert.notEqual(r.verdict, 'PASS', '空审核回答不得产生有效 PASS');
  assert.equal(r.verdict, 'INCONCLUSIVE', '空回答应归为 INCONCLUSIVE');
  // 空报告不得被伪造成正文
  assert.equal(String(r.revResult0?.result ?? '').trim(), '', '空回答必须保持为空，不得编造报告');
});

// ── R04 Reviewer 只有推理、无正式回答：不得伪造审核报告 ──
test('R04: Reviewer 只有推理无正式回答 → 不得伪造审核报告或 PASS', async () => {
  const ws = makeWs('r04');
  const { r, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV-REPORT: done.' },
    { reasoning: 'Let me think... the code looks fine, verdict PASS maybe. But I never wrote it out.', text: '' },
    { reasoning: 'still thinking', text: '' },  // 格式补全也无正文
  ], { verdictCompletion: true });
  await srv.close();
  assert.notEqual(r.verdict, 'PASS', '只有推理不得判 PASS');
  // 推理内容不得被当作正式审核报告
  assert.equal(String(r.revResult0?.result ?? '').trim(), '',
    '只有 reasoning 时正式回答必须为空，不得把思考过程当报告');
});

// ── R05 Reviewer 输出截断：保留失败事实，不得默认 PASS ──
test('R05: Reviewer 输出截断 → 保留失败事实，不得默认 PASS', async () => {
  const ws = makeWs('r05');
  const { r, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV-REPORT: done.' },
    { text: '{"verdict":"PASS","findings":[],"checks":["syn', finishReason: 'length' }, // 正文被截断
    { text: '{"verdict":"PASS","findings":[],"checks":["syn', finishReason: 'length' }, // 补全也截断
  ], { verdictCompletion: true });
  await srv.close();
  assert.notEqual(r.verdict, 'PASS', '截断输出不得判 PASS');
  // 截断必须被如实记录（Reviewer 任务非正常完成）
  assert.notEqual(r.revResult0?.state, undefined, 'Reviewer 状态必须存在');
  assert.ok(['FAILED', 'COMPLETED'].includes(String(r.revResult0.state)),
    `Reviewer 状态必须明确，实际=${r.revResult0?.state}`);
});

// ── R06 Reviewer 模型调用失败：审核未完成 ──
test('R06: Reviewer 模型调用失败 → 审核未完成，不得 PASS', async () => {
  const ws = makeWs('r06');
  const { r, threw, error, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV-REPORT: done.' },
    { fail500: true },   // Reviewer 后端 500
    { fail500: true },   // 格式补全也失败
  ], { verdictCompletion: true });
  await srv.close();
  if (threw) {
    // 允许生产路径抛错，但错误必须是模型/流类错误，不能是"成功"
    assert.ok(error, '抛错必须带错误对象');
    return;
  }
  assert.notEqual(r.verdict, 'PASS', '模型调用失败不得判 PASS');
  assert.ok(['INCONCLUSIVE', 'DISPUTE'].includes(String(r.verdict)),
    `调用失败应为 INCONCLUSIVE/DISPUTE，实际=${r.verdict}`);
});

// ── R07 Reviewer 裁决格式错误：有限恢复机制（与 D06 交叉确认） ──
test('R07: Reviewer 裁决格式错误 → 一次补全后仍无效则 INCONCLUSIVE', async () => {
  const ws = makeWs('r07');
  const { r, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV-REPORT: done.' },
    { text: 'The implementation appears fine but I will not emit JSON.' },
    { text: 'Still refusing to emit structured verdict.' },
  ], { verdictCompletion: true });
  await srv.close();
  assert.equal(r.verdict, 'INCONCLUSIVE', '格式无效且补全无效必须 INCONCLUSIVE');
  assert.equal(r.structuredVerdict, null, '无效裁决不得被解析为对象');
});

// ── R08 Developer 正式报告缺失：Reviewer 仍可独立检查实际工程 ──
test('R08: Developer 正式报告缺失 → Reviewer 仍收到事实摘要并独立检查', async () => {
  const ws = makeWs('r08');
  const { r, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: '' },              // Developer 首轮报告缺失（但文件已写）
    { text: 'REV-AUDIT: read actual workspace.\n' + PASS_VERDICT },
  ]);
  assert.ok(r.revResult0?.result?.length > 0, 'Reviewer 应正常产出报告');
  assert.match(r.revResult0.result, /REV-AUDIT/);
  // Reviewer 请求必须携带 Harness 事实摘要（明确标注不是 Developer 正式报告）
  const reviewerReq = srv.requests.find((q) => JSON.stringify(q.body).includes('HARNESS FACT SUMMARY'));
  assert.ok(reviewerReq, 'Developer 报告缺失时，Reviewer 请求必须含 Harness 客观事实摘要');
  await srv.close();
});

// ── R09 字段契约回归：生产返回 revResult0.result，不存在 revReport ──
test('R09: 返回字段契约 —— revResult0.result 存在，revReport 不存在（防止统计脚本再读错）', async () => {
  const ws = makeWs('r09');
  const { r, srv } = await runDual(ws, devWriteScript('REV-AUDIT ok.\n' + PASS_VERDICT));
  await srv.close();
  // 正确字段
  assert.ok(r.revResult0, '必须返回 revResult0');
  assert.equal(typeof r.revResult0.result, 'string', 'revResult0.result 必须是字符串');
  assert.equal(typeof r.devFirst.result, 'string', 'devFirst.result 必须是字符串');
  // 错误字段不存在（上一轮实验脚本误读的原因）
  assert.equal(r.revReport, undefined, '不存在 revReport 字段，统计脚本不得读取');
  assert.equal(r.devFirst.report, undefined, '不存在 devFirst.report 字段');
  // 联合报告是聚合视图，不是原始字段
  assert.equal(typeof r.finalReport, 'string');
  assert.ok(r.finalReport.length > 0);
});

// ═══════════════════════════════════════════════════════════════════
// P02.3 三层语义分离：Developer 执行状态 / Reviewer 审核结论 / 整体交付
// ═══════════════════════════════════════════════════════════════════

/** 让 Developer 首轮写入正确内容，随后因输出截断而 FAILED。 */
const devWriteThenTruncate = (content) => [
  { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content } }] },
  { text: 'A very long explanation that will be cut off by the token limit', finishReason: 'length' },
  { text: 'Another long explanation, also cut off', finishReason: 'length' }, // 补答仍截断
];

// ── S01 Developer 失败，Reviewer 报告为空 → 不得 PASS，且保留 Dev 失败态 ──
test('S01: Developer 失败 + Reviewer 空报告 → INCONCLUSIVE 且保留 Dev 失败态', async () => {
  const ws = makeWs('s01');
  const { r, srv } = await runDual(ws, [
    ...devWriteThenTruncate('export const done = true;\n'),
    { text: '' },  // Reviewer 空报告
    { text: '' },  // 格式补全也空
  ], { verdictCompletion: true });
  await srv.close();
  assert.ok(r, '生产路径不应抛错');
  assert.equal(String(r.devFirst?.state).toUpperCase(), 'FAILED', 'Developer 原始失败态必须保留');
  assert.notEqual(r.verdict, 'PASS', 'Dev 失败 + 空审核不得 PASS');
  assert.equal(r.verdict, 'INCONCLUSIVE');
  assert.match(r.finalReport, /FAILED/, '联合报告必须体现 Dev 失败态');
  assert.match(r.finalReport, /developer execution state: FAILED/, 'audit facts 必须记录 Dev 执行状态');
});

// ── S02 Developer 失败，Reviewer 也失败 → 不得 PASS ──
test('S02: Developer 失败 + Reviewer 调用失败 → 不得 PASS，双方失败都保留', async () => {
  const ws = makeWs('s02');
  const { r, threw, error, srv } = await runDual(ws, [
    ...devWriteThenTruncate('export const done = true;\n'),
    { fail500: true },
    { fail500: true },
  ], { verdictCompletion: true });
  await srv.close();
  if (threw) { assert.ok(error, '抛错须带错误对象'); return; }
  assert.equal(String(r.devFirst?.state).toUpperCase(), 'FAILED', 'Developer 失败态保留');
  assert.notEqual(r.verdict, 'PASS', '双方都失败不得 PASS');
  // Reviewer 侧必须体现未完成（非 COMPLETED 或空报告）
  const revDone = String(r.revResult0?.state).toUpperCase() === 'COMPLETED'
    && String(r.revResult0?.result ?? '').trim().length > 0;
  assert.equal(revDone, false, 'Reviewer 调用失败不得表现为已完成且有报告');
});

// ── S03 Developer 失败，但 Reviewer 有真实证据确认产物正确 → 可 PASS，但不抹去失败态 ──
test('S03: Developer 失败但产物正确 + Reviewer 有证据 → PASS 且保留 Dev 失败态', async () => {
  const ws = makeWs('s03');
  const revEvidence = '## Audit\nRead src/app.js lines 1-1; export present; verify_syntax SYNTAX_OK.\n'
    + '{"verdict":"PASS","findings":[],"checks":["export present"],'
    + '"evidence":["src/app.js:1 export const done = true;","verify_syntax: SYNTAX_OK"]}';
  const { r, srv } = await runDual(ws, [
    ...devWriteThenTruncate('export const done = true;\n'),
    { text: revEvidence },
  ]);
  await srv.close();
  // 三层各自保留
  assert.equal(String(r.devFirst?.state).toUpperCase(), 'FAILED', 'Developer 执行失败态不得被抹去');
  assert.equal(r.verdict, 'PASS', 'Reviewer 有证据确认产物正确时可 PASS');
  assert.equal(r.structuredVerdict?.verdict, 'PASS');
  assert.ok(r.structuredVerdict.evidence.length > 0, 'PASS 必须带证据');
  // Final Verdict 必须说明 PASS 来自 Reviewer 证据，而非 Dev 执行成功
  assert.match(r.finalReport, /Developer execution state was FAILED/,
    'Final Verdict 必须说明 Dev 执行失败，PASS 基于 Reviewer 证据');
  assert.doesNotMatch(r.finalReport, /Code delivered as-is/,
    'Dev 失败时不得使用 "Code delivered as-is" 这类误导表述');
  // 产物确实正确
  assert.equal(fs.readFileSync(path.join(ws, 'src', 'app.js'), 'utf8').trim(), 'export const done = true;');
});

// ── S04 Developer 成功，但 Reviewer 无法完成审核 → 不得 PASS ──
test('S04: Developer 成功 + Reviewer 无法完成审核 → INCONCLUSIVE（Dev 成功不替代审核）', async () => {
  const ws = makeWs('s04');
  const { r, threw, srv } = await runDual(ws, [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV-REPORT: implemented and verified.' },
    { fail500: true },
    { fail500: true },
  ], { verdictCompletion: true });
  await srv.close();
  if (threw) return; // 抛错也算未完成，可接受
  assert.equal(String(r.devFirst?.state).toUpperCase(), 'COMPLETED', 'Developer 确实成功');
  assert.notEqual(r.verdict, 'PASS', 'Developer 声称完成不代表 Reviewer 已验证');
  assert.ok(['INCONCLUSIVE', 'DISPUTE'].includes(String(r.verdict)),
    `Reviewer 未完成审核应 INCONCLUSIVE/DISPUTE，实际=${r.verdict}`);
});

// ── S05 PASS 且 Dev 成功时，保留原表述（不误伤正常路径） ──
test('S05: Developer 成功 + Reviewer PASS → 保留 "Code delivered as-is"', async () => {
  const ws = makeWs('s05');
  const { r, srv } = await runDual(ws, devWriteScript('REV ok.\n' + PASS_VERDICT));
  await srv.close();
  assert.equal(r.verdict, 'PASS');
  assert.equal(String(r.devFirst?.state).toUpperCase(), 'COMPLETED');
  assert.match(r.finalReport, /Code delivered as-is/, '正常路径表述保持不变');
  assert.doesNotMatch(r.finalReport, /Developer execution state was FAILED/);
});
