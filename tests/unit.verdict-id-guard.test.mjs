/**
 * 【做什么】NRF-WO-075 P02：守护竞争裁决 verdictId 的确定性幂等契约。
 * 【为什么存在】verdictId 曾由 Date.now() 生成，双击同一裁决按钮产生不同 ID 绕过服务端幂等，
 * 造成同一结果重复结算（真实复现 1000/1000→998/1002）。修复为 (比赛+kind+reason) 派生确定性 ID。
 * 本守卫防止未来改动回退到时间戳/随机数生成方式。
 * 【如何验证】读取 gui/public/static/app.js，断言 submitChampVerdict 中 verdictId 不含 Date.now()
 * 且使用确定性派生；并在 node 内复现同一哈希函数验证重复点击同 ID、不同决定不同 ID。
 * 【与谁关联】gui/public/static/app.js::submitChampVerdict、core/competition.mjs::applyVerdict 幂等。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../gui/public/static/app.js'), 'utf8');

test('V1: submitChampVerdict 的 verdictId 不再用 Date.now()，改用确定性派生', () => {
  const start = src.indexOf('async function submitChampVerdict');
  assert.ok(start >= 0, '应找到 submitChampVerdict');
  const body = src.slice(start, start + 1200);
  const line = body.split('\n').find((l) => l.includes('verdictId:'));
  assert.ok(line, '应找到 verdictId 赋值');
  assert.ok(!line.includes('Date.now()'), `verdictId 不得用 Date.now()（重复点击会绕过幂等）：${line.trim()}`);
  assert.ok(/stableHash|verdictId:\s*o\.corrects\s*\?\s*undefined\s*:\s*['"]v/.test(body),
    'verdictId 应为确定性派生（stableHash/v1 前缀），更正仍走 undefined 独立路径');
});

test('V2: 哈希函数确定性——重复决定同 ID，不同比赛/类型不同 ID', () => {
  const stableHash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
  const mk = (cid, kind, reason) => 'v1:' + kind + ':' + stableHash(cid + '|' + reason);
  const r = 'rev-found-defect (user decision)';
  assert.equal(mk('comp-1', 'rev-found-defect', r), mk('comp-1', 'rev-found-defect', r), '重复点击同决定 → 同 ID');
  assert.notEqual(mk('comp-1', 'rev-found-defect', r), mk('comp-1', 'dev-delivered-clean', r), '不同裁决类型 → 不同 ID');
  assert.notEqual(mk('comp-1', 'rev-found-defect', r), mk('comp-2', 'rev-found-defect', r), '不同比赛 → 不同 ID');
});
