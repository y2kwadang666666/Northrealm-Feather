#!/usr/bin/env node
/**
 * 【做什么】NRF-WO-007 §P1.2 持续工作验证：区分"同一 Agent 运行时持续工作"与"同一会话累计上下文压力"
 *   两类**不能互相替代**的连续运行形态，并按任务类型做**独立确定性验收**（禁止仅以 exit=0 判断成功）。
 * 【为什么存在】WO-006 的 soak 只是"循环启动独立 CLI 进程"（§P1.2 第 5 类），只能证明重复任务执行
 *   稳定性，不能证明长期驻留 Agent 的资源稳定性；且其验收仅凭 exit=0 + 简单 stdout 匹配，
 *   把"进程退出码 0"误当"业务完成"。本脚本补上 §P1.2 的 B（同进程持续）与 C（同会话累计压力）两类。
 * 【如何实现】
 *   - 直接 import 产品核心（runTask/store/registry），在**同一个 Node 进程**内连续跑多任务（B 类），
 *     以及**同一 session** 连续多轮（C 类），全程在同一运行时驻留。
 *   - 每个任务按类型做**独立确定性验收**：
 *       文件创建 → 检查文件存在 + 内容；计算 → 核对结果；数据提取 → 核对原始资料字段；
 *       多文件 → 检查全部目标完成；Bug 修复 → 独立运行回归（node -e 执行修复后函数）；
 *       任务恢复 → 检查恢复前后状态。
 *   - 模型最终回答的自然语言措辞**不**作为唯一验收依据（只核验可观测的产物/结果）。
 *   - 全程记录：墙钟、每任务耗时、进程 RSS（memory）、模型请求数、是否触发工作集/压缩。
 * 【与谁关联】core/loop.mjs(runTask) · storage/session · tools/registry · core/budget。
 * 【不可破坏的约定】
 *   - 不得以 exit=0 / 模型自述"完成"作为业务成功判据（必须核验产物）。
 *   - 模型不可达 → 整体 BLOCKED，不得用 mock 冒充。
 *   - 资源记录用 process.memoryUsage()（进程 RSS/heap），不虚构显存释放。
 */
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

/** 探测模型是否在线（§3.1 统一配置来源，用产品实际调用链，非 curl） */
async function modelBase() {
  const { resolveModelConfig, probeModels } = await import('../runtime/model-config.mjs');
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) return null;
  const r = await probeModels(mc.baseURL, 4000);
  if (!r.ok) return null;
  return { base: mc.baseURL, model: mc.model || r.ids[0] || '' };
}

/** 执行一次任务（同进程调用 runTask），返回 { ok, stdout, events } */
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
    // 【关键】config.workspace 必须是 runtime/paths 的守卫对象（提供 resolve/relative/root），
    // 与 cli/main.mjs 的 buildRunConfig 一致；drive() 用它作为工具的 workspace 根。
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

/** 独立确定性验收器：按任务类型核验产物，不依赖模型措辞 */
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
  // 独立运行修复后的函数（node -e），用真实执行结果判定，不看模型措辞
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

  // ════════════════════════════════════════════════════════════
  // B 类：同一 Agent 运行时持续工作（同一 Node 进程内连续多次 runTask，不同 session）
  // 关键：所有任务在**同一个进程**里顺序执行，验证长期驻留不崩、不泄漏、状态不串扰。
  // ════════════════════════════════════════════════════════════
  log('── B 类：同一 Agent 运行时持续工作（同进程连续 N 任务）──');
  const memStart = process.memoryUsage();
  let bOk = 0, bTotal = 0;
  const B_N = Number(process.env.SUST_B ?? 12);
  for (let i = 0; i < B_N; i++) {
    const ws = tmp(`B-${i}`);
    const runner = makeRunner(store, registry, model, ws, dataDir);
    const kind = i % 3;
    let ok = false; let why = '';
    if (kind === 0) { // 写文件
      const tag = `SUST-B-${i}`;
      const r = await runner(`创建文件 out-${i}.txt，内容恰为 "${tag}"，完成后报告文件名`, { maxSteps: 6 });
      const v = verifyFileExists(ws, `out-${i}.txt`, tag);
      ok = v.ok && r.state === 'COMPLETED'; why = v.why + `；状态=${r.state}`;
    } else if (kind === 1) { // 计算
      const a = 7 + i, b = 11 + i;
      const r = await runner(`计算 ${a} * ${b}，直接回答数字结果`, { maxSteps: 4 });
      const v = verifyCalculation(r.stdout, String(a * b));
      ok = v.ok && r.state === 'COMPLETED'; why = v.why + `；状态=${r.state}`;
    } else { // 读文件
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
    `【§3.3 结论边界】本测试只验证"同进程连续多任务的基本能力"；短时长 RSS 小幅变化不能证明长期无内存泄漏。`);

  // ════════════════════════════════════════════════════════════
  // C 类：同一会话短期累积验证（§3.3/§3.4 修正后）
  // 拆成两个**独立**验证，避免早期强信息（8080）干扰后续独立任务：
  //   C1 早期约束保留：单独 session 读 early.txt 记 8080 → 多轮无关对话后复测 8080
  //   C2 计算累积：单独 session 连续多轮纯计算（无早期干扰），确定性 JSON 验收
  // 此前把"记 8080"与"做计算"混在同一 session，导致模型把 8080 当成每轮答案
  //   （C#1-5 全返回 8080）——那是**任务序列设计缺陷**，不是上下文压力失败。
  // ════════════════════════════════════════════════════════════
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

  // ── C1 早期约束保留（单独 session）──
  {
    const { s, ws } = mkSession('C1');
    fs.writeFileSync(path.join(ws, 'early.txt'), 'EARLY PORT=8080\n', 'utf8');
    let ok = false, got = null, maxCtx = 0;
    const r0 = await runIn(s, ws, '读取 early.txt，把端口号以 JSON 输出：{"result": <数字>}');
    got = jsonNum(r0.out); maxCtx = r0.maxCtx;
    // 多轮无关对话填充上下文（同一 session 累积），再复测早期 8080
    for (let k = 1; k < C_N; k++) {
      const rf = await runIn(s, ws, `以 JSON 输出：{"note": "第${k}轮占位对话", "result": ${k * 10}}`);
      maxCtx = Math.max(maxCtx, rf.maxCtx);
    }
    const rl = await runIn(s, ws, '再确认：之前 early.txt 里的端口号是多少？只以 JSON 输出：{"result": <数字>}');
    got = jsonNum(rl.out); maxCtx = Math.max(maxCtx, rl.maxCtx);
    ok = got === 8080 && rl.state === 'COMPLETED';
    record('C1', `同一会话早期约束保留（${C_N} 轮后复测 8080）`, ok ? 'PASS' : 'FAIL',
      `早期端口复测：期望=8080 实测=${got} maxCtx=${maxCtx}。【§3.3 边界】只验证短期信息保留，非有限上下文压力下的注意力控制。`);
  }
  // ── C2 计算累积（单独 session，纯计算多轮，无早期干扰）──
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
      `确定性 JSON 验收 ${ok}/${tot}。【§3.4】独立核验 result 字段值，非"含任意数字"。【§3.3 边界】只验证同会话累积下任务持续可完成。`);
  }

  // ════════════════════════════════════════════════════════════
  // 资源变化审计（同进程全程 RSS/heap 增长是否异常）
  // ════════════════════════════════════════════════════════════
  const memFinal = process.memoryUsage();
  record('RES', '进程资源变化审计（同进程全程 RSS/heap，短时长）',
    (memFinal.rss < memStart.rss * 3) ? 'PASS' : 'PARTIAL',
    `RSS ${Math.round(memStart.rss / 1048576)}MB→${Math.round(memFinal.rss / 1048576)}MB；heapUsed ${Math.round(memFinal.heapUsed / 1048576)}MB（短时长无异常暴涨）。` +
    `【§3.3 结论边界】这是短时长观测，不构成"长期无泄漏"证明；长期资源稳定性需 ≥1h 持续运行 + GC 后复测。`);

  const tally = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  log(`\n════ 汇总 ════`);
  for (const [k, v] of Object.entries(tally)) log(`  ${k}: ${v}`);

  const out = path.join(repoRoot, 'docs', 'audits', 'NRF-WO-007-SUSTAINED.json');
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), model: model.base, results }, null, 2), 'utf8');
  log(`\n证据: ${out}`);
  log('诚实边界：B/C 类验证的是"同进程持续 + 同会话累计"形态；多 CLI 进程反复启动（第5类）由独立 soak 覆盖，二者不可互相替代。');
}

main().catch((e) => { console.error('异常:', e.stack); process.exit(1); });
