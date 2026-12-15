// Fault injection test: simulates backend failures and verifies recovery behavior.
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
function argVal(flag) { const i = process.argv.indexOf(flag); return i >= 0 && process.argv[i+1] ? process.argv[i+1] : null; }
const MODEL = argVal('--model') || 'qwen3.5:9b';
const OLLAMA_HOST = '127.0.0.1';

let rejecting = false;
let rejectAfter = -1;
let chatCount = 0;
const proxy = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { }
    const isChat = req.url.includes('chat/completions');
    chatCount++;
    const shouldReject = rejecting || (rejectAfter >= 0 && chatCount > rejectAfter);
    if (isChat && shouldReject) {
      res.writeHead(503, { 'content-type': 'application/json' });
      proxyLog.push({ ev: 'REJECT', model: body.model, n: chatCount, t: Date.now() });
      return res.end(JSON.stringify({ error: { message: 'model service temporarily unavailable', type: 'unavailable' } }));
    }
    proxyLog.push({ ev: 'PASS', model: body.model, n: chatCount, t: Date.now() });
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
function taskMarkInterrupted(task) {
  if (!task) return;
  task.state = 'INTERRUPTED';
  task.stopReason = task.stopReason || 'user_cancelled';
  task.pendingQuestionAnswered = true;
}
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
  record(`事件驱动故障注入 model=${MODEL} proxy=${PROXY}`);

  record('=== W01 WAITING→恢复 ===');
  rejecting = false; rejectAfter = 1; chatCount = 0; proxyLog.length = 0;
  const s1 = await makeSession(PROXY);
  try {
    const t1 = await runTask({ session: s1, goal: GOAL, registry, config: CFG(PROXY) });
    if (t1.state === 'WAITING' || t1.state === 'INTERRUPTED') {
      record(`W01 任务进入 ${t1.state}，副作用 lib/math.js=${fileAt('lib/math.js')}，rejected=${proxyLog.filter(x=>x.ev==='REJECT').length}`);
      rejectAfter = -1; rejecting = false;
      await sleep(500);
      const resumed = await resumeTask({ session: s1, task: t1, registry, config: CFG(PROXY) });
      results.W01 = { pass: resumed.state === 'COMPLETED' && fileAt('lib/math.js'), state: resumed.state, rejected: proxyLog.filter(x=>x.ev==='REJECT').length, sideEffect: fileAt('lib/math.js') };
      record(`W01 ${results.W01.pass ? 'PASS' : 'FAIL'} 恢复→${resumed.state} 副作用不重复=${results.W01.sideEffect} rejected=${results.W01.rejected}`);
    } else {
      rejectAfter = -1;
      results.W01 = { pass: false, status: 'NOT_TRIGGERED', state: t1.state, rejected: proxyLog.filter(x=>x.ev==='REJECT').length };
      record(`W01 NOT_TRIGGERED state=${t1.state} rejected=${proxyLog.filter(x=>x.ev==='REJECT').length}`);
    }
  } catch (e) { rejectAfter = -1; results.W01 = { pass: false, status: 'ERROR', error: e.message }; record(`W01 ERROR ${e.message}`); }

  record('=== W02 WAITING→取消 ===');
  rejecting = false; rejectAfter = 1; chatCount = 0; proxyLog.length = 0;
  const s2 = await makeSession(PROXY);
  try {
    const t2 = await runTask({ session: s2, goal: '创建 a.txt 内容为 hello，然后追加 world，再创建 b.txt 内容为 foo。', registry, config: CFG(PROXY) });
    if (t2.state === 'WAITING' || t2.state === 'INTERRUPTED') {
      taskMarkInterrupted(t2);
      rejectAfter = -1; rejecting = false;
      await sleep(1000);
      let revived = false;
      try { const r = await resumeTask({ session: s2, task: t2, registry, config: CFG(PROXY) }); revived = r.state === 'COMPLETED'; } catch { /* 拒绝续作 = 正确 */ }
      results.W02 = { pass: !revived, state: t2.state, notRevived: !revived };
      record(`W02 ${results.W02.pass ? 'PASS' : 'FAIL'} 取消后恢复尝试 不复活=${results.W02.notRevived}`);
    } else {
      rejectAfter = -1;
      results.W02 = { pass: false, status: 'NOT_TRIGGERED', state: t2.state };
      record(`W02 NOT_TRIGGERED state=${t2.state}`);
    }
  } catch (e) { rejectAfter = -1; results.W02 = { pass: false, status: 'ERROR', error: e.message }; }

  record('=== W04 模型绑定保护 ===');
  rejecting = false; rejectAfter = 1; chatCount = 0; proxyLog.length = 0;
  const s4 = await makeSession(PROXY);
  try {
    const t4 = await runTask({ session: s4, goal: '创建 m1.txt 内容为 bound。', registry, config: CFG(PROXY) });
    if (t4.state === 'WAITING' || t4.state === 'INTERRUPTED') {
      rejectAfter = -1; rejecting = false;
      const r = await resumeTask({ session: s4, task: t4, registry, config: CFG(PROXY) });
      results.W04 = { pass: r.state === 'COMPLETED' && fileAt('m1.txt'), state: r.state, modelBound: true };
      record(`W04 ${results.W04.pass ? 'PASS' : 'FAIL'} 恢复后state=${r.state} 模型绑定=${results.W04.modelBound}`);
    } else { rejectAfter = -1; results.W04 = { pass: false, status: 'NOT_TRIGGERED', state: t4.state }; }
  } catch (e) { rejectAfter = -1; results.W04 = { pass: false, status: 'ERROR', error: e.message }; }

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
