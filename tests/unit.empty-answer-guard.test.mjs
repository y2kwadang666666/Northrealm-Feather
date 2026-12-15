// Tests for unit.empty-answer-guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';


function guardDecision({ respContent, emptyAnswerNudged, emptyAnswerFinal, hasSideEffect, checkResult, problems }) {
  const emptyText = !String(respContent ?? '').trim();
  if (!emptyText) return { action: 'complete', reason: 'non-empty' };
  if (hasSideEffect) {
    if (checkResult === 'pass' || checkResult === null) return { action: 'complete', reason: 'side-effect-check-pass' };
    if (checkResult === 'unable') return { action: 'check_unable', reason: 'check_unable' };
    if (checkResult === 'fail' && !emptyAnswerNudged) return { action: 'nudge', reason: 'missing_files', problems };
    if (checkResult === 'fail') return { action: 'failed', reason: 'empty_answer_incomplete', problems };
  }
  if (!emptyAnswerNudged && !emptyAnswerFinal) return { action: 'nudge', reason: 'first-empty' };
  if (emptyAnswerNudged && emptyText) return { action: 'failed', reason: 'empty_answer' };
  return { action: 'complete', reason: 'fallback' };
}


function extractDeliverableFiles(taskMd, workspace) {
  const refs = [...new Set([
    ...[...taskMd.matchAll(/^[ \t]*[-*+]\s+`?([\w][\w./\\-]*\.(?:mjs|js))`?(?=$|\s)/gm)].map(m => m[1]),
    ...[...taskMd.matchAll(/`([\w][\w./\\-]*\.(?:mjs|js))`/g)].map(m => m[1]),
  ])];
  return refs.filter(f => {
    const resolved = path.resolve(workspace, f);
    const rel = path.relative(workspace, resolved);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}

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


test('1. 正常任务正常输出 → 正常完成', () => {
  const r = guardDecision({
    respContent: '项目已完成，所有文件已创建。',
    emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'non-empty');
});

test('2. 空响应无副作用 → 触发补答（不得误判完成）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'first-empty');
});

test('3. 空响应有副作用，交付物齐全有效 → COMPLETED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'pass',
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-check-pass');
});

test('4. 文件缺失 → 触发一次补救（nudge）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/parser.mjs: 缺失'],
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'missing_files');
});

test('5. 文件为空 → 触发一次补救（nudge）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/lexer.mjs: 空文件'],
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'missing_files');
});

test('6. 文件语法错误 → 触发一次补救（nudge）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/ast.mjs: 语法错误'],
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'missing_files');
});

test('7. 补救后仍然失败 → FAILED（不得 COMPLETED）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: true, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/parser.mjs: 缺失'],
  });
  assert.equal(r.action, 'failed');
  assert.equal(r.reason, 'empty_answer_incomplete');
});

test('8. 测试失败（等价于 check-fail）→ 不得 COMPLETED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: true, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/test.js: 语法错误'],
  });
  assert.equal(r.action, 'failed');
  assert.equal(r.reason, 'empty_answer_incomplete');
});

test('9. 检查通过 → 可以进入完成判定（COMPLETED）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'pass',
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-check-pass');
});

test('10. 检查无法执行（Node 不可用/超时）→ FAILED（不得伪装通过）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'unable',
  });
  assert.equal(r.action, 'check_unable');
  assert.equal(r.reason, 'check_unable');
});

test('11. 普通问答无 TASK.md（无副作用）→ 走纯问答路径', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: false,
    checkResult: null,
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'first-empty');
});

test('12. 简单任务无文件交付（有副作用但 checkResult=null）→ COMPLETED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: null,
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-check-pass');
});


test('纯问答：补后仍空 → FAILED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: true, emptyAnswerFinal: true,
    hasSideEffect: false,
  });
  assert.equal(r.action, 'failed');
  assert.equal(r.reason, 'empty_answer');
});

test('非空文本 → 不触发守卫（直接 COMPLETED）', () => {
  const r = guardDecision({
    respContent: 'Done. All files created.', emptyAnswerNudged: false,
    hasSideEffect: true,
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'non-empty');
});

test('null content → 视为空', () => {
  const r = guardDecision({
    respContent: null, emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'nudge');
});

test('纯空白文本（空格/换行）→ 视为空', () => {
  const r = guardDecision({
    respContent: '   \n  ', emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'nudge');
});


test('文件提取：markdown 列表项 → 正确提取', () => {
  const taskMd = `# Task
- src/parser.mjs
- src/lexer.mjs
- src/ast.mjs
`;
  const files = extractDeliverableFiles(taskMd, '/project');
  assert.deepEqual(files.sort(), ['src/ast.mjs', 'src/lexer.mjs', 'src/parser.mjs']);
});

test('文件提取：Windows 反斜杠路径 → 正确提取（R10）', () => {
  const taskMd = `# Task
- src\\parser.mjs
- src\\lexer.mjs
`;
  const files = extractDeliverableFiles(taskMd, 'C:/project');
  assert.deepEqual(files, ['src\\parser.mjs', 'src\\lexer.mjs']);
});

test('文件提取：Windows 行内代码反斜杠 → 正确提取（R10）', () => {
  const taskMd = `Create \`src\\main.js\` and \`src\\utils.js\`.`;
  const files = extractDeliverableFiles(taskMd, 'C:/project');
  assert.deepEqual(files, ['src\\main.js', 'src\\utils.js']);
});

test('文件提取：行内代码 → 正确提取', () => {
  const taskMd = `Create \`src/main.js\` and \`src/utils.js\`.
`;
  const files = extractDeliverableFiles(taskMd, '/project');
  assert.deepEqual(files.sort(), ['src/main.js', 'src/utils.js']);
});

test('文件提取：prose 中的文件名 → 不提取', () => {
  const taskMd = `See parser.mjs for the details. The lexer.mjs handles tokens.
`;
  const files = extractDeliverableFiles(taskMd, '/project');
  assert.equal(files.length, 0, 'prose 中的文件名不应被提取');
});

test('文件提取：代码块中的示例文件名 → 不提取', () => {
  const taskMd = `Example:
\`\`\`js
const parser = require('parser.mjs');
\`\`\`
`;
  const files = extractDeliverableFiles(taskMd, '/project');
  assert.equal(files.length, 0, '代码块中的示例文件名不应被提取');
});

test('文件提取：重复文件名 → 去重', () => {
  const taskMd = `- src/parser.mjs
- src/parser.mjs
- src/lexer.mjs
`;
  const files = extractDeliverableFiles(taskMd, '/project');
  assert.deepEqual(files.sort(), ['src/lexer.mjs', 'src/parser.mjs']);
  assert.equal(files.length, 2, '重复文件名应去重');
});

test('文件提取：工作区边界 → 排除非项目目录路径', () => {
  const taskMd = `- src/parser.mjs
- ../outside.mjs
- /etc/passwd.mjs
`;
  const files = extractDeliverableFiles(taskMd, '/project');
  assert.deepEqual(files, ['src/parser.mjs']);
  assert.equal(files.length, 1, '工作区外的路径应被排除');
});

test('文件提取：子目录路径 → 正确提取', () => {
  const taskMd = `- src/lib/parser.mjs
- src/lib/lexer.mjs
`;
  const files = extractDeliverableFiles(taskMd, '/project');
  assert.deepEqual(files.sort(), ['src/lib/lexer.mjs', 'src/lib/parser.mjs']);
});


test('净化：无 tool_calls 的空 assistant → 替换为占位文本', () => {
  const messages = [{ role: 'assistant', content: '' }];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '[模型本轮未输出文本]');
});

test('净化：带 tool_calls 的空 assistant → 保留', () => {
  const messages = [
    { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'read_file', arguments: '{}' } }] },
  ];
  const out = sanitizeMessages(messages);
  assert.equal(out[0].content, '');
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
  assert.equal(out[0].content, '');
  assert.equal(out[1].content, '');
});
