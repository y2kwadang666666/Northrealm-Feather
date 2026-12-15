// Tests for mock-model-server.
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
      requests.push({ index: i, body: parsed, headers: req.headers });
      const step = typeof script === 'function'
        ? script(i, parsed)
        : (typeof script[i] === 'function' ? script[i](i, parsed) : script[i]);
      const s = step ?? { text: '' };

      if (s.delayMs) { setTimeout(() => emitBody(s, i, isOllama, res), s.delayMs); return; }
      emitBody(s, i, isOllama, res);
      return;

      function emitBody(s, i, isOllama, res) {
      if (isOllama) {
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
          if (s.reasoning) {
            ndjson({ model: modelId, message: { role: 'assistant', content: '', thinking: String(s.reasoning) }, done: false });
          }
          ndjson({ model: modelId, message: { role: 'assistant', content: text }, done: true,
            done_reason: s.finishReason ?? 'stop', prompt_eval_count: 10, eval_count: Math.max(1, Math.ceil(text.length / 4)) });
        }
        res.end();
        return;
      }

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
              function: { name: tc.name, arguments: tc.raw ?? JSON.stringify(tc.arguments ?? {}) },
            }] } }],
          }));
        });
        res.write(frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
      } else {
        const text = String(s.text ?? '');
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
      }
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
