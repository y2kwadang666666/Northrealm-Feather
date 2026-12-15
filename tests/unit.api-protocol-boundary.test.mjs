// Tests for unit.api-protocol-boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, assertContextProtocol } from '../core/context.mjs';
import { toOpenAIMessages, toApiPayload } from '../models/gateway.mjs';

function toApiMessage(m) {
  if (m.role === 'assistant') {
    const out = { role: 'assistant', content: m.content || null };
    if (m.taskId != null) out.taskId = m.taskId;
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      out.tool_calls = m.tool_calls.map((tc) => ({
        id: tc.id, type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
      }));
    }
    return out;
  }
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content ?? '' };
  }
  const out = { role: m.role, content: m.content ?? '' };
  if (m.taskId != null) out.taskId = m.taskId;
  return out;
}

const INTERNAL = new Set(['taskId', '__recall', '__evictionManifest', '__summary', '_source']);

function makeInternalSeq() {
  const OLD = 'task-OLD';
  const CUR = 'task-CUR';
  const big = '甲乙丙丁戊己庚辛壬癸'.repeat(300) + '\n' + '数据记录：';
  const seq = [
    { role: 'system', content: 'You are Northrealm Feather, a concise engineering assistant.' },
    { role: 'user', content: '请梳理 m0 模块的所有函数签名并生成接口文档。', taskId: OLD },
    { role: 'assistant', content: '我先读取模块。', taskId: OLD },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"m0.js"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: big },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{"path":"m1.js"}' } }] },
    { role: 'tool', tool_call_id: 'call_2', content: big },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_3', type: 'function', function: { name: 'read_file', arguments: '{"path":"m2.js"}' } }] },
    { role: 'tool', tool_call_id: 'call_3', content: big },
    { role: 'user', content: '基于刚才的文档，给我一份 m0 的重构建议。', taskId: CUR },
  ];
  return { seq, OLD, CUR };
}

test('A01: 最终 API 序列化只输出协议允许字段（剥离内部元数据）', async () => {
  const { seq, OLD, CUR } = makeInternalSeq();
  const apiMessages = seq.map(toApiMessage);
  assert.ok(apiMessages.some((m) => m.taskId === OLD), '内部序列应含旧任务 taskId');
  assert.ok(apiMessages.some((m) => m.taskId === CUR), '内部序列应含当前任务 taskId');

  const built = await buildContext({
    systemPrompt: 'You are Northrealm Feather.',
    toolDefs: [],
    goal: '重构建议',
    messages: apiMessages,
    contextWindow: 8192,
    maxOutputTokens: 2048,
    options: { workingSet: true, recentUnits: 3, activeTaskId: CUR },
  });

  const withRecall = [...built.messages, { role: 'user', content: '[历史参考] 旧项目代号 ZEPHYR', __recall: true }];

  const beforeHasInternal = withRecall.some((m) => Object.keys(m).some((k) => INTERNAL.has(k)));
  assert.ok(beforeHasInternal, '净化前内部消息应携带内部治理字段（taskId/__recall/__evictionManifest 之一）');

  const payload = toApiPayload(withRecall);

  for (const m of payload) {
    const keys = Object.keys(m);
    const leaked = keys.filter((k) => INTERNAL.has(k));
    assert.equal(leaked.length, 0, `消息 ${JSON.stringify(m).slice(0, 120)} 泄漏内部字段 [${leaked}]`);
    assert.ok(['system', 'user', 'assistant', 'tool'].includes(m.role), 'role 必须合法');
    if (m.role === 'tool') assert.ok(m.tool_call_id, 'tool 消息需保留 tool_call_id');
    if (m.role === 'assistant' && m.tool_calls) assert.ok(Array.isArray(m.tool_calls), 'assistant tool_calls 需保留');
  }

  const bodyJson = JSON.stringify({ model: 'x', messages: payload });
  for (const k of ['"taskId"', '"__recall"', '"__evictionManifest"', '"__summary"', '"_source"']) {
    assert.ok(!bodyJson.includes(k), `body JSON 不应包含 ${k}`);
  }
});

test('A02: 内部治理未因剥离失效——working-set 仍按 taskId 换出旧任务、保护当前任务', async () => {
  const { seq, OLD, CUR } = makeInternalSeq();
  const apiMessages = seq.map(toApiMessage);

  const built = await buildContext({
    systemPrompt: 'You are Northrealm Feather.',
    toolDefs: [],
    goal: '重构建议',
    messages: apiMessages,
    contextWindow: 8192,
    maxOutputTokens: 2048,
    options: { workingSet: true, recentUnits: 3, activeTaskId: CUR },
  });
  const text = built.messages.map((m) => m.content).join('\n');
  assert.ok(!text.includes('请梳理 m0 模块的所有函数签名'), '旧任务 user 应被 working-set 换出');
  assert.ok(text.includes('基于刚才的文档，给我一份 m0 的重构建议'), '当前任务 user 应被保护');

  const builtNoTask = await buildContext({
    systemPrompt: 'You are Northrealm Feather.',
    toolDefs: [],
    goal: '重构建议',
    messages: apiMessages,
    contextWindow: 8192,
    maxOutputTokens: 2048,
    options: { workingSet: true, recentUnits: 3, activeTaskId: null },
  });
  const textNoTask = builtNoTask.messages.map((m) => m.content).join('\n');
  assert.ok(textNoTask.includes('请梳理 m0 模块的所有函数签名'), '不传 activeTaskId 时所有 user 受保护，旧任务 goal 保留');
});

test('A03: 多模态转换不受剥离影响（attachments→image_url 仍生效）', () => {
  const msgs = [
    { role: 'user', content: '看图', taskId: 't1', attachments: [{ isImage: true, base64: 'AAAA', mime: 'image/png', filename: 'x.png' }] },
    { role: 'assistant', content: 'ok', taskId: 't1' },
  ];
  const stripped = msgs.map((m) => {
    const o = { role: m.role, content: m.content ?? '' };
    if (m.attachments) o.attachments = m.attachments;
    return o;
  });
  const out = toOpenAIMessages(stripped, { recentImageTurns: 1 });
  const first = out[0];
  assert.ok(Array.isArray(first.content), '含图片的 user 消息应展开为 content 数组');
  assert.ok(first.content.some((p) => p.type === 'image_url'), '应含 image_url 分片');
});

test('A04: 协议完整性校验在剥离前后都通过（tool 配对不被破坏）', async () => {
  const { seq, OLD, CUR } = makeInternalSeq();
  const apiMessages = seq.map(toApiMessage);
  const built = await buildContext({
    systemPrompt: 'You are Northrealm Feather.',
    toolDefs: [],
    goal: '重构建议',
    messages: apiMessages,
    contextWindow: 8192,
    maxOutputTokens: 2048,
    options: { workingSet: true, recentUnits: 3, activeTaskId: CUR },
  });
  const payload = toApiPayload(built.messages);
  const p = assertContextProtocol(payload);
  assert.ok(p.ok, `剥离后协议应完整，实际：${p.problems.join('; ')}`);
});
