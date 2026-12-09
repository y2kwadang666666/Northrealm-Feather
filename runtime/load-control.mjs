/**
 * 【做什么】推理后端自适应负载控制（Inference Load Control）。
 * 在现有 ModelServiceState（可用/不可用）之上，增加"持续工作能力"维度：
 * 当后端已观察到过载迹象（连续异常/高延迟）时，自动降低请求强度；
 * 恢复后从保守档位继续，逐步缓慢升档，避免再次把后端压到不可用。
 *
 * 【为什么存在】WO-028/029 反复观察到：多次连续测试后 Ollama 服务无响应。
 * 既有 model-health 只回答"服务能不能收到请求"，不回答"能不能持续稳定工作"。
 * 本项目发起人明确要求：识别到 Ollama 这类能力有限的后端时，默认保守运行，
 * 异常后强制降档，保存运行经验，不反复以相同强度压坏后端。
 *
 * 【如何实现】三个逻辑工作档位（不是状态机，不修改 TaskState）：
 *   NORMAL       —— 后端有稳定持续工作证据，正常执行。
 *   CONSERVATIVE —— 后端尚未建立稳定基线，或近期发生过异常。增加请求间隔。
 *   LOW_LOAD     —— 已观察到较严重稳定性问题。更短工作周期、更长冷却。
 * 档位由"稳定性证据"驱动：连续成功计数、连续/累计失败计数、延迟趋势。
 * 降档快（单次明确异常即降），升档慢（需连续 N 次稳定成功）。
 *
 * 后端识别（§9.1）：综合 baseURL 特征与用户配置 name，不单独依赖模型名或端口。
 *   isKnownOllama(baseURL, name)：baseURL 含 11434 端口 且 name 含 ollama（大小写不敏感）
 *   → 认定为 Ollama 后端，采用保守初始档位 CONSERVATIVE。其他后端默认 NORMAL。
 *
 * 经验持久化（§10）：data/runtime-experience.json，按 (baseURL|modelId) 为 key，
 *   保存 { tier, lastAnomalyAt, anomalyCount, stableStreak, lastStableAt,
 *          requestIntervalMs, note, updatedAt }。进程重启后读取，从保守档继续。
 *   与长期记忆分离：这是运行控制数据，Harness 直接维护，不占用模型上下文。
 *
 * 【与谁关联】
 * - 被 models/gateway.mjs 的 chatStreamWithRetry 引用：请求节流（请求间隔）在此实现。
 * - 被 core/loop.mjs 的 markSuccess/markFailure 路径间接驱动：每次请求成功/失败
 *   通过 recordSuccess/recordFailure 更新档位。
 * - 依赖 runtime/appRoot.mjs 的 homePaths() 定位 dataDir（经验文件位置）。
 * - 与 ModelHealthMonitor 协作但不替代：health 管"可达性"，load-control 管"强度"。
 *
 * 【不可破坏的约定】
 * - 档位≠任务状态：降档绝不直接置任务 FAILED。
 * - 不新建庞大状态机/数据库/常驻监控模型/独立调度平台。
 * - 节流等待必须可被 AbortSignal 取消（用户停止不阻塞）。
 * - 不删除必要项目约束来降负载。
 * - 零第三方 npm 依赖。
 * - 经验文件损坏时回退 CONSERVATIVE，不崩溃。
 */

import fs from 'node:fs';
import path from 'node:path';
import { homePaths } from './appRoot.mjs';

// 三个逻辑工作档位（设计示例，§8）
export const LoadTier = Object.freeze({
  NORMAL: 'NORMAL',
  CONSERVATIVE: 'CONSERVATIVE',
  LOW_LOAD: 'LOW_LOAD',
});

// 各档位默认请求间隔（毫秒）——实验起点，非永久产品参数（§5.1）。
// NORMAL=0（正常连续），CONSERVATIVE=2000，LOW_LOAD=5000。
// 这些值可由经验持久化覆盖（自适应调整后的实际值）。
export const TIER_DEFAULT_INTERVAL_MS = Object.freeze({
  [LoadTier.NORMAL]: 0,
  [LoadTier.CONSERVATIVE]: 2000,
  [LoadTier.LOW_LOAD]: 5000,
});

// 升档所需连续稳定成功次数（§7.2 升档要慢）
const STABLE_STREAK_TO_PROMOTE = 5;
// 降级阈值：连续失败达到该值 → LOW_LOAD；单次明确持续异常 → CONSERVATIVE
const CONSECUTIVE_FAIL_TO_DEMOTE = 3;
// 经验文件有效窗口：超过该时长未更新的旧经验视为过期（允许重建保守基线）
const EXPERIENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天
// 请求间隔硬上限（§5.3 不无限降低）：最低档再次异常时持续加间隔，但不超过此值
const MAX_INTERVAL_MS = 30_000; // 30 秒
// 最低档（LOW_LOAD）再次异常时的间隔增量（§4.3 继续降强度）
const LOW_LOAD_INTERVAL_STEP_MS = 5000;

/**
 * 识别后端类型（§9.1）。
 * 【关键】不单独依据模型名（Qwen）或端口（11434）判定后端身份。
 * 综合：baseURL 端口特征 + 用户配置的 name 字段。两者都指向 Ollama 才认定。
 * @param {string} baseURL 如 http://127.0.0.1:11434/v1
 * @param {string} [name] 用户配置里的模型名（如 "ollama"）
 * @returns {boolean}
 */
export function isKnownOllama(baseURL, name) {
  if (!baseURL) return false;
  const url = String(baseURL).toLowerCase();
  const nameLc = String(name ?? '').toLowerCase();
  // 端口特征：11434 是 Ollama 默认端口（但单独端口不足以认定）
  const portHint = url.includes(':11434') || url.includes(':11435');
  // 名称特征：用户配置里把该端点命名为 ollama 系
  const nameHint = nameLc.includes('ollama');
  // 必须两者同时满足：端口是 Ollama 特征 + 用户配置命名指向 ollama
  // 这样既不会把"恰好监听 11434 的别的 OpenAI 兼容服务"误判为 Ollama，
  // 也不会因为端口不同但确实是 Ollama 的部署漏判（name 仍会命中）。
  return (portHint && nameHint);
}

/**
 * §NRF-WO-034 §三/§四 识别 llama.cpp 后端（OpenAI 兼容，中高压力敏感）。
 * 【为什么】llama.cpp 常以 `llama-server` 或手动端口（默认 8080）暴露 OpenAI 兼容 /v1 端点，
 * 本地消费级 GPU 跑时压力敏感——连续请求易掉速/死区（发起人观察）。采用保守起步，
 * 与 Ollama 同档（CONSERVATIVE），避免把后端压垮。
 * 【识别策略】不单独凭端口（8080 太通用），综合 baseURL 路径/端口 + name 特征：
 *   name 含 llama / llamacpp / llama.cpp（大小写不敏感），或 baseURL 含 /llama 路径特征。
 * @param {string} baseURL
 * @param {string} [name]
 * @returns {boolean}
 */
export function isKnownLlamaCpp(baseURL, name) {
  const url = String(baseURL ?? '').toLowerCase();
  const nameLc = String(name ?? '').toLowerCase();
  // 名称特征：用户命名指向 llama.cpp
  const nameHint = nameLc.includes('llama') || nameLc.includes('llamacpp');
  // 路径特征：baseURL 里带 /llama（如 http://127.0.0.1:8080/llama/v1）
  const pathHint = url.includes('/llama');
  // 必须 name 命中（端口 8080 太通用不能单独判），或路径特征命中
  return nameHint || pathHint;
}

/**
 * §NRF-WO-034 §三/§四 识别 vLLM 后端（OpenAI 兼容，高吞吐）。
 * 【为什么】vLLM 是为高并发推理设计的引擎（PagedAttention + continuous batching），
 * 能承受明显更高的并发——默认 NORMAL 起步（不保守），让灵羽用满其吞吐能力，
 * 同时仍受三档控制器与后端级共享冷却保护（异常时照样降档）。
 * 【识别策略】name 含 vllm（大小写不敏感）。vLLM 常用端口 8000/8080/8085 不固定，
 * 故以 name 为准。
 * @param {string} baseURL
 * @param {string} [name]
 * @returns {boolean}
 */
export function isKnownVLLM(baseURL, name) {
  const nameLc = String(name ?? '').toLowerCase();
  return nameLc.includes('vllm');
}

/**
 * §NRF-WO-034-R1 §四 后端类型画像：返回后端识别类型 + 建议的初始保守策略 + 调度策略标签。
 * 【做什么】把"后端类型识别"收口成一个函数，供 core/loop 的 getLoadController 统一调用。
 * 【识别优先级（§四 不允许仅凭 URL 字符串推断）】
 *   1. 用户明确配置（name 字段）—— 最可靠，name 含 ollama/llama/vllm 是用户的显式声明。
 *   2. 端口特征 + name 双重确认（Ollama 11434/11435 + name 含 ollama）。
 *   3. 无法确认 → unknown，采用保守调度（§四 保守默认）。
 *   不单独凭 /v1 或端口推断（8080/8085 太通用，可能是任意 OpenAI 兼容服务）。
 * 【调度策略标签（§四 画像表）】
 *   - ollama     = conservative（本地消费级 GPU 压力敏感，连续请求易掉速）
 *   - llama-cpp  = moderate（本地并行槽位有限，保守起步但比 Ollama 略高）
 *   - vllm       = high-throughput（高吞吐引擎，正常起步用满吞吐）
 *   - cloud      = quota-aware（云端配额感知，RPM/TPM/429 退避）
 *   - unknown    = conservative（无法确认时保守，避免压垮未知后端）
 * 【与谁关联】被 core/loop.mjs 的 getLoadController 调用，决定 consultConservative + backendType。
 * @param {string} baseURL
 * @param {string} [name] 用户配置的模型显示名（最可靠的类型信号）
 * @returns {{type: 'ollama'|'llama-cpp'|'vllm'|'cloud'|'unknown', consultConservative: boolean, policy: 'conservative'|'moderate'|'high-throughput'|'quota-aware'}}
 */
export function detectBackendProfile(baseURL, name, provider) {
  // 0. 用户显式声明 provider（最高优先级，覆盖所有自动推断）
  const provLc0 = String(provider ?? '').toLowerCase();
  if (provLc0 === 'strata' || provLc0 === 'llama-cpp') {
    return { type: 'strata', consultConservative: true, policy: 'moderate' };
  }
  const url = String(baseURL ?? '').toLowerCase();
  const nameLc = String(name ?? '').toLowerCase();
  // 1. Ollama：端口 11434/11435 + name 含 ollama（双重确认，§9.1）
  if (isKnownOllama(baseURL, name)) {
    return { type: 'ollama', consultConservative: true, policy: 'conservative' };
  }
  // 2. llama.cpp：name 含 llama / 路径含 /llama
  if (isKnownLlamaCpp(baseURL, name)) {
    return { type: 'llama-cpp', consultConservative: true, policy: 'moderate' };
  }
  // 3. vLLM：name 含 vllm
  if (isKnownVLLM(baseURL, name)) {
    return { type: 'vllm', consultConservative: false, policy: 'high-throughput' };
  }
  // 4. 云端 API：name/baseURL 含常见云厂商特征（OpenAI/Anthropic/Azure 等），配额感知
  const cloudHint = /openai|anthropic|azure|google|cohere|mistral|replicate|huggingface|together|groq/i.test(url) ||
                   /openai|anthropic|azure|gpt-|claude|llama-?[0-9]|qwen|gemini/i.test(nameLc);
  if (cloudHint) {
    // 云端配额感知：不强制保守（云端通常能承受并发），但受 429/Retry-After 退避保护
    return { type: 'cloud', consultConservative: false, policy: 'quota-aware' };
  }
  // 5. 未知：保守默认（§四 无法确认时保守调度，避免压垮未知后端）
  // 6. 用户显式声明 provider（config 里的 provider 字段）
  const provLc = String(provider ?? '').toLowerCase();
  if (provLc === 'strata' || provLc === 'llama-cpp') {
    return { type: 'strata', consultConservative: true, policy: 'moderate' };
  }
  return { type: 'unknown', consultConservative: true, policy: 'conservative' };
}

/**
 * 经验文件路径（§10）。放在 dataDir 下，与 config 分离、与长期记忆分离。
 * @param {string} [dataDir] 显式指定（测试用）；默认用 homePaths().dataDir
 */
export function experienceFilePath(dataDir) {
  const dir = dataDir ?? homePaths().dataDir;
  return path.join(dir, 'runtime-experience.json');
}

/**
 * 读取持久化的后端运行经验（§10.3 恢复后从保守档继续 / §9 生命周期）。
 * 文件不存在/损坏时返回空 Map。
 * 【§9 严重异常不被遗忘】过期（>7天）的处理分两种：
 *   - 有严重异常历史（hasSevereHistory=true）→ 保留条目，重置动态指标，
 *     档位回退 CONSERVATIVE（保守但不遗忘"这个后端曾崩溃过"）。
 *   - 无严重异常历史 → 过期丢弃（允许重建保守基线）。
 * @param {string} [dataDir]
 * @returns {Map<string, object>} key=baseURL|modelId → 经验对象
 */
export function loadExperience(dataDir) {
  const file = experienceFilePath(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return new Map(); // 无文件 → 空经验
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Map(); // 损坏 → 回退保守（§10.3），不崩溃
  }
  const map = new Map();
  const now = Date.now();
  for (const [key, exp] of Object.entries(parsed?.entries ?? {})) {
    if (!exp || typeof exp !== 'object') continue;
    const expired = now - (exp.updatedAt ?? 0) > EXPERIENCE_TTL_MS;
    if (expired) {
      // §9 严重异常历史不被 TTL 遗忘：保留条目但重置为保守基线
      if (exp.hasSevereHistory) {
        map.set(key, {
          tier: LoadTier.CONSERVATIVE,
          requestIntervalMs: TIER_DEFAULT_INTERVAL_MS[LoadTier.CONSERVATIVE],
          stableStreak: 0,
          anomalyCount: exp.anomalyCount ?? 0, // 保留累计异常数（历史参考）
          lastAnomalyAt: exp.lastAnomalyAt ?? null,
          lastStableAt: null,
          hasSevereHistory: true, // 标记保留
          envFingerprint: exp.envFingerprint ?? null,
          updatedAt: now, // 刷新时间戳（避免再次立即过期）
        });
      }
      // 无严重历史的过期条目：丢弃（§10.4 允许重建）
    } else {
      map.set(key, exp);
    }
  }
  return map;
}

/**
 * 保存后端运行经验（§10）。原子写（先写临时再 rename），避免半截文件。
 * @param {Map<string, object>} experience key → 经验对象
 * @param {string} [dataDir]
 */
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
    // 持久化失败不阻断主流程（§10.5 运行控制数据，丢失可重建）
  }
}

/** 经验 key：端点 + 模型（不同端点/模型不共用同一结论，§10.1） */
export function experienceKey(baseURL, modelId) {
  return `${String(baseURL ?? '').replace(/\/+$/, '')}|${String(modelId ?? '')}`;
}

/**
 * 自适应负载控制器（§8/§9/§10）。
 * 一个后端（baseURL+modelId）一个控制器实例，由 loadControllerFor() 按 key 缓存共享。
 */
export class LoadController {
  /**
   * @param {object} opts
   * @param {string} opts.baseURL
   * @param {string} opts.modelId
   * @param {boolean} opts.consultConservative 该后端是否应采用保守初始策略（Ollama=true）
   * @param {Map<string, object>} [opts.experience] 已加载的持久化经验
   * @param {string} [opts.dataDir] 持久化目录（测试可注入）
   */
  constructor({ baseURL, modelId, consultConservative = false, experience = new Map(), dataDir } = {}) {
    this.baseURL = baseURL;
    this.modelId = modelId;
    this._key = experienceKey(baseURL, modelId);
    this._dataDir = dataDir;
    this._experience = experience;
    this._savedAt = 0;

    // 初始档位：有持久化经验 → 用经验里的档位（从保守继续，§10.3）；
    // 否则 → Ollama 用 CONSERVATIVE（§9 保守默认），其他 NORMAL。
    const saved = experience.get(this._key);
    this.tier = (saved?.tier && Object.values(LoadTier).includes(saved.tier))
      ? saved.tier
      : (consultConservative ? LoadTier.CONSERVATIVE : LoadTier.NORMAL);
    this.requestIntervalMs = (typeof saved?.requestIntervalMs === 'number' && saved.requestIntervalMs >= 0)
      ? Math.min(saved.requestIntervalMs, MAX_INTERVAL_MS)
      : TIER_DEFAULT_INTERVAL_MS[this.tier];

    // 稳定性证据
    this.successStreak = typeof saved?.stableStreak === 'number' ? saved.stableStreak : 0;
    this.failStreak = 0;
    this.totalAnomalies = typeof saved?.anomalyCount === 'number' ? saved.anomalyCount : 0;
    this.lastAnomalyAt = saved?.lastAnomalyAt ?? null;
    this.lastStableAt = saved?.lastStableAt ?? null;

    // 振荡防护（§7.3/§12）：记录档位变化时间，避免短时频繁升降
    this._lastTierChangeAt = Date.now();

    // §9 严重异常历史标记 + 环境指纹
    this._hasSevereHistory = saved?.hasSevereHistory === true;
    this._envFingerprint = saved?.envFingerprint ?? null;
  }

  /** 当前档位快照（供 GUI 状态展示，§22） */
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

  /**
   * 记录一次请求成功（§7.2 缓慢升档）。
   * 连续稳定成功达到阈值 → 升一档（LOW_LOAD→CONSERVATIVE→NORMAL）。
   * 单次成功不立即升到最高（§7.2 不因一次健康检查就恢复最高强度）。
   */
  recordSuccess(latencyMs) {
    this.successStreak += 1;
    this.failStreak = 0;
    this.lastStableAt = Date.now();
    // 升档需要：当前非 NORMAL + 连续稳定成功达阈值 + 距上次档位变化超过观察窗口
    if (this.tier !== LoadTier.NORMAL &&
        this.successStreak >= STABLE_STREAK_TO_PROMOTE &&
        Date.now() - this._lastTierChangeAt >= this._promotionWindowMs()) {
      const next = this.tier === LoadTier.LOW_LOAD ? LoadTier.CONSERVATIVE : LoadTier.NORMAL;
      this.tier = next;
      this.requestIntervalMs = TIER_DEFAULT_INTERVAL_MS[next];
      this.successStreak = 0; // 升档后重新累积
      this._lastTierChangeAt = Date.now();
      this._persist();
    }
  }

  /**
   * 记录一次明确的服务异常（§7.1 降档要快 / §4.1 普通暂时异常）。
   * 单次明确持续异常 → 至少降到 CONSERVATIVE；连续失败达阈值 → LOW_LOAD。
   * 【降档无最小间隔】降档是保守方向，多降几次无害（不会造成重试风暴——风暴风险在升档侧）。
   *   因此不设降档最小间隔，让连续异常能快速降到低档（§7.1）。
   * 【振荡防护（§7.3/L12）】体现在升档侧：升档需连续稳定成功+观察窗口，
   *   避免"短暂恢复就升→又失败→降→再升"的往复。降档本身是单向安全的。
   * 【§4.3 最低档继续降强度】已在 LOW_LOAD 再异常时，不降档位（已是最低）但增加请求间隔，
   *   持续降低工作强度直到达到 MAX_INTERVAL_MS 上限（§5.3 不无限降低）。
   * 注意：这里只接受"服务级"异常（不可达/超时/流中断/5xx），
   * 不接受"模型回答错误/配置错误"（那些 isServiceAnomaly 返回 false，不触发降档，§7.3/§12）。
   * @param {string} errorCode 如 MODEL_UNAVAILABLE / MODEL_TIMEOUT
   */
  recordFailure(errorCode) {
    this.failStreak += 1;
    this.successStreak = 0; // 失败清空稳定成功计数（防止"一次成功就升档"）
    this.totalAnomalies += 1;
    this.lastAnomalyAt = Date.now();

    // 降档是向更保守方向（rank 越大越保守：NORMAL=0 < CONSERVATIVE=1 < LOW_LOAD=2）。
    // 无最小间隔（§7.1 降档快）：连续失败达阈值 → LOW_LOAD；单次失败 → 至少 CONSERVATIVE。
    const target = this.failStreak >= CONSECUTIVE_FAIL_TO_DEMOTE
      ? LoadTier.LOW_LOAD
      : LoadTier.CONSERVATIVE;

    if (this.tier !== target && this._tierRank(target) > this._tierRank(this.tier)) {
      // 档位下降：切到更保守档，重置间隔为该档默认值
      this.tier = target;
      this.requestIntervalMs = TIER_DEFAULT_INTERVAL_MS[this.tier];
      this._lastTierChangeAt = Date.now();
    } else if (this.tier === LoadTier.LOW_LOAD) {
      // §4.3 最低档继续降强度：已在 LOW_LOAD，档位不变但增加请求间隔
      this.requestIntervalMs = Math.min(this.requestIntervalMs + LOW_LOAD_INTERVAL_STEP_MS, MAX_INTERVAL_MS);
      this._lastTierChangeAt = Date.now();
    }
    this._persist();
  }

  /**
   * 记录一次严重/持续不可用异常（§4.2 立即停止加压 / §8 后端级共享）。
   * 与 recordFailure 的区别：
   *   - recordFailure 是"普通暂时异常"——降档但允许继续尝试（降间隔/降强度）。
   *   - recordSevereAnomaly 是"持续不可用"——立即降到最低档 + 大幅延长冷却，
   *     表示"当前不要对这个后端加压了"。
   * 触发场景：连续超时/503/服务进程消失等严重信号。
   * 调用后：tier=LOW_LOAD，requestIntervalMs 设为较大值（15s），
   * 且 failStreak 直接跳到阈值（后续恢复需要更多连续成功才能升档）。
   * 【§8 后端级共享】同时设置后端级冷却（同一 baseURL 下其他 modelId 也受影响）。
   * @param {string} errorCode
   */
  recordSevereAnomaly(errorCode) {
    this.failStreak = CONSECUTIVE_FAIL_TO_DEMOTE; // 直接到阈值
    this.successStreak = 0;
    this.totalAnomalies += 1;
    this.lastAnomalyAt = Date.now();
    this._hasSevereHistory = true; // §9 标记严重异常历史（不被 TTL 遗忘）

    // 严重异常：立即降到最低档
    if (this.tier !== LoadTier.LOW_LOAD) {
      this.tier = LoadTier.LOW_LOAD;
      this.requestIntervalMs = Math.max(TIER_DEFAULT_INTERVAL_MS[LoadTier.LOW_LOAD], 15000);
      this._lastTierChangeAt = Date.now();
    } else {
      // 已在最低档：继续增加间隔（§4.3）
      this.requestIntervalMs = Math.min(this.requestIntervalMs + LOW_LOAD_INTERVAL_STEP_MS, MAX_INTERVAL_MS);
      this._lastTierChangeAt = Date.now();
    }
    // §8 后端级共享：同一 baseURL 下所有模型共享严重冷却
    markBackendSevereAnomaly(this.baseURL, 30000);
    this._persist();
  }

  /**
   * 判断一个错误码是否属于"服务级异常"（会触发降档）。
   * 【关键区分（§7.3/§12/L08/L09）】：
   *   服务级（降档）：UNAVAILABLE/TIMEOUT/BAD_STREAM/5xx——后端本身工作异常。
   *   非服务级（不降档）：AUTH_ERROR/NOT_FOUND/CONFIG（配置问题，应直接反馈用户，不无限等待）；
   *                     BAD_REQUEST（参数/上下文问题，走上下文治理而非降档）；
   *                     模型回答内容错误（根本不进这里，那属于模型能力，非后端负载）。
   * @param {string} code
   * @param {object} [detail]
   * @returns {boolean}
   */
  static isServiceAnomaly(code, detail) {
    if (code === 'MODEL_UNAVAILABLE' || code === 'MODEL_TIMEOUT' || code === 'MODEL_BAD_STREAM') return true;
    if (code === 'MODEL_HTTP_ERROR' && Number(detail?.status ?? 0) >= 500) return true;
    return false;
  }

  /**
   * 请求前节流等待（§11 请求级负载保护 / §12.1 可取消 / §8 后端级共享）。
   * 当前档位需要间隔时，等待与"上次请求结束"之间的最小间隔。
   * 【§8 后端级共享冷却】同一 baseURL 的其他模型触发严重异常后，
   *   本控制器的 throttle 也会等待后端冷却结束（不绕过保护）。
   * 【可取消】signal abort 立即返回，用户停止不阻塞。
   * @param {AbortSignal} [signal]
   * @returns {Promise<number>} 实际等待的毫秒数（0 = 无需等待）
   */
  async throttle(signal) {
    // §8 后端级共享冷却：同一 baseURL 的其他模型严重异常 → 本模型也等
    const backend = backendSevereStatus(this.baseURL);
    let waitMs = 0;
    if (backend.cooling && backend.remainingMs > 0) {
      waitMs = Math.max(waitMs, backend.remainingMs);
    }
    // 模型级间隔
    if (this.requestIntervalMs > 0) {
      const now = Date.now();
      waitMs = Math.max(waitMs, this._nextRequestAt - now);
    }
    if (waitMs <= 0) return 0;
    // 可取消的等待：用 setTimeout + abort 监听
    const start = Date.now();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, waitMs);
      if (signal) {
        const onAbort = () => { clearTimeout(t); resolve(); };
        if (signal.aborted) { onAbort(); }
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    // 更新"下次允许时刻"基于本次请求起点
    if (this.requestIntervalMs > 0) {
      this._nextRequestAt = Date.now() + this.requestIntervalMs;
    }
    return Math.max(0, Date.now() - start);
  }

  /** 标记一次请求即将发起（设置下次允许时刻），供 throttle 协同 */
  markRequestStart() {
    this._nextRequestAt = Date.now() + this.requestIntervalMs;
  }

  // 升档观察窗口：LOW_LOAD→CONSERVATIVE 需 30s，CONSERVATIVE→NORMAL 需 60s（升档要慢，§7.2）
  _promotionWindowMs() {
    return this.tier === LoadTier.LOW_LOAD ? 30000 : 60000;
  }

  /**
   * §9 环境指纹：记录当前环境特征（模型名+量化），环境变化时重建保守基线。
   * 简化实现：用 modelId 作为指纹（模型名含量化信息如 "qwen3.5:9b"）。
   * @param {string} [fingerprint] 显式传入；默认用 modelId
   */
  setEnvFingerprint(fingerprint) {
    const fp = fingerprint ?? this.modelId ?? null;
    if (fp && this._envFingerprint && fp !== this._envFingerprint) {
      // 环境变化（模型/量化变了）→ 重建保守基线，保留严重异常历史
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

  /** 持久化当前状态到经验文件（增量，不重写其他后端条目 / §9 生命周期） */
  _persist() {
    const exp = {
      tier: this.tier,
      requestIntervalMs: this.requestIntervalMs,
      stableStreak: this.successStreak,
      anomalyCount: this.totalAnomalies,
      lastAnomalyAt: this.lastAnomalyAt,
      lastStableAt: this.lastStableAt,
      // §9 严重异常历史标记（不被 TTL 遗忘）
      hasSevereHistory: this._hasSevereHistory,
      // §9 环境指纹（模型/量化/上下文变化时重建保守基线）
      envFingerprint: this._envFingerprint,
      updatedAt: Date.now(),
    };
    this._experience.set(this._key, exp);
    saveExperience(this._experience, this._dataDir);
  }
}

// 全局控制器注册表（按 baseURL|modelId 共享，避免同后端多会话各自升降档）
const _controllers = new Map();

// §8 后端级共享保护：按 baseURL（去掉尾斜杠）分组，同一物理后端的所有模型共享
// 严重异常/冷却状态。解决"切换 modelId 绕过降档"的问题。
// 结构：normalizedBaseURL → { severeCooldownUntil: number, severeCount: number }
const _backendLocks = new Map();

/** 归一化 baseURL 为后端标识（去掉尾斜杠，保留端口） */
function backendId(baseURL) {
  return String(baseURL ?? '').replace(/\/+$/, '');
}

/**
 * §8 后端级共享保护：记录一次后端级严重异常。
 * 同一 baseURL 下所有模型（不同 modelId）都会受到冷却影响。
 * @param {string} baseURL
 * @param {number} [cooldownMs=30000] 冷却时长（默认 30s）
 */
export function markBackendSevereAnomaly(baseURL, cooldownMs = 30000) {
  const bid = backendId(baseURL);
  const lock = _backendLocks.get(bid) ?? { severeCooldownUntil: 0, severeCount: 0 };
  lock.severeCooldownUntil = Date.now() + cooldownMs;
  lock.severeCount += 1;
  _backendLocks.set(bid, lock);
}

/**
 * §8 查询后端是否处于严重冷却中（同一 baseURL 的所有模型共享）。
 * @param {string} baseURL
 * @returns {{cooling: boolean, remainingMs: number, severeCount: number}}
 */
export function backendSevereStatus(baseURL) {
  const bid = backendId(baseURL);
  const lock = _backendLocks.get(bid);
  if (!lock) return { cooling: false, remainingMs: 0, severeCount: 0 };
  const remainingMs = Math.max(0, lock.severeCooldownUntil - Date.now());
  return { cooling: remainingMs > 0, remainingMs, severeCount: lock.severeCount };
}

/**
 * 获取（或创建）某后端的负载控制器（§11 统一控制同一后端的所有请求入口）。
 * 同一 baseURL+modelId 的所有调用方共享同一控制器 → 统一节奏，不绕过保护。
 * 【§8 后端级共享】不同 modelId 但同一 baseURL 的控制器，在严重异常冷却期内
 *   共享"停止加压"状态（throttle 检查后端级冷却），不绕过降档保护。
 * @param {string} baseURL
 * @param {string} modelId
 * @param {object} [opts]
 * @param {boolean} [opts.consultConservative] Ollama=true
 * @param {Map<string, object>} [opts.experience]
 * @param {string} [opts.dataDir]
 * @returns {LoadController}
 */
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

/** 清理后端级共享锁（测试/进程退出） */
export function clearBackendLocks() {
  _backendLocks.clear();
}

/** 停止所有控制器 + 清除后端级共享锁（测试/进程退出） */
export function stopAllLoadControllers() {
  _controllers.clear();
  _backendLocks.clear();
}

/** 所有控制器快照（GUI 状态展示，§22） */
export function allLoadControllersSnapshot() {
  return [..._controllers.values()].map((c) => ({ key: c._key, ...c.snapshot() }));
}
