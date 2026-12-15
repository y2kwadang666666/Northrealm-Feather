// Long-run stability test: sustained task execution over an extended period.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { runTask, resumeTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { getHealthMonitor, stopAllMonitors, ModelServiceState } from '../runtime/model-health.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS = path.join(__dirname, '..', 'docs');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const n = argv[i+1]; if (n && !n.startsWith('--')) { args[k] = n; i++; } else args[k] = true; }
  }
  return args;
}
const args = parseArgs(process.argv.slice(2));
const MODEL = args.model || 'qwen3.5:9b';
const OLLAMA_HOST = '127.0.0.1';
const OLLAMA_PORT = 11434;

let faultMode = 'none';
const proxy = http.createServer((req, res) => {
  if (faultMode === 'reset') { res.destroy(); return; }
  const fwd = http.request({ host: OLLAMA_HOST, port: OLLAMA_PORT, path: req.url, method: req.method,
    headers: { ...req.headers, host: `${OLLAMA_HOST}:${OLLAMA_PORT}` } }, (up) => {
    res.writeHead(up.statusCode, up.headers); up.pipe(res);
  });
  fwd.on('error', () => res.destroy());
  req.pipe(fwd);
});
await new Promise((r) => proxy.listen(0, OLLAMA_HOST, r));
const PROXY = `http://127.0.0.1:${proxy.address().port}/v1`;
const DIRECT = 'http://127.0.0.1:11434/v1';

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-stability-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-stability-data-'));
const store = createSessionStore(dataDir);
const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, 'artifacts') });
registerFsTools(registry, createWorkspaceGuard(tmpWs));
registerTerminalTools(registry, createWorkspaceGuard(tmpWs));
const session = store.create({ workspace: tmpWs, model: { baseURL: DIRECT, model: MODEL, contextWindow: 32768, maxOutputTokens: 4096 } });
session.artifactDir = store.artifactDirOf(session.id);

const CFG = { maxSteps: 20, temperature: 0, maxOutputTokens: 4096, contextWindow: 32768,
  timeoutMs: 120000, workspace: createWorkspaceGuard(tmpWs), model: { baseURL: PROXY, model: MODEL } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rssNow = () => process.memoryUsage.rss();

const N_TASKS = Number(args.tasks || 10);
const DURATION_MS = Number(args.duration || 0);
const stats = {
  tasksCompleted: 0, tasksBusinessOk: 0, tasksFailed: 0,
  autoResumes: 0, autoResumeSuccess: 0,
  totalRequests: 0, totalTokens: 0,
  modelWaitMs: 0, workMs: 0,
  failures: [], rssSamples: [],
};
const tStart = Date.now();
const isDurationMode = DURATION_MS > 0;
const deadline = tStart + DURATION_MS;
const log = [];
const record = (line) => log.push(`[${new Date().toISOString().slice(11, 19)}] ${line}`);

const TASKS = [
  '创建 lib/utils.js，导出 function clamp(v, lo, hi) 返回 v 夹在 [lo, hi] 区间。创建 lib/utils.test.js 用 node:assert 测试 clamp(5,0,10)===5、clamp(-1,0,10)===0、clamp(20,0,10)===10，运行 node lib/utils.test.js 应无输出。',
  '在 lib/utils.js 新增 function mean(arr) 返回数组均值（空数组返回 0）。更新 lib/utils.test.js 增加 mean([1,2,3])===2、mean([])===0 测试。运行 node lib/utils.test.js 验证全部通过。',
  '创建 app.js，导入 lib/utils 的 clamp 和 mean，计算 clamp(15, 0, 10) + mean([10,20]) 并打印结果（应为 15）。运行 node app.js 确认输出 15。',
  '读取 lib/utils.js 和 lib/utils.test.js，确认 clamp 和 mean 都正确实现且测试通过。运行 node lib/utils.test.js 确认。',
  '在 lib/utils.js 新增 function sum(arr) 返回数组求和（空数组返回 0）。更新 lib/utils.test.js 增加 sum([1,2,3])===6 测试。运行 node lib/utils.test.js 验证。',
  '创建 README.md，描述本项目结构：lib/utils.js（clamp/mean/sum 三个函数）、lib/utils.test.js（测试）、app.js（入口）。保持简洁。',
  '读取所有文件（README.md、lib/utils.js、lib/utils.test.js、app.js），确认项目结构完整且测试通过。运行 node lib/utils.test.js 确认。',
  '在 app.js 增加一行：打印 mean([1,2,3,4]) 的值（应为 2.5）。运行 node app.js 确认输出包含 2.5。',
  '运行 node lib/utils.test.js 确认所有测试通过。如果失败，定位问题并修复。',
  '最终综合验证：读取所有文件，确认 lib/utils.js 有 clamp/mean/sum 三个函数、测试文件覆盖全部、app.js 能运行。总结项目结构和测试结果。',
];

async function runTaskWithRecovery(goal, label) {
  const t0 = Date.now();
  stats.rssSamples.push(rssNow());
  let task;
  try {
    task = await runTask({ session, goal, registry, config: CFG });
  } catch (e) {
    stats.tasksFailed++;
    stats.failures.push(`${label}: ${e.message}`);
    record(`${label} ERROR: ${e.message}`);
    return { ok: false };
  }
  stats.totalRequests += task.usage?.requests ?? 0;
  stats.totalTokens += task.usage?.total_tokens ?? 0;

  if (task.state === 'WAITING' || task.state === 'INTERRUPTED') {
    record(`${label} → ${task.state} (${task.stopReason}), 等待模型恢复...`);
    const wStart = Date.now();
    const monitor = getHealthMonitor(PROXY, MODEL);
    for (let i = 0; i < 15; i++) {
      await sleep(2000);
      if (monitor.state === ModelServiceState.AVAILABLE) break;
    }
    stats.modelWaitMs += Date.now() - wStart;
    stats.autoResumes++;
    try {
      const resumed = await resumeTask({ session, task, registry, config: CFG });
      stats.workMs += Date.now() - t0;
      stats.totalRequests += resumed.usage?.requests ?? 0;
      stats.totalTokens += resumed.usage?.total_tokens ?? 0;
      stats.autoResumeSuccess++;
      const ok = resumed.state === 'COMPLETED';
      stats.tasksCompleted++; if (ok) stats.tasksBusinessOk++;
      record(`${label} 恢复→${resumed.state} (${Date.now()-t0}ms)`);
      return { ok };
    } catch (e) {
      stats.tasksFailed++;
      stats.failures.push(`${label} resume: ${e.message}`);
      record(`${label} 恢复失败: ${e.message}`);
      return { ok: false };
    }
  }

  const dur = Date.now() - t0;
  stats.workMs += dur;
  stats.tasksCompleted++;
  const ok = task.state === 'COMPLETED';
  if (ok) stats.tasksBusinessOk++;
  else { stats.tasksFailed++; stats.failures.push(`${label}: state=${task.state} stopReason=${task.stopReason}`); }
  record(`${label} → ${task.state} (${dur}ms) ${task.usage?.total_tokens ?? 0}tok`);
  return { ok };
}

if (isDurationMode) {
  record(`长周期稳定性测试开始: model=${MODEL} duration=${DURATION_MS}ms ws=${tmpWs}`);
} else {
  record(`阶段 D 稳定性测试开始: model=${MODEL} tasks=${N_TASKS} ws=${tmpWs}`);
}

const FAULT_AT = 4;
const FAULT_DURATION_MS = 8000;
let faultTimer = null;
let i = 0;
while (true) {
  if (isDurationMode) {
    if (Date.now() >= deadline) {
      record(`达到持续时间 ${DURATION_MS}ms，停止执行`);
      break;
    }
    if (i % 10 === 0) stats.rssSamples.push(rssNow());
  } else {
    if (i >= Math.min(N_TASKS, TASKS.length)) break;
  }
  const label = `T${i + 1}`;
  if (isDurationMode && i > 0 && i % 5 === 0) {
    faultMode = 'reset';
    record(`${label} 前注入模型中断（reset，持续 ${FAULT_DURATION_MS}ms）`);
    faultTimer = setTimeout(() => { faultMode = 'none'; record(`故障窗口结束`); }, FAULT_DURATION_MS);
  } else if (!isDurationMode && i === FAULT_AT) {
    faultMode = 'reset';
    record(`${label} 前注入模型中断（reset，持续 ${FAULT_DURATION_MS}ms）`);
    faultTimer = setTimeout(() => { faultMode = 'none'; record(`故障窗口结束，模型服务已恢复`); }, FAULT_DURATION_MS);
  }
  const goal = TASKS[i % TASKS.length];
  await runTaskWithRecovery(goal, label);
  i++;
  if (!isDurationMode) break;
}
if (faultTimer) clearTimeout(faultTimer);

stats.rssSamples.push(rssNow());
const totalDur = Date.now() - tStart;
record(`稳定性测试完成: 总耗时=${totalDur}ms 工作=${stats.workMs}ms 模型等待=${stats.modelWaitMs}ms`);
record(`RSS: 首=${stats.rssSamples[0]} 末=${stats.rssSamples[stats.rssSamples.length - 1]} Δ=${stats.rssSamples[stats.rssSamples.length - 1] - stats.rssSamples[0]}`);
record(`任务: 完成=${stats.tasksCompleted} 业务成功=${stats.tasksBusinessOk} 失败=${stats.tasksFailed} 自动恢复=${stats.autoResumes}/${stats.autoResumeSuccess}`);
record(`Token: 总=${stats.totalTokens} 请求=${stats.totalRequests}`);
if (isDurationMode) {
  record(`长周期: 实际运行=${totalDur}ms (目标=${DURATION_MS}ms) 完成率=${(totalDur / DURATION_MS * 100).toFixed(1)}%`);
}
if (stats.failures.length) record(`失败详情: ${JSON.stringify(stats.failures)}`);

const files = ['lib/utils.js', 'lib/utils.test.js', 'app.js', 'README.md'];
const finalOk = files.every((f) => fs.existsSync(path.join(tmpWs, f)));
let finalTest = false;
try {
  execSync('node lib/utils.test.js', { cwd: tmpWs, timeout: 15000, stdio: 'pipe' });
  finalTest = true;
} catch { /* test failed */ }
record(`最终文件验收: files=${finalOk} test=${finalTest}`);

stopAllMonitors();
proxy.close();
const report = {
  model: MODEL, base: DIRECT, tasks: N_TASKS,
  durationMs: isDurationMode ? DURATION_MS : 0,
  actualDurMs: totalDur,
  stats, finalOk, finalTest, log,
  rssStart: stats.rssSamples[0], rssEnd: stats.rssSamples[stats.rssSamples.length - 1],
  rssDelta: stats.rssSamples[stats.rssSamples.length - 1] - stats.rssSamples[0],
  businessRate: stats.tasksCompleted ? (stats.tasksBusinessOk / stats.tasksCompleted).toFixed(3) : '0',
  passRate: stats.tasksCompleted ? (stats.tasksBusinessOk / stats.tasksCompleted * 100).toFixed(1) : '0',
};
fs.mkdirSync(DOCS, { recursive: true });
const outFile = isDurationMode
  ? path.join(DOCS, `stability-${MODEL.replace(/:/g, '_')}-${Math.round(DURATION_MS / 60000)}min.json`)
  : path.join(DOCS, 'stability-results.json');
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(log.join('\n'));
if (isDurationMode) {
  console.log(`\n=== 长周期 ${Math.round(DURATION_MS / 60000)}min: 实际=${Math.round(totalDur / 60000)}min 任务=${stats.tasksCompleted} 业务成功=${stats.tasksBusinessOk} 失败=${stats.tasksFailed} 通过率=${report.passRate}% RSSΔ=${report.rssDelta}KB ===`);
} else {
  console.log(`\n=== 业务成功率: ${report.businessRate} 最终验收: files=${finalOk} test=${finalTest} RSSΔ=${report.rssDelta} ===`);
}
console.log(`报告: ${outFile}`);
