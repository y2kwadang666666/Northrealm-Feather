/**
 * 【做什么】Agent Loop：驱动 收输入 → 建会话 → 建任务 → 构建上下文 → 调模型 → 执行工具 → 回填 → 继续 的完整闭环。
 * 【为什么存在】P3 的核心。没有它，灵羽只是一个 API 封装；有了它，才有"持续工作"的能力。
 * 【如何实现】
 *   - 每次迭代 = 一个 step：Context Builder 组装 → gateway 流式调用 → 解析工具调用 → 串行执行 → 回填 tool 消息 → 下一 step。
 *   - 终止：无工具调用 → COMPLETED；步数耗尽 → FAILED(step_budget)；取消 → CANCELLED；异常 → FAILED。
 *   - 无进展检测：连续 N 次完全相同的工具调用视为无效循环，主动终止并如实说明。
 *   - 所有阶段写事件（model.request / tool.call / tool.result / usage），供恢复与审计。
 * 【与谁关联】调用 core/{context,state,contracts}、models/gateway、tools/registry、storage/session。
 * 【不可破坏的约定】
 *   - 达到步数上限绝不允许伪造成 COMPLETED。
 *   - OUTCOME_UNKNOWN 的工具结果不得自动重试。
 *   - 工具结果必须按模型给出的顺序回填，且每个 tool_call 必须有对应 tool 消息。
 */

import { TaskState, ToolOutcome, ErrorCode, FeatherError } from './contracts.mjs';
import { createTask, transitionTask } from './state.mjs';
import { buildContext } from './context.mjs';
import { chatStreamWithRetry, toOpenAITools } from '../models/gateway.mjs';

/** 内部消息 → OpenAI 协议格式 */
function toApiMessage(m) {
  if (m.role === 'assistant') {
    const out = { role: 'assistant', content: m.content || null };
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      out.tool_calls = m.tool_calls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
      }));
    }
    return out;
  }
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content ?? '' };
  }
  return { role: m.role, content: m.content ?? '' };
}

/** 稳定的系统提示：不含时间戳，保证 KV Cache 前缀可复用 */
export function defaultSystemPrompt(toolNames) {
  return [
    'You are Feather, a general-purpose coding agent running in a local workspace.',
    '',
    'Rules:',
    '- Use the provided tools to inspect and modify the workspace. Never invent file contents.',
    '- Prefer one concrete tool call at a time; verify the result before the next action.',
    '- Paths must be relative to the workspace root.',
    '- When the task is done, reply with a short summary of what actually changed on disk.',
    '- If a tool result is unknown or a command timed out, verify the real state instead of repeating the call.',
    '',
    `Available tools: ${toolNames.join(', ')}`,
  ].join('\n');
}

function toolCallSignature(call) {
  try {
    return `${call.name}:${JSON.stringify(call.arguments ?? {})}`;
  } catch {
    return `${call.name}:_`;
  }
}

/**
 * 执行一次任务。
 * @param {object} o
 * @param {object} o.session   storage/session 返回的会话对象
 * @param {string} o.goal      用户原始目标
 * @param {object} o.registry  tools/registry
 * @param {object} o.config    { contextWindow, maxOutputTokens, temperature, maxSteps, timeoutMs, maxSameCallRepeats }
 * @param {AbortSignal} [o.signal]
 * @param {(e:object)=>void} [o.onEvent]  实时事件（CLI 渲染用）
 * @returns {Promise<object>} task
 */
export async function runTask({ session, goal, registry, config, signal, onEvent }) {
  const emit = (type, data) => {
    session.events.append(type, data);
    onEvent?.({ type, data });
  };

  const task = createTask({ sessionId: session.id, goal });
  session.events.append('task.created', { task: { ...task } });
  emit('task.state', { taskId: task.id, from: TaskState.READY, to: TaskState.READY, reason: 'created' });

  // 用户目标作为第一条 user 消息（若会话中尚无）
  if (!session.messages.some((m) => m.role === 'user')) {
    const userMsg = { role: 'user', content: goal };
    session.messages.push(userMsg);
    session.events.append('message', { message: userMsg });
  }

  transitionTask(task, TaskState.RUNNING, { events: session.events, reason: 'start' });

  const toolDefs = registry.list();
  const apiTools = toOpenAITools(toolDefs);
  const systemPrompt = defaultSystemPrompt(toolDefs.map((d) => d.name));

  const maxSteps = config.maxSteps ?? 12;
  const maxSameCallRepeats = config.maxSameCallRepeats ?? 3;
  const usageTotal = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 0, source: 'measured' };
  const toolStats = { calls: 0, failures: 0, unknown: 0 };
  const repeatCounter = new Map();
  const taskStarted = performance.now();

  try {
    while (true) {
      if (signal?.aborted) {
        emit('turn.aborted', { taskId: task.id, step: task.stepIndex });
        transitionTask(task, TaskState.CANCELLED, { events: session.events, reason: 'user-cancel' });
        return task;
      }

      if (task.stepIndex >= maxSteps) {
        emit('turn.limit', { taskId: task.id, step: task.stepIndex, maxSteps });
        transitionTask(task, TaskState.FAILED, {
          events: session.events,
          reason: `step_budget_exhausted(${maxSteps})`,
        });
        return task;
      }

      task.stepIndex += 1;
      const step = task.stepIndex;
      emit('step.started', { taskId: task.id, step });

      // ── 构建上下文
      let built;
      try {
        built = buildContext({
          systemPrompt,
          toolDefs,
          goal,
          messages: session.messages.map(toApiMessage),
          contextWindow: config.contextWindow,
          maxOutputTokens: config.maxOutputTokens,
        });
      } catch (e) {
        emit('context.error', { taskId: task.id, step, error: e.toJSON?.() ?? { message: e.message } });
        transitionTask(task, TaskState.FAILED, { events: session.events, reason: `context:${e.code ?? 'error'}` });
        return task;
      }
      emit('context.built', {
        taskId: task.id,
        step,
        budget: built.budget,
        messageCount: built.messages.length,
      });

      // ── 调模型
      emit('model.request', {
        taskId: task.id, step,
        model: session.meta.model?.model,
        messages: built.messages.length,
        tools: apiTools.length,
        estimatedTokens: built.budget.finalTotal,
      });

      let resp;
      try {
        resp = await chatStreamWithRetry(
          {
            baseURL: session.meta.model.baseURL,
            apiKey: config.apiKey,
            model: session.meta.model.model,
            messages: built.messages,
            tools: apiTools,
            temperature: config.temperature ?? 0,
            maxOutputTokens: config.maxOutputTokens,
            timeoutMs: config.timeoutMs ?? 120000,
            signal,
            onDelta: (d) => onEvent?.({ type: 'model.delta', data: d }),
          },
          {
            maxRetries: 1,
            onRetry: (r) => emit('model.retry', { taskId: task.id, step, ...r }),
          },
        );
      } catch (e) {
        emit('model.error', { taskId: task.id, step, error: e.toJSON?.() ?? { message: e.message } });
        transitionTask(task, e.code === ErrorCode.CANCELLED ? TaskState.CANCELLED : TaskState.FAILED, {
          events: session.events,
          reason: `model:${e.code ?? 'error'}`,
        });
        return task;
      }

      usageTotal.requests += 1;
      if (resp.usage?.total_tokens) {
        usageTotal.prompt_tokens += resp.usage.prompt_tokens ?? 0;
        usageTotal.completion_tokens += resp.usage.completion_tokens ?? 0;
        usageTotal.total_tokens += resp.usage.total_tokens ?? 0;
      } else {
        usageTotal.source = 'unavailable';
      }

      emit('model.done', {
        taskId: task.id, step,
        finishReason: resp.finishReason,
        ttftMs: resp.ttftMs,
        durationMs: resp.durationMs,
        contentChars: resp.content.length,
        toolCalls: resp.toolCalls.length,
        usage: resp.usage,
        badFrames: resp.badFrames,
      });
      emit('usage', { taskId: task.id, step, ...usageTotal });

      // ── 记录 assistant 消息
      const assistantMsg = {
        role: 'assistant',
        content: resp.content || '',
        ...(resp.toolCalls.length
          ? { tool_calls: resp.toolCalls.map((t) => ({ id: t.id, name: t.name, arguments: t.arguments })) }
          : {}),
      };
      session.messages.push(assistantMsg);
      session.events.append('message', { message: assistantMsg });

      // ── 无工具调用 → 完成
      if (resp.toolCalls.length === 0) {
        task.result = resp.content;
        emit('step.finished', { taskId: task.id, step, outcome: 'completed' });
        transitionTask(task, TaskState.COMPLETED, { events: session.events, reason: 'completed' });
        emit('task.metrics', {
          taskId: task.id,
          durationMs: Math.round(performance.now() - taskStarted),
          steps: task.stepIndex,
          ...usageTotal,
          ...toolStats,
        });
        return task;
      }

      // ── 执行工具（串行，保序）
      for (const call of resp.toolCalls) {
        if (signal?.aborted) break;

        const sig = toolCallSignature(call);
        const repeats = (repeatCounter.get(sig) ?? 0) + 1;
        repeatCounter.set(sig, repeats);

        emit('tool.call', {
          taskId: task.id, step,
          id: call.id, name: call.name, arguments: call.arguments,
          complete: call.complete !== false,
        });

        toolStats.calls += 1;
        const result = await registry.execute(call, {
          workspace: config.workspace,
          signal,
          artifactDir: session.artifactDir,
        });

        if (result.outcome === ToolOutcome.FAILED) toolStats.failures += 1;
        if (result.outcome === ToolOutcome.OUTCOME_UNKNOWN) toolStats.unknown += 1;

        emit('tool.result', {
          taskId: task.id, step,
          id: result.toolCallId, name: result.name,
          outcome: result.outcome,
          durationMs: result.durationMs,
          truncated: result.truncated,
          artifact: result.artifact ? true : false,
          error: result.error,
        });

        const toolMsg = {
          role: 'tool',
          tool_call_id: result.toolCallId,
          content: result.content || `[${result.outcome}]`,
        };
        session.messages.push(toolMsg);
        session.events.append('message', { message: toolMsg });

        // 无进展检测
        if (repeats >= maxSameCallRepeats) {
          emit('turn.no_progress', {
            taskId: task.id, step, signature: sig, repeats,
          });
          transitionTask(task, TaskState.FAILED, {
            events: session.events,
            reason: `no_progress(repeated_${repeats}x)`,
          });
          return task;
        }
      }

      if (signal?.aborted) {
        transitionTask(task, TaskState.CANCELLED, { events: session.events, reason: 'user-cancel' });
        return task;
      }

      emit('step.finished', { taskId: task.id, step, outcome: 'continue' });
    }
  } catch (e) {
    const fe = e instanceof FeatherError ? e : new FeatherError(ErrorCode.INTERNAL, e.message ?? String(e));
    emit('task.error', { taskId: task.id, error: fe.toJSON() });
    transitionTask(task, TaskState.FAILED, { events: session.events, reason: `internal:${fe.code}` });
    return task;
  }
}
