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

import crypto from 'node:crypto';
import { estimateMessages, estimateText, estimateTools, computeBudget, planTrim, CHARS_PER_TOKEN } from './budget.mjs';
import { FeatherError, ErrorCode, TokenSource } from './contracts.mjs';

const DEDUPE_MIN_CHARS = 200; // 小于这个长度的重复不值得替换（标记本身也要占位置）

/**
 * 消除"可证明重复"的工具结果（WO-002 P4.5）。
 * 【何时安全】仅当内容完全一致（sha256 相同）且**更早一份仍在本次上下文里**时，才可折叠。
 *   因为裁剪先于折叠执行，所以被保留的第一份一定还在，引用不会指向已消失的内容。
 * 【协议安全】保留 tool_call_id 与消息顺序，只缩短 content —— 不破坏 call/result 配对。
 * 【不做的事】不判断"路径相同所以内容过时"（那是猜测，不是证明）。
 * @returns {{ messages: Array, savedChars: number, collapsed: number }}
 */
function dedupeToolResults(messages) {
  const seen = new Map();
  let savedChars = 0;
  let collapsed = 0;
  const out = messages.map((m) => {
    if (m.role !== 'tool' || typeof m.content !== 'string' || m.content.length < DEDUPE_MIN_CHARS) return m;
    const h = crypto.createHash('sha256').update(m.content).digest('hex');
    if (seen.has(h)) {
      savedChars += m.content.length;
      collapsed += 1;
      return {
        ...m,
        content: `[与本次上下文中更早的同一次读取结果完全相同，已省略 ${m.content.length} 字符；` +
          `需要重看请用同一个 tool 重新读取并指定范围]`,
      };
    }
    seen.set(h, true);
    return m;
  });
  return { messages: out, savedChars, collapsed };
}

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

  // 裁剪之后再折叠重复：保证"被保留的第一份"一定还在上下文里，不会指向已裁掉的内容
  const deduped = dedupeToolResults(kept);
  const finalMessages = [{ role: 'system', content: systemPrompt }, ...deduped.messages];
  const finalTok = estimateMessages(finalMessages);

  return {
    messages: finalMessages,
    trimmed,
    budget: {
      ...budget0,
      history: estimateMessages(deduped.messages),
      finalTotal: finalTok,
      droppedUnits,
      droppedTokens,
      trimmed,
      // 重复治理证据（P4.5）：折叠了几条、省了多少字符与 token
      dedupedMessages: deduped.collapsed,
      dedupSavedChars: deduped.savedChars,
      dedupSavedTokens: Math.ceil(deduped.savedChars / CHARS_PER_TOKEN),
      // 明确标注：以上 token 全部是本端估算，不是后端实测（不得混用）
      tokenSource: TokenSource.ESTIMATED,
    },
  };
}
