/**
 * 【做什么】NRF-WO-075 P04：配置导入路径的 API Key 落盘加密回归测试。
 * 【为什么存在】WO-075 独立审计发现 /api/config/import 合并 models 时直接落盘，
 * 若导入文件携带明文 apiKey 会明文写入 feather.json，违反"落盘必加密"不变量
 * （save-model 路径已加密，import 路径遗漏）。本测试锁定该安全缺口的最小修复。
 * 【如何验证】spawn 真实 GUI server + 临时 FEATHER_HOME：POST /api/config/import
 * 携带明文 Key → 读磁盘断言密文 + 不回显 + 重启后可解密 + 删除后失效。
 * 【与谁关联】gui/server.mjs(/api/config/import、encryptApiKey)、
 * runtime/model-config.mjs(decryptApiKey)、tests/unit.apikey-lifecycle.test.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: p, method,
      headers: { Host: `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, (res) => {
      let buf = ''; res.on('data', (c) => buf += c); res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
function freePort() {
  return new Promise((res) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}
async function waitPort(port, ms = 12000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try { const r = await req(port, 'GET', '/'); if (r.status === 200) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('GUI server did not start in time');
}
function envFor(home, ws, port) {
  const cfgDir = path.join(home, 'config');
  fs.mkdirSync(cfgDir, { recursive: true });
  const cfgFile = path.join(cfgDir, 'feather.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ activeModel: '', workspace: ws }, null, 2));
  return { env: { ...process.env, FEATHER_HOME: home, FEATHER_CONFIG: cfgFile,
    FEATHER_WORKSPACE: ws, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'en' }, cfgFile };
}
function spawnServer(port, env) {
  return spawn(process.execPath, [path.join(REPO, 'gui', 'server.mjs'), '--port', String(port)], {
    cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('I1: 配置导入携带明文 apiKey → 落盘为密文、不回显、重启可解密、删除后失效', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-imp-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo075-imp-ws-'));
  const port = await freePort();
  const { env, cfgFile } = envFor(home, ws, port);
  const IMPORT_PLAIN = 'WO075_IMPORT_PLAIN_SECRET';
  let child = spawnServer(port, env);
  let log = '';
  child.stdout.on('data', (c) => log += c);
  child.stderr.on('data', (c) => log += c);
  try {
    await waitPort(port);
    const imp = await req(port, 'POST', '/api/config/import', { data: {
      models: [{ name: 'imported', baseURL: 'http://127.0.0.1:11999/v1', modelId: 'm', apiKey: IMPORT_PLAIN, provider: 'openai' }],
      activeModel: 'imported',
    } });
    assert.equal(imp.status, 200, `import 应成功：${imp.body}`);

    // 落盘必加密（本测试锁定的核心缺口）
    const diskRaw = fs.readFileSync(cfgFile, 'utf8');
    assert.ok(!diskRaw.includes(IMPORT_PLAIN), '导入的明文 Key 不得出现在磁盘配置文件');
    const diskCfg = JSON.parse(diskRaw);
    const imported = diskCfg.models.find((m) => m.name === 'imported');
    assert.ok(imported.apiKey.startsWith('enc:'), '导入的 Key 应落盘为 enc: 密文');
    assert.ok(imported.credentialWorkspace, '导入的 Key 应写入 credentialWorkspace 绑定');

    // 不回显
    const cfgRes = await req(port, 'GET', '/api/config');
    assert.ok(!cfgRes.body.includes(IMPORT_PLAIN), '/api/config 不应回显明文 Key');
    assert.ok(!cfgRes.body.includes('enc:'), '/api/config 不应回显密文');
    // 日志不泄漏
    assert.ok(!log.includes(IMPORT_PLAIN), '日志不应泄漏导入的 Key');

    // 重启后仍可解密（模拟程序重启）
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    child = spawnServer(port, env);
    log = '';
    child.stdout.on('data', (c) => log += c);
    child.stderr.on('data', (c) => log += c);
    await waitPort(port);
    const { resolveModelByName } = await import(pathToFileURL(path.join(REPO, 'runtime', 'model-config.mjs')).href);
    process.env.FEATHER_CONFIG = cfgFile;
    const live = resolveModelByName({ models: diskCfg.models }, 'imported');
    assert.equal(live?.apiKey, IMPORT_PLAIN, '重启后导入的 Key 应可解密还原');
    delete process.env.FEATHER_CONFIG;

    // 删除后失效
    const del = await req(port, 'POST', '/api/config/delete-model', { name: 'imported' });
    assert.equal(del.status, 200, '删除模型应成功');
    const diskDel = fs.readFileSync(cfgFile, 'utf8');
    assert.ok(!diskDel.includes(IMPORT_PLAIN), '删除后 Key 不得残留在磁盘');
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    delete process.env.FEATHER_CONFIG;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
