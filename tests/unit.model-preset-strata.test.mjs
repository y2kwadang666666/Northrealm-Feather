/**
 * 【做什么】NRF-WO-080 守卫：模型预设填充 ID 正确 + Strata 预设模板完整。
 * 【为什么存在】用户报障「配置模型时 Strata 支持还没有」，排查发现：
 *   ① 预设按钮填充代码引用不存在的 #me-* ID（实际控件是 #model-edit-*）→ 所有预设静默失效；
 *   ② MODEL_PRESETS/预设按钮/多语言词条均无 Strata 模板（provider 下拉已有 strata）。
 * 本守卫防止回退到错误 ID 或丢失 Strata 模板。
 * 【与谁关联】gui/public/static/app.js(MODEL_PRESETS/initModelPresets/i18n)、gui/public/index.html(#model-presets)。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = fs.readFileSync(path.join(repoRoot, 'gui/public/static/app.js'), 'utf8');
const html = fs.readFileSync(path.join(repoRoot, 'gui/public/index.html'), 'utf8');

test('S1: 预设填充使用真实控件 ID（#model-edit-*），不再引用不存在的 #me-*', () => {
  const start = appSrc.indexOf('function initModelPresets()');
  assert.ok(start >= 0, '应找到 initModelPresets');
  const end = appSrc.indexOf('\n}', start);
  const fn = appSrc.slice(start, end);
  assert.ok(fn.includes('#model-edit-name'), '应引用 #model-edit-name');
  assert.ok(fn.includes('#model-edit-base'), '应引用 #model-edit-base');
  assert.ok(fn.includes('#model-edit-modelid'), '应引用 #model-edit-modelid');
  assert.ok(fn.includes('#model-edit-key'), '应引用 #model-edit-key');
  assert.ok(fn.includes('#model-edit-provider'), '应支持设置 provider');
  assert.ok(!fn.includes("'#me-name'") && !fn.includes("'#me-base'"),
    '不得引用 html 中不存在的 #me-name/#me-base（会静默失效）');
});

test('S2: Strata 预设模板存在且带 provider=strata', () => {
  const m = appSrc.match(/strata:\s*\{[^}]*\}/);
  assert.ok(m, 'MODEL_PRESETS 应包含 strata 条目');
  assert.ok(/provider:\s*'strata'/.test(m[0]), 'strata 预设应设置 provider=strata');
  assert.ok(/baseURL:\s*'http:\/\/127\.0\.0\.1:8080\/v1'/.test(m[0]), 'strata 预设默认指向本机 8080');
  assert.ok(/presetStrata/.test(m[0]) && /hintStrata/.test(m[0]), '应使用 i18n key');
});

test('S3: index.html 预设按钮包含 strata，且模型编辑控件 ID 与 app.js 引用一致', () => {
  assert.ok(html.includes('data-preset="strata"'), 'index.html 应有 Strata 预设按钮');
  // 预设填充涉及的控件必须真实存在
  for (const id of ['model-edit-name', 'model-edit-base', 'model-edit-modelid', 'model-edit-key', 'model-edit-provider']) {
    assert.ok(html.includes(`id="${id}"`), `index.html 应存在 #${id}`);
  }
});

test('S4: 中英文 i18n 均含 Strata 预设词条', () => {
  const keys = appSrc.match(/presetStrata:/g) || [];
  assert.ok(keys.length >= 2, `中英文应各有 presetStrata（找到 ${keys.length}）`);
  const hints = appSrc.match(/hintStrata:/g) || [];
  assert.ok(hints.length >= 2, `中英文应各有 hintStrata（找到 ${hints.length}）`);
});
