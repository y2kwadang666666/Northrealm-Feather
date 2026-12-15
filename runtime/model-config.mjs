// Model configuration: CRUD for model endpoints, inference parameters, and API keys (encrypted at rest).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { homePaths, resolveHome } from './appRoot.mjs';

function decryptApiKey(stored, credentialWorkspace, cfgWorkspace) {
  if (!stored || !stored.startsWith('enc:')) return stored || '';
  const parts = stored.split(':');
  if (parts.length < 4) return '';
  try {
    const workspace = credentialWorkspace || cfgWorkspace || '';
    const material = 'feather::' + path.resolve(workspace || '');
    const key = crypto.scryptSync(material, 'feather-salt-v1', 32);
    const iv = Buffer.from(parts[1], 'base64');
    const ct = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(ct, 'utf8') + decipher.final('utf8');
  } catch { return ''; }
}

function readConfigFile() {
  const cfgPath = process.env.FEATHER_CONFIG
    ? path.resolve(process.env.FEATHER_CONFIG)
    : homePaths(resolveHome().home).configFile;
  if (!fs.existsSync(cfgPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch {
    return {};
  }
}

function extractActiveModel(cfg) {
  if (Array.isArray(cfg.models) && cfg.models.length > 0) {
    const active = cfg.activeModel;
    const m = active
      ? (cfg.models.find((x) => x.name === active) || cfg.models[0])
      : cfg.models[0];
    if (m) {
      return {
        name: m.name || 'unnamed',
        baseURL: m.baseURL || '',
        modelId: m.modelId || m.model || '',
        apiKey: decryptApiKey(m.apiKey || '', m.credentialWorkspace || '', cfg.workspace || ''),
        contextWindow: Number(m.contextWindow || 32768),
        maxOutputTokens: Number(m.maxOutputTokens || 4096),
        temperature: Number(m.temperature ?? 0),
        timeoutMs: Number(m.timeoutMs || 120000),
        provider: m.provider || 'openai',
        capabilities: m.capabilities || {},
        reasoningEffort: m.reasoningEffort || '',
      };
    }
    return {};
  }
  if (cfg.baseURL || cfg.model) {
    return {
      name: 'default',
      baseURL: cfg.baseURL || '',
      modelId: cfg.model || '',
      apiKey: decryptApiKey(cfg.apiKey || '', cfg.credentialWorkspace || '', cfg.workspace || ''),
      contextWindow: Number(cfg.contextWindow || 32768),
      maxOutputTokens: Number(cfg.maxOutputTokens || 4096),
      temperature: Number(cfg.temperature ?? 0),
      timeoutMs: Number(cfg.requestTimeout || 120000),
      provider: 'openai',
    };
  }
  return {};
}

export function listConfiguredModels(cfg) {
  if (!Array.isArray(cfg.models) || cfg.models.length === 0) {
    if (cfg.baseURL || cfg.model) {
      return [{ name: 'default', baseURL: cfg.baseURL || '', modelId: cfg.model || '', isActive: true }];
    }
    return [];
  }
  return cfg.models.map((m) => ({
    name: m.name || 'unnamed',
    baseURL: m.baseURL || '',
    modelId: m.modelId || m.model || '',
    isActive: (cfg.activeModel && m.name === cfg.activeModel) || (!cfg.activeModel && m.name === cfg.models[0]?.name),
    provider: m.provider || 'openai',
    capabilities: m.capabilities || {},
    reasoningEffort: m.reasoningEffort || '',
  }));
}

export function resolveModelByName(cfg, selector) {
  if (!selector || !Array.isArray(cfg?.models)) return null;
  const key = String(selector);
  const models = cfg.models;
  const byName = models.filter((x) => (x?.name || '') === key);
  let m = null;
  if (byName.length === 1) m = byName[0];
  else if (byName.length > 1) return null;
  if (!m) {
    const byId = models.filter((x) => (x?.modelId || x?.model || '') === key);
    if (byId.length === 1) m = byId[0];
    else if (byId.length > 1) return null;
  }
  if (!m) return null;
  return {
    name: m.name || 'unnamed',
    baseURL: m.baseURL || '',
    modelId: m.modelId || m.model || '',
    apiKey: decryptApiKey(m.apiKey || '', m.credentialWorkspace || '', cfg.workspace || ''),
    contextWindow: Number(m.contextWindow || 32768),
    maxOutputTokens: Number(m.maxOutputTokens || 4096),
    temperature: Number(m.temperature ?? 0),
    timeoutMs: Number(m.timeoutMs || 120000),
    provider: m.provider || 'openai',
    capabilities: m.capabilities || {},
    reasoningEffort: m.reasoningEffort || '',
  };
}

export function buildModelCapabilityProfile(cfg, probe = {}) {
  const models = Array.isArray(cfg?.models) ? cfg.models : [];
  return models.map((m) => {
    const modelId = m?.modelId || m?.model || '';
    const name = m?.name || 'unnamed';
    const baseURL = m?.baseURL || '';
    const idLower = `${modelId} ${name}`.toLowerCase();

    let modelType = String(m?.modelType || '').toLowerCase();
    if (!modelType) modelType = /moe/.test(idLower) ? 'moe' : 'dense';

    const paramTotalB = parseParamCount(m?.paramTotalB, idLower);
    const paramActiveB = (modelType === 'moe') ? parseParamCount(m?.paramActiveB, idLower) : (Number(m?.paramActiveB) || 0);

    let location = String(m?.location || '').toLowerCase();
    if (!location) location = baseLocation(baseURL);

    let available = 'unknown';
    const pr = probe?.[baseURL];
    if (pr && typeof pr.ok === 'boolean') {
      available = pr.ok ? (Array.isArray(pr.ids) && modelId ? (pr.ids.includes(modelId) ? 'available' : 'unlisted') : 'available') : 'unreachable';
    }

    return {
      name,
      modelId,
      baseURL,
      provider: m?.provider || 'openai',
      location,
      contextWindow: Number(m?.contextWindow || 0),
      paramTotalB,
      paramActiveB,
      paramKnown: paramTotalB > 0,
      modelType,
      available,
    };
  });
}

function parseParamCount(explicit, idLower) {
  if (explicit !== undefined && explicit !== null && explicit !== '') return Number(explicit) || 0;
  const mm = String(idLower).match(/(\d+(?:\.\d+)?)\s*b\b/);
  return mm ? Number(mm[1]) : 0;
}

const CLOUD_HOST_HINTS = [
  'openai.com', 'azure.com', 'azure.net', 'anthropic.com', 'bedrock', 'aws',
  'googleapis.com', 'vertexai', 'gemini', 'mistral', 'huggingface', 'cohere',
  'dashscope', 'bailian', 'volcengine', 'aliyuncs.com', 'tencentcloud',
];

function baseLocation(baseURL) {
  const host = (String(baseURL || '').replace(/^https?:\/\//, '').split('/')[0] || '').toLowerCase();
  const bare = host.split(':')[0];
  if (bare === 'localhost' || bare === '127.0.0.1' || bare === '0.0.0.0' || bare === '::1') return 'local';
  if (CLOUD_HOST_HINTS.some((h) => host.includes(h))) return 'cloud';
  return 'unknown';
}

function isLocalBase(baseURL) {
  return baseLocation(baseURL) === 'local';
}

export function resolveModelConfig({ cliBase, cliModel, cliName } = {}) {
  const cfg = readConfigFile();
  const cfgPath = process.env.FEATHER_CONFIG
    ? path.resolve(process.env.FEATHER_CONFIG)
    : homePaths(resolveHome().home).configFile;

  const envBase = process.env.FEATHER_BASE;
  const envModel = process.env.FEATHER_MODEL;
  const envName = process.env.FEATHER_MODEL_NAME;

  const active = extractActiveModel(cfg);

  let name = cliName || envName || active.name || '';
  let baseURL = cliBase || envBase || active.baseURL || '';
  let model = cliModel || envModel || active.modelId || '';
  let source = 'none';
  if (cliBase || cliModel || cliName) source = 'cli';
  else if (envBase || envModel || envName) source = 'env';
  else if (active.baseURL || active.modelId) source = 'config';

  if (!baseURL) {
    return {
      configured: false,
      name,
      baseURL: '',
      model: model || '',
      modelId: model || '',
      apiKey: '',
      contextWindow: 32768,
      maxOutputTokens: 4096,
      temperature: 0,
      timeoutMs: 120000,
      source: 'none',
      configPath: cfgPath,
      hint: '未配置模型端点。请在 ' + cfgPath + ' 中配置 models（数组）+ activeModel，' +
        '或设置 FEATHER_BASE（如 http://127.0.0.1:8080/v1）+ FEATHER_MODEL（API 模型 ID）。',
    };
  }

  return {
    configured: true,
    name,
    baseURL,
    model: model || '',
    modelId: model || '',
    apiKey: process.env.FEATHER_KEY || active.apiKey || '',
    contextWindow: Number(active.contextWindow || 32768),
    maxOutputTokens: Number(active.maxOutputTokens || 4096),
    temperature: Number(active.temperature ?? 0),
    timeoutMs: Number(active.timeoutMs || 120000),
    maxSteps: Number(cfg.maxSteps || 20),
    language: cfg.language || '',
    port: Number(cfg.port || 3000),
    persona: cfg.persona || '',
    source,
    configPath: cfgPath,
    capabilities: active.capabilities || {},
    reasoningEffort: active.reasoningEffort || '',
    provider: active.provider || 'openai',
    models: Array.isArray(cfg.models) ? cfg.models : [],
  };
}

export async function probeModels(baseURL, timeoutMs = 8000) {
  try {
    const res = await fetch(`${baseURL.replace(/\/$/, '')}/models`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, base: baseURL, ids: [], error: `HTTP ${res.status}` };
    const j = await res.json();
    const ids = Array.isArray(j?.data) ? j.data.map((m) => m?.id).filter(Boolean) : [];
    return { ok: true, base: baseURL, ids };
  } catch (e) {
    return { ok: false, base: baseURL, ids: [], error: e?.message || String(e) };
  }
}
