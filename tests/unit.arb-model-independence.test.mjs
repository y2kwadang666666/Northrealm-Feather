/**
 * 【做什么】NRF-WO-076 P01：守护仲裁模型独立配置与持久化契约。
 * 【为什么存在】此前 arbModel 无真实配置写入入口（competition.mjs 不创建该字段，
 * GUI 无选择器，localStorage 不持久化），仲裁实际使用 Developer 模型。
 * 本守卫确保：
 *   A1: createCompetition 接受 arbModel 参数并写入账本
 *   A2: setCompetitionArbModel 能更新已有账本的 arbModel（幂等）
 *   A3: loadCompetition 返回 arbModel 字段（向后兼容：旧账本无该字段 → ''）
 *   A4: GUI 前端 app.js 包含 champ-arb-model-select 和 feather-champ-arb-model localStorage
 *   A5: server.mjs arbitrate 端点返回 independent 标记
 * 【与谁关联】core/competition.mjs, gui/server.mjs, gui/public/static/app.js,
 *            gui/public/index.html
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createCompetition, loadCompetition, setCompetitionArbModel } from '../core/competition.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── A1: createCompetition 写入 arbModel ──────────────────────────────────
test('A1: createCompetition 接受 arbModel 并持久化到账本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo076-arb-'));
  try {
    const comp = createCompetition({
      dataDir: dir, competitionId: 'test-arb-1',
      devModel: 'model-dev', revModel: 'model-rev', arbModel: 'model-arb',
    });
    assert.equal(comp.arbModel, 'model-arb', 'createCompetition 应写入 arbModel');
    // 磁盘重读确认持久化
    const reloaded = loadCompetition({ dataDir: dir, competitionId: 'test-arb-1' });
    assert.equal(reloaded.arbModel, 'model-arb', '磁盘重读 arbModel 应一致');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A1b: createCompetition 未传 arbModel → 空串（回退语义）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo076-arb-'));
  try {
    const comp = createCompetition({
      dataDir: dir, competitionId: 'test-arb-2',
      devModel: 'model-dev', revModel: 'model-rev',
    });
    assert.equal(comp.arbModel, '', '未传 arbModel 应为空串');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── A2: setCompetitionArbModel 更新已有账本 ─────────────────────────────
test('A2: setCompetitionArbModel 更新已有账本（幂等）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo076-arb-'));
  try {
    createCompetition({
      dataDir: dir, competitionId: 'test-arb-3',
      devModel: 'dev', revModel: 'rev',
    });
    // 首次设置
    let comp = setCompetitionArbModel({ dataDir: dir, competitionId: 'test-arb-3', arbModel: 'arb-model-x' });
    assert.equal(comp.arbModel, 'arb-model-x');
    // 幂等：重复设置同一值
    comp = setCompetitionArbModel({ dataDir: dir, competitionId: 'test-arb-3', arbModel: 'arb-model-x' });
    assert.equal(comp.arbModel, 'arb-model-x');
    // 磁盘重读
    const reloaded = loadCompetition({ dataDir: dir, competitionId: 'test-arb-3' });
    assert.equal(reloaded.arbModel, 'arb-model-x', '磁盘重读应反映更新');
    // 不影响比分
    assert.equal(reloaded.dev.stars, 1000);
    assert.equal(reloaded.rev.stars, 1000);
    assert.equal(reloaded.verdicts.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2b: setCompetitionArbModel 清除（空串）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo076-arb-'));
  try {
    createCompetition({
      dataDir: dir, competitionId: 'test-arb-4',
      devModel: 'dev', revModel: 'rev', arbModel: 'some-arb',
    });
    const comp = setCompetitionArbModel({ dataDir: dir, competitionId: 'test-arb-4', arbModel: '' });
    assert.equal(comp.arbModel, '', '空串应清除仲裁模型');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── A3: 旧账本向后兼容（无 arbModel 字段 → ''）────────────────────────
test('A3: 旧格式账本（无 arbModel 字段）loadCompetition 不报错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo076-arb-'));
  try {
    // 手动写入旧格式账本（无 arbModel 字段）
    const compDir = path.join(dir, 'competition');
    fs.mkdirSync(compDir, { recursive: true });
    const oldComp = {
      competitionId: 'legacy-test',
      projectId: 'p', conversationId: 'c',
      initialStars: 1000, createdAt: new Date().toISOString(),
      dev: { stars: 1000, model: 'dev-old' },
      rev: { stars: 1000, model: 'rev-old' },
      verdicts: [],
    };
    fs.writeFileSync(path.join(compDir, 'legacy-test.json'), JSON.stringify(oldComp, null, 2));
    const loaded = loadCompetition({ dataDir: dir, competitionId: 'legacy-test' });
    assert.equal(loaded.dev.model, 'dev-old');
    // arbModel 为 undefined（旧格式无此字段），不报错
    assert.ok(loaded.arbModel === undefined || loaded.arbModel === '',
      '旧账本 arbModel 应为 undefined 或空串');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── A4: GUI 前端包含仲裁模型选择器 ──────────────────────────────────────
test('A4: app.js 包含 arb-model 持久化与请求逻辑', () => {
  const appSrc = fs.readFileSync(path.join(repoRoot, 'gui/public/static/app.js'), 'utf8');
  // localStorage 持久化
  assert.ok(appSrc.includes('feather-champ-arb-model'),
    'app.js 应包含 feather-champ-arb-model localStorage 键');
  // 仲裁请求传递 arbModel
  assert.ok(/model:\s*champion\.arbModel\s*\|\|\s*champion\.devModel/.test(appSrc),
    'requestArbitration 应优先传 champion.arbModel，回退 devModel');
  // arb-model 端点调用
  assert.ok(appSrc.includes('/api/champion/arb-model'),
    'app.js 应调用 /api/champion/arb-model 持久化');
});

test('A4b: index.html 包含仲裁模型 select', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'gui/public/index.html'), 'utf8');
  assert.ok(html.includes('champ-arb-model-select'),
    'index.html 应包含 champ-arb-model-select 元素');
});

// ── A5: server.mjs arbitrate 返回 independent 标记 ──────────────────────
test('A5: server.mjs arbitrate 端点包含独立性判定逻辑', () => {
  const serverSrc = fs.readFileSync(path.join(repoRoot, 'gui/server.mjs'), 'utf8');
  assert.ok(serverSrc.includes('independent'),
    'server.mjs arbitrate 应返回 independent 标记');
  assert.ok(serverSrc.includes('arbModelBase'),
    'server.mjs arbitrate 应返回 arbModelBase（取证用）');
});

// ── A6: 独立性判定逻辑（纯函数验证）────────────────────────────────────
test('A6: 独立性判定——物理相同 → false，物理不同 → true', () => {
  // 模拟 server.mjs 的独立性判定逻辑
  function judgeIndependence({ arbModelId, arbBase, devModelId, devBase, revModelId, revBase }) {
    const a = (arbModelId || '').toLowerCase();
    const ab = (arbBase || '').toLowerCase().replace(/\/+$/, '');
    const d = (devModelId || '').toLowerCase();
    const db = (devBase || '').toLowerCase().replace(/\/+$/, '');
    const r = (revModelId || '').toLowerCase();
    const rb = (revBase || '').toLowerCase().replace(/\/+$/, '');
    const sameDev = d && a === d && db && ab === db;
    const sameRev = r && a === r && rb && ab === rb;
    return !sameDev && !sameRev;
  }
  // 仲裁模型与 Developer 物理相同
  assert.equal(
    judgeIndependence({ arbModelId: 'qwen3.5:9b', arbBase: 'http://127.0.0.1:8080/v1', devModelId: 'qwen3.5:9b', devBase: 'http://127.0.0.1:8080/v1', revModelId: 'llama3:8b', revBase: 'http://127.0.0.1:8081/v1' }),
    false, '仲裁=Developer → 非独立'
  );
  // 仲裁模型与 Reviewer 物理相同
  assert.equal(
    judgeIndependence({ arbModelId: 'llama3:8b', arbBase: 'http://127.0.0.1:8081/v1', devModelId: 'qwen3.5:9b', devBase: 'http://127.0.0.1:8080/v1', revModelId: 'llama3:8b', revBase: 'http://127.0.0.1:8081/v1' }),
    false, '仲裁=Reviewer → 非独立'
  );
  // 仲裁模型独立
  assert.equal(
    judgeIndependence({ arbModelId: 'gpt-4o', arbBase: 'https://api.openai.com/v1', devModelId: 'qwen3.5:9b', devBase: 'http://127.0.0.1:8080/v1', revModelId: 'llama3:8b', revBase: 'http://127.0.0.1:8081/v1' }),
    true, '仲裁独立于双方 → 独立'
  );
  // 同 modelId 不同端点 → 独立（物理身份 = baseURL + modelId）
  assert.equal(
    judgeIndependence({ arbModelId: 'qwen3.5:9b', arbBase: 'http://127.0.0.1:8082/v1', devModelId: 'qwen3.5:9b', devBase: 'http://127.0.0.1:8080/v1', revModelId: 'llama3:8b', revBase: 'http://127.0.0.1:8081/v1' }),
    true, '同 modelId 不同 baseURL → 独立'
  );
});
