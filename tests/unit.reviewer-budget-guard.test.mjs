/**
 * 【做什么】NRF-WO-075 P03：守护"三处 Reviewer runTask 调用统一固定预算"契约。
 * 【为什么存在】WO-070 确立 Reviewer 固定预算（budgetExtensions:0），WO-073 补齐首轮/补全，
 * WO-075 补齐 recheck。三处必须一致，任何一处遗漏都会回落 loop.mjs 默认 2 → 动态扩展
 * 12→24→48，绕过 Fail-Closed。本守卫用源码结构断言防止未来改动回退该算法结构。
 * 【如何验证】读取 core/task.mjs，定位三处 Reviewer 调用的 config，断言均含 budgetExtensions:0。
 *   行为层由 unit.dual-agent-budget.test.mjs(B01/B02/B03) 在 loop 层验证固定预算生效。
 * 【与谁关联】core/task.mjs::runDualAgent（revResult0/补全/recheck）、core/loop.mjs 动态预算。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../core/task.mjs'), 'utf8');

test('G1: 首轮审核 revResult0 配置固定预算 budgetExtensions:0', () => {
  // 首轮：config 里有 role:'reviewer' 且 maxSteps: revConfig.maxSteps
  const m = src.match(/config:\s*\{\s*\.\.\.revConfig[\s\S]{0,200}?role:\s*'reviewer'[\s\S]{0,200}?\}/);
  assert.ok(m, '应找到首轮审核 config');
  assert.match(m[0], /budgetExtensions:\s*0/, '首轮审核必须 budgetExtensions:0');
});

test('G2: 裁决补全请求固定预算 budgetExtensions:0', () => {
  // 补全：maxSteps: 3 + budgetExtensions:0
  const m = src.match(/config:\s*\{\s*\.\.\.revConfig[\s\S]{0,200}?maxSteps:\s*3[\s\S]{0,200}?\}/);
  assert.ok(m, '应找到补全 config');
  assert.match(m[0], /budgetExtensions:\s*0/, '补全请求必须 budgetExtensions:0');
});

test('G3: recheck 复审固定预算 budgetExtensions:0（WO-075 补齐）', () => {
  // recheck：mode:'review-only' + role:'reviewer'
  const m = src.match(/config:\s*\{\s*\.\.\.revConfig[\s\S]{0,200}?mode:\s*'review-only'[\s\S]{0,200}?\}/);
  assert.ok(m, '应找到 recheck config');
  assert.match(m[0], /budgetExtensions:\s*0/, 'recheck 复审必须 budgetExtensions:0');
});
