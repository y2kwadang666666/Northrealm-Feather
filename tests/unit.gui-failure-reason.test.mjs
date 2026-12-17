/**
 * 【做什么】0.95 修复测试：模型配置错误时的可读失败原因 + 测试连接 found 校验。
 * 【为什么】截图复现：Ollama 对不存在的 modelId 约 55ms 返回 404（MODEL_NOT_FOUND），
 *   GUI 只显示裸 FAILED 无从排查；且「测试连接」忽略 /api/config/test 返回的 found，
 *   模型 ID 写错时仍显示 OK。本次修复：done 事件展示可读 stopReason；测试连接按 found 告警。
 * 【如何验证】源码断言（前端接线）+ 真实 GUI HTTP（/api/config/test 的 found 契约）。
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS = path.join(ROOT, 'gui', 'public', 'static', 'app.js');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');

test('F01 前端：describeFailure 映射已知模型错误码 + done 事件使用 stopReason', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  assert.match(src, /function describeFailure\(stopReason\)/);
  assert.match(src, /model:MODEL_NOT_FOUND/, '应映射模型不存在');
  assert.match(src, /model:MODEL_AUTH_ERROR/, '应映射鉴权失败');
  assert.match(src, /const failReason = st === 'COMPLETED' \? '' : describeFailure\(d\.stopReason\)/, 'done 事件应消费 stopReason');
  assert.match(src, /addSystemMessage\(`⚠ \$\{failReason\}/, '失败时应在对话区给出可读提示');
});

test('F02 前端：测试连接按 found 判断模型是否存在（不再只看 ok）', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  assert.match(src, /data\.found === false/, '测试连接应检查 found');
  assert.match(src, /不在服务端可用列表/, 'found=false 应给出明确提示');
});

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

test('F03 真实 GUI HTTP：/api/config/test 对不存在的 modelId 返回 ok=true, found=false', async () => {
  // 假模型服务：只暴露 real-model
  const ms = http.createServer((req, res) => {
    if (req.url.startsWith('/v1/models') || req.url === '/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'real-model' }] }));
      return;
    }
    res.writeHead(404); res.end();
  });
  const mport = await new Promise((r) => ms.listen(0, '127.0.0.1', () => r(ms.address().port)));
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gui-fr-home-'));
  fs.mkdirSync(path.join(HOME, 'config'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'config', 'feather.json'), JSON.stringify({
    activeModel: 'wrong', models: [{ name: 'wrong', baseURL: `http://127.0.0.1:${mport}/v1`, modelId: 'wrong-model', provider: 'openai' }],
    maxSteps: 20, port: 3000, language: 'zh', commandPolicy: { mode: 'deny-list', allow: [] },
  }), 'utf8');
  const port = await freePort();
  const srv = spawn(process.execPath, [GUI_SERVER], { cwd: ROOT, env: { ...process.env, FEATHER_HOME: HOME, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'zh' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      try { if ((await fetch(`http://127.0.0.1:${port}/`)).status === 200) break; } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    const r = await fetch(`http://127.0.0.1:${port}/api/config/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const j = await r.json();
    assert.equal(j.ok, true, '端点连通应为 ok=true');
    assert.equal(j.model, 'wrong-model');
    assert.equal(j.found, false, '配置的模型不在 /models 列表应 found=false');
    assert.ok(j.ids.includes('real-model'));
  } finally {
    try { srv.kill('SIGKILL'); } catch {}
    await new Promise((r) => ms.close(r));
  }
});
