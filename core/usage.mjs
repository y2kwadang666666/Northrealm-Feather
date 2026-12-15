/**
 * 【做什么】统一的 Token usage 规范化与累加纯函数（NRF-WO-078 P01）。
 * 【为什么存在】此前 usage 生命周期有三处边界缺陷：
 *   ① core/loop.mjs 初始 usage 标 source:'measured'——请求尚未发出/失败/Provider 未返回 usage
 *      三种情况都伪装成"已测量"，WO-076 的 Token=0 假阳性即源于此；
 *   ② core/arbitration.mjs 格式重试只返回 task2.usage，首次请求 Token 被丢弃（少计）；
 *   ③ single/dual/arbitration 三条路径 usage 结构不一致（single 只有 total/requests）。
 *   本模块提供集中、纯函数的规范化/累加能力，不重复建设统计体系，只统一口径。
 * 【如何实现】
 *   - normalizeStatus(usage, {requestIssued, hasMeasuredUsage}) 严格区分五种状态：
 *     'pending'（请求没发出）/ 'failed'（已发出但失败）/ 'unavailable'（成功但 Provider 未给 usage）
 *     / 'partial'（多次请求部分有 usage）/ 'measured'（全部已测量）。
 *   - mergeUsage(...usages) 逐字段累加 prompt/completion/total/requests/cached/reasoning，
 *     source 按"有 measured 则 measured、否则 unavailable"合并（保留既有 consumer 语义），
 *     另给 status 字段描述测量完整度（不影响 source 兼容）。
 *   - toDisplayUsage(usage) 输出统一展示结构（promptTokens/completionTokens/totalTokens/requests/source/status），
 *     供 GUI 分角色展示，旧字段（snake_case）保持不变供现有消费者。
 * 【与谁关联】core/loop.mjs（task.usage 初始化/累加）、core/arbitration.mjs（重试合并）、
 *   core/task.mjs::summarizeDualUsage、gui/server.mjs（single 分支 usage 响应）、
 *   gui/public/static/app.js（分角色展示）、FEATURES.md §24.6/§25。
 * 【不可破坏的约定】纯函数：不读写状态、不发网络、不写盘；不改 VERDICT_RULES/结算逻辑；
 *   旧字段（prompt_tokens 等 snake_case）原样保留，新增 camelCase 字段只增不改。
 */

/** usage 状态枚举（用于严格区分 Token 测量完整度） */
export const UsageStatus = Object.freeze({
  PENDING: 'pending',           // 请求尚未发出
  FAILED: 'failed',             // 请求已发出但失败
  UNAVAILABLE: 'unavailable',   // 请求成功但 Provider 未返回 usage
  PARTIAL: 'partial',           // 多次请求中仅部分有 usage
  MEASURED: 'measured',         // 已测量（至少一次，或全部）
});

/** 零使用量（请求尚未发出的真实状态）。source=unavailable（无测量），status=pending（未发请求）。 */
export function emptyUsage() {
  return {
    prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 0,
    source: 'unavailable', status: UsageStatus.PENDING,
  };
}

/**
 * 规范化 usage 的 source/status，严格区分"没发出/失败/未返回/已测量"。
 * 不修改数值字段，只修正 source 与 status；保留既有 source 取值语义（measured/unavailable）。
 * @param {object|null} usage
 * @param {object} ctx
 * @param {boolean} ctx.requestIssued 是否至少发出过一次模型请求
 * @param {boolean} ctx.hasMeasuredUsage 是否至少一次请求拿到真实 usage
 * @param {boolean} [ctx.failed] 请求是否失败（覆盖为 failed）
 * @param {number} [ctx.measuredCount] 有 usage 的请求次数
 * @param {number} [ctx.totalCount] 总请求次数
 * @returns {object} 规范化后的 usage（新对象，不改入参）
 */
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
  // source 表示"是否有任何真实测量"（既有语义 measured/unavailable），
  // status 表示完整度（pending/failed/unavailable/partial/measured）。
  // 部分测量(partial)确实测量到了 → source=measured；完全没测量 → unavailable。
  // 保留既有 measured/unavailable 取值不破坏 storage/session.mjs::tokenSource 等消费者。
  u.source = hasMeasuredUsage ? 'measured' : 'unavailable';
  return u;
}

/**
 * 累加多个 usage（仲裁首次+重试、子任务+父任务等）。
 * @param {...object} usages
 * @returns {object} 合并后的 usage（含 camelCase 展示字段，旧字段不变）
 */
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
  // requests 为 0 但存在 usage 的兼容场景（旧 task 未计 requests）按 1 次算
  const effectiveTotal = requestCount || (anyMeasured ? 1 : 0);
  const status = !effectiveTotal ? UsageStatus.PENDING
    : !anyMeasured ? UsageStatus.UNAVAILABLE
      : measuredCount < effectiveTotal ? UsageStatus.PARTIAL : UsageStatus.MEASURED;
  out.source = anyMeasured ? 'measured' : 'unavailable';
  out.status = status;
  return out;
}

/**
 * 输出统一展示结构（camelCase 供 GUI），同时保留 snake_case 旧字段兼容现有消费者。
 * @param {object|null} usage
 * @returns {{promptTokens:number, completionTokens:number, totalTokens:number, requests:number, source:string, status:string}}
 */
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
