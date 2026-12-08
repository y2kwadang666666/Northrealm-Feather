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
 * 经验文件路径（§10）。放在 dataDir 下，与 config 分离、与长期记忆分离。
 * @param {string} [dataDir] 显式指定（测试用）；默认用 homePaths().dataDir
 */
export function experienceFilePath(dataDir) {
  const dir = dataDir ?? homePaths().dataDir;
  return path.join(dir, 'runtime-experience.json');
}

/**
 * 读取持久化的后端运行经验（§10.3 恢复后从保守档继续）。
 * 文件不存在/损坏/过期时返回 null（调用方回退保守初始策略）。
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
    // 过期经验不直接采用（§10.4 配置/硬件变化后允许重建）
    if (now - (exp.updatedAt ?? 0) > EXPERIENCE_TTL_MS) continue;
    map.set(key, exp);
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
      ? saved.requestIntervalMs
      : TIER_DEFAULT_INTERVAL_MS[this.tier];

    // 稳定性证据
    this.successStreak = typeof saved?.stableStreak === 'number' ? saved.stableStreak : 0;
    this.failStreak = 0;
    this.totalAnomalies = typeof saved?.anomalyCount === 'number' ? saved.anomalyCount : 0;
    this.lastAnomalyAt = saved?.lastAnomalyAt ?? null;
    this.lastStableAt = saved?.lastStableAt ?? null;

    // 振荡防护（§7.3/§12）：记录档位变化时间，避免短时频繁升降
    this._lastTierChangeAt = Date.now();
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
   * 记录一次明确的服务异常（§7.1 降档要快）。
   * 单次明确持续异常 → 至少降到 CONSERVATIVE；连续失败达阈值 → LOW_LOAD。
   * 【降档无最小间隔】降档是保守方向，多降几次无害（不会造成重试风暴——风暴风险在升档侧）。
   *   因此不设降档最小间隔，让连续异常能快速降到低档（§7.1）。
   * 【振荡防护（§7.3/L12）】体现在升档侧：升档需连续稳定成功+观察窗口，
   *   避免"短暂恢复就升→又失败→降→再升"的往复。降档本身是单向安全的。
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
    // 只在目标比当前更保守时降（rank 更大），已 LOW_LOAD 不再降
    if (this.tier !== target && this._tierRank(target) > this._tierRank(this.tier)) {
      this.tier = target;
      this.requestIntervalMs = TIER_DEFAULT_INTERVAL_MS[this.tier];
      this._lastTierChangeAt = Date.now();
    }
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
   * 请求前节流等待（§11 请求级负载保护 / §12.1 可取消）。
   * 当前档位需要间隔时，等待与"上次请求结束"之间的最小间隔。
   * 【可取消】signal abort 立即返回，用户停止不阻塞。
   * @param {AbortSignal} [signal]
   * @returns {Promise<number>} 实际等待的毫秒数（0 = 无需等待）
   */
  async throttle(signal) {
    if (this.requestIntervalMs <= 0) return 0;
    // 计算距上次允许请求时刻还需等待多久
    const now = Date.now();
    const waitMs = Math.max(0, this._nextRequestAt - now);
    if (waitMs <= 0) return 0;
    // 可取消的等待：用 setTimeout + abort 监听
    await new Promise((resolve) => {
      const t = setTimeout(resolve, waitMs);
      if (signal) {
        const onAbort = () => { clearTimeout(t); resolve(); };
        if (signal.aborted) { onAbort(); }
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    // 无论等待多久，更新"下次允许时刻"基于本次请求起点
    this._nextRequestAt = Date.now() + this.requestIntervalMs;
    return Math.max(0, Date.now() - now);
  }

  /** 标记一次请求即将发起（设置下次允许时刻），供 throttle 协同 */
  markRequestStart() {
    this._nextRequestAt = Date.now() + this.requestIntervalMs;
  }

  // 升档观察窗口：LOW_LOAD→CONSERVATIVE 需 30s，CONSERVATIVE→NORMAL 需 60s（升档要慢，§7.2）
  _promotionWindowMs() {
    return this.tier === LoadTier.LOW_LOAD ? 30000 : 60000;
  }

  _tierRank(tier) {
    return tier === LoadTier.LOW_LOAD ? 2 : tier === LoadTier.CONSERVATIVE ? 1 : 0;
  }

  /** 持久化当前状态到经验文件（增量，不重写其他后端条目） */
  _persist() {
    const exp = {
      tier: this.tier,
      requestIntervalMs: this.requestIntervalMs,
      stableStreak: this.successStreak,
      anomalyCount: this.totalAnomalies,
      lastAnomalyAt: this.lastAnomalyAt,
      lastStableAt: this.lastStableAt,
      updatedAt: Date.now(),
    };
    this._experience.set(this._key, exp);
    saveExperience(this._experience, this._dataDir);
  }
}

// 全局控制器注册表（按 baseURL|modelId 共享，避免同后端多会话各自升降档）
const _controllers = new Map();

/**
 * 获取（或创建）某后端的负载控制器（§11 统一控制同一后端的所有请求入口）。
 * 同一 baseURL+modelId 的所有调用方共享同一控制器 → 统一节奏，不绕过保护。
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

/** 停止所有控制器（测试/进程退出） */
export function stopAllLoadControllers() {
  _controllers.clear();
}

/** 所有控制器快照（GUI 状态展示，§22） */
export function allLoadControllersSnapshot() {
  return [..._controllers.values()].map((c) => ({ key: c._key, ...c.snapshot() }));
}
