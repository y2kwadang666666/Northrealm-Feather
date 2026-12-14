/**
 * 【做什么】NRF-WO-075 P01：GUI 自适应 single 模式真正只调用一个模型的集成测试。
 * 【为什么存在】WO-075 独立审计发现 GUI /api/dual-agent 无论 adaptive 决策 single/dual
 * 都无条件 runDualAgent（Developer + Reviewer 两个模型），与 CLI 的 useDualAgent 分流不一致：
 * 简单任务被无意义地启动审核、SSE 显示"单 Agent"却实际双模型调用。修复后本测试锁定：
 * single 模式只有执行者端点收到推理请求，Reviewer 端点零请求，SSE done.mode==='single'。
 * 【如何验证】启动真实 GUI server + 两个独立 mock 端点（各自记录 /chat/completions 请求），
 * POST /api/dual-agent {adaptive:true, difficulty:'easy'}，读 SSE 事件流断言。
 * 【与谁关联】gui/server.mjs(/api/dual-agent single 分支)、core/adaptive.mjs(mode)、
 *   cli/main.mjs(useDualAgent 契约)、core/task.mjs(runDualAgent)。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function mockEndpoint(modelId) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => body += c);
    req.on('end', () => {
      if (req.url.startsWith('/v1/models') || req.url.startsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: modelId, object: 'model' }] }));
        return;
      }
      // 推理请求计数
      seen.push({ url: req.url, body: body.slice(0, 200) });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: `RENDER_BY_${modelId}` }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    seen, baseURL: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise((r) => srv.close(r)),
  })));
}
function freePort() {
  return new Promise((res) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}
async function waitPort(port, ms = 12000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try { const r = await httpGet(port, '/'); if (r.status === 200) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('GUI server timeout');
}
function httpGet(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => { let b = ''; res.on('data', (c) => b += c); res.on('end', () => resolve({ status: res.statusCode, body: b })); }).on('error', reject);
  });
}
function postSSE(port, p, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let buf = '';
      res.on('data', (c) => buf += c);
      res.on('end', () => resolve({ status: res.statusCode, raw: buf }));
    });
    req.on('error', reject);
    req.write(data); req.end();
  });
}
function parseSSE(raw) {
  const out = [];
  for (const chunk of raw.split('\n\n')) {
    const line = chunk.split('\n').find((l) => l.startsWith('data: '));
    if (!line) continue;
    try { out.push({ event: 'data', d: JSON.parse(line.slice(6)) }); } catch {}
    // event 行单独解析：格式 "event: started\ndata: {...}"
    const evLine = chunk.split('\n').find((l) => l.startsWith('event: '));
    if (evLine) out[out.length - 1].event = evLine.slice(7).trim();
  }
  return out;
}

test('S1: adaptive single 只有执行者端点收到推理请求，Reviewer 端点零请求', async () => {
  const execMock = await mockEndpoint('exec-model');
  const revMock = await mockEndpoint('rev-model');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-single-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-single-ws-'));
  const port = await freePort();
  const cfgFile = path.join(home, 'config', 'feather.json');
  fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
  // 两个模型：exec 与 rev 不同端点。自适应选本地最强的作执行者；简单任务 single 不进审核。
  fs.writeFileSync(cfgFile, JSON.stringify({ activeModel: 'exec', workspace: ws, maxSteps: 3, models: [
    { name: 'exec', baseURL: execMock.baseURL, modelId: 'exec-model', provider: 'openai' },
    { name: 'rev', baseURL: revMock.baseURL, modelId: 'rev-model', provider: 'openai' },
  ] }, null, 2));
  const child = spawn(process.execPath, [path.join(REPO, 'gui', 'server.mjs'), '--port', String(port)], {
    cwd: REPO,
    env: { ...process.env, FEATHER_HOME: home, FEATHER_CONFIG: cfgFile, FEATHER_WORKSPACE: ws, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'en' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => log += c);
  child.stderr.on('data', (c) => log += c);
  try {
    await waitPort(port);
    // difficulty=easy 显式触发 single；goal 简单
    const r = await postSSE(port, '/api/dual-agent', { goal: '把问候语改成 Hello', adaptive: true, difficulty: 'easy' });
    assert.equal(r.status, 200, `HTTP=${r.status} log=${log.slice(-400)}`);
    const events = parseSSE(r.raw);
    const started = events.find((e) => e.event === 'started');
    const done = events.find((e) => e.event === 'done');
    const finalEv = events.find((e) => e.event === 'final');
    assert.ok(started, '应收到 started 事件');
    assert.equal(started.d.adaptive?.mode, 'single', `adaptive 决策应为 single，实际=${started.d.adaptive?.mode}`);
    assert.ok(done, '应收到 done 事件');
    assert.equal(done.d.mode, 'single', `done.mode 应为 single，实际=${done.d.mode}`);
    assert.ok(finalEv, '应收到 final 事件');
    assert.equal(finalEv.d.revResult?.state, 'SKIPPED', 'single 模式不得有 Reviewer 审核结果');
    // 核心断言：两个端点中恰好一个收到推理请求（single=只调一个模型），另一个零请求。
    // 自适应"容易区→最小够用模型"可能选中任一模型作执行者，故不假定具体是哪个端点；
    // 关键是"推理请求只落在一个端点 + 另一个端点零推理"——这正是 single 与 dual 的本质区别。
    const execInfer = execMock.seen.filter((s) => s.url.includes('completions') || s.url.includes('/chat'));
    const revInfer = revMock.seen.filter((s) => s.url.includes('completions') || s.url.includes('/chat'));
    const totalInfer = execInfer.length + revInfer.length;
    assert.ok(totalInfer >= 1, `应至少有一个端点收到推理请求；log=${log.slice(-300)}`);
    assert.ok(
      (execInfer.length >= 1 && revInfer.length === 0) || (revInfer.length >= 1 && execInfer.length === 0),
      `single 模式推理请求应只落在一个端点：exec=${execInfer.length} rev=${revInfer.length}`,
    );
    // 推理端点必须与决策的执行者一致（身份不串用）
    const executorName = started.d.adaptive.executorName;
    const inferOnExec = execInfer.length >= 1;
    assert.equal(inferOnExec, executorName === 'exec',
      `执行者=${executorName} 应与实际收到推理的端点一致（execInfer=${execInfer.length} revInfer=${revInfer.length}）`);
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    await execMock.close();
    await revMock.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('S2: adaptive dual 仍走双模型（回归保护）——两端点都收到推理请求', async () => {
  const devMock = await mockEndpoint('dev-model');
  const revMock = await mockEndpoint('rev-model');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-dual-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-dual-ws-'));
  const port = await freePort();
  const cfgFile = path.join(home, 'config', 'feather.json');
  fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
  fs.writeFileSync(cfgFile, JSON.stringify({ activeModel: 'dev', workspace: ws, maxSteps: 2, models: [
    { name: 'dev', baseURL: devMock.baseURL, modelId: 'dev-model', provider: 'openai' },
    { name: 'rev', baseURL: revMock.baseURL, modelId: 'rev-model', provider: 'openai' },
  ] }, null, 2));
  const child = spawn(process.execPath, [path.join(REPO, 'gui', 'server.mjs'), '--port', String(port)], {
    cwd: REPO,
    env: { ...process.env, FEATHER_HOME: home, FEATHER_CONFIG: cfgFile, FEATHER_WORKSPACE: ws, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'en' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => log += c);
  child.stderr.on('data', (c) => log += c);
  try {
    await waitPort(port);
    const r = await postSSE(port, '/api/dual-agent', { goal: '跨模块重构：新增校验并补充测试覆盖多个文件', adaptive: true, difficulty: 'hard' });
    assert.equal(r.status, 200, `HTTP=${r.status} log=${log.slice(-400)}`);
    const events = parseSSE(r.raw);
    const started = events.find((e) => e.event === 'started');
    assert.equal(started?.d.adaptive?.mode, 'dual', `应为 dual，实际=${started?.d.adaptive?.mode}`);
    const devInfer = devMock.seen.filter((s) => s.url.includes('completions') || s.url.includes('/chat'));
    const revInfer = revMock.seen.filter((s) => s.url.includes('completions') || s.url.includes('/chat'));
    assert.ok(devInfer.length >= 1, `dual 执行者端点应收到推理请求；log=${log.slice(-300)}`);
    assert.ok(revInfer.length >= 1, `dual 审核端点应收到推理请求；log=${log.slice(-300)}`);
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    await devMock.close();
    await revMock.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('E1: 会话导出端点 /api/sessions/:id/export 返回 200 且不泄漏凭据', async () => {
  const m = await mockEndpoint('export-model');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-export-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-export-ws-'));
  const port = await freePort();
  const cfgFile = path.join(home, 'config', 'feather.json');
  fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
  fs.writeFileSync(cfgFile, JSON.stringify({ activeModel: 'm', workspace: ws, models: [
    { name: 'm', baseURL: m.baseURL, modelId: 'export-model', provider: 'openai' },
  ] }, null, 2));
  const child = spawn(process.execPath, [path.join(REPO, 'gui', 'server.mjs'), '--port', String(port)], {
    cwd: REPO,
    env: { ...process.env, FEATHER_HOME: home, FEATHER_CONFIG: cfgFile, FEATHER_WORKSPACE: ws, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'en' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => log += c);
  child.stderr.on('data', (c) => log += c);
  try {
    await waitPort(port);
    const created = await httpJson(port, 'POST', '/api/sessions', {});
    assert.equal(created.status, 201, `创建会话失败：${created.body}`);
    const sid = JSON.parse(created.body).id;
    const exp = await httpJson(port, 'GET', `/api/sessions/${sid}/export`);
    assert.equal(exp.status, 200, `导出应 200（修复前为 404），实际=${exp.status} body=${exp.body.slice(0,200)}`);
    const data = JSON.parse(exp.body);
    assert.equal(data.format, 'feather-session');
    assert.equal(data.id, sid);
    assert.ok(Array.isArray(data.messages), '应含 messages 数组');
    assert.ok(!exp.body.includes('apiKey') && !exp.body.includes('enc:'), '导出内容不得含任何凭据');
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    await m.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

function httpJson(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method,
      headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => b += c); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
