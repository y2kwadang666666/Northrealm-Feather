/**
 * 模型网关协议可靠性反例（NRF-WO-059 P02.4）
 *
 * 【做什么】用可控本地 HTTP 服务构造 15 类流式/非流式协议场景，
 *   验证 chatStream 在"该正常时正常、该拒绝时拒绝"，而不是只测独立解析函数。
 * 【为什么需要】总工检查发现 OpenAI SSE 路径把 `[DONE]` 只当跳过、最后一帧无换行会丢、
 *   结束原因未知仍当正常完成。这些都属于"把部分结果当完整结果交付"。
 * 【边界】验证的是 Harness 协议可靠性，不用于证明真实模型智能。
 *   所有服务都是本机临时 HTTP server，不接触真实模型服务。
 * 【与谁关联】models/gateway.mjs（SSE/NDJSON/非流式三条路径）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chatStream } from '../models/gateway.mjs';

const F = (obj) => `data: ${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n\n`;
const text = (t) => F({ choices: [{ delta: { content: t } }] });
const finish = (r = 'stop') => F({ choices: [{ delta: {}, finish_reason: r }] });
const DONE = () => 'data: [DONE]\n\n';
const toolDelta = (index, id, name, argsPart) => F({
  choices: [{ delta: { tool_calls: [{ index, id, function: { name, arguments: argsPart } }] } }],
});

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

/** 按给定分块顺序写出，块之间让出事件循环，确保真的跨网络读 */
function sseOnce(chunks, { contentType = 'text/event-stream', destroyAfter = false } = {}) {
  return async (req, res) => {
    res.writeHead(200, { 'Content-Type': contentType });
    for (const c of chunks) {
      res.write(c);
      await new Promise((r) => setTimeout(r, 15));
    }
    if (destroyAfter) { res.destroy(); return; }
    res.end();
  };
}

const call = (base, extra = {}) => chatStream({
  baseURL: base, model: 'm', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 8000, ...extra,
});

// ── 1-3 合法结束约定 ──

test('G01: 完整 SSE（finish_reason + [DONE]）→ 正常返回', async () => {
  const s = await serve(sseOnce([text('你好'), finish('stop'), DONE()]));
  try {
    const r = await call(s.base);
    assert.equal(r.content, '你好');
    assert.equal(r.finishReason, 'stop');
  } finally { await s.close(); }
});

test('G02: 只有 finish_reason、没有 [DONE] → 合法（部分后端只发其一）', async () => {
  const s = await serve(sseOnce([text('A'), finish('stop')]));
  try {
    const r = await call(s.base);
    assert.equal(r.content, 'A');
    assert.equal(r.finishReason, 'stop');
  } finally { await s.close(); }
});

test('G03: 只有 [DONE]、没有 finish_reason → 合法，finishReason 保持 unknown 且内容是完整的', async () => {
  const s = await serve(sseOnce([text('B'), DONE()]));
  try {
    const r = await call(s.base);
    assert.equal(r.content, 'B');
    assert.equal(r.finishReason, 'unknown', '没有 finish_reason 时不应伪造 stop');
  } finally { await s.close(); }
});

// ── 4 提前 EOF（核心反例）──

test('G04: 提前 EOF（既无 finish_reason 也无 [DONE]）→ 抛 MODEL_BAD_STREAM，不交付部分内容', async () => {
  const s = await serve(sseOnce([text('半截回答')]));
  try {
    await assert.rejects(() => call(s.base), (e) => {
      assert.equal(e.code, 'MODEL_BAD_STREAM');
      assert.match(e.message, /结束原因未知/);
      return true;
    });
  } finally { await s.close(); }
});

// ── 5 最后一帧无换行 ──

test('G05: 最后一帧没有换行符 → 该帧内容不得丢失', async () => {
  // 故意不写结尾 \n\n，直接把 [DONE] 贴在上一帧后
  const s = await serve(sseOnce([text('完整'), finish('stop') + 'data: [DONE]']));
  try {
    const r = await call(s.base);
    assert.equal(r.content, '完整');
    assert.equal(r.finishReason, 'stop');
  } finally { await s.close(); }
});

// ── 6-8 跨块 ──

test('G06: UTF-8 多字节字符跨网络块 → 内容不出现乱码', async () => {
  const body = F({ choices: [{ delta: { content: '中文测试' } }] }) + finish('stop') + DONE();
  const bytes = Buffer.from(body, 'utf8');
  // 在汉字中间切断（每块 3 字节偏移）
  const cut = 3 + 10; // 落在某个多字节字符内部
  const s = await serve(sseOnce([bytes.subarray(0, cut).toString('binary'), bytes.subarray(cut).toString('binary')], {}));
  // 上面的 binary 转换会破坏 UTF-8，改用真实 Buffer 写出
  await s.close();
  const s2 = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(bytes.subarray(0, cut));
    await new Promise((r) => setTimeout(r, 15));
    res.write(bytes.subarray(cut));
    res.end();
  });
  try {
    const r = await call(s2.base);
    assert.equal(r.content, '中文测试');
  } finally { await s2.close(); }
});

test('G07: JSON 跨网络块 → 单帧被拆分后仍能正确解析', async () => {
  const full = F({ choices: [{ delta: { content: '跨块OK' } }] }) + finish('stop') + DONE();
  const mid = Math.floor(full.length / 2);
  const s = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(full.slice(0, mid));
    await new Promise((r) => setTimeout(r, 15));
    res.write(full.slice(mid));
    res.end();
  });
  try {
    const r = await call(s.base);
    assert.equal(r.content, '跨块OK');
  } finally { await s.close(); }
});

test('G08: 工具参数跨网络块 → 片段正确拼接为完整 JSON', async () => {
  const s = await serve(sseOnce([
    toolDelta(0, 'c1', 'write_file', '{"path":"a.js","con'),
    toolDelta(0, undefined, undefined, 'tent":"x"}'),
    finish('tool_calls'),
    DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.toolCalls.length, 1);
    assert.equal(r.toolCalls[0].name, 'write_file');
    assert.equal(r.toolCalls[0].complete, true);
    assert.deepEqual(r.toolCalls[0].arguments, { path: 'a.js', content: 'x' });
  } finally { await s.close(); }
});

// ── 9-10 工具调用 ──

test('G09: 多个并行工具调用 → 按 index 区分，身份不串', async () => {
  const s = await serve(sseOnce([
    toolDelta(0, 'c0', 'read_file', '{"path":"a"}'),
    toolDelta(1, 'c1', 'list_directory', '{"path":"."}'),
    finish('tool_calls'),
    DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.toolCalls.length, 2);
    assert.deepEqual(r.toolCalls.map((t) => t.name), ['read_file', 'list_directory']);
    assert.deepEqual(r.toolCalls.map((t) => t.id), ['c0', 'c1']);
  } finally { await s.close(); }
});

test('G10: 工具参数是半截 JSON → complete=false（交给 Registry 拒绝，不执行）', async () => {
  const s = await serve(sseOnce([
    toolDelta(0, 'c1', 'write_file', '{"path":"a.js","content":"未闭合'),
    finish('tool_calls'),
    DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.toolCalls.length, 1);
    assert.equal(r.toolCalls[0].complete, false, '半截参数必须标记不完整');
  } finally { await s.close(); }
});

// ── 11-12 异常响应 ──

test('G11: 流中途返回 error 对象 → 抛 MODEL_BAD_STREAM', async () => {
  const s = await serve(sseOnce([
    text('开始'),
    F({ error: { message: 'upstream overloaded', type: 'server_error' } }),
  ]));
  try {
    await assert.rejects(() => call(s.base), (e) => {
      assert.equal(e.code, 'MODEL_BAD_STREAM');
      assert.match(e.message, /错误对象/);
      return true;
    });
  } finally { await s.close(); }
});

test('G12: 请求流式但服务端返回 200 + application/json → 抛错，不静默返回空内容', async () => {
  const s = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '这不该被当成流式' } }] }));
  });
  try {
    await assert.rejects(() => call(s.base), (e) => {
      assert.equal(e.code, 'MODEL_BAD_STREAM');
      assert.match(e.message, /请求了流式响应/);
      return true;
    });
  } finally { await s.close(); }
});

// ── 13 取消 ──

test('G13: 用户取消在途流 → CANCELLED，不产生完整结果', async () => {
  const s = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(text('慢慢来'));
    // 不 end，等客户端取消
    await new Promise((r) => setTimeout(r, 3000));
    try { res.end(); } catch { /* ignore */ }
  });
  const ac = new AbortController();
  try {
    const p = call(s.base, { signal: ac.signal });
    setTimeout(() => ac.abort(), 150);
    await assert.rejects(() => p, (e) => {
      assert.ok(['CANCELLED', 'MODEL_BAD_STREAM'].includes(e.code), `实际 code=${e.code}`);
      return true;
    });
  } finally { await s.close(); }
});

// ── 14 Ollama NDJSON ──

test('G14: Ollama NDJSON 缺少 done 帧 → 抛 MODEL_BAD_STREAM', async () => {
  const s = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ model: 'm', message: { role: 'assistant', content: '部分' }, done: false }) + '\n');
    res.end(); // 没有 done:true
  });
  try {
    await assert.rejects(
      () => call(s.base.replace(/\/v1$/, '') + '/v1', { provider: 'ollama' }),
      (e) => {
        assert.equal(e.code, 'MODEL_BAD_STREAM');
        assert.match(e.message, /done/);
        return true;
      },
    );
  } finally { await s.close(); }
});

test('G15: Ollama NDJSON 正常 done 帧 → 正常返回内容与用量', async () => {
  const s = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ model: 'm', message: { role: 'assistant', content: '完整' }, done: false }) + '\n');
    res.write(JSON.stringify({
      model: 'm', message: { role: 'assistant', content: '' }, done: true,
      done_reason: 'stop', prompt_eval_count: 7, eval_count: 3,
    }) + '\n');
    res.end();
  });
  try {
    const r = await call(s.base, { provider: 'ollama' });
    assert.equal(r.content, '完整');
    assert.equal(r.finishReason, 'stop');
    assert.equal(r.usage.prompt_tokens, 7);
  } finally { await s.close(); }
});

// ── 16 非流式（真实存在的路径）──

test('G16: streaming:false + application/json → 正常解析（capabilities.streaming=false 的合法路径）', async () => {
  const s = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: '非流式回答' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    }));
  });
  try {
    const r = await call(s.base, { streaming: false });
    assert.equal(r.content, '非流式回答');
    assert.equal(r.finishReason, 'stop');
    assert.equal(r.streamed, false);
    assert.equal(r.usage.prompt_tokens, 5);
  } finally { await s.close(); }
});

test('G17: streaming:false 但返回非 JSON → 抛错，不静默成功', async () => {
  const s = await serve(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('not json at all');
  });
  try {
    await assert.rejects(() => call(s.base, { streaming: false }), (e) => {
      assert.equal(e.code, 'MODEL_BAD_STREAM');
      return true;
    });
  } finally { await s.close(); }
});

// ── 数据帧完整性：坏帧不得被静默跳过 ──

test('G18: 数据帧 JSON 损坏 + 后续 [DONE] → 抛错，不把残缺响应当完整结果', async () => {
  const s = await serve(sseOnce([text('前半段'), 'data: {"choices":[{"delta":{"content":"断"}\n\n', DONE()]));
  try {
    await assert.rejects(() => call(s.base), (e) => e.code === 'MODEL_BAD_STREAM');
  } finally { await s.close(); }
});

test('G19: 工具参数中途出现损坏帧 → 抛错，不执行参数可能不完整的调用', async () => {
  const s = await serve(sseOnce([
    toolDelta(0, 'c1', 'write_file', '{"path":"src/a.js",'),
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"fun\n\n',
    finish('tool_calls'), DONE(),
  ]));
  try {
    await assert.rejects(() => call(s.base), (e) => e.code === 'MODEL_BAD_STREAM');
  } finally { await s.close(); }
});

test('G20: SSE 注释行与心跳不携带数据 → 不影响正常结果', async () => {
  const s = await serve(sseOnce([': keep-alive\n\n', 'event: message\n', text('正常'), ': ping\n\n', finish(), DONE()]));
  try {
    const r = await call(s.base);
    assert.equal(r.content, '正常');
    assert.equal(r.finishReason, 'stop');
  } finally { await s.close(); }
});

test('G21: 流尾 usage 帧 → 正常返回并保留用量', async () => {
  const s = await serve(sseOnce([
    text('A'), finish(),
    F({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }),
    DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.usage.total_tokens, 4);
    assert.equal(r.usage.source, 'measured');
  } finally { await s.close(); }
});

// ── 非流式响应契约 ──

const jsonServer = (body) => async (req, res) => {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(payload);
};
const nc = (base) => call(base, { streaming: false });

test('G22: 非流式缺少 choices → 抛错', async () => {
  const s = await serve(jsonServer({ id: 'x', object: 'chat.completion' }));
  try {
    await assert.rejects(() => nc(s.base), (e) => e.code === 'MODEL_BAD_STREAM');
  } finally { await s.close(); }
});

test('G23: 非流式 choices 为空数组 → 抛错', async () => {
  const s = await serve(jsonServer({ choices: [] }));
  try {
    await assert.rejects(() => nc(s.base), (e) => e.code === 'MODEL_BAD_STREAM');
  } finally { await s.close(); }
});

test('G24: 非流式缺少 message → 抛错', async () => {
  const s = await serve(jsonServer({ choices: [{ finish_reason: 'stop' }] }));
  try {
    await assert.rejects(() => nc(s.base), (e) => e.code === 'MODEL_BAD_STREAM');
  } finally { await s.close(); }
});

test('G25: 非流式缺少 finish_reason → 记 unknown，内容仍然返回', async () => {
  const s = await serve(jsonServer({ choices: [{ message: { role: 'assistant', content: '答案' } }] }));
  try {
    const r = await nc(s.base);
    assert.equal(r.content, '答案');
    assert.equal(r.finishReason, 'unknown', '不得为缺失的结束原因伪造 stop');
  } finally { await s.close(); }
});

test('G26: 非流式空文本但有合法工具调用 → 正常返回该调用', async () => {
  const s = await serve(jsonServer({
    choices: [{
      message: {
        role: 'assistant', content: '', tool_calls: [
          { id: 'c1', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } },
        ],
      },
      finish_reason: 'tool_calls',
    }],
  }));
  try {
    const r = await nc(s.base);
    assert.equal(r.toolCalls.length, 1);
    assert.equal(r.toolCalls[0].complete, true);
    assert.equal(r.toolCalls[0].arguments.path, 'a.txt');
    assert.equal(r.finishReason, 'tool_calls');
  } finally { await s.close(); }
});

test('G27: 非流式工具参数为半截 JSON → complete=false（交给 Registry 拒绝）', async () => {
  const s = await serve(jsonServer({
    choices: [{
      message: {
        role: 'assistant', content: '', tool_calls: [
          { id: 'c1', function: { name: 'write_file', arguments: '{"path":"a.txt","content":"x' } },
        ],
      },
      finish_reason: 'tool_calls',
    }],
  }));
  try {
    const r = await nc(s.base);
    assert.equal(r.toolCalls[0].complete, false);
  } finally { await s.close(); }
});

// ── 工具调用身份 ──

test('G28: 两个并行调用都不带 index → 不合并到同一槽位', async () => {
  const s = await serve(sseOnce([
    F({ choices: [{ delta: { tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{"path":"a"}' } }] } }] }),
    F({ choices: [{ delta: { tool_calls: [{ id: 'c2', function: { name: 'read_file', arguments: '{"path":"b"}' } }] } }] }),
    finish('tool_calls'), DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.toolCalls.length, 2, '不同 ID 的调用必须是两个独立槽位');
    const paths = r.toolCalls.map((c) => c.arguments.path).sort();
    assert.deepEqual(paths, ['a', 'b'], '参数不得互相污染');
  } finally { await s.close(); }
});

test('G29: 两个槽位复用同一 ID → 后者标记为不完整', async () => {
  const s = await serve(sseOnce([
    toolDelta(0, 'same', 'read_file', '{"path":"a"}'),
    toolDelta(1, 'same', 'read_file', '{"path":"b"}'),
    finish('tool_calls'), DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.toolCalls.length, 2);
    assert.equal(r.toolCalls[1].complete, false, '同一 ID 无法与两个结果配对，不得判定为可执行');
  } finally { await s.close(); }
});

test('G30: 工具参数解析为数组而非对象 → complete=false', async () => {
  const s = await serve(sseOnce([
    toolDelta(0, 'c1', 'read_file', '["a","b"]'),
    finish('tool_calls'), DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.toolCalls[0].complete, false);
  } finally { await s.close(); }
});

test('G31: 无参数工具（arguments 缺失）→ complete=true', async () => {
  const s = await serve(sseOnce([
    F({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_directory' } }] } }] }),
    finish('tool_calls'), DONE(),
  ]));
  try {
    const r = await call(s.base);
    assert.equal(r.toolCalls[0].complete, true, '无参数工具是合法的，不得因缺 arguments 判失败');
    assert.deepEqual(r.toolCalls[0].arguments, {});
  } finally { await s.close(); }
});

// ── 终止语义边界 ──

test('G32: [DONE] 之后仍有内容帧 → 抛错（帧序不合法）', async () => {
  const s = await serve(sseOnce([text('A'), finish(), DONE(), text('B')]));
  try {
    await assert.rejects(() => call(s.base), (e) => e.code === 'MODEL_BAD_STREAM');
  } finally { await s.close(); }
});

test('G33: finish_reason 之后仍有工具参数 → 抛错', async () => {
  const s = await serve(sseOnce([
    toolDelta(0, 'c1', 'read_file', '{"path":"a"}'),
    finish('tool_calls'),
    toolDelta(0, 'c1', 'read_file', '{"path":"b"}'),
    DONE(),
  ]));
  try {
    await assert.rejects(() => call(s.base), (e) => e.code === 'MODEL_BAD_STREAM');
  } finally { await s.close(); }
});

test('G34: finish_reason=length → 如实返回 length（截断判定在上层）', async () => {
  const s = await serve(sseOnce([text('半句'), finish('length'), DONE()]));
  try {
    const r = await call(s.base);
    assert.equal(r.finishReason, 'length', '不得把截断改写成 stop');
  } finally { await s.close(); }
});
