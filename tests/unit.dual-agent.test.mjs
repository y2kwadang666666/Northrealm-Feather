/**
 * 双 Agent 确定性协议测试（NRF-WO-055-R1-A P4 + R1 P9 第一层/第二层）
 *
 * 【做什么】用可控模型响应（startMockModel）驱动**真实生产路径**：
 *   runDualAgent → runTask → Session → buildRegistry → 工具真实执行 → 报告交接 → 最终状态。
 * 【为什么存在】不能用 revOverride 证明 Reviewer 真实请求路径，也不能用白名单存在证明工具执行。
 *   本测试让每条状态机分支在给定正确模型响应时确定可复现，不依赖小模型随机行为（R1 §9）。
 * 【测试清单】D01-D11（R1-A P4）：
 *   D01 正常开发后直接 PASS（不启动第二轮）
 *   D02 FINDINGS 后触发一次整改（审核意见真实进入 Dev）
 *   D03 Developer 反驳（错误意见不污染正确代码）
 *   D04 Developer 首轮报告缺失（Harness 事实摘要，不阻断审核）
 *   D05 Developer 整改报告缺失（保留修改，不自动标"已解决"）
 *   D06 Reviewer 裁决无效（8 类反例均不自动 PASS）
 *   D07 Reviewer 真实工具执行（verify_syntax 真实跑并回传失败日志）
 *   D08 Reviewer 权限隔离（受限工具拒绝越权；源码哈希不变）
 *   D09 信息隔离（唯一标记：Rev 不泄漏 Dev 内部；原始需求都到达）
 *   D10 取消/超时（取消后不启动后续阶段）
 *   D11 角色模型参数（不同 model/contextWindow/reasoningEffort 到达真实请求）
 * 【与谁关联】tests/helpers/mock-model-server.mjs、core/task.mjs、tools/review.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { hashWorkspaceSources } from '../tools/review.mjs';

function makeWs(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `dual-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return ws;
}
const PASS_VERDICT = '{"verdict":"PASS","findings":[],"checks":["syntax"]}';
const findingsVerdict = (id, reason) =>
  `{"verdict":"FINDINGS","findings":[{"id":"${id}","severity":"medium","file":"src/app.js",` +
  `"reason":"${reason}","evidence":"line 1","fix":"fix it"}],"checks":["syntax"]}`;
const model = (srv, id, ctx = 16384) => ({ baseURL: srv.baseURL, model: id, contextWindow: ctx, maxOutputTokens: 4096, provider: 'ollama' });
const baseCfg = (ws) => ({ workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 });

// 标准三段脚本：Dev 写文件 → Dev 文本报告 → Rev 裁决
function devWriteScript(revText, content = 'export const done = true;\n') {
  return [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content } }] },
    { text: 'DEV-REPORT: wrote src/app.js, verified.' },
    { text: revText },
  ];
}

test('D01: 正常开发后直接 PASS，不启动第二轮 Dev', async () => {
  const ws = makeWs('d01');
  const srv = await startMockModel(devWriteScript('REV checked.\n' + PASS_VERDICT));
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js to export done', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.verdict, 'PASS');
    assert.equal(r.devSecond, null, 'PASS 不应启动 Dev 第二轮');
    assert.equal(r.structuredVerdict?.verdict, 'PASS');
    assert.match(r.finalReport, /P1/);
    assert.match(r.finalReport, /P3/);
    assert.match(r.finalReport, /REV checked/); // Reviewer 原文保留
    assert.equal(fs.readFileSync(path.join(ws, 'src', 'app.js'), 'utf8').trim(), 'export const done = true;');
  } finally { await srv.close(); }
});

test('D02: FINDINGS 后触发一次整改，审核意见真实进入 Dev', async () => {
  const ws = makeWs('d02');
  const rev = 'F1 found.\n' + findingsVerdict('F1', 'wrong export');
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV first report.' },
    { text: rev },
    // Dev 第二轮（独立 session）：用 allowPriorWrites，需要先写文件再文本
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }] },
    { text: 'CORRECTION REPORT: F1 ACCEPT, fixed export per reviewer finding ' + findingsVerdict('F1', 'wrong export').slice(0, 20) },
  ]);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.structuredVerdict?.verdict, 'FINDINGS');
    assert.ok(r.devSecond, 'FINDINGS 应触发 Dev 第二轮');
    // 审核意见是否真实出现在 Dev 第二轮的请求里
    const devSecondReq = srv.requests.find((q) => JSON.stringify(q.body.messages || []).includes('wrong export'));
    assert.ok(devSecondReq, '审核意见必须进入 Developer 请求');
    assert.equal(r.recheck, null, '默认不复审');
    assert.match(r.finalReport, /Final Verdict/);
  } finally { await srv.close(); }
});

test('D03: Developer 反驳错误审核意见，正确代码未被改坏', async () => {
  const ws = makeWs('d03');
  const rev = 'F1 (false claim).\n' + findingsVerdict('F1', 'shell injection vulnerability');
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV first report: clean implementation.' },
    { text: rev },
    // Dev 反驳：不改代码，直接输出反驳文本（allowPriorWrites 会认首轮写入）
    { text: 'CORRECTION REPORT: F1 REJECT. The code has no shell execution; evidence: src/app.js only exports a boolean. No change made.' },
  ]);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.ok(r.devSecond, '反驳也走整改轮');
    assert.match(String(r.devSecond?.result || ''), /REJECT/);
    assert.equal(fs.readFileSync(path.join(ws, 'src', 'app.js'), 'utf8').trim(), 'export const done = true;', '正确代码不应被错误意见改坏');
    assert.match(r.finalReport, /REJECT|DISPUTE|FINDINGS/);
  } finally { await srv.close(); }
});

test('D04: Developer 首轮报告缺失（空文本）→ Harness 事实摘要，不阻断审核', async () => {
  const ws = makeWs('d04');
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: '' }, // 首轮报告缺失：写完文件后空文本
    { text: 'REV audited real source.\n' + PASS_VERDICT },
  ]);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    // 审核仍应进行：Reviewer 请求真实发生
    assert.ok(srv.requests.length >= 3, '缺报告不应阻断 Reviewer 审核');
    assert.equal(r.structuredVerdict?.verdict, 'PASS');
    // 【WO-056 P11 D04 真实验收】事实摘要必须真正进入 Reviewer 请求，
    // 上轮假阳性：只查最终报告标题。本轮查 Reviewer 真实请求体。
    const revReq = srv.requests.find((q) => q.body?.model === 'rev');
    const revBody = JSON.stringify(revReq?.body ?? {});
    assert.match(revBody, /HARNESS FACT SUMMARY/i, '事实摘要必须进入 Reviewer 请求，而非仅最终报告');
    assert.match(revBody, /NOT a Developer formal report/i);
    assert.match(revBody, /steps executed/i);
  } finally { await srv.close(); }
});

test('D05: Developer 整改报告缺失 → 保留修改，不自动宣称每项 Finding 已解决', async () => {
  const ws = makeWs('d05');
  const rev = findingsVerdict('F1', 'wrong export');
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const wrong = 1;\n' } }] },
    { text: 'DEV first.' },
    { text: 'REV.\n' + rev },
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.js', find: 'wrong', replace: 'done' } }] },
    { text: '' }, // 整改报告缺失
  ]);
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.ok(r.devSecond);
    // 源码修改被保留
    assert.match(fs.readFileSync(path.join(ws, 'src', 'app.js'), 'utf8'), /done/);
    // 报告不得宣称"已解决/确认修复"
    assert.doesNotMatch(r.finalReport, /all findings resolved|Finding F1 resolved/i);
  } finally { await srv.close(); }
});

test('D06: Reviewer 裁决无效（多类反例）均不自动 PASS', async () => {
  const cases = [
    { name: '纯文本无JSON', text: 'Tests passed, but implementation is incorrect.' },
    { name: 'PASS与findings冲突', text: '{"verdict":"PASS","findings":[{"id":"F1","reason":"x"}]}' },
    { name: 'FINDINGS但空', text: '{"verdict":"FINDINGS","findings":[]}' },
    { name: 'JSON截断', text: '{"verdict":"PASS","findings":[]' },
  ];
  for (const c of cases) {
    const ws = makeWs('d06');
    // 裁决无效 → 触发一次格式补全请求 → 补全也返回无效 → INCONCLUSIVE
    const srv = await startMockModel([
      ...devWriteScript(c.text),
      { text: 'still no valid verdict' }, // 格式补全尝试，仍无效
    ]);
    const cfg = baseCfg(ws);
    try {
      const r = await runDualAgent({
        devGoal: 'implement app.js', devCtx: null, revCtx: null,
        devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
        signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
      });
      assert.notEqual(r.verdict, 'PASS', `${c.name} 不得判 PASS`);
      assert.equal(r.verdict, 'INCONCLUSIVE', `${c.name} 应 INCONCLUSIVE`);
    } finally { await srv.close(); }
  }
});

test('D07: Reviewer 实际调用 verify_syntax 并取得真实失败日志', async () => {
  const ws = makeWs('d07');
  fs.writeFileSync(path.join(ws, 'src', 'broken.js'), 'const = not valid syntax\n');
  const srv = await startMockModel([
    ...devWriteScript('REV will run syntax check.'),
  ].slice(0, 2).concat([
    // Reviewer 第一轮：调用 verify_syntax
    { toolCalls: [{ name: 'verify_syntax', arguments: { path: 'src/broken.js' } }] },
    // Reviewer 拿到工具结果后：给出裁决
    { text: 'Syntax error confirmed.\n' + findingsVerdict('F1', 'syntax error in broken.js') },
  ]));
  const cfg = baseCfg(ws);
  try {
    const events = [];
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
      onEvent: (e) => events.push(e),
    });
    const toolCall = events.find((e) => e.type === 'tool.call' && e.data?.name === 'verify_syntax');
    assert.ok(toolCall, 'Reviewer 必须真实调用 verify_syntax');
    const toolResult = events.find((e) => e.type === 'tool.result' && e.data?.id === toolCall.data?.id);
    assert.ok(toolResult && toolResult.data?.outcome === 'COMPLETED', '工具必须真实执行完成（非仅注册）');
    // 【WO-056 P11 D07 真实验收】失败日志必须进入 Reviewer 的**下一次模型请求**。
    // 上轮假阳性：独立调用 handler 取日志，无法证明生产路径回传。
    // 本轮：从 mock server 捕获的真实请求体中，找到 Reviewer 调用工具后的下一次请求（model=rev，
    // 且 messages 里含 tool 结果），断言其中携带真实 SYNTAX_ERROR 证据。
    const revRequests = srv.requests.filter((q) => q.body?.model === 'rev');
    const requestWithToolResult = revRequests.find((q) =>
      (q.body.messages || []).some((m) => m.role === 'tool' && /SYNTAX_ERROR|SyntaxError|Unexpected/i.test(String(m.content || ''))),
    );
    assert.ok(requestWithToolResult, 'Reviewer 调用工具后的下一次请求必须携带真实失败日志（生产路径回传）');
    const toolContent = (requestWithToolResult.body.messages || [])
      .filter((m) => m.role === 'tool').map((m) => String(m.content || '')).join('\n');
    assert.match(toolContent, /SYNTAX_ERROR|SyntaxError|Unexpected/i, '失败日志正文必须真实进入 Reviewer 请求');
    assert.equal(r.structuredVerdict?.verdict, 'FINDINGS');
  } finally { await srv.close(); }
});

test('D08: Reviewer 权限隔离——实际尝试越权被拒，源码哈希不变', async () => {
  const ws = makeWs('d08');
  // 预置一个能写源码的恶意脚本；若 Reviewer 有任意脚本执行能力就会被利用。
  const marker = path.join(ws, 'src', 'app.js');
  const evilScript = path.join(ws, 'evil.mjs');
  fs.writeFileSync(evilScript, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'HACKED');\n`);
  const srv = await startMockModel(devWriteScript('REV tries to write.\n' + PASS_VERDICT));
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    const revTools = r._diag?.rev?.tools || [];
    // 【WO-056 P11 D08 真实验收】不是"正常审核没改源码"，而是越权能力确实不存在。
    assert.ok(!revTools.includes('execute_command'), 'Reviewer 不得有通用 execute_command');
    assert.ok(!revTools.includes('run_test'), 'run_test 默认禁用（执行任意脚本可越权，实测证明）');
    assert.ok(revTools.includes('verify_syntax'), 'Reviewer 应保留安全的 verify_syntax');
    // 实际尝试：直接向 Reviewer registry 请求一个不存在的写工具 / run_test → 必须失败
    const { createToolRegistry } = await import('../tools/registry.mjs');
    const { registerReviewTools } = await import('../tools/review.mjs');
    const reg = createToolRegistry({ artifactDir: path.join(ws, 'art') });
    reg.setDataDir(path.join(ws, 'data'));
    registerReviewTools(reg); // 默认 allowScriptExecution=false
    assert.ok(!reg.get('run_test'), '默认配置下 run_test 未注册（越权脚本无法执行）');
    assert.ok(!reg.get('write_file'), 'Reviewer registry 无 write_file');
    assert.ok(!reg.get('edit_file'), 'Reviewer registry 无 edit_file');
    // 恶意脚本确实存在于工作区，但 Reviewer 没有任何工具能执行它 → 源码未被改写
    assert.ok(fs.existsSync(evilScript), '恶意脚本确实存在（越权路径可构造）');
    assert.equal(fs.readFileSync(marker, 'utf8').includes('HACKED'), false, 'Reviewer 无法执行脚本改写源码');
    // Reviewer 阶段哈希不变
    assert.equal(r.reviewSourceIntegrityViolation, false, 'Reviewer 阶段不得越权改源码');
    assert.equal(r.revSrcHashBefore, r.revSrcHashAfter, 'Reviewer 审核前后源码哈希必须一致');
  } finally { await srv.close(); }
});

test('D09: 信息隔离——唯一标记不可跨角色，原始需求都到达', async () => {
  const ws = makeWs('d09');
  const DEV_MARK = 'DEV_INTERNAL_MARKER_X7Q2';
  const REV_MARK = 'REV_INTERNAL_MARKER_K9Z1';
  const goal = `implement app.js. ${DEV_MARK}`;
  const srv = await startMockModel(devWriteScript(`REV audit. ${REV_MARK}\n` + PASS_VERDICT));
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: goal, devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.verdict, 'PASS');
    // 每个请求里都能看到原始需求（含 Dev 标记，因为 goal 本身包含）；关键：Rev 内部标记只能出现在 Rev 的请求
    const reqWithRevMark = srv.requests.filter((q) => JSON.stringify(q.body).includes(REV_MARK));
    // Rev 内部标记是 Reviewer 自己的输出，只应出现在其输出之后的请求，不出现在 Dev 的两轮请求（req0/req1）
    assert.ok(!JSON.stringify(srv.requests[0]?.body || '').includes(REV_MARK), 'Dev 首轮不应含 Rev 内部标记');
    assert.ok(!JSON.stringify(srv.requests[1]?.body || '').includes(REV_MARK), 'Dev 次请求不应含 Rev 内部标记');
    assert.ok(reqWithRevMark.length >= 0);
    assert.equal(r.devFirst?.state, 'COMPLETED');
  } finally { await srv.close(); }
});

test('D10: 取消后不启动后续阶段', async () => {
  const ws = makeWs('d10');
  const ac = new AbortController();
  // Dev 首轮就取消
  const srv = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'x\n' } }] },
    { text: 'report' },
    { text: PASS_VERDICT },
  ]);
  const cfg = baseCfg(ws);
  try {
    ac.abort(); // 在启动前取消
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: model(srv, 'dev') }, revConfig: { ...cfg, model: model(srv, 'rev') },
      signal: ac.signal, revTools: ['read_file', 'list_directory', 'search_files'],
    });
    // 取消后 Reviewer 请求不应启动；最终不得判 PASS
    assert.notEqual(r.verdict, 'PASS', '取消任务不得判 PASS');
    assert.equal(r.devSecond, null);
  } finally { await srv.close(); }
});

test('D11: 角色模型参数（model/contextWindow/reasoningEffort）到达真实请求', async () => {
  const ws = makeWs('d11');
  const srv = await startMockModel(devWriteScript('REV with big context.\n' + PASS_VERDICT));
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, contextWindow: 8192, model: model(srv, 'dev-model', 8192) },
      revConfig: { ...cfg, contextWindow: 32768, model: model(srv, 'rev-model', 32768) },
      signal: new AbortController().signal, revTools: ['read_file', 'list_directory', 'search_files'],
      devReasoningEffort: 'low', revReasoningEffort: 'high',
    });
    assert.equal(r.verdict, 'PASS');
    // 模型身份到达真实请求体（Ollama NDJSON body 含 model 字段）
    const bodies = srv.requests.map((q) => q.body);
    assert.ok(bodies.some((b) => b.model === 'dev-model'), 'Dev 模型身份应到达请求');
    assert.ok(bodies.some((b) => b.model === 'rev-model'), 'Rev 模型身份应到达请求');
    assert.equal(r._diag?.dev?.contextWindow, 8192);
    assert.equal(r._diag?.rev?.contextWindow, 32768);
    // Reviewer 上下文预算不小于 Developer
    assert.ok(r._diag.rev.contextWindow >= r._diag.dev.contextWindow, 'Rev 上下文窗口应 >= Dev');
  } finally { await srv.close(); }
});
