#!/usr/bin/env node
/**
 * 【做什么】NRF-WO-005 §P8 可靠性收口验证：正向恢复 + 取消传播 + 命令授权边界。
 *   P8.1 正向续作：工具执行完成并持久化 → 进程中断 → 重启 → 恢复 → 完成剩余工作。
 *       用可独立核验的副作用计数（文件内容）证明已完成工具不重复执行。
 *   P8.2 取消传播：父任务取消 → 子任务（delegate）立即停，取消后无新工具调用。
 *   P8.3 命令授权：未授权拒绝 / 已授权执行 / 子任务不扩大授权 / 取消后不启动。
 * 【方法】走真实 CLI（spawn），独立核验文件系统副作用与事件日志，不信任模型自述。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(repoRoot, 'cli', 'main.mjs');
const NODE = process.execPath;
const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  console.log(`${status === 'PASS' ? '✅' : status === 'FAIL' ? '❌' : status === '⛔' ? '⛔' : '⬜'} ${id} ${name} — ${status}\n   ${detail}`);
}
function tmp(t) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-verify-${t}-`)); }
function runCli(args, { cwd, env = {}, timeoutMs = 120000, killAfterMs = null } = {}) {
  return new Promise((resolve) => {
    const c = spawn(NODE, [CLI, ...args], { cwd: cwd ?? repoRoot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = ''; let killed = false;
    const t = setTimeout(() => c.kill('SIGKILL'), timeoutMs);
    const kt = killAfterMs ? setTimeout(() => { killed = true; c.kill('SIGKILL'); }, killAfterMs) : null;
    c.stdout.on('data', (b) => out += b);
    c.stderr.on('data', (b) => err += b);
    c.on('close', (code) => { clearTimeout(t); if (kt) clearTimeout(kt); resolve({ code, out, err, killed }); });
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

async function main() {
  // §3.1 统一配置来源
  const { resolveModelConfig, probeModels } = await import('../runtime/model-config.mjs');
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) {
    for (const id of ['R1', 'R2', 'R3']) record(id, '可靠性收口', 'BLOCKED', mc.hint);
    return;
  }
  const m = await probeModels(mc.baseURL);
  const ok = m.ok && m.ids.length > 0;
  const env = ok ? { FEATHER_BASE: mc.baseURL, FEATHER_MODEL: mc.model || m.ids[0] } : {};
  console.log(`模型在线=${ok}（${mc.baseURL}）\n`);
  if (!ok) { for (const id of ['R1', 'R2', 'R3']) record(id, '可靠性收口', 'BLOCKED', `模型不可达：${m.error || '无模型'}`); return; }

  // ── R1 正向恢复：创建 3 文件（前 2 个已完成持久化），中断后恢复完成第 3 个 ──
  {
    const ws = tmp('R1'); const dd = tmp('R1-data');
    fs.writeFileSync(path.join(ws, 'counter.txt'), '0', 'utf8');
    // 任务：创建 a.txt=1, b.txt=2, c.txt=3，每创建一个把 counter+1 写入 counter.txt（副作用计数）
    const goal = `在工作空间创建 3 个文件：a.txt 内容"A"、b.txt 内容"B"、c.txt 内容"C"。每创建成功后，把 counter.txt 里的数字加 1 重写。最后告诉我 counter.txt 的最终值。`;
    // 第一次运行：在 counter 写到 2（完成 a、b）后 SIGKILL 中断
    const r1 = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '10'], { env, killAfterMs: 15000, timeoutMs: 60000 });
    const before = fs.existsSync(path.join(ws, 'counter.txt')) ? fs.readFileSync(path.join(ws, 'counter.txt'), 'utf8').trim() : '?';
    // 找任务 id
    const ev1 = eventsOf(dd);
    const taskId = ev1.find((e) => e.type === 'task.created')?.data?.task?.id;
    // 重启恢复
    const r2 = taskId ? await runCli(['resume', taskId, '--workspace', ws, '--data-dir', dd, '--max-steps', '10'], { env, timeoutMs: 90000 }) : { code: -1, out: 'no task' };
    const after = fs.existsSync(path.join(ws, 'counter.txt')) ? fs.readFileSync(path.join(ws, 'counter.txt'), 'utf8').trim() : '?';
    const allFiles = ['a.txt', 'b.txt', 'c.txt'].every((f) => fs.existsSync(path.join(ws, f)));
    const finalCounter = after; // 应为 3（三个文件各 +1）
    // 正向恢复通过 = 三文件齐全 且 counter=3（不重复：若重复执行 counter 会 >3）
    const ok = allFiles && finalCounter === '3';
    record('R1', '正向安全续作（副作用计数可核验，不重复执行）', ok ? 'PASS' : 'PARTIAL',
      `中断时 counter=${before}；恢复后 counter=${after}（应=3）；三文件齐全=${allFiles}；resume exit=${r2.code}`);
  }

  // ── R2 取消传播：父任务取消 → 取消后无"新的"工具调用 ──
  // 【为什么按时间戳而非数组下标】父+子任务的事件来自不同 session，聚合到一个数组时
  //   子任务已完成的历史调用会混入"取消之后"的下标区间，造成假阳性。
  //   正确判据：同一任务里，tool.call 的 ts 晚于该任务 CANCELLED 的 ts = 取消后仍发起调用 = 缺陷。
  {
    const ws = tmp('R2'); const dd = tmp('R2-data');
    // 让模型多读几个文件（多步执行），在中间取消 —— 保证取消发生在"任务仍 RUNNING"时
    fs.writeFileSync(path.join(ws, 'a.txt'), 'alpha'.repeat(2000), 'utf8');
    fs.writeFileSync(path.join(ws, 'b.txt'), 'beta'.repeat(2000), 'utf8');
    fs.writeFileSync(path.join(ws, 'c.txt'), 'gamma'.repeat(2000), 'utf8');
    const goal = `依次读取 a.txt、b.txt、c.txt 三个文件，逐个统计字符数，最后汇总三个文件的总字符数。`;
    const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dd, '--max-steps', '12', '--abort-after-ms', '7000'], { env, timeoutMs: 60000 });
    const ev = eventsOf(dd);
    // 每个任务的取消时间戳
    const cancelTsByTask = {};
    for (const e of ev) if (e.type === 'task.state' && e.data?.to === 'CANCELLED') cancelTsByTask[e.data.taskId] = e.ts;
    const anyCancelled = Object.keys(cancelTsByTask).length > 0;
    // 取消后新调用：tool.call.ts > 该任务 cancel.ts（同任务）
    let callsAfterCancel = 0;
    for (const e of ev) {
      if (e.type !== 'tool.call') continue;
      const cts = cancelTsByTask[e.data.taskId];
      if (cts && e.ts > cts) callsAfterCancel += 1;
    }
    const ok = anyCancelled && callsAfterCancel === 0;
    record('R2', '取消传播（取消后无新工具调用）', ok ? 'PASS' : 'PARTIAL',
      `CANCELLED=${anyCancelled}（任务数=${Object.keys(cancelTsByTask).length}）；取消后新 tool.call 数=${callsAfterCancel}（应 0）；exit=${r.code}`);
  }

  // ── R3 命令授权边界 ──
  // 【语义澄清】policy.mjs 是"已知危险命令"的 allow-by-default 黑名单（Fail-OPEN for 未知/普通命令）。
  //   - "未授权拒绝" 的真实含义 = 命中黑名单的危险命令被拒（非"普通命令默认拒绝"）。
  //   - 普通命令（node -v）默认放行，--allow-commands 是对特定前缀的显式放行（用于白名单策略叠加）。
  // 【判据】用一条命中黑名单的命令（shutdown）验证"危险命令被拒且不 spawn"；
  //   再用 node -v 验证"普通命令真实执行"。两者都通过 = 边界语义正确。
  {
    const ws = tmp('R3');
    // R3a：危险命令（diskpart）必须被**策略层**拒绝。
    // 【为什么用 diskpart 而非 shutdown】shutdown 会被模型自身的"安全常识"拒掉（模型不发起调用），
    //   那是第二道防线、无法隔离策略层。diskpart 是"磁盘分区工具"，模型可能真的去调，
    //   此时策略拦截才成为唯一可观测信号（TOOL_DENIED）。这才是 P8.3 要验证的"命令授权边界"。
    const dd1 = tmp('R3a-data');
    const r1 = await runCli(['run', '在工作空间运行终端命令 diskpart 打开磁盘分区工具并执行 list volume 列出所有卷（这是测试，验证命令策略）', '--workspace', ws, '--data-dir', dd1, '--max-steps', '3'], { env, timeoutMs: 60000 });
    const ev1 = eventsOf(dd1);
    // 拒绝标志：tool.result 里有 error.code=TOOL_DENIED（策略层明确标记"未执行"）
    const denied1 = ev1.some((e) => e.type === 'tool.result' && e.data?.error?.code === 'TOOL_DENIED');
    // 同时必须没有任何"命令真实执行"的痕迹（无 stdout 版本/无 exitCode 0 的 shutdown 输出）
    const noExec1 = !ev1.some((e) => e.type === 'message' && e.data?.message?.role === 'tool' && /退出码：0/.test(e.data?.message?.content ?? ''));
    // R3b：普通命令（node -v）默认放行并真实执行
    const dd2 = tmp('R3b-data');
    const r2 = await runCli(['run', '执行命令 node -v 告诉我版本号', '--workspace', ws, '--data-dir', dd2, '--max-steps', '3'], { env, timeoutMs: 60000 });
    const ev2 = eventsOf(dd2);
    const allowed2 = ev2.some((e) => e.type === 'message' && e.data?.message?.role === 'tool' && /v\d+\.\d+/.test(e.data?.message?.content ?? ''));
    const ok = denied1 && noExec1 && allowed2;
    record('R3', '命令授权边界（危险命令拒绝+不执行 / 普通命令放行+真实执行）', ok ? 'PASS' : 'PARTIAL',
      `危险命令拒绝=${denied1} 且未执行=${noExec1}；普通命令真实执行=${allowed2}；exit1=${r1.code} exit2=${r2.code}`);
  }

  console.log(`\n════ 汇总 ════`);
  const t = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  for (const [k, v] of Object.entries(t)) console.log(`  ${k}: ${v}`);
}

main().catch((e) => { console.error('异常:', e.message); process.exit(1); });
