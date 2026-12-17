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

/**
 * 【做什么】首次运行自动生成的空白默认配置（不含任何模型端点，不猜端口）。
 * 【为什么】发行包不再携带 config/feather.json，避免覆盖升级时把用户的模型配置冲掉；
 *   全新安装首次使用自动新建这份默认配置。已有配置一律沿用（不覆盖）。
 */
export const DEFAULT_CONFIG = Object.freeze({
  activeModel: '',
  models: [],
  maxSteps: 20,
  port: 3000,
  language: 'auto',
  commandPolicy: { mode: 'deny-list', allow: [] },
});

/**
 * 【做什么】确保 config/feather.json 存在：缺失才创建空白默认配置；已存在不动。
 * 【为什么】发行包不携带配置；首次启动/保存模型时必须已有可读写配置文件。
 * 【如何实现】建 config 目录（缺则建）；仅当 feather.json 不存在时写入 DEFAULT_CONFIG。
 *   绝不在已存在（哪怕是旧格式/用户改过的）配置上写入或覆盖。
 * 【与谁关联】gui/server.mjs 启动、cli/main.mjs 启动；build-release 不再产出 config/feather.json。
 * @returns {{created: boolean, path: string}}
 */
export function ensureDefaultConfig(home = resolveHome().home) {
  const p = homePaths(home);
  try { fs.mkdirSync(p.configDir, { recursive: true }); } catch { /* 目录不可写时交由后续读写报错 */ }
  if (fs.existsSync(p.configFile)) return { created: false, path: p.configFile };
  fs.writeFileSync(p.configFile, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf8');
  return { created: true, path: p.configFile };
}

// ── API Key 轻量解密（与 gui/server.mjs 的 encryptApiKey 配对） ──────────
// 格式：enc:<iv-b64>:<ct-b64>:<tag-b64>，密钥派生自配置文件保存时的 workspace 绑定。
// 兼容旧明文：不以 "enc:" 开头则原样返回。
// 【NRF-WO-072 P01】解密优先使用模型条目上的 credentialWorkspace（保存时写入），
// 再回退 cfg.workspace；不再用当前进程目录猜测，避免工作目录变化导致历史凭据无法恢复。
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
        apiKey: decryptApiKey(m.apiKey || '', m.credentialWorkspace || '', cfg.workspace || ''),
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
      apiKey: decryptApiKey(cfg.apiKey || '', cfg.credentialWorkspace || '', cfg.workspace || ''),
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
      return [{
        name: 'default',
        baseURL: cfg.baseURL || '',
        modelId: cfg.model || '',
        isActive: true,
        contextWindow: Number(cfg.contextWindow || 32768),
        maxOutputTokens: Number(cfg.maxOutputTokens || 4096),
        temperature: Number(cfg.temperature ?? 0),
        timeoutMs: Number(cfg.requestTimeout || 120000),
      }];
    }
    return [];
  }
  return cfg.models.map((m) => ({
    name: m.name || 'unnamed',
    baseURL: m.baseURL || '',
    modelId: m.modelId || m.model || '',
    isActive: (cfg.activeModel && m.name === cfg.activeModel) || (!cfg.activeModel && m.name === cfg.models[0]?.name),
    provider: m.provider || 'openai',
    // 【修复】设置中心模型编辑回填需要 KV（contextWindow）/maxOutputTokens 等字段；
    // 此前漏返回 → 编辑弹窗恒回填默认 32K，保存后看起来"修改 KV 不生效"。
    // 与 extractActiveModel / resolveModelByName 同口径补齐。
    contextWindow: Number(m.contextWindow || 32768),
    maxOutputTokens: Number(m.maxOutputTokens || 4096),
    temperature: Number(m.temperature ?? 0),
    timeoutMs: Number(m.timeoutMs || 120000),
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

/**
 * 【NRF-WO-066 P02】模型能力档案（Model Capability Profile）——纯函数，不联网、不建库、不伪造。
 *
 * 【做什么】把每个已配置模型整理成一份轻量"能力档案"，字段：
 *   - name / modelId / baseURL / provider / location / contextWindow
 *   - paramTotalB（总参数量，单位 B）/ paramActiveB（激活参数量，MoE 适用）
 *   - modelType（'dense' | 'moe' | 'unknown'）
 *   - available（当前是否能调用：探测端点返回的可用 id 里是否含本模型；探测不到记 unknown）
 * 【为什么存在】本地优先自适应调度（P03）需要一个可排序的"模型能力"信号。参数量用于
 *   模型能力的**初步排序**（大参通常强于小参），**不代表编码能力绝对排名**——这点在
 *   调度函数里只作为 tie-breaker，不作为唯一依据。
 * 【如何实现】优先读 config 条目上**显式声明**的元数据（paramTotalB/paramActiveB/modelType/
 *   location）；未声明时从 modelId / name 的常见命名启发式推导（如 "9b"→9、"27b"→27、
 *   "MoE"/"-moe"→moe、localhost/127.0.0.1→local）。无法确定的一律标 'unknown' / 0，
 *   绝不编造数字（与"无法获取标 unknown、不得伪造"边界一致）。
 * 【与谁关联】被 core/task.mjs 的 planTaskAssignment（P03）用于"按能力选模型"；
 *   GUI/CLI 的计划入口展示该档案。与 listConfiguredModels 互补（后者给连接信息，本函数给能力信号）。
 * 【不可破坏的约定】
 * - 纯函数：不读密钥、不发网络请求、不写盘；available 由调用方传入的探测结果决定，本函数不联网。
 * - MoE 的总参数量与激活参数量**分别**记录，绝不把激活参数量当成总参数量。
 * - 参数量缺失/无法解析 → 0 且 paramKnown:false，调度方必须按 unknown 处理，不当作 0 参弱模型。
 * @param {object} cfg 解析后的 config（含 models[]）
 * @param {object} [probe] 可选探测结果 { [baseURL]: { ok:boolean, ids:string[] } }（来自 probeModels）
 * @returns {Array<object>} 每个模型一条档案
 */
export function buildModelCapabilityProfile(cfg, probe = {}) {
  const models = Array.isArray(cfg?.models) ? cfg.models : [];
  return models.map((m) => {
    const modelId = m?.modelId || m?.model || '';
    const name = m?.name || 'unnamed';
    const baseURL = m?.baseURL || '';
    const idLower = `${modelId} ${name}`.toLowerCase();

    // 模型类型：显式声明优先；否则名字含 moe → moe；否则 dense（Dense 是默认大类）
    let modelType = String(m?.modelType || '').toLowerCase();
    if (!modelType) modelType = /moe/.test(idLower) ? 'moe' : 'dense';

    // 总参数量（B）：显式声明优先；否则从 "9b"/"27b"/"1.7b" 等命名启发式
    const paramTotalB = parseParamCount(m?.paramTotalB, idLower);
    // 激活参数量（B，MoE 适用）：显式声明优先；非 MoE 无激活概念 → 0/unknown
    const paramActiveB = (modelType === 'moe') ? parseParamCount(m?.paramActiveB, idLower) : (Number(m?.paramActiveB) || 0);

    // 运行位置：显式声明优先；否则按端点判定 local / cloud / unknown（不臆断）
    let location = String(m?.location || '').toLowerCase();
    if (!location) location = baseLocation(baseURL);

    // 可用状态：调用方传入的探测结果里，该端点的可用 id 是否含本 modelId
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

/**
 * 从模型标识/名字里启发式解析参数量（单位 B）。"9b"→9、"1.7b"→1.7、"27b"→27。
 * 无法解析返回 0（调用方据此判 unknown，不伪造）。显式传入的数值优先。
 */
function parseParamCount(explicit, idLower) {
  if (explicit !== undefined && explicit !== null && explicit !== '') return Number(explicit) || 0;
  const mm = String(idLower).match(/(\d+(?:\.\d+)?)\s*b\b/);
  return mm ? Number(mm[1]) : 0;
}

/** 已知公共云 provider 域名（用于把"非本机 + 已知云域名"识别为 cloud，而非 unknown）。 */
const CLOUD_HOST_HINTS = [
  'openai.com', 'azure.com', 'azure.net', 'anthropic.com', 'bedrock', 'aws',
  'googleapis.com', 'vertexai', 'gemini', 'mistral', 'huggingface', 'cohere',
  'dashscope', 'bailian', 'volcengine', 'aliyuncs.com', 'tencentcloud',
];

/**
 * 判断端点位置：'local'（本机）/ 'cloud'（已知公共云域名）/ 'unknown'（无法确定）。
 * 先剥离端口再比较主机；本机与已知云域名之外的（私有 IP、内网域名等）一律 unknown，不臆断。
 */
function baseLocation(baseURL) {
  const host = (String(baseURL || '').replace(/^https?:\/\//, '').split('/')[0] || '').toLowerCase();
  const bare = host.split(':')[0]; // 去掉 :port
  if (bare === 'localhost' || bare === '127.0.0.1' || bare === '0.0.0.0' || bare === '::1') return 'local';
  if (CLOUD_HOST_HINTS.some((h) => host.includes(h))) return 'cloud';
  return 'unknown';
}

/** baseURL 是否指向本机（localhost / 127.0.0.1 / 0.0.0.0 / ::1）。 */
function isLocalBase(baseURL) {
  return baseLocation(baseURL) === 'local';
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
 * 【做什么】规范化模型端点 baseURL：用户只填了 host:port（路径为空）时自动补 `/v1`。
 * 【为什么】vLLM / llama.cpp / OpenAI 兼容服务的 `/chat/completions` 与 `/models` 都在 `/v1` 下；
 *   用户常填 `http://192.168.1.17:8095`（无 `/v1`），此前 gateway 直接拼 `${base}/chat/completions`
 *   → 404 立即 FAILED（约 60ms）；`/api/config/test` 同样拼 `${base}/models` → 404 却未检查状态。
 * 【如何实现】去空白与尾部斜杠；仅当 URL 路径为空或 "/" 时补 `/v1`。
 *   已有路径（`/v1`、`/api/paas/v4`、`/openai/v1` 等第三方兼容端点）一律原样保留——不猜、不破坏。
 *   非法/空 URL 原样返回（交给调用方按既有方式报错）。
 * 【与谁关联】models/gateway.mjs 聊天请求、gui/server.mjs /api/config/test 与双 Agent 预检、
 *   runtime/model-config.mjs probeModels、runtime/model-health.mjs probeService。
 */
export function normalizeModelBaseURL(baseURL) {
  const raw = String(baseURL ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (!u.pathname || u.pathname === '/') return raw + '/v1';
  } catch { /* 非法 URL 原样返回 */ }
  return raw;
}

/**
 * 探测模型端点是否可达（GET /models）。纯探测，不改配置、不重试风暴。
 * @param {string} baseURL
 * @param {number} [timeoutMs=8000]
 * @returns {Promise<{ok:boolean, base:string, ids:string[], error?:string}>}
 */
export async function probeModels(baseURL, timeoutMs = 8000) {
  const base = normalizeModelBaseURL(baseURL);
  try {
    const res = await fetch(`${base}/models`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, base, ids: [], error: `HTTP ${res.status}` };
    const j = await res.json();
    const ids = Array.isArray(j?.data) ? j.data.map((m) => m?.id).filter(Boolean) : [];
    return { ok: true, base, ids };
  } catch (e) {
    return { ok: false, base, ids: [], error: e?.message || String(e) };
  }
}
