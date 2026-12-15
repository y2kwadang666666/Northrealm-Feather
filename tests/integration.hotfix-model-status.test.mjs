/**
 * 0.9.1 模型配置保存/切换/导入/删除后的连接状态同步回归。
 *
 * 【做什么】真实 GUI + 真实浏览器 + mock 模型服务：从空白配置经 /api/config/save-model 保存模型后，
 *   /api/model-status 必须变为 AVAILABLE，界面顶部/侧栏连接状态显示“已连接”，底部模型灯变绿；
 *   切换活动模型要更新监测目标；删除/无模型时回到“未配置模型”；导入配置同样建立监测。
 * 【为什么存在】真实用户从空白配置在设置中心添加模型后对话可用，但健康监测器未重建，
 *   顶部与左下仍显示红色“未配置模型”，底部模型灯也因首次离线后不再更新而一直是红点。
 * 【如何实现】临时 HOME + 空白配置；mock /models 返回可用模型；保存模型后调用页面 loadConfig()
 *   模拟设置中心刷新；断言 /api/model-status 与 DOM 文本/class 同步变化。
 * 【与谁关联】gui/server.mjs（save-model/import/delete-model/PUT config、model-status）、
 *   runtime/model-health.mjs（监测器缓存）、gui/public/static/app.js（updateModelStatus）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GUI_SCRIPT = path.join(ROOT, 'gui', 'server.mjs');
const BLANK_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'release', 'config.feather.json'), 'utf8'));
const BROWSER = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium',
].find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
const runner = BROWSER ? test : (name, fn) => test(name, { skip: 'no browser available' }, () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
async function waitFor(fn, label, timeout = 20000, interval = 150) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`timeout waiting ${label}${last ? ': ' + last.message : ''}`);
}
function stop(proc) {
  if (!proc?.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGTERM');
  } catch {}
}
async function cleanupDir(dir) {
  for (let i = 0; i < 12; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; }
    catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') return; await sleep(200); }
  }
}
async function postJson(port, urlPath, body) {
  const r = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
async function getStatus(port) {
  const r = await fetch(`http://127.0.0.1:${port}/api/model-status`);
  return r.json();
}
async function openBrowser(base, profile) {
  const cdpPort = await freePort();
  const proc = spawn(BROWSER, [
    '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,900', base,
  ], { stdio: 'ignore' });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).ok, 'cdp');
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page' && t.url.includes(String(new URL(base).port)));
  assert.ok(page, 'browser target should exist');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      errors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (!msg.id || !pending.has(msg.id)) return;
    const p = pending.get(msg.id); pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  return { proc, ws, evaluate, errors };
}

runner('模型保存/切换/导入/删除后连接状态与模型灯同步', async () => {
  const mock = http.createServer((req, res) => {
    if ((req.url || '').endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'qwen-test' }, { id: 'qwen-two' }] }));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.address().port;
  const baseURL = `http://127.0.0.1:${mockPort}/v1`;

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-model-status-'));
  const workspace = path.join(home, 'workspace');
  const profile = path.join(home, 'profile');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'feather.json'), JSON.stringify(BLANK_CFG, null, 2));
  const port = await freePort();
  const server = spawn(process.execPath, [GUI_SCRIPT, '--port', String(port), '--workspace', workspace], {
    env: { ...process.env, FEATHER_HOME: home, FEATHER_WORKSPACE: workspace, FEATHER_LANG: 'zh' },
    stdio: 'ignore',
  });
  let browser;
  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/api/env`)).ok, 'gui server');
    browser = await openBrowser(`http://127.0.0.1:${port}`, profile);
    const { evaluate } = browser;
    const waitReady = () => waitFor(() => evaluate("document.readyState === 'complete' && typeof currentSessionId === 'string' && !!document.querySelector('.session-item.active') && typeof loadConfig === 'function'"), 'app ready', 30000);
    await waitReady();

    const readUi = () => evaluate(`(() => ({
      main: document.querySelector('#conn-status-main')?.textContent || '',
      side: document.querySelector('#conn-status')?.textContent || '',
      mainCls: document.querySelector('#conn-status-main')?.className || '',
      sideCls: document.querySelector('#conn-status')?.className || '',
      ledCls: document.querySelector('#sb-led')?.className || '',
      sbModel: document.querySelector('#sb-model')?.textContent || '',
      stConn: document.querySelector('#st-conn')?.textContent || '',
    }))()`);

    // 1) 空白配置：未配置模型 + 红灯
    await waitFor(async () => (await readUi()).main === '未配置模型', 'initial unconfigured');
    const initial = await readUi();
    assert.match(initial.mainCls, /\boffline\b/);
    assert.match(initial.sideCls, /\boffline\b/);
    assert.match(initial.ledCls, /\bbad\b/);
    assert.equal((await getStatus(port)).state, 'UNCONFIGURED');

    // 2) 经设置中心同一接口保存模型后：监测器重建、状态亮绿、各处文案同步
    const save = await postJson(port, '/api/config/save-model', {
      model: { name: 'qwen-one', baseURL, modelId: 'qwen-test', provider: 'openai' },
    });
    assert.equal(save.status, 200);
    await evaluate('loadConfig()');
    await waitFor(async () => (await getStatus(port)).state === 'AVAILABLE', 'status AVAILABLE after save-model', 10000);
    await waitFor(async () => (await readUi()).main === '已连接', 'UI connected after save-model', 10000);
    const connected = await readUi();
    assert.match(connected.mainCls, /\bonline\b/);
    assert.match(connected.sideCls, /\bonline\b/);
    assert.match(connected.ledCls, /\bok\b/, `底部模型灯应变为 ok：${connected.ledCls}`);
    assert.equal(connected.stConn, '已连接');
    assert.equal(connected.sbModel, 'qwen-one');
    const st1 = await getStatus(port);
    assert.equal(st1.modelId, 'qwen-test');
    assert.equal(st1.baseURL, baseURL.replace(/\/+$/, ''));

    // 3) 同 baseURL 切换到另一个模型 id：监测目标更新且仍可用
    assert.equal((await postJson(port, '/api/config/save-model', {
      model: { name: 'qwen-two', baseURL, modelId: 'qwen-two', provider: 'openai' },
    })).status, 200);
    const put = await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeModel: 'qwen-two' }),
    });
    assert.equal(put.status, 200);
    await waitFor(async () => (await getStatus(port)).modelId === 'qwen-two', 'monitor follows active model', 10000);
    await waitFor(async () => (await getStatus(port)).state === 'AVAILABLE', 'AVAILABLE after switch', 10000);
    await evaluate('loadConfig()');
    await waitFor(async () => (await readUi()).main === '已连接', 'UI connected after switch', 10000);
    assert.match((await readUi()).ledCls, /\bok\b/);

    // 4) 删除全部模型：回到未配置模型 + 红灯
    assert.equal((await postJson(port, '/api/config/delete-model', { name: 'qwen-one' })).status, 200);
    assert.equal((await postJson(port, '/api/config/delete-model', { name: 'qwen-two' })).status, 200);
    await evaluate('loadConfig()');
    await waitFor(async () => (await getStatus(port)).state === 'UNCONFIGURED', 'UNCONFIGURED after delete', 10000);
    await waitFor(async () => (await readUi()).main === '未配置模型', 'UI unconfigured after delete', 10000);
    const afterDelete = await readUi();
    assert.match(afterDelete.mainCls, /\boffline\b/);
    assert.match(afterDelete.ledCls, /\bbad\b/);

    // 5) 配置导入同样建立监测
    const imp = await postJson(port, '/api/config/import', {
      data: { models: [{ name: 'qwen-import', baseURL, modelId: 'qwen-test', provider: 'openai' }], activeModel: 'qwen-import' },
    });
    assert.equal(imp.status, 200);
    await waitFor(async () => (await getStatus(port)).state === 'AVAILABLE', 'AVAILABLE after import', 10000);
    assert.equal((await getStatus(port)).modelId, 'qwen-test');
    await evaluate('loadConfig()');
    await waitFor(async () => (await readUi()).main === '已连接', 'UI connected after import', 10000);
    assert.deepEqual(browser.errors, [], `浏览器不应出现 JS 错误：${browser.errors.join(' | ')}`);
  } finally {
    if (browser) { try { browser.ws.close(); } catch {} stop(browser.proc); }
    stop(server);
    await new Promise((resolve) => mock.close(resolve));
    await cleanupDir(home);
  }
});
