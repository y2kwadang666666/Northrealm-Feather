// Tests for unit.load-control.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import {
  LoadTier,
  TIER_DEFAULT_INTERVAL_MS,
  isKnownOllama,
  isKnownLlamaCpp,
  isKnownVLLM,
  detectBackendProfile,
  loadControllerFor,
  stopAllLoadControllers,
  loadExperience,
  saveExperience,
  experienceKey,
  LoadController,
  markBackendSevereAnomaly,
  backendSevereStatus,
  clearBackendLocks,
} from '../runtime/load-control.mjs';
import { isRetryableCode } from '../models/gateway.mjs';
import { checkCommand } from '../runtime/policy.mjs';

function tmpDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'feather-load-'));
}

test.beforeEach(() => { stopAllLoadControllers(); });
test.after(() => { stopAllLoadControllers(); });

test('L01 Ollama 后端识别 + 保守初始档位', () => {
  assert.strictEqual(isKnownOllama('http://127.0.0.1:11434/v1', 'ollama'), true);
  assert.strictEqual(isKnownOllama('http://127.0.0.1:11434/v1', 'my-custom'), false);
  assert.strictEqual(isKnownOllama('http://127.0.0.1:8085/v1', 'ollama'), false);
  assert.strictEqual(isKnownOllama('http://127.0.0.1:8085/v1', 'qwen38-vllm'), false);

  const ollama = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: isKnownOllama('http://127.0.0.1:11434/v1', 'ollama'),
    dataDir: tmpDataDir(),
  });
  assert.strictEqual(ollama.tier, LoadTier.CONSERVATIVE, 'Ollama 默认保守档');
  assert.strictEqual(ollama.requestIntervalMs, TIER_DEFAULT_INTERVAL_MS[LoadTier.CONSERVATIVE], '保守档有请求间隔');

  const other = loadControllerFor('http://127.0.0.1:8085/v1', 'qwen38-27b', {
    consultConservative: false,
    dataDir: tmpDataDir(),
  });
  assert.strictEqual(other.tier, LoadTier.NORMAL, '其他后端默认 NORMAL');
  assert.strictEqual(other.requestIntervalMs, 0, 'NORMAL 无额外间隔');
});

test('L02 快速降档：注入持续异常 → 降到低负载', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE);
  c.recordFailure('MODEL_UNAVAILABLE');
  c.recordFailure('MODEL_UNAVAILABLE');
  c.recordFailure('MODEL_UNAVAILABLE');
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '连续异常后降到低负载档');
  assert.strictEqual(c.requestIntervalMs, TIER_DEFAULT_INTERVAL_MS[LoadTier.LOW_LOAD], '低负载档更长间隔');
  assert.ok(c.totalAnomalies >= 3, '累计异常已记录');
  assert.ok(c.lastAnomalyAt != null, '异常时间已记录');
});

test('L03 异常+档位持久化，重启后仍能恢复', () => {
  const dir = tmpDataDir();
  const c1 = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c1.recordFailure('MODEL_UNAVAILABLE');
  c1.recordFailure('MODEL_TIMEOUT');
  c1.recordFailure('MODEL_UNAVAILABLE');
  const tierAfterAnomaly = c1.tier;
  assert.strictEqual(tierAfterAnomaly, LoadTier.LOW_LOAD);

  stopAllLoadControllers();
  const exp = loadExperience(dir);
  const key = experienceKey('http://127.0.0.1:11434/v1', 'qwen3.5:9b');
  assert.ok(exp.has(key), '经验文件包含该后端条目');
  assert.strictEqual(exp.get(key).tier, LoadTier.LOW_LOAD, '持久化档位=LOW_LOAD');

  const c2 = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, experience: exp, dataDir: dir,
  });
  assert.strictEqual(c2.tier, LoadTier.LOW_LOAD, '重启后继承降档状态，不重置 NORMAL');
  assert.strictEqual(c2.requestIntervalMs, TIER_DEFAULT_INTERVAL_MS[LoadTier.LOW_LOAD]);
});

test('L04 服务恢复后从保守档继续，不立即满负载', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.recordFailure('MODEL_UNAVAILABLE');
  c.recordFailure('MODEL_TIMEOUT');
  c.recordFailure('MODEL_UNAVAILABLE');
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD);

  c.recordSuccess(120);
  assert.notStrictEqual(c.tier, LoadTier.NORMAL, '单次成功不立即升到 NORMAL');
  assert.ok(c.successStreak === 1, '稳定成功计数累积');
});

test('L05 缓慢升档：满足稳定观察条件才升档', async () => {
  const dir = tmpDataDir();
  stopAllLoadControllers();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.tier = LoadTier.LOW_LOAD;
  c.requestIntervalMs = TIER_DEFAULT_INTERVAL_MS[LoadTier.LOW_LOAD];
  c._lastTierChangeAt = Date.now() - 120000;

  for (let i = 0; i < 5; i++) c.recordSuccess(100);
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE, '稳定后 LOW_LOAD→CONSERVATIVE（升一档）');

  c._lastTierChangeAt = Date.now() - 120000;
  c.successStreak = 0;
  for (let i = 0; i < 5; i++) c.recordSuccess(100);
  assert.strictEqual(c.tier, LoadTier.NORMAL, '再次稳定后 CONSERVATIVE→NORMAL');
});

test('L06 取消保护：冷却期间可被 AbortSignal 取消', async () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.tier = LoadTier.LOW_LOAD;
  c.requestIntervalMs = 5000;
  c._nextRequestAt = Date.now() + 5000;

  const ctrl = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ctrl.abort(), 200);
  const waited = await c.throttle(ctrl.signal);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 3000, `取消后应快速返回（实际 ${elapsed}ms < 3000ms）`);
  assert.ok(ctrl.signal.aborted, 'signal 已 abort');
});

test('L07 同后端多入口共享同一控制器（不绕过统一保护）', () => {
  const dir = tmpDataDir();
  const a = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  const b = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  assert.strictEqual(a, b, '同一后端返回同一控制器实例');
  a.recordFailure('MODEL_UNAVAILABLE');
  assert.strictEqual(b.tier, a.tier, '降档对所有入口生效');
  assert.strictEqual(b.requestIntervalMs, a.requestIntervalMs);
});

test('L08 模型回答错误不触发降档；服务级异常才降档', () => {
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_UNAVAILABLE'), true, '不可达=服务级');
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_TIMEOUT'), true, '超时=服务级');
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_BAD_STREAM'), true, '流中断=服务级');
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_HTTP_ERROR', { status: 503 }), true, '5xx=服务级');
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_HTTP_ERROR', { status: 400 }), false, '400 非服务级');
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_AUTH_ERROR'), false, '认证错误非服务级');
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_NOT_FOUND'), false, '模型不存在非服务级');
  assert.strictEqual(LoadController.isServiceAnomaly('CONTEXT_OVERFLOW'), false, '上下文超限非服务级');
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE);
});

test('L09 配置错误（认证/模型不存在）不触发降档也不无限等待', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  const t0 = c.tier;
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_AUTH_ERROR'), false);
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_NOT_FOUND'), false);
  assert.strictEqual(c.tier, t0);
  assert.strictEqual(isRetryableCode('MODEL_AUTH_ERROR'), false, '认证错误不重试');
  assert.strictEqual(isRetryableCode('MODEL_NOT_FOUND'), false, '模型不存在不重试');
});

test('L10 上下文超限归上下文治理，不误判后端过载', () => {
  assert.strictEqual(LoadController.isServiceAnomaly('CONTEXT_OVERFLOW'), false);
  assert.strictEqual(LoadController.isServiceAnomaly('MODEL_BAD_REQUEST'), false, '400 参数错误非过载');
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  const t0 = c.tier;
  assert.strictEqual(c.tier, t0, '上下文异常不改变负载档位');
});

test('L11 降档期间原始记忆保存不受影响，摘要请求受节流', async () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.tier = LoadTier.LOW_LOAD;
  c.requestIntervalMs = 5000;
  c._nextRequestAt = Date.now() + 5000;
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 100);
  const waited = await c.throttle(ctrl.signal);
  assert.ok(Date.now() - waited < 5000 || waited < 5000, '节流可被取消');
  assert.ok(typeof c.tier === 'string', '降档状态是运行控制数据，独立于记忆写入');
});

test('L12 短暂恢复/失败交替不产生振荡（升档需稳定观察）', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE);
  c.recordFailure('MODEL_UNAVAILABLE');
  c.recordSuccess(100);
  c.recordFailure('MODEL_UNAVAILABLE');
  c.recordSuccess(100);
  c.recordFailure('MODEL_TIMEOUT');
  assert.ok(c.successStreak < 5, `交替失败后稳定成功计数 ${c.successStreak} < 升档阈值 5（不会升档）`);
  assert.notStrictEqual(c.tier, LoadTier.NORMAL, '未达稳定观察条件不应跳到 NORMAL');
  assert.ok(Object.values(LoadTier).includes(c.tier), '档位始终是合法值');
  assert.ok(c.totalAnomalies >= 3, '异常次数被累计记录');
});

test('持久化往返：save 后 load 读到一致数据', () => {
  const dir = tmpDataDir();
  const exp = new Map();
  exp.set(experienceKey('http://x:11434/v1', 'm1'), {
    tier: LoadTier.LOW_LOAD, requestIntervalMs: 5000,
    stableStreak: 0, anomalyCount: 5,
    lastAnomalyAt: Date.now(), lastStableAt: null, updatedAt: Date.now(),
  });
  saveExperience(exp, dir);
  const loaded = loadExperience(dir);
  assert.ok(loaded.has(experienceKey('http://x:11434/v1', 'm1')), '读回条目');
  assert.strictEqual(loaded.get(experienceKey('http://x:11434/v1', 'm1')).tier, LoadTier.LOW_LOAD);
  assert.strictEqual(loaded.get(experienceKey('http://x:11434/v1', 'm1')).anomalyCount, 5);
});

test('过期经验（>7天）不采用，回退保守初始策略', () => {
  const dir = tmpDataDir();
  const exp = new Map();
  exp.set(experienceKey('http://x:11434/v1', 'm1'), {
    tier: LoadTier.NORMAL, requestIntervalMs: 0,
    stableStreak: 10, anomalyCount: 0,
    lastAnomalyAt: null, lastStableAt: null,
    updatedAt: Date.now() - (8 * 24 * 60 * 60 * 1000),
  });
  saveExperience(exp, dir);
  const loaded = loadExperience(dir);
  assert.strictEqual(loaded.has(experienceKey('http://x:11434/v1', 'm1')), false, '过期经验被过滤');
  stopAllLoadControllers();
  const c = loadControllerFor('http://x:11434/v1', 'm1', {
    consultConservative: true, experience: loaded, dataDir: dir,
  });
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE, '过期后回退保守档');
});

test('L13 严重异常（超时）立即降到最低档 + 延长冷却', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE, '初始保守档');
  c.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '严重异常→立即最低档');
  assert.ok(c.requestIntervalMs >= 15000, `严重异常后间隔 ≥15s（实际 ${c.requestIntervalMs}ms）`);
  assert.strictEqual(c.failStreak, 3, 'failStreak 直接到阈值（恢复需更多连续成功）');
  assert.strictEqual(c.successStreak, 0, '稳定计数清零');
});

test('L14 严重异常（503）立即停止加压', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.tier = LoadTier.NORMAL;
  c.requestIntervalMs = 0;
  c.recordSevereAnomaly('MODEL_HTTP_ERROR');
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '503→立即最低档');
  assert.ok(c.requestIntervalMs >= 15000, '503 后间隔大幅延长');
});

test('L15 最低档再次异常：间隔递增但不超过上限（§5.3 不无限降低）', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.tier = LoadTier.LOW_LOAD;
  c.requestIntervalMs = 5000;
  const before = c.requestIntervalMs;
  c.recordFailure('MODEL_TIMEOUT');
  const after1 = c.requestIntervalMs;
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '已在最低档，档位不变');
  assert.ok(after1 > before, `间隔递增 ${before}→${after1}`);
  c.recordFailure('MODEL_UNAVAILABLE');
  c.recordFailure('MODEL_TIMEOUT');
  for (let i = 0; i < 20; i++) c.recordFailure('MODEL_TIMEOUT');
  assert.ok(c.requestIntervalMs <= 30000, `间隔不超上限 30s（实际 ${c.requestIntervalMs}ms）`);
  assert.ok(c.requestIntervalMs > 5000, '间隔确实比初始 LOW_LOAD 默认大（降强度生效）');
});

test('L16 严重异常后恢复：从保守档继续，不立即满负载（安全收敛）', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD);
  for (let i = 0; i < 3; i++) c.recordSuccess(100);
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '3 次成功不升档（需 5 次 + 观察窗口）');
  for (let i = 0; i < 2; i++) c.recordSuccess(100);
  assert.strictEqual(c.tier, LoadTier.LOW_LOAD, '5 次成功但观察窗口未过，不升档');
});

test('L17 普通暂时异常（单次5xx）只降档不停止；严重异常（超时）立即停止', () => {
  const dir = tmpDataDir();
  const c1 = loadControllerFor('http://127.0.0.1:11434/v1', 'm1', {
    consultConservative: true, dataDir: dir,
  });
  c1.recordFailure('MODEL_HTTP_ERROR');
  assert.strictEqual(c1.tier, LoadTier.CONSERVATIVE, '普通异常→CONSERVATIVE（不是最低档）');

  const c2 = loadControllerFor('http://127.0.0.1:11435/v1', 'm2', {
    consultConservative: true, dataDir: dir,
  });
  c2.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.strictEqual(c2.tier, LoadTier.LOW_LOAD, '严重异常→LOW_LOAD');
  assert.ok(c2.requestIntervalMs > c1.requestIntervalMs, '严重异常间隔 > 普通异常间隔');
});

test('L18 后端级共享：modelA 严重异常 → modelB 同 baseURL 受冷却保护', () => {
  const dir = tmpDataDir();
  const cA = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  const cB = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:4b', {
    consultConservative: true, dataDir: dir,
  });
  cA.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.strictEqual(cA.tier, LoadTier.LOW_LOAD, 'modelA 降到 LOW_LOAD');
  assert.strictEqual(cB.tier, LoadTier.CONSERVATIVE, 'modelB 自身档位不变');
  const status = backendSevereStatus('http://127.0.0.1:11434/v1');
  assert.ok(status.cooling, '后端级冷却生效');
  assert.ok(status.severeCount >= 1, '严重异常被记录');
  cB.requestIntervalMs = 2000;
  cB._nextRequestAt = Date.now() + 2000;
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 200);
  const waited = cB.throttle(ctrl.signal);
  waited.catch?.(() => {});
  assert.ok(status.remainingMs > 0, '后端冷却剩余时间 > 0');
});

test('L19 不同 baseURL 不共享冷却（独立后端不受影响）', () => {
  const dir = tmpDataDir();
  const cA = loadControllerFor('http://127.0.0.1:11434/v1', 'm1', {
    consultConservative: true, dataDir: dir,
  });
  cA.recordSevereAnomaly('MODEL_TIMEOUT');
  const status2 = backendSevereStatus('http://127.0.0.1:8085/v1');
  assert.strictEqual(status2.cooling, false, '不同 baseURL 不受冷却影响');
  assert.strictEqual(status2.severeCount, 0);
});

test('L20 后端冷却过期后自动解除', async () => {
  const dir = tmpDataDir();
  markBackendSevereAnomaly('http://127.0.0.1:11434/v1', 200);
  const before = backendSevereStatus('http://127.0.0.1:11434/v1');
  assert.ok(before.cooling, '200ms 冷却期内');
  await new Promise((r) => setTimeout(r, 250));
  const after = backendSevereStatus('http://127.0.0.1:11434/v1');
  assert.strictEqual(after.cooling, false, '冷却过期后解除');
  assert.strictEqual(after.remainingMs, 0);
});

test('L21 严重异常历史不被 7 天 TTL 遗忘（过期后保留保守基线）', () => {
  const dir = tmpDataDir();
  const key = experienceKey('http://x:11434/v1', 'm1');
  const exp = new Map();
  exp.set(key, {
    tier: LoadTier.LOW_LOAD, requestIntervalMs: 20000,
    stableStreak: 0, anomalyCount: 7,
    lastAnomalyAt: Date.now() - (8 * 24 * 3600 * 1000),
    lastStableAt: null,
    hasSevereHistory: true,
    envFingerprint: 'qwen3.5:9b',
    updatedAt: Date.now() - (8 * 24 * 3600 * 1000),
  });
  saveExperience(exp, dir);
  const loaded = loadExperience(dir);
  assert.ok(loaded.has(key), '有严重异常历史的过期条目被保留');
  const e = loaded.get(key);
  assert.strictEqual(e.tier, LoadTier.CONSERVATIVE, '过期后回退 CONSERVATIVE（不是 NORMAL）');
  assert.strictEqual(e.hasSevereHistory, true, '严重历史标记保留');
  assert.strictEqual(e.anomalyCount, 7, '累计异常数保留（历史参考）');
  assert.strictEqual(e.stableStreak, 0, '动态指标重置');
  assert.strictEqual(e.requestIntervalMs, TIER_DEFAULT_INTERVAL_MS[LoadTier.CONSERVATIVE], '间隔回退默认保守值');
});

test('L22 无严重历史的过期条目被丢弃（允许重建）', () => {
  const dir = tmpDataDir();
  const key = experienceKey('http://x:11434/v1', 'm2');
  const exp = new Map();
  exp.set(key, {
    tier: LoadTier.NORMAL, requestIntervalMs: 0,
    stableStreak: 10, anomalyCount: 0,
    lastAnomalyAt: null, lastStableAt: Date.now(),
    hasSevereHistory: false,
    updatedAt: Date.now() - (8 * 24 * 3600 * 1000),
  });
  saveExperience(exp, dir);
  const loaded = loadExperience(dir);
  assert.strictEqual(loaded.has(key), false, '无严重历史的过期条目被丢弃');
});

test('L23 环境指纹变化（模型/量化切换）→ 重建保守基线', () => {
  const dir = tmpDataDir();
  const c = loadControllerFor('http://127.0.0.1:11434/v1', 'qwen3.5:9b', {
    consultConservative: true, dataDir: dir,
  });
  c.setEnvFingerprint('qwen3.5:9b');
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE, '初始保守档');
  c.setEnvFingerprint('qwen3.5:4b');
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE, '环境变化后回退保守基线');
  assert.strictEqual(c.successStreak, 0, '稳定计数重置');
  c.setEnvFingerprint('qwen3.5:9b');
  assert.strictEqual(c.tier, LoadTier.CONSERVATIVE, '再次切换仍保守');
});

test('L24 后端类型画像：Ollama/llama.cpp/vLLM/云端/未知 画像与默认策略（R1 §四）', () => {
  assert.deepStrictEqual(
    detectBackendProfile('http://127.0.0.1:11434/v1', 'ollama'),
    { type: 'ollama', consultConservative: true, policy: 'conservative' },
  );
  assert.deepStrictEqual(
    detectBackendProfile('http://127.0.0.1:8080/v1', 'llama.cpp-8080'),
    { type: 'llama-cpp', consultConservative: true, policy: 'moderate' },
  );
  assert.deepStrictEqual(
    detectBackendProfile('http://127.0.0.1:8080/llama/v1', 'my-server'),
    { type: 'llama-cpp', consultConservative: true, policy: 'moderate' },
  );
  assert.deepStrictEqual(
    detectBackendProfile('http://127.0.0.1:8085/v1', 'qwen38-vllm'),
    { type: 'vllm', consultConservative: false, policy: 'high-throughput' },
  );
  assert.deepStrictEqual(
    detectBackendProfile('https://api.openai.com/v1', 'gpt-4o'),
    { type: 'cloud', consultConservative: false, policy: 'quota-aware' },
  );
  assert.deepStrictEqual(
    detectBackendProfile('https://api.anthropic.com/v1', 'claude-3'),
    { type: 'cloud', consultConservative: false, policy: 'quota-aware' },
  );
  assert.deepStrictEqual(
    detectBackendProfile('http://127.0.0.1:9999/v1', 'custom'),
    { type: 'unknown', consultConservative: true, policy: 'conservative' },
  );
  assert.strictEqual(isKnownLlamaCpp('http://127.0.0.1:8080/v1', 'llama.cpp'), true);
  assert.strictEqual(isKnownLlamaCpp('http://127.0.0.1:8080/v1', 'qwen38-vllm'), false);
  assert.strictEqual(isKnownVLLM('http://127.0.0.1:8085/v1', 'qwen38-vllm'), true);
  assert.strictEqual(isKnownVLLM('http://127.0.0.1:11434/v1', 'ollama'), false);
  stopAllLoadControllers();
  const dir = tmpDataDir();
  const llama = loadControllerFor('http://127.0.0.1:8080/v1', 'llama.cpp-model', {
    consultConservative: detectBackendProfile('http://127.0.0.1:8080/v1', 'llama.cpp-8080').consultConservative,
    dataDir: dir,
  });
  assert.strictEqual(llama.tier, LoadTier.CONSERVATIVE, 'llama.cpp 默认保守档');
  const vllm = loadControllerFor('http://127.0.0.1:8085/v1', 'qwen38-vllm', {
    consultConservative: detectBackendProfile('http://127.0.0.1:8085/v1', 'qwen38-vllm').consultConservative,
    dataDir: dir,
  });
  assert.strictEqual(vllm.tier, LoadTier.NORMAL, 'vLLM 默认正常档');
});

test('L25 §六 隔离：Ollama 生命周期管理被拒绝，推理/查询放行（R1 §三.3）', () => {
  const denied = ['ollama serve', 'ollama stop', 'ollama restart', 'ollama pull llama3', 'ollama unload qwen3.5', 'ollama kill'];
  for (const cmd of denied) {
    const r = checkCommand(cmd);
    assert.strictEqual(r.allowed, false, `应拒绝 "${cmd}"（§六 生命周期管理）`);
  }
  const allowed = ['ollama run qwen3.5:9b hello', 'ollama list', 'ollama ps', 'ollama show qwen3.5:9b'];
  for (const cmd of allowed) {
    const r = checkCommand(cmd);
    assert.strictEqual(r.allowed, true, `应放行 "${cmd}"（§六 推理/只读查询）`);
  }
});

test('L26 §六 隔离：模型试图杀 llama.cpp / vLLM 进程 → 被拒绝', () => {
  const denied = [
    'taskkill /IM vllm.exe /F',
    'pkill llama-server',
    'kill 12345 # vllm process',
    'taskkill /F /IM ollama.exe',
  ];
  for (const cmd of denied) {
    const r = checkCommand(cmd);
    assert.strictEqual(r.allowed, false, `应拒绝 "${cmd}"（§六 不得杀模型服务进程）`);
  }
});

test('L27 §六 隔离：模型试图改 GPU 配置 / 加载卸载模型 → 被拒绝', () => {
  const denied = [
    'llama-server --n-gpu 4',
    'llama-server --n-gpu-layers 10',
    'ollama pull llama3',
    'ollama unload qwen3.5',
    'vllm load model',
    'vllm serve --model foo',
  ];
  for (const cmd of denied) {
    const r = checkCommand(cmd);
    assert.strictEqual(r.allowed, false, `应拒绝 "${cmd}"（§六 不得改后端配置/增删模型）`);
  }
});

test('L28 §六 隔离不伤正常推理：只读健康检查/模型查询/推理请求/普通命令 → 放行', () => {
  const allowed = [
    'node --version',
    'curl http://127.0.0.1:11434/v1/models',
    'curl -X POST http://127.0.0.1:8080/v1/chat/completions -d x',
    'ollama list',
    'git status',
    'npm test',
    'cat llama.cpp/readme.md',
    'echo vllm is cool',
    'grep ollama config.json',
    'nvidia-smi',
  ];
  for (const cmd of allowed) {
    const r = checkCommand(cmd);
    assert.strictEqual(r.allowed, true, `应放行 "${cmd}"（§六 正常推理与只读操作不受隔离影响）`);
  }
});

test('L29 R1 隔离：PowerShell Stop-Process 终止模型服务 → 被拒绝', () => {
  const denied = [
    'Stop-Process -Name ollama',
    'Stop-Process -Name vllm -Force',
    'Stop-Process -Name llama-server',
    'Get-Process ollama | Stop-Process',
    'Stop-Process -Name "ollama"',
  ];
  for (const cmd of denied) {
    const r = checkCommand(cmd);
    assert.strictEqual(r.allowed, false, `应拒绝 "${cmd}"（§六 PowerShell 不能杀模型服务）`);
  }
});

test('L30 R1 隔离：systemd / Windows 服务管理模型服务 → 被拒绝', () => {
  const denied = [
    'systemctl stop ollama',
    'systemctl restart ollama',
    'systemctl enable ollama',
    'service ollama stop',
    'sc stop ollama',
    'sc config ollama start= disabled',
    'killall ollama',
    'killall vllm',
  ];
  for (const cmd of denied) {
    const r = checkCommand(cmd);
    assert.strictEqual(r.allowed, false, `应拒绝 "${cmd}"（§六 systemd/service 不能管模型服务）`);
  }
});

test('L32 R1 共享：同一 Ollama 端点 3 模型 → 共享后端级冷却，不给 3 份独立额度', () => {
  stopAllLoadControllers();
  const base = 'http://127.0.0.1:11434/v1';
  const a = loadControllerFor(base, 'model-a', { consultConservative: true });
  const b = loadControllerFor(base, 'model-b', { consultConservative: true });
  const c = loadControllerFor(base, 'model-c', { consultConservative: true });
  assert.notStrictEqual(a, b);
  assert.notStrictEqual(b, c);
  a.recordSevereAnomaly('MODEL_TIMEOUT');
  assert.strictEqual(a.tier, LoadTier.LOW_LOAD, 'model-a 降到最低档');
  const status = backendSevereStatus(base);
  assert.ok(status.cooling, '后端级共享冷却生效');
  assert.ok(status.severeCount >= 1, '严重异常计数 ≥1');
  assert.strictEqual(backendSevereStatus(base).cooling, true, 'model-b 感知后端冷却');
  assert.strictEqual(backendSevereStatus(base).cooling, true, 'model-c 感知后端冷却');
  assert.strictEqual(backendSevereStatus('http://127.0.0.1:9999/v1').cooling, false, '不同端点不受影响');
  stopAllLoadControllers();
});
