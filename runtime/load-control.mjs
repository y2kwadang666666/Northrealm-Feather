// Adaptive load control: backend health checks, rate limiting, and degradation for model services.

import fs from 'node:fs';
import path from 'node:path';
import { homePaths } from './appRoot.mjs';

export const LoadTier = Object.freeze({
  NORMAL: 'NORMAL',
  CONSERVATIVE: 'CONSERVATIVE',
  LOW_LOAD: 'LOW_LOAD',
});

export const TIER_DEFAULT_INTERVAL_MS = Object.freeze({
  [LoadTier.NORMAL]: 0,
  [LoadTier.CONSERVATIVE]: 2000,
  [LoadTier.LOW_LOAD]: 5000,
});

const STABLE_STREAK_TO_PROMOTE = 5;
const CONSECUTIVE_FAIL_TO_DEMOTE = 3;
const EXPERIENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_INTERVAL_MS = 30_000;
const LOW_LOAD_INTERVAL_STEP_MS = 5000;

export function isKnownOllama(baseURL, name) {
  if (!baseURL) return false;
  const url = String(baseURL).toLowerCase();
  const nameLc = String(name ?? '').toLowerCase();
  const portHint = url.includes(':11434') || url.includes(':11435');
  const nameHint = nameLc.includes('ollama');
  return (portHint && nameHint);
}

export function isKnownLlamaCpp(baseURL, name) {
  const url = String(baseURL ?? '').toLowerCase();
  const nameLc = String(name ?? '').toLowerCase();
  const nameHint = nameLc.includes('llama') || nameLc.includes('llamacpp');
  const pathHint = url.includes('/llama');
  return nameHint || pathHint;
}

export function isKnownVLLM(baseURL, name) {
  const nameLc = String(name ?? '').toLowerCase();
  return nameLc.includes('vllm');
}

export function detectBackendProfile(baseURL, name, provider) {
  const provLc0 = String(provider ?? '').toLowerCase();
  if (provLc0 === 'strata' || provLc0 === 'llama-cpp') {
    return { type: 'strata', consultConservative: true, policy: 'moderate' };
  }
  const url = String(baseURL ?? '').toLowerCase();
  const nameLc = String(name ?? '').toLowerCase();
  if (isKnownOllama(baseURL, name)) {
    return { type: 'ollama', consultConservative: true, policy: 'conservative' };
  }
  if (isKnownLlamaCpp(baseURL, name)) {
    return { type: 'llama-cpp', consultConservative: true, policy: 'moderate' };
  }
  if (isKnownVLLM(baseURL, name)) {
    return { type: 'vllm', consultConservative: false, policy: 'high-throughput' };
  }
  const cloudHint = /openai|anthropic|azure|google|cohere|mistral|replicate|huggingface|together|groq/i.test(url) ||
                   /openai|anthropic|azure|gpt-|claude|llama-?[0-9]|qwen|gemini/i.test(nameLc);
  if (cloudHint) {
    return { type: 'cloud', consultConservative: false, policy: 'quota-aware' };
  }
  const provLc = String(provider ?? '').toLowerCase();
  if (provLc === 'strata' || provLc === 'llama-cpp') {
    return { type: 'strata', consultConservative: true, policy: 'moderate' };
  }
  return { type: 'unknown', consultConservative: true, policy: 'conservative' };
}

export function experienceFilePath(dataDir) {
  const dir = dataDir ?? homePaths().dataDir;
  return path.join(dir, 'runtime-experience.json');
}

export function loadExperience(dataDir) {
  const file = experienceFilePath(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return new Map();
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Map();
  }
  const map = new Map();
  const now = Date.now();
  for (const [key, exp] of Object.entries(parsed?.entries ?? {})) {
    if (!exp || typeof exp !== 'object') continue;
    const expired = now - (exp.updatedAt ?? 0) > EXPERIENCE_TTL_MS;
    if (expired) {
      if (exp.hasSevereHistory) {
        map.set(key, {
          tier: LoadTier.CONSERVATIVE,
          requestIntervalMs: TIER_DEFAULT_INTERVAL_MS[LoadTier.CONSERVATIVE],
          stableStreak: 0,
          anomalyCount: exp.anomalyCount ?? 0,
          lastAnomalyAt: exp.lastAnomalyAt ?? null,
          lastStableAt: null,
          hasSevereHistory: true,
          envFingerprint: exp.envFingerprint ?? null,
          updatedAt: now,
        });
      }
    } else {
      map.set(key, exp);
    }
  }
  return map;
}

export function saveExperience(experience, dataDir) {
  const file = experienceFilePath(dataDir);
  const dir = path.dirname(file);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const entries = {};
    for (const [k, v] of experience.entries()) entries[k] = v;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), entries }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
  }
}

export function experienceKey(baseURL, modelId) {
  return `${String(baseURL ?? '').replace(/\/+$/, '')}|${String(modelId ?? '')}`;
}

export class LoadController {
  constructor({ baseURL, modelId, consultConservative = false, experience = new Map(), dataDir } = {}) {
    this.baseURL = baseURL;
    this.modelId = modelId;
    this._key = experienceKey(baseURL, modelId);
    this._dataDir = dataDir;
    this._experience = experience;
    this._savedAt = 0;

    const saved = experience.get(this._key);
    this.tier = (saved?.tier && Object.values(LoadTier).includes(saved.tier))
      ? saved.tier
      : (consultConservative ? LoadTier.CONSERVATIVE : LoadTier.NORMAL);
    this.requestIntervalMs = (typeof saved?.requestIntervalMs === 'number' && saved.requestIntervalMs >= 0)
      ? Math.min(saved.requestIntervalMs, MAX_INTERVAL_MS)
      : TIER_DEFAULT_INTERVAL_MS[this.tier];

    this.successStreak = typeof saved?.stableStreak === 'number' ? saved.stableStreak : 0;
    this.failStreak = 0;
    this.totalAnomalies = typeof saved?.anomalyCount === 'number' ? saved.anomalyCount : 0;
    this.lastAnomalyAt = saved?.lastAnomalyAt ?? null;
    this.lastStableAt = saved?.lastStableAt ?? null;

    this._lastTierChangeAt = Date.now();

    this._hasSevereHistory = saved?.hasSevereHistory === true;
    this._envFingerprint = saved?.envFingerprint ?? null;
  }

  snapshot() {
    return {
      tier: this.tier,
      requestIntervalMs: this.requestIntervalMs,
      successStreak: this.successStreak,
      failStreak: this.failStreak,
      totalAnomalies: this.totalAnomalies,
      lastAnomalyAt: this.lastAnomalyAt,
      lastStableAt: this.lastStableAt,
    };
  }

  recordSuccess(latencyMs) {
    this.successStreak += 1;
    this.failStreak = 0;
    this.lastStableAt = Date.now();
    if (this.tier !== LoadTier.NORMAL &&
        this.successStreak >= STABLE_STREAK_TO_PROMOTE &&
        Date.now() - this._lastTierChangeAt >= this._promotionWindowMs()) {
      const next = this.tier === LoadTier.LOW_LOAD ? LoadTier.CONSERVATIVE : LoadTier.NORMAL;
      this.tier = next;
      this.requestIntervalMs = TIER_DEFAULT_INTERVAL_MS[next];
      this.successStreak = 0;
      this._lastTierChangeAt = Date.now();
      this._persist();
    }
  }

  recordFailure(errorCode) {
    this.failStreak += 1;
    this.successStreak = 0;
    this.totalAnomalies += 1;
    this.lastAnomalyAt = Date.now();

    const target = this.failStreak >= CONSECUTIVE_FAIL_TO_DEMOTE
      ? LoadTier.LOW_LOAD
      : LoadTier.CONSERVATIVE;

    if (this.tier !== target && this._tierRank(target) > this._tierRank(this.tier)) {
      this.tier = target;
      this.requestIntervalMs = TIER_DEFAULT_INTERVAL_MS[this.tier];
      this._lastTierChangeAt = Date.now();
    } else if (this.tier === LoadTier.LOW_LOAD) {
      this.requestIntervalMs = Math.min(this.requestIntervalMs + LOW_LOAD_INTERVAL_STEP_MS, MAX_INTERVAL_MS);
      this._lastTierChangeAt = Date.now();
    }
    this._persist();
  }

  recordSevereAnomaly(errorCode) {
    this.failStreak = CONSECUTIVE_FAIL_TO_DEMOTE;
    this.successStreak = 0;
    this.totalAnomalies += 1;
    this.lastAnomalyAt = Date.now();
    this._hasSevereHistory = true;

    if (this.tier !== LoadTier.LOW_LOAD) {
      this.tier = LoadTier.LOW_LOAD;
      this.requestIntervalMs = Math.max(TIER_DEFAULT_INTERVAL_MS[LoadTier.LOW_LOAD], 15000);
      this._lastTierChangeAt = Date.now();
    } else {
      this.requestIntervalMs = Math.min(this.requestIntervalMs + LOW_LOAD_INTERVAL_STEP_MS, MAX_INTERVAL_MS);
      this._lastTierChangeAt = Date.now();
    }
    markBackendSevereAnomaly(this.baseURL, 30000);
    this._persist();
  }

  static isServiceAnomaly(code, detail) {
    if (code === 'MODEL_UNAVAILABLE' || code === 'MODEL_TIMEOUT' || code === 'MODEL_BAD_STREAM') return true;
    if (code === 'MODEL_HTTP_ERROR' && Number(detail?.status ?? 0) >= 500) return true;
    return false;
  }

  async throttle(signal) {
    const backend = backendSevereStatus(this.baseURL);
    let waitMs = 0;
    if (backend.cooling && backend.remainingMs > 0) {
      waitMs = Math.max(waitMs, backend.remainingMs);
    }
    if (this.requestIntervalMs > 0) {
      const now = Date.now();
      waitMs = Math.max(waitMs, this._nextRequestAt - now);
    }
    if (waitMs <= 0) return 0;
    const start = Date.now();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, waitMs);
      if (signal) {
        const onAbort = () => { clearTimeout(t); resolve(); };
        if (signal.aborted) { onAbort(); }
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    if (this.requestIntervalMs > 0) {
      this._nextRequestAt = Date.now() + this.requestIntervalMs;
    }
    return Math.max(0, Date.now() - start);
  }

  markRequestStart() {
    this._nextRequestAt = Date.now() + this.requestIntervalMs;
  }

  _promotionWindowMs() {
    return this.tier === LoadTier.LOW_LOAD ? 30000 : 60000;
  }

  setEnvFingerprint(fingerprint) {
    const fp = fingerprint ?? this.modelId ?? null;
    if (fp && this._envFingerprint && fp !== this._envFingerprint) {
      this.tier = LoadTier.CONSERVATIVE;
      this.requestIntervalMs = TIER_DEFAULT_INTERVAL_MS[LoadTier.CONSERVATIVE];
      this.successStreak = 0;
      this.failStreak = 0;
      this._lastTierChangeAt = Date.now();
      this._persist();
    }
    this._envFingerprint = fp;
  }

  _tierRank(tier) {
    return tier === LoadTier.LOW_LOAD ? 2 : tier === LoadTier.CONSERVATIVE ? 1 : 0;
  }

  _persist() {
    const exp = {
      tier: this.tier,
      requestIntervalMs: this.requestIntervalMs,
      stableStreak: this.successStreak,
      anomalyCount: this.totalAnomalies,
      lastAnomalyAt: this.lastAnomalyAt,
      lastStableAt: this.lastStableAt,
      hasSevereHistory: this._hasSevereHistory,
      envFingerprint: this._envFingerprint,
      updatedAt: Date.now(),
    };
    this._experience.set(this._key, exp);
    saveExperience(this._experience, this._dataDir);
  }
}

const _controllers = new Map();

const _backendLocks = new Map();

function backendId(baseURL) {
  return String(baseURL ?? '').replace(/\/+$/, '');
}

export function markBackendSevereAnomaly(baseURL, cooldownMs = 30000) {
  const bid = backendId(baseURL);
  const lock = _backendLocks.get(bid) ?? { severeCooldownUntil: 0, severeCount: 0 };
  lock.severeCooldownUntil = Date.now() + cooldownMs;
  lock.severeCount += 1;
  _backendLocks.set(bid, lock);
}

export function backendSevereStatus(baseURL) {
  const bid = backendId(baseURL);
  const lock = _backendLocks.get(bid);
  if (!lock) return { cooling: false, remainingMs: 0, severeCount: 0 };
  const remainingMs = Math.max(0, lock.severeCooldownUntil - Date.now());
  return { cooling: remainingMs > 0, remainingMs, severeCount: lock.severeCount };
}

export function loadControllerFor(baseURL, modelId, { consultConservative = false, experience, dataDir } = {}) {
  const key = experienceKey(baseURL, modelId);
  let c = _controllers.get(key);
  if (!c) {
    c = new LoadController({
      baseURL,
      modelId,
      consultConservative,
      experience: experience ?? new Map(),
      dataDir,
    });
    _controllers.set(key, c);
  }
  return c;
}

export function clearBackendLocks() {
  _backendLocks.clear();
}

export function stopAllLoadControllers() {
  _controllers.clear();
  _backendLocks.clear();
}
