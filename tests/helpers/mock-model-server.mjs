/**
 * 脚本化模型服务（双 Agent 确定性测试基础设施，R1-A P4）
 *
 * 【做什么】起一个本地 SSE 服务，按"请求序号"返回预置的模型响应（文本或 tool_calls）。
 * 【为什么存在】双 Agent 确定性协议测试（D01-D11）必须走真实生产路径
 *   （runDualAgent → runTask → Session → Registry → 工具真实执行 → 报告交接），
 *   不能用 revOverride 跳过 Reviewer 请求路径，也不能写假 runDualAgent。
 *   可控模型响应让每条分支确定可复现，不依赖小模型随机行为。
 * 【如何实现】
 *   - http.createServer，POST /v1/chat/completions 返回 SSE 帧。
 *   - script 是数组，每次请求消费一项：
 *       { text: '...' }                       → 纯文本回答（finish_reason=stop）
 *       { toolCalls: [{name, arguments}] }    → 工具调用（finish_reason=tool_calls）
 *       { fn: (reqIndex, body) => response }   → 动态响应
 *   - 记录每次请求的完整 body（含 messages），供信息隔离/参数断言使用。
 * 【与谁关联】tests/unit.dual-agent.test.mjs。
 */
import http from 'node:http';

const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

export function startMockModel(script, { modelId = 'mock-dev' } = {}) {
  const requests = [];
  let index = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: modelId, object: 'model' }] }));
      return;
    }
    const isOllama = req.url.includes('/api/chat');
    const isOpenAI = req.url.includes('/chat/completions');
    if (req.method !== 'POST' || (!isOllama && !isOpenAI)) {
      res.writeHead(404); res.end(); return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch {}
      const i = index++;
      // headers 记录：用于验证角色级 apiKey 是否真正到达对应端点（NRF-WO-065 P01）。
      // 只记录 Authorization 头，不落盘、不入日志、不参与断言以外的输出。
      requests.push({ index: i, body: parsed, headers: req.headers });
      // 支持三种脚本形态（NRF-WO-065 增补整函数形态，供浏览器/多任务按内容动态响应）：
      //   - script 本身是函数 (i, body) => step        → 全程动态响应（按 messages 内容分支）
      //   - script[i] 是函数 (i, body) => step          → 单步动态
      //   - script[i] 是对象                             → 预置固定响应
      const step = typeof script === 'function'
        ? script(i, parsed)
        : (typeof script[i] === 'function' ? script[i](i, parsed) : script[i]);
      const s = step ?? { text: '' };

      // delayMs：延迟响应，用于制造"任务仍在运行"的窗口（测中断/插话真实链路）。
      if (s.delayMs) { setTimeout(() => emitBody(s, i, isOllama, res), s.delayMs); return; }
      emitBody(s, i, isOllama, res);
      return;

      function emitBody(s, i, isOllama, res) {
      if (isOllama) {
        // Ollama 原生 NDJSON：每行一个 JSON，逐行追加 message.content / message.tool_calls
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
        const ndjson = (o) => res.write(JSON.stringify(o) + '\n');
        if (s.toolCalls && s.toolCalls.length) {
          for (const tc of s.toolCalls) {
            ndjson({ model: modelId, message: {
              role: 'assistant', tool_calls: [{
                id: tc.id ?? `call_${i}`, function: { name: tc.name, arguments: tc.raw ?? tc.arguments ?? {} },
              }],
            }, done: false });
          }
          ndjson({ model: modelId, message: { role: 'assistant', content: '' }, done: true,
            done_reason: s.finishReason ?? 'stop',
            prompt_eval_count: 10, eval_count: 2 });
        } else {
          const text = String(s.text ?? '');
          // reasoning：只发思考内容、不发正文（与 OpenAI 路径语义一致）
          if (s.reasoning) {
            ndjson({ model: modelId, message: { role: 'assistant', content: '', thinking: String(s.reasoning) }, done: false });
          }
          // finishReason 必须透传：Ollama 用 done_reason 表达 length/stop，
          // 硬编码 stop 会让"输出截断"在测试中永远不可复现（Harness 会误判为正常完成）。
          ndjson({ model: modelId, message: { role: 'assistant', content: text }, done: true,
            done_reason: s.finishReason ?? 'stop', prompt_eval_count: 10, eval_count: Math.max(1, Math.ceil(text.length / 4)) });
        }
        res.end();
        return;
      }

      // OpenAI 兼容 SSE
      // fail500：模拟后端 5xx 异常终止（验证"异常不得静默判完成"）
      if (s.fail500) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'internal error', type: 'server_error' } }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache', Connection: 'keep-alive',
      });
      if (s.toolCalls && s.toolCalls.length) {
        s.toolCalls.forEach((tc, k) => {
          res.write(frame({
            choices: [{ delta: { tool_calls: [{
              index: k, id: tc.id ?? `call_${i}_${k}`, type: 'function',
              // raw：直接给出半截参数字符串，用于验证"参数不完整"的拒绝路径
              function: { name: tc.name, arguments: tc.raw ?? JSON.stringify(tc.arguments ?? {}) },
            }] } }],
          }));
        });
        res.write(frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
      } else {
        const text = String(s.text ?? '');
        // reasoning：只发思考内容、不发正文（验证"只有推理没有正式回答"不得被当作报告）
        if (s.reasoning) {
          res.write(frame({ choices: [{ delta: { reasoning_content: String(s.reasoning) } }] }));
        }
        const mid = Math.ceil(text.length / 2);
        if (text.slice(0, mid)) res.write(frame({ choices: [{ delta: { content: text.slice(0, mid) } }] }));
        if (text.slice(mid)) res.write(frame({ choices: [{ delta: { content: text.slice(mid) } }] }));
        res.write(frame({ choices: [{ delta: {}, finish_reason: s.finishReason ?? 'stop' }] }));
      }
      if (s.usage) res.write(frame({ choices: [], usage: s.usage }));
      res.write('data: [DONE]\n\n');
      res.end();
      } // ← emitBody 结束
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseURL: `http://127.0.0.1:${port}/v1`,
        requests,
        get index() { return index; },
        reset() { index = 0; requests.length = 0; },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}
