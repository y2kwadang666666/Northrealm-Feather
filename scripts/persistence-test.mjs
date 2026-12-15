// Persistence test: verifies session data survives restarts.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, '..');
const DOCS = path.join(PROJECT_ROOT, 'docs');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const n = argv[i + 1]; if (n && !n.startsWith('--')) { args[k] = n; i++; } else args[k] = true; }
  }
  return args;
}
const args = parseArgs(process.argv.slice(2));
const MODEL = args.model || 'qwen3.5:9b';
const BASE = args.base || 'http://127.0.0.1:11434/v1';
const log = [];
const record = (line) => { log.push(`[${new Date().toISOString().slice(11, 19)}] ${line}`); };

const PORT = 18432;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function startServer() {
  return new Promise((resolve) => {
    const child = spawn('node', [path.join(PROJECT_ROOT, 'gui', 'server.mjs'), '--port', String(PORT)], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    let resolved = false;
    child.stdout.on('data', (d) => {
      stdout += d.toString();
      if (!resolved && stdout.includes(`http://127.0.0.1:${PORT}`)) {
        resolved = true;
        resolve({ child, url: BASE_URL });
      }
    });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (e) => { if (!resolved) { resolved = true; resolve({ child: null, error: e.message }); } });
    setTimeout(() => { if (!resolved) { resolved = true; resolve({ child, url: stdout.includes(`http://127.0.0.1:${PORT}`) ? BASE_URL : null, error: stderr.slice(-500) }); } }, 15000);
  });
}

function httpReq(url, method, body, headers = {}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: u.hostname, port: u.port, path: u.pathname + u.search,
      method, headers: { 'Content-Type': 'application/json', 'Host': `127.0.0.1:${PORT}`, ...headers },
    }, (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => resolve({ status: res.statusCode, data: d, json: () => { try { return JSON.parse(d); } catch { return { raw: d }; } } }));
    });
    req.on('error', (e) => resolve({ status: 0, data: e.message }));
    if (data) req.write(data);
    req.end();
  });
}

function readSSE(url, body) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const data = JSON.stringify(body);
    const req = http.request({
      host: u.hostname, port: u.port, path: u.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Host': `127.0.0.1:${PORT}`, 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => resolve(d));
    });
    req.on('error', (e) => resolve(`ERR: ${e.message}`));
    req.write(data);
    req.end();
  });
}

function parseSSE(sseText) {
  const out = { sessionId: null, state: null, stopReason: null, error: null };
  for (const line of sseText.split('\n')) {
    if (line.startsWith('data: ')) {
      try {
        const obj = JSON.parse(line.slice(6));
        if (obj.id) out.sessionId = obj.id;
        if (obj.state) { out.state = obj.state; out.stopReason = obj.stopReason || null; }
        if (obj.message && line.includes('error')) out.error = obj.message;
      } catch { }
    }
  }
  return out;
}

const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

record('P01: 正常关停测试开始');
{
  const { child, url: base, error } = await startServer();
  if (!base) {
    record(`P01: 服务器启动失败: ${error}`);
    results.push({ scenario: 'P01', pass: false, detail: error || 'timeout' });
  } else {
    record(`P01: 服务器启动 ${base}`);
    try {
      const sse = await readSSE(`${base}/api/chat`, { message: '用一句话回答：1+1等于几？' });
      const { sessionId, state } = parseSSE(sse);
      record(`P01: 任务 sessionId=${sessionId?.slice(0, 8)} state=${state}`);
      if (!sessionId) {
        results.push({ scenario: 'P01', pass: false, detail: 'no session' });
      } else {
        child.kill('SIGTERM');
        await sleep(2000);

        const { child: child2, url: base2 } = await startServer();
        if (!base2) {
          results.push({ scenario: 'P01', pass: false, detail: 'restart failed' });
        } else {
          const res = await httpReq(`${base2}/api/sessions/${sessionId}/status`, 'GET');
          const j = res.json();
          const task = j.task;
          const pass = !!task && (task.state === 'COMPLETED' || task.state === 'WAITING');
          record(`P01: 重启后 task=${task?.state}`);
          results.push({ scenario: 'P01', pass, detail: `task=${task?.state}` });
          child2.kill('SIGTERM');
          await sleep(1000);
        }
      }
    } catch (e) {
      record(`P01: 异常 ${e.message}`);
      results.push({ scenario: 'P01', pass: false, detail: e.message });
    }
    child.kill('SIGKILL');
  }
}

record('P02: 异常退出测试开始');
{
  const { child, url: base, error } = await startServer();
  if (!base) {
    record(`P02: 服务器启动失败: ${error}`);
    results.push({ scenario: 'P02', pass: false, detail: error || 'timeout' });
  } else {
    try {
      const sse = await readSSE(`${base}/api/chat`, { message: '创建一个完整的 Web 项目：1) 创建 src/index.js 导出 greet(name) 返回 "Hello, " + name；2) 创建 src/math.js 导出 add/sub/mul/div 四个函数；3) 创建 src/app.js 导入 greet/add 并打印 greet("World") 和 add(1,2)；4) 创建 tests/run-tests.js 测试全部函数；5) 运行测试确认全部通过；6) 创建 README.md 描述项目结构。' });
      const { sessionId } = parseSSE(sse);
      if (!sessionId) {
        results.push({ scenario: 'P02', pass: false, detail: 'no session' });
      } else {
        await sleep(2000);
        child.kill('SIGKILL');
        await sleep(2000);
        record('P02: SIGKILL 异常退出');

        const { child: child2, url: base2 } = await startServer();
        if (!base2) {
          results.push({ scenario: 'P02', pass: false, detail: 'restart failed' });
        } else {
          const res = await httpReq(`${base2}/api/sessions/${sessionId}/status`, 'GET');
          const j = res.json();
          const task = j.task;
          const pass = task?.state === 'INTERRUPTED' || task?.state === 'WAITING';
          record(`P02: 重启后 task=${task?.state}`);
          results.push({ scenario: 'P02', pass, detail: `task=${task?.state}` });
          child2.kill('SIGTERM');
          await sleep(1000);
        }
      }
    } catch (e) {
      results.push({ scenario: 'P02', pass: false, detail: e.message });
    }
  }
}

record('P03: 历史证据恢复测试开始');
{
  const { child, url: base, error } = await startServer();
  if (!base) {
    record(`P03: 服务器启动失败: ${error}`);
    results.push({ scenario: 'P03', pass: false, detail: error || 'timeout' });
  } else {
    try {
      const sse1 = await readSSE(`${base}/api/chat`, { message: '用一句话回答：3+3等于几？' });
      const { sessionId: sid1 } = parseSSE(sse1);
      const sse2 = await readSSE(`${base}/api/chat`, { sessionId: sid1, message: '用一句话回答：4+4等于几？' });
      record(`P03: sid1=${sid1?.slice(0, 8)} sid2=${sid1?.slice(0, 8)}`);

      if (!sid1) {
        results.push({ scenario: 'P03', pass: false, detail: 'no session' });
      } else {
        child.kill('SIGTERM');
        await sleep(2000);
        const { child: child2, url: base2 } = await startServer();
        if (!base2) {
          results.push({ scenario: 'P03', pass: false, detail: 'restart failed' });
        } else {
          const res = await httpReq(`${base2}/api/sessions/${sid1}/status`, 'GET');
          const j = res.json();
          const task = j.task;
          const pass = !!task;
          record(`P03: task=${task?.state}`);
          results.push({ scenario: 'P03', pass, detail: `task=${task?.state}` });
          child2.kill('SIGTERM');
          await sleep(1000);
        }
      }
    } catch (e) {
      results.push({ scenario: 'P03', pass: false, detail: e.message });
    }
  }
}

record('P04: 前端断开测试开始');
{
  const { child, url: base, error } = await startServer();
  if (!base) {
    record(`P04: 服务器启动失败: ${error}`);
    results.push({ scenario: 'P04', pass: false, detail: error || 'timeout' });
  } else {
    try {
      const sse = await readSSE(`${base}/api/chat`, { message: '用一句话回答：5+5等于几？' });
      const { sessionId } = parseSSE(sse);
      if (!sessionId) {
        results.push({ scenario: 'P04', pass: false, detail: 'no session' });
      } else {
        child.kill('SIGTERM');
        await sleep(2000);
        record('P04: 模拟前端断开（服务器关闭）');

        const { child: child2, url: base2 } = await startServer();
        if (!base2) {
          results.push({ scenario: 'P04', pass: false, detail: 'restart failed' });
        } else {
          const res = await httpReq(`${base2}/api/sessions/${sessionId}/status`, 'GET');
          const j = res.json();
          const task = j.task;
          const pass = !!task;
          record(`P04: 重连后 task=${task?.state}`);
          results.push({ scenario: 'P04', pass, detail: `task=${task?.state}` });
          child2.kill('SIGTERM');
          await sleep(1000);
        }
      }
    } catch (e) {
      results.push({ scenario: 'P04', pass: false, detail: e.message });
    }
  }
}

fs.mkdirSync(DOCS, { recursive: true });
const outFile = path.join(DOCS, 'persistence-results.json');
fs.writeFileSync(outFile, JSON.stringify({ model: MODEL, results, log }, null, 2));
console.log(log.join('\n'));
console.log(`\n=== 持久化测试: ${results.filter(r => r.pass).length}/${results.length} PASS ===`);
for (const r of results) console.log(`  ${r.scenario}: ${r.pass ? 'PASS' : 'FAIL'} — ${r.detail}`);
console.log(`报告: ${outFile}`);
