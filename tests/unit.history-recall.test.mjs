/**
 * §NRF-WO-016 历史工具结果精确召回（确定性测试）
 *
 * 【覆盖】工作令 §5.5 的 A/B/C/G/H（D/E/F 依赖真实会话流转，由真实任务验证）：
 *   A. 文件读取后被修改，仍能恢复**旧读取结果**
 *   B. 历史命令输出能恢复，且命令**没有被再次执行**
 *   C. 小于 8000 字符的工具结果能准确恢复
 *   G. 另一会话不能越权读到本会话的历史
 *   H. 历史内容被明确标注为"非当前状态"，不会被误认为当前文件
 *
 * 【为什么必须纯确定性】召回正确性是"证据链"问题，用真实模型测反而引入不确定性；
 * 模型能否"用好"召回另由真实任务验证（两件事分开测）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readToolOutput } from '../tools/fs.mjs';

// 构造一个"会话目录 + 事件日志"的最小环境（与 storage/session 的真实结构一致）
function makeSession() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wo16-recall-'));
  const dir = path.join(root, 'sess1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), '');
  return { root, dir, file: path.join(dir, 'events.jsonl') };
}

function appendToolEvent(sess, callId, name, content) {
  // 与 storage/session.append('message', {message}) 落盘格式一致
  const line = JSON.stringify({
    seq: fs.readFileSync(sess.file, 'utf8').split('\n').filter(Boolean).length + 1,
    type: 'message',
    data: { message: { role: 'tool', tool_call_id: callId, content } },
  });
  fs.appendFileSync(sess.file, line + '\n');
}

function ctxOf(sess) {
  return { sessionDir: sess.dir, artifactDir: path.join(sess.dir, 'artifacts'), workspace: null };
}

// ── A：文件读取后被修改，必须能恢复"当时的读取结果"而不是当前内容 ──
test('A 历史读取结果在文件被修改后仍可原样召回', () => {
  const sess = makeSession();
  const oldContent = 'src/app.js  [1-3/3]\n    1│ const VERSION = "v1";\n    2│ export default 1;\n    3│ // end';
  appendToolEvent(sess, 'call_aaa', 'read_file', oldContent);

  // 模拟"文件随后被修改"（当前磁盘内容已变）
  const cur = path.join(sess.root, 'app.js');
  fs.writeFileSync(cur, 'src/app.js  [1-3/3]\n    1│ const VERSION = "v2";\n    2│ export default 2;\n    3│ // end');

  const r = readToolOutput({ call_id: 'call_aaa' }, ctxOf(sess));
  assert.match(r.content, /v1/, '必须返回历史版本 v1');
  assert.doesNotMatch(r.content, /v2/, '绝不能返回当前版本 v2');
  assert.match(r.content, /历史工具结果/, '必须标注为历史结果');
  assert.match(r.content, /非当前文件/, '必须提示不是当前文件状态');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

// ── B：历史命令输出可恢复，且**不得重新执行命令**（副作用零） ──
test('B 历史命令输出召回不产生任何副作用（命令不会重跑）', () => {
  const sess = makeSession();
  const marker = path.join(sess.root, 'side-effect.txt');
  // 这条"历史命令"若被重跑，就会创建 marker 文件
  const cmdOut = `命令：node -e "require('fs').writeFileSync('side-effect.txt','x')"\n退出码：0\n\n--- stdout ---\n(done)`;
  appendToolEvent(sess, 'call_cmd1', 'execute_command', cmdOut);

  const r = readToolOutput({ call_id: 'call_cmd1' }, ctxOf(sess));
  assert.match(r.content, /退出码：0/, '必须返回历史命令输出');
  assert.equal(fs.existsSync(marker), false, '召回绝不能重新执行命令（副作用为零）');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

// ── C：小于 8000 字符的结果（不产生 artifact）也能精确召回 ──
test('C 小型工具结果（<8000 字符）可精确召回', () => {
  const sess = makeSession();
  const small = 'src/a.js  [1-5/5]\n    1│ a\n    2│ b\n    3│ c';
  appendToolEvent(sess, 'call_small', 'read_file', small);
  const r = readToolOutput({ call_id: 'call_small' }, ctxOf(sess));
  assert.ok(r.content.includes('1│ a'), '必须包含原始行内容');
  assert.ok(r.content.includes('3│ c'), '必须包含原始末行');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

// ── G：跨会话隔离——另一会话的事件日志不可被用来读取本会话历史 ──
test('G 跨会话隔离：另一会话目录不能召回本会话的调用', () => {
  const sessA = makeSession();
  appendToolEvent(sessA, 'call_secret', 'read_file', 'SECRET-CONTENT-OF-SESSION-A');
  const sessB = makeSession(); // 独立目录，无该事件
  const r = readToolOutput({ call_id: 'call_secret' }, ctxOf(sessB));
  assert.doesNotMatch(r.content, /SECRET-CONTENT/, '不得读到另一会话的数据');
  assert.match(r.content, /未找到/, '应如实报告未找到');
  fs.rmSync(sessA.root, { recursive: true, force: true });
  fs.rmSync(sessB.root, { recursive: true, force: true });
});

// ── 未提供会话目录时，必须明确拒绝而不是静默给错内容 ──
test('无会话目录时明确拒绝（Fail-Closed）', () => {
  const r = readToolOutput({ call_id: 'call_x' }, { artifactDir: null });
  assert.match(r.content, /无法按调用ID召回|未提供会话目录/, '必须明确说明无法召回');
});

// ── 分段读取：offset/limit 生效，避免一次灌满上下文 ──
test('历史召回支持 offset/limit 分段', () => {
  const sess = makeSession();
  appendToolEvent(sess, 'call_long', 'read_file', 'A'.repeat(10000));
  const r = readToolOutput({ call_id: 'call_long', offset: 100, limit: 50 }, ctxOf(sess));
  assert.match(r.content, /\[100-150\/10000\]/, '必须标注分段范围');
  assert.match(r.content, /offset=150/, '必须给出继续读的位置');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

// ── 不存在的 call_id → 明确提示（不猜、不重读） ──
test('不存在的 call_id 明确报未找到并给出下一步', () => {
  const sess = makeSession();
  appendToolEvent(sess, 'call_real', 'read_file', 'x');
  const r = readToolOutput({ call_id: 'call_missing' }, ctxOf(sess));
  assert.match(r.content, /未找到调用ID call_missing/);
  assert.match(r.content, /read_file/, '应指引用 read_file 读当前文件');
  fs.rmSync(sess.root, { recursive: true, force: true });
});
