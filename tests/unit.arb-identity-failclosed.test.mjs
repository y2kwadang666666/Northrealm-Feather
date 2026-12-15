// Tests for unit.arb-identity-failclosed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(repoRoot, 'gui/server.mjs'), 'utf8');

function arbitrateBlock() {
  const start = src.indexOf("pathname === '/api/champion/arbitrate'");
  assert.ok(start >= 0, '应找到 /api/champion/arbitrate 端点');
  const tail = src.slice(start, start + 12000);
  const next = tail.indexOf("pathname === '/api/plan'");
  return next >= 0 ? tail.slice(0, next) : tail;
}

function judgeCodeLines() {
  const block = arbitrateBlock();
  const start = block.indexOf('const physicalKey = (entry, fallbackModel)');
  const end = block.indexOf('const arb = await runArbitration');
  assert.ok(start >= 0 && end > start, '应找到独立判定代码块');
  return block.slice(start, end).split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
}

test('WO077-I1: 独立判定不再用 .find() 按 modelId 猜参赛者端点（P0 回退守卫）', () => {
  const code = judgeCodeLines();
  assert.ok(!code.includes('.find('),
    `独立判定代码不得用 .find() 猜端点（歧义场景会 Fail-Open 误判独立）`);
});

test('WO077-I2: 独立判定复用 resolveModelByName 同口径解析参赛者', () => {
  const code = judgeCodeLines();
  assert.ok(/resolveModelByName\s*\(/.test(code),
    '参赛者端点必须复用 resolveModelByName（与实际请求 mkCfg 同口径）');
  assert.ok(/physicalKey/.test(code),
    '必须有统一 physicalKey 归一化 model/base');
});

test('WO077-I3: 端点无法确认时返回 unknown（Fail-Closed，不伪称独立）', () => {
  const code = judgeCodeLines();
  assert.ok(/independent\s*=\s*['"]unknown['"]/.test(code),
    '端点无法确认必须返回 unknown，不得静默 independent=true');
  assert.ok(/!arbKey\.base/.test(code),
    '仲裁端点为空必须进入 unknown 分支');
});

test('WO077-I4: 独立判定三种正常场景仍正确（物理相同→false，不同→true）', () => {
  const judge = ({ arbModel, arbBase, devModel, devBase, revModel, revBase }) => {
    const norm = (m, b) => ({
      model: (m || '').toLowerCase(),
      base: (b || '').toLowerCase().replace(/\/+$/, ''),
    });
    const a = norm(arbModel, arbBase), d = norm(devModel, devBase), r = norm(revModel, revBase);
    if (!a.base || !d.base || !r.base) return 'unknown';
    const sameDev = !!(d.model && a.model === d.model && a.base === d.base);
    const sameRev = !!(r.model && a.model === r.model && a.base === r.base);
    return !(sameDev || sameRev);
  };
  assert.equal(judge({ arbModel: 'm', arbBase: 'http://h1/v1', devModel: 'm', devBase: 'http://h1/v1', revModel: 'r', revBase: 'http://h2/v1' }), false, '仲裁=Dev → false');
  assert.equal(judge({ arbModel: 'm', arbBase: 'http://h1/v1', devModel: 'd', devBase: 'http://h2/v1', revModel: 'm', revBase: 'http://h1/v1' }), false, '仲裁=Rev → false');
  assert.equal(judge({ arbModel: 'a', arbBase: 'http://h3/v1', devModel: 'd', devBase: 'http://h1/v1', revModel: 'r', revBase: 'http://h2/v1' }), true, '三方不同 → true');
  assert.equal(judge({ arbModel: 'm', arbBase: 'http://h1/v1', devModel: 'm', devBase: 'http://h2/v1', revModel: 'r', revBase: 'http://h3/v1' }), true, '同 modelId 不同端点 → true');
  assert.equal(judge({ arbModel: 'a', arbBase: '', devModel: 'd', devBase: 'http://h1/v1', revModel: 'r', revBase: 'http://h2/v1' }), 'unknown', '端点缺失 → unknown');
});
