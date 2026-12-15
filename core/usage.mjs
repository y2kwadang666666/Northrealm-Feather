// Usage accounting: tracks token consumption per role, per phase, and per task.

export const UsageStatus = Object.freeze({
  PENDING: 'pending',
  FAILED: 'failed',
  UNAVAILABLE: 'unavailable',
  PARTIAL: 'partial',
  MEASURED: 'measured',
});

export function emptyUsage() {
  return {
    prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 0,
    source: 'unavailable', status: UsageStatus.PENDING,
  };
}

export function normalizeUsageStatus(usage, ctx = {}) {
  const u = { ...(usage || emptyUsage()) };
  const { requestIssued = false, hasMeasuredUsage = false, failed = false, measuredCount = 0, totalCount = 0 } = ctx;
  let status;
  if (failed && !hasMeasuredUsage) status = UsageStatus.FAILED;
  else if (!requestIssued) status = UsageStatus.PENDING;
  else if (!hasMeasuredUsage) status = UsageStatus.UNAVAILABLE;
  else if (totalCount > 0 && measuredCount < totalCount) status = UsageStatus.PARTIAL;
  else status = UsageStatus.MEASURED;
  u.status = status;
  u.source = hasMeasuredUsage ? 'measured' : 'unavailable';
  return u;
}

export function mergeUsage(...usages) {
  const list = usages.filter((u) => u && typeof u === 'object');
  const out = {
    prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 0,
    cached_tokens: 0, reasoning_tokens: 0,
  };
  let anyMeasured = false;
  let measuredCount = 0;
  let requestCount = 0;
  for (const u of list) {
    out.prompt_tokens += Number(u.prompt_tokens ?? 0);
    out.completion_tokens += Number(u.completion_tokens ?? 0);
    out.total_tokens += Number(u.total_tokens ?? 0);
    const req = Number(u.requests ?? 0);
    out.requests += req;
    requestCount += req;
    if (Number.isFinite(u.cached_tokens)) out.cached_tokens += u.cached_tokens;
    if (Number.isFinite(u.reasoning_tokens)) out.reasoning_tokens += u.reasoning_tokens;
    const measured = (u.source === 'measured' || u.status === 'measured' || u.status === 'partial')
      && Number(u.total_tokens) > 0;
    if (measured) { anyMeasured = true; measuredCount += Math.max(1, req); }
  }
  const effectiveTotal = requestCount || (anyMeasured ? 1 : 0);
  const status = !effectiveTotal ? UsageStatus.PENDING
    : !anyMeasured ? UsageStatus.UNAVAILABLE
      : measuredCount < effectiveTotal ? UsageStatus.PARTIAL : UsageStatus.MEASURED;
  out.source = anyMeasured ? 'measured' : 'unavailable';
  out.status = status;
  return out;
}

export function toDisplayUsage(usage) {
  const u = usage || {};
  const status = u.status || (u.source === 'measured' && Number(u.total_tokens) > 0
    ? UsageStatus.MEASURED : (u.source === 'unavailable' ? UsageStatus.UNAVAILABLE : UsageStatus.PENDING));
  return {
    promptTokens: Number(u.prompt_tokens ?? 0),
    completionTokens: Number(u.completion_tokens ?? 0),
    totalTokens: Number(u.total_tokens ?? 0),
    requests: Number(u.requests ?? 0),
    source: u.source || 'unavailable',
    status,
  };
}
