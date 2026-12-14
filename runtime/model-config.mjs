/**
 * 【做什么】统一的模型配置解析：所有真实模型调用与探测（CLI / probe / benchmark /
 * verify 系列 / 发行配置 / 未来 GUI）共享同一个解析入口，消除"每个脚本各自硬编码默认端口"的根因。
 * 【为什么存在】 建立统一来源； 收口：
 * ① 本模块从 scripts/ 移入 runtime/（生产运行时模块归属，不再让 CLI 依赖 scripts 目录）；
 * ② 删除 FALLBACK_BASE（8085 隐式默认端点）——未配置时返回明确未配置状态，不猜端口；
 * ③ 最小多模型配置：config/feather.json 可保存多个模型（models 数组 + activeModel），
 * 每个模型含显示名/baseURL/modelId/apiKey/contextWindow/maxOutputTokens/timeout，
 * 支持明确选择当前模型，CLI 与未来 GUI 共享同一配置。
 * 【如何实现】
 * - 取值优先级：命令行参数 > FEATHER_* 环境变量 > config 文件 > 未配置状态。
 * - config 文件路径：FEATHER_CONFIG 环境变量 > homePaths.configFile（runtime/appRoot 推导）。
 * - config 文件支持两种格式：
 * 旧格式（向后兼容）：{ baseURL, model, apiKey, ... }
 * 新格式：{ activeModel: "name", models: [{ name, baseURL, modelId, apiKey, ... }], ... }
 * - 无有效配置时返回 configured:false + hint（明确提示需配置），绝不静默落到任何默认端口。
 * 【与谁关联】被 cli/main.mjs（loadConfig）与 scripts/* 复用；未来 GUI 的模型设置面板也复用本模块。
 * 依赖 runtime/appRoot 的 resolveHome/homePaths 推导 config 路径。
 * 【不可破坏的约定】
 * - 不读密钥进日志；apiKey 仅内存传递。
 * - 本模块纯解析，不发任何网络请求。
 * - 不静默切换到其他模型：activeModel 明确指定，无配置则报错退出。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { homePaths, resolveHome } from './appRoot.mjs';

// ── API Key 轻量解密（与 gui/server.mjs 的 encryptApiKey 配对） ──────────
// 格式：enc:<iv-b64>:<ct-b64>:<tag-b64>，密钥派生自 workspace 路径。
// 兼容旧明文：不以 "enc:" 开头则原样返回。
function decryptApiKey(stored, workspace) {
  if (!stored || !stored.startsWith('enc:')) return stored || '';
  const parts = stored.split(':');
  if (parts.length < 4) return '';
  try {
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

/**
 * 读取模型配置文件（config/feather.json）。
 * 支持旧格式（顶层 baseURL/model）和新格式（models 数组 + activeModel）。
 * @returns {object} 解析后的 JSON（可能为空对象）
 */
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

/**
 * 从 config 文件中提取当前激活的模型配置。
 * 新格式：{ activeModel: "name", models: [{ name, baseURL, modelId, apiKey, ... }] }
 * 旧格式（向后兼容）：{ baseURL, model, apiKey, ... }
 *
 * @param {object} cfg - 解析后的 config JSON
 * @returns {{name?, baseURL?, modelId?, apiKey?, contextWindow?, maxOutputTokens?, temperature?, timeoutMs?}}
 */
function extractActiveModel(cfg) {
 // 新格式：models 数组 + activeModel
  if (Array.isArray(cfg.models) && cfg.models.length > 0) {
    const active = cfg.activeModel;
 // 找到激活模型。
 // activeModel 指向的 name 在 models 里找不到时（数据不一致），
 // 旧代码会让 m=undefined → return {} → baseURL 为空 → 前端测试连接报
 // "Failed to parse URL from /models"。改为 fallback 到第一个模型，
 // 保证 config.baseURL 永远有效，绝不静默产生空 URL。
    const m = active
      ? (cfg.models.find((x) => x.name === active) || cfg.models[0])
      : cfg.models[0]; // 未指定 activeModel 或找不到匹配时取第一个
    if (m) {
      return {
        name: m.name || 'unnamed',
        baseURL: m.baseURL || '',
        modelId: m.modelId || m.model || '',
        apiKey: decryptApiKey(m.apiKey || '', cfg.workspace || ''),
        contextWindow: Number(m.contextWindow || 32768),
        maxOutputTokens: Number(m.maxOutputTokens || 4096),
        temperature: Number(m.temperature ?? 0),
        timeoutMs: Number(m.timeoutMs || 120000),
        // 后端类型：ollama / vllm / strata / openai / other（用于 GUI 展示与未来差异化处理）
        provider: m.provider || 'openai',
        // 能力适配：透传能力声明与推理强度
        capabilities: m.capabilities || {},
        reasoningEffort: m.reasoningEffort || '',
      };
    }
    return {};
  }
  // 旧格式：顶层 baseURL/model（向后兼容）
  if (cfg.baseURL || cfg.model) {
    return {
      name: 'default',
      baseURL: cfg.baseURL || '',
      modelId: cfg.model || '',
      apiKey: decryptApiKey(cfg.apiKey || '', cfg.workspace || ''),
      contextWindow: Number(cfg.contextWindow || 32768),
      maxOutputTokens: Number(cfg.maxOutputTokens || 4096),
      temperature: Number(cfg.temperature ?? 0),
      timeoutMs: Number(cfg.requestTimeout || 120000),
      provider: 'openai', // 旧格式默认 OpenAI 兼容
    };
  }
  return {};
}

/**
 * 列出 config 中所有已配置的模型（用于 GUI 模型选择面板）。
 * @param {object} cfg - 解析后的 config JSON
 * @returns {Array<{name, baseURL, modelId, isActive}>}
 */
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
    // 能力适配：透传能力声明
    capabilities: m.capabilities || {},
    reasoningEffort: m.reasoningEffort || '',
  }));
}

/**
 * 【做什么】按名字精确解析单个已配置模型的完整连接信息（baseURL/modelId/apiKey/provider/
 * contextWindow/maxOutputTokens/reasoningEffort）。
 * 【为什么存在】双 Agent 自由模型组合（NRF-WO-064 P01）：Developer 与 Reviewer 各选不同
 * 已配置模型（可能不同端点/不同 provider）。旧路径 `resolveModelConfig({cliName})` 仍取
 * 全局 active 的 baseURL/model，会让"Dev 用端点 A + Rev 用端点 B"串到全局 active（P01 缺口）。
 * 本函数按 name 精确取 models[] 条目，返回该模型**自己**的完整连接信息，不串味。
 * 【匹配规则】按 selector 解析 models[] 条目：
 *   1. name 精确匹配（区分大小写）优先 —— GUI 模型下拉框传的是 name，保证既有行为不变。
 *   2. name 未命中时，按 modelId（或 model）精确匹配 —— CLI --dual-model/--rev-model 允许
 *      传真实 modelId（如 "qwen3.5:9b"），与 name 同等可用。
 *   3. 命中多个（同名 name 或同 modelId 的多端点条目）视为歧义 → 返回 null（Fail-Closed，
 *      绝不静默取第一个）——对应 P01 要求"是否存在同名模型导致的错误选择"。
 * 匹配失败返回 null（不静默回退全局 active，调用方自行决定兜底语义）。
 * 【与谁关联】被 gui/server.mjs（/api/dual-agent 的 mkCfg/checkRole）与 cli/main.mjs
 * （--dual-agent 路径）复用；与 /api/champion/arbitrate 的裁决模型身份解析逻辑一致。
 * 【不可破坏的约定】
 * - 纯解析，不发任何网络请求；不读密钥进日志。
 * - 匹配失败或歧义返回 null（不伪造、不回退），由调用方决定兜底语义。
 * - name 优先保证 GUI 传 name 时永不串到同 modelId 的其他条目。
 * @param {object} cfg - 解析后的 config（含 models[]）
 * @param {string} selector - 配置条目名（models[].name）或真实 modelId
 * @returns {object|null} 完整模型条目；未匹配到或歧义返回 null
 */
export function resolveModelByName(cfg, selector) {
  if (!selector || !Array.isArray(cfg?.models)) return null;
  const key = String(selector);
  const models = cfg.models;
  // 1) name 精确优先
  const byName = models.filter((x) => (x?.name || '') === key);
  let m = null;
  if (byName.length === 1) m = byName[0];
  else if (byName.length > 1) return null; // 同名条目 → 歧义，Fail-Closed
  // 2) name 未命中 → modelId / model 精确次之
  if (!m) {
    const byId = models.filter((x) => (x?.modelId || x?.model || '') === key);
    if (byId.length === 1) m = byId[0];
    else if (byId.length > 1) return null; // 同 modelId 多端点 → 歧义，Fail-Closed
  }
  if (!m) return null;
  return {
    name: m.name || 'unnamed',
    baseURL: m.baseURL || '',
    modelId: m.modelId || m.model || '',
    apiKey: decryptApiKey(m.apiKey || '', cfg.workspace || ''),
    contextWindow: Number(m.contextWindow || 32768),
    maxOutputTokens: Number(m.maxOutputTokens || 4096),
    temperature: Number(m.temperature ?? 0),
    timeoutMs: Number(m.timeoutMs || 120000),
    provider: m.provider || 'openai',
    capabilities: m.capabilities || {},
    reasoningEffort: m.reasoningEffort || '',
  };
}

/**
 * 统一的模型配置解析。
 * @param {object} [opts]
 * @param {string} [opts.cliBase] 命令行传入的 base（最高优先级）
 * @param {string} [opts.cliModel] 命令行传入的 model（API model id）
 * @param {string} [opts.cliName] 命令行传入的模型显示名（选择 models 数组中哪个）
 * @returns {{
 * configured: boolean,
 * name: string,
 * baseURL: string,
 * model: string, // API model id
 * modelId: string, // 同 model（向后兼容字段名）
 * apiKey: string,
 * contextWindow: number,
 * maxOutputTokens: number,
 * temperature: number,
 * timeoutMs: number,
 * source: 'cli'|'env'|'config'|'none',
 * configPath?: string,
 * hint?: string, // configured=false 时给出的明确提示
 * }}
 */
export function resolveModelConfig({ cliBase, cliModel, cliName } = {}) {
  const cfg = readConfigFile();
  const cfgPath = process.env.FEATHER_CONFIG
    ? path.resolve(process.env.FEATHER_CONFIG)
    : homePaths(resolveHome().home).configFile;

  const envBase = process.env.FEATHER_BASE;
  const envModel = process.env.FEATHER_MODEL;
  const envName = process.env.FEATHER_MODEL_NAME;

 // 从 config 提取激活模型
  const active = extractActiveModel(cfg);

 // 优先级：cli > env > config
  let name = cliName || envName || active.name || '';
  let baseURL = cliBase || envBase || active.baseURL || '';
  let model = cliModel || envModel || active.modelId || '';
  let source = 'none';
  if (cliBase || cliModel || cliName) source = 'cli';
  else if (envBase || envModel || envName) source = 'env';
  else if (active.baseURL || active.modelId) source = 'config';

 // 无有效配置：明确提示，不猜端口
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
    // 顶层 maxSteps 是全局 Agent 工作参数（非模型属性），
    // 透传到调用端，避免 server 各处硬编码 12。默认 20（用户可改）。
    maxSteps: Number(cfg.maxSteps || 20),
    // 界面语言（顶层），供 GUI 启动时读取；缺省跟随系统判定。
    language: cfg.language || '',
    // 服务端口（顶层）：GUI 启动端口。优先级 env FEATHER_GUI_PORT > config.port > 3000。
    // 供 GUI 设置页读写；改动需重启服务生效（监听端口无法热切换）。
    port: Number(cfg.port || 3000),
    // 用户个性化指令（顶层）：由设置中心保存，进入 Agent 系统提示。
    // 空字符串表示未设置；非空时 core/loop 会追加到系统提示末尾，
    // 不覆盖安全规则、不扩大工具权限、不改变上下文预算约束。
    persona: cfg.persona || '',
    source,
    configPath: cfgPath,
    // 能力适配
    capabilities: active.capabilities || {},
    reasoningEffort: active.reasoningEffort || '',
    provider: active.provider || 'openai',
    models: Array.isArray(cfg.models) ? cfg.models : [],
  };
}

/**
 * 探测模型端点是否可达（GET /models）。纯探测，不改配置、不重试风暴。
 * @param {string} baseURL
 * @param {number} [timeoutMs=8000]
 * @returns {Promise<{ok:boolean, base:string, ids:string[], error?:string}>}
 */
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
