#!/usr/bin/env node
/**
 * V06：任务执行中用户插话 —— 是否被及时回答（NRF-WO-020 §4-D）
 *
 * 【解决什么问题】用户反馈"Agent 干活时插话，体感上应该尽快回答"。
 * 现状：GUI /api/inject 能把消息写入会话并置 injectedSinceLastStep，
 * 但 core/loop.mjs 只在**收尾分支**（模型不再产生 tool_calls 时）才补答。
 * 若任务还剩多步，用户要等到任务结束才看到回答 —— 体感上"没人在听"。
 *
 * 【本实验做什么】跑一个真实多步工程任务，在任务进行中用与 /api/inject
 * **完全相同的三个动作**注入一个问题（append 事件 / push 消息 / 置位标志），
 * 然后测量：
 *   1. 回答延迟（从注入到模型首次提及该问题，经过几步 / 多少秒）
 *   2. 任务是否仍能正确完成（不因插话而中断或跑偏）
 *   3. 是否产生额外模型调用（应尽量复用下一轮已有请求）
 *
 * 【为什么不直接打 HTTP】/api/inject 的实现就是上述三个动作（见 gui/server.mjs），
 * 在进程内等价复现即可，避免起服务带来的噪声。语义差异会如实标注。
 *
 * 用法：node tests/acceptance/V06-interject-during-task.mjs [ctxWindow]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';

const ctxWindow = parseInt(process.argv[2] || '16384', 10);
const ctxTag = (ctxWindow / 1024) + 'K';
// 【R1-A P2.5】每次实验独立 runId，不删除历史目录（成功/失败/超时样本都保留）。
const RUN_ID = (process.argv[5] || (new Date().toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 6)));
const RUN_TAG = `${ctxTag}-${RUN_ID}`;
const WORKSPACE = path.join(os.tmpdir(), `nrf-accept-v06-ws-${RUN_TAG}`);
const DATA_DIR = path.join(os.tmpdir(), `nrf-accept-v06-data-${RUN_TAG}`);
const INTERJECT_AFTER_MS = parseInt(process.argv[3] || '6000', 10);
const INTERJECT2_AFTER_MS = parseInt(process.argv[4] || '0', 10); // >0 时在此时刻再插一次（验证多次插话）
const QUESTION2 = '第二个问题：这几个文件的对外接口有没有变化？一句话回答。';

// ── 工作区：3 模块 + 测试，每个模块一处边界 bug，需读取后修改 ──
function buildWorkspace() {
  // 只清理本次 runId 自己的目录；不再 rm 共享的 ctxTag 目录（避免覆盖历史样本）。
  fs.rmSync(WORKSPACE, { recursive: true, force: true });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(WORKSPACE, 'src'), { recursive: true });
  fs.mkdirSync(path.join(WORKSPACE, 'test'), { recursive: true });

  fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({ name: 'v06', type: 'module' }, null, 2));

  fs.writeFileSync(path.join(WORKSPACE, 'src', 'validate.js'), [
    '// 校验工具：失败必须返回 {ok:false,error}，不得 throw',
    'export function validateRange(value, min, max) {',
    '  const n = Number(value);',
    '  if (Number.isNaN(n)) {',
    "    throw new Error('不是数字');",
    '  }',
    '  // 边界检查',
    '  if (n < min || n > max) {',
    "    throw new Error('超出范围');",
    '  }',
    '  return { ok: true, value: n };',
    '}',
    '',
    'export function validateNotEmpty(value) {',
    '  if (value === null || value === undefined) {',
    "    throw new Error('空值');",
    '  }',
    '  if (String(value).trim() === \"\") {',
    "    throw new Error('空字符串');",
    '  }',
    '  return { ok: true, value: String(value) };',
    '}',
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(WORKSPACE, 'src', 'normalize.js'), [
    '// 归一化工具：失败必须返回 {ok:false,error}，不得 throw',
    'export function toInt(value) {',
    '  const n = Number(value);',
    '  if (Number.isNaN(n)) {',
    "    throw new Error('不是数字');",
    '  }',
    '  return { ok: true, value: Math.trunc(n) };',
    '}',
    '',
    'export function toLower(value) {',
    '  if (typeof value !== \"string\") {',
    "    throw new Error('不是字符串');",
    '  }',
    '  return { ok: true, value: value.toLowerCase() };',
    '}',
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(WORKSPACE, 'src', 'format.js'), [
    '// 格式化工具：失败必须返回 {ok:false,error}，不得 throw',
    'export function formatMoney(cents) {',
    '  const n = Number(cents);',
    '  if (Number.isNaN(n)) {',
    "    throw new Error('不是数字');",
    '  }',
    '  const sign = n < 0 ? \"-\" : \"\";',
    '  const abs = Math.abs(n);',
    '  return { ok: true, value: sign + (abs / 100).toFixed(2) };',
    '}',
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(WORKSPACE, 'test', 'run-all.js'), [
    'import { validateRange, validateNotEmpty } from "../src/validate.js";',
    'import { toInt, toLower } from "../src/normalize.js";',
    'import { formatMoney } from "../src/format.js";',
    '',
    'let pass = 0, fail = 0;',
    'function check(name, cond) {',
    '  if (cond) { pass++; } else { fail++; console.error("FAIL:", name); }',
    '}',
    '',
    '// 关键约束：所有失败路径都必须返回对象，不能 throw',
    'check("range: 非数字返回对象", (() => {',
    '  try { const r = validateRange("abc", 0, 10); return r && r.ok === false; } catch { return false; }',
    '})());',
    'check("range: 超范围返回对象", (() => {',
    '  try { const r = validateRange(99, 0, 10); return r && r.ok === false; } catch { return false; }',
    '})());',
    'check("range: 正常值通过", validateRange(5, 0, 10).ok === true);',
    'check("notEmpty: 空值返回对象", (() => {',
    '  try { const r = validateNotEmpty(null); return r && r.ok === false; } catch { return false; }',
    '})());',
    'check("notEmpty: 空串返回对象", (() => {',
    '  try { const r = validateNotEmpty("  "); return r && r.ok === false; } catch { return false; }',
    '})());',
    'check("toInt: 非数字返回对象", (() => {',
    '  try { const r = toInt("xx"); return r && r.ok === false; } catch { return false; }',
    '})());',
    'check("toInt: 正常取整", toInt(3.7).value === 3);',
    'check("toLower: 非字符串返回对象", (() => {',
    '  try { const r = toLower(5); return r && r.ok === false; } catch { return false; }',
    '})());',
    'check("toLower: 正常转小写", toLower("ABC").value === "abc");',
    'check("formatMoney: 非数字返回对象", (() => {',
    '  try { const r = formatMoney("x"); return r && r.ok === false; } catch { return false; }',
    '})());',
    'check("formatMoney: 负数格式", formatMoney(-1234).value === "-12.34");',
    '',
    'console.log(pass + " passed, " + fail + " failed");',
    'process.exit(fail > 0 ? 1 : 0);',
    '',
  ].join('\n'));
}

buildWorkspace();

const cfg = resolveModelConfig({});
const store = createSessionStore(DATA_DIR);
const guard = createWorkspaceGuard(WORKSPACE);
const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
registry.setDataDir(DATA_DIR);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const session = store.create({
  workspace: WORKSPACE,
  model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
});

const goal = [
  'src/ 下三个模块（validate.js / normalize.js / format.js）的校验函数失败时都在 throw，',
  '本项目约定：所有失败路径必须返回 { ok:false, error }，不得抛异常。',
  '请修改这三个文件，使 node test/run-all.js 全部通过。',
].join('\n');

const events = [];
const t0 = Date.now();
const QUESTION = '现在进展如何？你已经改完哪几个文件了？请先简短回答我，然后继续干活。';
let injectedStep = null;

// 在任务进行中注入（与 /api/inject 的三个动作一致）
const timer = setTimeout(() => {
  const userMsg = { role: 'user', content: QUESTION, intent: { kind: 'question' } };
  session.events.append('message', { message: userMsg });
  session.messages.push(userMsg);
  session.injectedSinceLastStep = true;
  injectedStep = events.filter((e) => e.type === 'step.started').length;
  console.log(`\n>>> 已在 ${(INTERJECT_AFTER_MS / 1000).toFixed(1)}s 注入问题（此时已开始第 ${injectedStep} 步）`);
  console.log(`>>> 问题: ${QUESTION}\n`);
}, INTERJECT_AFTER_MS);

let inj2 = null;
if (INTERJECT2_AFTER_MS > 0) {
  inj2 = setTimeout(() => {
    const m = { role: 'user', content: QUESTION2, intent: { kind: 'question' } };
    session.events.append('message', { message: m });
    session.messages.push(m);
    session.injectedSinceLastStep = true;
    console.log(`>>> 已在 ${(INTERJECT2_AFTER_MS / 1000).toFixed(1)}s 注入第二个问题`);
  }, INTERJECT2_AFTER_MS);
}

const task = await runTask({
  session, goal, registry,
  config: {
    maxSteps: 24, temperature: 0,
    maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow,
    timeoutMs: 180000, workspace: guard, apiKey: cfg.apiKey,
  },
  onEvent: (e) => events.push(e),
});
clearTimeout(timer);
if (inj2) clearTimeout(inj2);

const wall = (Date.now() - t0) / 1000;
const steps = events.filter((e) => e.type === 'step.started');
const reqs = events.filter((e) => e.type === 'model.done' && e.data.usage);

// 独立验收（不看 Agent 状态，只看工作区）
// 【R1-A P2.3】原用 /0 failed/ 正则，会误匹配 "10 failed"。改用 execSync 的退出码：
// test/run-all.js 成功返回 0，失败时 execSync 抛错（退出码非 0）。只有真正跑通才算 PASS。
let verify = 'FAIL';
let verifyOut = '';
let verifyExitCode = null;
let verifyAssertCount = null;
try {
  const out = execSync('node test/run-all.js', { cwd: WORKSPACE, timeout: 20000, encoding: 'utf8' });
  verifyOut = out.trim().split('\n').pop();
  verifyExitCode = 0;
  // 顺带记录断言总数（若输出形如 "N passed, M failed"），作为"实际执行断言数量"证据
  const m = out.match(/(\d+)\s+passed/i);
  verifyAssertCount = m ? parseInt(m[1], 10) : null;
  verify = 'PASS'; // execSync 未抛错 = 子进程退出码 0
} catch (e) {
  verifyExitCode = (e.status != null ? e.status : -1);
  verifyOut = String(e.stdout || e.message).slice(0, 120);
  verify = 'FAIL';
}

// 【R1-A P2.1/P2.2】回答关联：只用 question.answered 事件，通过它自带的 question 字段
// 精确匹配"哪个问题被回答了"。原实现把"注入后第一条非空 assistant 文本"当成回答，
// 会把普通施工文本误判为回答；且无法区分多次插话各自是否被回答。
// question.answered 由 core/loop.mjs 的专门回答轮产生（R1-A 已给该事件补 question 身份字段）。
const evFile = path.join(DATA_DIR, 'sessions', session.id, 'events.jsonl');
const fileEvents = fs.readFileSync(evFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// 本实验注入的问题清单（按注入顺序）
const ASKED_QUESTIONS = [QUESTION];
if (INTERJECT2_AFTER_MS > 0) ASKED_QUESTIONS.push(QUESTION2);

// 每个问题的注入时刻（事件日志中的 message 事件）
const questionInjection = ASKED_QUESTIONS.map((q) => {
  const ev = fileEvents.find((e) => e.type === 'message' && e.data?.message?.content === q);
  return { question: q, index: ev ? fileEvents.indexOf(ev) : -1, ts: ev ? Date.parse(ev.ts) : null };
});

// question.answered 事件（含 question 身份字段）
const answeredEvents = fileEvents.filter((e) => e.type === 'question.answered');

// 【P2.2】逐问题核对：每个问题是否都有对应的 question.answered（按 question 文本包含匹配）
const perQuestionAnswer = ASKED_QUESTIONS.map((q) => {
  const needle = q.slice(0, 40); // 用前 40 字符做身份匹配（避免标点/换行差异）
  const hit = answeredEvents.find((e) => {
    const answeredQ = String(e.data?.question ?? '');
    return answeredQ.includes(needle) || needle.includes(answeredQ.slice(0, 40));
  });
  const inj = questionInjection.find((x) => x.question === q);
  return {
    question: q.slice(0, 60),
    answered: Boolean(hit),
    answer: hit ? String(hit.data?.answer ?? '').slice(0, 200) : null,
    step: hit ? hit.data?.step : null,
    delayS: (hit && inj && inj.ts) ? +((Date.parse(hit.ts) - inj.ts) / 1000).toFixed(1) : null,
  };
});

// 兼容旧输出字段：第一条问题的回答证据（现在来自 question.answered，非首条施工文本）
const firstAnswer = perQuestionAnswer[0] ?? { answered: false, answer: null, step: null, delayS: null };
const answerEvidence = firstAnswer.answer;
const answerStep = firstAnswer.step;
const answerDelayS = firstAnswer.delayS;
const allQuestionsAnswered = perQuestionAnswer.every((x) => x.answered);
const noDuplicateAnswer = answeredEvents.length <= ASKED_QUESTIONS.length;

const hintModes = fileEvents.filter((e) => e.type === 'question.hint').map((e) => e.data.mode);
const priorityEvents = fileEvents.filter((e) => e.type === 'task.question_priority');
const hintEvents = fileEvents.filter((e) => e.type === 'question.hint');
const writeCalls = events.filter((e) => e.type === 'tool.call' && ['write_file', 'edit_file'].includes(e.data.name));

let p = 0, o = 0, c = 0;
for (const r of reqs) {
  p += r.data.usage.prompt_tokens || 0;
  o += r.data.usage.completion_tokens || 0;
  c += r.data.usage.prompt_tokens_details?.cached_tokens ?? 0;
}

console.log('\n=== V06 结果 ===');
console.log('Agent 状态   :', task.state);
console.log('独立验收     :', verify, '|', verifyOut);
console.log('步数         :', steps.length);
console.log('端到端       :', wall.toFixed(1) + 's');
console.log('模型请求     :', reqs.length, '次 | prompt=' + p + ' 复用=' + c + ' out=' + o);
console.log('写入调用     :', writeCalls.length, '次 [', writeCalls.map((e) => e.data.name).join(','), ']');
console.log('注入时已开始 :', injectedStep, '步');
console.log('tail 提示次数:', hintEvents.length, '（末尾临时 user 提醒）');
console.log('优先级补答   :', priorityEvents.length, '次（收尾兜底）');
console.log('首次回答于   :', answerStep ? `第 ${answerStep} 步` : '未观察到');
console.log('回答延迟     :', answerDelayS != null ? answerDelayS + 's' : '未观察到');
console.log('回答首句     :', answerEvidence || '（无）');
console.log('专门回答轮   :', answeredEvents.length, '次', answeredEvents.map((e) => 'S' + e.data.step).join(','));
console.log('hint 模式    :', hintModes.join(',') || '（无）');
console.log('逐问题回答   :', allQuestionsAnswered ? '全部已回答' : '存在问题未回答', '| 无重复回答=', noDuplicateAnswer);
perQuestionAnswer.forEach((x, i) => console.log(`  · Q${i + 1} ${x.answered ? '✓' : '✗'} S${x.step ?? '-'} ${x.delayS ?? '-'}s: ${x.question}`));
answeredEvents.forEach((e) => console.log('  · 回答 S' + e.data.step + ': ' + String(e.data.answer).replace(/\s+/g, ' ').slice(0, 120)));

// 【R1-A P2.4】隐藏验收保护：最终独立验收器 test/run-all.js 位于 Developer 可修改工作区。
// 这里记录其 SHA-256 作为完整性证据；真实隐藏验收应放在独立环境（本进程内实验只能提供应用层校验）。
const acceptPath = path.join(WORKSPACE, 'test', 'run-all.js');
let acceptHash = null;
try { acceptHash = crypto.createHash('sha256').update(fs.readFileSync(acceptPath)).digest('hex'); } catch {}

fs.writeFileSync(
  path.join(os.tmpdir(), `nrf-accept-v06-report-${RUN_TAG}.json`),
  JSON.stringify({
    runId: RUN_ID, ctxWindow, state: task.state,
    verify, verifyExitCode, verifyAssertCount, verifyOut,
    steps: steps.length, wall_s: +wall.toFixed(1),
    requests: reqs.length, promptTokens: p, cachedTokens: c, outputTokens: o,
    writeCalls: writeCalls.length, injectedStep,
    tailHintEvents: hintEvents.length, priorityEvents: priorityEvents.length,
    answerStep: answerStep ?? null,
    answerDelay_s: answerDelayS,
    firstAnswer: answerEvidence ?? null,
    perQuestionAnswer, allQuestionsAnswered, noDuplicateAnswer,
    answeredEventCount: answeredEvents.length,
    acceptHashSha256: acceptHash,
    isolationNote: '进程内语义实验，非真实GUI接口验收；隐藏验收器在工作区内，仅提供SHA-256完整性证据，非硬隔离',
  }, null, 2),
);
