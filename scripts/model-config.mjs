/**
 * 【做什么】统一的模型配置解析：所有真实模型调用与探测（CLI / probe / benchmark /
 *   verify 系列 / 发行配置）共享同一个解析入口，消除"每个脚本各自硬编码默认端口"的根因。
 * 【为什么存在】NRF-WO-007-A §3.1：此前 13 个脚本各自写
 *   `process.env.FEATHER_BASE || 'http://127.0.0.1:8085/v1'`，其中 probe 一度硬编码 8000，
 *   导致"不带 FEATHER_BASE 时落到错误端口、误报服务不可达"。根因是**没有统一配置来源**，
 *   各入口各自猜测端口。本模块把解析收敛到一处，端点只能来自**显式配置**
 *   （命令行参数 > FEATHER_* 环境变量 > config/feather.json），不再各自猜端口。
 * 【如何实现】
 *   - 取值优先级与 CLI loadConfig 完全一致：cliArgs > env > config file > （可选默认）。
 *   - config file 路径：FEATHER_CONFIG 环境变量 > homePaths().configFile（runtime/appRoot 推导）。
 *   - `allowDefault`：CLI 作为产品入口可传 true（保留 8085 兜底，面向通用用户）；
 *     验证/探测脚本应传 false —— 无任何有效配置时返回 configured:false，
 *     由调用方**明确提示需要配置模型**，而不是静默落到某个猜测端口（§3.1 禁止自行猜测端口）。
 * 【与谁关联】被 cli/main.mjs（loadConfig 的模型部分）与 scripts/* 复用；
 *   依赖 runtime/appRoot 的 resolveHome/homePaths 推导 config 路径。
 * 【不可破坏的约定】
 *   - 不改变 CLI 既有行为（CLI 仍保留 8085 默认，向后兼容）。
 *   - 不读密钥进日志；apiKey 仅内存传递。
 *   - 本模块纯解析，不发任何网络请求。
 */

import fs from 'node:fs';
import path from 'node:path';
import { homePaths, resolveHome } from '../runtime/appRoot.mjs';

/** 通用端点兜底（仅 allowDefault:true 时使用，与 CLI 入口一致）。 */
const FALLBACK_BASE = 'http://127.0.0.1:8085/v1';
const FALLBACK_MODEL = '';

/**
 * 读取模型配置文件（config/feather.json）。
 * @returns {{baseURL?,model?,apiKey?,contextWindow?,maxOutputTokens?,temperature?}}
 */
function readConfigFile() {
  const cfgPath = process.env.FEATHER_CONFIG
    ? path.resolve(process.env.FEATHER_CONFIG)
    : homePaths(resolveHome().home).configFile;
  if (!fs.existsSync(cfgPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch {
    // 解析失败不抛（配置损坏由 CLI 的 loadConfig 负责报错退出）；这里返回空让调用方走 env/默认
    return {};
  }
}

/**
 * 统一的模型配置解析。
 * @param {object} [opts]
 * @param {string} [opts.cliBase]   命令行传入的 base（最高优先级）
 * @param {string} [opts.cliModel]  命令行传入的 model
 * @param {boolean} [opts.allowDefault=false] 是否允许无有效配置时落到通用默认端点。
 *                 CLI 产品入口传 true；验证/探测脚本传 false（无配置则明确提示）。
 * @returns {{
 *   configured: boolean,
 *   baseURL: string,
 *   model: string,
 *   apiKey: string,
 *   contextWindow: number,
 *   maxOutputTokens: number,
 *   temperature: number,
 *   source: 'cli'|'env'|'config'|'default'|'none',
 *   configPath?: string,
 *   hint?: string,   // configured=false 时给出的明确提示
 * }}
 */
export function resolveModelConfig({ cliBase, cliModel, allowDefault = false } = {}) {
  const cfg = readConfigFile();
  const cfgPath = process.env.FEATHER_CONFIG
    ? path.resolve(process.env.FEATHER_CONFIG)
    : homePaths(resolveHome().home).configFile;

  const envBase = process.env.FEATHER_BASE;
  const envModel = process.env.FEATHER_MODEL;

  // 优先级：cli > env > config > (default)
  let baseURL = cliBase || envBase || cfg.baseURL || '';
  let model = cliModel || envModel || cfg.model || '';
  let source = 'none';
  if (cliBase || cliModel) source = 'cli';
  else if (envBase || envModel) source = 'env';
  else if (cfg.baseURL || cfg.model) source = 'config';

  // 无有效配置时的处理（§3.1：禁止自行猜测端口）
  if (!baseURL) {
    if (allowDefault) {
      baseURL = FALLBACK_BASE;
      model = model || FALLBACK_MODEL;
      source = 'default';
      return {
        configured: true, baseURL, model,
        apiKey: process.env.FEATHER_KEY || cfg.apiKey || '',
        contextWindow: Number(cfg.contextWindow || 32768),
        maxOutputTokens: Number(cfg.maxOutputTokens || 4096),
        temperature: Number(cfg.temperature ?? 0),
        source, configPath: cfgPath,
      };
    }
    // 明确提示，不猜端口
    return {
      configured: false,
      baseURL: '', model,
      apiKey: '',
      contextWindow: 32768, maxOutputTokens: 4096, temperature: 0,
      source: 'none', configPath: cfgPath,
      hint: '未配置模型端点。请设置 FEATHER_BASE（如 http://127.0.0.1:8085/v1）' +
        `或在 ${cfgPath} 中填写 baseURL/model。`,
    };
  }

  return {
    configured: true,
    baseURL,
    model: model || '',
    apiKey: process.env.FEATHER_KEY || cfg.apiKey || '',
    contextWindow: Number(cfg.contextWindow || 32768),
    maxOutputTokens: Number(cfg.maxOutputTokens || 4096),
    temperature: Number(cfg.temperature ?? 0),
    source, configPath: cfgPath,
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
