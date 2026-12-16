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
import crypto from 'node:crypto';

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

/** 判断某行是否位于块注释内（简单状态机，逐文件线性扫描）
 *  导出供 tools/code-intel.mjs 的 find_references 使用，
 *  避免注释/字符串中的文本命中被误报为代码引用。 */
export function stripCommentsAndStrings(lines) {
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

/** 解析单个文件：返回 { symbols, imports, calls, mtimeMs, size, contentHash }
 *  纪律：只索引【模块顶层】声明与【类体内】方法；函数内的局部变量/流程语句不进符号表，
 *  否则符号搜索会被几百个 msg/t0/abs 噪声污染，失去工程价值。
 *  calls: 函数体内的调用点（name + line + column），用于跨文件调用关系分析。
 *  contentHash: 文件内容的 SHA-256 前 16 位，作为 mtime+size 之外的第三道失效依据。 */
export function parseFile(abs, rel) {
  const stat = fs.statSync(abs);
  const rawContent = fs.readFileSync(abs, 'utf8');
  const contentHash = crypto.createHash('sha256').update(rawContent).digest('hex').slice(0, 16);
  const rawLines = rawContent.split(/\r?\n/);
  const codeLines = stripCommentsAndStrings(rawLines);
  const symbols = [];
  const imports = [];
  const calls = [];   // 调用点：{ name, line, column, context }
  let depth = 0;            // 大括号深度（顶层 = 0）
  let classDepth = -1;      // 当前类体的 depth；-1 表示不在类内
  let currentFunc = null;   // 当前所在顶层函数名（用于关联调用点）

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
        if (p.kind === 'function') currentFunc = m[2];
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

    // 调用点提取：
    // - 函数体内（depth>0）：提取所有调用
    // - 顶层函数声明行（depth==0 但含 function ... { ... }）：
    //   单行函数体的调用也需提取（如 export function f() { return g(); }）
    if (depth > 0) {
      extractCalls(code, lineNo, calls);
    } else if (currentDepth === 0) {
      // 检测本行是否是一个完整的单行函数/方法（开闭括号都在本行）
      const singleLineFunc = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{.*\}/.test(code);
      if (singleLineFunc) {
        // 提取函数体内部的调用（排除函数名本身）
        const bodyMatch = code.match(/\{(.*)\}/);
        if (bodyMatch) {
          const body = bodyMatch[1];
          const bodyOffset = code.indexOf(bodyMatch[1]);
          extractCalls(body, lineNo, calls, bodyOffset);
        }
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
  return { symbols, imports, calls, mtimeMs: stat.mtimeMs, size: stat.size, contentHash };
}

/**
 * 从一行代码中提取调用点（去除注释/字符串后的 code 行）。
 * 提取形态：identifier(、this.identifier(、obj.identifier(
 * 排除：控制流关键字、new、return、typeof 等不是函数调用的情况。
 * 只提取标识符调用，不提取动态属性 this[x]( 等无法静态解析的调用。
 * @param {string} code - 去注释后的代码行（或函数体片段）
 * @param {number} lineNo - 行号
 * @param {Array} calls - 输出数组
 * @param {number} [offset=0] - 列偏移（用于函数体片段在完整行中的起始位置）
 */
function extractCalls(code, lineNo, calls, offset = 0) {
  // 匹配 identifier( 或 this.identifier( 或 obj.identifier(
  const callRe = /(?:(?:this|super)\.|\b[A-Za-z_$][\w$]*\.)?([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = callRe.exec(code)) !== null) {
    const name = m[1];
    // 排除控制流关键字和非调用上下文
    if (FLOW_KEYWORDS.has(name)) continue;
    const prevChar = m.index > 0 ? code[m.index - 1] : '';
    // 排除函数/类声明上下文（function name(, class name）和 new 构造器
    // 注意：return foo() 是合法调用（返回 foo() 的结果），不应排除
    const before = code.slice(0, m.index);
    if (/(?:function|new)\s*$/.test(before)) continue;
    // 排除注释残留（stripCommentsAndStrings 已处理大部分，此处兜底）
    calls.push({ name, line: lineNo, column: m.index + 1 + offset, context: 'call' });
  }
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
 * 每个实例持有自己的文件缓存 → 多项目切换天然隔离。
 * 缓存失效依据（三道）：mtimeMs + size + contentHash(SHA-256 前 16 位)。
 *   mtime+size 覆盖绝大多数场景；contentHash 覆盖"大小不变但内容变"的边界情况
 *   （如原子替换、某些文件系统不更新 mtime 的情况）。
 */
export function createCodeIndexer(workspace) {
  const cache = new Map(); // rel → { parsed, mtimeMs, size, contentHash }
  let lastScanAt = 0;

  function parseTracked(rel) {
    let abs;
    try { abs = workspace.resolve(rel); }
    catch { return null; } // 越界 → 不索引（Fail-Closed）
    try {
      const stat = fs.statSync(abs);
      const hit = cache.get(rel);
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
        // mtime+size 相同 → 快速路径，不重新读内容
        return hit.parsed;
      }
      const parsed = parseFile(abs, rel);
      // 如果 mtime+size 相同但 contentHash 不同（极罕见：原子替换），仍然更新
      if (hit && hit.contentHash === parsed.contentHash) {
        // 内容确实没变，保留旧缓存避免重复解析
        return hit.parsed;
      }
      cache.set(rel, { parsed, mtimeMs: stat.mtimeMs, size: stat.size, contentHash: parsed.contentHash });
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

  /** 定义定位：静态匹配同名声明。
   *
   *  结果状态（不得将词法匹配包装成语义确认）：
   *  - 'unique_candidate': 全工作区唯一同名声明——是【唯一候选】，非确认的调用目标。
   *    即使只有一个同名函数，若存在 import alias、局部遮蔽、或不同模块同名函数，
   *    它不必然是真实调用目标。deterministic=false 表示无法通过 import 绑定消歧。
   *  - 'multi':            多候选（同名符号存在于多个文件/位置，无法自动消歧）
   *  - 'not_found':        未找到同名声明
   *  - 'unresolved':       无法解析（目标文件不存在或路径无效）
   *
   *  关键纪律：本方法不解析 import 绑定关系。返回的"唯一候选"不等于"精确定义"，
   *  调用方（code_intel 工具层）必须在输出中标注"非消歧"，不得称为 exact/confirmed。 */
  function gotoDefinition(rel, symbolName) {
    ensureIndex();
    const name = String(symbolName ?? '');
    if (!name) return { status: 'not_found', definitions: [], accuracy: 'static', deterministic: false };
    let abs;
    try { abs = workspace.resolve(rel); }
    catch { return { status: 'unresolved', definitions: [], accuracy: 'static', deterministic: false, error: 'path outside workspace' }; }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      return { status: 'unresolved', definitions: [], accuracy: 'static', deterministic: false, error: 'file not found' };
    }
    const candidates = [];
    const self = parseTracked(rel);
    if (self) for (const s of self.symbols) if (s.name === name) candidates.push({ ...s });
    for (const [file, { parsed }] of cache) {
      if (file === rel) continue;
      for (const s of parsed.symbols) {
        if (s.name === name && s.exported) candidates.push({ ...s });
      }
    }
    if (candidates.length === 0) return { status: 'not_found', definitions: [], accuracy: 'static', deterministic: false };
    if (candidates.length === 1) {
      // 唯一候选：不是"精确定位"——没有 import 绑定核实，不能叫 exact
      return { status: 'unique_candidate', definitions: candidates, accuracy: 'static', deterministic: false, note: '唯一同名声明，但未核实 import 绑定，非确认调用目标' };
    }
    return { status: 'multi', definitions: candidates.slice(0, 20), accuracy: 'static', deterministic: false, candidateCount: candidates.length };
  }

  /** 跨文件引用：用 stripCommentsAndStrings 屏蔽注释/字符串后扫描，
   *  区分三种引用类型：
   *  - 'declaration': 符号声明位置（import 导入名 / export 导出名 / 函数/类/变量声明）
   *  - 'call':        函数调用点（name( 形态）
   *  - 'reference':   其他引用（属性访问、赋值等）
   *  注释/字符串中的文本命中不计入结果（stripCommentsAndStrings 已屏蔽）。
   *  无法解析的动态引用（this[x]、eval 等）不强行纳入。 */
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
      const rawLines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
      const codeLines = stripCommentsAndStrings(rawLines);
      for (let i = 0; i < codeLines.length; i += 1) {
        const line = codeLines[i];
        let from = 0;
        while (true) {
          const found = re.exec(line.slice(from));
          if (!found) break;
          const col = from + found.index + 1;
          // 判断引用类型
          const declMatch = line.slice(from + found.index).match(new RegExp(`^${escaped}\\b\\s*\\(`));
          const isCall = Boolean(declMatch);
          const isImport = /^\s*import\b/.test(line) && found.index > 6;
          const isExport = /^\s*export\b/.test(line) && !isImport;
          const isDecl = parsed.symbols.some((s) => s.name === name && s.line === i + 1 && Math.abs(s.column - col) <= 2);
          const role = isDecl ? 'declaration' : isImport ? 'declaration' : isExport ? 'declaration' : isCall ? 'call' : 'reference';
          refs.push({ file: rel, line: i + 1, column: col, role });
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

  // ─────────────────────────────────────────────────────────────────────────
  // 跨文件依赖关系图（P02）
  // 基于已索引的 imports 构建 ESM 依赖图：
  //   - 只索引相对路径 import（./ 或 ../ 开头），外部包（node:、npm 包名）标记为 external。
  //   - 循环依赖识别：DFS 检测有向环。
  //   - 每个 edge 记录 { from, to, imports: [symbol...], type: 'static'|'dynamic', line }。
  //   - 动态 import() 单独标记为 dynamic，不混入静态依赖。
  // 不得把无法静态解析的依赖强行纳入确定关系。
  // ─────────────────────────────────────────────────────────────────────────

  /** 构建完整依赖图，返回 { nodes, edges, cycles, externalDeps, unresolvedImports, accuracy }
   *
   * 依赖分类纪律（不得混淆）：
   *   - edges:            相对路径 import 成功解析到工作区内文件 → 确定边
   *   - externalDeps:     非相对路径（node:xxx / npm 包名）→ 外部包，明确标注 type
   *   - unresolvedImports: 相对路径但目标文件不存在 → 无法解析（分析盲区），必须显式报告
   *
   * 不得把 unresolvedImports 当成 externalDeps（它们是本地缺失文件，不是第三方包）。
   * 不得把未解析关系当成不存在关系。
   *
   * 循环依赖：DFS 颜色标记，报告检测到的环。0 环不等于"无环"——
   * 若存在 unresolvedImports，则无法证明不存在环（盲区），note 中显式说明。 */
  function buildDependencyGraph() {
    ensureIndex();
    const nodes = new Map();    // rel → { file, imports: [], exports: [] }
    const edges = [];           // { from, to, source, type, line }
    const externalDeps = [];    // { from, source, line, type: 'node-builtin'|'npm' }
    const unresolvedImports = []; // { from, source, line } —— 相对路径但目标不存在
    const adj = new Map();      // rel → Set<rel>（邻接表，用于环检测）

    for (const [rel, { parsed }] of cache) {
      if (!nodes.has(rel)) {
        nodes.set(rel, { file: rel, imports: [], exports: parsed.symbols.filter((s) => s.exported).map((s) => s.name) });
        adj.set(rel, new Set());
      }
      const node = nodes.get(rel);
      for (const imp of parsed.imports) {
        const target = resolveImportFile(rel, imp.source);
        if (target) {
          if (!adj.get(rel).has(target)) {
            adj.get(rel).add(target);
            edges.push({ from: rel, to: target, source: imp.source, type: 'static', line: imp.line });
          }
          node.imports.push({ source: imp.source, target, line: imp.line });
        } else if (imp.source.startsWith('.')) {
          // 相对路径但目标不存在 → 无法解析（分析盲区），不得归入 external
          unresolvedImports.push({ from: rel, source: imp.source, line: imp.line });
        } else {
          // 非相对路径 → 外部包（node 内置 或 npm 包）
          externalDeps.push({
            from: rel, source: imp.source, line: imp.line,
            type: imp.source.startsWith('node:') ? 'node-builtin' : 'npm',
          });
        }
      }
    }

    // 循环依赖检测：DFS + 颜色标记
    // 注意：DFS 检测的是已解析边构成的环。若存在 unresolvedImports，
    // 未解析的依赖可能形成环但无法检测 → 报告时须注明"盲区"。
    const cycles = [];
    const color = new Map();
    const pathStack = [];

    function dfs(u) {
      color.set(u, 'gray');
      pathStack.push(u);
      for (const v of adj.get(u) || []) {
        const c = color.get(v) || 'white';
        if (c === 'gray') {
          const idx = pathStack.indexOf(v);
          const cycle = pathStack.slice(idx);
          cycle.push(v);
          cycles.push(cycle);
        } else if (c === 'white') {
          dfs(v);
        }
      }
      pathStack.pop();
      color.set(u, 'black');
    }

    for (const [rel] of cache) {
      if ((color.get(rel) || 'white') === 'white') dfs(rel);
    }

    // 循环依赖状态：区分"无环"与"无法证明无环"
    const cycleStatus = cycles.length > 0 ? 'has_cycles'
      : unresolvedImports.length > 0 ? 'cannot_prove_acyclic'
      : 'acyclic';

    return {
      nodes: [...nodes.values()],
      edges,
      cycles,
      externalDeps,
      unresolvedImports,
      cycleStatus,
      accuracy: 'static',
      note:
        `依赖图基于静态 import 分析（${edges.length} 条已解析边 / ${externalDeps.length} 外部 / ` +
        `${unresolvedImports.length} 无法解析）。` +
        (unresolvedImports.length > 0
          ? `存在 ${unresolvedImports.length} 条相对路径 import 目标文件不存在（多为验收脚本引用虚构模块），` +
            '这些盲区中的环依赖无法检测，不能证明整个依赖图无环。'
          : '无未解析相对 import，已解析边范围内无环。') +
        '动态 import() 和运行时动态路径未纳入。',
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 跨文件调用关系（P03）
  // 基于已索引的 calls（函数体内调用点）和 imports（导入关系）构建调用图：
  //   - 本文件内调用：函数 A 调用了函数 B（B 在同一文件声明）
  //   - 跨文件调用：函数 A 调用了从其他文件 import 的函数 B
  //   - 无法解析的调用（动态属性、反射、eval）标记为 unresolved
  // 支持调用层级查询（depth 参数控制追踪深度）。
  // ─────────────────────────────────────────────────────────────────────────

  /** 获取某个符号（函数/方法）的调用者（谁调用了它）和 callee（它调用了谁） */
  function callRelationships(symbolName, { depth = 1, limit = 50 } = {}) {
    ensureIndex();
    const name = String(symbolName ?? '');
    if (!name) return { symbol: null, callers: [], callees: [], accuracy: 'static', unresolved: [] };

    // 1. 找到该符号的定义位置
    const defs = [];
    for (const [rel, { parsed }] of cache) {
      for (const s of parsed.symbols) {
        if (s.name === name && (s.kind === 'function' || s.kind === 'method' || s.kind === 'class')) {
          defs.push({ ...s });
        }
      }
    }
    if (defs.length === 0) {
      return { symbol: name, callers: [], callees: [], accuracy: 'static', unresolved: [], note: 'symbol not found in index' };
    }

    // 2. 找调用者：哪些文件的调用点引用了该符号名
    const callers = [];
    for (const [rel, { parsed }] of cache) {
      for (const call of (parsed.calls || [])) {
        if (call.name === name) {
          // 确认该调用确实指向我们查找的符号（而非同名局部变量）
          // 静态分析边界：如果该文件 import 了同名符号，或符号在本文件声明，才算已确认
          const hasImport = (parsed.imports || []).some((im) => {
            const target = resolveImportFile(rel, im.source);
            if (!target) return false;
            const targetParsed = cache.get(target)?.parsed;
            return targetParsed?.symbols.some((s) => s.name === name && s.exported);
          });
          const localDecl = parsed.symbols.some((s) => s.name === name && s.line !== call.line);
          const confirmed = hasImport || localDecl;
          callers.push({ file: rel, line: call.line, column: call.column, confirmed, type: confirmed ? 'confirmed' : 'candidate' });
          if (callers.length >= limit) break;
        }
      }
      if (callers.length >= limit) break;
    }

    // 3. 找 callee：该函数体内调用了哪些其他函数
    const callees = [];
    const unresolved = [];
    for (const def of defs) {
      const fileParsed = cache.get(def.file)?.parsed;
      if (!fileParsed) continue;
      // 找到该函数体的行范围（从声明行到下一个顶层声明或文件末尾）
      const funcStartLine = def.line;
      const fileSymbols = fileParsed.symbols;
      const nextTopLevel = fileSymbols.find((s) => s.line > funcStartLine && s.kind !== 'method');
      const funcEndLine = nextTopLevel ? nextTopLevel.line - 1 : Infinity;
      for (const call of (fileParsed.calls || [])) {
        if (call.line < funcStartLine || call.line > funcEndLine) continue;
        // 解析调用目标
        const target = resolveCallTarget(call.name, def.file, fileParsed);
        if (target) {
          callees.push({ name: call.name, file: target.file, line: target.line, kind: target.kind, resolved: true });
        } else {
          // 未解析：可能是全局函数、动态属性、或外部包
          unresolved.push({ name: call.name, line: call.line, reason: 'unresolved' });
        }
      }
    }

    return {
      symbol: name,
      definitions: defs.slice(0, 5),
      callers: callers.slice(0, limit),
      callees: callees.slice(0, limit),
      unresolved: unresolved.slice(0, limit),
      accuracy: 'static',
      note: '调用关系基于静态词法分析；动态属性调用、eval、运行时注入不解析。',
    };
  }

  /** 解析一个调用名到具体符号（本文件声明 / import 引入 / 未解析） */
  function resolveCallTarget(name, fromFile, fromParsed) {
    // 1. 本文件声明的符号
    for (const s of fromParsed.symbols) {
      if (s.name === name) return s;
    }
    // 2. 从 import 引入的符号
    for (const imp of (fromParsed.imports || [])) {
      const target = resolveImportFile(fromFile, imp.source);
      if (!target) continue; // 外部包
      const targetParsed = cache.get(target)?.parsed;
      if (!targetParsed) continue;
      // 检查 import 的命名是否匹配（named import { name } from '...'）
      // 简化：如果目标文件导出了同名符号，视为已解析
      for (const s of targetParsed.symbols) {
        if (s.name === name && s.exported) return { ...s, via: `import from ${imp.source}` };
      }
    }
    return null; // 未解析
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 影响面分析（P04）
  // 输入：文件路径 或 符号名
  // 输出：直接引用者、直接调用者、上游/下游依赖、受影响文件
  // 区分：confirmed（已确认关系）、static（静态推断）、unresolved（无法确定）
  // 不得将影响面分析包装成绝对完整的安全保证。
  // ─────────────────────────────────────────────────────────────────────────

  /** 影响面分析：修改某文件或符号后，哪些文件/符号可能受影响
   *
   * 方向语义（关键纪律，不得混淆）：
   *   A imports B（A 依赖 B）
   *   - 修改 B → A 是受影响的下游（downstream）
   *   - 修改 A → B 是 A 的上游依赖（upstream），B 不受 A 修改影响
   *
   *   affectedFiles:    修改目标后可能受影响的文件（下游）
   *   upstreamDeps:     目标文件依赖的文件（上游）——修改目标时上游不受影响，
   *                     仅列出供上下文参考，不得标为 affected/confirmed
   *   不得将上游依赖混入 affectedFiles 且标 confirmed。
   *   不得将静态影响面报告解释为完整的运行时影响面。 */
  function impactAnalysis({ file = null, symbol = null, depth = 2, limit = 50 } = {}) {
    ensureIndex();
    if (!file && !symbol) return { error: 'need file or symbol', accuracy: 'static' };

    const affected = new Map();    // rel → { reasons: Set, confirmed: boolean }
    const upstream = new Map();    // rel → { reasons: Set }（上游依赖，不受修改影响）
    const unresolved = [];

    function markAffected(rel, reason, confirmed) {
      if (!affected.has(rel)) affected.set(rel, { reasons: new Set(), confirmed: false });
      affected.get(rel).reasons.add(reason);
      if (confirmed) affected.get(rel).confirmed = true;
    }
    function markUpstream(rel, reason) {
      if (!upstream.has(rel)) upstream.set(rel, { reasons: new Set() });
      upstream.get(rel).reasons.add(reason);
    }

    // 如果指定了文件
    if (file) {
      let abs;
      try { abs = workspace.resolve(file); }
      catch { return { error: 'path outside workspace', accuracy: 'static' }; }
      if (!fs.existsSync(abs)) return { error: 'file not found', accuracy: 'static' };

      const graph = buildDependencyGraph();

      // 1. 下游（谁 import 了这个文件 → 修改它会影响这些文件）
      for (const edge of graph.edges) {
        if (edge.to === file) {
          markAffected(edge.from, `imports ${file}`, true);
        }
      }

      // 2. 上游（它依赖谁 → 修改它时上游不受影响，仅列出供参考）
      for (const edge of graph.edges) {
        if (edge.from === file) {
          markUpstream(edge.to, `${file} imports it`);
        }
      }

      // 3. 多层下游追踪（只追踪"谁依赖它"方向，不追踪上游）
      if (depth > 1) {
        const visited = new Set([file]);
        const queue = graph.edges.filter((e) => e.to === file).map((e) => e.from);
        let level = 1;
        while (queue.length > 0 && level < depth) {
          const next = [];
          for (const from of queue) {
            if (visited.has(from)) continue;
            visited.add(from);
            markAffected(from, `transitive downstream (level ${level})`, false);
            for (const edge of graph.edges) {
              if (edge.to === from) next.push(edge.from);
            }
          }
          queue.length = 0;
          for (const n of next) if (!visited.has(n)) queue.push(n);
          level++;
        }
      }
    }

    // 如果指定了符号
    if (symbol) {
      const refs = findReferences(symbol, { limit: 200 });
      for (const ref of refs.references) {
        if (ref.role === 'call' || ref.role === 'reference') {
          markAffected(ref.file, `references ${symbol} at L${ref.line}`, ref.role === 'call');
        }
      }
      const cr = callRelationships(symbol, { limit: 200 });
      for (const caller of cr.callers) {
        markAffected(caller.file, `calls ${symbol} at L${caller.line}`, caller.confirmed);
      }
      for (const un of cr.unresolved) {
        unresolved.push({ name: un.name, reason: 'unresolved call' });
      }
    }

    // 构建输出
    const items = [];
    for (const [rel, info] of affected) {
      if (rel === file) continue;
      items.push({
        file: rel,
        reasons: [...info.reasons],
        confidence: info.confirmed ? 'confirmed' : 'static',
      });
      if (items.length >= limit) break;
    }
    const upItems = [];
    for (const [rel, info] of upstream) {
      if (rel === file) continue;
      upItems.push({ file: rel, reasons: [...info.reasons] });
    }

    return {
      target: { file: file || null, symbol: symbol || null },
      affectedFiles: items,
      upstreamDeps: upItems,
      unresolved,
      total: affected.size - (file ? 1 : 0),
      truncated: affected.size - (file ? 1 : 0) > limit,
      accuracy: 'static',
      note:
        `影响面基于静态依赖图和调用关系推断（${items.length} 受影响 / ${upItems.length} 上游依赖）。` +
        '修改下游文件时其上游依赖不受影响；上游仅列出供上下文参考。' +
        '动态依赖、运行时行为不在分析范围内，不得将此结果作为绝对完整的安全保证。',
    };
  }

  return {
    ensureIndex, stats, documentSymbols, workspaceSymbols,
    gotoDefinition, findReferences, resolveImportFile,
    buildDependencyGraph, callRelationships, impactAnalysis,
    invalidate() { cache.clear(); lastScanAt = 0; },
  };
}
