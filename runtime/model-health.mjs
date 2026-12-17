/**
 * 【做什么】模型服务可用性管理（Model Service Health）。
 * 独立于 Agent 进程、用户会话、任务生命周期，专门管理"模型服务当前是否可用"这一维度。
 * 消费级本地模型服务间歇性在线/离线是正常场景，灵羽必须适应而非崩溃。
 *
 * 【为什么存在】此前模型服务不可用时，Gateway 重试耗尽后任务直接 FAILED，
 * 用户必须手动重发。本轮将"模型不可用→任务等待→服务恢复→自动继续"
 * 纳入核心研发范围（ /）。
 *
 * 【如何实现】
 * - ModelServiceState：AVAILABLE / UNAVAILABLE / DEGRADED / CHECKING / UNCONFIGURED / CONFIG_ERROR
 * - ModelHealthMonitor：单例式监测器，按模型 baseURL 分组，低开销持续监测。
 * 可用时复用正常请求结果更新（零额外探测）；不可用时退避重连（3s→30s 上限）。
 * - probeService：低成本探测 /v1/models（不发生成请求），用于初始探测与恢复确认。
 * - 同一 baseURL 的所有会话共享同一健康状态，避免探测风暴。
 *
 * 【与谁关联】
 * - 被 core/loop.mjs 引用：重试耗尽后查询健康状态决定是否进入 WAITING。
 * - 被 gui/server.mjs 引用：SSE 推送模型服务状态变化。
 * - 依赖 models/gateway.mjs 的 chatStream（探测用真实 HTTP 调用）。
 * - 与 TaskState 分离：模型服务状态≠任务状态，不修改任务状态机。
 *
 * 【不可破坏的约定】
 * - 不建设独立的大型服务管理平台。
 * - 不持续发送无意义生成请求作为心跳。
 * - 同一 baseURL 共享健康状态，多会话不分别高频探测。
 * - 模型名称变化时不得静默选择其他模型。
 * - 零第三方 npm 依赖。
 */

import { ErrorCode, FeatherError } from '../core/contracts.mjs';
import { normalizeModelBaseURL } from './model-config.mjs';

// 模型服务状态（与 TaskState 完全分离）
export const ModelServiceState = Object.freeze({
  UNCONFIGURED: 'UNCONFIGURED',   // 尚未配置
  CHECKING: 'CHECKING',           // 正在检查
  AVAILABLE: 'AVAILABLE',         // 当前服务可用
  UNAVAILABLE: 'UNAVAILABLE',     // 当前服务不可达
  DEGRADED: 'DEGRADED',           // 服务可达但请求异常
  CONFIG_ERROR: 'CONFIG_ERROR',   // 配置/认证/模型标识错误
});

// 退避参数：初始 3s，每次 ×2，上限 30s
const BACKOFF_INITIAL_MS = 3000;
const BACKOFF_MAX_MS = 30000;
const BACKOFF_MULTIPLIER = 2;
// 可用时空闲检查间隔（低频，避免 CPU 空转）
const IDLE_CHECK_INTERVAL_MS = 60000;

/**
 * 探测模型服务可用性（低成本，不发生成请求）。
 * 使用 /v1/models 端点，超时 5s。
 * 【修复】0.95 的 baseURL 规范化把探测地址统一到 /v1/models 后，带 API Key 的兼容端点
 *   （OpenAI 等）会对无认证的 /models 返回 401 → 被误判 CONFIG_ERROR/不可用。
 *   现在携带当前活动模型已解密的 apiKey（仅内存，不写日志）；未配置 Key 时不发 Authorization。
 * @param {string} baseURL 模型服务 Base URL（如 http://127.0.0.1:8080/v1）
 * @param {string} modelId 模型 ID（用于日志，不影响探测）
 * @param {string} [apiKey] 已解密的 API Key（可选）
 * @returns {Promise<{ok: boolean, status?: number, modelId?: string, latencyMs: number, error?: string}>}
 */
export async function probeService(baseURL, modelId, apiKey) {
  const t0 = Date.now();
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(normalizeModelBaseURL(baseURL) + '/models', {
      signal: AbortSignal.timeout(5000),
      headers,
    });
    const latencyMs = Date.now() - t0;
    if (res.status === 200) {
 // 尝试解析模型列表，确认 modelId 存在
      let foundModel = false;
      try {
        const j = await res.json();
        foundModel = (j.data ?? []).some((m) => m.id === modelId || m.id?.replace(/[^A-Za-z0-9]/g, '') === modelId?.replace(/[^A-Za-z0-9]/g, ''));
      } catch { /* 非 JSON 响应仍视为可达 */ }
      return { ok: true, status: res.status, modelId: foundModel ? modelId : null, latencyMs };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: res.status, error: 'CONFIG_ERROR', latencyMs, configError: true };
    }
    if (res.status === 404) {
 // /v1/models 不存在，服务可能可用但不支持该端点
      return { ok: true, status: res.status, modelId: null, latencyMs, noModelEndpoint: true };
    }
    return { ok: false, status: res.status, error: 'HTTP_' + res.status, latencyMs };
  } catch (e) {
    const latencyMs = Date.now() - t0;
    const code = e.cause?.code || e.name === 'TimeoutError' ? 'TIMEOUT' : 'ECONNREFUSED';
    return { ok: false, error: code, latencyMs };
  }
}

/**
 * 模型健康监测器：按 baseURL 分组，低开销持续监测。
 *
 * 【生命周期】
 * - 创建时自动探测初始状态。
 * - 可用时：复用正常请求结果（markSuccess），空闲 60s 低频检查。
 * - 不可用时：退避重连（3s→30s），每次探测后更新状态。
 * - 同一 baseURL 的所有会话共享同一监测器。
 *
 * 【不可破坏的约定】
 * - 不重复建立监测定时器（baseURL 为 key，幂等）。
 * - 不产生大量无意义日志（状态变化时才 emit）。
 * - 避免请求风暴（退避上限 30s）。
 */
export class ModelHealthMonitor {
 /**
 * @param {object} opts
 * @param {string} opts.baseURL
 * @param {string} opts.modelId
 * @param {string} [opts.apiKey] 已解密 API Key（仅用于探测请求头，不进入快照/日志）
 * @param {(event: {type: string, data: object}) => void} [opts.onStateChange] 状态变化回调
 * @param {AbortSignal} [opts.signal] 取消信号（停止监测）
 */
  constructor({ baseURL, modelId, apiKey, onStateChange, signal } = {}) {
    this.baseURL = baseURL;
    this.modelId = modelId;
    this.apiKey = apiKey || '';
    this.state = ModelServiceState.CHECKING;
    this.lastChange = Date.now();
    this.backoffMs = BACKOFF_INITIAL_MS;
    this._timer = null;
    this._stopped = false;
    this.onStateChange = onStateChange;
    this._signal = signal;

    if (signal) {
      signal.addEventListener('abort', () => this.stop(), { once: true });
    }
 // 初始探测
    this._probe();
  }

 /** 当前状态快照 */
  snapshot() {
    return {
      state: this.state,
      baseURL: this.baseURL,
      modelId: this.modelId,
      lastChange: this.lastChange,
    };
  }

 /** 正常请求成功时调用（复用已有请求结果，零额外探测） */
  markSuccess() {
    const prev = this.state;
    this.state = ModelServiceState.AVAILABLE;
    this.backoffMs = BACKOFF_INITIAL_MS; // 重置退避
    this._clearTimer();
    if (prev !== ModelServiceState.AVAILABLE) {
      this.lastChange = Date.now();
      this._emit('recovered', { from: prev, to: this.state });
    }
 // 可用时安排低频空闲检查
    this._scheduleIdleCheck();
  }

 /** 请求失败时调用（标记降级或不可用） */
  markFailure(errorCode, detail) {
    const prev = this.state;
    let newState;
    let configError = false;
    if (detail?.configError || errorCode === ErrorCode.MODEL_AUTH_ERROR || errorCode === ErrorCode.MODEL_NOT_FOUND) {
      newState = ModelServiceState.CONFIG_ERROR;
      configError = true;
    } else if (errorCode === ErrorCode.MODEL_UNAVAILABLE || errorCode === ErrorCode.MODEL_TIMEOUT ||
               errorCode === ErrorCode.MODEL_BAD_STREAM) {
      newState = ModelServiceState.UNAVAILABLE;
    } else if (errorCode === ErrorCode.MODEL_RATE_LIMIT ||
               (errorCode === ErrorCode.MODEL_HTTP_ERROR && Number(detail?.status ?? 0) >= 500)) {
      newState = ModelServiceState.DEGRADED;
    } else {
      newState = ModelServiceState.UNAVAILABLE;
    }
    this.state = newState;
    if (newState !== ModelServiceState.CONFIG_ERROR) {
      this._scheduleReconnect();
    }
    if (prev !== newState) {
      this.lastChange = Date.now();
      this._emit(newState === ModelServiceState.AVAILABLE ? 'recovered' : 'unavailable', {
        from: prev, to: newState, errorCode, configError,
      });
    }
  }

 /** 主动探测（用于恢复确认） */
  async _probe() {
    if (this._stopped) return;
    const prev = this.state;
    this.state = ModelServiceState.CHECKING;
    const result = await probeService(this.baseURL, this.modelId, this.apiKey);
    if (this._stopped) return;
    if (result.ok) {
      this.state = ModelServiceState.AVAILABLE;
      this.backoffMs = BACKOFF_INITIAL_MS;
      this._clearTimer();
      if (prev !== ModelServiceState.AVAILABLE) {
        this.lastChange = Date.now();
        this._emit('recovered', { from: prev, to: this.state, latencyMs: result.latencyMs });
      }
      this._scheduleIdleCheck();
    } else {
      this.state = result.configError ? ModelServiceState.CONFIG_ERROR : ModelServiceState.UNAVAILABLE;
      if (!result.configError) {
        this._scheduleReconnect();
      }
      if (prev !== this.state) {
        this.lastChange = Date.now();
        this._emit('unavailable', { from: prev, to: this.state, error: result.error, latencyMs: result.latencyMs });
      }
    }
  }

 /** 退避重连调度 */
  _scheduleReconnect() {
    this._clearTimer();
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * BACKOFF_MULTIPLIER, BACKOFF_MAX_MS);
    this._timer = setTimeout(() => {
      if (!this._stopped) this._probe();
    }, delay);
 // 防止定时器阻止进程退出
    this._timer?.unref?.();
  }

 /** 空闲低频检查 */
  _scheduleIdleCheck() {
    this._clearTimer();
    this._timer = setTimeout(() => {
      if (!this._stopped && this.state === ModelServiceState.AVAILABLE) this._probe();
    }, IDLE_CHECK_INTERVAL_MS);
    this._timer?.unref?.();
  }

  _clearTimer() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  _emit(type, data) {
    this.onStateChange?.({ type: `model.${type}`, data: { ...data, baseURL: this.baseURL, modelId: this.modelId, at: Date.now() } });
  }

 /** 停止监测（清理定时器） */
  stop() {
    this._stopped = true;
    this._clearTimer();
  }

  isStopped() {
    return this._stopped;
  }
}

// 全局监测器注册表（按 baseURL 共享，避免多会话重复探测）
const _monitors = new Map();

/**
 * 获取（或创建）某 baseURL 的健康监测器。
 * 同一 baseURL 的所有会话共享同一监测器，避免探测风暴。
 * @param {string} baseURL
 * @param {string} modelId
 * @param {(event: {type: string, data: object}) => void} [onStateChange]
 * @param {string} [apiKey] 已解密 API Key（探测请求认证头）
 * @returns {ModelHealthMonitor}
 */
export function getHealthMonitor(baseURL, modelId, onStateChange, apiKey) {
  const key = baseURL.replace(/\/+$/, '');
  let monitor = _monitors.get(key);
  // 已停止或切换了模型 id 的旧监测器不能复用：删除后重建，否则状态会永远停留在旧值/停止态。
  if (monitor && (monitor.isStopped() || (modelId && monitor.modelId !== modelId))) {
    const prevCb = monitor.onStateChange;
    monitor.stop();
    _monitors.delete(key);
    monitor = new ModelHealthMonitor({ baseURL: key, modelId, apiKey, onStateChange: onStateChange || prevCb });
    _monitors.set(key, monitor);
    return monitor;
  }
  if (!monitor) {
    monitor = new ModelHealthMonitor({ baseURL: key, modelId, apiKey, onStateChange });
    _monitors.set(key, monitor);
  } else {
    // 复用同一 baseURL 的监测器：同步最新 apiKey（保存模型后 Key 变更立即用于下次探测）
    if (apiKey !== undefined) monitor.apiKey = apiKey || '';
    if (onStateChange) {
 // 多个调用者共享同一监测器时，追加回调
      const prev = monitor.onStateChange;
      if (prev !== onStateChange) monitor.onStateChange = (evt) => { prev?.(evt); onStateChange(evt); };
    }
  }
  return monitor;
}

/** 停止所有监测器（用于测试/进程退出） */
export function stopAllMonitors() {
  for (const m of _monitors.values()) m.stop();
  _monitors.clear();
}

/** 当前所有监测器快照（用于 GUI 状态展示） */
export function allMonitorsSnapshot() {
  return [..._monitors.values()].filter((m) => !m.isStopped()).map((m) => m.snapshot());
}
