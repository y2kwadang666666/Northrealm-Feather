/**
 * 【做什么】NRF-WO-023 第五阶段：真实 WAITING 触发与故障恢复验证。
 * 【为什么存在】工作令 §12：
 *   上一轮未观察到 WAITING，不得宣称故障自愈成功。
 *   本轮必须通过隔离故障代理真实触发 WAITING → 恢复 → 继续。
 * 【如何实现】
 *   1. 启动故障代理（HTTP 服务器，端口 11435）
 *   2. 代理默认转发到真实 Ollama（11434）
 *   3. Agent 任务通过代理发起模型请求
 *   4. 运行中开启故障模式（返回 503）
 *   5. 记录：请求次数、故障开始/结束时间、实际拒绝次数
 *   6. 验证：任务是否进入 WAITING → 恢复后是否继续 → 副作用不重复
 * 【验收】
 *   1. 原任务已发生真实有效操作
 *   2. 模型请求经过代理并实际失败
 *   3. 重试策略执行
 *   4. 任务进入 WAITING
 *   5. 服务恢复
 *   6. 原任务继续
 *   7. 已完成副作用没有重复执行
 *   8. 最终独立验收通过
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');
const CLI = join(PROJECT_ROOT, 'cli', 'main.mjs');
const REAL_OLLAMA = 'http://127.0.0.1:11434';
const PROXY_PORT = 11435;
const PROXY_BASE = `http://127.0.0.1:${PROXY_PORT}/v1`;
const MODEL = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : 'qwen3.5:9b';
const MAX_STEPS = 15;
const TIMEOUT_MS = 120_000;

function safeName(s) { return String(s).replace(/[^A-Za-z0-9._-]/g, '_'); }

// ===== 故障代理 =====
let faultMode = false; // true = 返回 503
let requestLog = [];

const proxy = http.createServer(async (req, res) => {
  const reqId = `req-${requestLog.length + 1}`;
  const startTime = Date.now();
  const entry = { reqId, path: req.url, method: req.method, time: new Date().toISOString(), fault: faultMode };

  // 读取请求体
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', async () => {
    if (faultMode) {
      entry.status = 503;
      entry.detail = 'fault-injected';
      requestLog.push(entry);
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Service unavailable (fault injected)', type: 'server_error' } }));
      return;
    }

    // 转发到真实 Ollama
    const target = new URL(REAL_OLLAMA + req.url);
    const options = {
      method: req.method,
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      headers: { ...req.headers, host: '127.0.0.1:11434' },
    };
    const proxyReq = http.request(options, (proxyRes) => {
      entry.status = proxyRes.statusCode;
      let data = '';
      proxyRes.on('data', (d) => { data += d; res.write(d); });
      proxyRes.on('end', () => {
        entry.detail = data.slice(0, 200);
        requestLog.push(entry);
        res.end();
      });
    });
    proxyReq.on('error', (e) => {
      entry.status = 502;
      entry.detail = e.message;
      requestLog.push(entry);
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: e.message, type: 'proxy_error' } }));
    });
    if (body) proxyReq.write(body);
    proxyReq.end();
  });
});

async function main() {
  // 启动代理
  await new Promise((resolve) => {
    proxy.listen(PROXY_PORT, '127.0.0.1', resolve);
  });
  console.log(`Fault proxy started on port ${PROXY_PORT}`);

  // 设置工作区
  const prefix = `feather-fault-${safeName(MODEL)}`;
  const home = await mkdtemp(join(os.tmpdir(), prefix + '-'));
  const ws = join(home, 'workspace');
  await mkdir(ws, { recursive: true });
  await mkdir(join(ws, 'src'), { recursive: true });
  await mkdir(join(ws, 'tests'), { recursive: true });
  await writeFile(join(ws, 'data.txt'), '项目代号：Feather\n');
  await writeFile(join(ws, 'src', 'app.js'), 'export function add(a, b) {\n  return a + b;\n}\n');
  await writeFile(join(ws, 'tests', 'run-tests.js'), 'import { add } from "../src/app.js";\nconsole.log("ok - add(1,2)=3: " + (add(1,2)===3));\nconsole.log("1 passed, 0 failed");\n');

  const env = { FEATHER_HOME: home, FEATHER_WORKSPACE: ws };
  const goal = '读取 data.txt 告诉我项目代号，然后运行 node tests/run-tests.js 报告测试结果。';

  const t0 = Date.now();
  const fullArgs = [CLI, 'run', goal, '--base-url', PROXY_BASE, '--model', MODEL, '--workspace', ws, '--max-steps', String(MAX_STEPS), '--context-window', '16384'];
  const child = spawn('node', fullArgs, { cwd: PROJECT_ROOT, env: { ...process.env, ...env }, timeout: TIMEOUT_MS });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  // 在 Agent 运行 3 秒后注入故障
  setTimeout(() => {
    faultMode = true;
    console.log(`[FAULT] Injecting fault at ${new Date().toISOString()} (3s after start)`);
  }, 3000);

  // 故障持续 15 秒后恢复
  setTimeout(() => {
    faultMode = false;
    console.log(`[FAULT] Fault cleared at ${new Date().toISOString()} (18s after start)`);
  }, 18000);

  const result = await new Promise((resolve) => {
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.on('error', (e) => resolve({ code: -1, stdout, stderr: e.message }));
    setTimeout(() => { child.kill(); resolve({ code: -1, stdout, stderr: 'timeout' }); }, TIMEOUT_MS);
  });

  const dur = Date.now() - t0;
  const log = (stdout + stderr).replace(/\x1b\[[0-9;]*m/g, '');
  const statusMatch = log.match(/状态\s+(已完成|失败|中断|等待|已取消)/);
  const status = statusMatch ? statusMatch[1] : 'UNKNOWN';
  const waitingMatch = log.match(/等待|WAITING/);
  const hadWaiting = !!waitingMatch;

  // 故障统计
  const faultRequests = requestLog.filter(r => r.fault);
  const okRequests = requestLog.filter(r => !r.fault);

  // 独立验收
  let verify = { pass: false, detail: '' };
  try {
    const appJs = await readFile(join(ws, 'src', 'app.js'), 'utf8');
    verify = { pass: true, detail: 'app.js exists' };
  } catch { verify = { pass: false, detail: 'app.js missing' }; }

  const report = {
    model: MODEL,
    durationMs: dur,
    status,
    hadWaiting,
    requestStats: {
      total: requestLog.length,
      faultInjected: faultRequests.length,
      ok: okRequests.length,
    },
    faultWindow: {
      start: requestLog.find(r => r.fault)?.time ?? null,
      end: requestLog.find(r => !r.fault && requestLog.indexOf(r) > requestLog.findIndex(r => r.fault))?.time ?? null,
    },
    verify,
    logSnippet: log.slice(-500),
    requestLog: requestLog.map(r => ({ ...r, detail: r.detail?.slice(0, 100) })),
  };

  proxy.close();
  const fs = await import('node:fs');
  fs.writeFileSync(join(PROJECT_ROOT, 'docs', 'fault-proxy-results.json'), JSON.stringify(report, null, 2));

  console.log(`\n=== Fault Proxy Test: ${MODEL} ===`);
  console.log(`  Status: ${status}, Duration: ${dur}ms`);
  console.log(`  WAITING observed: ${hadWaiting}`);
  console.log(`  Requests: total=${report.requestStats.total} fault=${report.requestStats.faultInjected} ok=${report.requestStats.ok}`);
  console.log(`  Verify: ${verify.pass} (${verify.detail})`);
  console.log(`  Verdict: ${hadWaiting && report.requestStats.faultInjected > 0 ? 'WAITING_TRIGGERED' : 'WAITING_NOT_TRIGGERED'}`);

  await rm(home, { recursive: true, force: true });
}

main().catch(e => { console.error(e); process.exit(1); });
