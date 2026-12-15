// Model gateway: OpenAI-compatible API client with streaming, tool calling, and error handling.

import { FeatherError, ErrorCode, TokenSource } from '../core/contracts.mjs';
import { LoadController } from '../runtime/load-control.mjs';

export function toOpenAITools(defs) {
  return defs.map((d) => ({
    type: 'function',
    function: { name: d.name, description: d.description, parameters: d.parameters },
  }));
}

function classifyNetworkError(e) {
  const code = e?.cause?.code || e?.code;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ECONNRESET' || code === 'EHOSTUNREACH') {
    return new FeatherError(ErrorCode.MODEL_UNAVAILABLE, `模型服务不可达 (${code})`, { code });
  }
  return new FeatherError(ErrorCode.MODEL_UNAVAILABLE, `模型请求失败: ${e.message}`, { cause: e.message });
}

export function toApiPayload(messages) {
  return messages.map((m) => {
    const out = { role: m.role };
    if ('content' in m) out.content = m.content ?? (m.role === 'assistant' ? null : '');
    if (m.tool_calls !== undefined) out.tool_calls = m.tool_calls;
    if (m.tool_call_id !== undefined) out.tool_call_id = m.tool_call_id;
    if (m.attachments !== undefined && Array.isArray(m.attachments) && m.attachments.length > 0) {
      out.attachments = m.attachments;
    }
    return out;
  });
}

export function toOpenAIMessages(messages, { recentImageTurns = 1 } = {}) {
  let lastImgIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && Array.isArray(messages[i].attachments) &&
        messages[i].attachments.some((a) => a.isImage && a.base64)) {
      lastImgIdx = i;
      break;
    }
  }
  if (lastImgIdx < 0) return messages;

  const imgMsgIdxs = [];
  for (let i = lastImgIdx; i >= 0 && imgMsgIdxs.length < recentImageTurns; i--) {
    if (messages[i].role === 'user' && Array.isArray(messages[i].attachments) &&
        messages[i].attachments.some((a) => a.isImage && a.base64)) {
      imgMsgIdxs.push(i);
    }
  }
  const expandSet = new Set(imgMsgIdxs);

  let changed = false;
  const out = messages.map((m, idx) => {
    if (m.role !== 'user' || !Array.isArray(m.attachments) || m.attachments.length === 0) return m;
    const imgs = m.attachments.filter((a) => a.isImage && a.base64);
    if (imgs.length === 0) return m;

    if (expandSet.has(idx)) {
      changed = true;
      const content = [
        { type: 'text', text: m.content || '' },
        ...imgs.map((a) => ({
          type: 'image_url',
          image_url: { url: `data:${a.mime};base64,${a.base64}` },
        })),
      ];
      return { role: m.role, content };
    } else {
      changed = true;
      const refs = imgs.map((a) => `[历史图片: ${a.filename || a.id} (${a.mime})]`);
      const text = (m.content || '') + '\n' + refs.join('\n');
      return { role: m.role, content: text };
    }
  });
  return changed ? out : messages;
}

export async function chatStream({
  baseURL,
  apiKey,
  model,
  messages,
  tools,
  temperature = 0,
  maxOutputTokens,
  timeoutMs = 120000,
  signal,
  onDelta,
  visionEnabled = false,
  reasoningEffort,
  streaming = true,
  numCtx,
  contextWindow,
  provider,
}) {
  if (!baseURL) throw new FeatherError(ErrorCode.CONFIG_INVALID, 'baseURL 未配置');
  if (!model) throw new FeatherError(ErrorCode.CONFIG_INVALID, 'model 未配置');

  const isOllama = provider === 'ollama';
  const baseUrl = baseURL.replace(/\/+$/, '').replace(/\/v1$/, '');
  const url = isOllama
    ? `${baseUrl}/api/chat`
    : `${baseURL.replace(/\/+$/, '')}/chat/completions`;

  const cleanedMessages = toApiPayload(messages);
  const apiMessages = visionEnabled ? toOpenAIMessages(cleanedMessages, { recentImageTurns: 1 }) : cleanedMessages;

  const effectiveNumCtx = Number.isFinite(numCtx) && numCtx > 0
    ? numCtx
    : (Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : undefined);
  const hasCtx = Number.isFinite(effectiveNumCtx) && effectiveNumCtx > 0;

  let body;
  if (isOllama) {
    let tcIdx = 0;
    const ollamaMessages = apiMessages.map((m) => {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        return {
          ...m,
          tool_calls: m.tool_calls.map((tc) => {
            const args = tc.type === 'function' ? tc.function?.arguments : tc.arguments;
            let obj = {};
            if (typeof args === 'string') {
              try { obj = JSON.parse(args); } catch { /* keep empty */ }
            } else if (args && typeof args === 'object') {
              obj = args;
            }
            return { id: tc.id ?? `call_${tcIdx++}`, function: { name: tc.function?.name ?? tc.name ?? 'unknown', arguments: obj } };
          }),
        };
      }
      if (m.role === 'tool') return m;
      return m;
    });

    if (visionEnabled) {
      for (const m of ollamaMessages) {
        if (m.role !== 'user' || !Array.isArray(m.content)) continue;
        const parts = m.content.filter((b) => b.type === 'text');
        const imgs = m.content.filter((b) => b.type === 'image_url').map((b) => b.image_url.url.replace(/^data:.*;base64,/, ''));
        if (imgs.length) {
          m.content = parts.map((p) => p.text).join('\n');
          m.images = imgs;
        }
      }
    }

    const opts = {};
    if (maxOutputTokens) opts.num_predict = maxOutputTokens;
    if (hasCtx) opts.num_ctx = effectiveNumCtx;
    if (Number.isFinite(temperature)) opts.temperature = temperature;
    if (reasoningEffort && ['low', 'medium', 'high'].includes(reasoningEffort)) opts.think = reasoningEffort;

    body = {
      model,
      messages: ollamaMessages,
      stream: streaming,
      ...(Array.isArray(tools) && tools.length ? { tools } : {}),
      ...(Object.keys(opts).length ? { options: opts } : {}),
    };
  } else {
    body = {
      model,
      messages: apiMessages,
      temperature,
      ...(streaming ? { stream: true, stream_options: { include_usage: true } } : { stream: false }),
      ...(maxOutputTokens ? { max_tokens: maxOutputTokens } : {}),
      ...(streaming && Array.isArray(tools) && tools.length ? { tools } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    };
  }

  const timeoutCtrl = new AbortController();
  const timeoutId = setTimeout(() => timeoutCtrl.abort(new Error('TIMEOUT')), timeoutMs);
  const onExternalAbort = () => timeoutCtrl.abort(new Error('CANCELLED'));
  if (signal?.aborted) {
    clearTimeout(timeoutId);
    throw new FeatherError(ErrorCode.CANCELLED, '请求被取消');
  }
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const started = performance.now();
  let ttftMs = null;

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: isOllama ? 'application/x-ndjson' : 'text/event-stream',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: timeoutCtrl.signal,
    });
  } catch (e) {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
    if (timeoutCtrl.signal.aborted) {
      const reason = timeoutCtrl.signal.reason?.message;
      if (reason === 'TIMEOUT') {
        throw new FeatherError(ErrorCode.MODEL_TIMEOUT, `模型请求超时 (${timeoutMs}ms)`, { url: url.replace(/\/\/[^/]+/, '//<host>') });
      }
      throw new FeatherError(ErrorCode.CANCELLED, '请求被取消');
    }
    throw classifyNetworkError(e);
  }

  if (!res.ok) {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
    let snippet = '';
    try { snippet = (await res.text()).slice(0, 300); } catch { /* 忽略 */ }
    const retryAfter = res.headers.get('retry-after');
    throw new FeatherError(classifyHttpStatus(res.status), `模型返回 HTTP ${res.status}`, {
      status: res.status,
      body: snippet,
      retryAfter: retryAfter ? Number(retryAfter) || retryAfter : undefined,
    });
  }

  const ctype = res.headers.get('content-type') || '';
  const isSSE = ctype.includes('text/event-stream');
  if (!isSSE && !isOllama) {
    let rawBody = '';
    try { rawBody = await res.text(); } catch { /* 读取失败按协议错误处理 */ }

    if (!streaming) {
      let parsed;
      try { parsed = JSON.parse(rawBody); }
      catch {
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
          `非流式响应不是合法 JSON（${ctype || 'unknown'}）：${rawBody.slice(0, 200)}`);
      }
      if (parsed?.error) {
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
          `非流式响应返回错误对象：${String(parsed.error.message ?? parsed.error).slice(0, 200)}`);
      }
      if (!Array.isArray(parsed?.choices) || parsed.choices.length === 0) {
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
          `非流式响应缺少 choices 数组或为空：${rawBody.slice(0, 200)}`);
      }
      const choice = parsed.choices[0] ?? {};
      if (!choice.message || typeof choice.message !== 'object') {
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
          `非流式响应缺少 message 对象：${rawBody.slice(0, 200)}`);
      }
      const msg = choice.message;
      const ncContent = typeof msg.content === 'string' ? msg.content : '';
      const ncReasoning = String(msg.reasoning_content ?? msg.reasoning ?? '');
      const ncToolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map((tc, i) => {
        const raw = tc?.function?.arguments;
        const rawStr = typeof raw === 'string' ? raw : JSON.stringify(raw ?? {});
        let args = {};
        let complete = true;
        try {
          const parsedArgs = rawStr.trim() ? JSON.parse(rawStr) : {};
          if (parsedArgs === null || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
            complete = false;
          } else {
            args = parsedArgs;
          }
        } catch { complete = false; }
        const name = tc?.function?.name ?? '';
        if (!name) complete = false;
        const rawId = tc?.id;
        if (!rawId) complete = false;
        return {
          id: rawId ?? `call_nc_${i}`,
          name: name || 'unknown',
          arguments: args,
          rawArguments: rawStr,
          complete,
        };
      });
      if (ncContent) onDelta?.({ type: 'text', delta: ncContent });
      return {
        content: ncContent,
        reasoning: ncReasoning,
        toolCalls: ncToolCalls,
        finishReason: choice.finish_reason ?? 'unknown',
        usage: parsed?.usage
          ? { ...parsed.usage, source: TokenSource.MEASURED }
          : { source: TokenSource.UNAVAILABLE },
        ttftMs: null,
        durationMs: Math.round(performance.now() - started),
        streamed: false,
        badFrames: 0,
      };
    }

    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
      `请求了流式响应但服务端返回 ${ctype || 'unknown'}；响应体前 200 字符：${rawBody.slice(0, 200)}`);
  }

  if (isOllama) {
    let content = '';
    let reasoning = '';
    let toolCalls = [];
    let finishReason = 'stop';
    let usage = null;
    let badFrames = 0;
    let idx = 0;

    function parseToolCall(tc) {
      const name = tc.function?.name ?? tc.name ?? '';
      const rawArgs = tc.function?.arguments ?? tc.arguments;
      let args = {};
      let rawArgsStr = '';
      let complete = true;
      if (name === '') complete = false;
      if (typeof rawArgs === 'string') {
        rawArgsStr = rawArgs;
        try { args = JSON.parse(rawArgs); } catch { complete = false; }
      } else if (rawArgs && typeof rawArgs === 'object') {
        rawArgsStr = JSON.stringify(rawArgs);
        args = rawArgs;
      } else if (rawArgs === null || rawArgs === undefined) {
      } else {
        rawArgsStr = String(rawArgs);
        complete = false;
      }
      return {
        id: tc.id ? tc.id : `call_${idx++}`,
        name,
        arguments: args,
        rawArguments: rawArgsStr,
        complete,
      };
    }

    if (!streaming) {
      let json;
      try { json = await res.json(); }
      catch {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onExternalAbort);
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, '响应不是合法 JSON', { ctype });
      }
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onExternalAbort);
      if (json.error) {
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, `Ollama 原生错误: ${json.error}`);
      }
      const msg = json.message ?? {};
      content = msg.content ?? '';
      reasoning = msg.thinking ?? '';
      toolCalls = (msg.tool_calls ?? []).map(parseToolCall);
      if (json.done !== true) {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onExternalAbort);
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
          `Ollama 非流式响应未标记 done:true：${JSON.stringify(json).slice(0, 200)}`);
      }
      finishReason = json.done_reason ?? 'stop';
      if (json.prompt_eval_count !== undefined && json.eval_count !== undefined) {
        usage = {
          prompt_tokens: json.prompt_eval_count,
          completion_tokens: json.eval_count,
          total_tokens: json.prompt_eval_count + json.eval_count,
          source: TokenSource.MEASURED,
        };
      }
      return {
        content,
        reasoning,
        toolCalls,
        finishReason,
        usage: usage ?? { source: TokenSource.UNAVAILABLE },
        ttftMs: null,
        durationMs: Math.round(performance.now() - started),
        streamed: false,
        badFrames: 0,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let doneSeen = false;
    let errorSeen = null;

    function processLine(rawLine) {
      const line = rawLine.trim();
      if (!line) return;
      let chunk;
      try { chunk = JSON.parse(line); } catch { badFrames += 1; return; }
      if (chunk.error) { errorSeen = chunk.error; return; }
      const msg = chunk.message;
      if (msg) {
        if (typeof msg.content === 'string' && msg.content.length) {
          content += msg.content;
          onDelta?.({ type: 'text', delta: msg.content });
        }
        if (typeof msg.thinking === 'string' && msg.thinking.length) {
          reasoning += msg.thinking;
          onDelta?.({ type: 'reasoning', delta: msg.thinking });
        }
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
          for (const tc of msg.tool_calls) {
            toolCalls.push(parseToolCall(tc));
          }
        }
      }
      if (chunk.done) {
        doneSeen = true;
        finishReason = chunk.done_reason ?? 'stop';
        if (chunk.prompt_eval_count !== undefined && chunk.eval_count !== undefined) {
          usage = {
            prompt_tokens: chunk.prompt_eval_count,
            completion_tokens: chunk.eval_count,
            total_tokens: chunk.prompt_eval_count + chunk.eval_count,
            source: TokenSource.MEASURED,
          };
        }
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (ttftMs === null) ttftMs = Math.round(performance.now() - started);
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        for (const line of parts) processLine(line);
      }
      const tail = decoder.decode();
      if (tail) {
        buf += tail;
        if (buf.trim()) processLine(buf);
      }
    } catch (e) {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onExternalAbort);
      if (timeoutCtrl.signal.aborted) {
        const reason = timeoutCtrl.signal.reason?.message;
        if (reason === 'TIMEOUT') throw new FeatherError(ErrorCode.MODEL_TIMEOUT, `流式读取超时 (${timeoutMs}ms)`);
        throw new FeatherError(ErrorCode.CANCELLED, '流式读取被取消');
      }
      throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, `流式连接异常中断: ${e.message}`);
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onExternalAbort);
    }

    if (errorSeen) {
      throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, `Ollama 原生错误: ${errorSeen}`);
    }
    if (!doneSeen) {
      throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, 'NDJSON 流未收到 done 帧（连接可能中断）');
    }
    return {
      content,
      reasoning,
      toolCalls,
      finishReason,
      usage: usage ?? { source: TokenSource.UNAVAILABLE },
      ttftMs,
      durationMs: Math.round(performance.now() - started),
      streamed: true,
      badFrames,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let reasoning = '';
  let finishReason = 'unknown';
  let usage = null;
  let badFrames = 0;
  const acc = new Map();
  let syntheticIdx = -1;
  let lastSlot = -1;
  const nextSyntheticIndex = () => syntheticIdx--;
  let sawDone = false;
  let sawFinishReason = false;
  let corruptFrames = 0;
  let corruptSample = '';
  let dataAfterDone = 0;
  let contentAfterFinish = 0;

  const handleData = (payload) => {
    if (payload === '[DONE]') {
      if (sawDone) return;
      sawDone = true;
      return;
    }

    let chunk;
    try { chunk = JSON.parse(payload); }
    catch {
      badFrames += 1;
      corruptFrames += 1;
      if (!corruptSample) corruptSample = payload.slice(0, 120);
      return;
    }

    if (sawDone) dataAfterDone += 1;

    if (chunk.usage) usage = chunk.usage;

    if (chunk.error) {
      throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
        `模型流中返回错误对象：${String(chunk.error.message ?? chunk.error).slice(0, 200)}`);
    }

    const choice = chunk.choices?.[0];
    if (!choice) return;

    const d = choice.delta ?? {};
    const hasIncrement = (typeof d.content === 'string' && d.content.length > 0)
      || (typeof (d.reasoning_content ?? d.reasoning) === 'string' && (d.reasoning_content ?? d.reasoning).length > 0)
      || (Array.isArray(d.tool_calls) && d.tool_calls.length > 0);
    if (sawFinishReason && hasIncrement) contentAfterFinish += 1;

    if (typeof d.content === 'string' && d.content.length) {
      content += d.content;
      onDelta?.({ type: 'text', delta: d.content });
    }
    const rc = d.reasoning_content ?? d.reasoning;
    if (typeof rc === 'string' && rc.length) {
      reasoning += rc;
      onDelta?.({ type: 'reasoning', delta: rc });
    }

    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        let idx;
        if (Number.isInteger(tc.index)) {
          idx = tc.index;
        } else if (tc.id || acc.size === 0) {
          idx = nextSyntheticIndex();
        } else {
          idx = lastSlot;
        }
        lastSlot = idx;
        const cur = acc.get(idx) ?? { id: undefined, name: undefined, args: '', idChanged: false };
        if (tc.id) {
          if (cur.id && cur.id !== tc.id) cur.idChanged = true;
          cur.id = tc.id;
        }
        const namePart = tc.function?.name || '';
        const argsPart = typeof tc.function?.arguments === 'string' ? tc.function.arguments : '';
        if (namePart) cur.name = (cur.name ?? '') + namePart;
        if (argsPart) cur.args += argsPart;
        acc.set(idx, cur);
        // 把真实参数增量交给上层做可见性反馈；不伪造 token 数或完成百分比。
        onDelta?.({ type: 'tool_delta', index: idx, name: namePart, argsDelta: argsPart });
      }
    }

    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
      sawFinishReason = true;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (ttftMs === null) ttftMs = Math.round(performance.now() - started);

      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':') || line.startsWith('event:')) continue;
        if (!line.startsWith('data:')) continue;
        handleData(line.slice(5).trim());
      }
    }
    buf += decoder.decode();
    if (buf.trim()) {
      const line = buf.trim();
      if (line.startsWith('data:')) handleData(line.slice(5).trim());
      buf = '';
    }

  } catch (e) {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
    if (timeoutCtrl.signal.aborted) {
      const reason = timeoutCtrl.signal.reason?.message;
      if (reason === 'TIMEOUT') throw new FeatherError(ErrorCode.MODEL_TIMEOUT, `流式读取超时 (${timeoutMs}ms)`);
      throw new FeatherError(ErrorCode.CANCELLED, '流式读取被取消');
    }
    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, `流式连接异常中断: ${e.message}`);
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  if (!sawDone && !sawFinishReason) {
    const gotSomething = content.length > 0 || acc.size > 0;
    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, gotSomething
      ? `流结束原因未知（未收到 finish_reason 或 [DONE]），已收到 ${content.length} 字符 / ${acc.size} 个工具调用，不能作为完整结果`
      : '流在未收到 finish_reason 或 [DONE] 的情况下结束，且没有任何内容');
  }

  if (corruptFrames > 0) {
    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
      `流中包含 ${corruptFrames} 个无法解析的数据帧，响应内容可能残缺；首个坏帧：${corruptSample}`);
  }

  if (dataAfterDone > 0 || contentAfterFinish > 0) {
    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
      `流在终止信号之后仍收到数据（[DONE] 后 ${dataAfterDone} 帧，finish_reason 后 ${contentAfterFinish} 段增量），帧序不合法`);
  }

  const toolCalls = [];
  const seenIds = new Set();
  for (const [idx, cur] of [...acc.entries()].sort((a, b) => a[0] - b[0])) {
    const rawArgs = cur.args ?? '';
    let args = {};
    let complete = true;
    try {
      const parsedArgs = rawArgs.trim() ? JSON.parse(rawArgs) : {};
      if (parsedArgs === null || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
        complete = false;
      } else {
        args = parsedArgs;
      }
    } catch {
      complete = false;
    }
    if (!cur.name) complete = false;
    if (cur.idChanged) complete = false;

    let callId = cur.id;
    if (!callId) {
      callId = `call_${idx}`;
      complete = false;
    }
    if (seenIds.has(callId)) {
      complete = false;
      callId = `${callId}#${idx}`;
    }
    seenIds.add(callId);

    toolCalls.push({
      id: callId,
      name: cur.name ?? 'unknown',
      arguments: args,
      rawArguments: rawArgs,
      complete,
    });
  }

  return {
    content,
    reasoning,
    toolCalls,
    finishReason,
    usage: usage
      ? { ...usage, source: TokenSource.MEASURED }
      : { source: TokenSource.UNAVAILABLE },
    ttftMs,
    durationMs: Math.round(performance.now() - started),
    streamed: true,
    badFrames,
  };
}

export function classifyHttpStatus(status) {
  if (status === 401 || status === 403) return ErrorCode.MODEL_AUTH_ERROR;
  if (status === 404) return ErrorCode.MODEL_NOT_FOUND;
  if (status === 429) return ErrorCode.MODEL_RATE_LIMIT;
  if (status === 400 || status === 413 || status === 422) return ErrorCode.MODEL_BAD_REQUEST;
  return ErrorCode.MODEL_HTTP_ERROR;
}

export function isRetryableCode(code, detail) {
  if (code === ErrorCode.MODEL_UNAVAILABLE || code === ErrorCode.MODEL_TIMEOUT) return true;
  if (code === ErrorCode.MODEL_RATE_LIMIT) return true;
  if (code === ErrorCode.MODEL_BAD_STREAM) return true;
  if (code === ErrorCode.MODEL_HTTP_ERROR && Number(detail?.status ?? 0) >= 500) return true;
  return false;
}

export async function chatStreamWithRetry(opts, { maxRetries = 1, onRetry, load } = {}) {
  let attempt = 0;
  while (true) {
    try {
      await load?.throttle(opts.signal);
      const result = await chatStream(opts);
      if (load) load.recordSuccess(result.durationMs ?? 0);
      return result;
    } catch (e) {
      if (load && LoadController.isServiceAnomaly(e.code, e.detail)) {
        const isSevere = e.code === 'MODEL_TIMEOUT' ||
          (e.code === 'MODEL_HTTP_ERROR' && Number(e.detail?.status) === 503);
        if (isSevere) {
          load.recordSevereAnomaly(e.code);
        } else {
          load.recordFailure(e.code);
        }
      }
      if (!isRetryableCode(e.code, e.detail) || attempt >= maxRetries) throw e;
      attempt += 1;
      const waitMs = Number(e.detail?.retryAfter) > 0
        ? Math.min(Number(e.detail.retryAfter) * 1000, 5000)
        : 300 * attempt;
      onRetry?.({ attempt, code: e.code, message: e.message, waitMs, status: e.detail?.status });
      await new Promise((r) => setTimeout(r, waitMs));
      if (opts.signal?.aborted) throw new FeatherError(ErrorCode.CANCELLED, '重试等待期间被取消');
    }
  }
}
