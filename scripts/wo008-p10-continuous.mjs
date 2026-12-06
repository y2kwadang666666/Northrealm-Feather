/**
 * NRF-WO-008 §P10: 连续工作与资源稳定性测试
 * 有实际工作内容的连续运行，纳入模型中断场景。
 * 内容：多步骤开发任务序列 + 一次模型中断（故障注入）+ 等待恢复 + 自动继续 + 后续新任务。
 * 记录：实际工作时长 / 模型等待时长 / 完成任务数 / 业务成功数 / 失败数及原因 / 自动恢复次数 /
 *       恢复成功次数 / 重复工具执行次数 / 模型请求次数 / 总Token / RSS变化 / 活跃连接 / 未完成任务状态。
 * 注意：不能将长时间等待模型上线计为有效工作时间。
 */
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
const REAL_BASE = 'http://127.0.0.1:8080/v1';
const MODEL = 'ALI QWEN4';

// ── 故障注入代理 ──
let faultMode = 'none';
const proxy = http.createServer((req, res) => {
  if (faultMode === 'reset') { res.destroy(); return; }
  const fwd = http.request({ host: '127.0.0.1', port: 8080, path: req.url, method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:8080' } }, (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); });
  req.pipe(fwd);
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const PROXY = `http://127.0.0.1:${proxy.address().port}/v1`;

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-p10-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-p10-data-'));
const store = createSessionStore(dataDir);
const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, 'artifacts') });
registerFsTools(registry, createWorkspaceGuard(tmpWs));
registerTerminalTools(registry, createWorkspaceGuard(tmpWs));
const session = store.create({ workspace: tmpWs, model: { baseURL: PROXY, model: MODEL, contextWindow: 32768, maxOutputTokens: 4096 } });
session.artifactDir = store.artifactDirOf(session.id);

const CFG = { maxSteps: 15, temperature: 0, maxOutputTokens: 4096, contextWindow: 32768,
  timeoutMs: 120000, workspace: createWorkspaceGuard(tmpWs), model: { baseURL: PROXY, model: MODEL } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stats = {
  tasksCompleted: 0, tasksBusinessOk: 0, tasksFailed: 0,
  autoResumes: 0, autoResumeSuccess: 0,
  totalRequests: 0, totalTokens: 0, totalCached: 0,
  modelWaitMs: 0, workMs: 0,
  failures: [],
};
const rssStart = process.memoryUsage.rss();
const tStart = Date.now();
const log = [];

function rssNow() { return process.memoryUsage.rss(); }
function record(line) { log.push(`[${new Date().toISOString().slice(11, 19)}] ${line}`); }

async function run(goal, label) {
  const t0 = Date.now();
  let task;
  try {
    task = await runTask({ session, goal, registry, config: CFG });
  } catch (e) {
    stats.tasksFailed++; stats.failures.push(`${label}: ${e.message}`);
    record(`${label} ERROR: ${e.message}`);
    return { ok: false };
  }
  const dur = Date.now() - t0;
  stats.totalRequests += task.usage?.requests ?? 0;
  stats.totalTokens += task.usage?.total_tokens ?? 0;
  stats.totalCached += task.usage?.cached_tokens ?? 0;

  if (task.state === 'WAITING') {
    // 模型中断 → 等待恢复
    record(`${label} → WAITING (${task.stopReason}), 等待模型恢复...`);
    const wStart = Date.now();
    faultMode = 'none'; // 恢复服务
    const monitor = getHealthMonitor(PROXY, MODEL);
    // 轮询等待恢复（最多 30s）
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
      stats.totalCached += resumed.usage?.cached_tokens ?? 0;
      stats.autoResumeSuccess++;
      const ok = resumed.state === 'COMPLETED';
      stats.tasksCompleted++; if (ok) stats.tasksBusinessOk++;
      record(`${label} 恢复→${resumed.state} result=${(resumed.result || '').slice(0, 60)}`);
      return { ok };
    } catch (e) {
      stats.tasksFailed++; stats.failures.push(`${label} resume: ${e.message}`);
      record(`${label} 恢复失败: ${e.message}`);
      return { ok: false };
    }
  }

  stats.workMs += dur;
  stats.tasksCompleted++;
  const ok = task.state === 'COMPLETED';
  if (ok) stats.tasksBusinessOk++;
  else { stats.tasksFailed++; stats.failures.push(`${label}: state=${task.state}`); }
  record(`${label} → ${task.state} (${dur}ms) ${task.usage?.total_tokens ?? 0}tok`);
  return { ok };
}

// ── 任务序列（有实际工作内容）──
record('P10 连续工作开始');

// T1: 创建工具库
await run('创建 lib/math.js 导出 add(a,b) 和 mul(a,b)。创建 lib/math.test.js 用 node:assert 测试 add(1,2)===3 和 mul(3,4)===12，运行 node lib/math.test.js 应无输出。', 'T1 创建工具库');

// T2: 扩展
await run('在 lib/math.js 新增 div(a,b) 返回 a/b（b=0 抛错）。更新 lib/math.test.js 增加 div(10,2)===5 测试。运行 node lib/math.test.js 验证。', 'T2 扩展 div');

// T3: 模型中断 + 恢复
faultMode = 'reset';
await run('运行 node lib/math.test.js 确认所有测试通过，报告结果。', 'T3 中断恢复');
faultMode = 'none';

// T4: 后续新任务
await run('创建 app.js 导入 lib/math 的 add，计算 add(100, 23) 并打印。运行 node app.js 应打印 123。', 'T4 后续任务');

// T5: 综合
await run('读取所有文件，确认 math.js 有 add/mul/div 三个函数且都正确导出，确认所有测试通过。总结项目结构。', 'T5 综合验证');

// ── 资源审计 ──
const rssEnd = rssNow();
const totalDur = Date.now() - tStart;
record(`P10 完成: 总耗时=${totalDur}ms 工作=${stats.workMs}ms 等待=${stats.modelWaitMs}ms`);
record(`RSS: ${rssStart} → ${rssEnd} (Δ=${rssEnd - rssStart})`);
record(`任务: 完成=${stats.tasksCompleted} 业务成功=${stats.tasksBusinessOk} 失败=${stats.tasksFailed} 自动恢复=${stats.autoResumes}/${stats.autoResumeSuccess}`);
record(`Token: 总=${stats.totalTokens} 缓存=${stats.totalCached} 请求=${stats.totalRequests}`);
if (stats.failures.length) record(`失败详情: ${JSON.stringify(stats.failures)}`);

// 最终文件验收
const finalOk = ['lib/math.js', 'lib/math.test.js', 'app.js'].every((f) => fs.existsSync(path.join(tmpWs, f)));
const finalTest = (() => { try { execSync('node lib/math.test.js', { cwd: tmpWs, timeout: 15000, stdio: 'pipe' }); return true; } catch { return false; } })();
record(`最终文件验收: files=${finalOk} test=${finalTest}`);

stopAllMonitors();
proxy.close();
const report = { stats, rssStart, rssEnd, totalDur, finalOk, finalTest, log };
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'audits', 'NRF-WO-008-P10-CONTINUOUS.json'), JSON.stringify(report, null, 2));
console.log(log.join('\n'));
console.log(`\n=== P10 业务成功率: ${stats.tasksBusinessOk}/${stats.tasksCompleted} 最终验收: files=${finalOk} test=${finalTest} ===`);
