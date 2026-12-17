/**
 * 【做什么】Model Gateway：OpenAI Chat Completions 兼容协议的唯一出口（流式优先）。
 * 【为什么存在】P2 要求真实模型调用。所有协议差异必须收敛在这里，上层 core 不得感知厂商字段。
 * 【如何实现】
 * - 用 Node 内置 fetch 读 SSE，按帧解析；文本增量、推理增量、工具参数分片分别累积。
 * - 工具参数按 index 聚合后一次性 JSON.parse；解析失败标记 incomplete，**不交给执行器**。
 * - 超时用独立 AbortController，与外部取消信号合并；两者分别映射为 MODEL_TIMEOUT / CANCELLED。
 * - 记录 TTFT、总耗时、usage（缺失则标 unavailable）。
 * 【与谁关联】被 core/loop 调用；工具定义格式由 tools/registry 提供（toOpenAITools）。
 * 【不可破坏的约定】
 * - 绝不打印 apiKey；错误详情里也不得出现。
 * - 不完整工具调用必须拒发，不得让模型"猜参数"后执行。
 * - 未知 SSE 字段一律忽略，不得当成文本输出。
 */

import { FeatherError, ErrorCode, TokenSource } from '../core/contracts.mjs';
import { LoadController } from '../runtime/load-control.mjs';
import { normalizeModelBaseURL } from '../runtime/model-config.mjs';

/** 内部工具定义 → OpenAI tools 载荷 */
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

/**
 * 把内部消息 + 图片附件转换为 OpenAI 多模态 messages 载荷。
 * 【做什么】将 user 消息中携带的 attachments（含图片 base64 + MIME）展开为
 * OpenAI Chat Completions 的 content 数组（text part + image_url part）。
 * 【为什么存在】OpenAI 兼容协议的图片理解依赖 content 数组 + image_url 块，
 * 不能仅把文件名写入文本 prompt（那只是"提到图片"，不是"看到图片"）。
 * 【如何实现】
 * - 无附件消息：content 保持字符串（向后兼容，不改变现有行为）。
 * - 有图片附件的 user 消息：content 改为数组，首项为 text（原有文本），
 * 后续每项为 { type:'image_url', image_url:{ url:'data:<mime>;base64,<data>' } }。
 * - 文档类附件（.md/.txt/.json/.csv 等）：内容直接拼入 text 部分（作为上下文），
 * 由上层 context builder 做预算控制，这里只负责协议转换。
 * 【与谁关联】被 chatStream 调用；images 由 core/loop 从 session 附件解析后传入。
 * 【不可破坏的约定】
 * - 不含图片的消息绝不改为数组（保持 KV Cache 前缀稳定）。
 * - base64 数据必须来自已校验的附件，不接受任意 URL。
 */
/**
 * 注意力控制：只展开最近一轮的图片，历史图片降级为文本引用。
 * 【为什么】每轮重复发送所有历史图片 base64 会无意义消耗大量 token 和带宽，
 * 且图片内容不变（同一文件）。模型在第一轮已"看到"图片，后续轮次
 * 通过文本引用即可关联。如果当前任务仍需视觉证据，模型可通过
 * read_attachment 工具重新获取。
 */
/**
 * 【做什么】最终 API 序列化：把内部消息（可能携带 taskId / __recall / __evictionManifest /
 * __summary / _source 等内部治理字段）序列化为"只含 OpenAI 协议允许字段"的消息数组。
 * 【为什么存在】
 * 内部上下文治理（core/context.mjs buildContext 的 planWorkingSet、loop.mjs 主动召回）
 * 依赖这些字段：taskId 区分当前/旧任务 user 以做工作集淘汰，__recall 标记主动召回派生消息，
 * __evictionManifest 标记换出清单。但它们与 OpenAI Chat Completions 协议无关。
 * 此前这些字段随 toApiMessage / buildContext 一路透传到 built.messages，再被 JSON.stringify
 * 写进 body.messages 发给外部 API（外部 API 要么忽略、要么 400，且构成内部状态泄漏）。
 * 要求"不能简单删除 taskId 解决协议问题"——保留内部元数据供治理用，
 * 只在**最终 API 序列化**这一步剥离协议外字段，治理层（buildContext 之前/之中）不受影响。
 * 【如何实现】
 * 白名单式复制：基础字段只保留 role / content / tool_calls / tool_call_id；
 * taskId/__recall/__evictionManifest/__summary/_source 等治理字段一律不复制。
 * 视觉模型路径额外临时保留 attachments 与 tool 消息的 _imageAttachments，
 * 交由 toOpenAIMessages 展开；多模态展开后 toFinalApiMessages 会把这些内部字段彻底剥离。
 * 【与谁关联】
 * 被 chatStream 在 toOpenAIMessages 之前调用；core/loop.mjs 的 buildContext/主动召回
 * 产出带内部字段的 built.messages，经本函数净化后才进请求体。
 * 【不可破坏的约定】
 * - 不改变任何内部治理逻辑（buildContext 内部仍拿到完整内部消息）。
 * - 多模态 attachments→image_url 转换不受影响（在 toOpenAIMessages 运行）。
 * - tool_call/tool_result 配对完整性不受影响（tool_call_id/tool_calls 原样保留）。
 * - 内部附件元数据只能作为多模态转换层的临时输入，绝不能进入最终 HTTP body。
 */
export function toApiPayload(messages, { includeMultimodalMetadata = true } = {}) {
  return messages.map((m) => {
    const out = { role: m.role };
    // content / tool_calls / tool_call_id 是协议字段，原样保留（含数组形式的多模态 content）
    if ('content' in m) out.content = m.content ?? (m.role === 'assistant' ? null : '');
    if (m.tool_calls !== undefined) out.tool_calls = m.tool_calls;
    if (m.tool_call_id !== undefined) out.tool_call_id = m.tool_call_id;
    // attachments 交给 toOpenAIMessages（多模态层）展开；纯文本模型不需要携带，直接丢掉以减负。
    if (includeMultimodalMetadata && m.attachments !== undefined && Array.isArray(m.attachments) && m.attachments.length > 0) {
      out.attachments = m.attachments;
    }
    // 视觉反馈附件是内部字段：仅在视觉模型路径临时保留给 toOpenAIMessages。
    // 不允许它继续进入 body；下面 toFinalApiMessages 会在请求前最终剥离。
    if (includeMultimodalMetadata && m.role === 'tool' && Array.isArray(m._imageAttachments)) {
      const images = m._imageAttachments.filter(
        (a) => a && a.isImage === true && typeof a.base64 === 'string' && a.base64.length > 0,
      );
      if (images.length) out._imageAttachments = images;
    }
    // 其余字段（taskId/__recall/__evictionManifest/__summary/_source 等内部标记）在此被剥离
    return out;
  });
}

/**
 * 【做什么】多模态展开后的最终 API 净化：只保留 chat message 的协议字段。
 * 【为什么存在】toApiPayload 为了让 toOpenAIMessages 看到图片，临时保留了 attachments /
 * _imageAttachments。展开完成后这些内部字段必须彻底消失，否则会随 JSON.stringify(body)
 * 泄漏给外部 API，也可能让严格后端返回 400。
 * 【如何实现】白名单复制 role/content/tool_calls/tool_call_id，不复制任何附件元数据。
 * 【与谁关联】在 chatStream 中位于 toOpenAIMessages 之后、构造 body 之前。
 */
function toFinalApiMessages(messages) {
  return messages.map((m) => {
    const out = { role: m.role };
    if ('content' in m) out.content = m.content ?? (m.role === 'assistant' ? null : '');
    if (m.tool_calls !== undefined) out.tool_calls = m.tool_calls;
    if (m.tool_call_id !== undefined) out.tool_call_id = m.tool_call_id;
    return out;
  });
}

/**
 * 获取消息的图片附件数组。
 * 【做什么】统一提取 user 消息的 attachments 和 tool 消息的 _imageAttachments，
 * 返回含 base64 的图片附件数组（无则返回空数组）。
 * 【为什么需要】P03 视觉反馈闭环：render_preview 工具通过 _imageAttachments 字段
 * 携带截图 base64，需要和用户上传的图片走同一套 image_url 展开逻辑。
 * 【与谁关联】被 toOpenAIMessages 调用；不直接暴露给模型。
 */
function getMessageImages(m) {
  // user 消息：attachments 数组
  if (m.role === 'user' && Array.isArray(m.attachments)) {
    return m.attachments.filter((a) => a.isImage && a.base64);
  }
  // tool 消息：_imageAttachments 数组（render_preview 视觉反馈）
  if (m.role === 'tool' && Array.isArray(m._imageAttachments)) {
    return m._imageAttachments.filter((a) => a.isImage && a.base64);
  }
  return [];
}

export function toOpenAIMessages(messages, { recentImageTurns = 1 } = {}) {
  // 找到最后一个含图片的消息索引（user 或 tool 均可）
  let lastImgIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (getMessageImages(messages[i]).length > 0) {
      lastImgIdx = i;
      break;
    }
  }
  if (lastImgIdx < 0) return messages; // 无图片，原样返回

  // 计算需要展开图片的索引范围（最近 recentImageTurns 个含图片的消息）
  const imgMsgIdxs = [];
  for (let i = lastImgIdx; i >= 0 && imgMsgIdxs.length < recentImageTurns; i--) {
    if (getMessageImages(messages[i]).length > 0) {
      imgMsgIdxs.push(i);
    }
  }
  const expandSet = new Set(imgMsgIdxs);

  let changed = false;
  const out = messages.map((m, idx) => {
    const imgs = getMessageImages(m);
    if (imgs.length === 0) return m;

    if (expandSet.has(idx)) {
      // 最近轮次：完整展开 image_url
      changed = true;
      const content = [
        { type: 'text', text: m.content || '' },
        ...imgs.map((a) => ({
          type: 'image_url',
          image_url: { url: `data:${a.mime};base64,${a.base64}` },
        })),
      ];
      // 保留 tool 消息的 tool_call_id 协议字段
      const result = { role: m.role, content };
      if (m.role === 'tool' && m.tool_call_id !== undefined) {
        result.tool_call_id = m.tool_call_id;
      }
      return result;
    } else {
      // 历史轮次：降级为文本引用（保留文件名，不发送 base64）
      changed = true;
      const refs = imgs.map((a) => `[历史图片: ${a.filename || a.id} (${a.mime})]`);
      const text = (m.content || '') + '\n' + refs.join('\n');
      const result = { role: m.role, content: text };
      if (m.role === 'tool' && m.tool_call_id !== undefined) {
        result.tool_call_id = m.tool_call_id;
      }
      return result;
    }
  });
  return changed ? out : messages;
}

/**
 * 流式对话。
 * @param {object} o
 * @param {string} o.baseURL 形如 http://127.0.0.1:8085/v1
 * @param {string} [o.apiKey]
 * @param {string} o.model
 * @param {Array} o.messages 内部消息（可含 attachments 字段）
 * @param {Array} [o.tools] OpenAI 格式
 * @param {number} [o.temperature=0]
 * @param {number} [o.maxOutputTokens]
 * @param {number} [o.timeoutMs=120000]
 * @param {AbortSignal} [o.signal]
 * @param {(e:{type:string,delta?:string,index?:number,name?:string})=>void} [o.onDelta]
 * @param {boolean} [o.visionEnabled] 当前模型是否支持图片（false 时图片附件降级为文本描述）
 * @param {string} [o.reasoningEffort] 推理强度（'low'|'medium'|'high'|'xhigh'），仅 reasoning 模型生效
 * @param {number} [o.numCtx] 后端上下文窗口（Ollama options.num_ctx）。R14：自动回退到 contextWindow，
 * 使本地预算与后端实际窗口一致。仅当有限正数时透传 Ollama options.num_ctx。
 * 默认 undefined 不传（保持向后兼容，后端用默认值）。
 */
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

  // Provider 感知路由——Ollama 走原生 /api/chat（NDJSON + options.num_ctx 生效），
  // 其他 Provider 走 OpenAI 兼容 /chat/completions（SSE）。
  const isOllama = provider === 'ollama';
  // Ollama 原生 /api/chat 在根路径（不含 /v1），OpenAI 兼容 /chat/completions 在 /v1 下。
  // 【修复】用户只填 host:port（如 http://192.168.1.17:8095，无 /v1）时，此前直接拼
  // `${base}/chat/completions` → 404 立即 FAILED。normalizeModelBaseURL 仅在路径为空时补 /v1，
  // 已有路径（/v1、/api/paas/v4 等）原样保留；Ollama 分支再去掉 /v1 走原生 /api/chat。
  const normalizedBase = normalizeModelBaseURL(baseURL);
  const baseUrl = normalizedBase.replace(/\/v1$/, '');
  const url = isOllama
    ? `${baseUrl}/api/chat`
    : `${normalizedBase}/chat/completions`;

  // 协议净化 + 多模态展开（共享逻辑，不分 Ollama/OpenAI）
  // 视觉模型：toApiPayload 临时保留 attachments / _imageAttachments 供 toOpenAIMessages 展开；
  // 纯文本模型：不保留任何图片元数据，图片绝不进入请求体；
  // 两条路径最终都经过 toFinalApiMessages，确保内部字段不泄漏到 HTTP body。
  const payloadMessages = toApiPayload(messages, { includeMultimodalMetadata: visionEnabled });
  const expandedMessages = visionEnabled
    ? toOpenAIMessages(payloadMessages, { recentImageTurns: 1 })
    : payloadMessages;
  const apiMessages = toFinalApiMessages(expandedMessages);

  // 统一有效窗口：显式 numCtx 优先，未设时回退 contextWindow；仅有限正数才发送。
  const effectiveNumCtx = Number.isFinite(numCtx) && numCtx > 0
    ? numCtx
    : (Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : undefined);
  const hasCtx = Number.isFinite(effectiveNumCtx) && effectiveNumCtx > 0;

  let body;
  if (isOllama) {
    // Ollama tool_calls conversion: arguments string→object, stable unique ID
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

    // Ollama native image messages: convert OpenAI content arrays to Ollama images field.
    // WO-104 P01: render_preview 的图片进入 tool message，原生 Ollama 只处理 user 图片会
    // 让视觉反馈链再次断裂。这里对 user 与 tool 一律转换；assistant 消息不接受图片字段。
    if (visionEnabled) {
      for (const m of ollamaMessages) {
        if (m.role !== 'user' && m.role !== 'tool') continue;
        if (!Array.isArray(m.content)) continue;
        const parts = m.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string');
        const imgs = m.content
          .filter((b) => b && b.type === 'image_url' && typeof b.image_url?.url === 'string')
          .map((b) => b.image_url.url.replace(/^data:[^;,]+;base64,/, ''));
        if (imgs.length) {
          m.content = parts.map((p) => p.text).join('\n');
          m.images = imgs;
        }
      }
    }

    // Ollama options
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
    // OpenAI 兼容协议：stream_options.include_usage，max_tokens，reasoning_effort
    body = {
      model,
      messages: apiMessages,
      temperature,
      ...(streaming ? { stream: true, stream_options: { include_usage: true } } : { stream: false }),
      ...(maxOutputTokens ? { max_tokens: maxOutputTokens } : {}),
      ...(streaming && Array.isArray(tools) && tools.length ? { tools } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      // D01: 非 Ollama 不发送 Ollama 专属 options（OpenAI 兼容端点忽略它）
    };
  }

  const timeoutCtrl = new AbortController();
  const timeoutId = setTimeout(() => timeoutCtrl.abort(new Error('TIMEOUT')), timeoutMs);
  const onExternalAbort = () => timeoutCtrl.abort(new Error('CANCELLED'));
  // 【NRF-WO-065 P02 修复】取消前置检查：若外部 signal 在监听器注册前就已 abort
  // （取消发生在节流等待 / 重试退避 / 请求建立窗口），addEventListener 不会再收到
  // 已派发完毕的 abort 事件 → timeoutCtrl 永不 abort → 请求照发并跑完整个推理，
  // 用户的"停止"被吞掉（实测整改中途取消延迟 6s 才停）。此处 Fail-Closed：已取消即不发起。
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

  // 请求始终带 stream:true（见上方 body），因此只解析流式响应。
  // 此前这里有一个 `const isSSE = ctype.includes('text/event-stream')` 却从未被使用：
  // 服务端若返回 application/json（忽略 stream、或被中间代理聚合），会被当作 SSE 逐行解析，
  // 结果是 content 为空字符串——上层会误以为"模型没说话"，而不是"响应不符合协议"。
  // 这里不再保留误导性的分支判断，改为对非流式响应显式报协议错误（Fail-Closed）。
  const ctype = res.headers.get('content-type') || '';
  const isSSE = ctype.includes('text/event-stream');
  if (!isSSE && !isOllama) {
    let rawBody = '';
    try { rawBody = await res.text(); } catch { /* 读取失败按协议错误处理 */ }

    // 主动请求非流式（streaming:false，如 capabilities.streaming=false 的验收脚本）
    // 时，服务端返回 application/json 是**合法约定**，必须解析，不能当作协议违规。
    // 此前的实现只有 SSE 解析路径，非流式响应会被逐行当 SSE 解析 → content 为空，
    // 上层误以为"模型没说话"。这里补全这条真实存在的路径。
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
      // 非流式响应的完整性由 body 完整到达保证，但仍要求具备协议必需字段：
      // 缺 choices / choices 为空 / 缺 message 说明这不是一次正常补全，
      // 不能当作"空回答"放过去。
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
        // 缺失 finish_reason 时如实记为 unknown，不伪造 stop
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

  // Ollama 原生协议路径
  if (isOllama) {
    let content = '';
    let reasoning = '';
    let toolCalls = [];
    let finishReason = 'stop';
    let usage = null;
    let badFrames = 0;
    let idx = 0; // D03: 唯一内部 ID 索引

    // Unified tool call parsing: produce {id, name, arguments, rawArguments, complete}
    // Matches the OpenAI SSE path contract (loop.mjs reads call.complete).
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
        // null/undefined args is legal for zero-arg tools
      } else {
        // non-object, non-string (number, array, boolean) → invalid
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
      // Ollama native error in non-streaming response
      if (json.error) {
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, `Ollama 原生错误: ${json.error}`);
      }
      const msg = json.message ?? {};
      content = msg.content ?? '';
      reasoning = msg.thinking ?? '';
      toolCalls = (msg.tool_calls ?? []).map(parseToolCall);
      // Ollama 的完成标志是 done:true；done_reason 只在部分版本出现。
      // done 不为 true 说明这不是一次完整补全，不能按正常结果返回。
      if (json.done !== true) {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onExternalAbort);
        throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
          `Ollama 非流式响应未标记 done:true：${JSON.stringify(json).slice(0, 200)}`);
      }
      finishReason = json.done_reason ?? 'stop';
      // Token stats: distinguish missing vs zero
      if (json.prompt_eval_count !== undefined && json.eval_count !== undefined) {
        usage = {
          prompt_tokens: json.prompt_eval_count,
          completion_tokens: json.eval_count,
          total_tokens: json.prompt_eval_count + json.eval_count,
          source: TokenSource.MEASURED,
        };
      }
      // 参数不完整的工具调用保留在结果里（complete=false），由 Registry 拒绝执行。
      // 静默清空会让上层以为"模型没有调用工具"，从而把一次失败的调用当成正常空回答。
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

    // Ollama native NDJSON stream (unified single-frame handler)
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
      // Ollama native error frame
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
      // Flush remaining bytes from TextDecoder (final multi-byte CJK chars)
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
    // No done frame → connection interrupted, incomplete response
    if (!doneSeen) {
      throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, 'NDJSON 流未收到 done 帧（连接可能中断）');
    }
    // If tool calls arrived but none from done frame, rely on parse
    // If no tool calls at all and no content, return what we have
    // 工具参数不完整时，保留 complete=false 的调用交给 Registry 拒绝，
    // 而不是丢弃后返回空 toolCalls + finishReason:'stop'。
    // 旧写法会让上层看到"模型正常结束且没有调用工具"，与 OpenAI SSE 路径语义不一致；
    // 保留标记后，Registry.execute 会以 MODEL_INCOMPLETE_TOOL_CALL 拒绝，不产生任何副作用。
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

 // SSE 主路径（OpenAI 兼容）
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let reasoning = '';
  let finishReason = 'unknown';
  let usage = null;
  let badFrames = 0;
  const acc = new Map(); // index → { id, name, args, idChanged }
  // 后端未给 index 时分配独立的负号槽位，避免与真实 index 冲突。
  let syntheticIdx = -1;
  let lastSlot = -1;
  const nextSyntheticIndex = () => syntheticIdx--;
  // 流结束语义必须被显式记录。
  // 旧实现 `if (payload === '[DONE]') continue;` 只是跳过：既不知道是否收到终止帧，
  // 也不区分"服务端正常收尾"与"连接提前 EOF"。调用方因此无法判断内容是否完整。
  let sawDone = false;          // 收到 [DONE]
  let sawFinishReason = false;  // 收到 finish_reason
  let corruptFrames = 0;        // 数据帧 JSON 解析失败次数
  let corruptSample = '';       // 首个坏帧样本（截断，便于诊断）
  let dataAfterDone = 0;        // [DONE] 之后仍收到的数据帧数
  let contentAfterFinish = 0;   // finish_reason 之后仍收到的内容/工具增量数

  const handleData = (payload) => {
    if (payload === '[DONE]') {
      if (sawDone) return;
      sawDone = true;
      return;
    }

    // 数据帧解析失败说明这一帧携带的内容已经丢失，且无法判断丢的是正文还是
    // 工具参数。坏帧不得被静默跳过——否则后续收到 [DONE] 时会把残缺响应
    // 当成完整结果。这里只记录，等到流结束统一判定。
    let chunk;
    try { chunk = JSON.parse(payload); }
    catch {
      badFrames += 1;
      corruptFrames += 1;
      if (!corruptSample) corruptSample = payload.slice(0, 120);
      return;
    }

    // 终止信号之后不应再出现正文或工具增量。部分后端会在结束后补发 usage 帧
    // （choices 为空），那是合法的；出现内容则说明流语义已经错乱。
    if (sawDone) dataAfterDone += 1;

    if (chunk.usage) usage = chunk.usage;

    // 流中途返回错误对象（HTTP 200 + {"error":...}）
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
    // 厂商扩展：思考内容（不混入正文）
    const rc = d.reasoning_content ?? d.reasoning;
    if (typeof rc === 'string' && rc.length) {
      reasoning += rc;
      onDelta?.({ type: 'reasoning', delta: rc });
    }

    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        // 协议要求每个工具增量带 index；缺失时若这一帧带了 id 就开新槽位，
        // 只带参数增量的帧续到最近槽位。这样既不会把两个不同工具的
        // 参数拼进同一个调用，也支持单工具的连续增量。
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
          // 同一槽位的 ID 在流中途变化，说明后端复用了索引或帧错序；
          // 该调用的身份不可信，交由收敛阶段标记为不完整。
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
        // SSE 注释（`: ping`）、事件类型行、以及非 data 字段均不携带数据帧
        if (!line || line.startsWith(':') || line.startsWith('event:')) continue;
        if (!line.startsWith('data:')) continue;
        handleData(line.slice(5).trim());
      }
    }
    // 流结束时必须 flush TextDecoder：末尾若停在一个多字节字符中间，
    // 这些字节仍在 decoder 内部缓冲里，丢弃会让最后的汉字/emoji 变成乱码。
    buf += decoder.decode();
    // 最后一帧可能没有换行符，残留在 buf 里。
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

  // 结束原因必须明确：收到 finish_reason 或收到 [DONE]，两者皆无即结束未知
  // （连接提前 EOF / 代理截断），不得把已累积的部分内容当完整结果。
  if (!sawDone && !sawFinishReason) {
    const gotSomething = content.length > 0 || acc.size > 0;
    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM, gotSomething
      ? `流结束原因未知（未收到 finish_reason 或 [DONE]），已收到 ${content.length} 字符 / ${acc.size} 个工具调用，不能作为完整结果`
      : '流在未收到 finish_reason 或 [DONE] 的情况下结束，且没有任何内容');
  }

  // 坏的数据帧意味着丢过内容，丢的是正文还是工具参数无法确定。
  // 收到终止信号不等于"响应完整"，此条件下不能返回正常结果。
  if (corruptFrames > 0) {
    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
      `流中包含 ${corruptFrames} 个无法解析的数据帧，响应内容可能残缺；首个坏帧：${corruptSample}`);
  }

  // 终止信号之后仍收到正文/工具增量 → 流的帧序已不可信
  if (dataAfterDone > 0 || contentAfterFinish > 0) {
    throw new FeatherError(ErrorCode.MODEL_BAD_STREAM,
      `流在终止信号之后仍收到数据（[DONE] 后 ${dataAfterDone} 帧，finish_reason 后 ${contentAfterFinish} 段增量），帧序不合法`);
  }

  // 工具调用收敛：每个槽位产出一次调用；身份或参数无法确认时标记 complete=false，
  // 由 Registry 拒绝执行（不产生副作用），而不是静默丢弃或伪造成功。
  const toolCalls = [];
  const seenIds = new Set();
  for (const [idx, cur] of [...acc.entries()].sort((a, b) => a[0] - b[0])) {
    const rawArgs = cur.args ?? '';
    let args = {};
    let complete = true;
    try {
      const parsedArgs = rawArgs.trim() ? JSON.parse(rawArgs) : {};
      // 工具参数在协议上是 JSON object；解析成数组/字符串/数字说明这串参数
      // 已经错位，不能当作可用参数传给工具。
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
      complete = false; // 后端未给 ID：身份不可确认
    }
    // 两个槽位拿到同一个 ID → 无法把调用与结果严格配对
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

/**
 * HTTP 状态 → 结构化错误码。
 * 【为什么细分】旧实现把所有非 2xx 都当 MODEL_HTTP_ERROR，导致 401（密钥错）也会被重试，
 * 既浪费请求又掩盖真因。分类后只有"可恢复"的才重试。
 */
export function classifyHttpStatus(status) {
  if (status === 401 || status === 403) return ErrorCode.MODEL_AUTH_ERROR;
  if (status === 404) return ErrorCode.MODEL_NOT_FOUND;
  if (status === 429) return ErrorCode.MODEL_RATE_LIMIT;
  if (status === 400 || status === 413 || status === 422) return ErrorCode.MODEL_BAD_REQUEST;
  return ErrorCode.MODEL_HTTP_ERROR; // 5xx 与其余
}

/** 哪些错误允许有限重试（其余一律直接反馈给用户） */
export function isRetryableCode(code, detail) {
  if (code === ErrorCode.MODEL_UNAVAILABLE || code === ErrorCode.MODEL_TIMEOUT) return true;
  if (code === ErrorCode.MODEL_RATE_LIMIT) return true;
 // 流中断可以重试：部分输出会被整体丢弃，不会造成半截工具调用被执行
  if (code === ErrorCode.MODEL_BAD_STREAM) return true;
  if (code === ErrorCode.MODEL_HTTP_ERROR && Number(detail?.status ?? 0) >= 500) return true;
  return false;
}

/**
 * 带有限重试 + 自适应负载节流的包装。
 * 【请求冻结】重试直接复用同一个 opts（含不可变的 messages）——不重建上下文、不重新组装请求。
 * 【错误退避】优先尊重后端 Retry-After；否则 300ms × attempt。
 * 【自适应负载】若传入 load（LoadController），每次请求前按其当前档位节流，
 * 请求成功 → load.recordSuccess（缓慢升档），服务级异常 → load.recordFailure（快速降档）。
 * 节流等待可被 opts.signal 取消（用户停止不阻塞，）。
 * 不传 load 时行为与原先完全一致（向后兼容，零新增开销）。
 * @param {object} opts chatStream 参数
 * @param {object} [r]
 * @param {number} [r.maxRetries=1]
 * @param {(r:{attempt:number,code:string,message:string,waitMs:number})=>void} [r.onRetry]
 * @param {import('../runtime/load-control.mjs').LoadController} [r.load] 自适应负载控制器
 */
export async function chatStreamWithRetry(opts, { maxRetries = 1, onRetry, load } = {}) {
  let attempt = 0;
  while (true) {
    // 【负载保护】请求前节流：当前档位要求间隔时，等待到允许时刻（可取消）
    try {
      await load?.throttle(opts.signal);
      const result = await chatStream(opts);
      // 成功 → 记录稳定性证据（连续成功累积，达阈值才缓慢升档，）
      if (load) load.recordSuccess(result.durationMs ?? 0);
      return result;
    } catch (e) {
      // 服务级异常（不可达/超时/流中断/5xx）→ 降档；其他错误不降档（/L08/L09）
      if (load && LoadController.isServiceAnomaly(e.code, e.detail)) {
        // 区分严重/普通：超时(连续) 或 503 服务不可用 → 严重异常（立即停止加压）；
        // 其他服务级异常（单次 5xx/流中断）→ 普通降档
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
      // 取消必须能打断退避等待，否则用户点了停止还要等几秒
      if (opts.signal?.aborted) throw new FeatherError(ErrorCode.CANCELLED, '重试等待期间被取消');
    }
  }
}
