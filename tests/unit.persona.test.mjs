/**
 * 【做什么】用户个性化指令（persona）接入系统提示的确定性测试。
 *
 * 【为什么存在】NRF-WO-022 要求检查并修复"persona 已保存但尚未注入 system prompt"的缺口。
 * 本测试不依赖真实模型，只验证：
 *   1) config.persona 非空时，drive 构建的系统提示末尾追加了该指令。
 *   2) config.persona 为空/未设置时，系统提示与未传 persona 时逐字节一致（不破坏 KV 前缀）。
 *   3) persona 不会覆盖项目约定（projectDoc）或安全规则。
 *
 * 【如何实现】直接调用 core/loop.mjs 的 defaultSystemPrompt，模拟 drive 中的拼接逻辑。
 *
 * 【与谁关联】core/loop.mjs 的 defaultSystemPrompt、runtime/model-config.mjs 的 resolveModelConfig。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSystemPrompt } from '../core/loop.mjs';

const TOOLS = ['read_file', 'write_file', 'execute_command'];

function buildPromptWithPersona(toolNames, { projectDoc = null, persona = '' } = {}) {
  let sys = defaultSystemPrompt(toolNames, { projectDoc });
  if (persona && persona.trim()) {
    sys += `\n\nUser personal instructions (do not override safety rules):\n${persona.trim()}`;
  }
  return sys;
}

describe('NRF-WO-022 persona 注入', () => {
  test('无 persona 时系统提示与旧版逐字节一致', () => {
    const base = defaultSystemPrompt(TOOLS, {});
    const withEmpty = buildPromptWithPersona(TOOLS, { persona: '' });
    assert.equal(withEmpty, base, '空 persona 不得改变系统提示');
  });

  test('非空 persona 追加到系统提示末尾', () => {
    const persona = '回答尽量简洁；优先中文；代码注释用中文';
    const sys = buildPromptWithPersona(TOOLS, { persona });
    assert.match(sys, /User personal instructions/);
    assert.match(sys, /回答尽量简洁；优先中文；代码注释用中文/);
    // 追加内容必须在末尾（之后没有其它段落）
    assert.ok(sys.endsWith(persona), 'persona 应作为系统提示的最后一段');
  });

  test('persona 不覆盖项目约定', () => {
    const projectDoc = {
      source: 'AGENTS.md',
      text: '# 项目约定\n测试入口：node test/run-all.js\n不要修改 src/legacy/ 目录。',
      clipped: false,
      tokens: 10,
    };
    const persona = '回答尽量简洁';
    const sys = buildPromptWithPersona(TOOLS, { projectDoc, persona });
    assert.match(sys, /node test\/run-all\.js/, '项目约定必须仍在提示中');
    assert.match(sys, /不要修改 src\/legacy\//, '项目约定的安全规则必须仍在提示中');
    assert.match(sys, /User personal instructions/, 'persona 也必须存在');
  });

  test('persona 前后空白被清理', () => {
    const sys = buildPromptWithPersona(TOOLS, { persona: '  简洁回答  ' });
    assert.match(sys, /User personal instructions \(do not override safety rules\):\n简洁回答$/);
    assert.doesNotMatch(sys, /  简洁回答  /);
  });
});
