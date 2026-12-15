// Model health monitoring: periodic liveness checks and availability tracking.

import { ErrorCode, FeatherError } from '../core/contracts.mjs';

export const ModelServiceState = Object.freeze({
  UNCONFIGURED: 'UNCONFIGURED',
  CHECKING: 'CHECKING',
  AVAILABLE: 'AVAILABLE',
  UNAVAILABLE: 'UNAVAILABLE',
  DEGRADED: 'DEGRADED',
  CONFIG_ERROR: 'CONFIG_ERROR',
});

const BACKOFF_INITIAL_MS = 3000;
const BACKOFF_MAX_MS = 30000;
const BACKOFF_MULTIPLIER = 2;
const IDLE_CHECK_INTERVAL_MS = 60000;

export async function probeService(baseURL, modelId) {
  const t0 = Date.now();
  try {
    const res = await fetch(baseURL.replace(/\/+$/, '') + '/models', {
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' },
    });
    const latencyMs = Date.now() - t0;
    if (res.status === 200) {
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
      return { ok: true, status: res.status, modelId: null, latencyMs, noModelEndpoint: true };
    }
    return { ok: false, status: res.status, error: 'HTTP_' + res.status, latencyMs };
  } catch (e) {
    const latencyMs = Date.now() - t0;
    const code = e.cause?.code || e.name === 'TimeoutError' ? 'TIMEOUT' : 'ECONNREFUSED';
    return { ok: false, error: code, latencyMs };
  }
}

export class ModelHealthMonitor {
  constructor({ baseURL, modelId, onStateChange, signal } = {}) {
    this.baseURL = baseURL;
    this.modelId = modelId;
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
    this._probe();
  }

  snapshot() {
    return {
      state: this.state,
      baseURL: this.baseURL,
      modelId: this.modelId,
      lastChange: this.lastChange,
    };
  }

  markSuccess() {
    const prev = this.state;
    this.state = ModelServiceState.AVAILABLE;
    this.backoffMs = BACKOFF_INITIAL_MS;
    this._clearTimer();
    if (prev !== ModelServiceState.AVAILABLE) {
      this.lastChange = Date.now();
      this._emit('recovered', { from: prev, to: this.state });
    }
    this._scheduleIdleCheck();
  }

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

  async _probe() {
    if (this._stopped) return;
    const prev = this.state;
    this.state = ModelServiceState.CHECKING;
    const result = await probeService(this.baseURL, this.modelId);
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

  _scheduleReconnect() {
    this._clearTimer();
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * BACKOFF_MULTIPLIER, BACKOFF_MAX_MS);
    this._timer = setTimeout(() => {
      if (!this._stopped) this._probe();
    }, delay);
    this._timer?.unref?.();
  }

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

  stop() {
    this._stopped = true;
    this._clearTimer();
  }

  isStopped() {
    return this._stopped;
  }
}

const _monitors = new Map();

export function getHealthMonitor(baseURL, modelId, onStateChange) {
  const key = baseURL.replace(/\/+$/, '');
  let monitor = _monitors.get(key);
  // 已停止或切换了模型 id 的旧监测器不能复用：删除后重建，否则状态会永远停留在旧值/停止态。
  if (monitor && (monitor.isStopped() || (modelId && monitor.modelId !== modelId))) {
    const prevCb = monitor.onStateChange;
    monitor.stop();
    _monitors.delete(key);
    monitor = new ModelHealthMonitor({ baseURL: key, modelId, onStateChange: onStateChange || prevCb });
    _monitors.set(key, monitor);
    return monitor;
  }
  if (!monitor) {
    monitor = new ModelHealthMonitor({ baseURL: key, modelId, onStateChange });
    _monitors.set(key, monitor);
  } else if (onStateChange) {
    const prev = monitor.onStateChange;
    if (prev !== onStateChange) monitor.onStateChange = (evt) => { prev?.(evt); onStateChange(evt); };
  }
  return monitor;
}

export function stopAllMonitors() {
  for (const m of _monitors.values()) m.stop();
  _monitors.clear();
}

export function allMonitorsSnapshot() {
  return [..._monitors.values()].filter((m) => !m.isStopped()).map((m) => m.snapshot());
}
