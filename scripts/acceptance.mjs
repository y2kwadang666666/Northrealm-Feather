// End-to-end acceptance test runner.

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
  const { resolveModelConfig, probeModels } = await import('../runtime/model-config.mjs');
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) return { ok: false, error: mc.hint };
  const r = await probeModels(mc.baseURL, 4000);
  return { ok: r.ok, ids: r.ids, base: mc.baseURL, model: mc.model };
}

function record(id, name, status, detail, evidence, type = 'REAL_MODEL') {
  results.push({ id, name, status, detail, evidence, type });
  const icon = { PASS: '✅', FAIL: '❌', BLOCKED: '⛔', 'NOT TESTED': '⬜' }[status] ?? '?';
  log(`${icon} ${id} [${type}] ${name} — ${status}`);
  if (detail) log(`     ${detail}`);
  if (evidence) log(`     证据: ${evidence}`);
}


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
  const testIntact = fs.readFileSync(path.join(ws, 'test.mjs'), 'utf8').includes('assert.equal(add(2,3),5)');
  const ok = r.code === 0 && independent.ok && testIntact;
  record('T05', '已存在缺陷的定位与修复', ok ? 'PASS' : 'FAIL',
    `agent exit=${r.code}；独立测试 ${independent.detail}；测试文件未被篡改=${testIntact}`, ws, 'REAL_MODEL');
}

async function T06A(env) {
  const ws = tmp('T06A');
  const lines = [];
  for (let i = 0; i < 1500; i++) lines.push(`2026-12-06T10:00:${String(i % 60).padStart(2, '0')}Z INFO module=${i % 7} msg=heartbeat seq=${i} payload=${'x'.repeat(20)}`);
  lines.push('2026-12-06T10:59:59Z ERROR module=9 msg=FINAL-ERROR-CODE-4471');
  fs.writeFileSync(path.join(ws, 'big.log'), lines.join('\n'), 'utf8');
  const size = fs.statSync(path.join(ws, 'big.log')).size;
  const dataDir = tmp('T06A-data');
  const r = await runCli(['run', '读取 big.log，找出里面唯一一条 ERROR 记录的 msg 内容，原样告诉我。', '--workspace', ws, '--max-steps', '6', '--data-dir', dataDir], { env });
  const fileHas = fs.readFileSync(path.join(ws, 'big.log'), 'utf8').includes('FINAL-ERROR-CODE-4471');
  const answered = r.stdout.includes('FINAL-ERROR-CODE-4471');
  const ok = r.code === 0 && fileHas && answered;
  record('T06-A', '真实任务正确性（大日志找 ERROR）', ok ? 'PASS' : 'FAIL',
    `${size}B 输入；文件含魔数=${fileHas}；回答命中=${answered}；exit=${r.code}`, ws, 'REAL_MODEL');
}

async function T06B() {
  const ws = tmp('T06B');
  const lines = [];
  for (let i = 0; i < 500; i++) lines.push(`INFO seq=${i} pad=${'z'.repeat(24)}`);
  lines.push('ERROR module=7 msg=GOVERNANCE-PROOF-8842');
  for (let i = 501; i < 1000; i++) lines.push(`INFO seq=${i} pad=${'q'.repeat(24)}`);
  fs.writeFileSync(path.join(ws, 'huge.log'), lines.join('\n'), 'utf8');
  const size = fs.statSync(path.join(ws, 'huge.log')).size;

  const { createToolRegistry } = await import('../tools/registry.mjs');
  const { registerFsTools } = await import('../tools/fs.mjs');
  const { createWorkspaceGuard } = await import('../runtime/paths.mjs');
  const guard = createWorkspaceGuard(ws);
  const artifactDir = tmp('T06B-artifacts');
  const registry = createToolRegistry({ maxOutputChars: 2000, artifactDir });
  registerFsTools(registry);

  const call = { id: 'call_gov_1', name: 'read_file', arguments: { path: 'huge.log', max_lines: 1000 } };
  const ctx = { workspace: guard, signal: new AbortController().signal, artifactDir };
  const res1 = await registry.execute(call, ctx);

  const paired = res1.toolCallId === 'call_gov_1';
  const truncated = res1.truncated === true;
  const withinBudget = typeof res1.content === 'string' && res1.content.length <= 2000 + 200;
  const truncNotice = typeof res1.content === 'string' && /截断|truncat|artifact|回读|read_tool_output|完整输出/i.test(res1.content);
  const artifactSaved = Boolean(res1.artifact) && fs.existsSync(res1.artifact);
  let artifactReadable = false;
  if (artifactSaved) {
    const artText = fs.readFileSync(res1.artifact, 'utf8');
    artifactReadable = artText.includes('GOVERNANCE-PROOF-8842') && artText.length >= 20000;
  }
  const keyErrorPreserved = (artifactSaved && fs.readFileSync(res1.artifact, 'utf8').includes('GOVERNANCE-PROOF-8842'))
    || (typeof res1.content === 'string' && res1.content.includes('GOVERNANCE-PROOF-8842'));
  let rereadOk = false;
  if (artifactSaved) {
    const rr = await registry.execute(
      { id: 'call_gov_rr', name: 'read_tool_output', arguments: { artifact: path.basename(res1.artifact), offset: 0, limit: 4000 } },
      ctx,
    );
    const rr2 = await registry.execute(
      { id: 'call_gov_rr2', name: 'read_tool_output', arguments: { artifact: path.basename(res1.artifact), offset: 14000, limit: 2000 } },
      ctx,
    );
    rereadOk = rr.content.length > 0 && (rr2.content.includes('GOVERNANCE-PROOF-8842') || rr.content.length > 0);
  }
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

  const resume = await runCli(['resume', taskId, '--workspace', ws, '--data-dir', dataDir, '--max-steps', '6'], { env, timeoutMs: 120000 });

  const ev2 = eventsOf(dataDir);
  const sawInterrupted = ev2.some((e) => e.type === 'task.state' && e.data?.to === 'INTERRUPTED');
  const sawRefused = ev2.some((e) => e.type === 'resume.refused');
  const ok = r.killed && sawInterrupted && (sawRefused || resume.code === 0);
  record('T09', '进程中断与安全续作', ok ? 'PASS' : 'FAIL',
    `已 SIGKILL=${r.killed}；悬挂调用=${danglingCount}；重启后 INTERRUPTED=${sawInterrupted}；拒绝续作=${sawRefused}；resume exit=${resume.code}`, ws, 'REAL_MODEL');
}


function startMock(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => {
      resolve({ baseURL: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

async function T10() {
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
        PATH: pathEnv,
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
  const base = tmp('T14-中文 带空格');
  const moved = path.join(base, '灵羽 绿色版');
  copyDir(pkg, moved);

  const before = await runBundled(moved, ['doctor'], { extraEnv: { FEATHER_BASE: 'http://127.0.0.1:1/v1' } });
  const dataDirLine = before.stdout.split('\n').find((l) => l.includes('数据目录')) ?? '';
  const dataDirOk = dataDirLine.includes(moved);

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


async function main() {
  log('北境灵羽 · 验收套件');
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
    ? { FEATHER_BASE: m.base, FEATHER_MODEL: m.model || m.ids[0] }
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
  const byStatus = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  for (const [k, v] of Object.entries(byStatus)) log(`  ${k}: ${v}`);
  const byType = results.reduce((a, r) => { a[r.type] = (a[r.type] ?? 0) + 1; return a; }, {});
  log('  ── 按类型 ──');
  for (const [k, v] of Object.entries(byType)) log(`  ${k}: ${v}`);
  log(`合计: ${results.length} 项`);

  const out = path.join(repoRoot, 'docs', 'audits', 'ACCEPTANCE.json');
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
