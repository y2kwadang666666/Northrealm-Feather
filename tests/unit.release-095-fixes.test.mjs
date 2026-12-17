/**
 * 【做什么】0.95 追加修复的定向测试：
 *   1) baseURL 缺 /v1 自动规范化（gateway 聊天 / GUI 测试连接 / probe / 健康探测共用）；
 *   2) 首次运行自动创建空白默认配置（发行包不带配置；已有配置不被覆盖）；
 *   3) 升级工具 cli/upgrade.mjs：迁移 config/data/workspace + 备份 + Fail-Closed。
 * 【为什么】用户实测：baseURL 只填 http://host:port（vLLM 常见写法）时聊天 404 立即 FAILED；
 *   旧版压缩包每次解压覆盖会把模型配置冲成空白。
 * 【如何验证】纯函数单测 + 真实 HTTP/网关请求 + 真实 GUI/升级脚本子进程运行（非仅源码断言）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeModelBaseURL, ensureDefaultConfig, probeModels } from '../runtime/model-config.mjs';
import { chatStream } from '../models/gateway.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');
const UPGRADE = path.join(ROOT, 'cli', 'upgrade.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

// ---------- 1) normalizeModelBaseURL ----------
test('N01 normalizeModelBaseURL：空路径补 /v1；已有路径原样；空白/非法安全', () => {
  assert.equal(normalizeModelBaseURL('http://192.168.1.17:8095'), 'http://192.168.1.17:8095/v1');
  assert.equal(normalizeModelBaseURL('http://192.168.1.17:8095/'), 'http://192.168.1.17:8095/v1');
  assert.equal(normalizeModelBaseURL('  http://192.168.1.17:8095  '), 'http://192.168.1.17:8095/v1');
  assert.equal(normalizeModelBaseURL('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeModelBaseURL('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1');
  // 已有自定义路径（不猜、不破坏第三方兼容端点）
  assert.equal(normalizeModelBaseURL('https://open.bigmodel.cn/api/paas/v4'), 'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(normalizeModelBaseURL('https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/v1');
  assert.equal(normalizeModelBaseURL(''), '');
  assert.equal(normalizeModelBaseURL(null), '');
  assert.equal(normalizeModelBaseURL('not-a-url'), 'not-a-url');
});

// ---------- 1b) gateway 实际请求 URL（缺 /v1 也能打中 /v1/chat/completions） ----------
test('N02 gateway：baseURL 不带 /v1（OpenAI 兼容）实际请求 /v1/chat/completions', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'V1_OK' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const r = await chatStream({
      baseURL: `http://127.0.0.1:${port}`, // 故意不带 /v1
      model: 'm', messages: [{ role: 'user', content: 'hi' }], provider: 'openai',
    });
    assert.equal(r.content, 'V1_OK');
    assert.deepEqual(seen, ['/v1/chat/completions']);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('N03 gateway：Ollama 不带 /v1 仍走原生 /api/chat（不受 /v1 规范化影响）', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'model not found' }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    await assert.rejects(() => chatStream({
      baseURL: `http://127.0.0.1:${port}`, model: 'm', messages: [{ role: 'user', content: 'hi' }], provider: 'ollama',
    }));
    assert.deepEqual(seen, ['/api/chat']);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('N04 probeModels / GUI /api/config/test：baseURL 无 /v1 也能命中 /v1/models 并 found', async () => {
  const paths = [];
  const ms = http.createServer((req, res) => {
    paths.push(req.url);
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'qwen4-35b-vllm-8095' }] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Not Found' }));
  });
  await new Promise((r) => ms.listen(0, '127.0.0.1', r));
  const mport = ms.address().port;
  try {
    const probe = await probeModels(`http://127.0.0.1:${mport}`);
    assert.equal(probe.ok, true);
    assert.deepEqual(probe.ids, ['qwen4-35b-vllm-8095']);
    assert.equal(probe.base, `http://127.0.0.1:${mport}/v1`);

    // 真实 GUI 服务器路径：config baseURL 不带 /v1 → /api/config/test 应 found=true
    const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'n04-home-'));
    fs.mkdirSync(path.join(HOME, 'config'), { recursive: true });
    fs.writeFileSync(path.join(HOME, 'config', 'feather.json'), JSON.stringify({
      activeModel: 'qwen4',
      models: [{ name: 'qwen4', baseURL: `http://127.0.0.1:${mport}`, modelId: 'qwen4-35b-vllm-8095', provider: 'openai' }],
      maxSteps: 20, language: 'zh', commandPolicy: { mode: 'deny-list', allow: [] },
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
      assert.equal(j.ok, true);
      assert.equal(j.found, true, '无 /v1 的 baseURL 应规范化后找到模型');
      assert.equal(j.model, 'qwen4-35b-vllm-8095');
      assert.ok(paths.includes('/v1/models'));
    } finally {
      try { srv.kill('SIGKILL'); } catch {}
    }
  } finally {
    await new Promise((r) => ms.close(r));
  }
});

// ---------- 2) 首次运行自动创建默认配置 ----------
test('C01 ensureDefaultConfig：缺失创建空白默认配置；已存在绝不覆盖', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-ensure-'));
  const cfgPath = path.join(home, 'config', 'feather.json');
  assert.equal(fs.existsSync(cfgPath), false);
  const r1 = ensureDefaultConfig(home);
  assert.equal(r1.created, true);
  const created = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.deepEqual(created.models, []);
  assert.equal(created.activeModel, '');
  // 已有配置原样保留
  fs.writeFileSync(cfgPath, JSON.stringify({ activeModel: 'mine', models: [{ name: 'mine', baseURL: 'http://x/v1', modelId: 'm' }] }), 'utf8');
  const r2 = ensureDefaultConfig(home);
  assert.equal(r2.created, false);
  assert.match(fs.readFileSync(cfgPath, 'utf8'), /"name":\s*"mine"/, '已有配置不得被覆盖');
});

// ---------- 3) 升级工具真实运行 ----------
test('U01 upgrade：迁移 config/data/workspace，先备份旧目标；同目录/缺参数/空目录 Fail-Closed', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-'));
  const oldDir = path.join(base, 'old');
  const newDir = path.join(base, 'new');
  fs.mkdirSync(path.join(oldDir, 'config'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'data', 'sessions', 's1'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'workspace'), { recursive: true });
  const oldCfg = JSON.stringify({ activeModel: 'qwen4', models: [{ name: 'qwen4', baseURL: 'http://192.168.1.17:8095', modelId: 'qwen4-35b-vllm-8095' }] });
  fs.writeFileSync(path.join(oldDir, 'config', 'feather.json'), oldCfg, 'utf8');
  fs.writeFileSync(path.join(oldDir, 'data', 'sessions', 's1', 'meta.json'), '{"id":"s1"}', 'utf8');
  fs.writeFileSync(path.join(oldDir, 'workspace', 'note.txt'), 'hello', 'utf8');
  // new 目录已有旧内容（应被备份而非直接丢）
  fs.mkdirSync(path.join(newDir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(newDir, 'config', 'feather.json'), '{"activeModel":"OLD_TARGET"}', 'utf8');

  const run = (args) => spawnSync(process.execPath, [UPGRADE, ...args], { env: { ...process.env, FEATHER_HOME: newDir, FEATHER_LANG: 'zh' }, encoding: 'utf8' });

  const r = run(['--from', oldDir]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(newDir, 'config', 'feather.json'), 'utf8'), oldCfg, '旧模型配置应原样迁移');
  assert.equal(fs.readFileSync(path.join(newDir, 'data', 'sessions', 's1', 'meta.json'), 'utf8'), '{"id":"s1"}');
  assert.equal(fs.readFileSync(path.join(newDir, 'workspace', 'note.txt'), 'utf8'), 'hello');
  const backups = fs.readdirSync(newDir).filter((n) => n.startsWith('backup-before-upgrade-'));
  assert.equal(backups.length, 1, '迁移前应备份目标已有内容');
  assert.equal(fs.readFileSync(path.join(newDir, backups[0], 'config', 'feather.json'), 'utf8'), '{"activeModel":"OLD_TARGET"}');

  assert.notEqual(run([]).status, 0, '缺 --from 应失败');
  const empty = path.join(base, 'empty'); fs.mkdirSync(empty);
  assert.notEqual(run(['--from', empty]).status, 0, '空目录应 Fail-Closed');
  // 同目录（from === 目标）拒绝
  assert.notEqual(run(['--from', newDir]).status, 0, '旧目录与当前相同应拒绝');
});
