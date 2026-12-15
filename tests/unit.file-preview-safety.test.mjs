/**
 * 【做什么】NRF-WO-080 文件预览能力与 SVG 安全渲染守卫。
 * 【为什么存在】此前 SVG 打开后落入纯文本分支，只显示 XML；本轮确认根因并加入：
 *   - /api/file?raw=1 对 .svg 返回 image/svg+xml 二进制
 *   - /api/file?json=1 对 .svg 仍可读取文本源码（供「预览 / 源码」切换）
 *   - 前端 loadDocContent 对 .svg 走 JSON 分支 + applyDocView（Blob URL 图片预览）
 *   - 前端 HTML/SVG 视图默认预览、源码可切换
 *   - 页面 CSP 禁止脚本/对象/外链 base，防止 SVG 内联脚本或外部资源
 * 【边界】只断言接线与安全边界，不测试浏览器渲染细节（真实浏览器验收另在 P04 执行）。
 * 【与谁关联】gui/server.mjs、gui/public/index.html、gui/public/static/app.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverSrc = fs.readFileSync(path.join(ROOT, 'gui', 'server.mjs'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'gui', 'public', 'static', 'app.js'), 'utf8');
const htmlSrc = fs.readFileSync(path.join(ROOT, 'gui', 'public', 'index.html'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'gui', 'public', 'static', 'style.css'), 'utf8');

test('FP-01: /api/file SVG raw 返回 image/svg+xml（二进制分支包含 .svg）', () => {
  // 服务端图片 MIME 白名单或 .svg 特殊处理
  assert.match(serverSrc, /\.svg.*image\/svg\+xml|image\/svg\+xml.*\.svg/, 'server.mjs 应将 .svg 映射到 image/svg+xml');
  // 图片二进制分支条件应包含 imageMime（.svg 也命中）
  assert.match(serverSrc, /imageMime\s*&&\s*\(url\.searchParams\.get\('raw'\)/, 'server.mjs 应保留 raw=1 二进制分支');
});

test('FP-02: /api/file JSON 分支仍可读取 SVG 文本源码', () => {
  // JSON 分支在 imageMime && raw 之后、size check 之前
  // 确保 .svg 带 json=1 时进入 JSON 读取（非二进制）
  assert.match(serverSrc, /stat\.size > 2 \* 1024 \* 1024/, 'server.mjs 应有 JSON 分支大小限制');
  assert.match(serverSrc, /fs\.readFileSync\(abs,\s*['"]utf8['"]\)/, 'server.mjs 应以 utf8 读取文本内容');
  assert.match(serverSrc, /content,\s*\}/, 'JSON 响应应包含 content 字段');
});

test('FP-03: 前端 SVG 走 JSON 读取 + 预览/源码切换（不再落入纯文本分支）', () => {
  // loadDocContent 中 SVG 分支应在 IMAGE_EXT_RE 之前
  const svgBranch = appSrc.indexOf("SVG_EXT_RE.test(filePath)");
  const imageBranch = appSrc.indexOf("IMAGE_EXT_RE.test(filePath)");
  assert.ok(svgBranch > 0, 'app.js 应有 SVG 扩展名检测');
  assert.ok(imageBranch > 0, 'app.js 应有图片扩展名检测');
  assert.ok(svgBranch < imageBranch, 'SVG 分支应在位图分支之前（SVG 走 JSON，位图走 raw）');
  // SVG 分支应设置 docViewMode='preview' 并调用 applyDocView
  assert.match(appSrc, /docViewMode\s*=\s*'preview'[\s\S]*?applyDocView\(\)/, 'SVG 加载后应默认预览并调用 applyDocView');
});

test('FP-04: applyDocView 支持 SVG Blob URL 图片预览（非 iframe/脚本上下文）', () => {
  assert.match(appSrc, /_svgBlobUrl\s*=\s*URL\.createObjectURL/, 'applyDocView 应创建 Blob URL');
  assert.match(appSrc, /image\/svg\+xml/, 'Blob 类型应为 image/svg+xml');
  assert.match(appSrc, /doc-svg-preview/, 'SVG 预览容器 class 应存在');
  assert.match(appSrc, /img class="doc-image"/, 'SVG 预览应用 <img> 渲染（非 iframe）');
  // 不应把 SVG 源内容直接 innerHTML 到主文档（避免脚本执行）
  const applyFn = appSrc.match(/function applyDocView\(\)[\s\S]*?\n\}/);
  assert.ok(applyFn, 'applyDocView 函数应存在');
  assert.ok(!applyFn[0].includes('innerHTML = docSvgSource'), '不得把 SVG 源码直接 innerHTML 到主文档');
});

test('FP-05: HTML 文件默认预览（非源码），源码可切换', () => {
  // loadDocContent 中 HTML 分支应设 docViewMode='preview'
  // 提取 HTML 分支所在行
  const lines = appSrc.split('\n');
  const htmlBranchStart = lines.findIndex(l => l.includes("lowerName.endsWith('.html')"));
  assert.ok(htmlBranchStart >= 0, 'app.js 应有 HTML 文件分支');
  const htmlBranchBlock = lines.slice(htmlBranchStart, htmlBranchStart + 10).join('\n');
  assert.match(htmlBranchBlock, /docViewMode\s*=\s*'preview'/, 'HTML 加载后应默认 docViewMode=preview');
  assert.match(htmlBranchBlock, /applyDocView\(\)/, 'HTML 分支应调用 applyDocView');
});

test('FP-06: 页面 CSP 禁止脚本/对象/外链（保护 SVG/HTML 预览安全）', () => {
  assert.match(htmlSrc, /Content-Security-Policy/, 'index.html 应有 CSP meta 标签');
  assert.match(htmlSrc, /object-src 'none'/, 'CSP 应禁止 <object>');
  assert.match(htmlSrc, /base-uri 'self'/, 'CSP 应限制 base-uri');
  // script-src 应只允许 'self'
  assert.match(htmlSrc, /script-src 'self'/, 'CSP 应限制 script-src 为 self');
});

test('FP-07: SVG 预览 CSS 容器存在（中性背景、自适应宽高比）', () => {
  assert.match(cssSrc, /\.doc-svg-preview/, 'style.css 应有 .doc-svg-preview 样式');
  assert.match(cssSrc, /object-fit:\s*contain/, 'SVG 图像应保持原始宽高比');
  assert.match(cssSrc, /width:\s*100%/, 'SVG 预览容器应占满宽度（自适应）');
});

test('FP-08: 原有功能保留（复制/下载/路径/Markdown/位图预览）', () => {
  assert.match(htmlSrc, /data-act="copy-path"/, '复制路径按钮应保留');
  assert.match(htmlSrc, /data-act="copy-content"/, '复制内容按钮应保留');
  assert.match(htmlSrc, /data-act="download"/, '下载按钮应保留');
  // 位图扩展名检测：分别检查各扩展名在 IMAGE_EXT_RE 定义行
  const imageReLine = appSrc.split('\n').find(l => l.includes('IMAGE_EXT_RE'));
  assert.ok(imageReLine, 'app.js 应有 IMAGE_EXT_RE 定义');
  for (const ext of ['png', 'jpe', 'gif', 'webp', 'bmp', 'ico', 'avif']) {
    assert.ok(imageReLine.includes(ext), `IMAGE_EXT_RE 应包含 ${ext}`);
  }
  assert.match(appSrc, /function renderMarkdown/, 'Markdown 渲染器应保留');
});
