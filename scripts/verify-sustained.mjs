// Script: verify-sustained.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { runTask } = await import('../core/loop.mjs');
const { createSessionStore } = await import('../storage/session.mjs');
const { createToolRegistry } = await import('../tools/registry.mjs');
const { registerFsTools } = await import('../tools/fs.mjs');
const { registerTerminalTools } = await import('../tools/terminal.mjs');
const { createWorkspaceGuard } = await import('../runtime/paths.mjs');

const log = (s = '') => process.stdout.write(`${s}\n`);
const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  const icon = { PASS: '✅', FAIL: '❌', PARTIAL: '⬜', BLOCKED: '⛔' }[status] ?? '?';
  log(`${icon} ${id} ${name} — ${status}\n     ${detail}`);
}

function tmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-sust-${tag}-`)); }

async function modelBase() {
  const { resolveModelConfig, probeModels } = await import('../runtime/model-config.mjs');
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) return null;
  const r = await probeModels(mc.baseURL, 4000);
  if (!r.ok) return null;
  return { base: mc.baseURL, model: mc.model || r.ids[0] || '' };
}

function makeRunner(store, registry, model, workspace, dataDir) {
  return async function run(goal, { maxSteps = 8, window = 16384 } = {}) {
    const session = store.create({
      workspace,
      model: { baseURL: model.base, model: model.model, contextWindow: window, maxOutputTokens: 4096 },
    });
    session.artifactDir = store.artifactDirOf(session.id);
    let stdout = '';
    const events = [];
    const t0 = Date.now();
    const task = await runTask({
      session, goal, registry,
      config: { maxSteps, temperature: 0, maxOutputTokens: 4096, contextWindow: window, timeoutMs: 120000, workspace: createWorkspaceGuard(workspace) },
      onEvent: (e) => { events.push(e); if (e.type === 'model.delta' && e.data?.delta && e.data.type === 'text') stdout += e.data.delta; },
    });
    const durMs = Date.now() - t0;
    const state = task.state ?? 'UNKNOWN';
    return { task, state, stdout, events, durMs };
  };
}

function verifyFileExists(ws, name, mustContain) {
  const p = path.join(ws, name);
  if (!fs.existsSync(p)) return { ok: false, why: `文件 ${name} 不存在` };
  const content = fs.readFileSync(p, 'utf8');
  if (mustContain && !content.includes(mustContain)) return { ok: false, why: `文件 ${name} 不含 ${JSON.stringify(mustContain)}` };
  return { ok: true, why: `文件 ${name} 存在${mustContain ? ' 且含 ' + JSON.stringify(mustContain) : ''}` };
}
function verifyCalculation(stdout, expect) {
  return { ok: stdout.includes(expect), why: `期望输出含 ${JSON.stringify(expect)}` };
}
function verifyFixByRunning(ws, fileFn, expectVal) {
  return new Promise((res) => {
    const c = spawn(process.execPath, ['-e', `import(${JSON.stringify(path.join(ws, fileFn))}).then(m=>console.log(m.f(5)))`], { cwd: ws, stdio: ['ignore', 'pipe', 'pipe'] });
    let o = ''; c.stdout.on('data', (b) => o += b); c.stderr.on('data', (b) => o += b);
    c.on('close', () => res({ ok: o.trim() === String(expectVal), why: `修复后 f(5) 实际=${JSON.stringify(o.trim())} 期望=${expectVal}` }));
  });
}

async function main() {
  const model = await modelBase();
  log(`模型=${model ? `${model.model} @ ${model.base}` : '不可达'}\n`);
  if (!model) {
    for (const id of ['B1', 'B2', 'C1', 'C2', 'RES']) record(id, '持续工作', 'BLOCKED', '模型不可达（不得 mock 冒充）');
    log('模型不可达，全部 BLOCKED');
    process.exit(0);
  }

  const dataDir = tmp('sust-data');
  const store = createSessionStore(dataDir);
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, '.artifacts') });
  registerFsTools(registry);
  registerTerminalTools(registry);

  log('── B 类：同一 Agent 运行时持续工作（同进程连续 N 任务）──');
  const memStart = process.memoryUsage();
  let bOk = 0, bTotal = 0;
  const B_N = Number(process.env.SUST_B ?? 12);
  for (let i = 0; i < B_N; i++) {
    const ws = tmp(`B-${i}`);
    const runner = makeRunner(store, registry, model, ws, dataDir);
    const kind = i % 3;
    let ok = false; let why = '';
    if (kind === 0) {
      const tag = `SUST-B-${i}`;
      const r = await runner(`创建文件 out-${i}.txt，内容恰为 "${tag}"，完成后报告文件名`, { maxSteps: 6 });
      const v = verifyFileExists(ws, `out-${i}.txt`, tag);
      ok = v.ok && r.state === 'COMPLETED'; why = v.why + `；状态=${r.state}`;
    } else if (kind === 1) {
      const a = 7 + i, b = 11 + i;
      const r = await runner(`计算 ${a} * ${b}，直接回答数字结果`, { maxSteps: 4 });
      const v = verifyCalculation(r.stdout, String(a * b));
      ok = v.ok && r.state === 'COMPLETED'; why = v.why + `；状态=${r.state}`;
    } else {
      const n = 50 + i * 3;
      fs.writeFileSync(path.join(ws, `d-${i}.txt`), 'Q'.repeat(n), 'utf8');
      const r = await runner(`读取 d-${i}.txt 并报告它的字符数`, { maxSteps: 6 });
      ok = r.stdout.includes(String(n)) && r.state === 'COMPLETED'; why = `期望报告 ${n}；状态=${r.state}`;
    }
    bTotal++; if (ok) bOk++;
    const rss = process.memoryUsage().rss;
    log(`  B#${i} ${kind === 0 ? '写文件' : kind === 1 ? '计算' : '读文件'} ${ok ? '✓' : '✗'} ${why}（RSS=${Math.round(rss / 1048576)}MB）`);
  }
  const memEnd = process.memoryUsage();
  const rssDelta = Math.round((memEnd.rss - memStart.rss) / 1048576);
  record('B1', `同一 Agent 运行时连续工作（同进程连续 ${B_N} 任务，独立验收）`, bOk === bTotal ? 'PASS' : bOk >= bTotal * 0.6 ? 'PARTIAL' : 'FAIL',
    `完成 ${bOk}/${bTotal}（文件/计算/读文件独立核验）；进程 RSS ${Math.round(memStart.rss / 1048576)}MB→${Math.round(memEnd.rss / 1048576)}MB（Δ=${rssDelta}MB）。` +
    `【结论边界】本测试只验证"同进程连续多任务的基本能力"；短时长 RSS 小幅变化不能证明长期无内存泄漏。`);

  log('\n── C 类：同一会话短期累积验证（早期约束保留 + 计算累积，分离设计）──');
  const C_N = Number(process.env.SUST_C ?? 6);
  const mkSession = (tag) => {
    const ws = tmp(tag);
    const s = store.create({ workspace: ws, model: { baseURL: model.base, model: model.model, contextWindow: 16384, maxOutputTokens: 4096 } });
    s.artifactDir = store.artifactDirOf(s.id);
    return { s, ws };
  };
  const runIn = async (s, ws, goal) => {
    let out = ''; const events = [];
    const task = await runTask({
      session: s, goal, registry,
      config: { maxSteps: 4, temperature: 0, maxOutputTokens: 4096, contextWindow: 16384, timeoutMs: 60000, workspace: createWorkspaceGuard(ws) },
      onEvent: (e) => { events.push(e); if (e.type === 'model.delta' && e.data?.delta && e.data.type === 'text') out += e.data.delta; },
    });
    const maxCtx = events.reduce((m, e) => Math.max(m, e.data?.budget?.finalTotal ?? 0), 0);
    return { state: task.state ?? 'UNKNOWN', out, maxCtx };
  };
  const jsonNum = (s) => { const m = s.match(/"result"\s*:\s*(\d+)/); return m ? Number(m[1]) : null; };

  {
    const { s, ws } = mkSession('C1');
    fs.writeFileSync(path.join(ws, 'early.txt'), 'EARLY PORT=8080\n', 'utf8');
    let ok = false, got = null, maxCtx = 0;
    const r0 = await runIn(s, ws, '读取 early.txt，把端口号以 JSON 输出：{"result": <数字>}');
    got = jsonNum(r0.out); maxCtx = r0.maxCtx;
    for (let k = 1; k < C_N; k++) {
      const rf = await runIn(s, ws, `以 JSON 输出：{"note": "第${k}轮占位对话", "result": ${k * 10}}`);
      maxCtx = Math.max(maxCtx, rf.maxCtx);
    }
    const rl = await runIn(s, ws, '再确认：之前 early.txt 里的端口号是多少？只以 JSON 输出：{"result": <数字>}');
    got = jsonNum(rl.out); maxCtx = Math.max(maxCtx, rl.maxCtx);
    ok = got === 8080 && rl.state === 'COMPLETED';
    record('C1', `同一会话早期约束保留（${C_N} 轮后复测 8080）`, ok ? 'PASS' : 'FAIL',
      `早期端口复测：期望=8080 实测=${got} maxCtx=${maxCtx}。【边界】只验证短期信息保留，非有限上下文压力下的注意力控制。`);
  }
  {
    const { s, ws } = mkSession('C2');
    let ok = 0, tot = 0;
    for (let i = 1; i <= C_N; i++) {
      const r = await runIn(s, ws, `计算 ${i} * ${i}，只以 JSON 输出：{"result": <积的数字>}`);
      const expect = i * i; const got = jsonNum(r.out);
      const pass = (got === expect) && r.state === 'COMPLETED';
      tot++; if (pass) ok++;
      log(`  C2#${i} ${i}*${i} ${pass ? '✓' : '✗'} 期望=${expect} 实测=${got} 状态=${r.state} maxCtx=${r.maxCtx}`);
    }
    record('C2', `同一会话计算累积（${C_N} 轮纯计算，无早期干扰）`, ok === tot ? 'PASS' : ok >= tot * 0.6 ? 'PARTIAL' : 'FAIL',
      `确定性 JSON 验收 ${ok}/${tot}。独立核验 result 字段值，非"含任意数字"。【边界】只验证同会话累积下任务持续可完成。`);
  }

  const memFinal = process.memoryUsage();
  record('RES', '进程资源变化审计（同进程全程 RSS/heap，短时长）',
    (memFinal.rss < memStart.rss * 3) ? 'PASS' : 'PARTIAL',
    `RSS ${Math.round(memStart.rss / 1048576)}MB→${Math.round(memFinal.rss / 1048576)}MB；heapUsed ${Math.round(memFinal.heapUsed / 1048576)}MB（短时长无异常暴涨）。` +
    `【结论边界】这是短时长观测，不构成"长期无泄漏"证明；长期资源稳定性需 ≥1h 持续运行 + GC 后复测。`);

  const tally = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  log(`\n════ 汇总 ════`);
  for (const [k, v] of Object.entries(tally)) log(`  ${k}: ${v}`);

  const out = path.join(repoRoot, 'docs', 'audits', 'SUSTAINED.json');
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), model: model.base, results }, null, 2), 'utf8');
  log(`\n证据: ${out}`);
  log('诚实边界：B/C 类验证的是"同进程持续 + 同会话累计"形态；多 CLI 进程反复启动（第5类）由独立 soak 覆盖，二者不可互相替代。');
}

main().catch((e) => { console.error('异常:', e.stack); process.exit(1); });
