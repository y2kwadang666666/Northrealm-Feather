/**
 * 【做什么】工作区级静态代码符号索引器（首个支持语言：JavaScript / ESM：.mjs / .js / .cjs）。
 * 【为什么存在】Agent 接手任务时靠大量 read_file / search_files 遍历代码，无效阅读多、小模型易迷路。
 *   本模块提供"文件级 + 工作区级"符号表与导入关系，让一次查询替代多次全文阅读。
 *   它是【静态词法索引】，不是完整语义分析：只解析声明与 import/export 语法形态，
 *   不做类型推断、不解析重载/动态属性、不理解 eval。结果必须标注 accuracy:'static'。
 * 【如何实现】
 *   - 逐文件按行扫描，用锚定正则提取：function/class/const/let/var/方法/import/export-from。
 *   - 跳过块注释与字符串/模板字面量内的伪声明，避免误报（保留行号列号精度）。
 *   - 索引按 workspace.root 隔离缓存；每个文件记录 mtimeMs+size，查询时增量重建变化文件
 *     → "改完文件后立即查到新符号"，且重复查询不重复解析。
 *   - 导入关系解析相对路径 import 到工作区内目标文件（Fail-Closed：越界目标不记录）。
 * 【与谁关联】tools/code-intel.mjs 调用；由 tools/{fs,render}.mjs 同款 workspace guard 供路径校验。
 * 【不可破坏的约定】
 *   - 只读，不修改任何文件；路径解析走 guard.resolve，越界即拒绝。
 *   - 结果限量由调用方控制；本模块只负责准确索引，不替模型判断"结果是否完整"。
 *   - 静态索引不得冒充 LSP 语义分析；返回结构恒带 accuracy 字段。
 */

import fs from 'node:fs';
import path from 'node:path';

const SOURCE_EXT = new Set(['.mjs', '.js', '.cjs']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.workbuddy', 'dist', 'data', 'logs',
  'sessions', 'artifacts', 'tmp', '工作用',
]);

/** 顶层/类方法声明的形态：kind 与提取组 */
const DECL_PATTERNS = [
  // export default async function foo(...) / export async function foo / async function foo / function foo
  { re: /^(\s*)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/, kind: 'function' },
  // export default class Foo / export class Foo / class Foo
  { re: /^(\s*)(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  // export const NAME = / const NAME = / let / var（模块级常量、配置对象）
  { re: /^(\s*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[=;]/, kind: 'variable' },
  // 类方法：两个空格缩进 + name(...) { —— 只在类体内由调用方二次过滤
  { re: /^(\s{2,})(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/, kind: 'method' },
];

/** 从一行提取 import/export-from 的模块来源 */
function moduleSourceOf(line) {
  const m = line.match(/(?:from\s+|import\s*)['"]([^'"]+)['"]/);
  return m ? m[1] : null;
}

/** 判断某行是否位于块注释内（简单状态机，逐文件线性扫描） */
function stripCommentsAndStrings(lines) {
  const out = [];
  let inBlock = false;
  for (const raw of lines) {
    let s = raw;
    // 去掉块注释段（保留字符串中的 /* 由后续字符串屏蔽处理）
    let buf = '';
    let inSingle = false, inDouble = false, inTpl = false, esc = false;
    for (let i = 0; i < s.length; i += 1) {
      const c = s[i], n = s[i + 1];
      if (inBlock) {
        if (c === '*' && n === '/') { inBlock = false; i += 1; }
        continue;
      }
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (inSingle) { if (c === "'") inSingle = false; buf += ' '; continue; }
      if (inDouble) { if (c === '"') inDouble = false; buf += ' '; continue; }
      if (inTpl) { if (c === '`') inTpl = false; buf += ' '; continue; }
      if (c === '/' && n === '/') { buf += s.slice(i).replace(/[^\s]/g, ' '); break; }
      if (c === '/' && n === '*') { inBlock = true; i += 1; buf += '  '; continue; }
      if (c === "'") { inSingle = true; buf += ' '; continue; }
      if (c === '"') { inDouble = true; buf += ' '; continue; }
      if (c === '`') { inTpl = true; buf += ' '; continue; }
      buf += c;
    }
    out.push(buf);
  }
  return out;
}

/** 流程控制关键字不是方法名，必须从 method 提取中排除 */
const FLOW_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'catch', 'try',
  'finally', 'return', 'throw', 'with', 'function', 'class', 'new', 'delete',
  'typeof', 'instanceof', 'in', 'of', 'yield', 'await', 'super', 'constructor',
]);

/** 解析单个文件：返回 { symbols, imports, mtimeMs, size }
 *  纪律：只索引【模块顶层】声明与【类体内】方法；函数内的局部变量/流程语句不进符号表，
 *  否则符号搜索会被几百个 msg/t0/abs 噪声污染，失去工程价值。 */
export function parseFile(abs, rel) {
  const stat = fs.statSync(abs);
  const rawLines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  const codeLines = stripCommentsAndStrings(rawLines);
  const symbols = [];
  const imports = [];
  let depth = 0;            // 大括号深度（顶层 = 0）
  let classDepth = -1;      // 当前类体的 depth；-1 表示不在类内

  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i];
    const lineNo = i + 1;
    const code = line;
    const currentDepth = depth;

    // import / export-from 关系（形态判断用去注释后的 code，模块源用原始行）
    if (/^\s*import\b/.test(code)) {
      const src = moduleSourceOf(rawLines[i]);
      if (src) imports.push({ source: src, line: lineNo, kind: 'import' });
    } else if (/^\s*export\b.*\bfrom\s/.test(code)) {
      const src = moduleSourceOf(rawLines[i]);
      if (src) imports.push({ source: src, line: lineNo, kind: 'export-from' });
    }

    // 顶层声明：仅在 depth===0 记录 function/class/variable
    if (currentDepth === 0) {
      for (const p of DECL_PATTERNS) {
        if (p.kind === 'method') continue;
        const m = code.match(p.re);
        if (!m) continue;
        symbols.push({
          name: m[2], kind: p.kind, file: rel, line: lineNo,
          column: line.indexOf(m[2]) + 1, exported: /^\s*export\b/.test(code),
        });
        break;
      }
    }

    // 类方法：仅在类体第一层（depth === classDepth+1）记录，且名字不是流程关键字
    const methodMatch = code.match(DECL_PATTERNS[3].re);
    if (classDepth >= 0 && currentDepth === classDepth + 1 && methodMatch) {
      const name = methodMatch[2];
      if (!FLOW_KEYWORDS.has(name)) {
        symbols.push({
          name, kind: 'method', file: rel, line: lineNo,
          column: line.indexOf(name) + 1, exported: false,
        });
      }
    }

    // 更新深度（先扣减本行的 } 再计入本行的 {，使同名行开闭类体正确）
    const opens = (code.match(/\{/g) || []).length;
    const closes = (code.match(/\}/g) || []).length;
    const classOpen = /^\s*(?:export\s+)?(?:default\s+)?class\s+[A-Za-z_$][\w$]*/.test(code);
    if (classOpen) classDepth = currentDepth;
    depth += opens - closes;
    if (classDepth >= 0 && depth < classDepth) classDepth = -1;
    if (depth < 0) depth = 0;
  }
  return { symbols, imports, mtimeMs: stat.mtimeMs, size: stat.size };
}

/**
 * 递归收集工作区内受管源码文件（相对路径，正斜杠）。
 * 【为什么限定目录】避免把 node_modules / data / .workbuddy 等运行时数据当源码索引，
 *   与 workspace-fingerprint.mjs 的受管范围纪律保持一致。
 */
function collectSources(absDir, baseDir, out = [], depth = 0) {
  if (depth > 6 || out.length >= 4000) return out;
  let entries;
  try { entries = fs.readdirSync(absDir, { withFileTypes: true }); }
  catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const abs = path.join(absDir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      collectSources(abs, baseDir, out, depth + 1);
    } else if (e.isFile() && SOURCE_EXT.has(path.extname(e.name).toLowerCase())) {
      out.push(path.relative(baseDir, abs).split(path.sep).join('/'));
    }
  }
  return out;
}

/**
 * 创建绑定到单个 workspace 的索引器。
 * @param {object} workspace - createWorkspaceGuard 返回值 { root, rootReal, resolve, relative }
 * 每个实例持有自己的文件缓存 → 多项目切换天然隔离；按 mtimeMs+size 判定增量失效。
 */
export function createCodeIndexer(workspace) {
  const cache = new Map(); // rel → { parsed, mtimeMs, size }
  let lastScanAt = 0;

  function parseTracked(rel) {
    let abs;
    try { abs = workspace.resolve(rel); }
    catch { return null; } // 越界 → 不索引（Fail-Closed）
    try {
      const stat = fs.statSync(abs);
      const hit = cache.get(rel);
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.parsed;
      const parsed = parseFile(abs, rel);
      cache.set(rel, { parsed, mtimeMs: stat.mtimeMs, size: stat.size });
      return parsed;
    } catch { return null; }
  }

  /** 刷新工作区文件清单，按变化增量解析；返回索引统计 */
  function ensureIndex(force = false) {
    const now = Date.now();
    if (!force && cache.size > 0 && now - lastScanAt < 1000) return stats();
    const files = collectSources(workspace.rootReal, workspace.rootReal);
    const seen = new Set();
    for (const rel of files) {
      seen.add(rel);
      parseTracked(rel);
    }
    for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key);
    lastScanAt = now;
    return stats();
  }

  function stats() {
    let symbols = 0, files = cache.size;
    for (const { parsed } of cache.values()) symbols += parsed.symbols.length;
    return { files, symbols, accuracy: 'static' };
  }

  /** 文件级符号结构 */
  function documentSymbols(rel) {
    let abs;
    try { abs = workspace.resolve(rel); }
    catch (e) { return { error: e.message, symbols: [] }; }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return { error: 'file not found', symbols: [] };
    const parsed = parseTracked(rel);
    if (!parsed) return { error: 'parse failed', symbols: [] };
    return { symbols: parsed.symbols, imports: parsed.imports, accuracy: 'static' };
  }

  /** 工作区符号搜索：按名称子串匹配（大小写不敏感），限量 */
  function workspaceSymbols(query, { kind = null, limit = 50 } = {}) {
    ensureIndex();
    const q = String(query ?? '').toLowerCase();
    if (!q) return { results: [], truncated: false, accuracy: 'static' };
    const results = [];
    let truncated = false;
    outer: for (const [rel, { parsed }] of cache) {
      for (const s of parsed.symbols) {
        if (!s.name.toLowerCase().includes(q)) continue;
        if (kind && s.kind !== kind) continue;
        results.push({ ...s });
        if (results.length >= limit) { truncated = true; break outer; }
      }
    }
    return { results, truncated, accuracy: 'static', total: results.length };
  }

  /** 定义定位：静态匹配同名声明，返回全部候选（无法消歧时由模型/用户判断） */
  function gotoDefinition(rel, symbolName) {
    ensureIndex();
    const name = String(symbolName ?? '');
    const exact = [];
    const self = parseTracked(rel);
    if (self) for (const s of self.symbols) if (s.name === name) exact.push({ ...s });
    for (const [file, { parsed }] of cache) {
      if (file === rel) continue;
      for (const s of parsed.symbols) {
        if (s.name === name && s.exported) exact.push({ ...s });
      }
    }
    return { definitions: exact.slice(0, 20), accuracy: 'static', deterministic: false };
  }

  /** 跨文件引用：词边界匹配符号名的声明/import/调用出现点 */
  function findReferences(symbolName, { limit = 50, file = null } = {}) {
    ensureIndex();
    const name = String(symbolName ?? '');
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return { references: [], accuracy: 'static', error: 'invalid symbol name' };
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`);
    const refs = [];
    let truncated = false;
    outer: for (const [rel, { parsed }] of cache) {
      if (file && rel !== file) continue;
      let abs;
      try { abs = workspace.resolve(rel); } catch { continue; }
      const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        let line = lines[i];
        let from = 0;
        while (true) {
          const found = re.exec(line.slice(from));
          if (!found) break;
          const col = from + found.index + 1;
          const isDecl = parsed.symbols.some((s) => s.name === name && s.line === i + 1 && Math.abs(s.column - col) <= 2);
          refs.push({ file: rel, line: i + 1, column: col, role: isDecl ? 'declaration' : 'reference' });
          if (refs.length >= limit) { truncated = true; break outer; }
          from = from + found.index + found[0].length;
        }
      }
    }
    return { references: refs, truncated, accuracy: 'static' };
  }

  /** 解析 import source 到工作区内目标文件（相对路径 + .mjs/.js/.cjs 候选） */
  function resolveImportFile(fromRel, source) {
    if (!source.startsWith('.')) return null; // 外部包名不解析
    const fromDir = path.posix.dirname(fromRel);
    const base = path.posix.normalize(path.posix.join(fromDir, source));
    const candidates = [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}/index.mjs`, `${base}/index.js`];
    for (const c of candidates) {
      const rel = c.replace(/^\/+/, '');
      try {
        const abs = workspace.resolve(rel);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return rel;
      } catch { /* 越界跳过 */ }
    }
    return null;
  }

  return {
    ensureIndex, stats, documentSymbols, workspaceSymbols,
    gotoDefinition, findReferences, resolveImportFile,
    invalidate() { cache.clear(); lastScanAt = 0; },
  };
}
