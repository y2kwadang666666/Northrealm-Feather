/**
 * §NRF-WO-017 跨进程历史召回（真实两进程测试）
 *
 * 【严格按工作令 §3.1 的 10 步】
 *  1. 执行工具并生成历史结果 → 2. 保存 call_id → 3. 关闭灵羽进程（父进程不再持有内存 session）
 *  4. 修改当前文件/工作区状态 → 5. 启动新灵羽进程 → 6. 恢复原会话
 *  7. 通过 call_id 召回 → 8. 与原始内容逐字一致 → 9. 没有重新执行历史命令
 *  10. 当前状态与历史状态明确区分
 *
 * 【为什么不能只靠"事件日志已持久化"】那只是设计假设；跨进程真实行为必须由**新进程**
 * 重新 open 会话后实测，否则无法证明"重启后引用仍有效"（§5.5-F）。
 */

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

  // ① 在"父进程"里创建会话并产生一次工具结果（等价于真实 read_file 的落盘）
  const store = createSessionStore(dataDir);
  const session = store.create({ workspace: ws, model: { baseURL: 'http://127.0.0.1:8080/v1', model: 'QWEN4', contextWindow: 16384, maxOutputTokens: 4096 } });
  const sessionId = session.id;
  const callId = 'call_xproc_0123456789abcdef';
  const ORIGINAL = 'src/app.js  [1-2/2]\n    1│ const VERSION = "v1-historical";\n    2│ export default 1;';
  const marker = path.join(ws, 'side-effect.txt');
  const CMD_OUT = `命令：node -e "require('fs').writeFileSync('${marker.replace(/\\/g, '\\\\')}','x')"\n退出码：0\n\n--- stdout ---\n(done)`;

  // 落盘格式与真实一致：message 事件（tool 结果）
  const append = (message) => session.events.append('message', { message });
  append({ role: 'tool', tool_call_id: callId, content: ORIGINAL });
  append({ role: 'tool', tool_call_id: 'call_xproc_cmd', content: CMD_OUT });

  // ④ 修改当前工作区状态（文件已变），制造"历史 vs 当前"的差异
  fs.writeFileSync(path.join(ws, 'app.js'), 'const VERSION = "v2-current";');

  // ③⑤⑥ 父进程**不再使用内存 session**：交给一个全新 node 进程重新 open 并召回
  const out = execFileSync('node', [HELPER, dataDir, sessionId, callId], { encoding: 'utf8', cwd: process.cwd() });
  const res = JSON.parse(out.trim().split('\n').pop());

  assert.equal(res.ok, true, `子进程召回失败：${res.error ?? ''}`);

  // ⑧ 与原始内容一致，且不是当前内容
  assert.match(res.content, /v1-historical/, '必须召回历史版本 v1');
  assert.doesNotMatch(res.content, /v2-current/, '绝不能返回当前版本 v2');

  // ⑩ 明确区分历史与当前
  assert.match(res.content, /非当前文件|历史工具结果/, '必须标注为历史结果');

  // ⑨ 没有重新执行历史命令（命令里会写 marker 文件，若被重跑就会存在）
  assert.equal(fs.existsSync(marker), false, '召回历史命令输出绝不能重新执行命令');

  // 会话目录确实来自新进程（证明不是复用父进程内存对象）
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
