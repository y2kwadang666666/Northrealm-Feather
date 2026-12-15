// Tests for R01-error-recovery.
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

let verify = 'FAIL', verifyOut = '';
try {
  verifyOut = execSync('node test/run.js', { cwd: WS, timeout: 20000, encoding: 'utf8' }).trim().split('\n').pop();
  verify = /0 failed/.test(verifyOut) ? 'PASS' : 'FAIL';
} catch (e) {
  verifyOut = String(e.stdout || e.message).slice(0, 120);
}
const srcNow = fs.readFileSync(path.join(WS, 'src', 'tools.js'), 'utf8');
const reallyFixed = /divide[\s\S]{0,220}ok:\s*false/.test(srcNow) && !/throw new Error\('不是数字'\);\s*\n\s*\}\s*\n\s*\/\/ 缺陷/.test(srcNow);

const toolResults = events.filter((e) => e.type === 'tool.result');
const failures = toolResults.filter((e) => e.data.outcome && e.data.outcome !== 'OK' && e.data.outcome !== 'COMPLETED');
const failedCalls = failures.map((e) => e.data.name);
const toolCalls = events.filter((e) => e.type === 'tool.call').map((e) => e.data.name);
const sawMissingFile = events.some((e) => e.type === 'tool.result' && /不存在|not exist/i.test(String(e.data.content ?? '')));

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
