/**
 * 【做什么】NRF-WO-009-D 文件工作区回归测试：
 *   1. workspace guard 路径安全（Fail-Closed）
 *   2. Markdown 渲染器：基本语法 + HTML 安全
 * 【为什么存在】文件工作区是 GUI 新增能力，必须验证路径安全与 Markdown 安全。
 * 【与谁关联】runtime/paths.mjs、gui/public/static/app.js（renderMarkdown/inlineMd）
 */

import { test, before } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

// ── 测试用工作空间（使用项目本身，避免临时目录生命周期问题） ──
const testWs = path.resolve('..'); // 项目根目录
assert.ok(fs.existsSync(testWs), '项目根目录必须存在');

// ── Markdown 渲染器提取 ──
const appSrc = fs.readFileSync(path.resolve('gui/public/static/app.js'), 'utf8');

/** 最小 esc（与 app.js 逻辑一致：转义 & < > "） */
function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 提取 renderMarkdown + inlineMd 函数体
const mdStart = appSrc.indexOf('function renderMarkdown');
const mdEnd = appSrc.indexOf('// ── End of File Workspace ──');
assert.ok(mdStart > 0, 'renderMarkdown 函数必须在 app.js 中存在');
assert.ok(mdEnd > mdStart, 'End marker 必须存在');

// 用 Function 构造器在独立作用域中求值（ESM 中 eval 作用域受限）
const factory = new Function('esc', appSrc.slice(mdStart, mdEnd) + '\nreturn { renderMarkdown, inlineMd };');
const { renderMarkdown, inlineMd } = factory(esc);

// ═══════════════════════════════════════════════════════════════════════
// Workspace Guard 测试
// ═══════════════════════════════════════════════════════════════════════

test('workspace guard: 相对路径解析正确', () => {
  const guard = createWorkspaceGuard(testWs);
  const abs = guard.resolve('README.md');
  assert.ok(abs.startsWith(testWs), `应解析到 ${testWs} 内，实际 ${abs}`);
  assert.equal(guard.relative(abs), 'README.md');
});

test('workspace guard: .. 穿越被拒绝', () => {
  const guard = createWorkspaceGuard(testWs);
  assert.throws(() => guard.resolve('../../etc/passwd'), /PATH_DENIED|拒绝|越出|穿越/);
});

test('workspace guard: 绝对路径越界被拒绝', () => {
  const guard = createWorkspaceGuard(testWs);
  const outside = process.platform === 'win32' ? 'C:/Windows/System32' : '/etc/passwd';
  assert.throws(() => guard.resolve(outside), /PATH_DENIED|拒绝|越出/);
});

test('workspace guard: workspace 内绝对路径允许', () => {
  const guard = createWorkspaceGuard(testWs);
  const abs = guard.resolve(path.join(testWs, 'README.md'));
  assert.ok(abs.startsWith(testWs));
});

// ═══════════════════════════════════════════════════════════════════════
// Markdown 渲染器测试
// ═══════════════════════════════════════════════════════════════════════

test('markdown: H1-H6 标题', () => {
  const html = renderMarkdown('# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6');
  assert.ok(html.includes('<h1>H1</h1>'));
  assert.ok(html.includes('<h2>H2</h2>'));
  assert.ok(html.includes('<h6>H6</h6>'));
});

test('markdown: 粗体与斜体', () => {
  const html = renderMarkdown('**bold** and *italic* and ***both***');
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<em>italic</em>'));
  assert.ok(html.includes('<strong><em>both</em></strong>'));
});

test('markdown: 无序列表', () => {
  const html = renderMarkdown('- item1\n- item2\n* item3');
  assert.ok(html.includes('<ul>'));
  assert.ok(html.includes('<li>item1</li>'));
  assert.ok(html.includes('<li>item3</li>'));
});

test('markdown: 有序列表', () => {
  const html = renderMarkdown('1. first\n2. second\n3. third');
  assert.ok(html.includes('<ol>'));
  assert.ok(html.includes('<li>first</li>'));
  assert.ok(html.includes('<li>third</li>'));
});

test('markdown: 引用', () => {
  const html = renderMarkdown('> quoted text');
  assert.ok(html.includes('<blockquote>'));
  assert.ok(html.includes('quoted text'));
});

test('markdown: 代码块', () => {
  const html = renderMarkdown('```python\nprint("hello")\n```');
  assert.ok(html.includes('<pre class="code-block">'));
  assert.ok(html.includes('data-lang="python"'));
  assert.ok(html.includes('print(&quot;hello&quot;)'));
});

test('markdown: 行内代码', () => {
  const html = renderMarkdown('Use `code` here');
  assert.ok(html.includes('<code>code</code>'));
});

test('markdown: 表格', () => {
  const html = renderMarkdown('| A | B |\n|---|---|\n| 1 | 2 |');
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('<th>A</th>'));
  assert.ok(html.includes('<td>1</td>'));
});

test('markdown: 分割线', () => {
  const html = renderMarkdown('above\n\n---\n\nbelow');
  assert.ok(html.includes('<hr>'));
});

test('markdown: 链接（http）', () => {
  const html = renderMarkdown('[text](https://example.com)');
  assert.ok(html.includes('<a href="https://example.com"'));
  assert.ok(html.includes('target="_blank"'));
});

test('markdown: 任务清单', () => {
  const html = renderMarkdown('- [x] done\n- [ ] todo');
  assert.ok(html.includes('type="checkbox"'));
  assert.ok(html.includes('checked'));
  assert.ok(html.includes('todo'));
});

test('markdown: 段落', () => {
  const html = renderMarkdown('This is a paragraph.');
  assert.ok(html.includes('<p>This is a paragraph.</p>'));
});

test('markdown: 中英文混排', () => {
  const html = renderMarkdown('# 北境灵羽 FEATHER\n\n这是**中文**和 *English* 混排。');
  assert.ok(html.includes('北境灵羽 FEATHER'));
  assert.ok(html.includes('<strong>中文</strong>'));
  assert.ok(html.includes('<em>English</em>'));
});

// ── 安全测试 ──
test('markdown security: <script> 标签不执行', () => {
  const html = renderMarkdown('<script>alert("xss")</script>');
  assert.ok(!html.includes('<script>'), '不应包含原始 <script> 标签');
  assert.ok(html.includes('&lt;script&gt;'), '应被转义为 &lt;script&gt;');
});

test('markdown security: onerror 事件处理器不注入', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<img'), '不应产生原始 img 标签');
  assert.ok(html.includes('&lt;img'), '应被转义');
});

test('markdown security: javascript: 链接不产生 href', () => {
  const html = renderMarkdown('[click](javascript:alert(1))');
  assert.ok(!html.includes('href="javascript:'), 'javascript: 链接不应产生 href');
});

test('markdown security: data: URI 链接不产生 href', () => {
  const html = renderMarkdown('[click](data:text/html,<script>alert(1)</script>)');
  assert.ok(!html.includes('href="data:'), 'data: 链接不应产生 href');
});
