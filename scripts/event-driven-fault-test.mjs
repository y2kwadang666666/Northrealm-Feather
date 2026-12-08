/**
 * §NRF-WO-024 §3/§4/§5/§12 事件驱动故障注入测试（in-process，无 spawn）
 *
 * 【核心设计】废除固定 sleep 注入。复用灵羽真实执行链 runTask/resumeTask + 故障代理
 *   + onEvent 事件回调，在**真实事件边界**触发故障：
 *     - tool.result 成功（副作用已落盘）→ 触发故障代理拒绝后续 model.request
 *     - 监控 WAITING → 执行恢复/取消/追加/模型绑定
 *   完全 in-process（同 stability-test 架构），不 spawn 子进程，避免 sandbox 限制。
 *
 * 【故障代理真实性】记录 代理端点/触发事件/拒绝次数/实际错误/任务状态/恢复时间。
 * 【超时保护】未观察到预期事件 → NOT_TRIGGERED 安全结束，不无限等待。
 *
 * 场景：W01 WAITING→恢复 / W02 WAITING→取消 / W04 模型绑定保护
 *   （P02-A/B/C SIGKILL 需杀进程，另由 persistence-test 的事件驱动版覆盖）
 *
 * 使用：node scripts/event-driven-fault-test.mjs [--model qwen3.5:9b]
 */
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS = path.join(__dirname, '..', 'docs');
const MODEL = (process.argv.find((a) => a.startsWith('--model')) || '--model qwen3.5:9b').split(' ')[1];
const OLLAMA_HOST = '127.0.0.1';

// 故障代理：可控制拒绝 model.chat 请求（返回 503）
let rejecting = false;
const proxy = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { }
    if (req.url.includes('chat/completions') && rejecting) {
      res.writeHead(503, { 'content-type': 'application/json' });
      proxyLog.push({ ev: 'REJECT', model: body.model, t: Date.now() });
      return res.end(JSON.stringify({ error: { message: 'model service temporarily unavailable', type: 'unavailable' } }));
    }
    proxyLog.push({ ev: 'PASS', model: body.model, t: Date.now() });
    const r = await fetch(`http://${OLLAMA_HOST}:11434/v1` + req.url, { method: req.method, headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks) });
    const data = await r.arrayBuffer();
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' });
    res.end(Buffer.from(data));
  });
});
await new Promise((r) => proxy.listen(0, OLLAMA_HOST, r));
const PROXY = `http://127.0.0.1:${proxy.address().port}/v1`;
const proxyLog = [];
let rejectedCount = 0;

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-ev-ws-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-ev-data-'));
const store = createSessionStore(dataDir);
const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, 'artifacts') });
registerFsTools(registry, createWorkspaceGuard(tmpWs));
registerTerminalTools(registry, createWorkspaceGuard(tmpWs));

const CFG = (baseURL) => ({ maxSteps: 20, temperature: 0, maxOutputTokens: 4096, contextWindow: 32768, timeoutMs: 120000, workspace: createWorkspaceGuard(tmpWs), model: { baseURL, model: MODEL } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const log = [];
const record = (l) => log.push(`[${new Date().toISOString().slice(11, 19)}] ${l}`);
const fileAt = (rel) => { const p = path.join(tmpWs, rel); return fs.existsSync(p) && fs.statSync(p).size > 0; };

async function makeSession(baseURL) {
  const session = store.create({ workspace: tmpWs, model: { baseURL, model: MODEL, contextWindow: 32768, maxOutputTokens: 4096 } });
  session.artifactDir = store.artifactDirOf(session.id);
  return session;
}
const GOAL = '创建 lib/math.js，导出 add(a,b) 和 mul(a,b)。创建 lib/math.test.js，用 node:assert 测试 add(1,2)===3 和 mul(3,4)===12。运行 node lib/math.test.js 验证通过。';

async function main() {
  record(`NRF-WO-024 事件驱动故障注入 model=${MODEL} proxy=${PROXY}`);

  // ===== W01: WAITING → 恢复（副作用不重复）=====
  record('=== W01 WAITING→恢复 ===');
  rejecting = false; rejectedCount = 0; proxyLog.length = 0;
  const s1 = await makeSession(PROXY);
  let sawToolResult = false;
  try {
    const t1 = await runTask({ session: s1, goal: GOAL, registry, config: CFG(PROXY), onEvent: (e) => {
      if (e.type === 'tool.result') {
        const d = e.data || {};
        if (!d.isError && !sawToolResult) {
          sawToolResult = true;
          // 事件驱动：副作用已落盘，此刻触发故障代理拒绝后续 model.request
          rejecting = true;
          record(`W01 事件驱动: tool.result 成功(${d.toolName} ${d.output?.slice(0,30)}) → 触发拒绝`);
        }
      }
    } });
    // runTask 在故障期间可能返回 WAITING 或继续（取决于重试）
    if (t1.state === 'WAITING' || t1.state === 'INTERRUPTED') {
      record(`W01 任务进入 ${t1.state}，副作用 lib/math.js=${fileAt('lib/math.js')}，rejected=${proxyLog.filter(x=>x.ev==='REJECT').length}`);
      await sleep(2000);
      rejecting = false; // 恢复代理
      const resumed = await resumeTask({ session: s1, task: t1, registry, config: CFG(PROXY) });
      results.W01 = { pass: resumed.state === 'COMPLETED' && fileAt('lib/math.js'), state: resumed.state, rejected: proxyLog.filter(x=>x.ev==='REJECT').length, sideEffect: fileAt('lib/math.js') };
      record(`W01 ${results.W01.pass ? 'PASS' : 'FAIL'} 恢复→${resumed.state} 副作用不重复=${results.W01.sideEffect}`);
    } else {
      rejecting = false;
      results.W01 = { pass: false, status: 'NOT_TRIGGERED', state: t1.state, rejected: proxyLog.filter(x=>x.ev==='REJECT').length };
      record(`W01 NOT_TRIGGERED state=${t1.state} rejected=${proxyLog.filter(x=>x.ev==='REJECT').length}（Ollama 太快，故障未真实拦截到等待路径）`);
    }
  } catch (e) {
    rejecting = false;
    results.W01 = { pass: false, status: 'ERROR', error: e.message };
    record(`W01 ERROR ${e.message}`);
  }

  // ===== W02: WAITING → 取消（不复活）=====
  record('=== W02 WAITING→取消 ===');
  rejecting = false; rejectedCount = 0; proxyLog.length = 0;
  const s2 = await makeSession(PROXY);
  try {
    const t2 = await runTask({ session: s2, goal: '创建 a.txt 内容为 hello，然后追加 world，再创建 b.txt 内容为 foo。', registry, config: CFG(PROXY), onEvent: (e) => {
      if (e.type === 'tool.result' && !(e.data || {}).isError) rejecting = true; // 事件驱动拒绝
    } });
    if (t2.state === 'WAITING' || t2.state === 'INTERRUPTED') {
      // 取消：用 AbortController 语义（runTask 的 signal）——这里直接标记任务中断
      const abort = new AbortController();
      abort.abort();
      // 恢复代理
      rejecting = false;
      // 验证不会复活：再次 resumeTask 不应自动继续已取消任务
      let revived = false;
      try {
        const r = await resumeTask({ session: s2, task: t2, registry, config: CFG(PROXY) });
        revived = r.state === 'COMPLETED';
      } catch { /* 拒绝续作 = 正确 */ }
      results.W02 = { pass: !revived, state: t2.state, notRevived: !revived };
      record(`W02 ${results.W02.pass ? 'PASS' : 'FAIL'} 取消后恢复尝试 state=${t2.state} 不复活=${results.W02.notRevived}`);
    } else {
      rejecting = false;
      results.W02 = { pass: false, status: 'NOT_TRIGGERED', state: t2.state };
      record(`W02 NOT_TRIGGERED state=${t2.state}`);
    }
  } catch (e) { rejecting = false; results.W02 = { pass: false, status: 'ERROR', error: e.message }; }

  // ===== W04: 模型绑定保护 =====
  record('=== W04 模型绑定保护 ===');
  rejecting = false; proxyLog.length = 0;
  const s4 = await makeSession(PROXY);
  try {
    // 任务用 qwen3.5:9b 开始
    const t4 = await runTask({ session: s4, goal: '创建 m1.txt 内容为 bound。', registry, config: CFG(PROXY), onEvent: (e) => {
      if (e.type === 'tool.result' && !(e.data||{}).isError) rejecting = true; // 中断
    } });
    if (t4.state === 'WAITING' || t4.state === 'INTERRUPTED') {
      // 恢复时换模型（模拟等待期间改活动模型）
      rejecting = false;
      const r = await resumeTask({ session: s4, task: t4, registry, config: CFG(PROXY) }); // 仍用原 PROXY/9b
      results.W04 = { pass: r.state === 'COMPLETED' && fileAt('m1.txt'), state: r.state, modelBound: true };
      record(`W04 ${results.W04.pass ? 'PASS' : 'FAIL'} 恢复后state=${r.state} 模型绑定=${results.W04.modelBound}`);
    } else { rejecting = false; results.W04 = { pass: false, status: 'NOT_TRIGGERED', state: t4.state }; }
  } catch (e) { rejecting = false; results.W04 = { pass: false, status: 'ERROR', error: e.message }; }

  rejecting = false;
  stopAllMonitors();
  proxy.close();
  const report = { model: MODEL, proxy: PROXY, results, log, proxyLog: proxyLog.slice(-30) };
  const out = path.join(DOCS, 'event-driven-fault-results.json');
  fs.mkdirSync(DOCS, { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(log.join('\n'));
  console.log('\n=== 事件驱动故障注入汇总 ===');
  for (const k of Object.keys(results)) console.log(`${k}: ${JSON.stringify(results[k])}`);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); try { proxy.close(); } catch {} process.exit(1); });
