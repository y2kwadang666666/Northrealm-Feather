/**
 * 【做什么】NRF-WO-115 P08 历史恢复缺口回归：验证历史会话里的工具结构化字段经真实 GUI API 透传，
 *   且前端存在并接线了「工具折叠组重建 + dual-report 富结构重建」两个纯展示层函数。
 * 【为什么存在】0.9.0 起历史回放不重建实时工具折叠组（FEATURES 6357），dual-report 富结构刷新后不重建（4419）。
 *   根因是 API 映射丢了 tool_call_id/_outcome/_name，前端 selectSession 也不分组——数据已落盘，展示层断点。
 * 【如何实现】独立 HOME/workspace/端口；用 createEventStore 真实落盘带工具字段的 message 事件；
 *   启动真实 gui/server.mjs；GET /api/sessions/:id 与 /export 断言字段完整透传、普通消息不伪造工具字段；
 *   源码级断言 app.js 的 selectSession 调用恢复函数且用 sessionViewEpoch 守卫。
 * 【与谁关联】gui/server.mjs（session GET/export 映射）、gui/public/static/app.js（selectSession/buildRestoredToolGroup/
 *   renderRestoredDualReport）、storage/session.mjs、core/events.mjs。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEventStore } from '../core/events.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');
const APP_JS = path.join(ROOT, 'gui', 'public', 'static', 'app.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
async function waitPort(port, proc, logRef) {
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    if (proc && proc.exitCode != null) throw new Error('server exited: ' + String(logRef.value).slice(-500));
    try {
      const ok = await new Promise((r) => {
        const req = net.connect(port, '127.0.0.1', () => { req.destroy(); r(true); });
        req.on('error', () => r(false));
      });
      if (ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timeout waiting port ' + port + ' log=' + String(logRef.value).slice(-500));
}
function req(port, method, p) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method }, (res) => {
      let b = ''; res.on('data', (c) => b += c); res.on('end', () => {
        let j = null; try { j = JSON.parse(b); } catch {}
        resolve({ status: res.statusCode, json: j, body: b });
      });
    });
    r.on('error', reject); r.end();
  });
}

async function boot() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wo115-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo115-ws-'));
  const port = await freePort();
  const env = { ...process.env, FEATHER_HOME: home, FEATHER_WORKSPACE: ws,
    FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'en' };
  delete env.FEATHER_CONFIG;
  const logRef = { value: '' };
  const proc = spawn(process.execPath, [GUI_SERVER, '--port', String(port)], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', (c) => logRef.value += c);
  proc.stderr.on('data', (c) => logRef.value += c);
  await waitPort(port, proc, logRef);
  return { home, ws, port, proc, logRef };
}
async function shutdown(ctx) {
  try { ctx.proc.kill('SIGTERM'); } catch {}
  for (let i = 0; i < 50 && ctx.proc.exitCode == null; i += 1) await new Promise((r) => setTimeout(r, 100));
  if (ctx.proc.exitCode == null) { try { ctx.proc.kill('SIGKILL'); } catch {} }
}

test('H1: 历史工具字段经 /api/sessions/:id 完整透传，普通消息不伪造工具字段', async () => {
  const ctx = await boot();
  try {
    // 真实落盘一个会话：user + 两条 tool（同一 call id 去重场景）+ assistant
    const created = await req(ctx.port, 'POST', '/api/sessions');
    assert.ok(created.status === 200 || created.status === 201, 'create session: ' + created.body.slice(0, 200));
    const sid = created.json.id;
    assert.ok(sid, 'created session has id');
    const evFile = path.join(ctx.home, 'data', 'sessions', sid, 'events.jsonl');
    const events = createEventStore(evFile);
    events.append('message', { message: { role: 'user', content: '读一下文件' } });
    events.append('message', { message: { role: 'tool', tool_call_id: 'c1', content: '/a.js [1-3/3]\nx', _outcome: 'COMPLETED', _name: 'read_file' } });
    events.append('message', { message: { role: 'tool', tool_call_id: 'c2', content: 'boom', _outcome: 'FAILED', _name: 'write_file', _errorCode: 'PATH_DENIED' } });
    events.append('message', { message: { role: 'assistant', content: '完成' } });

    const got = await req(ctx.port, 'GET', '/api/sessions/' + sid);
    assert.equal(got.status, 200, `session GET: ${got.body.slice(0, 300)}`);
    const msgs = got.json.messages;
    assert.equal(msgs.length, 4, '四条消息');
    const tool1 = msgs.find((m) => m.toolCallId === 'c1');
    const tool2 = msgs.find((m) => m.toolCallId === 'c2');
    assert.ok(tool1, '透传 toolCallId=c1');
    assert.equal(tool1.toolName, 'read_file', '透传 toolName');
    assert.equal(tool1.outcome, 'COMPLETED', '透传 outcome');
    assert.equal(tool2.toolName, 'write_file', '透传失败工具 toolName');
    assert.equal(tool2.outcome, 'FAILED', '透传失败 outcome');
    assert.equal(tool2.errorCode, 'PATH_DENIED', '透传 errorCode');
    const user = msgs.find((m) => m.role === 'user');
    assert.equal('toolCallId' in user, false, '普通消息不得伪造 toolCallId');
    assert.equal('outcome' in user, false, '普通消息不得伪造 outcome');
  } finally { await shutdown(ctx); }
});

test('H2: 导出端点 /export 同样透传工具字段', async () => {
  const ctx = await boot();
  try {
    const created = await req(ctx.port, 'POST', '/api/sessions');
    const sid = created.json.id;
    const evFile = path.join(ctx.home, 'data', 'sessions', sid, 'events.jsonl');
    const events = createEventStore(evFile);
    events.append('message', { message: { role: 'tool', tool_call_id: 'c9', content: 'r', _outcome: 'COMPLETED', _name: 'list_dir' } });
    const exp = await req(ctx.port, 'GET', '/api/sessions/' + sid + '/export');
    assert.equal(exp.status, 200, 'export GET');
    const t = exp.json.messages.find((m) => m.toolCallId === 'c9');
    assert.ok(t, 'export 透传 toolCallId');
    assert.equal(t.toolName, 'list_dir', 'export 透传 toolName');
  } finally { await shutdown(ctx); }
});

test('H3: 前端 selectSession 接线两个恢复函数且有会话代次守卫', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  assert.match(src, /function buildRestoredToolGroup\(/, '存在工具折叠组重建函数');
  assert.match(src, /function renderRestoredDualReport\(/, '存在报告富结构重建函数');
  assert.match(src, /function isDualReportText\(/, '存在报告识别函数（防误判普通回复）');
  // selectSession 内必须调用两个函数，且循环内有 view 守卫
  const sel = src.slice(src.indexOf('async function selectSession'), src.indexOf('async function deleteSession'));
  assert.match(sel, /buildRestoredToolGroup\(/, 'selectSession 调用工具组重建');
  assert.match(sel, /renderRestoredDualReport\(/, 'selectSession 调用报告重建');
  assert.match(sel, /if \(view !== sessionViewEpoch\) return false;/, '恢复循环有会话代次守卫');
});

test('H4: 报告识别不误判普通回复', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  const m = src.match(/function isDualReportText\(text\) \{[\s\S]*?\n\}/);
  assert.ok(m, '找到 isDualReportText 实现');
  // 用与实现一致的规则做局部判定：普通文本不满足 P1 + (P2/P3/P4|最终裁决)
  const fn = new Function('text', m[0].replace(/^function isDualReportText\(text\) \{/, '').replace(/\}$/, ''));
  assert.equal(fn('这是一句普通回答，没有报告结构。'), false, '普通回复不误判');
  assert.equal(fn('P1（开发者首次交付）:\n代码已写\n\nP2（审核处理）:\n通过'), true, '真实报告被识别');
});
