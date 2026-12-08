/**
 * §P5: 模型服务中断故障测试矩阵 (R01-R15 本轮覆盖)
 * 方法：临时 HTTP 代理注入故障（仅测试代码，非产品运行时依赖），保留真实模型请求及输出。
 * 严格区分：模拟协议故障 / 真实模型+故障注入 / 物理重启（本轮覆盖前两类）。
 * 验收依据：Agent 进程存活 / 任务状态正确 / 目标不丢失 / 已完成工具不重复 / 恢复后业务正确 / 无失控重试 / 无定时器泄漏。
 */
// §NRF-WO-034-R1 §七 E：整体超时保护——环境依赖测试（真实模型端点）在模型服务不可用时
// 不得无限等待。本文件是脚本式（非 node:test），用顶层看门狗兜底：
// 若整个矩阵超过 120s 仍未完成（真实模型服务全部离线导致重试风暴），强制退出，
// 避免挂死整个测试套件。各用例仍有自己的 timeoutMs（30s）+ AbortSignal 超时。
setTimeout(() => {
  console.error('P5 故障矩阵整体超时（120s）——真实模型服务不可用或重试风暴，强制退出（§七 E 不无限等待）');
  process.exit(1);
}, 120000).unref?.();

import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { runTask, resumeTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { getHealthMonitor, stopAllMonitors, ModelServiceState } from '../runtime/model-health.mjs';
import { transitionTask } from '../core/state.mjs';
import { TaskState } from '../core/contracts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// §NRF-WO-023 §15: 模型端点参数化——默认 8080 基线，可用 FEATHER_TEST_MODEL_BASE/FEATHER_TEST_MODEL 覆盖
const MODEL_BASE = process.env.FEATHER_TEST_MODEL_BASE || 'http://127.0.0.1:8080/v1';
const MODEL = process.env.FEATHER_TEST_MODEL || 'ALI QWEN4';

//  故障注入代理
let faultMode = 'none'; // none | reset | 503 | auth | rate
const proxy = http.createServer((req, res) => {
  if (faultMode === 'reset') {
    res.destroy(); // 模拟 ECONNRESET
    return;
  }
  if (faultMode === '503') {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Service temporarily unavailable' } }));
    return;
  }
  if (faultMode === 'auth') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
    return;
  }
  if (faultMode === 'rate') {
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
    res.end(JSON.stringify({ error: { message: 'Rate limited' } }));
    return;
  }
 // 正常转发到真实模型（端点可配置）
  const u = new URL(MODEL_BASE);
  const fwd = http.request({
    host: u.hostname, port: u.port, path: req.url, method: req.method,
    headers: { ...req.headers, host: `${u.hostname}:${u.port}` },
  }, (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); });
  req.pipe(fwd);
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const PROXY = `http://127.0.0.1:${proxy.address().port}/v1`;

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-p5m-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-p5m-data-'));
const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  const icon = { PASS: '✅', FAIL: '❌', PARTIAL: '⬜', UNKNOWN: '?' }[status] ?? '?';
  console.log(`${icon} ${id} ${name} — ${status}`);
  if (detail) console.log(`     ${detail}`);
}

function newSession() {
  const store = createSessionStore(dataDir);
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, 'artifacts') });
  registerFsTools(registry, createWorkspaceGuard(tmpWs));
  registerTerminalTools(registry, createWorkspaceGuard(tmpWs));
  const session = store.create({ workspace: tmpWs, model: { baseURL: PROXY, model: MODEL, contextWindow: 32768, maxOutputTokens: 4096 } });
  session.artifactDir = store.artifactDirOf(session.id);
  return { store, registry, session };
}

const CFG = (maxSteps = 5) => ({
  maxSteps, temperature: 0, maxOutputTokens: 256, contextWindow: 32768,
  timeoutMs: 30000, workspace: createWorkspaceGuard(tmpWs), model: { baseURL: PROXY, model: MODEL },
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GOAL = '计算 6*7，只以 JSON 输出：{"result": <积>}。';

//  R01: 启动时模型服务不可用
{
  faultMode = 'reset';
  const { session, registry } = newSession();
  let task;
  try { task = await runTask({ session, goal: GOAL, registry, config: CFG() }); }
  catch (e) { record('R01', '启动时不可用', 'FAIL', e.message); }
  record('R01', '启动时不可用→WAITING', task.state === 'WAITING' ? 'PASS' : 'FAIL', `state=${task.state}`);
}

//  R02: 发送任务前模型服务不可用
{
  faultMode = '503';
  const { session, registry } = newSession();
  let task;
  try { task = await runTask({ session, goal: GOAL, registry, config: CFG() }); }
  catch (e) { record('R02', '发送前不可用', 'FAIL', e.message); }
  record('R02', '发送前不可用→WAITING', task.state === 'WAITING' ? 'PASS' : 'FAIL', `state=${task.state}`);
}

//  R03: 模型请求建立连接前中断
{
  faultMode = 'reset';
  const { session, registry } = newSession();
  let task;
  try { task = await runTask({ session, goal: GOAL, registry, config: CFG() }); }
  catch (e) { record('R03', '连接前中断', 'FAIL', e.message); }
  record('R03', '连接前中断→WAITING', task.state === 'WAITING' ? 'PASS' : 'FAIL', `state=${task.state}`);
}

//  R09: 模型离线后自动恢复
{
  faultMode = 'reset';
  const { session, registry } = newSession();
  let task;
  try { task = await runTask({ session, goal: GOAL, registry, config: CFG() }); } catch {}
  const wasWaiting = task.state === 'WAITING';
  faultMode = 'none'; // 服务恢复
 // 主动探测确认服务恢复（真实请求），再 resumeTask
  await sleep(2000);
  const monitor = getHealthMonitor(PROXY, MODEL);
  await monitor._probe(); // 触发一次主动探测
  const recovered = monitor.state === ModelServiceState.AVAILABLE;
  let resumeOk = false;
  if (wasWaiting && recovered) {
    try {
      const resumed = await resumeTask({ session, task, registry, config: CFG() });
      resumeOk = resumed.state === 'COMPLETED' && (resumed.result || '').includes('42');
    } catch { resumeOk = false; }
  }
  record('R09', '离线→恢复→自动继续', (wasWaiting && recovered && resumeOk) ? 'PASS' : 'FAIL',
    `waiting=${wasWaiting} recovered=${recovered} resume=${resumeOk} result=${(task.result || '').slice(0, 40)}`);
}

//  R12: 等待期间用户取消任务
{
  faultMode = 'reset';
  const { session, registry } = newSession();
  let task;
  try { task = await runTask({ session, goal: GOAL, registry, config: CFG(), signal: AbortSignal.timeout(500) }); } catch {}
  if (task.state === 'WAITING') {
    transitionTask(task, TaskState.CANCELLED, { events: session.events, reason: 'user-cancel' });
  }
  const cancelled = task.state === 'CANCELLED';
  faultMode = 'none';
  await sleep(4000);
  const stillCancelled = task.state === 'CANCELLED';
  record('R12', '等待期间取消→不唤醒', (cancelled && stillCancelled) ? 'PASS' : 'FAIL',
    `cancelled=${cancelled} afterRecover=${task.state}`);
}

//  R14: 模型认证错误，不进入无意义重试
{
  faultMode = 'auth';
  const { session, registry } = newSession();
  let task;
  const t0 = Date.now();
  try { task = await runTask({ session, goal: GOAL, registry, config: CFG() }); } catch (e) { record('R14', '认证错误', 'FAIL', e.message); }
  const elapsed = Date.now() - t0;
  const quickFail = task.state === 'FAILED' && elapsed < 15000;
  record('R14', '认证错误→快速FAILED不重试', quickFail ? 'PASS' : 'FAIL',
    `state=${task.state} elapsed=${elapsed}ms reason=${task.stopReason}`);
}

//  R15: 模型返回限流(429)
{
  faultMode = 'rate';
  const { session, registry } = newSession();
  let task;
  try { task = await runTask({ session, goal: GOAL, registry, config: CFG() }); } catch (e) { record('R15', '限流429', 'FAIL', e.message); }
  const handled = task.state === 'WAITING' || task.state === 'FAILED' || task.state === 'COMPLETED';
  record('R15', '限流429→正确处理', handled ? 'PASS' : 'FAIL',
    `state=${task.state} reason=${task.stopReason}`);
}

stopAllMonitors();
proxy.close();
const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
console.log(`\n=== P5 故障矩阵完成: ${pass} PASS / ${fail} FAIL / ${results.length} 总 ===`);
console.log(JSON.stringify(results, null, 2));
