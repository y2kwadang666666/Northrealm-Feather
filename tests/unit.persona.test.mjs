// Tests for unit.persona.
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
    assert.match(sys, /不要修改 src\/legacy\
    assert.match(sys, /User personal instructions/, 'persona 也必须存在');
  });

  test('persona 前后空白被清理', () => {
    const sys = buildPromptWithPersona(TOOLS, { persona: '  简洁回答  ' });
    assert.match(sys, /User personal instructions \(do not override safety rules\):\n简洁回答$/);
    assert.doesNotMatch(sys, /  简洁回答  /);
  });
});
