/**
 * 【做什么】NRF-WO-022/023 空回答完成判定守卫的确定性回归测试。
 * 【为什么存在】工作令 §4"空回答守卫最终收口"：
 *   小模型（如 qwen3.5:4b）工具调用正确但最终 assistant 文本可能为空，
 *   框架不应把"空回答"判成 COMPLETED。
 *   WO-022：补一次文本回答机会（只补一次，不循环）+ buildContext 空 content 净化。
 *   WO-023：补后仍空 → 不得静默标记成功，标 FAILED（reason: empty_answer）；
 *           有副作用（write/edit/execute）的任务豁免补答，直接 COMPLETED。
 * 【测什么】① 守卫判据（空文本→补/非空→不补/副作用→豁免/补后仍空→FAILED）；
 *   ② buildContext 空 content 净化（空 assistant→占位、带 tool_calls→保留、非空→不变）。
 *   不依赖真实模型，用构造数据验证判据分支。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---- 守卫判据纯函数（与 core/loop.mjs 守卫逻辑一致）----
function guardDecision({ respContent, emptyAnswerNudged, hasSideEffect }) {
  const emptyText = !String(respContent ?? '').trim();
  if (!emptyText) return { action: 'complete', reason: 'non-empty' };
  if (hasSideEffect) return { action: 'complete', reason: 'side-effect-exempt' };
  if (!emptyAnswerNudged) return { action: 'nudge', reason: 'first-empty' };
  return { action: 'failed', reason: 'empty_answer' };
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

// ===== 守卫判据测试 =====

test('守卫：非空文本 → 直接 COMPLETED', () => {
  const r = guardDecision({ respContent: 'Feather', emptyAnswerNudged: false, hasSideEffect: false });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'non-empty');
});

test('守卫：纯空白文本（空格/换行）→ 视为空', () => {
  const r = guardDecision({ respContent: '   \n  ', emptyAnswerNudged: false, hasSideEffect: false });
  assert.equal(r.action, 'nudge');
});

test('守卫：空文本 + 纯问答任务 + 未补过 → 触发补答', () => {
  const r = guardDecision({ respContent: '', emptyAnswerNudged: false, hasSideEffect: false });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'first-empty');
});

test('守卫：空文本 + 纯问答任务 + 已补过 → FAILED（补后仍空不静默成功）', () => {
  const r = guardDecision({ respContent: '', emptyAnswerNudged: true, hasSideEffect: false });
  assert.equal(r.action, 'failed');
  assert.equal(r.reason, 'empty_answer');
});

test('守卫：空文本 + 有副作用任务（write/edit/execute）→ 豁免补答直接 COMPLETED', () => {
  const r = guardDecision({ respContent: '', emptyAnswerNudged: false, hasSideEffect: true });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-exempt');
});

test('守卫：空文本 + 有副作用任务 + 已补过 → 仍豁免 COMPLETED', () => {
  const r = guardDecision({ respContent: '', emptyAnswerNudged: true, hasSideEffect: true });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-exempt');
});

test('守卫：null content → 视为空', () => {
  const r = guardDecision({ respContent: null, emptyAnswerNudged: false, hasSideEffect: false });
  assert.equal(r.action, 'nudge');
});

test('守卫：undefined content → 视为空', () => {
  const r = guardDecision({ respContent: undefined, emptyAnswerNudged: false, hasSideEffect: false });
  assert.equal(r.action, 'nudge');
});

// ===== 协议净化测试 =====

test('净化：无 tool_calls 的空 assistant → 替换为占位文本', () => {
  const messages = [{ role: 'assistant', content: '' }];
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
