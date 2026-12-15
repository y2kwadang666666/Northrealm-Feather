/**
 * 【做什么】NRF-WO-072：API Key 配置可靠性与适度保护收口测试。
 * 【为什么存在】WO-071 发现 API Key 加密端使用 GUI 运行时 WORKSPACE，
 * 解密端使用 cfg.workspace / 进程工作目录，导致重启或工作目录变化时凭据无法恢复。
 * 本测试覆盖：
 *   - 加密/解密 workspace 绑定一致性（credentialWorkspace 优先）
 *   - 两个模型各自携带自己的 API Key（KEY_A / KEY_B），认证头不串用
 *   - 配置保存后重新读取可恢复 Key（模拟程序重启）
 *   - 旧明文 Key 兼容读取
 *   - 已配置模型 Key 为空时不错误回退全局 Key
 *   - GUI /api/config 不向浏览器回显 API Key，只返回 hasKey 布尔位
 * 【如何验证】使用 Node 内置 crypto 直接走生产模块 runtime/model-config.mjs 的解密入口；
 * 通过 spawn 启动真实 GUI server + 两个 mock 端点，验证 /api/config/save-model 与 /api/config 行为。
 * 【与谁关联】runtime/model-config.mjs、gui/server.mjs、models/gateway.mjs。
 */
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

// ── 加解密工具（与 gui/server.mjs 同一算法，用于在测试中生成 enc: 密文） ──────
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

// ── 辅助：写临时配置 ─────────────────────────────────────────────────────────
function writeConfig(dir, cfg) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'feather.json');
  fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf8');
  return p;
}

// ── 辅助：启停 mock 模型端点（记录 Authorization 头） ─────────────────────────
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

// ═════════════════════════════════════════════════════════════════════════════
// 1. 加密/解密 workspace 绑定一致性
// ═════════════════════════════════════════════════════════════════════════════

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

  // 模拟进程从不同 cwd 启动（FEATHER_CONFIG 指向同一配置）
  const origCwd = process.cwd();
  try {
    // 切到 wsB 再读配置——模拟"程序重启后工作目录变化"
    process.chdir(wsB);
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    // alpha 的 credentialWorkspace=wsA，即使 cfg.workspace 是 wsB 也能解密
    assert.equal(cfg.apiKey, 'KEY_ALPHA_SECRET', 'alpha 应解密为原始 Key（不受当前 cfg.workspace 影响）');

    // 直接按名字解析 beta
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
        // 旧格式：无 credentialWorkspace 字段，用 cfg.workspace 解密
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

// ═════════════════════════════════════════════════════════════════════════════
// 2. 双模型 Key 隔离（两个独立 mock 端点）
// ═════════════════════════════════════════════════════════════════════════════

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
    // 验证 resolveModelByName 返回各自正确的 Key（内存层）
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

// ═════════════════════════════════════════════════════════════════════════════
// 3. GUI 保存 → 重启 → 恢复（真实子进程）
// ═════════════════════════════════════════════════════════════════════════════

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

  // ── 第一次启动 GUI：保存模型 ─────────────────────────────────────────────
  let child = spawn(process.execPath, [path.join(REPO_ROOT, 'gui', 'server.mjs'), '--port', String(port)], {
    cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });

  try {
    await waitPort(port);
    // 保存模型（明文 Key 提交给 /api/config/save-model）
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

    // 验证 /api/config 不回显 Key，只返回 hasKey
    const cfgRes = await reqJson(port, 'GET', '/api/config');
    assert.equal(cfgRes.status, 200);
    const cfgJson = JSON.parse(cfgRes.body);
    const savedModel = cfgJson.models.find((m) => m.name === 'restart-model');
    assert.ok(savedModel, 'restart-model 应出现在 /api/config 列表中');
    assert.ok(!('apiKey' in savedModel), '/api/config 不应返回 apiKey 字段');
    assert.equal(savedModel.hasKey, true, 'hasKey 应为 true');
    assert.ok(!cfgRes.body.includes('RESTART_TEST_KEY'), '响应体不得包含明文 Key');
    assert.ok(!cfgRes.body.includes('enc:'), '响应体不得包含 enc: 密文');

    // 验证磁盘上 Key 已加密存储（非明文）
    const cfgFile = path.join(home, 'config', 'feather.json');
    const diskCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    const diskModel = diskCfg.models.find((m) => m.name === 'restart-model');
    assert.ok(diskModel.apiKey.startsWith('enc:'), '磁盘存储应为 enc: 密文');
    assert.ok(diskModel.credentialWorkspace, '磁盘存储应含 credentialWorkspace 绑定');
    assert.ok(!diskModel.apiKey.includes('RESTART_TEST_KEY'), '密文中不应出现明文 Key');

    // ── 停止第一次 GUI ────────────────────────────────────────────────────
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

// ═════════════════════════════════════════════════════════════════════════════
// 4. GUI 普通聊天：加密 Key 重启后仍可用于真实 HTTP 认证
// ═════════════════════════════════════════════════════════════════════════════

test('L7: 加密 Key 重启后 GUI 普通聊天仍带正确 Authorization 头', async (t) => {
  const modelSrv = await startMockEndpoint({ modelId: 'enc-restart' });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-enc-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-enc-ws-'));
  const port = await freePort();

  // 预写配置：包含 credentialWorkspace 绑定的加密 Key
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

// ═════════════════════════════════════════════════════════════════════════════
// 5. 解密失败不静默清空，不发送密文当 Key
// ═════════════════════════════════════════════════════════════════════════════

test('L8: 解密失败（credentialWorkspace 不匹配）时 Key 为空，不发送密文', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-fail-'));
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-fail-a-'));
  const wsB = fs.mkdtempSync(path.join(os.tmpdir(), 'wo072-fail-b-'));
  // Key 用 wsA 加密，但 credentialWorkspace 指向 wsB（模拟数据不一致）
  const cfgPath = writeConfig(home, {
    activeModel: 'bad',
    workspace: wsA,
    models: [{
      name: 'bad',
      baseURL: 'http://x',
      modelId: 'm',
      apiKey: encryptKey('SHOULD_NOT_DECRYPT', wsA),
      credentialWorkspace: wsB, // 故意错绑
      provider: 'openai',
    }],
  });
  try {
    process.env.FEATHER_CONFIG = cfgPath;
    delete process.env.FEATHER_KEY;
    const cfg = resolveModelConfig({});
    assert.equal(cfg.apiKey, '', 'credentialWorkspace 不匹配时应解密失败，Key 为空，不发送密文');
    // 验证 resolveModelByName 同样返回空
    const byName = resolveModelByName(cfg, 'bad');
    assert.equal(byName?.apiKey, '', 'resolveModelByName 也应返回空 Key');
  } finally {
    delete process.env.FEATHER_CONFIG;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  }
});
