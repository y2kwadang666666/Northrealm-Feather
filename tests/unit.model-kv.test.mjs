/**
 * 【做什么】设置中心模型编辑「KV（Context Window）」修改生效修复测试。
 * 【为什么】GET /api/config 的 models 经 listConfiguredModels() 映射，此前漏返回
 *   contextWindow / maxOutputTokens → 编辑弹窗恒回填 32768，改 KV 保存后重开又变回 32K。
 * 【如何验证】
 * - K01 纯函数：listConfiguredModels 返回 contextWindow/maxOutputTokens/temperature/timeoutMs（新/旧格式）。
 * - K02 真实 GUI HTTP：save-model 改 KV=131072 → GET /api/config models[0].contextWindow 与新值一致；
 *   再次保存不含 apiKey 时原有 Key 仍保留（hasKey=true）。
 * - K03 真实运行：save-model KV=131072 → /api/chat 的 context.built 事件 budget.window=131072；
 *   再改 KV=65536 → 新会话 budget.window=65536（无需重启，运行配置即时生效）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listConfiguredModels } from '../runtime/model-config.mjs';
import { probeService } from '../runtime/model-health.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');

test('K01 listConfiguredModels：返回 contextWindow/maxOutputTokens/temperature/timeoutMs（新格式与旧格式）', () => {
  const listed = listConfiguredModels({
    activeModel: 'qwen4',
    models: [{ name: 'qwen4', baseURL: 'http://127.0.0.1:8095', modelId: 'qwen4-32b', provider: 'openai', contextWindow: 131072, maxOutputTokens: 8192, temperature: 0.3, timeoutMs: 60000 }],
  });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].contextWindow, 131072, 'KV 必须返回而非缺省');
  assert.equal(listed[0].maxOutputTokens, 8192);
  assert.equal(listed[0].temperature, 0.3);
  assert.equal(listed[0].timeoutMs, 60000);
  assert.equal(listed[0].capabilities && typeof listed[0].capabilities, 'object');
  assert.equal(listed[0].reasoningEffort, '');

  // 缺省口径与运行时一致
  const dflt = listConfiguredModels({ models: [{ name: 'm', baseURL: 'http://x', modelId: 'id' }] });
  assert.equal(dflt[0].contextWindow, 32768);
  assert.equal(dflt[0].maxOutputTokens, 4096);

  // 旧格式
  const legacy = listConfiguredModels({ baseURL: 'http://x/v1', model: 'old', contextWindow: 65536, maxOutputTokens: 2048 });
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].contextWindow, 65536);
  assert.equal(legacy[0].maxOutputTokens, 2048);
});

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function startGui(config, mport) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'model-kv-home-'));
  fs.mkdirSync(path.join(HOME, 'config'), { recursive: true });
  fs.mkdirSync(path.join(HOME, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'config', 'feather.json'), JSON.stringify(config, null, 2), 'utf8');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [GUI_SERVER], {
    cwd: ROOT,
    env: { ...process.env, FEATHER_HOME: HOME, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'zh' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  srv.stdout.on('data', (d) => out += d); srv.stderr.on('data', (d) => out += d);
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 15000) {
    try { if ((await fetch(base + '/')).status === 200) { up = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!up) { srv.kill('SIGKILL'); throw new Error('GUI not up: ' + out.slice(-400)); }
  return { HOME, port, base, srv, close: () => { try { srv.kill('SIGKILL'); } catch {} } };
}

function cfgWith(mport, kv) {
  return {
    activeModel: 'qwen4',
    models: [{
      name: 'qwen4', baseURL: `http://127.0.0.1:${mport}/v1`, modelId: 'qwen4-32b', apiKey: 'sk-test-model-kv', provider: 'openai',
      contextWindow: kv, maxOutputTokens: 2048, capabilities: { tools: true, streaming: true },
    }],
    maxSteps: 4, port: 3000, language: 'zh', commandPolicy: { mode: 'deny-list', allow: [] },
  };
}

test('K02 真实 GUI HTTP：save-model 改 KV 后 GET /api/config 回读一致，且不丢 API Key', async () => {
  const mport = await freePort();
  const g = await startGui(cfgWith(mport, 32768), mport);
  try {
    const before = await (await fetch(g.base + '/api/config')).json();
    assert.equal(before.models[0].contextWindow, 32768);
    assert.equal(before.models[0].hasKey, true);

    // 模拟编辑弹窗保存：KV 改为 131072、maxOutputTokens 8192，不填写 apiKey（保持原 key）
    const save = await fetch(g.base + '/api/config/save-model', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idx: 0,
        model: {
          name: 'qwen4', baseURL: `http://127.0.0.1:${mport}/v1`, modelId: 'qwen4-32b', apiKey: '',
          provider: 'openai', contextWindow: 131072, maxOutputTokens: 8192,
          capabilities: { vision: false, reasoning: false, tools: true, streaming: true },
        },
      }),
    });
    assert.equal(save.status, 200);
    const after = await (await fetch(g.base + '/api/config')).json();
    assert.equal(after.models[0].contextWindow, 131072, 'GET /api/config 必须回读新 KV（供编辑弹窗正确回填）');
    assert.equal(after.models[0].maxOutputTokens, 8192);
    assert.equal(after.contextWindow, 131072, '顶层活动模型 KV 同步');
    assert.equal(after.models[0].hasKey, true, '未提交 apiKey 时原 Key 必须保留');
    const disk = JSON.parse(fs.readFileSync(path.join(g.HOME, 'config', 'feather.json'), 'utf8'));
    assert.equal(disk.models[0].contextWindow, 131072, '落盘 KV 为新值');
    assert.ok(String(disk.models[0].apiKey).startsWith('enc:'), 'Key 仍为密文落盘');
  } finally { g.close(); }
});

function startMockModel() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = ''; req.on('data', (c) => body += c);
      req.on('end', () => {
        if (req.url.includes('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'qwen4-32b' }] })); return; }
        if (req.url.includes('/chat/completions')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: '好的' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } })}\n\n`);
          res.write('data: [DONE]\n\n'); res.end(); return;
        }
        res.writeHead(404); res.end();
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

async function chatContextWindow(base) {
  const sess = await (await fetch(base + '/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  const r = await fetch(base + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: sess.id, message: '你好', language: 'zh', inspect: true }),
  });
  const txt = await r.text();
  const frames = txt.split('\n\n');
  for (const f of frames) {
    if (!/^event: context\.built/m.test(f)) continue;
    const dm = f.match(/^data: (.+)$/m);
    if (!dm) continue;
    const data = JSON.parse(dm[1]);
    return { window: data.budget?.window, task: data.taskId, sessionId: sess.id };
  }
  return null;
}

test('K03 真实运行：保存 KV 后 /api/chat 的 context.built budget.window 即时反映新值（131072 → 65536）', async () => {
  const mock = await startMockModel();
  const g = await startGui(cfgWith(mock.port, 32768), mock.port);
  try {
    // 改 KV 为 131072
    const s1 = await fetch(g.base + '/api/config/save-model', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idx: 0, model: { name: 'qwen4', baseURL: `http://127.0.0.1:${mock.port}/v1`, modelId: 'qwen4-32b', apiKey: '', provider: 'openai', contextWindow: 131072, maxOutputTokens: 2048, capabilities: { tools: true, streaming: true } } }),
    });
    assert.equal(s1.status, 200);
    const w1 = await chatContextWindow(g.base);
    assert.ok(w1, '应收到 context.built 事件');
    assert.equal(w1.window, 131072, '运行时上下文预算应使用刚保存的 KV=131072');

    // 改 KV 为 65536（同一进程，不重启）
    const s2 = await fetch(g.base + '/api/config/save-model', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idx: 0, model: { name: 'qwen4', baseURL: `http://127.0.0.1:${mock.port}/v1`, modelId: 'qwen4-32b', apiKey: '', provider: 'openai', contextWindow: 65536, maxOutputTokens: 2048, capabilities: { tools: true, streaming: true } } }),
    });
    assert.equal(s2.status, 200);
    const w2 = await chatContextWindow(g.base);
    assert.ok(w2, '应收到 context.built 事件');
    assert.equal(w2.window, 65536, '再次改 KV 后新会话预算即时为 65536');
  } finally { g.close(); await new Promise((r) => mock.srv.close(r)); }
});

test('K04 健康探测 probeService：配置 API Key 时携带 Authorization，未配置时不发送', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization || '' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'qwen4-32b' }] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const withKey = await probeService(base, 'qwen4-32b', 'sk-probe-secret');
    assert.equal(withKey.ok, true);
    const noKey = await probeService(base, 'qwen4-32b');
    assert.equal(noKey.ok, true);
    assert.equal(seen[0].url, '/v1/models', '无 /v1 的 baseURL 规范化后探测 /v1/models');
    assert.equal(seen[0].auth, 'Bearer sk-probe-secret', '配置 Key 时探测必须带 Bearer 认证');
    assert.equal(seen[1].auth, '', '未配置 Key 时不发送 Authorization');
  } finally { await new Promise((r) => srv.close(r)); }
});
