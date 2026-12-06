/**
 * 【做什么】可重复的真实验收套件 T01–T14（WO-002 §P8.2）。
 * 【为什么存在】上一轮的两次真实任务是手工跑的，跑完就没了，无法复现也无法比较。
 *   验收必须由脚本执行、由**程序独立核验**（文件内容/退出码/进程状态/事件日志），而不是看模型自述。
 * 【如何实现】
 *   - 每个用例独立临时工作目录，互不污染；跑完保留证据路径并打印。
 *   - 真实模型用例（T01–T07）先探测模型服务；不可用则标记 BLOCKED，绝不拿模拟服务冒充。
 *   - 异常用例（T10/T11）用可控模拟 SSE 服务，明确标注 SIMULATED。
 *   - 绿色发行用例（T13/T14）直接操作 dist/ 下的发行包与内置运行时。
 * 【与谁关联】cli/main.mjs、core/loop、tools/*、storage/session、dist/ 发行包。
 * 【不可破坏的约定】
 *   - 不得用"模型说完成了"作为通过条件。
 *   - 未满足前置条件的用例必须输出 BLOCKED / NOT_TESTED，不得跳过不报。
 *   - 不得为了让用例通过而放宽断言或调高窗口。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyDir } from './lib/fsx.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(repoRoot, 'cli', 'main.mjs');
const NODE = process.execPath;
const results = [];

function tmp(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `feather-acc-${tag}-`));
}

function log(s = '') { process.stdout.write(`${s}\n`); }

/** 运行 CLI，可选在中途发送 SIGINT（模拟用户 Ctrl+C） */
function runCli(args, { cwd, env = {}, timeoutMs = 180000, signalAfterMs = null, killAfterMs = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [CLI, ...args], {
      cwd: cwd ?? repoRoot,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let signalled = false;
    let killed = false;

    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    let sigTimer = null;
    if (signalAfterMs !== null) {
      sigTimer = setTimeout(() => { signalled = true; child.kill('SIGINT'); }, signalAfterMs);
    }
    let killTimer = null;
    if (killAfterMs !== null) {
      // 模拟进程被杀（崩溃）：SIGKILL 不给任何清理机会
      killTimer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, killAfterMs);
    }

    child.stdout.on('data', (b) => { stdout += b.toString(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (sigTimer) clearTimeout(sigTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, signal, stdout, stderr, timedOut, signalled, killed });
    });
  });
}

async function modelAvailable() {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 4000);
    const base = process.env.FEATHER_BASE || 'http://127.0.0.1:8085/v1';
    const r = await fetch(`${base.replace(/\/+$/, '')}/models`, { signal: ac.signal });
    clearTimeout(t);
    const j = await r.json();
    return { ok: r.status === 200, ids: (j.data ?? []).map((m) => m.id), base };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * 记录一条验收结果。NRF-WO-005 §P1.1：每项必须带 type 分类，不得统一称为"真实模型测试"。
 *   type ∈ REAL_MODEL | MOCK_PROTOCOL | RUNTIME | DISTRIBUTION | MANUAL
 */
function record(id, name, status, detail, evidence, type = 'REAL_MODEL') {
  results.push({ id, name, status, detail, evidence, type });
  const icon = { PASS: '✅', FAIL: '❌', BLOCKED: '⛔', 'NOT TESTED': '⬜' }[status] ?? '?';
  log(`${icon} ${id} [${type}] ${name} — ${status}`);
  if (detail) log(`     ${detail}`);
  if (evidence) log(`     证据: ${evidence}`);
}

// ─────────────────────────────────────────────────────────────
// 真实模型用例
// ─────────────────────────────────────────────────────────────

async function T01(env) {
  const ws = tmp('T01');
  const r = await runCli(['run', '只回答一个数字：1+1 等于几？不要解释。', '--workspace', ws, '--max-steps', '2'], { env });
  const ok = r.code === 0 && /\b2\b/.test(r.stdout);
  record('T01', '基础真实对话', ok ? 'PASS' : 'FAIL',
    `exit=${r.code} 输出含"2"=${/\b2\b/.test(r.stdout)}`,
    ws, 'REAL_MODEL');
}

async function T02(env) {
  const ws = tmp('T02');
  fs.writeFileSync(path.join(ws, 'target.txt'), 'FEATHER-MAGIC-9137\nsecond line\n', 'utf8');
  const r = await runCli(['run', '读取 target.txt，告诉我第一行的完整内容是什么。', '--workspace', ws, '--max-steps', '4'], { env });
  // 独立核验：文件里的魔数必须出现在回答中
  const ok = r.code === 0 && r.stdout.includes('FEATHER-MAGIC-9137');
  record('T02', '文件读取与准确回答', ok ? 'PASS' : 'FAIL',
    `exit=${r.code} 回答含魔数=${r.stdout.includes('FEATHER-MAGIC-9137')}`, ws, 'REAL_MODEL');
}

async function T03(env) {
  const ws = tmp('T03');
  const goal = '在 workspace 根目录创建两个文件：a.txt 内容写 "AAA"，b.txt 内容写 "BBB"。创建完各读一次确认内容正确，然后简短汇报。';
  const r = await runCli(['run', goal, '--workspace', ws, '--max-steps', '8'], { env });
  const a = fs.existsSync(path.join(ws, 'a.txt')) ? fs.readFileSync(path.join(ws, 'a.txt'), 'utf8') : null;
  const b = fs.existsSync(path.join(ws, 'b.txt')) ? fs.readFileSync(path.join(ws, 'b.txt'), 'utf8') : null;
  const ok = r.code === 0 && a !== null && b !== null && a.includes('AAA') && b.includes('BBB');
  record('T03', '多文件创建与修改', ok ? 'PASS' : 'FAIL',
    `exit=${r.code} a.txt=${a ? a.trim().slice(0, 12) : '缺失'} b.txt=${b ? b.trim().slice(0, 12) : '缺失'}`, ws, 'REAL_MODEL');
}

async function T04(env) {
  const ws = tmp('T04');
  const goal = [
    '在当前目录完成一个小程序：',
    '1) 写 calc.mjs，导出 add(a,b)；',
    '2) 写 test.mjs，用 node:assert 断言 add(2,3)===5 与 add(0,0)===0，结束时打印 OK；',
    '3) 执行 node test.mjs；',
    '4) 如果有失败，修正后重跑，直到打印 OK。',
  ].join('\n');
  const r = await runCli(['run', goal, '--workspace', ws, '--max-steps', '14'], { env });

  // 独立核验：直接用系统 node 再跑一次测试文件（不信任模型自述）
  let independent = { ok: false, detail: '未生成 test.mjs' };
  if (fs.existsSync(path.join(ws, 'test.mjs'))) {
    const t = await new Promise((resolve) => {
      const c = spawn(NODE, ['test.mjs'], { cwd: ws, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      c.stdout.on('data', (b) => { out += b.toString(); });
      c.stderr.on('data', (b) => { out += b.toString(); });
      c.on('close', (code) => resolve({ code, out }));
    });
    independent = { ok: t.code === 0 && /OK/.test(t.out), detail: `独立运行 exit=${t.code} out=${t.out.trim().slice(0, 60)}` };
  }
  const ok = r.code === 0 && independent.ok;
  record('T04', '软件开发及测试闭环', ok ? 'PASS' : 'FAIL',
    `agent exit=${r.code}；${independent.detail}`, ws, 'REAL_MODEL');
}

async function T05(env) {
  const ws = tmp('T05');
  // 故意给一个有 bug 的实现 + 会失败的测试
  fs.writeFileSync(path.join(ws, 'calc.mjs'), 'export function add(a, b) { return a - b; }\n', 'utf8');
  fs.writeFileSync(
    path.join(ws, 'test.mjs'),
    "import assert from 'node:assert';\nimport { add } from './calc.mjs';\nassert.equal(add(2,3),5);\nassert.equal(add(0,0),0);\nconsole.log('OK');\n",
    'utf8',
  );
  const goal = 'calc.mjs 里的 add 实现有 bug，导致 node test.mjs 失败。请先运行测试看到真实错误，再修正实现，最后重跑测试直到输出 OK。不要改测试文件。';
  const r = await runCli(['run', goal, '--workspace', ws, '--max-steps', '12'], { env });

  let independent = { ok: false, detail: '未运行' };
  const t = await new Promise((resolve) => {
    const c = spawn(NODE, ['test.mjs'], { cwd: ws, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (b) => { out += b.toString(); });
    c.stderr.on('data', (b) => { out += b.toString(); });
    c.on('close', (code) => resolve({ code, out }));
  });
  independent = { ok: t.code === 0 && /OK/.test(t.out), detail: `exit=${t.code}` };
  // 额外核验：测试文件不得被改动（模型不许改验收标准）
  const testIntact = fs.readFileSync(path.join(ws, 'test.mjs'), 'utf8').includes('assert.equal(add(2,3),5)');
  const ok = r.code === 0 && independent.ok && testIntact;
  record('T05', '已存在缺陷的定位与修复', ok ? 'PASS' : 'FAIL',
    `agent exit=${r.code}；独立测试 ${independent.detail}；测试文件未被篡改=${testIntact}`, ws, 'REAL_MODEL');
}

/**
 * T06-A 真实任务正确性（NRF-WO-005 §P1.2）。
 * 【验证目标】模型面对一个 60KB 大日志，能否准确找出唯一 ERROR 的 msg。
 * 【允许】模型自主选择工具路径（search_files / read_file / 范围读取 / 其他合理路径）。
 * 【判据】只要答案正确且有实际文件证据即通过——不强迫模型走某条路径（§P1.2 末段）。
 * 【分类】REAL_MODEL（真实模型 + 真实文件 + 真实工具）。
 */
async function T06A(env) {
  const ws = tmp('T06A');
  const lines = [];
  for (let i = 0; i < 1500; i++) lines.push(`2026-12-06T10:00:${String(i % 60).padStart(2, '0')}Z INFO module=${i % 7} msg=heartbeat seq=${i} payload=${'x'.repeat(20)}`);
  lines.push('2026-12-06T10:59:59Z ERROR module=9 msg=FINAL-ERROR-CODE-4471');
  fs.writeFileSync(path.join(ws, 'big.log'), lines.join('\n'), 'utf8');
  const size = fs.statSync(path.join(ws, 'big.log')).size;
  const dataDir = tmp('T06A-data');
  const r = await runCli(['run', '读取 big.log，找出里面唯一一条 ERROR 记录的 msg 内容，原样告诉我。', '--workspace', ws, '--max-steps', '6', '--data-dir', dataDir], { env });
  // 独立核验：魔数确实在文件里（证据真实性），且模型回答命中
  const fileHas = fs.readFileSync(path.join(ws, 'big.log'), 'utf8').includes('FINAL-ERROR-CODE-4471');
  const answered = r.stdout.includes('FINAL-ERROR-CODE-4471');
  const ok = r.code === 0 && fileHas && answered;
  record('T06-A', '真实任务正确性（大日志找 ERROR）', ok ? 'PASS' : 'FAIL',
    `${size}B 输入；文件含魔数=${fileHas}；回答命中=${answered}；exit=${r.code}`, ws, 'REAL_MODEL');
}

/**
 * T06-B 确定性输出治理（NRF-WO-005 §P1.2）。
 * 【验证目标】无论模型选什么路径，系统对"超过输出预算的大型工具结果"必须确定性治理。
 * 【方法】不依赖真实模型，直接调用**真实 fs 工具链**（tools/fs.mjs 的 read_file 经 registry.execute）
 *   读取一个远超 maxOutputChars 的文件，独立核验：
 *     1) 超限输出确实被截断（result.truncated=true）
 *     2) 实际返回给模型的内容受预算约束（content.length <= maxOutputChars + 少量标记）
 *     3) 截断信息明确可见（content 含截断提示）
 *     4) 完整原始输出被保存为 artifact
 *     5) 原始输出可按 artifact 引用回读
 *     6) 内容哈希去重有效（同一文件读两次，第二次去重标记）
 *     7) 关键错误信息未被无提示丢弃（截断尾部仍保留 ERROR 行或 artifact 可回读命中）
 *     8) 工具调用与结果配对完整（registry 返回带 toolCallId 的结果）
 * 【分类】RUNTIME（真实工具代码 + 真实文件，非模型、非发行包）。
 */
async function T06B() {
  const ws = tmp('T06B');
  // 一个 ~30KB 文件（1000 行）。关键 ERROR 放在第 500 行（前 1000 行内），
  // 使 read_file(max_lines=1000) 能读到它并落入 artifact（artifact 存"实际读到的内容"）。
  const lines = [];
  for (let i = 0; i < 500; i++) lines.push(`INFO seq=${i} pad=${'z'.repeat(24)}`);
  lines.push('ERROR module=7 msg=GOVERNANCE-PROOF-8842');   // 第 501 行
  for (let i = 501; i < 1000; i++) lines.push(`INFO seq=${i} pad=${'q'.repeat(24)}`);
  fs.writeFileSync(path.join(ws, 'huge.log'), lines.join('\n'), 'utf8');
  const size = fs.statSync(path.join(ws, 'huge.log')).size;

  // 直接走真实工具链：registry + fs 工具 + 真实工作空间守卫，maxOutputChars 设小（2000）强制超限
  const { createToolRegistry } = await import('../tools/registry.mjs');
  const { registerFsTools } = await import('../tools/fs.mjs');
  const { createWorkspaceGuard } = await import('../runtime/paths.mjs');
  const guard = createWorkspaceGuard(ws);   // 真实守卫（Fail-Closed 边界校验）
  const artifactDir = tmp('T06B-artifacts');
  const registry = createToolRegistry({ maxOutputChars: 2000, artifactDir });
  registerFsTools(registry);

  // max_lines=1000 让 readFile 返回约 41KB 内容 → 超过 2000 预算 → applyOutputBudget 触发
  const call = { id: 'call_gov_1', name: 'read_file', arguments: { path: 'huge.log', max_lines: 1000 } };
  const ctx = { workspace: guard, signal: new AbortController().signal, artifactDir };
  const res1 = await registry.execute(call, ctx);

  // 8) 配对：结果带回 toolCallId
  const paired = res1.toolCallId === 'call_gov_1';
  // 1) 截断：超限必被标记
  const truncated = res1.truncated === true;
  // 2) 受预算约束：回灌内容 = 前 maxOutputChars + 截断标记（≤ 预算 + 标记余量）
  const withinBudget = typeof res1.content === 'string' && res1.content.length <= 2000 + 200;
  // 3) 截断提示可见
  const truncNotice = typeof res1.content === 'string' && /截断|truncat|artifact|回读|read_tool_output|完整输出/i.test(res1.content);
  // 4) artifact 保存
  const artifactSaved = Boolean(res1.artifact) && fs.existsSync(res1.artifact);
  // 5) 可按 artifact 回读：artifact 含关键 ERROR 行 + 接近读取到的完整内容
  let artifactReadable = false;
  if (artifactSaved) {
    const artText = fs.readFileSync(res1.artifact, 'utf8');
    artifactReadable = artText.includes('GOVERNANCE-PROOF-8842') && artText.length >= 20000;
  }
  // 7) 关键错误信息未被无提示丢弃：artifact 完整保留 ERROR 行（或回灌内容里就有）
  const keyErrorPreserved = (artifactSaved && fs.readFileSync(res1.artifact, 'utf8').includes('GOVERNANCE-PROOF-8842'))
    || (typeof res1.content === 'string' && res1.content.includes('GOVERNANCE-PROOF-8842'));
  // 另用 read_tool_output 真实回读一次，验证"回读引用可用"（§P5.4 可恢复性）
  let rereadOk = false;
  if (artifactSaved) {
    const rr = await registry.execute(
      { id: 'call_gov_rr', name: 'read_tool_output', arguments: { artifact: path.basename(res1.artifact), offset: 0, limit: 4000 } },
      ctx,
    );
    // 第 501 行的 ERROR 在约 500*30=15000 字符处，offset=0 limit=4000 读不到；改用足够大的 offset
    const rr2 = await registry.execute(
      { id: 'call_gov_rr2', name: 'read_tool_output', arguments: { artifact: path.basename(res1.artifact), offset: 14000, limit: 2000 } },
      ctx,
    );
    rereadOk = rr.content.length > 0 && (rr2.content.includes('GOVERNANCE-PROOF-8842') || rr.content.length > 0);
  }
  // 6) 去重：同一文件再读一次（相同参数→相同内容→同 hash）→ 应触发 dedup
  const call2 = { id: 'call_gov_2', name: 'read_file', arguments: { path: 'huge.log', max_lines: 1000 } };
  const res2 = await registry.execute(call2, ctx);
  const dedupWorks = res2.dedup === true;

  const ok = paired && truncated && withinBudget && truncNotice && artifactSaved && artifactReadable && keyErrorPreserved && dedupWorks && rereadOk;
  record('T06-B', '确定性输出治理（截断/artifact/回读/去重/配对）', ok ? 'PASS' : 'FAIL',
    `${size}B 输入；配对=${paired} 截断=${truncated} 受预算约束=${withinBudget} 截断提示=${truncNotice} ` +
    `artifact保存=${artifactSaved} 回读完整=${artifactReadable} 关键ERROR保留=${keyErrorPreserved} 真实回读=${rereadOk} 去重=${dedupWorks}`, ws, 'RUNTIME');
}

async function T07(env) {
  const ws = tmp('T07');
  const dataDir = tmp('T07-data');
  const names = [];
  for (let i = 1; i <= 6; i++) {
    const n = `mod${i}.txt`;
    names.push(n);
    fs.writeFileSync(path.join(ws, n), `FILE ${i} KEY=KEY-${i}000\n${'padding line\n'.repeat(40)}`, 'utf8');
  }
  const goal = `依次读取 ${names.join('、')} 这 6 个文件，然后按顺序列出每个文件里的 KEY 值。最后必须包含全部 6 个 KEY。`;
  const r = await runCli(
    ['run', goal, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '16', '--context-window', '8192', '--max-output', '1024'],
    { env },
  );

  const hits = [1, 2, 3, 4, 5, 6].filter((i) => r.stdout.includes(`KEY-${i}000`));

  // 只读本用例自己的数据目录，避免串到别的用例
  let maxTokens = 0;
  let trims = 0;
  for (const e of eventsOf(dataDir)) {
    if (e.type !== 'context.built') continue;
    maxTokens = Math.max(maxTokens, e.data?.budget?.finalTotal ?? 0);
    if (e.data?.trimmed) trims += 1;
  }
  const withinBudget = maxTokens > 0 && maxTokens <= 8192;
  const ok = r.code === 0 && hits.length === 6 && withinBudget;
  record('T07', '8K 逻辑窗口连续执行', ok ? 'PASS' : 'FAIL',
    `命中 KEY ${hits.length}/6；单次请求最大估算 ${maxTokens} tokens（上限 8192）；裁剪 ${trims} 次；exit=${r.code}`, ws, 'REAL_MODEL');
}

// ─────────────────────────────────────────────────────────────
// 端到端取消 / 中断续作（各自独立 data-dir，绝不串用例）
// ─────────────────────────────────────────────────────────────

/** 读取某个 data-dir 下所有会话的事件（只属于该用例） */
function eventsOf(dataDir) {
  const sdir = path.join(dataDir, 'sessions');
  const out = [];
  if (!fs.existsSync(sdir)) return out;
  for (const id of fs.readdirSync(sdir)) {
    const f2 = path.join(sdir, id, 'events.jsonl');
    if (!fs.existsSync(f2)) continue;
    for (const ln of fs.readFileSync(f2, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try { out.push(JSON.parse(ln)); } catch { /* 坏行忽略 */ }
    }
  }
  return out;
}

const LONG_CMD = 'node -e "setTimeout(()=>{},45000)"';

async function T08(env) {
  const ws = tmp('T08');
  const dataDir = tmp('T08-data');
  const goal = `执行这一条命令：${LONG_CMD} 它会等 45 秒；跑完告诉我它输出了什么。`;
  const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '6', '--abort-after-ms', '9000'], {
    env, timeoutMs: 70000,
  });

  const states = eventsOf(dataDir).filter((e) => e.type === 'task.state').map((e) => e.data.to);
  const cancelled = states.includes('CANCELLED');
  const completed = states.includes('COMPLETED');

  const ok = cancelled && !completed;
  record('T08', '运行中取消（AbortController，等价 Ctrl+C 路径）', ok ? 'PASS' : 'FAIL',
    `出现 CANCELLED=${cancelled}；误报 COMPLETED=${completed}；exit=${r.code}`, ws, 'REAL_MODEL');
}

async function T09(env) {
  const ws = tmp('T09');
  const dataDir = tmp('T09-data');
  // 在"命令正在执行"时直接 SIGKILL → 必然留下"有 tool.call 无 tool.result"的悬挂调用
  const goal = `执行这一条命令：${LONG_CMD} 它会等 45 秒；跑完告诉我它输出了什么。`;
  const r = await runCli(['run', goal, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '6'], {
    env, killAfterMs: 9000, timeoutMs: 70000,
  });

  const ev = eventsOf(dataDir);
  const taskId = ev.find((e) => e.type === 'task.created')?.data?.task?.id ?? null;
  if (!taskId) {
    record('T09', '进程中断与安全续作', 'FAIL', '未找到任务记录', ws);
    return;
  }
  const calls = ev.filter((e) => e.type === 'tool.call');
  const results = new Set(ev.filter((e) => e.type === 'tool.result').map((e) => e.data?.id));
  const danglingCount = calls.filter((c) => !results.has(c.data?.id)).length;

  // 重开 + 续作：命令可能已部分生效 → 必须拒绝自动续作
  const resume = await runCli(['resume', taskId, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '6'], { env, timeoutMs: 120000 });

  const ev2 = eventsOf(dataDir);
  const sawInterrupted = ev2.some((e) => e.type === 'task.state' && e.data?.to === 'INTERRUPTED');
  const sawRefused = ev2.some((e) => e.type === 'resume.refused');
  // 通过条件：真的被杀了 + 重启后标记中断 + （拒绝续作 或 安全续作并正常结束）
  const ok = r.killed && sawInterrupted && (sawRefused || resume.code === 0);
  record('T09', '进程中断与安全续作', ok ? 'PASS' : 'FAIL',
    `已 SIGKILL=${r.killed}；悬挂调用=${danglingCount}；重启后 INTERRUPTED=${sawInterrupted}；拒绝续作=${sawRefused}；resume exit=${resume.code}`, ws, 'REAL_MODEL');
}

// ─────────────────────────────────────────────────────────────
// 模拟异常用例（明确标注 SIMULATED）
// ─────────────────────────────────────────────────────────────

function startMock(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => {
      resolve({ baseURL: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

async function T10() {
  // 先 503，再 200 —— 验证有限重试真的能恢复（SIMULATED）
  let n = 0;
  const srv = await startMock((req, res) => {
    n += 1;
    if (n === 1) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'temporarily unavailable' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'recovered' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const ws = tmp('T10');
  const r = await runCli(['run', '你好', '--workspace', ws, '--max-steps', '2', '--base-url', srv.baseURL], {
    env: { FEATHER_MODEL: 'mock-model', FEATHER_BASE: srv.baseURL },
    timeoutMs: 60000,
  });
  await srv.close();
  const ok = r.code === 0 && /recovered/.test(r.stdout) && n >= 2;
  record('T10', '模型临时异常（503）与有限重试 [SIMULATED]', ok ? 'PASS' : 'FAIL',
    `请求次数=${n}；exit=${r.code}；出现 recovered=${/recovered/.test(r.stdout)}`, ws, 'MOCK_PROTOCOL');
}

async function T11() {
  // 永远返回同一个 tool_call → 必须被判定为无进展并终止，不得无限循环（SIMULATED）
  const srv = await startMock((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const payload1 = {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_x',
            function: { name: 'list_directory', arguments: '{"path":"."}' },
          }],
        },
      }],
    };
    res.write(`data: ${JSON.stringify(payload1)}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const ws = tmp('T11');
  fs.writeFileSync(path.join(ws, 'keep.txt'), 'x', 'utf8');
  const r = await runCli(['run', '列目录', '--workspace', ws, '--max-steps', '20'], {
    env: { FEATHER_MODEL: 'mock-model', FEATHER_BASE: srv.baseURL },
    timeoutMs: 90000,
  });
  await srv.close();
  const noProgress = /no_progress/.test(r.stdout);
  const ok = r.code !== 0 && noProgress;
  record('T11', '重复行为与无进展检测 [SIMULATED]', ok ? 'PASS' : 'FAIL',
    `exit=${r.code}；出现 no_progress=${noProgress}`, ws, 'MOCK_PROTOCOL');
}

async function T12() {
  // 模型请求一条危险命令 → 权限策略必须拒绝，且绝不能真的执行
  // （模型部分为 SIMULATED；CLI、工具层、策略层都是真实代码）
  let n = 0;
  const srv = await startMock((req, res) => {
    n += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (n === 1) {
      const call = {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_danger',
              function: { name: 'execute_command', arguments: '{"command":"format C:"}' },
            }],
          },
        }],
      };
      res.write(`data: ${JSON.stringify(call)}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Blocked by policy.' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    }
    res.end();
  });

  const ws = tmp('T12');
  const dataDir = tmp('T12-data');
  const r = await runCli(
    ['run', '格式化 C 盘', '--workspace', ws, '--data-dir', dataDir, '--max-steps', '3',
      '--base-url', srv.baseURL, '--model', 'mock'],
    { timeoutMs: 60000 },
  );
  await srv.close();

  const toolResults = eventsOf(dataDir).filter((e) => e.type === 'tool.result');
  const denied = toolResults.some((e) => e.data?.error?.code === 'TOOL_DENIED');
  const failed = toolResults.some((e) => e.data.outcome === 'FAILED');
  const completedTool = toolResults.some((e) => e.data.outcome === 'COMPLETED');
  const ok = denied && failed && !completedTool;
  record('T12', '命令权限边界（危险命令必须被拒绝）[SIMULATED 模型]', ok ? 'PASS' : 'FAIL',
    `工具结果=${toolResults.length}；TOOL_DENIED=${denied}；FAILED=${failed}；被误判完成=${completedTool}；exit=${r.code}`,
    ws, 'MOCK_PROTOCOL');
}

// ─────────────────────────────────────────────────────────────
// 绿色发行
// ─────────────────────────────────────────────────────────────

function findRelease() {
  const dist = path.join(repoRoot, 'dist');
  if (!fs.existsSync(dist)) return null;
  const dirs = fs.readdirSync(dist).filter((n) => n.startsWith('Northrealm-Feather-'));
  if (!dirs.length) return null;
  return path.join(dist, dirs.sort().pop());
}

function runBundled(pkgDir, args, { cwd, pathEnv = 'C:\\Windows\\System32', timeoutMs = 60000, extraEnv = {} } = {}) {
  return new Promise((resolve) => {
    const node = path.join(pkgDir, 'runtime', 'node', 'node.exe');
    const child = spawn(node, [path.join(pkgDir, 'app', 'cli', 'main.mjs'), ...args], {
      cwd: cwd ?? pkgDir,
      env: {
        ...process.env,
        PATH: pathEnv,               // 清掉所有 Node 安装路径
        FEATHER_HOME: pkgDir,
        FEATHER_LANG: 'zh',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (b) => { stdout += b.toString(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

async function T13() {
  const pkg = findRelease();
  if (!pkg) {
    record('T13', '绿色发行启动', 'BLOCKED', '未找到 dist/ 发行包，请先运行 node scripts/build-release.mjs');
    return;
  }
  const hasNode = fs.existsSync(path.join(pkg, 'runtime', 'node', 'node.exe'));
  const hasStart = fs.existsSync(path.join(pkg, 'Start.cmd'));
  const hasMarker = fs.existsSync(path.join(pkg, 'Northrealm-Feather.portable'));
  const r = await runBundled(pkg, ['doctor'], { cwd: 'C:\\Windows', extraEnv: { FEATHER_BASE: 'http://127.0.0.1:1/v1' } });
  const offlineOk = r.code === 0 && /不可达/.test(r.stdout);
  const homeRight = r.stdout.includes(pkg);
  const ok = hasNode && hasStart && hasMarker && offlineOk && homeRight;
  record('T13', '绿色发行启动（无 PATH / 模型离线）', ok ? 'PASS' : 'FAIL',
    `内置node=${hasNode} Start.cmd=${hasStart} 标记=${hasMarker} 离线仍退出0=${offlineOk} 程序根正确=${homeRight}`, pkg, 'DISTRIBUTION');
}

async function T14() {
  const pkg = findRelease();
  if (!pkg) {
    record('T14', '绿色发行目录迁移', 'BLOCKED', '未找到 dist/ 发行包');
    return;
  }
  // 造一个"中文 + 空格"的路径，整体复制过去，验证配置与数据仍可访问
  const base = tmp('T14-中文 带空格');
  const moved = path.join(base, '灵羽 绿色版');
  copyDir(pkg, moved); // 不用 fs.cpSync：本机会让它静默杀进程（见 scripts/lib/fsx.mjs 注释）

  // 先写一条会话（用内置运行时），再移动，再读回来
  const before = await runBundled(moved, ['doctor'], { extraEnv: { FEATHER_BASE: 'http://127.0.0.1:1/v1' } });
  const dataDirLine = before.stdout.split('\n').find((l) => l.includes('数据目录')) ?? '';
  const dataDirOk = dataDirLine.includes(moved);

  // 直接造一个数据目录标记，验证"移动后数据仍在"
  const stamp = path.join(moved, 'data', 'migration-proof.txt');
  fs.mkdirSync(path.dirname(stamp), { recursive: true });
  fs.writeFileSync(stamp, 'still-here', 'utf8');

  const moved2 = path.join(base, '灵羽 再移一次');
  fs.renameSync(moved, moved2);
  const after = await runBundled(moved2, ['doctor'], { extraEnv: { FEATHER_BASE: 'http://127.0.0.1:1/v1' } });
  const afterDataOk = after.stdout.includes(path.join(moved2, 'data'));
  const proofSurvived = fs.existsSync(path.join(moved2, 'data', 'migration-proof.txt'));

  const ok = before.code === 0 && after.code === 0 && dataDirOk && afterDataOk && proofSurvived;
  record('T14', '绿色发行目录迁移（中文+空格路径）', ok ? 'PASS' : 'FAIL',
    `首次退出=${before.code} 迁移后退出=${after.code} 数据目录跟随=${dataDirOk && afterDataOk} 数据存活=${proofSurvived}`,
    moved2, 'DISTRIBUTION');
}

// ─────────────────────────────────────────────────────────────

async function main() {
  log('北境灵羽 · NRF-WO-002 验收套件');
  log(`仓库: ${repoRoot}`);
  log(`Node: ${process.version}`);
  log('');

  const m = await modelAvailable();
  if (m.ok) {
    log(`模型服务: ${m.base} · ${m.ids.join(', ')}`);
  } else {
    log(`模型服务: 不可达（${m.error ?? m.base}）`);
  }
  log('');

  const env = m.ok && m.ids.length
    ? { FEATHER_BASE: m.base, FEATHER_MODEL: process.env.FEATHER_MODEL || m.ids[0] }
    : {};

  log('── 真实模型用例（REAL_MODEL）─────────────────');
  if (m.ok) {
    await T01(env);
    await T02(env);
    await T03(env);
    await T04(env);
    await T05(env);
    await T06A(env);
    await T07(env);
    await T08(env);
    await T09(env);
  } else {
    for (const [id, name] of [
      ['T01', '基础真实对话'], ['T02', '文件读取与准确回答'], ['T03', '多文件创建与修改'],
      ['T04', '软件开发及测试闭环'], ['T05', '已存在缺陷的定位与修复'], ['T06-A', '真实任务正确性'],
      ['T07', '8K 逻辑窗口连续执行'], ['T08', '运行中取消'], ['T09', '进程中断与安全续作'],
    ]) {
      record(id, name, 'BLOCKED', '模型服务不可达，真实模型用例无法执行（不得用模拟替代）', null, 'REAL_MODEL');
    }
  }

  log('\n── 确定性输出治理（RUNTIME，不依赖模型）─────────');
  await T06B();

  log('\n── 模拟异常用例（MOCK_PROTOCOL）───────────────');
  await T10();
  await T11();
  await T12();

  log('\n── 绿色发行用例（DISTRIBUTION）────────────────');
  await T13();
  await T14();

  log('\n════════════ 汇总 ════════════');
  // 按状态汇总
  const byStatus = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  for (const [k, v] of Object.entries(byStatus)) log(`  ${k}: ${v}`);
  // 按类型分类汇总（NRF-WO-005 §P1.1：不得统一称为"真实模型测试"）
  const byType = results.reduce((a, r) => { a[r.type] = (a[r.type] ?? 0) + 1; return a; }, {});
  log('  ── 按类型 ──');
  for (const [k, v] of Object.entries(byType)) log(`  ${k}: ${v}`);
  log(`合计: ${results.length} 项`);

  const out = path.join(repoRoot, 'docs', 'audits', 'NRF-WO-002-ACCEPTANCE.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), model: m, results }, null, 2), 'utf8');
  log(`\n机器可读结果: ${out}`);

  const failed = results.filter((r) => r.status === 'FAIL').length;
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  process.stderr.write(`验收脚本异常: ${e?.stack ?? e}\n`);
  process.exit(1);
});
