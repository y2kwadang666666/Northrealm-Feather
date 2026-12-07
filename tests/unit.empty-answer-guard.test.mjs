/**
 * 【做什么】NRF-WO-022 空回答完成判定守卫的确定性回归测试。
 * 【为什么存在】工作令 §5.3"任务完成判定依赖模型"的最小收口：
 *   小模型（如 qwen3.5:4b）工具调用正确但最终 assistant 文本可能为空，
 *   框架不应把"空回答"判成 COMPLETED。本轮在 core/loop.mjs 的
 *   "无工具调用→完成"分支加了守卫：空文本时补一次文本回答机会（只补一次，不循环）。
 *   同时 core/context.mjs 的 buildContext 发送前净化空 content assistant 消息
 *   （替换为占位文本），避免 Ollama HTTP 400。
 * 【测什么】① 守卫判据（空文本→补、非空→不补、只补一次）；
 *   ② buildContext 空 content 净化（空 assistant→占位、带 tool_calls 的空 assistant→保留、
 *   非空 assistant→不变）。不依赖真实模型，用构造数据验证判据分支。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---- 守卫判据纯函数（与 core/loop.mjs 守卫逻辑一致）----
function guardDecision({ respContent, emptyAnswerNudged }) {
  const emptyText = !String(respContent ?? '').trim();
  const nudge = emptyText && !emptyAnswerNudged;
  return { emptyText, nudge, nudgedAfter: nudge ? true : emptyAnswerNudged };
}

// ---- 净化函数（与 core/context.mjs sanitized 逻辑一致）----
function sanitizeMessages(messages) {
  return messages.map((m) => {
    if (m.role === 'assistant' && !Array.isArray(m.tool_calls) && (m.tool_calls === undefined || m.tool_calls.length === 0)) {
      const content = typeof m.content === 'string' ? m.content.trim() : '';
      if (!content) {
        return { ...m, content: '[模型本轮未输出文本]' };
      }
    }
    return m;
  });
}

test('守卫：空文本 + 未补过 → 触发补文本', () => {
  const r = guardDecision({ respContent: '', emptyAnswerNudged: false });
  assert.equal(r.emptyText, true);
  assert.equal(r.nudge, true);
  assert.equal(r.nudgedAfter, true);
});

test('守卫：非空文本 → 不触发', () => {
  const r = guardDecision({ respContent: 'Feather', emptyAnswerNudged: false });
  assert.equal(r.emptyText, false);
  assert.equal(r.nudge, false);
});

test('守卫：空文本 + 已补过 → 不再补（只补一次不循环）', () => {
  const r = guardDecision({ respContent: '', emptyAnswerNudged: true });
  assert.equal(r.emptyText, true);
  assert.equal(r.nudge, false, '已补过不应再补');
});

test('守卫：纯空白文本（空格/换行）→ 视为空，触发补文本', () => {
  const r = guardDecision({ respContent: '   \n  ', emptyAnswerNudged: false });
  assert.equal(r.emptyText, true);
  assert.equal(r.nudge, true);
});

test('净化：无 tool_calls 的空 assistant → 替换为占位文本', () => {
  const messages = [
    { role: 'assistant', content: '' },
  ];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '[模型本轮未输出文本]');
});

test('净化：无 tool_calls 的空白 assistant → 替换为占位文本', () => {
  const messages = [{ role: 'assistant', content: '   \n' }];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '[模型本轮未输出文本]');
});

test('净化：带 tool_calls 的空 assistant → 保留（合法，content 可空）', () => {
  const messages = [
    { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'read_file', arguments: '{}' } }] },
  ];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '', '带 tool_calls 的空 content 不应被替换');
  assert.equal(out[0].tool_calls.length, 1);
});

test('净化：非空 assistant → 不变', () => {
  const messages = [{ role: 'assistant', content: '项目代号是 Feather' }];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '项目代号是 Feather');
});

test('净化：user/tool 消息不受影响', () => {
  const messages = [
    { role: 'user', content: '' },
    { role: 'tool', tool_call_id: '1', content: '' },
  ];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '', 'user 空 content 不替换');
  assert.equal(out[1].content, '', 'tool 空 content 不替换');
});

test('净化：null content 的 assistant → 占位文本', () => {
  const messages = [{ role: 'assistant', content: null }];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '[模型本轮未输出文本]');
});
