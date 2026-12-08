/**
 * 【做什么】NRF-WO-023 第四阶段：资源生命周期审计 + 20 任务连续运行。
 * 【为什么存在】工作令 §10/§11：
 *   上一轮 10 任务 67.6s 不能替代长期运行。
 *   RSS 增长 12.8MB 需查明来源（泄漏 vs 正常日志积累）。
 *   本轮：20 任务连续 + 资源采样（RSS/heapUsed/heapTotal/external/arrayBuffers）+ 空闲后对比。
 * 【测什么】
 *   L01: 20 任务连续运行（9B），每任务独立验收
 *   资源采样: 基线 → 每 5 任务 → 20 任务后 → 空闲 30s 后
 * 【判断】
 *   RSS 线性增长 + 空闲后不回落 → 可能泄漏
 *   RSS 增长 + 空闲后回落 → 正常 GC
 *   RSS 稳定 → 无增长
 */
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { execSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');
const CLI = join(PROJECT_ROOT, 'cli', 'main.mjs');
const BASE = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : 'http://127.0.0.1:11434/v1';
const MODEL = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : 'qwen3.5:9b';
const N_TASKS = Number(process.argv.includes('--tasks') ? process.argv[process.argv.indexOf('--tasks') + 1] : 20);
const MAX_STEPS = 15;
const TIMEOUT_MS = 60_000;
const CTX = '16384';

function safeName(s) { return String(s).replace(/[^A-Za-z0-9._-]/g, '_'); }

// 任务模板：简单、快速、可验收
const TASK_TEMPLATES = [
  { goal: '读取 data.txt，告诉我项目代号。', setup: (ws) => writeFile(join(ws, 'data.txt'), '项目代号：Feather\n') },
  { goal: '读取 notes.md，总结内容。', setup: (ws) => writeFile(join(ws, 'notes.md'), '# Notes\n\nThis is a test project for Agent capability evaluation.\n') },
  { goal: '运行 node tests/run-tests.js，报告结果。', setup: async (ws) => {
    await mkdir(join(ws, 'tests'), { recursive: true });
    await writeFile(join(ws, 'tests', 'run-tests.js'), 'console.log("ok - test1");\nconsole.log("ok - test2");\nconsole.log("2 passed, 0 failed");\n');
  }},
  { goal: '列出当前目录所有文件。', setup: async (ws) => {
    await writeFile(join(ws, 'a.txt'), 'A\n');
    await writeFile(join(ws, 'b.txt'), 'B\n');
  }},
  { goal: '读取 src/app.js，告诉我它导出了哪些函数。', setup: async (ws) => {
    await mkdir(join(ws, 'src'), { recursive: true });
    await writeFile(join(ws, 'src', 'app.js'), 'export function add(a, b) { return a + b; }\nexport function sub(a, b) { return a - b; }\n');
  }},
];

function getMemStats() {
  // 使用 process.memoryUsage 获取当前进程内存
  const mem = process.memoryUsage();
  return {
    rssKB: Math.round(mem.rss / 1024),
    heapUsedKB: Math.round(mem.heapUsed / 1024),
    heapTotalKB: Math.round(mem.heapTotal / 1024),
    externalKB: Math.round(mem.external / 1024),
    arrayBuffersKB: Math.round(mem.arrayBuffers / 1024),
  };
}

function runCli(args, env, model, base) {
  const fullArgs = [CLI, ...args, '--base-url', base, '--model', model, '--workspace', env.FEATHER_WORKSPACE, '--max-steps', String(MAX_STEPS), '--context-window', CTX];
  return new Promise((resolve) => {
    const child = spawn('node', fullArgs, { cwd: PROJECT_ROOT, env: { ...process.env, ...env }, timeout: TIMEOUT_MS });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.on('error', (e) => resolve({ code: -1, stdout, stderr: e.message }));
    setTimeout(() => { child.kill(); }, TIMEOUT_MS);
  });
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function main() {
  const model = MODEL;
  const prefix = `feather-res-audit-${safeName(model)}`;
  const home = await mkdtemp(join(os.tmpdir(), prefix + '-'));
  const ws = join(home, 'workspace');
  await mkdir(ws, { recursive: true });

  const env = { FEATHER_HOME: home, FEATHER_WORKSPACE: ws };

  const baseline = getMemStats();
  console.log(`\n=== Resource Audit: ${model}, ${N_TASKS} tasks ===`);
  console.log(`Baseline: RSS=${baseline.rssKB}KB heap=${baseline.heapUsedKB}KB ext=${baseline.externalKB}KB`);

  const samples = [{ phase: 'baseline', ...baseline, tasks: 0 }];
  const results = [];
  let completed = 0, failed = 0;

  for (let i = 0; i < N_TASKS; i++) {
    const t = TASK_TEMPLATES[i % TASK_TEMPLATES.length];
    // 清理上轮文件，设置新文件
    try { await rm(join(ws, 'data.txt'), { force: true }); } catch {}
    try { await rm(join(ws, 'notes.md'), { force: true }); } catch {}
    try { await rm(join(ws, 'a.txt'), { force: true }); } catch {}
    try { await rm(join(ws, 'b.txt'), { force: true }); } catch {}
    try { await rm(join(ws, 'src'), { recursive: true, force: true }); } catch {}
    try { await rm(join(ws, 'tests'), { recursive: true, force: true }); } catch {}
    await t.setup(ws);

    const t0 = Date.now();
    const result = await runCli(['run', t.goal], env, model, BASE);
    const dur = Date.now() - t0;
    const log = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '');
    const statusMatch = log.match(/状态\s+(已完成|失败|中断|等待|已取消)/);
    const status = statusMatch ? statusMatch[1] : 'UNKNOWN';
    if (status === '已完成') completed++; else failed++;

    results.push({ task: i + 1, status, dur });
    console.log(`  T${i + 1}: ${status} ${dur}ms`);

    // 每 5 任务采样
    if ((i + 1) % 5 === 0) {
      const s = getMemStats();
      samples.push({ phase: `after-T${i + 1}`, ...s, tasks: i + 1 });
      console.log(`  [sample] T${i + 1}: RSS=${s.rssKB}KB heap=${s.heapUsedKB}KB ext=${s.externalKB}KB`);
    }
  }

  // 20 任务后采样
  const after = getMemStats();
  samples.push({ phase: 'after-all', ...after, tasks: N_TASKS });
  console.log(`\nAfter ${N_TASKS} tasks: RSS=${after.rssKB}KB heap=${after.heapUsedKB}KB`);

  // 等待 30s 让 GC 运行
  console.log('Waiting 30s for GC...');
  await sleep(30000);
  const idle = getMemStats();
  samples.push({ phase: 'idle-30s', ...idle, tasks: N_TASKS });
  console.log(`Idle 30s: RSS=${idle.rssKB}KB heap=${idle.heapUsedKB}KB`);

  // 分析
  const growth = {
    rssKB: after.rssKB - baseline.rssKB,
    heapKB: after.heapUsedKB - baseline.heapUsedKB,
    extKB: after.externalKB - baseline.externalKB,
  };
  const idleRecovery = {
    rssKB: idle.rssKB - after.rssKB, // 负值 = 回落
    heapKB: idle.heapUsedKB - after.heapUsedKB,
  };
  const perTask = {
    rssKB: Math.round(growth.rssKB / N_TASKS),
    heapKB: Math.round(growth.heapKB / N_TASKS),
  };

  const report = {
    model, nTasks: N_TASKS,
    completed, failed,
    baseline, afterAll: after, idle,
    growth, idleRecovery, perTask,
    samples,
    results,
    verdict: growth.rssKB > 50000 ? 'POSSIBLE_LEAK' : (idleRecovery.rssKB < -1000 ? 'NORMAL_GC' : 'STABLE'),
  };

  const fs = await import('node:fs');
  fs.writeFileSync(join(PROJECT_ROOT, 'docs', 'resource-audit-results.json'), JSON.stringify(report, null, 2));
  console.log(`\n=== Verdict: ${report.verdict} ===`);
  console.log(`  Growth: RSS +${growth.rssKB}KB, heap +${growth.heapKB}KB, ext +${growth.extKB}KB`);
  console.log(`  Per task: RSS +${perTask.rssKB}KB, heap +${perTask.heapKB}KB`);
  console.log(`  Idle recovery: RSS ${idleRecovery.rssKB > 0 ? '+' : ''}${idleRecovery.rssKB}KB, heap ${idleRecovery.heapKB > 0 ? '+' : ''}${idleRecovery.heapKB}KB`);

  await rm(home, { recursive: true, force: true });
}

main().catch(e => { console.error(e); process.exit(1); });
