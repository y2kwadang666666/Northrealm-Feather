/**
 * 【做什么】NRF-WO-104 P04：渲染边界、生命周期与资源减负验收。
 * 【为什么存在】隔离 profile 与 localhost 静态服务器不足以阻止不可信页面访问其它本机服务；
 *   纯文本任务也不应为从来不用的 PNG base64 付出持久化和上下文成本。
 * 【如何实现】
 *   - 用诱饵本机服务验证 fetch/Image/WebSocket 均被渲染网络守卫拦截；
 *   - 验证白名单内的多文件静态资源仍可正常加载；
 *   - 用真实 runTask(visionEnabled=false) 验证截图 base64 不进入 session 消息与事件日志；
 *   - 验证取消与加载失败返回结构化失败语义。
 * 【与谁关联】tools/render.mjs、core/loop.mjs、tools/registry.mjs、storage/session.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerRenderTools } from '../tools/render.mjs';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';

function browserAvailable() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.some((p) => { try { return fs.existsSync(p); } catch { return false; } });
}
const BROWSER = browserAvailable();
function renderTest(name, fn) {
  if (BROWSER) test(name, fn);
  else test(name, { skip: 'no browser available' }, () => {});
}

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo104-boundary-'));
  return { dir, guard: createWorkspaceGuard(dir) };
}

function makeRegistry() {
  const reg = createToolRegistry({ maxOutputChars: 12000 });
  registerRenderTools(reg);
  return reg;
}

async function render(reg, guard, args, signal) {
  return reg.execute(
    { id: `bnd-${Date.now()}-${Math.random()}`, name: 'render_preview', arguments: args, complete: true },
    { workspace: guard, signal: signal ?? new AbortController().signal },
  );
}

function startDecoy() {
  const hits = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      hits.push(req.url);
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('SECRET');
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        hits,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

renderTest('S01: 不可信页面 JS 不能访问其它本机服务（fetch/Image/WebSocket）', async () => {
  const decoy = await startDecoy();
  const { dir, guard } = makeWorkspace();
  const html = `<!doctype html><html><body><h1>untrusted</h1><script>
const base='http://127.0.0.1:${decoy.port}';
try { fetch(base+'/config', { mode:'no-cors' }); } catch {}
try { new Image().src=base+'/pixel.png'; } catch {}
try { new WebSocket('ws://127.0.0.1:${decoy.port}/ws'); } catch {}
</script></body></html>`;
  fs.writeFileSync(path.join(dir, 'untrusted.html'), html);
  try {
    const res = await render(makeRegistry(), guard, { path: 'untrusted.html', waitMs: 1200 });
    assert.equal(res.outcome, 'COMPLETED', res.content);
    assert.deepEqual(decoy.hits, [], '渲染页面不得触达未授权本机服务');
  } finally {
    await decoy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

renderTest('S02: 白名单内多文件静态资源仍正常加载（代理不误伤本项目）', async () => {
  const { dir, guard } = makeWorkspace();
  fs.mkdirSync(path.join(dir, 'site'));
  fs.writeFileSync(path.join(dir, 'site', 'index.html'), `<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1 id="t">WAIT</h1><script src="app.js"></script></body></html>`);
  fs.writeFileSync(path.join(dir, 'site', 'style.css'), 'body{background:#123456;color:white}');
  fs.writeFileSync(path.join(dir, 'site', 'app.js'), `document.getElementById('t').textContent='READY';`);
  try {
    const res = await render(makeRegistry(), guard, { path: 'site', output: 'site.png', width: 480, height: 320, waitMs: 500 });
    assert.equal(res.outcome, 'COMPLETED', res.content);
    assert.ok(fs.existsSync(path.join(dir, 'site.png')), '多文件项目仍应产出 PNG');
    assert.ok(!res.content.includes('⚠️ 页面错误'), `不应有资源加载错误：${res.content.slice(0, 200)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

renderTest('S03: 纯文本任务不把截图 base64 写入 session 消息或事件日志', async () => {
  const { dir, guard } = makeWorkspace();
  fs.writeFileSync(path.join(dir, 'plain.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#08f"/></svg>`);
  const registry = createToolRegistry({ artifactDir: path.join(dir, 'art') });
  registerRenderTools(registry);
  const srv = await startMockModel([
    { toolCalls: [{ name: 'render_preview', arguments: { path: 'plain.svg', output: 'plain.png' } }] },
    { text: '已渲染' },
    { text: 'done' },
    { text: 'done' },
  ]);
  const store = createSessionStore(path.join(dir, 'data'));
  const session = store.create({
    workspace: dir,
    model: { baseURL: srv.baseURL, model: 'mock', contextWindow: 16384, maxOutputTokens: 4096 },
  });
  try {
    const task = await runTask({
      session,
      goal: '渲染 plain.svg 并报告结果',
      registry,
      config: {
        maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 40000,
        workspace: guard, dataDir: path.join(dir, 'data'),
      },
      visionEnabled: false,
      capabilities: { vision: false, tools: true, streaming: true },
    });
    assert.equal(task.state, 'COMPLETED');
    assert.ok(!session.messages.some((m) => m._imageAttachments), '纯文本 session 不应保存截图附件');
    const eventsPath = path.join(session.dir, 'events.jsonl');
    const events = fs.readFileSync(eventsPath, 'utf8');
    assert.ok(!events.includes('base64'), '事件日志不应包含 base64 截图');
    assert.ok(!events.includes('data:image/'), '事件日志不应包含图片 data URL');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S04: 已取消信号 → 渲染返回 CANCELLED，不启动渲染流程', async () => {
  const { dir, guard } = makeWorkspace();
  fs.writeFileSync(path.join(dir, 'x.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>`);
  const ac = new AbortController();
  ac.abort();
  const res = await render(makeRegistry(), guard, { path: 'x.svg' }, ac.signal);
  assert.ok(['CANCELLED', 'NOT_STARTED'].includes(res.outcome), `执行前取消应拒绝启动，实际=${res.outcome}: ${res.content}`);
});

test('S05: 加载失败（不存在文件）→ FAILED，不启动浏览器', async () => {
  const { guard } = makeWorkspace();
  const res = await render(makeRegistry(), guard, { path: 'missing.svg' });
  assert.equal(res.outcome, 'FAILED', res.content);
  assert.match(res.content, /文件不存在/);
});
