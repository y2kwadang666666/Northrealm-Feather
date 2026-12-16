/**
 * 【做什么】验证 §NRF-WO-033 §2：内部消息元数据（taskId / __recall / __evictionManifest）
 *           不会随请求体泄漏到外部模型 API，同时内部上下文治理（工作集淘汰、主动召回）
 *           仍能在请求发送前拿到完整内部元数据。
 * 【为什么存在】
 *   内部治理依赖这些字段：
 *     - taskId            → planWorkingSet 区分"当前任务 user（保护）vs 旧任务 user（可换出）"
 *     - __recall          → 主动召回注入的派生 user 消息标记
 *     - __evictionManifest→ 换出清单（虚拟内存"页表"）
 *   但它们与 OpenAI Chat Completions 协议无关。此前它们随 toApiMessage / buildContext
 *   一路透传到 built.messages，再被 JSON.stringify 写进 body.messages 发给外部 API。
 *   外部 API 要么忽略、要么 400，且构成"内部状态泄漏"。
 *   §NRF-WO-033 要求："不能简单删除 taskId 解决协议问题"——必须保留内部元数据供治理用，
 *   只在最终 API 序列化这一步剥离协议外字段。
 * 【如何实现】
 *   构造一个"超窗、含旧任务历史 + 工具轮 + 召回 + 换出清单"的真实上下文序列，
 *   走 toApiMessage → buildContext（8K 窗口触发 working-set 淘汰 + 换出清单），
 *   再走 toApiPayload（最终 API 序列化）：
 *     判据1（A01）：toApiPayload 输出的每条消息只剩协议字段
 *                   { role, content, tool_calls?, tool_call_id? }——无 taskId/__recall/
 *                   __evictionManifest/_source 等内部字段。
 *     判据2（A02）：buildContext 内部（治理层）仍拿到带 taskId 的消息，working-set
 *                   淘汰确实把"旧任务 user"换出、把"当前任务 user"保护——证明
 *                   治理未因剥离而失效（若直接删 taskId，旧任务 user 会被当"无标记"保护，
 *                   淘汰行为改变）。
 * 【与谁关联】
 *   core/loop.mjs toApiMessage / buildContext 调用链；models/gateway.mjs toOpenAIMessages。
 * 【不可破坏的约定】
 *   - 不改变任何内部治理逻辑，只在"最终 API 序列化"这一层剥离协议外字段。
 *   - 多模态（attachments→image_url）转换不受影响（toOpenAIMessages 在 toApiPayload 之后运行）。
 *   - 工具调用/结果配对完整性不受影响（assertContextProtocol 仍在 buildContext 内跑）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContext, assertContextProtocol } from '../core/context.mjs';
import { runTask } from '../core/loop.mjs';
import { chatStream, toOpenAIMessages, toApiPayload } from '../models/gateway.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';

// toApiMessage 未从 loop.mjs 导出（私有），在此按 loop.mjs 语义复刻一份用于驱动序列。
// 与 loop.mjs 的 toApiMessage 保持一致：保留 taskId（内部治理字段）。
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

// 内部治理标记字段集合（用于"净化前确实携带"的对照断言）
const INTERNAL = new Set(['taskId', '__recall', '__evictionManifest', '__summary', '_source']);

/** 构造一个会触发 working-set 淘汰 + 换出清单的超窗消息序列（toApiMessage 之后形态）。
 *  旧任务含多个大工具结果，足以把 8K 窗口撑爆 → 触发 working-set 淘汰。 */
function makeInternalSeq() {
  const OLD = 'task-OLD';    // 已结束旧任务
  const CUR = 'task-CUR';    // 当前活跃任务
  // 用 CJK 撑 token（CJK 按 1 token/字符估，密度最高）：每份 ~3K CJK 字符 ≈ 3K+ token
  const big = '甲乙丙丁戊己庚辛壬癸'.repeat(300) + '\n' + '数据记录：'; // ~3K token/份
  const seq = [
    { role: 'system', content: 'You are Northrealm Feather, a concise engineering assistant.' },
    // 旧任务长历史（应被换出）：goal + 3 轮工具读写（每份大工具结果）
    { role: 'user', content: '请梳理 m0 模块的所有函数签名并生成接口文档。', taskId: OLD },
    { role: 'assistant', content: '我先读取模块。', taskId: OLD },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"m0.js"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: big },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{"path":"m1.js"}' } }] },
    { role: 'tool', tool_call_id: 'call_2', content: big },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_3', type: 'function', function: { name: 'read_file', arguments: '{"path":"m2.js"}' } }] },
    { role: 'tool', tool_call_id: 'call_3', content: big },
    // 当前任务（应被保护）
    { role: 'user', content: '基于刚才的文档，给我一份 m0 的重构建议。', taskId: CUR },
  ];
  return { seq, OLD, CUR };
}

test('A01: 最终 API 序列化只输出协议允许字段（剥离内部元数据）', async () => {
  const { seq, OLD, CUR } = makeInternalSeq();
  const apiMessages = seq.map(toApiMessage);
  // 前置断言：内部序列确实携带内部元数据（否则本测试无意义）
  assert.ok(apiMessages.some((m) => m.taskId === OLD), '内部序列应含旧任务 taskId');
  assert.ok(apiMessages.some((m) => m.taskId === CUR), '内部序列应含当前任务 taskId');

  // 走真实 buildContext（8K 窗口 → 触发 working-set 淘汰 + 换出清单）
  const built = await buildContext({
    systemPrompt: 'You are Northrealm Feather.',
    toolDefs: [],
    goal: '重构建议',
    messages: apiMessages,
    contextWindow: 8192,
    maxOutputTokens: 2048,
    options: { workingSet: true, recentUnits: 3, activeTaskId: CUR },
  });

  // 主动召回消息（带 __recall 标记）+ 换出清单（buildContext 已按 __evictionManifest 生成）
  // 模拟 loop.mjs：召回消息追加到 built.messages 末尾
  const withRecall = [...built.messages, { role: 'user', content: '[历史参考] 旧项目代号 ZEPHYR', __recall: true }];

  // 对照断言（关键）：净化**前**的内部消息确实携带内部治理字段——
  // 证明"剥离"是净化层真实做的事，而不是"本来就没有这些字段"。
  // 若 buildContext/召回产出本就不带这些字段，则下面的 toApiPayload 断言毫无意义。
  const beforeHasInternal = withRecall.some((m) => Object.keys(m).some((k) => INTERNAL.has(k)));
  assert.ok(beforeHasInternal, '净化前内部消息应携带内部治理字段（taskId/__recall/__evictionManifest 之一）');

  // 最终 API 序列化（真实实现，来自 gateway.mjs）
  const payload = toApiPayload(withRecall);

  // 判据：每条消息只有协议字段
  for (const m of payload) {
    const keys = Object.keys(m);
    const leaked = keys.filter((k) => INTERNAL.has(k));
    assert.equal(leaked.length, 0, `消息 ${JSON.stringify(m).slice(0, 120)} 泄漏内部字段 [${leaked}]`);
    assert.ok(['system', 'user', 'assistant', 'tool'].includes(m.role), 'role 必须合法');
    // 协议字段存在性
    if (m.role === 'tool') assert.ok(m.tool_call_id, 'tool 消息需保留 tool_call_id');
    if (m.role === 'assistant' && m.tool_calls) assert.ok(Array.isArray(m.tool_calls), 'assistant tool_calls 需保留');
  }

  // 序列化到 body 后仍是纯协议对象（双重确认：JSON 往返不残留）
  const bodyJson = JSON.stringify({ model: 'x', messages: payload });
  for (const k of ['"taskId"', '"__recall"', '"__evictionManifest"', '"__summary"', '"_source"']) {
    assert.ok(!bodyJson.includes(k), `body JSON 不应包含 ${k}`);
  }
});

test('A02: 内部治理未因剥离失效——working-set 仍按 taskId 换出旧任务、保护当前任务', async () => {
  const { seq, OLD, CUR } = makeInternalSeq();
  const apiMessages = seq.map(toApiMessage);

  // 对照组 1：传 activeTaskId（真实生产路径）→ 旧任务 user 应被换出
  const built = await buildContext({
    systemPrompt: 'You are Northrealm Feather.',
    toolDefs: [],
    goal: '重构建议',
    messages: apiMessages,
    contextWindow: 8192,
    maxOutputTokens: 2048,
    options: { workingSet: true, recentUnits: 3, activeTaskId: CUR },
  });
  // 旧任务 goal（"请梳理 m0 模块..."）应被换出（不在最终消息里），当前任务 goal 应保留
  const text = built.messages.map((m) => m.content).join('\n');
  assert.ok(!text.includes('请梳理 m0 模块的所有函数签名'), '旧任务 user 应被 working-set 换出');
  assert.ok(text.includes('基于刚才的文档，给我一份 m0 的重构建议'), '当前任务 user 应被保护');

  // 对照组 2：不传 activeTaskId（单任务旧行为）→ 所有 user 受保护，旧任务 goal 保留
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
  // 两组的治理差异证明：taskId 在治理层确实被 planWorkingSet 消费（若删掉 taskId，
  // 这两组行为会趋同 → 本断言会失败）。
});

test('A03: 多模态转换不受剥离影响（attachments→image_url 仍生效）', () => {
  // toOpenAIMessages 只认 attachments；剥离 taskId 后 attachments 字段仍在（toApiPayload 不展开它，
  // 交给 toOpenAIMessages），证明剥离协议字段不破坏多模态链。
  const msgs = [
    { role: 'user', content: '看图', taskId: 't1', attachments: [{ isImage: true, base64: 'AAAA', mime: 'image/png', filename: 'x.png' }] },
    { role: 'assistant', content: 'ok', taskId: 't1' },
  ];
  // 先剥离协议外字段（保留 attachments 给多模态层）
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
  // buildContext 内部已跑过 assertContextProtocol；再对剥离后的 payload 跑一次确认
  const payload = toApiPayload(built.messages);
  const p = assertContextProtocol(payload);
  assert.ok(p.ok, `剥离后协议应完整，实际：${p.problems.join('; ')}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// NRF-WO-104 P01：视觉反馈附件从内部消息到真实 HTTP 请求体的闭环。
// 关键边界：_imageAttachments 只允许临时交给多模态转换层，最终 body 必须彻底消失。
// ─────────────────────────────────────────────────────────────────────────────

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ8AAAAASUVORK5CYII=';

function toolImage(tag, base64 = PNG_B64) {
  return {
    id: `render-${tag}`,
    filename: `${tag}.png`,
    mime: 'image/png',
    size: base64.length,
    isImage: true,
    base64,
    source: 'render_preview',
  };
}

function assistantToolCalls(calls) {
  return {
    role: 'assistant',
    content: null,
    tool_calls: calls.map((c) => ({
      id: c.id,
      type: 'function',
      function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
    })),
  };
}

function visionTurn(calls, images) {
  return [
    assistantToolCalls(calls),
    ...calls.map((c, i) => ({
      role: 'tool',
      tool_call_id: c.id,
      content: `渲染结果 ${i + 1}`,
      taskId: 'task-vision',
      _imageAttachments: [toolImage(c.id, images[i])],
    })),
  ];
}

const FORBIDDEN_BODY_KEYS = [
  'taskId', '__recall', '__evictionManifest', '__summary', '_source',
  '_imageAttachments', 'attachments', '_artifact', '_outcome', '_name', '_errorCode',
];

function assertNoInternalBodyFields(body, label) {
  const json = JSON.stringify(body);
  for (const key of FORBIDDEN_BODY_KEYS) {
    assert.ok(!json.includes(`"${key}"`), `${label} 不应泄漏内部字段 ${key}`);
  }
}

async function callGateway(messages, extra = {}) {
  const srv = await startMockModel([{ text: 'OK' }]);
  try {
    await chatStream({
      baseURL: srv.baseURL,
      model: 'm',
      messages,
      timeoutMs: 8000,
      ...extra,
    });
    return srv.requests.map((r) => r.body);
  } finally {
    await srv.close();
  }
}

test('B01: OpenAI/vLLM 兼容路径——tool 截图进入 image_url，内部字段不进入 body', async () => {
  const b64 = 'QUFB';
  const bodies = await callGateway(
    visionTurn([{ id: 'call_render', name: 'render_preview', args: { path: 'pelican.svg' } }], [b64]),
    { visionEnabled: true },
  );
  assert.equal(bodies.length, 1);
  const tool = bodies[0].messages.find((m) => m.role === 'tool');
  assert.ok(tool, '请求体应包含 tool message');
  assert.equal(tool.tool_call_id, 'call_render', 'tool_call_id 必须保留');
  assert.ok(Array.isArray(tool.content), '视觉模型的 tool content 应展开为多模态数组');
  assert.ok(
    tool.content.some((p) => p.type === 'image_url' && p.image_url.url.includes(b64)),
    'tool content 应包含真实 PNG base64',
  );
  assertNoInternalBodyFields(bodies[0], 'OpenAI 兼容请求体');
});

test('B02: Ollama 原生路径——tool 截图进入 images 字段，content 降级为文本', async () => {
  const b64 = 'QkJC';
  const bodies = await callGateway(
    visionTurn([{ id: 'call_ollama', name: 'render_preview', args: { path: 'pelican.html' } }], [b64]),
    { visionEnabled: true, provider: 'ollama' },
  );
  assert.equal(bodies.length, 1);
  const tool = bodies[0].messages.find((m) => m.role === 'tool');
  assert.ok(tool, 'Ollama 请求体应包含 tool message');
  assert.equal(typeof tool.content, 'string', 'Ollama 原生协议 content 必须是字符串');
  assert.deepEqual(tool.images, [b64], 'tool 截图必须转成 Ollama images 字段');
  assert.equal(tool.tool_call_id, 'call_ollama', 'Ollama tool_call_id 必须保留');
  assertNoInternalBodyFields(bodies[0], 'Ollama 请求体');
});

test('B03: 纯文本模型——图片元数据在协议净化阶段被彻底丢弃', async () => {
  const b64 = 'Q0ND';
  const messages = [
    {
      role: 'user',
      content: '看这张图',
      attachments: [toolImage('uploaded', b64)],
      taskId: 'task-text',
    },
    ...visionTurn([{ id: 'call_text', name: 'render_preview', args: { path: 'p.svg' } }], [b64]),
  ];
  const bodies = await callGateway(messages, { visionEnabled: false });
  const json = JSON.stringify(bodies[0]);
  assert.ok(!json.includes(b64), '纯文本请求不得包含 PNG base64');
  assert.ok(!json.includes('image_url'), '纯文本请求不得包含 image_url');
  assert.ok(!bodies[0].messages.some((m) => Array.isArray(m.images)), '纯文本请求不得包含 Ollama images');
  assertNoInternalBodyFields(bodies[0], '纯文本请求体');
});

test('B04: 历史图片降级 + 多 tool 结果配对——仅最近一轮展开 base64', async () => {
  const oldB64 = 'T0xE';
  const newB64 = 'TkVX';
  const bodies = await callGateway(
    visionTurn([
      { id: 'call_old', name: 'render_preview', args: { path: 'old.svg' } },
      { id: 'call_new', name: 'render_preview', args: { path: 'new.svg' } },
    ], [oldB64, newB64]),
    { visionEnabled: true },
  );
  const tools = bodies[0].messages.filter((m) => m.role === 'tool');
  assert.equal(tools.length, 2, '两个 tool result 都必须保留');
  assert.deepEqual(tools.map((m) => m.tool_call_id), ['call_old', 'call_new'], '配对 ID 不得错位');
  assert.equal(typeof tools[0].content, 'string', '历史图片应降级为文本');
  assert.match(tools[0].content, /历史图片/, '历史图片应留下文本引用');
  assert.ok(!JSON.stringify(tools[0]).includes(oldB64), '历史图片不得重复发送 base64');
  assert.ok(Array.isArray(tools[1].content), '最近一轮图片应展开为多模态数组');
  assert.ok(JSON.stringify(tools[1].content).includes(newB64), '最近一轮应携带真实 PNG base64');
  assertNoInternalBodyFields(bodies[0], '历史降级请求体');
});

test('B05: 多模型 Session 隔离——两次请求只携带各自截图，不串图', async () => {
  const srv = await startMockModel([{ text: 'OK1' }, { text: 'OK2' }]);
  try {
    const b64A = 'U0VTU0lPVA==';
    const b64B = 'T1RIRVI=';
    await chatStream({
      baseURL: srv.baseURL, model: 'm', timeoutMs: 8000, visionEnabled: true,
      messages: visionTurn([{ id: 'call_a', name: 'render_preview', args: { path: 'a.svg' } }], [b64A]),
    });
    await chatStream({
      baseURL: srv.baseURL, model: 'm', timeoutMs: 8000, visionEnabled: true,
      messages: visionTurn([{ id: 'call_b', name: 'render_preview', args: { path: 'b.svg' } }], [b64B]),
    });
    assert.equal(srv.requests.length, 2);
    const jsonA = JSON.stringify(srv.requests[0].body);
    const jsonB = JSON.stringify(srv.requests[1].body);
    assert.ok(jsonA.includes(b64A) && !jsonA.includes(b64B), '第一次请求不得串入第二次截图');
    assert.ok(jsonB.includes(b64B) && !jsonB.includes(b64A), '第二次请求不得串入第一次截图');
    assertNoInternalBodyFields(srv.requests[0].body, 'Session A 请求体');
    assertNoInternalBodyFields(srv.requests[1].body, 'Session B 请求体');
  } finally {
    await srv.close();
  }
});

test('B06: runTask → registry → buildContext → Gateway → HTTP 真实链路携带 tool 截图', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo104-vision-'));
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  registry.register({
    name: 'render_preview',
    description: 'Render a visual artifact and return its screenshot.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
    sideEffect: false,
    handler: async () => ({
      content: 'render ok',
      __imageAttachments: [toolImage('run-task', 'UlVOVEFTS0')],
    }),
  });

  const srv = await startMockModel([
    { toolCalls: [{ name: 'render_preview', arguments: { path: 'pelican.svg' } }] },
    { text: '已完成渲染' },
    { text: 'done' },
    { text: 'done' },
  ]);
  const store = createSessionStore(path.join(ws, 'data'));
  const session = store.create({
    workspace: ws,
    model: { baseURL: srv.baseURL, model: 'mock', contextWindow: 16384, maxOutputTokens: 4096 },
  });

  let task;
  try {
    task = await runTask({
      session,
      goal: '渲染 pelican.svg 并给出结果',
      registry,
      config: {
        maxSteps: 6,
        contextWindow: 16384,
        maxOutputTokens: 4096,
        timeoutMs: 40000,
        workspace: guard,
        dataDir: path.join(ws, 'data'),
      },
      visionEnabled: true,
      capabilities: { vision: true, tools: true, streaming: true },
    });
  } finally {
    await srv.close();
  }

  const withImage = srv.requests.find((r) => JSON.stringify(r.body).includes('UlVOVEFTS0'));
  assert.ok(withImage, '工具执行后的真实模型请求应携带截图 base64');
  const tool = withImage.body.messages.find(
    (m) => m.role === 'tool' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
  );
  assert.ok(tool, '真实请求体应包含展开为 image_url 的 tool message');
  assert.ok(tool.tool_call_id, '真实请求体必须保留 tool_call_id');
  assertNoInternalBodyFields(withImage.body, 'runTask 请求体');
  assert.equal(task?.state, 'COMPLETED', 'runTask 应真实完成，而不是只发出请求');
});

test('B07: runTask 用户上传图片经 toApiMessage 保留，并在 Gateway 展开为 image_url', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wo104-upload-'));
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  const b64 = 'VVBMT0FE';
  const srv = await startMockModel([
    { text: '已看图' },
    { text: 'done' },
    { text: 'done' },
  ]);
  const store = createSessionStore(path.join(ws, 'data'));
  const session = store.create({
    workspace: ws,
    model: { baseURL: srv.baseURL, model: 'mock', contextWindow: 16384, maxOutputTokens: 4096 },
  });

  let task;
  try {
    task = await runTask({
      session,
      goal: '说明这张图片',
      registry,
      attachments: [toolImage('uploaded', b64)],
      config: {
        maxSteps: 4,
        contextWindow: 16384,
        maxOutputTokens: 4096,
        timeoutMs: 40000,
        workspace: guard,
        dataDir: path.join(ws, 'data'),
      },
      visionEnabled: true,
      capabilities: { vision: true, tools: true, streaming: true },
    });
  } finally {
    await srv.close();
  }

  const withUpload = srv.requests.find((r) => JSON.stringify(r.body).includes(b64));
  assert.ok(withUpload, '用户上传图片应进入真实模型请求体');
  const userMsg = withUpload.body.messages.find(
    (m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
  );
  assert.ok(userMsg, '用户上传图片应展开为 user image_url content');
  assertNoInternalBodyFields(withUpload.body, 'runTask 用户上传请求体');
  assert.equal(task?.state, 'COMPLETED', '上传图片任务应真实完成');
});
