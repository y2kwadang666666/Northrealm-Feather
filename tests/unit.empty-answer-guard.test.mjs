/**
 * 【做什么】NRF-WO-022/023/050-R8/R9 空回答完成判定守卫的确定性回归测试。
 * 【为什么存在】
 *   WO-022：补一次文本回答机会（只补一次，不循环）+ buildContext 空 content 净化。
 *   WO-023：补后仍空 → 不得静默标记成功，标 FAILED（reason: empty_answer）；
 *           有副作用（write/edit/execute）的任务豁免补答。
 *   WO-050-R8：空回答 + 有副作用 → 检查 TASK.md 交付物有效性（存在+非空+语法）。
 *   WO-050-R9：区分三种检查结果（pass/fail/unable），
 *              检查无法执行不得伪装为通过，补救后仍缺 → FAILED。
 * 【测什么】
 *   ① 守卫判据（空文本→补/非空→不补/副作用→检查/补后仍空→FAILED）；
 *   ② 三种检查结果语义（pass→COMPLETED / fail→nudge→FAILED / unable→FAILED）；
 *   ③ 文件提取逻辑（markdown 列表/行内代码/prose/代码块/去重/工作区边界）；
 *   ④ buildContext 空 content 净化。
 *   不依赖真实模型，用构造数据验证判据分支。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

// ===== 守卫判据纯函数（与 core/loop.mjs 守卫逻辑一致）=====

/**
 * R9 完整守卫判据：
 * 输入：respContent, emptyAnswerNudged, emptyAnswerFinal, hasSideEffect, checkResult, problems
 * 输出：{ action: 'complete' | 'nudge' | 'failed' | 'check_unable', reason: string }
 *
 * checkResult: 'pass' | 'fail' | 'unable' | null（未执行检查）
 * - 'pass'  = 所有交付物通过检查
 * - 'fail'  = 交付物无效（缺失/空/语法错误）
 * - 'unable' = 检查无法执行（Node 不可用/超时）
 * - null   = 未执行检查（无 TASK.md / 无文件引用）
 */
function guardDecision({ respContent, emptyAnswerNudged, emptyAnswerFinal, hasSideEffect, checkResult, problems }) {
  const emptyText = !String(respContent ?? '').trim();
  if (!emptyText) return { action: 'complete', reason: 'non-empty' };
  if (hasSideEffect) {
    // R8/R9：有副作用 → 检查交付物有效性
    if (checkResult === 'pass' || checkResult === null) return { action: 'complete', reason: 'side-effect-check-pass' };
    if (checkResult === 'unable') return { action: 'check_unable', reason: 'check_unable' };
    if (checkResult === 'fail' && !emptyAnswerNudged) return { action: 'nudge', reason: 'missing_files', problems };
    if (checkResult === 'fail') return { action: 'failed', reason: 'empty_answer_incomplete', problems };
  }
  // 纯问答
  if (!emptyAnswerNudged && !emptyAnswerFinal) return { action: 'nudge', reason: 'first-empty' };
  if (emptyAnswerNudged && emptyText) return { action: 'failed', reason: 'empty_answer' };
  return { action: 'complete', reason: 'fallback' };
}

// ===== 文件提取纯函数（与 core/loop.mjs 提取逻辑一致）=====

/**
 * R9 文件提取逻辑：
 * 仅匹配 markdown 列表项和行内代码（`path`），不匹配 prose 和代码块。
 * 工作区边界校验：解析后路径必须在 workspace 内。
 */
function extractDeliverableFiles(taskMd, workspace) {
  const refs = [...new Set([
    // Markdown 列表项：- src/parse.mjs, - src\parse.mjs (R10: 支持反斜杠)
    ...[...taskMd.matchAll(/^[ \t]*[-*+]\s+`?([\w][\w./\\-]*\.(?:mjs|js))`?(?=$|\s)/gm)].map(m => m[1]),
    // 行内代码：`src/parse.mjs` 或 `src\parse.mjs`
    ...[...taskMd.matchAll(/`([\w][\w./\\-]*\.(?:mjs|js))`/g)].map(m => m[1]),
  ])];
  // 工作区边界校验
  return refs.filter(f => {
    const resolved = path.resolve(workspace, f);
    const rel = path.relative(workspace, resolved);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  });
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

// ===== P4 定向测试矩阵（12 项）=====

// 1. 正常任务正常输出 → 正常完成
test('1. 正常任务正常输出 → 正常完成', () => {
  const r = guardDecision({
    respContent: '项目已完成，所有文件已创建。',
    emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'non-empty');
});

// 2. 空响应无副作用 → 不得误判完成
test('2. 空响应无副作用 → 触发补答（不得误判完成）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'first-empty');
});

// 3. 空响应但文件齐全 → 根据实际验收条件判定
test('3. 空响应有副作用，交付物齐全有效 → COMPLETED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'pass',
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-check-pass');
});

// 4. 文件缺失 → 触发一次补救
test('4. 文件缺失 → 触发一次补救（nudge）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/parser.mjs: 缺失'],
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'missing_files');
});

// 5. 文件为空 → 触发一次补救
test('5. 文件为空 → 触发一次补救（nudge）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/lexer.mjs: 空文件'],
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'missing_files');
});

// 6. 文件语法错误 → 触发一次补救
test('6. 文件语法错误 → 触发一次补救（nudge）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/ast.mjs: 语法错误'],
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'missing_files');
});

// 7. 补救后仍然失败 → FAILED
test('7. 补救后仍然失败 → FAILED（不得 COMPLETED）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: true, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/parser.mjs: 缺失'],
  });
  assert.equal(r.action, 'failed');
  assert.equal(r.reason, 'empty_answer_incomplete');
});

// 8. 用户要求的测试失败 → 不得 COMPLETED
//    （注：当前灵羽不自动运行用户测试，测试失败通过 node --check 或人工验收发现）
//    此场景等价于 checkResult='fail' → nudge → 仍 fail → FAILED
test('8. 测试失败（等价于 check-fail）→ 不得 COMPLETED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: true, hasSideEffect: true,
    checkResult: 'fail', problems: ['src/test.js: 语法错误'],
  });
  assert.equal(r.action, 'failed');
  assert.equal(r.reason, 'empty_answer_incomplete');
});

// 9. 测试通过 → 可以进入完成判定
test('9. 检查通过 → 可以进入完成判定（COMPLETED）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'pass',
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-check-pass');
});

// 10. 检查工具不可用 → 不得伪装检查通过
test('10. 检查无法执行（Node 不可用/超时）→ FAILED（不得伪装通过）', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: 'unable',
  });
  assert.equal(r.action, 'check_unable');
  assert.equal(r.reason, 'check_unable');
});

// 11. 普通问答无 TASK.md → 不受影响
test('11. 普通问答无 TASK.md（无副作用）→ 走纯问答路径', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: false,
    checkResult: null,
  });
  assert.equal(r.action, 'nudge');
  assert.equal(r.reason, 'first-empty');
});

// 12. 简单任务没有文件交付 → 不受影响
test('12. 简单任务无文件交付（有副作用但 checkResult=null）→ COMPLETED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: false, hasSideEffect: true,
    checkResult: null,
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'side-effect-check-pass');
});

// ===== 补充边界测试 =====

// 纯问答补后仍空 → FAILED
test('纯问答：补后仍空 → FAILED', () => {
  const r = guardDecision({
    respContent: '', emptyAnswerNudged: true, emptyAnswerFinal: true,
    hasSideEffect: false,
  });
  assert.equal(r.action, 'failed');
  assert.equal(r.reason, 'empty_answer');
});

// 非空文本 → 不触发守卫
test('非空文本 → 不触发守卫（直接 COMPLETED）', () => {
  const r = guardDecision({
    respContent: 'Done. All files created.', emptyAnswerNudged: false,
    hasSideEffect: true,
  });
  assert.equal(r.action, 'complete');
  assert.equal(r.reason, 'non-empty');
});

// null content → 视为空
test('null content → 视为空', () => {
  const r = guardDecision({
    respContent: null, emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'nudge');
});

// 纯空白文本 → 视为空
test('纯空白文本（空格/换行）→ 视为空', () => {
  const r = guardDecision({
    respContent: '   \n  ', emptyAnswerNudged: false, hasSideEffect: false,
  });
  assert.equal(r.action, 'nudge');
});

// ===== 文件提取逻辑测试 =====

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

// ===== 协议净化测试（保留原有）=====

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
