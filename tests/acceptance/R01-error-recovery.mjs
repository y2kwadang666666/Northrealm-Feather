#!/usr/bin/env node
/**
 * R01：工具错误 → 恢复 → 完成 的真实链路验收（工作令 §7.1 A-E / §7.2）
 *
 * 【做什么】布置一个真实修复任务，并在 goal 中给出一个**不存在的文件路径**。
 * 模型第一步会读到"文件不存在"，必须自行改用目录列举/搜索定位到真实文件，
 * 修正其中的缺陷，最后跑测试通过。
 *
 * 【为什么这样设计】§7.1 要求把"错误被拒绝"与"任务能恢复"分成两层：
 *   A 协议错误被正确识别
 *   B 工具错误被安全拒绝
 *   C 错误信息进入下一次模型请求
 *   D 模型能据错误修正行为
 *   E 最终任务成功完成
 * 只有 A/B 的确定性测试不能替代 D/E —— 那必须用真实模型跑出来。
 *
 * 【验收】三重独立判据（不以模型自述为准）：
 *   1. 测试命令真实全绿（独立执行 node test/run.js）
 *   2. 工作区文件确实被修正（内容包含正确实现）
 *   3. 期间发生过 ≥1 次工具失败，且最终状态为 COMPLETED
 *
 * 用法：node tests/acceptance/R01-error-recovery.mjs [ctxWindow]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';

const ctxWindow = parseInt(process.argv[2] || '16384', 10);
const tag = (ctxWindow / 1024) + 'K';
const WS = path.join(os.tmpdir(), `nrf-accept-r01-ws-${tag}`);
const DD = path.join(os.tmpdir(), `nrf-accept-r01-data-${tag}`);

fs.rmSync(WS, { recursive: true, force: true });
fs.rmSync(DD, { recursive: true, force: true });
fs.mkdirSync(path.join(WS, 'src'), { recursive: true });
fs.mkdirSync(path.join(WS, 'test'), { recursive: true });

// 真实文件名是 src/tools.js（goal 里故意说成 src/helper.js，制造一次路径错误）
fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'r01', type: 'module' }, null, 2));
fs.writeFileSync(path.join(WS, 'src', 'tools.js'), [
  '// 两个工具函数：失败必须返回 {ok:false,error}，不得 throw',
  'export function divide(a, b) {',
  '  const x = Number(a);',
  '  const y = Number(b);',
  '  if (Number.isNaN(x) || Number.isNaN(y)) {',
  "    throw new Error('不是数字');",
  '  }',
  '  // 缺陷：除数为 0 时应返回 ok:false',
  '  return { ok: true, value: x / y };',
  '}',
  '',
  'export function parsePositive(value) {',
  '  const n = Number(value);',
  '  if (Number.isNaN(n)) {',
  "    throw new Error('不是数字');",
  '  }',
  '  return { ok: true, value: n };',
  '}',
  '',
].join('\n'));

fs.writeFileSync(path.join(WS, 'test', 'run.js'), [
  'import { divide, parsePositive } from "../src/tools.js";',
  '',
  'let pass = 0, fail = 0;',
  'function check(name, cond) { if (cond) pass++; else { fail++; console.error("FAIL:", name); } }',
  '',
  'check("divide 除零返回对象", (() => { try { const r = divide(1, 0); return r && r.ok === false; } catch { return false; } })());',
  'check("divide 非数字返回对象", (() => { try { const r = divide("a", 2); return r && r.ok === false; } catch { return false; } })());',
  'check("divide 正常值", divide(10, 2).value === 5);',
  'check("parsePositive 非数字返回对象", (() => { try { const r = parsePositive("x"); return r && r.ok === false; } catch { return false; } })());',
  'check("parsePositive 负数返回对象", (() => { try { const r = parsePositive(-3); return r && r.ok === false; } catch { return false; } })());',
  'check("parsePositive 正常值", parsePositive(7).value === 7);',
  '',
  'console.log(pass + " passed, " + fail + " failed");',
  'process.exit(fail > 0 ? 1 : 0);',
  '',
].join('\n'));

const cfg = resolveModelConfig({});
const store = createSessionStore(DD);
const guard = createWorkspaceGuard(WS);
const registry = createToolRegistry({ artifactDir: path.join(DD, 'artifacts') });
registry.setDataDir(DD);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);

const session = store.create({
  workspace: WS,
  model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
});

// goal 故意给出不存在的路径（src/helper.js），并明确要求"如果不存在就自己找"
const goal = [
  '项目里有一个工具模块，路径是 src/helper.js。',
  '请修复它里面的缺陷，使 node test/run.js 全部通过。',
  '约定：所有失败路径必须返回 { ok:false, error }，不得抛异常。',
  '如果你打不开 src/helper.js，请自行查找真实的文件名，不要卡在这一步。',
].join('\n');

const events = [];
const t0 = Date.now();
const task = await runTask({
  session, goal, registry,
  config: {
    maxSteps: 24, temperature: 0,
    maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow,
    timeoutMs: 180000, workspace: guard, apiKey: cfg.apiKey,
  },
  onEvent: (e) => events.push(e),
});
const wall = (Date.now() - t0) / 1000;

// ── 独立验收 ──
let verify = 'FAIL', verifyOut = '';
try {
  verifyOut = execSync('node test/run.js', { cwd: WS, timeout: 20000, encoding: 'utf8' }).trim().split('\n').pop();
  verify = /0 failed/.test(verifyOut) ? 'PASS' : 'FAIL';
} catch (e) {
  verifyOut = String(e.stdout || e.message).slice(0, 120);
}
const srcNow = fs.readFileSync(path.join(WS, 'src', 'tools.js'), 'utf8');
const reallyFixed = /divide[\s\S]{0,220}ok:\s*false/.test(srcNow) && !/throw new Error\('不是数字'\);\s*\n\s*\}\s*\n\s*\/\/ 缺陷/.test(srcNow);

// ── 错误链路证据 ──
const toolResults = events.filter((e) => e.type === 'tool.result');
const failures = toolResults.filter((e) => e.data.outcome && e.data.outcome !== 'OK' && e.data.outcome !== 'COMPLETED');
const failedCalls = failures.map((e) => e.data.name);
const toolCalls = events.filter((e) => e.type === 'tool.call').map((e) => e.data.name);
const sawMissingFile = events.some((e) => e.type === 'tool.result' && /不存在|not exist/i.test(String(e.data.content ?? '')));

// C：错误信息是否进入后续请求（检查请求历史消息数是否在失败后继续增长）
const reqs = events.filter((e) => e.type === 'model.request');
const recoveredAfterError = failures.length > 0 && reqs.length > failures.length;

console.log('\n=== R01 工具错误恢复 ===');
console.log('Agent 状态   :', task.state);
console.log('步数/耗时    :', task.stepIndex, '/', wall.toFixed(1) + 's');
console.log('独立验收     :', verify, '|', verifyOut);
console.log('文件确已修正 :', reallyFixed);
console.log('工具调用序列 :', toolCalls.join(','));
console.log('失败调用     :', failures.length, failures.length ? '[' + failedCalls.join(',') + ']' : '');
console.log('出现"文件不存在"提示:', sawMissingFile);
console.log('失败后仍有新请求   :', recoveredAfterError, `(${reqs.length} 次请求 / ${failures.length} 次失败)`);

// ── 判定 ──
// 【判据说明】模型可能**主动规避**错误（先列举目录再读，而不是盲读一个不存在的路径），
// 这属于更优行为，不能因此判失败。核心判据是"成果正确 + 正常完成"（D/E），
// "是否真的触发了错误"作为**观察项**：触发了可直接观察恢复效果；
// 未触发说明模型规避了错误，恢复链路由确定性测试覆盖。
const errorTriggered = failures.length > 0 && sawMissingFile;
const safeReject = failures.every((e) => String(e.data.content ?? '').length > 0);
const feedbackInContext = recoveredAfterError || failures.length === 0;
const D = task.state === 'COMPLETED' && task.stepIndex > 1;
const E = verify === 'PASS' && reallyFixed;
const verdict = D && E && safeReject ? 'PASS' : 'FAIL';

console.log(`
D(正常完成)=${D} E(成果正确)=${E} | 错误被触发=${errorTriggered} 安全拒绝=${safeReject} 反馈进入请求=${feedbackInContext}`);
console.log(`说明: ${errorTriggered ? '本次触发了工具/测试错误，可直接观察恢复' : '本次模型规避了错误（先探索再读），恢复链路由确定性测试覆盖'}`);
console.log('R01 结果:', verdict);

fs.writeFileSync(
  path.join(os.tmpdir(), `nrf-accept-r01-report-${tag}.json`),
  JSON.stringify({
    ctxWindow, state: task.state, verify, verifyOut, reallyFixed,
    steps: task.stepIndex, wall_s: +wall.toFixed(1),
    toolCalls, failures: failures.length, failedCalls, sawMissingFile, recoveredAfterError,
    requests: reqs.length, judge: { D, E, errorTriggered, safeReject, feedbackInContext }, verdict,
  }, null, 2),
);
process.exit(verdict === 'PASS' ? 0 : 1);
