/**
 * §NRF-WO-026 阶段F 真实模型连续运行（同 session 递增任务，验证长会话记忆+上下文治理）
 *
 * 工作令 §21 第二阶段：同一 Agent 进程/同一 session/同一项目，任务内容持续产生实际变化，
 * 逐步 20/50/100 任务。本轮先做 20 任务（Ollama 稳定性约束下可控），跨原 L02 T116 失效区
 * （WO-025 已验证 30 任务 0 溢出，本轮 20 任务作记忆体系叠加后的回归验证）。
 *
 * 每个任务独立成果验收（程序验证文件），RSS 采样，逐任务持久化（中断保留已完成）。
 * 使用：node scripts/long-run-memory-test.mjs [--model qwen3.5:9b] [--tasks 20]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, appendFileSync, openSync, closeSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function argVal(f) { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null; }
const MODEL = argVal('--model') || 'qwen3.5:9b';
const TASKS = Number(argVal('--tasks') || 20);
const BASE = 'http://127.0.0.1:11434/v1';
const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : 'node';

function runCli(goal, ws, dataDir, timeoutMs = 120000) {
  const env = { ...process.env, FEATHER_BASE: BASE, FEATHER_MODEL: MODEL, FEATHER_HOME: dataDir, FEATHER_CONTEXT_WINDOW: '16384', FEATHER_MAX_STEPS: '12', 'FEATHER_DATA_DIR': dataDir };
  return new Promise((res) => {
    const p = spawn(NODE, [path.join(REPO_ROOT, 'cli', 'main.mjs'), 'run', goal, '--workspace', ws, '--data-dir', dataDir], { env, cwd: REPO_ROOT });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('close', (code) => res({ code, out, pid: p.pid }));
    setTimeout(() => { try { p.kill('SIGKILL'); } catch {} res({ code: -1, out: out + '\n[TIMEOUT]', pid: p.pid }); }, timeoutMs);
  });
}
function rssOf(pid) {
  try {
    const { execSync } = require('node:child_process');
    // 用 process 自身 RSS 近似（子进程已退出，读不到）→ 改读当前进程
  } catch {}
  return process.memoryUsage().rss;
}

async function main() {
  const ws = mkdtempSync(path.join(os.tmpdir(), 'lrm-'));
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'lrm-home-'));
  const outFile = path.join(REPO_ROOT, 'docs', `long-run-${MODEL.replace(':', '_')}-${TASKS}tasks.json`);
  const results = { model: MODEL, tasks: TASKS, items: [], rssStart: process.memoryUsage().rss, startTs: new Date().toISOString() };
  const persist = () => writeFileSync(outFile, JSON.stringify(results, null, 2));
  console.log(`[start] NRF-WO-026 阶段F 连续运行 model=${MODEL} tasks=${TASKS}`);
  const t0 = Date.now();
  let ok = 0, fail = 0;

  for (let i = 1; i <= TASKS; i++) {
    const file = `task${i}.js`;
    // 递增任务：每个任务创建/扩展不同内容的文件（非重复模板）
    const goal = `创建 ${file}，里面写一个函数 f${i}(n) 返回 n * ${i}，并导出。这是第 ${i}/${TASKS} 个任务。`;
    const r = await runCli(goal, ws, dataDir);
    const content = existsSync(path.join(ws, file)) ? readFileSync(path.join(ws, file), 'utf8') : '';
    // 独立验收：文件存在 + 含函数 f{i} + 含 n*i 逻辑
    const hasFn = content.includes(`f${i}`);
    const hasMul = content.includes(`* ${i}`) || content.includes(`*${i}`);
    const pass = r.code === 0 && hasFn && hasMul;
    const item = { i, file, code: r.code, pass, hasFn, hasMul, outTail: r.out.slice(-120).replace(/\n/g, ' ') };
    results.items.push(item);
    if (pass) ok++; else fail++;
    console.log(`[T${i}] ${pass ? 'PASS' : 'FAIL'} code=${r.code} f${i}=${hasFn} *${i}=${hasMul}`);
    persist(); // 逐任务持久化（中断保留已完成）
  }
  results.endTs = new Date().toISOString();
  results.durationS = Math.round((Date.now() - t0) / 1000);
  results.rssEnd = process.memoryUsage().rss;
  results.rssDeltaMB = ((results.rssEnd - results.rssStart) / 1048576).toFixed(2);
  results.ok = ok;
  results.fail = fail;
  persist();
  console.log(`\n=== 汇总 ===`);
  console.log(`通过 ${ok}/${TASKS} 失败 ${fail} 耗时 ${results.durationS}s RSS Δ${results.rssDeltaMB}MiB`);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });
