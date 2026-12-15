// Tests for unit.history-recall.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readToolOutput } from '../tools/fs.mjs';

function makeSession() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wo16-recall-'));
  const dir = path.join(root, 'sess1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), '');
  return { root, dir, file: path.join(dir, 'events.jsonl') };
}

function appendToolEvent(sess, callId, name, content) {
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

test('A 历史读取结果在文件被修改后仍可原样召回', () => {
  const sess = makeSession();
  const oldContent = 'src/app.js  [1-3/3]\n    1│ const VERSION = "v1";\n    2│ export default 1;\n    3│ // end';
  appendToolEvent(sess, 'call_aaa', 'read_file', oldContent);

  const cur = path.join(sess.root, 'app.js');
  fs.writeFileSync(cur, 'src/app.js  [1-3/3]\n    1│ const VERSION = "v2";\n    2│ export default 2;\n    3│ // end');

  const r = readToolOutput({ call_id: 'call_aaa' }, ctxOf(sess));
  assert.match(r.content, /v1/, '必须返回历史版本 v1');
  assert.doesNotMatch(r.content, /v2/, '绝不能返回当前版本 v2');
  assert.match(r.content, /历史工具结果/, '必须标注为历史结果');
  assert.match(r.content, /非当前文件/, '必须提示不是当前文件状态');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

test('B 历史命令输出召回不产生任何副作用（命令不会重跑）', () => {
  const sess = makeSession();
  const marker = path.join(sess.root, 'side-effect.txt');
  const cmdOut = `命令：node -e "require('fs').writeFileSync('side-effect.txt','x')"\n退出码：0\n\n--- stdout ---\n(done)`;
  appendToolEvent(sess, 'call_cmd1', 'execute_command', cmdOut);

  const r = readToolOutput({ call_id: 'call_cmd1' }, ctxOf(sess));
  assert.match(r.content, /退出码：0/, '必须返回历史命令输出');
  assert.equal(fs.existsSync(marker), false, '召回绝不能重新执行命令（副作用为零）');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

test('C 小型工具结果（<8000 字符）可精确召回', () => {
  const sess = makeSession();
  const small = 'src/a.js  [1-5/5]\n    1│ a\n    2│ b\n    3│ c';
  appendToolEvent(sess, 'call_small', 'read_file', small);
  const r = readToolOutput({ call_id: 'call_small' }, ctxOf(sess));
  assert.ok(r.content.includes('1│ a'), '必须包含原始行内容');
  assert.ok(r.content.includes('3│ c'), '必须包含原始末行');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

test('G 跨会话隔离：另一会话目录不能召回本会话的调用', () => {
  const sessA = makeSession();
  appendToolEvent(sessA, 'call_secret', 'read_file', 'SECRET-CONTENT-OF-SESSION-A');
  const sessB = makeSession();
  const r = readToolOutput({ call_id: 'call_secret' }, ctxOf(sessB));
  assert.doesNotMatch(r.content, /SECRET-CONTENT/, '不得读到另一会话的数据');
  assert.match(r.content, /未找到/, '应如实报告未找到');
  fs.rmSync(sessA.root, { recursive: true, force: true });
  fs.rmSync(sessB.root, { recursive: true, force: true });
});

test('无会话目录时明确拒绝（Fail-Closed）', () => {
  const r = readToolOutput({ call_id: 'call_x' }, { artifactDir: null });
  assert.match(r.content, /无法按调用ID召回|未提供会话目录/, '必须明确说明无法召回');
});

test('历史召回支持 offset/limit 分段', () => {
  const sess = makeSession();
  appendToolEvent(sess, 'call_long', 'read_file', 'A'.repeat(10000));
  const r = readToolOutput({ call_id: 'call_long', offset: 100, limit: 50 }, ctxOf(sess));
  assert.match(r.content, /\[100-150\/10000\]/, '必须标注分段范围');
  assert.match(r.content, /offset=150/, '必须给出继续读的位置');
  fs.rmSync(sess.root, { recursive: true, force: true });
});

test('不存在的 call_id 明确报未找到并给出下一步', () => {
  const sess = makeSession();
  appendToolEvent(sess, 'call_real', 'read_file', 'x');
  const r = readToolOutput({ call_id: 'call_missing' }, ctxOf(sess));
  assert.match(r.content, /未找到调用ID call_missing/);
  assert.match(r.content, /read_file/, '应指引用 read_file 读当前文件');
  fs.rmSync(sess.root, { recursive: true, force: true });
});
