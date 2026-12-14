/**
 * GUI 注入真实链路 E2E（WO-057 P06）
 *
 * 【做什么】真实启动 GUI 服务 + 真实 HTTP 请求，验证：
 *   1. 任务运行中通过 /api/inject 追加消息，能真实写入 session（不是只回 200）；
 *   2. 追加"停止"类指令，能让正在跑的任务真实进入 CANCELLED；
 *   3. 无运行任务时注入返回 no-running-task，不假装成功。
 * 【为什么存在】此前 /api/inject 只有代码、没有走真实链路的验收。
 *   进程内单测无法证明"HTTP → session.messages → loop 判定"这条链真的通。
 * 【如何实现】spawn 真实 gui/server.mjs（FEATHER_CONFIG 指向临时配置，模型指向 mock，
 *   首步延迟 1.2s 制造"运行中"窗口），用 node:http 发真实请求并解析 SSE。
 * 【与谁关联】gui/server.mjs（/api/chat、/api/inject、/api/sessions）、runtime/message-intent.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockModel } from './helpers/mock-model-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(buf); } catch { /* SSE 或非 JSON */ }
        resolve({ status: res.statusCode, body: buf, json: parsed });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

/** 发起 /api/chat 并把 SSE 事件收集起来（不阻塞，返回 { events, done }） */
function startChat(port, sessionId, message) {
  const events = [];
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  const data = JSON.stringify({ sessionId, message });
  const r = http.request({
    host: '127.0.0.1', port, path: '/api/chat', method: 'POST',
    headers: {
      Host: `127.0.0.1:${port}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(data),
    },
  }, (res) => {
    let buf = '';
    res.on('data', (c) => {
      buf += c;
      const frames = buf.split('\n\n');
      buf = frames.pop() ?? '';
      for (const f of frames) {
        const typeLine = f.split('\n').find((l) => l.startsWith('event:'));
        const dataLine = f.split('\n').find((l) => l.startsWith('data:'));
        if (!typeLine || !dataLine) continue;
        const type = typeLine.slice(6).trim();
        let payload = null;
        try { payload = JSON.parse(dataLine.slice(5).trim()); } catch { /* ignore */ }
        events.push({ type, data: payload });
      }
    });
    res.on('end', () => resolveDone(events));
  });
  r.on('error', () => resolveDone(events));
  r.write(data);
  r.end();
  return { events, done };
}

async function waitPort(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await req(port, 'GET', '/');
      if (r.status === 200) return true;
    } catch { /* not ready */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`GUI server did not start on ${port}`);
}

async function bootGui(mockScript) {
  const srv = await startMockModel(mockScript);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p06-home-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p06-ws-'));
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'src', 'app.js'), '// stub\n');
  const cfgPath = path.join(home, 'feather.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    activeModel: 'mock',
    models: [{
      name: 'mock', baseURL: srv.baseURL, modelId: 'm',
      contextWindow: 16384, maxOutputTokens: 4096, provider: 'openai',
    }],
    workspace: wsDir,
  }, null, 2), 'utf8');

  const port = await freePort();
  const child = spawn(process.execPath, ['gui/server.mjs', '--port', String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      FEATHER_HOME: home,
      FEATHER_CONFIG: cfgPath,
      FEATHER_GUI_PORT: String(port),
      FEATHER_WORKSPACE: wsDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });

  await waitPort(port);
  return { srv, child, port, home, wsDir, logRef: () => log };
}

async function shutdown(ctx) {
  try { ctx.child.kill(); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 250));
  try { await ctx.srv.close(); } catch { /* ignore */ }
}

test('G01: 运行中注入追加消息 → 真实写入 session', async () => {
  const ctx = await bootGui([
    { delayMs: 1200, text: '处理中……' },
    { text: '好的，已收到补充要求。' },
    { text: '完成。' },
  ]);
  try {
    const created = await req(ctx.port, 'POST', '/api/sessions', {});
    assert.equal(created.status, 201);
    const sessionId = created.json.id;

    const chat = startChat(ctx.port, sessionId, '介绍一下这个项目');
    await new Promise((r) => setTimeout(r, 400)); // 任务已在等模型

    const inj = await req(ctx.port, 'POST', '/api/inject', {
      sessionId, message: '补充要求：保持简洁。',
    });
    assert.equal(inj.status, 200);
    assert.equal(inj.json.ok, true, `注入应成功，实际 ${JSON.stringify(inj.json)}`);

    await Promise.race([chat.done, new Promise((r) => setTimeout(r, 20000))]);

    // 真实落盘校验：session 是目录（<data>/sessions/<id>/），事件写在 events.jsonl
    const evFile = path.join(ctx.home, 'data', 'sessions', sessionId, 'events.jsonl');
    assert.ok(fs.existsSync(evFile), `事件日志应存在：${evFile}`);
    const raw = fs.readFileSync(evFile, 'utf8');
    assert.match(raw, /补充要求：保持简洁/, '注入的消息必须真实写入 session 事件日志');
  } finally {
    await shutdown(ctx);
  }
});

test('G02: 运行中注入"停止" → 任务真实进入 CANCELLED', async () => {
  const ctx = await bootGui([
    { delayMs: 4000, text: 'long running...' },
    { text: 'should not be used' },
  ]);
  try {
    const created = await req(ctx.port, 'POST', '/api/sessions', {});
    const sessionId = created.json.id;

    const chat = startChat(ctx.port, sessionId, '介绍一下这个项目');
    await new Promise((r) => setTimeout(r, 500));

    const inj = await req(ctx.port, 'POST', '/api/inject', { sessionId, message: '停止' });
    assert.equal(inj.status, 200);
    assert.equal(inj.json.action, 'cancelling', `应识别为取消指令，实际 ${JSON.stringify(inj.json)}`);

    await Promise.race([chat.done, new Promise((r) => setTimeout(r, 20000))]);
    // SSE 可能在 abort 时被服务端提前关闭，以磁盘事件日志为准确认最终状态
    await new Promise((r) => setTimeout(r, 300));
    const evFile = path.join(ctx.home, 'data', 'sessions', sessionId, 'events.jsonl');
    const raw = fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8') : '';
    assert.match(raw, /"to":"CANCELLED"/,
      `事件日志应有 CANCELLED 迁移；实际事件日志片段：${raw.slice(-600)}`);
    // 前端依赖 SSE 的 done 事件里的 state 收尾，必须携带 CANCELLED
    const doneEv = chat.events.find((e) => e.type === 'done');
    assert.equal(doneEv?.data?.state, 'CANCELLED',
      `SSE done 事件应携带最终状态，实际 ${JSON.stringify(doneEv?.data)}`);
  } finally {
    await shutdown(ctx);
  }
});

test('G03: 无运行任务时注入 → no-running-task，不假装成功', async () => {
  const ctx = await bootGui([{ text: 'ok' }]);
  try {
    const inj = await req(ctx.port, 'POST', '/api/inject', {
      sessionId: 'no-such-running', message: '停止',
    });
    assert.equal(inj.status, 200);
    assert.equal(inj.json.ok, false);
    assert.equal(inj.json.action, 'no-running-task');
  } finally {
    await shutdown(ctx);
  }
});

test('G04: 【NRF-WO-073 P0】运行中注入"暂停" → ok:true 且任务真实进入 PAUSED（不再 500/假状态）', async () => {
  // 让模型持续返回工具调用（永不自行给出最终文本），loop 才会不断回到 while 顶部
  // 的 pauseRequested 检测点；若返回文本，loop 会在同一 step 内判 COMPLETED，pause 来不及生效。
  // 用 fn 形态无限返回 list_directory，制造稳定的运行窗口。
  const ctx = await bootGui((i) => ({ toolCalls: [{ name: 'list_directory', arguments: { path: '.' } }] }));
  try {
    const created = await req(ctx.port, 'POST', '/api/sessions', {});
    assert.equal(created.status, 201);
    const sessionId = created.json.id;

    const chat = startChat(ctx.port, sessionId, '介绍一下这个项目');
    // 等任务进入运行（若干 step 后再注入暂停，确保 pauseRequested 在某个 step 边界被消费）
    await new Promise((r) => setTimeout(r, 600));

    const inj = await req(ctx.port, 'POST', '/api/inject', { sessionId, message: '暂停' });
    assert.equal(inj.status, 200, `暂停请求不得 500，实际 ${inj.status}`);
    assert.equal(inj.json.ok, true, `运行中任务暂停应成功，实际 ${JSON.stringify(inj.json)}`);
    assert.equal(inj.json.action, 'pausing', `应识别为暂停，实际 ${JSON.stringify(inj.json)}`);

    // loop 在当前 model 请求返回后、下一 step 边界检测 pauseRequested → PAUSED，
    // 需等待第二步延迟结束（1500ms）后再给检测留余量。
    await new Promise((r) => setTimeout(r, 3200));
    const evFile = path.join(ctx.home, 'data', 'sessions', sessionId, 'events.jsonl');
    const raw = fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8') : '';
    const sseTypes = chat.events.map((e) => e.type).join(',');
    assert.match(raw, /"to":"PAUSED"/,
      `事件日志应有 PAUSED 迁移（真实暂停，非假状态）；SSE=[${sseTypes}]；实际片段：${raw.slice(-500)}`);
    await Promise.race([chat.done, new Promise((r) => setTimeout(r, 8000))]);
  } finally {
    await shutdown(ctx);
  }
});
