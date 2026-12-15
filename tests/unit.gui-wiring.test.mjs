/**
 * NRF-WO-071 GUI 前端接线完整性 —— 静态确定性测试
 *
 * 【做什么】验证 WO-071 补齐的 GUI 入口在前端真实接线（不是只存在于后端）：
 *   - C：自适应开关控件存在、发 adaptive:true、不传 devModel/revModel、监听 started、可视化决策；
 *   - H：恢复按钮控件存在且绑定 resumeTask、暂停发后端可识别的"暂停"指令；
 *   - D：竞争更正 flip 映射与后端 isValidCorrection 同口径（零星裁决不 flip 成转移）。
 * 【为什么存在】这些缺口此前是"后端实现但前端无消费者"，仅靠后端测试无法证明用户可见可用。
 *   静态接线断言是必要的护栏（真实浏览器验收另在 P06 手工执行）。
 * 【边界】只断言接线存在与关键参数正确，不测试 UI 渲染细节。
 * 【与谁关联】gui/public/index.html、gui/public/static/app.js、core/competition.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'gui', 'public', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'gui', 'public', 'static', 'app.js'), 'utf8');

test('W1: 自适应开关控件存在且绑定', () => {
  assert.match(html, /id="btn-adaptive"/, 'HTML 应有自适应开关按钮');
  assert.match(app, /btn-adaptive['"]?\)\s*\.?\s*addEventListener\(['"]click['"]\s*,\s*toggleAdaptive|addEventListener\(['"]click['"]\s*,\s*toggleAdaptive/, '应绑定 toggleAdaptive');
  assert.match(app, /function toggleAdaptive\(/, '应有 toggleAdaptive 处理函数');
  assert.match(app, /feather-adaptive-mode/, '应持久化自适应开关状态');
});

test('W2: 自适应请求带 adaptive:true 且不传 devModel/revModel（满足后端触发条件）', () => {
  assert.match(app, /adaptive:\s*true/, '请求体必须带 adaptive:true');
  const adaptiveFn = app.match(/async function runAdaptiveTask[\s\S]*?\n}/);
  assert.ok(adaptiveFn, '应有 runAdaptiveTask 函数');
  assert.ok(!/devModel\s*:/.test(adaptiveFn[0]), '自适应请求不得传 devModel（否则后端不触发自适应）');
  assert.ok(!/revModel\s*:/.test(adaptiveFn[0]), '自适应请求不得传 revModel');
  assert.match(app, /adaptiveState\.enabled\)\s*\{\s*return runAdaptiveTask/, '自适应开启时应分流到 runAdaptiveTask');
});

test('W3: started 事件被监听并可视化自适应决策', () => {
  assert.match(app, /ev === ['"]started['"]/, 'SSE 循环应监听 started 事件');
  assert.match(app, /renderAdaptiveDecision/, '应有决策可视化函数');
  assert.match(app, /adaptive-decision/, '应有决策徽标 DOM/CSS 标识');
  assert.match(app, /executorName/, '可视化应含执行模型');
  assert.match(app, /reasons/, '可视化应含选择原因');
});

test('W4: 恢复按钮控件存在且绑定 resumeTask；暂停发可识别指令', () => {
  assert.match(html, /id="btn-resume"/, 'HTML 应有恢复按钮');
  assert.match(app, /btnResume\.onclick\s*=\s*resumeTask/, '恢复按钮应绑定 resumeTask');
  assert.match(app, /message:\s*['"]暂停['"]/, '暂停应发后端可识别的"暂停"指令（非 __pause__）');
  assert.ok(!/message:\s*['"]__pause__['"]/.test(app), '暂停请求体不得再发 __pause__（后端不识别）');
});

test('W5: 竞争更正 flip 映射合法（零星裁决不 flip 成转移裁决）', () => {
  const m = app.match(/const CORRECTION_FLIP = \{([\s\S]*?)\};/);
  assert.ok(m, '应有 CORRECTION_FLIP 映射');
  const block = m[1];
  assert.match(block, /'rev-found-defect':\s*'rev-false-accusation'/, 'rev-found-defect 应 flip 为互逆裁决');
  assert.match(block, /'dev-delivered-clean':\s*'rev-found-defect'/, 'dev-delivered-clean 应 flip 为互逆裁决');
  // 关键：映射中不得出现把零星裁决 flip 成转移裁决
  assert.ok(!/'dispute'\s*:/.test(block), 'dispute 不应有 flip（零星裁决不转移）');
  assert.ok(!/'insufficient-evidence'\s*:/.test(block), 'insufficient-evidence 不应有 flip');
  assert.ok(!/'both-fault'\s*:/.test(block), 'both-fault 不应有 flip');
});
