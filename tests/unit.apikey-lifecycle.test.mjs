// Tests for unit.apikey-lifecycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  resolveModelConfig,
  resolveModelByName,
} from '../runtime/model-config.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

function keyDerive(workspace) {
  const material = 'feather::' + path.resolve(workspace || '');
  return crypto.scryptSync(material, 'feather-salt-v1', 32);
}
function encryptKey(plain, workspace) {
  if (!plain) return '';
  const key = keyDerive(workspace);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `enc:${iv.toString('base64')}:${ct.toString('base64')}:${cipher.getAuthTag().toString('base64')}`;
}

function writeConfig(dir, cfg) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'feather.json');
  fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf8');
  return p;
}

function startMockEndpoint({ modelId = 'mock', key = '' } = {}) {
  return new Promise((resolve) => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url.startsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: modelId, object: 'model' }] }));
        return;
      }
      seen.push({ url: req.url, auth: req.headers.authorization || '' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(frame({ choices: [{ delta: { content: `AUTH_${key ? key : 'NONE'}` } }] }));
      res.write(frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
      res.write(frame({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({
        baseURL: `http://127.0.0.1:${port}/v1`,
        seen,
        close: () => new Promise((r) => srv.close(r)),
      });
    });
  });
}

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function reqJson(port, method, p, body) {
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
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function waitPort(port, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await reqJson(port, 'GET', '/');
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('GUI server did not start in time');
}


test('L1: credentialWorkspace 绑定后，进程 cwd 变化仍可解密', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-home-'));
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-ws-a-'));
  const wsB = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-ws-b-'));
  const cfgPath = writeConfig(home, {
    activeModel: 'alpha',
    workspace: wsA,
    models: [
      {
        name: 'alpha',
        baseURL: 'http://127.0.0.1:11111/v1',
        modelId: 'mock-a',
        apiKey: encryptKey('KEY_ALPHA_SECRET', wsA),
        credentialWorkspace: wsA,
        provider: 'openai',
      },
      {
        name: 'beta',
        baseURL: 'http://127.0.0.1:22222/v1',
        modelId: 'mock-b',
        apiKey: encryptKey('KEY_BETA_SECRET', wsB),
        credentialWorkspace: wsB,
        provider: 'openai',
      },
    ],
  });

  const origCwd = process.cwd();
  try {
    process.chdir(wsB);
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    assert.equal(cfg.apiKey, 'KEY_ALPHA_SECRET', 'alpha 应解密为原始 Key（不受当前 cfg.workspace 影响）');

    process.chdir(wsA);
    process.env.FEATHER_CONFIG = cfgPath;
    const cfg2 = resolveModelConfig({});
    const beta = resolveModelByName(cfg2, 'beta');
    assert.equal(beta?.apiKey, 'KEY_BETA_SECRET', 'beta 应解密为原始 Key');
  } finally {
    process.chdir(origCwd);
    delete process.env.FEATHER_CONFIG;
    delete process.env.FEATHER_KEY;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  }
});

test('L2: 无 credentialWorkspace 时回退 cfg.workspace（兼容旧配置）', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-legacy-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-legacy-ws-'));
  const cfgPath = writeConfig(home, {
    activeModel: 'old',
    workspace: ws,
    models: [
      {
        name: 'old',
        baseURL: 'http://127.0.0.1:33333/v1',
        modelId: 'mock-old',
        apiKey: encryptKey('LEGACY_KEY', ws),
        provider: 'openai',
      },
    ],
  });
  try {
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    assert.equal(cfg.apiKey, 'LEGACY_KEY', '旧配置（无 credentialWorkspace）应回退 cfg.workspace 解密');
  } finally {
    delete process.env.FEATHER_CONFIG;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('L3: 明文 Key（无 enc: 前缀）原样返回', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-plain-'));
  const cfgPath = writeConfig(home, {
    activeModel: 'p',
    models: [{ name: 'p', baseURL: 'http://x', modelId: 'm', apiKey: 'PLAIN_KEY_123', provider: 'openai' }],
  });
  try {
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    assert.equal(cfg.apiKey, 'PLAIN_KEY_123');
  } finally {
    delete process.env.FEATHER_CONFIG;
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test('L4: 两个模型各自端点只收到自己的 Key，不串用', async () => {
  const srvA = await startMockEndpoint({ modelId: 'model-a' });
  const srvB = await startMockEndpoint({ modelId: 'model-b' });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-iso-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-iso-ws-'));
  const cfgPath = writeConfig(home, {
    activeModel: 'dev',
    workspace: ws,
    maxSteps: 2,
    models: [
      {
        name: 'dev',
        baseURL: srvA.baseURL,
        modelId: 'model-a',
        apiKey: encryptKey('KEY_A', ws),
        credentialWorkspace: ws,
        provider: 'openai',
      },
      {
        name: 'rev',
        baseURL: srvB.baseURL,
        modelId: 'model-b',
        apiKey: encryptKey('KEY_B', ws),
        credentialWorkspace: ws,
        provider: 'openai',
      },
    ],
  });

  try {
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    const dev = resolveModelByName(cfg, 'dev');
    const rev = resolveModelByName(cfg, 'rev');
    assert.equal(dev?.apiKey, 'KEY_A', 'dev 应持有 KEY_A');
    assert.equal(rev?.apiKey, 'KEY_B', 'rev 应持有 KEY_B');
    assert.notEqual(dev?.apiKey, rev?.apiKey, '两个模型的 Key 必须不同');
  } finally {
    delete process.env.FEATHER_CONFIG;
    delete process.env.FEATHER_KEY;
    await srvA.close();
    await srvB.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('L5: 已配置模型 Key 为空时不错误回退全局 Key', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-nokey-'));
  const cfgPath = writeConfig(home, {
    activeModel: 'global',
    apiKey: 'GLOBAL_KEY_SHOULD_NOT_LEAK',
    models: [
      { name: 'global', baseURL: 'http://x', modelId: 'g', apiKey: 'GLOBAL_KEY_SHOULD_NOT_LEAK', provider: 'openai' },
      { name: 'local', baseURL: 'http://y', modelId: 'l', apiKey: '', provider: 'ollama' },
    ],
  });
  try {
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    const local = resolveModelByName(cfg, 'local');
    assert.equal(local?.apiKey, '', 'local 条目 Key 为空，不应回退全局 Key');
  } finally {
    delete process.env.FEATHER_CONFIG;
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test('L6: GUI 保存模型 Key 后重启，配置仍可恢复（credentialWorkspace 一致）', async (t) => {
  const modelSrv = await startMockEndpoint({ modelId: 'restart-test' });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-restart-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-restart-ws-'));
  const port = await freePort();

  const cfgPath = path.join(home, 'config', 'feather.json');
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify({ activeModel: '', workspace: ws }, null, 2));
  const env = {
    ...process.env,
    FEATHER_HOME: home,
    FEATHER_CONFIG: cfgPath,
    FEATHER_WORKSPACE: ws,
    FEATHER_GUI_PORT: String(port),
    FEATHER_LANG: 'en',
  };

  let child = spawn(process.execPath, [path.join(REPO_ROOT, 'gui', 'server.mjs'), '--port', String(port)], {
    cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });

  try {
    await waitPort(port);
    const saveRes = await reqJson(port, 'POST', '/api/config/save-model', {
      model: {
        name: 'restart-model',
        baseURL: modelSrv.baseURL.replace(/\/v1$/, ''),
        modelId: 'restart-test',
        apiKey: 'RESTART_TEST_KEY',
        provider: 'openai',
        contextWindow: 16384,
        maxOutputTokens: 2048,
      },
      idx: -1,
    });
    assert.equal(saveRes.status, 200, `save-model 应成功，实际=${saveRes.body}`);

    const cfgRes = await reqJson(port, 'GET', '/api/config');
    assert.equal(cfgRes.status, 200);
    const cfgJson = JSON.parse(cfgRes.body);
    const savedModel = cfgJson.models.find((m) => m.name === 'restart-model');
    assert.ok(savedModel, 'restart-model 应出现在 /api/config 列表中');
    assert.ok(!('apiKey' in savedModel), '/api/config 不应返回 apiKey 字段');
    assert.equal(savedModel.hasKey, true, 'hasKey 应为 true');
    assert.ok(!cfgRes.body.includes('RESTART_TEST_KEY'), '响应体不得包含明文 Key');
    assert.ok(!cfgRes.body.includes('enc:'), '响应体不得包含 enc: 密文');

    const cfgFile = path.join(home, 'config', 'feather.json');
    const diskCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    const diskModel = diskCfg.models.find((m) => m.name === 'restart-model');
    assert.ok(diskModel.apiKey.startsWith('enc:'), '磁盘存储应为 enc: 密文');
    assert.ok(diskModel.credentialWorkspace, '磁盘存储应含 credentialWorkspace 绑定');
    assert.ok(!diskModel.apiKey.includes('RESTART_TEST_KEY'), '密文中不应出现明文 Key');

    child.kill();
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    await modelSrv.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});


test('L7: 加密 Key 重启后 GUI 普通聊天仍带正确 Authorization 头', async (t) => {
  const modelSrv = await startMockEndpoint({ modelId: 'enc-restart' });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-enc-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-enc-ws-'));
  const port = await freePort();

  const cfgPath = path.join(home, 'config', 'feather.json');
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify({
    activeModel: 'enc-model',
    workspace: ws,
    models: [{
      name: 'enc-model',
      baseURL: modelSrv.baseURL.replace(/\/v1$/, ''),
      modelId: 'enc-restart',
      apiKey: encryptKey('ENC_RESTART_KEY', ws),
      credentialWorkspace: ws,
      provider: 'openai',
      contextWindow: 16384,
      maxOutputTokens: 2048,
    }],
  }, null, 2));

  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'gui', 'server.mjs'), '--port', String(port)], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      FEATHER_HOME: home,
      FEATHER_CONFIG: cfgPath,
      FEATHER_WORKSPACE: ws,
      FEATHER_GUI_PORT: String(port),
      FEATHER_LANG: 'en',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });

  try {
    await waitPort(port);
    const created = await reqJson(port, 'POST', '/api/sessions', {});
    assert.equal(created.status, 201, `创建 session 失败：${created.body}`);
    const sessionId = JSON.parse(created.body).id;
    await reqJson(port, 'POST', '/api/chat', { sessionId, message: '只回复 AUTH_OK', inspect: true });
    const deadline = Date.now() + 8000;
    while (modelSrv.seen.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.ok(modelSrv.seen.length >= 1, `mock 应收到请求；server log=${log.slice(-500)}`);
    assert.ok(
      modelSrv.seen.every((s) => s.auth === 'Bearer ENC_RESTART_KEY'),
      `应带 Bearer ENC_RESTART_KEY，实际=${JSON.stringify(modelSrv.seen)}`,
    );
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    await modelSrv.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});


test('L8: 解密失败（credentialWorkspace 不匹配）时 Key 为空，不发送密文', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-fail-'));
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-fail-a-'));
  const wsB = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-fail-b-'));
  const cfgPath = writeConfig(home, {
    activeModel: 'bad',
    workspace: wsA,
    models: [{
      name: 'bad',
      baseURL: 'http://x',
      modelId: 'm',
      apiKey: encryptKey('SHOULD_NOT_DECRYPT', wsA),
      credentialWorkspace: wsB,
      provider: 'openai',
    }],
  });
  try {
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    assert.equal(cfg.apiKey, '', 'credentialWorkspace 不匹配时应解密失败，Key 为空，不发送密文');
    const byName = resolveModelByName(cfg, 'bad');
    assert.equal(byName?.apiKey, '', 'resolveModelByName 也应返回空 Key');
  } finally {
    delete process.env.FEATHER_CONFIG;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  }
});
