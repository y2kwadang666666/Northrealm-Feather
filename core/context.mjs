/**
 * 【做什么】Context Builder：把系统指令、工具定义、用户目标、历史消息组装成一次合法的模型请求。
 * 【为什么存在】P6.1 明确禁止 Agent Loop 自己拼历史字符串。上下文必须由单一模块统一构建并可审计。
 * 【如何实现】
 *   - 计算动态预算 → 规划裁剪 → 组装 messages。
 *   - 裁剪时保护 system 与用户原始目标，绝不拆 tool_call/tool_result 配对。
 *   - 输出 budget 报告（各分量 token 与是否溢出），供事件日志与性能基线使用。
 * 【与谁关联】被 core/loop 每次模型调用前调用；依赖 core/budget。
 * 【不可破坏的约定】
 *   - 每次真实模型请求都必须经过这里（不得绕过）。
 *   - 无法在预算内构建时必须抛 CONTEXT_OVERFLOW，不得静默丢弃关键信息。
 *   - system 提示词必须逐字节稳定（KV Cache 前缀复用依赖此点）。
 */

import { estimateMessages, estimateText, estimateTools, computeBudget, planTrim } from './budget.mjs';
import { FeatherError, ErrorCode } from './contracts.mjs';

/**
 * @param {object} o
 * @param {string} o.systemPrompt            系统提示（必须稳定）
 * @param {Array}  o.toolDefs                registry.list() 结果
 * @param {string} o.goal                    用户原始目标（受保护）
 * @param {Array}  o.messages                历史消息（含 tool 轮次）
 * @param {number} o.contextWindow
 * @param {number} [o.maxOutputTokens]
 * @returns {{ messages: Array, budget: object, trimmed: boolean }}
 */
export function buildContext({
  systemPrompt,
  toolDefs = [],
  goal,
  messages = [],
  contextWindow,
  maxOutputTokens,
}) {
  const sysTok = estimateText(systemPrompt).tokens;
  const toolsTok = estimateTools(
    toolDefs.map((d) => ({ type: 'function', function: { name: d.name, description: d.description, parameters: d.parameters } })),
  );
  const goalTok = estimateText(goal).tokens;

  // 历史里可能已含 goal（作为第一条 user），这里只要保证它不被裁掉
  const historyTok = estimateMessages(messages);

  const budget0 = computeBudget({
    window: contextWindow,
    systemTokens: sysTok,
    toolsTokens: toolsTok,
    goalTokens: goalTok,
    historyTokens: historyTok,
    maxOutputTokens,
  });

  let kept = messages;
  let trimmed = false;
  let droppedUnits = 0;
  let droppedTokens = 0;

  if (!budget0.fits) {
    const trim = planTrim({ messages, historyBudget: budget0.historyBudget });
    kept = trim.messages;
    trimmed = trim.dropped > 0;
    droppedUnits = trim.dropped;
    droppedTokens = trim.droppedTokens;
    if (trim.overflow) {
      throw new FeatherError(
        ErrorCode.CONTEXT_OVERFLOW,
        '无法在上下文预算内构建请求：即使裁剪历史仍超出窗口。',
        {
          window: contextWindow,
          system: sysTok,
          tools: toolsTok,
          goal: goalTok,
          outputReserve: budget0.outputReserve,
          safety: budget0.safety,
          historyBudget: budget0.historyBudget,
        },
      );
    }
  }

  const finalMessages = [{ role: 'system', content: systemPrompt }, ...kept];
  const finalTok = estimateMessages(finalMessages);

  return {
    messages: finalMessages,
    trimmed,
    budget: {
      ...budget0,
      history: estimateMessages(kept),
      finalTotal: finalTok,
      droppedUnits,
      droppedTokens,
      trimmed,
    },
  };
}
