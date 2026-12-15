// Tests for unit.reviewer-budget-guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../core/task.mjs'), 'utf8');

test('G1: 首轮审核 revResult0 配置固定预算 budgetExtensions:0', () => {
  const m = src.match(/config:\s*\{\s*\.\.\.revConfig[\s\S]{0,200}?role:\s*'reviewer'[\s\S]{0,200}?\}/);
  assert.ok(m, '应找到首轮审核 config');
  assert.match(m[0], /budgetExtensions:\s*0/, '首轮审核必须 budgetExtensions:0');
});

test('G2: 裁决补全请求固定预算 budgetExtensions:0', () => {
  const m = src.match(/config:\s*\{\s*\.\.\.revConfig[\s\S]{0,200}?maxSteps:\s*3[\s\S]{0,200}?\}/);
  assert.ok(m, '应找到补全 config');
  assert.match(m[0], /budgetExtensions:\s*0/, '补全请求必须 budgetExtensions:0');
});

test('G3: recheck 复审固定预算 budgetExtensions:0（WO-075 补齐）', () => {
  const m = src.match(/config:\s*\{\s*\.\.\.revConfig[\s\S]{0,200}?mode:\s*'review-only'[\s\S]{0,200}?\}/);
  assert.ok(m, '应找到 recheck config');
  assert.match(m[0], /budgetExtensions:\s*0/, 'recheck 复审必须 budgetExtensions:0');
});
