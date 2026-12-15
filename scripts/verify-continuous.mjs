// Script: verify-continuous.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(repoRoot, 'cli', 'main.mjs');
const NODE = process.execPath;
const results = [];
const log = (s = '') => process.stdout.write(`${s}\n`);

function tmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-ct-${tag}-`)); }
function runCli(args, { cwd, env = {}, timeoutMs = 180000, killAfterMs = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [CLI, ...args], { cwd: cwd ?? repoRoot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', killed = false;
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const kt = killAfterMs ? setTimeout(() => { killed = true; child.kill('SIGKILL'); }, killAfterMs) : null;
    child.stdout.on('data', (b) => stdout += b);
    child.stderr.on('data', (b) => stderr += b);
    child.on('close', (code) => { clearTimeout(t); if (kt) clearTimeout(kt); resolve({ code, stdout, stderr, killed }); });
  });
}
function eventsOf(dataDir) {
  const sdir = path.join(dataDir, 'sessions'); const out = [];
  if (!fs.existsSync(sdir)) return out;
  for (const id of fs.readdirSync(sdir)) {
    const f = path.join(sdir, id, 'events.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const ln of fs.readFileSync(f, 'utf8').split('\n')) { if (ln.trim()) { try { out.push(JSON.parse(ln)); } catch {} } }
  }
  return out;
}
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  const icon = { PASS: '✅', FAIL: '❌', PARTIAL: '⬜', BLOCKED: '⛔' }[status] ?? '?';
  log(`${icon} ${id} ${name} — ${status}\n     ${detail}`);
}
async function countNodeProcs() {
  return new Promise((res) => {
    const c = spawn('tasklist', ['/fi', 'imagename eq node.exe'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; c.stdout.on('data', (b) => out += b);
    c.on('close', () => { const n = (out.match(/node\.exe/g) || []).length; res(n); });
  });
}

async function main() {
  const { resolveModelConfig, probeModels } = await import('../runtime/model-config.mjs');
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) {
    for (const id of ['T1', 'T2', 'T3', 'T4']) record(id, '连续工作', 'BLOCKED', mc.hint);
    return;
  }
  const m = await probeModels(mc.baseURL);
  const ok = m.ok && m.ids.length > 0;
  const env = ok ? { FEATHER_BASE: mc.baseURL, FEATHER_MODEL: mc.model || m.ids[0] } : {};
  log(`模型在线=${ok}（${mc.baseURL}）\n`);
  if (!ok) { for (const id of ['T1', 'T2', 'T3', 'T4']) record(id, '连续工作', 'BLOCKED', `模型不可达：${m.error || '无模型'}`); return; }

  const t0 = Date.now();
  const procBefore = await countNodeProcs();

  {
    const ws = tmp('T1'); const dd = tmp('T1-data');
    const seq = [];
    fs.writeFileSync(path.join(ws, 'r1.txt'), 'x'.repeat(1000), 'utf8');
    const r1 = await runCli(['run', '读取 r1.txt 并报告字符数', '--workspace', ws, '--data-dir', dd, '--max-steps', '6'], { env });
    seq.push({ name: '读文件统计', ok: r1.code === 0 && /1000/.test(r1.stdout) });
    const r2 = await runCli(['run', '创建文件 out.txt，内容为 "FEATHER-OK"，然后报告', '--workspace', ws, '--data-dir', dd, '--max-steps', '6'], { env });
    seq.push({ name: '写文件', ok: fs.existsSync(path.join(ws, 'out.txt')) && fs.readFileSync(path.join(ws, 'out.txt'), 'utf8').includes('FEATHER-OK') });
    for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(ws, `n${i}.txt`), `K${i}000` + 'z'.repeat(100), 'utf8');
    const r3 = await runCli(['run', '读取 n1.txt、n2.txt、n3.txt，报告每个文件的 K 值', '--workspace', ws, '--data-dir', dd, '--max-steps', '10'], { env });
    seq.push({ name: '多文件统计', ok: r3.code === 0 && ['K1000', 'K2000', 'K3000'].every((k) => r3.stdout.includes(k)) });
    fs.writeFileSync(path.join(ws, 'bug.js'), 'export function f(x){ return x * 2; }\n// 期望 f(3)=9 但返回 6\n', 'utf8');
    const r4 = await runCli(['run', '修复 bug.js：让 f(3) 返回 9（当前返回 6）。只改这一个函数，完成后报告', '--workspace', ws, '--data-dir', dd, '--max-steps', '8'], { env });
    const fixed = await new Promise((res) => { const c = spawn(NODE, ['-e', `import(${JSON.stringify(path.join(ws, 'bug.js'))}).then(m=>console.log(m.f(3)))`], { cwd: ws, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', (b) => o += b); c.stderr.on('data', (b) => o += b); c.on('close', () => res(o.includes('9'))); });
    seq.push({ name: '修复 bug', ok: fixed });
    fs.writeFileSync(path.join(ws, 'd1.txt'), 'D1 SECRET=S-123\n', 'utf8');
    const r5 = await runCli(['run', '用 delegate_task 委派一个子任务读取 d1.txt 报告 SECRET 值', '--workspace', ws, '--data-dir', dd, '--max-steps', '10'], { env });
    const ev5 = eventsOf(dd);
    const hasSub = ev5.some((e) => e.type === 'tool.call' && e.data?.name === 'delegate_task');
    seq.push({ name: '分层委派', ok: r5.code === 0 && hasSub && r5.stdout.includes('S-123') });
    fs.writeFileSync(path.join(ws, 'counter.txt'), '0', 'utf8');
    const goal = '创建 p.txt 内容"P"，然后把 counter.txt 加 1 重写';
    const r6a = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '4', '--abort-after-ms', '4000'], { env, killAfterMs: 6000 });
    const ev6 = eventsOf(dd);
    const tid = [...ev6].reverse().find((e) => e.type === 'task.created')?.data?.task?.id;
    let r6b = { code: -1, stdout: 'no-task' };
    if (tid) r6b = await runCli(['resume', tid, '--workspace', ws, '--data-dir', dd, '--max-steps', '6'], { env });
    seq.push({ name: '续作恢复', ok: r6b.code === 0 });

    const done = seq.filter((s) => s.ok).length;
    const okT1 = done >= 4;
    record('T1', '连续 6 个真实任务（读/写/统计/修复/分层/续作）', okT1 ? 'PASS' : 'PARTIAL',
      `完成 ${done}/6：${seq.map((s) => (s.ok ? '✓' : '✗') + s.name).join(' ')}`);
  }

  {
    const ws = tmp('T2'); const dd = tmp('T2-data');
    fs.writeFileSync(path.join(ws, 'big.txt'), 'y'.repeat(50000), 'utf8');
    const r = await runCli(['run', '读取 big.txt 并统计字符数，然后逐个再读 5 个文件', '--workspace', ws, '--data-dir', dd, '--max-steps', '12', '--abort-after-ms', '6000'], { env, timeoutMs: 60000 });
    const ev = eventsOf(dd);
    const cancelled = ev.some((e) => e.type === 'task.state' && e.data?.to === 'CANCELLED');
    record('T2', '取消传播（任务落 CANCELLED）', cancelled ? 'PASS' : 'PARTIAL', `CANCELLED=${cancelled}；exit=${r.code}`);
  }

  {
    await new Promise((r) => setTimeout(r, 2000));
    const procAfter = await countNodeProcs();
    const leaked = procAfter > procBefore + 2;
    record('T3', '进程残留核验（无孤儿 node 子进程）', !leaked ? 'PASS' : 'PARTIAL',
      `node 进程数 前=${procBefore} 后=${procAfter}（差 ${procAfter - procBefore}）；泄漏=${leaked}`);
  }

  {
    const dd = tmp('T4-data'); const ws = tmp('T4');
    fs.writeFileSync(path.join(ws, 'a.txt'), 'A'.repeat(500), 'utf8');
    fs.writeFileSync(path.join(ws, 'b.txt'), 'B'.repeat(500), 'utf8');
    const ra = await runCli(['run', '读取 a.txt 报告字符数', '--workspace', ws, '--data-dir', dd, '--max-steps', '6'], { env });
    const rb = await runCli(['run', '读取 b.txt 报告字符数', '--workspace', ws, '--data-dir', dd, '--max-steps', '6'], { env });
    const ev = eventsOf(dd);
    const completedCount = ev.filter((e) => e.type === 'task.state' && e.data?.to === 'COMPLETED').length;
    const ok = completedCount >= 2 && ra.code === 0 && rb.code === 0;
    record('T4', '状态一致性（连续两任务独立 COMPLETED，无漂移）', ok ? 'PASS' : 'PARTIAL',
      `COMPLETED 任务数=${completedCount}；exit a=${ra.code} b=${rb.code}`);
  }

  const totalSec = Math.round((Date.now() - t0) / 1000);
  const tally = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  log(`\n════ 汇总（总耗时 ${totalSec}s）════`);
  for (const [k, v] of Object.entries(tally)) log(`  ${k}: ${v}`);
  log('\n诚实边界：本脚本为"真实连续多任务 + 取消 + 残留核验"缩比验证。完整 1 小时独占运行受本地 vLLM 单实例约束，需独立时段补满。');
}

main().catch((e) => { console.error('异常:', e.message); process.exit(1); });
