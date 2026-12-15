// Tests for unit.subtask-memory-boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const taskSrcPath = path.resolve(__dirname, '../core/task.mjs');

test('A11: 子任务用全新 childSession（不继承父 session.messages）', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  assert.ok(/createSessionStore\(dataDir\)/.test(src), '子任务应新建独立 SessionStore');
  assert.ok(/childStore\.create\(/.test(src), '子任务应新建独立 Session（childSession）');
  const childCreate = src.match(/childStore\.create\(\{[\s\S]*?\}\)/)?.[0] ?? '';
  assert.ok(/workspace/.test(childCreate), '子会话应继承 workspace');
  assert.ok(/model/.test(childCreate), '子会话应继承 model 配置');
  assert.ok(!/messages\s*:/.test(childCreate), '子会话创建参数不应含 messages（不继承父历史）');
});

test('A12: childConfig 不含 dataDir（子任务不触发长期记忆归档/召回）', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  const m = src.match(/const childConfig\s*=\s*\{[\s\S]*?\n\s*\};/);
  assert.ok(m, '应能找到 childConfig 定义');
  const childConfigSrc = m[0];
  assert.ok(!/dataDir/.test(childConfigSrc), 'childConfig 不应含 dataDir（子任务不写长期记忆、不主动召回）');
  assert.ok(/commandPolicy/.test(childConfigSrc), 'childConfig 应继承 commandPolicy（权限边界）');
  assert.ok(/workspace/.test(childConfigSrc), 'childConfig 应继承 workspace');
  assert.ok(/contextWindow/.test(childConfigSrc), 'childConfig 应继承 contextWindow');
});

test('A11/A12 对照：主任务（CLI/GUI）传 dataDir，子任务（task.mjs）不传 → 记忆触发不对称是设计', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  const m = src.match(/const childConfig\s*=\s*\{[\s\S]*?\n\s*\};/);
  assert.ok(!/dataDir/.test(m[0]), '子任务 childConfig 不含 dataDir');
  const cliMain = fs.readFileSync(path.resolve(__dirname, '../cli/main.mjs'), 'utf8');
  assert.ok(/dataDir:\s*cfg\.dataDir/.test(cliMain), 'CLI 主任务 config 应传 dataDir（对照：主任务记忆生效）');
  const guiServer = fs.readFileSync(path.resolve(__dirname, '../gui/server.mjs'), 'utf8');
  assert.ok(/dataDir:\s*DATA_DIR/.test(guiServer), 'GUI 主任务 config 应传 dataDir（对照：主任务记忆生效）');
});

test('A12: 子任务只回传"结果摘要 + 文件引用"，不回传完整执行历史（不污染父上下文）', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  assert.ok(/子任务汇报/.test(src), '回传应含子任务汇报段');
  assert.ok(/resultText/.test(src), '回传应基于子任务 result 摘要');
  assert.ok(/feather log/.test(src), '回传应给出子会话 id 供回看（引用而非内嵌全历史）');
  const reportBlock = src.slice(src.indexOf('const report'), src.indexOf('registry.register'));
  assert.ok(!/childSession\.messages/.test(reportBlock), '回传报告不应内嵌子任务完整 messages（避免污染父上下文）');
});

test('A11: 子任务 goal 只含"最小必要信息"（goal+constraints+context），不含父对话', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  assert.ok(/const childGoalParts\s*=\s*\[goal\]/.test(src), '子任务 goal 以 goal 开头');
  assert.ok(/childGoalParts\.push\(`必须遵守的约束：\$\{constraints\}`\)/.test(src), '可选 constraints 并入子任务 goal');
  assert.ok(/childGoalParts\.push\(`相关背景（仅供参考，不要照搬）：\$\{hint\}`\)/.test(src), '可选 context(hint) 并入子任务 goal');
  const handlerBlock = src.slice(src.indexOf('const handler'), src.indexOf('registry.register'));
  const codeOnly = handlerBlock.split('\n').filter((l) => !/^\s*\/\
  assert.ok(!/session\.messages/.test(codeOnly), '子任务 handler 可执行代码不应引用父 session.messages（不继承父对话）');
});
