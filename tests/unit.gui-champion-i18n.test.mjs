// Tests for unit.gui-champion-i18n.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = fs.readFileSync(path.join(ROOT, 'gui', 'public', 'index.html'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'gui', 'public', 'static', 'app.js'), 'utf8');

function loadI18N() {
  const anchor = 'const I18N = {';
  const start = APP.indexOf(anchor);
  assert.ok(start >= 0, '应能在 app.js 找到 I18N 定义');
  let i = APP.indexOf('{', start);
  const begin = i;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (; i < APP.length; i++) {
    const c = APP[i];
    const n = APP[i + 1];
    if (lineComment) { if (c === '\n') lineComment = false; continue; }
    if (blockComment) { if (c === '*' && n === '/') { blockComment = false; i++; } continue; }
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && n === '/') { lineComment = true; i++; continue; }
    if (c === '/' && n === '*') { blockComment = true; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  assert.ok(depth === 0, 'I18N 对象括号应闭合');
  const literal = APP.slice(begin, i + 1);
  return new Function('return (' + literal + ');')();
}

const I18N = loadI18N();

function championHtml() {
  const start = HTML.indexOf('最强AI（AI Champion）比赛状态条');
  const end = HTML.indexOf('');
  assert.ok(start > 0 && end > start, '应能找到冠军区 HTML 区间');
  return HTML.slice(start, end);
}

function visibleTexts(html) {
  return [...html.matchAll(/>([^<>]+)</g)]
    .map((m) => m[1].trim())
}

test('I18N-1: zh.champ 与 en.champ 词条键完全对齐，且中英文各自纯净', () => {
  const zh = I18N.zh?.champ;
  const en = I18N.en?.champ;
  assert.ok(zh && typeof zh === 'object', 'zh.champ 应存在');
  assert.ok(en && typeof en === 'object', 'en.champ 应存在');

  const keysOf = (o, prefix = '') => Object.entries(o).flatMap(([k, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return keysOf(v, prefix + k + '.');
    return [prefix + k];
  });
  const zhKeys = keysOf(zh).sort();
  const enKeys = keysOf(en).sort();
  assert.deepEqual(zhKeys, enKeys, 'zh.champ 与 en.champ 键必须完全一致');

  const zhValues = Object.values(zh).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : [v]))
    .filter((v) => typeof v === 'string');
  for (const v of zhValues) {
    assert.ok(!/\b(Developer|Reviewer|Arbiter|Champion)\b/i.test(v),
      `中文词条不应混入英文角色名：${v}`);
  }
  const enValues = Object.values(en).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : [v]))
    .filter((v) => typeof v === 'string');
  for (const v of enValues) {
    assert.ok(!/[\u4e00-\u9fff]/.test(v), `英文词条不应含中文字符：${v}`);
  }
  assert.ok(!/\b(Developer|Reviewer)\b/.test(I18N.zh.champRunning),
    'zh.champRunning 不应混入英文角色名');
  assert.ok(/\b(Developer|Reviewer)\b/.test(I18N.en.champRunning),
    'en.champRunning 保持英文角色名');
});

test('I18N-2: index.html 冠军区可见文本无英文角色名，静态节点均带 data-i18n', () => {
  const sec = championHtml();
  const texts = visibleTexts(sec);
  assert.ok(texts.length > 10, '冠军区应包含可见文本');
  for (const tx of texts) {
    assert.ok(!/\b(Developer|Reviewer|Arbiter|AI Champion)\b/i.test(tx),
      `中文界面可见文本不应含英文角色名：${tx}`);
  }
  for (const key of ['champ.barTitle', 'champ.modalTitle', 'champ.devModel', 'champ.revModel',
    'champ.arbModel', 'champ.verdictDev', 'champ.verdictRev', 'champ.arbitrate',
    'champ.histTitle', 'champ.arbBoxTitle', 'champ.arbAdopt', 'champ.arbIgnore']) {
    const k = key === 'champ.histTitle' ? 'champ.historyTitle' : key;
    assert.ok(sec.includes(`data-i18n="${k}"`), `冠军区应包含 data-i18n="${k}"`);
  }
  for (const id of ['champ-dev-model-select', 'champ-rev-model-select', 'champ-arb-model-select']) {
    assert.ok(sec.includes(`id="${id}"`), `应保留 #${id}`);
  }
});

test('I18N-3: 裁决按钮保留稳定 data-reason，切换语言不会改变幂等 verdictId', () => {
  const sec = championHtml();
  const expected = {
    'dev-delivered-clean': 'Developer 正确',
    'rev-found-defect': 'Reviewer 正确',
    'both-fault': '双方均有问题',
    'insufficient-evidence': '证据不足',
    'dispute': '暂不裁决',
  };
  for (const [kind, reason] of Object.entries(expected)) {
    const re = new RegExp(`data-verdict="${kind}"[^>]*data-reason="${reason}"`);
    assert.match(sec, re, `${kind} 按钮应有稳定 data-reason="${reason}"`);
  }
  assert.match(APP, /submitChampVerdict\(b\.dataset\.verdict,\s*\{\s*reason:\s*b\.dataset\.reason\s*\|\|\s*b\.textContent\.trim\(\)\s*\}\)/,
    '裁决按钮点击应以 data-reason 作为 reason（回退可见文本）');
  assert.ok(APP.includes("verdictId: o.corrects ? undefined : ('v1:' + kind + ':' + stableHash(champion.competitionId + '|' + reason0))"),
    'submitChampVerdict 确定性 verdictId 派生保持不变');
});

test('I18N-4: applyI18n 处理 data-i18n-title 并重渲染冠军区与仲裁面板', () => {
  const start = APP.indexOf('function applyI18n()');
  const end = APP.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start, '应能找到 applyI18n');
  const fn = APP.slice(start, end);
  assert.ok(fn.includes("data-i18n-title"), 'applyI18n 应翻译 [data-i18n-title]');
  assert.ok(fn.includes('renderChampionBar()'), '语言切换应重渲染比赛状态条');
  assert.ok(fn.includes('renderChampModal()'), '语言切换应重渲染裁决面板');
  assert.ok(fn.includes('renderArbitrationBody('), '语言切换应重渲染已展示的仲裁依据');
});

test('I18N-5: 动态仲裁文案本地化，错误码映射中文提示（不直接回显英文 message）', () => {
  const start = APP.indexOf('function arbitrationErrorText');
  const end = APP.indexOf('async function requestArbitration');
  assert.ok(start >= 0 && end > start, '应有仲裁正文渲染函数');
  const block = APP.slice(start, end);
  assert.ok(block.includes("d.error === 'need_material'") && block.includes("t('champ.errNeedMaterial')"),
    'need_material 应映射为本地化提示');
  assert.ok(block.includes("d.error === 'no_arbiter_model'") && block.includes("t('champ.errNoArbiterModel')"),
    'no_arbiter_model 应映射为本地化提示');
  assert.ok(block.includes("t('champ.arbVerdict')"), '仲裁 verdict 内部值应映射为本地化结论');
  assert.ok(block.includes("t('champ.nonIndependent')") && block.includes("t('champ.arbToken')"),
    '独立性警告与仲裁 Token 文案应走 I18N');
  const req = APP.slice(end, APP.indexOf('\n}\n', end));
  assert.ok(req.includes('renderArbitrationBody(d)'), 'requestArbitration 应通过渲染函数输出结果');
  assert.ok(I18N.zh.champ.errNeedMaterial.includes('执行一次最强AI 协作'),
    'need_material 中文提示应说明先执行一次最强AI 协作');
});
