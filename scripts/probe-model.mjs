#!/usr/bin/env node
/**
 * 【做什么】探测一个 OpenAI 兼容模型服务的真实能力：模型清单、基础对话、流式、工具调用。
 * 【为什么存在】Phase 0/1 需要把"模型服务能不能用"变成可复现的实测证据，而不是靠假设。
 * 【如何实现】只用 Node 内置 fetch；三个探测段：/models、/chat/completions(stream/non-stream)、tools 协议 4 用例。
 * 【与谁关联】被 docs/internal/ENVIRONMENT-SURVEY.md 引用；结论用于 P2.4 模型服务发现与 P10 真实验收。
 * 【不可破坏的约定】不打印、不落盘任何凭据；没有 key 就不发 Authorization 头；失败的用例必须显式标记为未通过。
 *
 * 用法：
 *   FEATHER_BASE=https://api.example.com/v1 FEATHER_MODEL=my-model FEATHER_KEY=xxx node scripts/probe-model.mjs
 *   仅探测本机：FEATHER_BASE=http://127.0.0.1:8085/v1 FEATHER_MODEL=xxx node scripts/probe-model.mjs
 *   （不设 FEATHER_BASE 时默认探测 8085，与 cli 入口 cli/main.mjs 的实际默认一致）
 */

// ── 模型配置统一解析（NRF-WO-007-A §3.1）──
// 不再各自硬编码默认端口。端点只来自 FEATHER_BASE / config/feather.json；
// 两者都无时明确提示需要配置，而不是静默落到某个猜测端口（§3.1 禁止自行猜测端口）。
// 见 NRF-WO-007 §P10.5：不得因探测失败就判模型假死，必须用产品实际调用链端点探测。
import { resolveModelConfig } from '../runtime/model-config.mjs';

const mc = resolveModelConfig({ allowDefault: false });
if (!mc.configured) {
  console.error(`[probe] ${mc.hint}`);
  process.exit(3);
}
const BASE = mc.baseURL;
const MODEL = mc.model;
const KEY = mc.apiKey;

const now = () => performance.now();
const ms = (t) => Math.round(performance.now() - t);
const head = (extra = {}) => ({
  'Content-Type': 'application/json',
  ...(KEY ? { Authorization: `Bearer ${KEY}` } : {}),
  ...extra
});

let failures = 0;
const fail = (msg) => { failures++; console.log(`  ✗ ${msg}`); };
const pass = (msg) => console.log(`  ✓ ${msg}`);

const main = async () => {
  console.log(`BASE=${BASE}`);
  if (!MODEL) console.log('MODEL=(未指定，将自动从 /models 选择)');

  // ── 1. 服务与模型清单
  let model = MODEL;
  try {
    const t = now();
    const r = await fetch(`${BASE}/models`, { headers: head() });
    const j = await r.json();
    const ids = (j.data || []).map((m) => m.id);
    console.log(`\n[1] GET /models  HTTP ${r.status}  ${ms(t)}ms`);
    if (ids.length) {
      pass(`可用模型 ${ids.length} 个: ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ' …' : ''}`);
      if (!model) model = ids[0];
      const found = (j.data || []).find((m) => m.id === model);
      if (found?.max_model_len) console.log(`     max_model_len=${found.max_model_len}`);
    } else fail('返回 0 个模型');
  } catch (e) {
    console.log(`\n[1] GET /models  FAILED  ${e.message} (cause=${e.cause?.code || 'n/a'})`);
    console.log('    服务不可达。请检查：端点是否正确、服务是否启动、是否需要代理。');
    process.exit(1);
  }
  console.log(`    使用模型: ${model}`);

  // ── 2. 非流式对话 + usage
  try {
    const t = now();
    const r = await fetch(`${BASE}/chat/completions`, {
      method: 'POST', headers: head(),
      body: JSON.stringify({ model, messages: [{ role: 'user', content: '回答一个字：好' }], max_tokens: 16, temperature: 0 })
    });
    const j = await r.json();
    console.log(`\n[2] POST /chat/completions (non-stream)  HTTP ${r.status}  ${ms(t)}ms`);
    if (r.ok) {
      pass(`content=${JSON.stringify(j.choices?.[0]?.message?.content)}  finish=${j.choices?.[0]?.finish_reason}`);
      console.log(`     usage=${JSON.stringify(j.usage)}`);
    } else fail(`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  } catch (e) { console.log(`\n[2] FAILED  ${e.message}`); fail('非流式请求失败'); }

  // ── 3. 流式
  try {
    const t = now();
    const r = await fetch(`${BASE}/chat/completions`, {
      method: 'POST', headers: head({ Accept: 'text/event-stream' }),
      body: JSON.stringify({ model, messages: [{ role: 'user', content: '数到三' }], max_tokens: 32, stream: true, temperature: 0 })
    });
    console.log(`\n[3] POST /chat/completions (stream)  HTTP ${r.status}  content-type=${r.headers.get('content-type')}`);
    if (!r.ok) fail(`HTTP ${r.status}`);
    else {
      const rd = r.body.getReader(); const dec = new TextDecoder();
      let frames = 0, text = '', ttft = 0, buf = '';
      while (true) {
        const { done, value } = await rd.read();
        if (done) break;
        frames++;
        if (!ttft) ttft = ms(t);
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n'); buf = lines.pop() || '';
        for (const ln of lines) {
          if (!ln.startsWith('data:')) continue;
          const d = ln.slice(5).trim();
          if (d === '[DONE]') continue;
          try { const jj = JSON.parse(d); const c = jj.choices?.[0]?.delta?.content; if (c) text += c; } catch { /* 不完整帧 */ }
        }
      }
      if (text) pass(`TTFT=${ttft}ms  帧=${frames}  总耗时=${ms(t)}ms  文本=${JSON.stringify(text.slice(0, 40))}`);
      else fail('流式未产出任何文本');
    }
  } catch (e) { console.log(`\n[3] FAILED  ${e.message}`); fail('流式请求失败'); }

  // ── 4. 工具调用协议（4 用例）
  const tools = [{
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取文件内容。仅在需要查看文件时调用。',
      parameters: { type: 'object', properties: { path: { type: 'string', description: '相对路径' } }, required: ['path'] }
    }
  }];
  const toolCase = async (label, messages, expectTool) => {
    try {
      const t = now();
      const r = await fetch(`${BASE}/chat/completions`, {
        method: 'POST', headers: head(),
        body: JSON.stringify({ model, tools, temperature: 0, max_tokens: 256, messages })
      });
      const j = await r.json();
      const tc = j.choices?.[0]?.message?.tool_calls;
      const has = !!tc?.length;
      const ok = has === expectTool;
      console.log(`\n[4] ${label}  HTTP ${r.status}  ${ms(t)}ms`);
      if (has) console.log(`     tool_call: ${tc[0].function?.name} ${tc[0].function?.arguments}`);
      else console.log(`     content=${JSON.stringify((j.choices?.[0]?.message?.content || '').slice(0, 80))}`);
      ok ? pass(expectTool ? '按预期调用工具' : '按预期未调用工具') : fail(expectTool ? '未产生工具调用' : '不应调用工具却调用了');
    } catch (e) { console.log(`\n[4] ${label} FAILED  ${e.message}`); fail('请求异常'); }
  };

  console.log('\n[4] 工具调用协议');
  await toolCase('T1 应调用', [
    { role: 'system', content: '你需要使用工具时必须调用工具，不要编造文件内容。' },
    { role: 'user', content: '请读取 src/index.js。' }
  ], true);
  await toolCase('T2 不应调用', [{ role: 'user', content: '1+1 等于几？直接回答数字。' }], false);
  await toolCase('T3 结果回填', [
    { role: 'user', content: '读取 config.json 并告诉我端口号。' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"config.json"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: '{"port": 8085}' }
  ], false);

  console.log(`\n=== 结论：${failures === 0 ? 'PASS（全部探测项通过）' : `FAIL（${failures} 项未通过）`} ===`);
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((e) => { console.error('EXCEPTION', e.message); process.exit(1); });
