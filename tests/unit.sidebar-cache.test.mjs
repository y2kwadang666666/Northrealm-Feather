/**
 * 【做什么】0.95 覆盖升级后左侧栏/静态缓存修复测试。
 * 【为什么】用户反馈覆盖升级后打开旧会话左面对话条自动不显示、刷新后才有：
 *   - 窄窗口（≤900px）加载时侧栏被自动收起，窗口拉宽/最大化后 resize 只调 applyPanelState，
 *     侧栏不会恢复（需刷新）；
 *   - 首页与 /static/* 无缓存头且 0.9.1/0.95 都引用 ?v=4，覆盖后浏览器可能复用旧缓存资源。
 * 【如何验证】源码接线断言 + 真实 GUI HTTP 响应头断言。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS = path.join(ROOT, 'gui', 'public', 'static', 'app.js');
const INDEX_HTML = path.join(ROOT, 'gui', 'public', 'index.html');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');

test('L01 前端接线：视口变化时按规则恢复/收起侧栏，且尊重用户手动折叠', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  assert.match(src, /let sidebarUserCollapsed = null;/, '应记录用户手动折叠意图');
  assert.match(src, /function applyResponsiveSidebar\(\)/, '应有视口响应式侧栏同步函数');
  assert.match(src, /window\.addEventListener\('resize', \(\) => \{ applyPanelState\(\); applyResponsiveSidebar\(\); \}\)/, 'resize 应同时应用侧栏响应式规则');
  assert.match(src, /else if \(sidebarUserCollapsed !== true && sb\.classList\.contains\('collapsed'\)\)/, '宽屏且非手动收起时应恢复侧栏');
  assert.match(src, /sidebarUserCollapsed = sb\.classList\.contains\('collapsed'\)/, '抽屉切换应记录用户意图');
  assert.match(src, /sidebarUserCollapsed = \$\('#sidebar'\)\.classList\.contains\('collapsed'\)/, '手动折叠按钮应记录用户意图');
});

test('L02 资源版本参数升级：index.html 引用 ?v=5（覆盖 0.9.1 的 ?v=4 缓存）', () => {
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  assert.match(html, /\/static\/style\.css\?v=5/);
  assert.match(html, /\/static\/app\.js\?v=5/);
});

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

test('L03 真实 GUI HTTP：首页与 /static/* 响应 Cache-Control: no-store', async () => {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gui-cache-home-'));
  fs.mkdirSync(path.join(HOME, 'config'), { recursive: true });
  fs.mkdirSync(path.join(HOME, 'workspace'), { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [GUI_SERVER], { cwd: ROOT, env: { ...process.env, FEATHER_HOME: HOME, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'zh' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const t0 = Date.now();
    let up = false;
    while (Date.now() - t0 < 15000) { try { if ((await fetch(base + '/')).status === 200) { up = true; break; } } catch {} await new Promise((r) => setTimeout(r, 150)); }
    assert.ok(up, 'GUI 应启动');
    for (const p of ['/', '/index.html', '/static/app.js?v=5', '/static/style.css?v=5']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 200, `${p} 应 200`);
      assert.equal((r.headers.get('cache-control') || '').toLowerCase(), 'no-store', `${p} 应返回 Cache-Control: no-store`);
      await r.text();
    }
  } finally { try { srv.kill('SIGKILL'); } catch {} }
});
