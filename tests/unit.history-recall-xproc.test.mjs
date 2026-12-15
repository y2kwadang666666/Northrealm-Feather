// Tests for unit.history-recall-xproc.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSessionStore } from '../storage/session.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.join(__dirname, 'acceptance', 'xproc-recall-helper.mjs');

test('跨进程：新进程重新打开会话后，仍能按 call_id 召回原始历史结果', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo17-xproc-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo17-ws-'));

  const store = createSessionStore(dataDir);
  const session = store.create({ workspace: ws, model: { baseURL: 'http://127.0.0.1:8080/v1', model: 'QWEN4', contextWindow: 16384, maxOutputTokens: 4096 } });
  const sessionId = session.id;
  const callId = 'call_xproc_0123456789abcdef';
  const ORIGINAL = 'src/app.js  [1-2/2]\n    1│ const VERSION = "v1-historical";\n    2│ export default 1;';
  const marker = path.join(ws, 'side-effect.txt');
  const CMD_OUT = `命令：node -e "require('fs').writeFileSync('${marker.replace(/\\/g, '\\\\')}','x')"\n退出码：0\n\n--- stdout ---\n(done)`;

  const append = (message) => session.events.append('message', { message });
  append({ role: 'tool', tool_call_id: callId, content: ORIGINAL });
  append({ role: 'tool', tool_call_id: 'call_xproc_cmd', content: CMD_OUT });

  fs.writeFileSync(path.join(ws, 'app.js'), 'const VERSION = "v2-current";');

  const out = execFileSync('node', [HELPER, dataDir, sessionId, callId], { encoding: 'utf8', cwd: process.cwd() });
  const res = JSON.parse(out.trim().split('\n').pop());

  assert.equal(res.ok, true, `子进程召回失败：${res.error ?? ''}`);

  assert.match(res.content, /v1-historical/, '必须召回历史版本 v1');
  assert.doesNotMatch(res.content, /v2-current/, '绝不能返回当前版本 v2');

  assert.match(res.content, /非当前文件|历史工具结果/, '必须标注为历史结果');

  assert.equal(fs.existsSync(marker), false, '召回历史命令输出绝不能重新执行命令');

  assert.ok(res.sessionDir && res.sessionDir.includes(sessionId), '子进程应重新解析出同一会话目录');

  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(ws, { recursive: true, force: true });
});

test('跨进程：不存在的 call_id 在子进程中同样明确报未找到', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo17-xproc2-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo17-ws2-'));
  const store = createSessionStore(dataDir);
  const session = store.create({ workspace: ws, model: { baseURL: 'http://127.0.0.1:8080/v1', model: 'QWEN4', contextWindow: 16384, maxOutputTokens: 4096 } });
  session.events.append('message', { message: { role: 'tool', tool_call_id: 'call_real_one', content: 'x' } });

  const out = execFileSync('node', [HELPER, dataDir, session.id, 'call_does_not_exist'], { encoding: 'utf8', cwd: process.cwd() });
  const res = JSON.parse(out.trim().split('\n').pop());
  assert.equal(res.ok, true);
  assert.match(res.content, /未找到调用ID/);

  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(ws, { recursive: true, force: true });
});
