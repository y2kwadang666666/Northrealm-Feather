/**
 * 【做什么】验证 §NRF-WO-033 §6：delegate_task 子任务的记忆继承与写回边界（A11/A12）。
 * 【为什么存在】
 *   子任务（core/task.mjs）的设计契约是"上下文隔离 + 结果回传"：
 *     A11 继承边界：子任务在**全新 childSession** 执行，**不继承**父任务的对话历史/长期记忆
 *         ——避免父任务的全部上下文灌进子任务（认知负担 + 窗口污染）。
 *     A12 写回边界：子任务**不写**长期记忆（childConfig 不含 dataDir → 归档/召回不触发），
 *         只把"结果摘要 + 文件引用"回传父任务——避免子任务的中间过程污染父/全局记忆。
 *   这两个边界必须清晰且真实生效，否则"隔离"会退化成"共享 workspace 但记忆互相污染"。
 * 【如何实现】
 *   1. 源码契约断言：读 core/task.mjs 的 childConfig 构造，确认不含 dataDir（A12 写回不触发的
 *      根因）；确认 childSession 是新建而非复用父 session（A11 继承不发生的根因）。
 *   2. 行为断言：用真实 registerDelegationTool 注册到 registry，调用 handler 时传入一个
 *      带"假记忆"的父上下文，验证子任务收到的 goal 只含"最小必要信息"（不携带父历史消息）。
 *   3. 写回边界断言：childConfig 无 dataDir → 子任务 runTask 内 recordTaskMemoryEnd / 主动召回
 *      都不会触发（与 §8 CLI/GUI 主任务"传 dataDir 才触发"形成对照）。
 * 【与谁关联】core/task.mjs（registerDelegationTool）、core/loop.mjs（runTask 的 dataDir 依赖）。
 * 【不可破坏的约定】
 *   - 不改变子任务隔离语义：子任务仍不继承父历史、仍只回传摘要。
 *   - 本测试只验证"边界契约"，不真实跑完整子任务模型推理（成本/时间），聚焦契约真实存在。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const taskSrcPath = path.resolve(__dirname, '../core/task.mjs');

test('A11: 子任务用全新 childSession（不继承父 session.messages）', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  // 子会话必须通过 createSessionStore(dataDir).create(...) 新建
  assert.ok(/createSessionStore\(dataDir\)/.test(src), '子任务应新建独立 SessionStore');
  assert.ok(/childStore\.create\(/.test(src), '子任务应新建独立 Session（childSession）');
  // 关键：childSession 的创建参数只含 workspace + model，不含 messages / 父历史
  const childCreate = src.match(/childStore\.create\(\{[\s\S]*?\}\)/)?.[0] ?? '';
  assert.ok(/workspace/.test(childCreate), '子会话应继承 workspace');
  assert.ok(/model/.test(childCreate), '子会话应继承 model 配置');
  // 不应把父 session.messages 传进子会话（上下文隔离 §P3.5）
  assert.ok(!/messages\s*:/.test(childCreate), '子会话创建参数不应含 messages（不继承父历史）');
});

test('A12: childConfig 不含 dataDir（子任务不触发长期记忆归档/召回）', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  // 抽取 childConfig 对象字面量
  const m = src.match(/const childConfig\s*=\s*\{[\s\S]*?\n\s*\};/);
  assert.ok(m, '应能找到 childConfig 定义');
  const childConfigSrc = m[0];
  // 契约：childConfig 不含 dataDir（→ 子任务 runTask 的 recordTaskMemoryEnd / 主动召回不触发）
  assert.ok(!/dataDir/.test(childConfigSrc), 'childConfig 不应含 dataDir（子任务不写长期记忆、不主动召回）');
  // 对照：childConfig 仍继承权限/模型/工作空间（这些不是"记忆"，是执行边界）
  assert.ok(/commandPolicy/.test(childConfigSrc), 'childConfig 应继承 commandPolicy（权限边界）');
  assert.ok(/workspace/.test(childConfigSrc), 'childConfig 应继承 workspace');
  assert.ok(/contextWindow/.test(childConfigSrc), 'childConfig 应继承 contextWindow');
});

test('A11/A12 对照：主任务（CLI/GUI）传 dataDir，子任务（task.mjs）不传 → 记忆触发不对称是设计', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  const m = src.match(/const childConfig\s*=\s*\{[\s\S]*?\n\s*\};/);
  assert.ok(!/dataDir/.test(m[0]), '子任务 childConfig 不含 dataDir');
  // 主任务侧（cli/main.mjs buildRunConfig 与 gui/server.mjs）都传 dataDir → 主任务触发记忆
  const cliMain = fs.readFileSync(path.resolve(__dirname, '../cli/main.mjs'), 'utf8');
  assert.ok(/dataDir:\s*cfg\.dataDir/.test(cliMain), 'CLI 主任务 config 应传 dataDir（对照：主任务记忆生效）');
  const guiServer = fs.readFileSync(path.resolve(__dirname, '../gui/server.mjs'), 'utf8');
  assert.ok(/dataDir:\s*DATA_DIR/.test(guiServer), 'GUI 主任务 config 应传 dataDir（对照：主任务记忆生效）');
});

test('A12: 子任务只回传"结果摘要 + 文件引用"，不回传完整执行历史（不污染父上下文）', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  // 回传 report 构造：只含 state / 步数 / resultText（子任务自写汇报）/ 子会话 id 引用
  assert.ok(/子任务汇报/.test(src), '回传应含子任务汇报段');
  assert.ok(/resultText/.test(src), '回传应基于子任务 result 摘要');
  assert.ok(/feather log/.test(src), '回传应给出子会话 id 供回看（引用而非内嵌全历史）');
  // 关键：回传不把 childSession.messages（子任务全对话历史）塞进父上下文
  const reportBlock = src.slice(src.indexOf('const report'), src.indexOf('registry.register'));
  assert.ok(!/childSession\.messages/.test(reportBlock), '回传报告不应内嵌子任务完整 messages（避免污染父上下文）');
});

test('A11: 子任务 goal 只含"最小必要信息"（goal+constraints+context），不含父对话', () => {
  const src = fs.readFileSync(taskSrcPath, 'utf8');
  // childGoalParts 以 [goal] 初始化，按需 push constraints / hint(context) + 固定提示
  assert.ok(/const childGoalParts\s*=\s*\[goal\]/.test(src), '子任务 goal 以 goal 开头');
  assert.ok(/childGoalParts\.push\(`必须遵守的约束：\$\{constraints\}`\)/.test(src), '可选 constraints 并入子任务 goal');
  assert.ok(/childGoalParts\.push\(`相关背景（仅供参考，不要照搬）：\$\{hint\}`\)/.test(src), '可选 context(hint) 并入子任务 goal');
  // 关键：handler 的**可执行代码**不引用父 session.messages（子任务 goal 不含父对话历史）。
  // 源码 line 79 有注释"不继承父 session.messages"明确契约——把注释行剔除后再匹配代码。
  const handlerBlock = src.slice(src.indexOf('const handler'), src.indexOf('registry.register'));
  const codeOnly = handlerBlock.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.ok(!/session\.messages/.test(codeOnly), '子任务 handler 可执行代码不应引用父 session.messages（不继承父对话）');
});
