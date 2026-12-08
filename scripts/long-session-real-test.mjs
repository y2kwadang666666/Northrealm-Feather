/**
 * §NRF-WO-025 §11/§12 修复版长会话真实模型验证（同 session 递增任务）
 *
 * 验证长会话上下文治理（activeTaskId 修复）在真实 Ollama 下生效：
 * 同一 Agent 进程 + 同一 session，连续执行 N 个**内容真实不同**的任务
 * （创建不同文件/不同计算/不同统计），验证：
 *   1. 不再出现 L02 的 253 次 CONTEXT_OVERFLOW（旧任务 user 可换出）
 *   2. 任务持续成功（业务成功率）
 *   3. RSS 增长受控
 *   4. 无失控循环/悬挂
 *
 * 【与原始 L02 区别】任务内容有真实变化（f1..fN 不同文件/不同值），
 *   避免原 L02 重复相同模板导致的 no_progress（§11 L02-R1）。
 *
 * 使用：node scripts/long-session-real-test.mjs --model qwen3.5:9b --tasks 30
 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { stopAllMonitors } from '../runtime/model-health.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function argVal(f) { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null; }
const MODEL = argVal('--model') || 'qwen3.5:9b';
const N = Number(argVal('--tasks') || 30);
const BASE = 'http://127.0.0.1:11434/v1';

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-lsr-ws-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-lsr-data-'));
const store = createSessionStore(dataDir);
const registry = createToolRegistry({ maxOutputChars: 6000, artifactDir: path.join(dataDir, 'artifacts') });
registerFsTools(registry, createWorkspaceGuard(tmpWs));
registerTerminalTools(registry, createWorkspaceGuard(tmpWs));
const session = store.create({ workspace: tmpWs, model: { baseURL: BASE, model: MODEL, contextWindow: 16384, maxOutputTokens: 4096 } });
session.artifactDir = store.artifactDirOf(session.id);
const CFG = { maxSteps: 15, temperature: 0, maxOutputTokens: 4096, contextWindow: 16384, timeoutMs: 120000, workspace: createWorkspaceGuard(tmpWs), model: { baseURL: BASE, model: MODEL } };

// 递增任务：每个任务创建/计算不同的东西（真实变化，非重复模板）
function taskGoal(i) {
  const n = i + 1;
  if (i % 3 === 0) return `创建 file_${n}.js，导出 function double(x) 返回 x*2，并计算 double(${n}) 的值写入 file_${n}.result（只写数字）。`;
  if (i % 3 === 1) return `用 node 计算 ${n * 7} + ${n * 13} 的精确结果，写入 calc_${n}.txt（只写数字）。`;
  return `创建 data_${n}.txt，内容为 "item-${n}" 重复 ${n} 行（每行一个）。然后统计该文件行数写入 count_${n}.txt。`;
}

const stats = { completed: 0, ok: 0, failed: 0, contextOverflow: 0, noProgress: 0, other: 0, totalTokens: 0, totalRequests: 0, failures: [] };
const rss = [];
const log = [];
const record = (l) => log.push(`[${new Date().toISOString().slice(11, 19)}] ${l}`);

async function main() {
  record(`NRF-WO-025 长会话真实验证 model=${MODEL} N=${N} 同session ${tmpWs}`);
  const t0 = Date.now();
  rss.push(process.memoryUsage().rss);
  for (let i = 0; i < N; i++) {
    const goal = taskGoal(i);
    let task;
    try {
      task = await runTask({ session, goal, registry, config: CFG });
    } catch (e) {
      stats.failed++; stats.other++;
      stats.failures.push(`T${i + 1} EXC ${e.message.slice(0, 60)}`);
      continue;
    }
    stats.totalRequests += task.usage?.requests ?? 0;
    stats.totalTokens += task.usage?.total_tokens ?? 0;
    if (i % 5 === 0) rss.push(process.memoryUsage().rss);
    if (task.state === 'COMPLETED') {
      stats.completed++; stats.ok++;
      record(`T${i + 1} COMPLETED ${task.usage?.total_tokens ?? 0}tok`);
    } else {
      stats.completed++; stats.failed++;
      const sr = task.stopReason || '';
      if (sr.includes('CONTEXT_OVERFLOW') || sr.includes('context')) stats.contextOverflow++;
      else if (sr.includes('no_progress')) stats.noProgress++;
      else stats.other++;
      stats.failures.push(`T${i + 1} ${task.state} ${sr.slice(0, 50)}`);
      record(`T${i + 1} ${task.state} ${sr.slice(0, 50)}`);
    }
  }
  rss.push(process.memoryUsage().rss);
  stopAllMonitors();
  const dur = Date.now() - t0;
  const report = {
    model: MODEL, tasks: N, actualDurMs: dur,
    rssStart: rss[0], rssEnd: rss[rss.length - 1], rssDeltaMiB: ((rss[rss.length - 1] - rss[0]) / 1024 / 1024).toFixed(2),
    stats, log,
  };
  const out = path.join(REPO_ROOT, 'docs', `long-session-${MODEL.replace(/:/g, '_')}-${N}tasks.json`);
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(log.join('\n'));
  console.log(`\n=== 长会话真实验证 ${MODEL} ${N}任务 ===`);
  console.log(`实际=${(dur / 1000).toFixed(0)}s 完成=${stats.completed} 成功=${stats.ok} 失败=${stats.failed} context溢出=${stats.contextOverflow} 无进展=${stats.noProgress} 其他=${stats.other}`);
  console.log(`RSS Δ=${report.rssDeltaMiB}MiB 总Token=${stats.totalTokens}`);
  if (stats.failures.length) console.log('失败样例: ' + stats.failures.slice(0, 8).join(' | '));
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); stopAllMonitors(); process.exit(1); });
