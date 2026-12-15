// Tests for V06-interject-during-task.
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
const RUN_ID = (process.argv[5] || (new Date().toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 6)));
const RUN_TAG = `${ctxTag}-${RUN_ID}`;
const WORKSPACE = path.join(os.tmpdir(), `nrf-accept-v06-ws-${RUN_TAG}`);
const DATA_DIR = path.join(os.tmpdir(), `nrf-accept-v06-data-${RUN_TAG}`);
const INTERJECT_AFTER_MS = parseInt(process.argv[3] || '6000', 10);
const INTERJECT2_AFTER_MS = parseInt(process.argv[4] || '0', 10);
const QUESTION2 = '第二个问题：这几个文件的对外接口有没有变化？一句话回答。';

function buildWorkspace() {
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

let verify = 'FAIL';
let verifyOut = '';
let verifyExitCode = null;
let verifyAssertCount = null;
try {
  const out = execSync('node test/run-all.js', { cwd: WORKSPACE, timeout: 20000, encoding: 'utf8' });
  verifyOut = out.trim().split('\n').pop();
  verifyExitCode = 0;
  const m = out.match(/(\d+)\s+passed/i);
  verifyAssertCount = m ? parseInt(m[1], 10) : null;
  verify = 'PASS';
} catch (e) {
  verifyExitCode = (e.status != null ? e.status : -1);
  verifyOut = String(e.stdout || e.message).slice(0, 120);
  verify = 'FAIL';
}

const evFile = path.join(DATA_DIR, 'sessions', session.id, 'events.jsonl');
const fileEvents = fs.readFileSync(evFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const ASKED_QUESTIONS = [QUESTION];
if (INTERJECT2_AFTER_MS > 0) ASKED_QUESTIONS.push(QUESTION2);

const questionInjection = ASKED_QUESTIONS.map((q) => {
  const ev = fileEvents.find((e) => e.type === 'message' && e.data?.message?.content === q);
  return { question: q, index: ev ? fileEvents.indexOf(ev) : -1, ts: ev ? Date.parse(ev.ts) : null };
});

const answeredEvents = fileEvents.filter((e) => e.type === 'question.answered');

const perQuestionAnswer = ASKED_QUESTIONS.map((q) => {
  const needle = q.slice(0, 40);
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
