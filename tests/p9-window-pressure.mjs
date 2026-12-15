/**
 * §P9.4: 有限窗口真实上下文压力测试
 * 在 256K Q4 KV 后端上，用 16K 逻辑窗口跑产生真实上下文压力的多步骤开发任务。
 * 任务设计（产生真实压力，非几百 token 简单任务）：
 * 1. 创建多文件项目（src/utils.js + src/main.js + test/utils.test.js）
 * 2. 跨文件修改（改 utils 后 main 需适配）
 * 3. 运行测试 + 修复失败
 * 4. 早期约束保持（第一轮约定的命名规范在后续仍有效）
 * 观察：实际上下文预算 / 最大请求 Token / 裁剪压缩次数 / 早期约束保留 / 已完成工作不重复 / 最终正确率 / 总 Token / cached_tokens。
 * 严格区分：这是逻辑 16K 窗口测试，非物理 KV 配置测试。
 */
// §NRF-WO-034-R1 §七 E：整体超时保护——环境依赖测试（真实模型端点）在模型服务不可用时
// 不得无限等待。本文件是脚本式（非 node:test），用顶层看门狗兜底：
// 若三轮任务超过 600s 仍未完成（真实模型服务全部离线），强制退出，
// 避免挂死整个测试套件。各轮仍有自己的 timeoutMs（180s）。
setTimeout(() => {
  console.error('P9 窗口压力整体超时（600s）——真实模型服务不可用，强制退出（§七 E 不无限等待）');
  process.exit(1);
}, 600000).unref?.();

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { execSync } from 'node:child_process';

// 独立验收：真实运行测试文件，退出码 0 = 通过
function runTestFile(ws) {
  try {
    execSync('node test/utils.test.js', { cwd: ws, timeout: 15000, stdio: 'pipe' });
    return true;
  } catch { return false; }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// §NRF-WO-023 §15: 模型端点参数化——默认 8080 基线，可用 FEATHER_TEST_MODEL_BASE/FEATHER_TEST_MODEL 覆盖
const BASE = process.env.FEATHER_TEST_MODEL_BASE || 'http://127.0.0.1:8080/v1';
const MODEL = process.env.FEATHER_TEST_MODEL || 'ALI QWEN4';
const WINDOW = 16384; // 16K 逻辑窗口

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-p9-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-p9-data-'));
const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  const icon = { PASS: '✅', FAIL: '❌', PARTIAL: '⬜' }[status] ?? '?';
  console.log(`${icon} ${id} ${name} — ${status}`);
  if (detail) console.log(`     ${detail}`);
}

const store = createSessionStore(dataDir);
const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, 'artifacts') });
registerFsTools(registry, createWorkspaceGuard(tmpWs));
registerTerminalTools(registry, createWorkspaceGuard(tmpWs));
const session = store.create({ workspace: tmpWs, model: { baseURL: BASE, model: MODEL, contextWindow: WINDOW, maxOutputTokens: 4096 } });
session.artifactDir = store.artifactDirOf(session.id);

//  第一轮：创建多文件项目（建立早期约束）
const GOAL1 = `创建一个小项目：
1. src/utils.js 导出函数 double(n) 返回 n*2，函数命名必须用驼峰。
2. src/main.js 导入 double 并调用 double(21) 打印结果。
3. test/utils.test.js 用 node:assert 测试 double(5)===10 和 double(0)===0，运行方式：node test/utils.test.js 应无输出（断言通过）。
所有函数命名必须使用驼峰命名法（这是本项目约束）。完成后用 node test/utils.test.js 验证。`;

console.log('── 第一轮：创建多文件项目（16K 窗口）──');
const t0 = Date.now();
let task;
try {
  task = await runTask({
    session, goal: GOAL1, registry,
    config: {
      maxSteps: 20, temperature: 0, maxOutputTokens: 4096,
      contextWindow: WINDOW, timeoutMs: 180000,
      workspace: createWorkspaceGuard(tmpWs), model: { baseURL: BASE, model: MODEL },
    },
  });
} catch (e) {
  record('P9-R1', '第一轮创建', 'FAIL', e.message);
  process.exit(1);
}
const dur1 = Date.now() - t0;
const filesAfter1 = ['src/utils.js', 'src/main.js', 'test/utils.test.js'].every((f) =>
  fs.existsSync(path.join(tmpWs, f)));
const testPass1 = runTestFile(tmpWs);
record('P9-R1', '第一轮创建多文件项目', (task.state === 'COMPLETED' && filesAfter1 && testPass1) ? 'PASS' : 'FAIL',
  `state=${task.state} files=${filesAfter1} test=${testPass1} steps=${task.stepIndex} dur=${dur1}ms usage=${JSON.stringify(task.usage?.total_tokens ?? 0)}tok`);

//  第二轮：跨文件修改 + 早期约束保持
const GOAL2 = `修改 src/utils.js：新增函数 square(n) 返回 n*n（保持驼峰命名）。然后修改 src/main.js 使其也调用 square(7) 并打印。再在 test/utils.test.js 中新增 square(3)===9 的测试。运行 node test/utils.test.js 验证全部通过。注意：保持本项目驼峰命名约束。`;

console.log('\n── 第二轮：跨文件修改 + 早期约束（同会话累积）──');
const t1 = Date.now();
let task2;
try {
  task2 = await runTask({
    session, goal: GOAL2, registry,
    config: {
      maxSteps: 20, temperature: 0, maxOutputTokens: 4096,
      contextWindow: WINDOW, timeoutMs: 180000,
      workspace: createWorkspaceGuard(tmpWs), model: { baseURL: BASE, model: MODEL },
    },
  });
} catch (e) {
  record('P9-R2', '第二轮修改', 'FAIL', e.message);
}
const dur2 = Date.now() - t1;
const filesAfter2 = ['src/utils.js', 'src/main.js', 'test/utils.test.js'].every((f) =>
  fs.existsSync(path.join(tmpWs, f)));
const hasSquare = (() => {
  const utils = fs.readFileSync(path.join(tmpWs, 'src/utils.js'), 'utf8');
  const main = fs.readFileSync(path.join(tmpWs, 'src/main.js'), 'utf8');
  return /square/.test(utils) && /square\(7\)/.test(main);
})();
const testPass2 = runTestFile(tmpWs);
// 早期约束保持：第二轮应继续用驼峰（square 而非 sq）
const camelCaseKept = /function square/.test(fs.readFileSync(path.join(tmpWs, 'src/utils.js'), 'utf8'));
record('P9-R2', '第二轮跨文件修改+约束保持', (task2.state === 'COMPLETED' && filesAfter2 && hasSquare && testPass2 && camelCaseKept) ? 'PASS' : 'FAIL',
  `state=${task2.state} square=${hasSquare} test=${testPass2} camelKept=${camelCaseKept} steps=${task2.stepIndex} dur=${dur2}ms usage=${JSON.stringify(task2.usage?.total_tokens ?? 0)}tok`);

//  第三轮：测试失败修复（真实压力）
const GOAL3 = `运行 node test/utils.test.js。如果有测试失败，修复 src/utils.js 或 test/utils.test.js 使全部测试通过。运行验证。`;

console.log('\n── 第三轮：运行测试 + 修复（真实压力）──');
const t2 = Date.now();
let task3;
try {
  task3 = await runTask({
    session, goal: GOAL3, registry,
    config: {
      maxSteps: 20, temperature: 0, maxOutputTokens: 4096,
      contextWindow: WINDOW, timeoutMs: 180000,
      workspace: createWorkspaceGuard(tmpWs), model: { baseURL: BASE, model: MODEL },
    },
  });
} catch (e) {
  record('P9-R3', '第三轮修复', 'FAIL', e.message);
}
const dur3 = Date.now() - t2;
const testPass3 = runTestFile(tmpWs);
record('P9-R3', '第三轮测试验证/修复', (task3.state === 'COMPLETED' && testPass3) ? 'PASS' : 'FAIL',
  `state=${task3.state} test=${testPass3} steps=${task3.stepIndex} dur=${dur3}ms usage=${JSON.stringify(task3.usage?.total_tokens ?? 0)}tok`);

//  汇总
const totalTokens = [task, task2, task3].reduce((s, t) => s + (t.usage?.total_tokens ?? 0), 0);
const totalCached = [task, task2, task3].reduce((s, t) => s + (t.usage?.cached_tokens ?? 0), 0);
const maxSteps = Math.max(task.stepIndex, task2?.stepIndex ?? 0, task3?.stepIndex ?? 0);
const allPass = [task, task2, task3].every((t) => t.state === 'COMPLETED');
const finalTestPass = testPass3;

console.log('\n=== P9 有限窗口压力汇总 ===');
console.log(`窗口=${WINDOW} 后端=256K Q4 KV (逻辑窗口测试, 非物理KV测试)`);
console.log(`三轮全完成=${allPass} 最终测试通过=${finalTestPass} 总Token=${totalTokens} 缓存Token=${totalCached} 最大步数=${maxSteps}`);
console.log(JSON.stringify(results, null, 2));
