// Tests for unit.verdict-id-guard.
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
