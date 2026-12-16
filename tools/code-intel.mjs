/**
 * 【做什么】统一代码智能工具 code_intel：符号搜索、文件符号、定义定位、引用检索、导入关系、诊断。
 * 【为什么存在】让 Agent 用一次语义级查询替代多次 read_file/grep 遍历，降低无效阅读、提升小模型工程准确率。
 * 【如何实现】
 * - 主路径：runtime/code-index.mjs 静态词法索引（accuracy:'static'），零新依赖、真实可用。
 * - LSP 增强（可选）：环境变量 FEATHER_LSP_COMMAND 指定真实语言服务器命令时，
 *   由 runtime/lsp-client.mjs 走标准 JSON-RPC；未配置/不可用则如实报告，绝不伪造响应。
 * - diagnostics：有 LSP 用 LSP；无 LSP 降级到 node --check（复用 verify_syntax 同款），标注 source。
 * - 结果恒带 accuracy 字段（static/semantic），并带 partial 提示，不允许把静态结果误当完整语义分析。
 * 【与谁关联】runtime/code-index.mjs、runtime/lsp-client.mjs、tools/review.mjs（语法诊断同款 runNode）。
 * 【不可破坏的约定】
 * - 所有路径走 workspace.resolve（Fail-Closed）；结果限量；超时/取消由 registry 三方竞速保证。
 * - 索引器按 workspace 隔离，多项目切换不串数据。
 * - 无语言服务器时不得声称 LSP 能力；静态索引不得冒充完整语义分析。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createCodeIndexer } from '../runtime/code-index.mjs';
import { createLspClient, detectLspConfig } from '../runtime/lsp-client.mjs';

/** 每个 workspace 一个索引器 + 一个（可选）LSP 客户端，天然隔离 */
const byWorkspace = new Map();

/**
 * 【R1 P07】缓存失效入口：文件写入/编辑/删除后调用，清除该 workspace 的代码索引缓存。
 * 【为什么】code-index.mjs 按 mtimeMs+size 增量缓存；但某些文件系统/原子写入
 * 可能不更新 mtime，导致编辑后查询仍返回旧索引。显式 invalidate 确保
 * "编辑→查询→撤销→查询"路径不返回陈旧结果。
 * @param {object} workspace - workspace guard 对象（提供 .root 或 .rootReal）
 */
export function invalidateCodeIntelCache(workspace) {
  const key = workspace?.rootReal || workspace?.root || 'default';
  const ctx = byWorkspace.get(key);
  if (ctx?.indexer?.invalidate) ctx.indexer.invalidate();
}

function contextFor(workspace) {
  const key = workspace?.rootReal || workspace?.root || 'default';
  let ctx = byWorkspace.get(key);
  if (!ctx) {
    ctx = { indexer: createCodeIndexer(workspace), lsp: createLspClient(workspace), lspCfg: detectLspConfig() };
    byWorkspace.set(key, ctx);
  }
  return ctx;
}

/** 轻量语法诊断：node --check，不执行代码（与 tools/review.mjs 同源语义） */
async function syntaxDiagnostic(rel, workspace, signal) {
  let abs;
  try { abs = workspace.resolve(rel); }
  catch (e) { return { path: rel, ok: false, source: 'node-check', error: e.message }; }
  if (!fs.existsSync(abs)) return { path: rel, ok: false, source: 'node-check', error: 'file not found' };
  return await new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, ['--check', abs], { cwd: workspace.root, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { resolve({ path: rel, ok: false, source: 'node-check', error: e.message }); return; }
    let stderr = '', timer;
    child.stderr.on('data', (d) => { stderr += String(d); });
    const finish = (ok, error) => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      resolve({ path: rel, ok, source: 'node-check', accuracy: 'static', error: error ?? (ok ? null : stderr.trim()) });
    };
    const onAbort = () => { try { child.kill(); } catch { /* ignore */ } finish(false, 'cancelled'); };
    timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish(false, 'timeout'); }, 20000);
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener?.('abort', onAbort, { once: true });
    child.on('error', (e) => finish(false, e.message));
    child.on('close', (code) => finish(code === 0, code === 0 ? null : stderr.trim()));
  });
}

const ACTIONS = ['symbol_search', 'document_symbols', 'goto_definition', 'find_references', 'imports', 'diagnostics', 'dependency_graph', 'call_hierarchy', 'impact_analysis', 'status'];

/**
 * handler：由 registry.execute 注入 { workspace, signal, dataDir }。
 * 一律返回 { outcome?, content } 结构化结果；content 是人类/模型可读的紧凑文本。
 */
async function codeIntel(args, ctx) {
  const workspace = ctx.workspace;
  if (!workspace?.resolve) return { content: '错误：缺少 workspace 上下文。', error: 'NO_WORKSPACE' };
  const action = String(args.action ?? 'symbol_search');
  if (!ACTIONS.includes(action)) {
    return { content: `未知 action：${action}。可选：${ACTIONS.join(', ')}`, error: 'INVALID_ACTION' };
  }
  const { indexer, lsp, lspCfg } = contextFor(workspace);
  let payload;

  try {
    if (action === 'status') {
      const st = indexer.ensureIndex(true);
      payload = {
        action, accuracy: 'static', index: st,
        lsp: { configured: lspCfg.configured, available: false, note: lspCfg.configured ? 'configured but not verified in this call' : 'no language server configured' },
        capabilities: ACTIONS,
        content: `[code_intel status] 静态索引：${st.files} 文件 / ${st.symbols} 符号（accuracy=static）。` +
          `LSP：${lspCfg.configured ? '已配置（需实测）' : '未配置（不可用）'}。` +
          `能力：${ACTIONS.join(', ')}。静态索引不是完整语义分析。`,
      };
    } else if (action === 'symbol_search') {
      const r = indexer.workspaceSymbols(args.query, { kind: args.kind ?? null, limit: normLimit(args.limit) });
      payload = { action, ...r, content: formatSymbols(r.results, r.truncated) };
    } else if (action === 'document_symbols') {
      if (!args.path) return { content: '参数错误：document_symbols 需要 path。', error: 'MISSING_PATH' };
      const r = indexer.documentSymbols(String(args.path));
      payload = { action, ...r, content: r.error ? `读取失败：${r.error}` : formatSymbols(r.symbols, false, r.imports) };
    } else if (action === 'goto_definition') {
      if (!args.path || !args.symbol) return { content: '参数错误：goto_definition 需要 path 与 symbol。', error: 'MISSING_ARGS' };
      const r = indexer.gotoDefinition(String(args.path), String(args.symbol));
      const statusLabel = {
        confirmed: '已确认（import 绑定证据完整）',
        unique_candidate: '唯一候选（非消歧，未核实 import 绑定）',
        multi: '多候选（非消歧）',
        not_found: '未找到',
        unresolved: '无法解析',
      }[r.status] || r.status;
      payload = { action, ...r, content: r.error
        ? `无法解析：${r.error}`
        : r.definitions.length
          ? `定义（${statusLabel}，${r.definitions.length} 处，accuracy=static）：\n` + r.definitions.map(locLine).join('\n')
          : `未找到 ${args.symbol} 的定义声明（静态索引可能不完整）。` };
    } else if (action === 'find_references') {
      if (!args.symbol) return { content: '参数错误：find_references 需要 symbol。', error: 'MISSING_SYMBOL' };
      const r = indexer.findReferences(String(args.symbol), { limit: normLimit(args.limit), file: args.path ? String(args.path) : null });
      payload = { action, ...r, content: r.error ? `参数错误：${r.error}` :
        `引用（${r.references.length}${r.truncated ? '+' : ''}，accuracy=static）：\n` + r.references.map(locLine).join('\n') };
    } else if (action === 'imports') {
      if (!args.path) return { content: '参数错误：imports 需要 path。', error: 'MISSING_PATH' };
      const doc = indexer.documentSymbols(String(args.path));
      if (doc.error) return { content: `读取失败：${doc.error}`, error: 'READ_FAILED' };
      const resolved = (doc.imports || []).map((im) => ({ ...im, target: indexer.resolveImportFile(String(args.path), im.source) }));
      payload = { action, imports: resolved, accuracy: 'static', content:
        `导入关系（${resolved.length}，accuracy=static）：\n` + resolved.map((im) =>
          `  L${im.line} ${im.kind} ${im.source} → ${im.target || '(外部包/未解析)'}`).join('\n') };
    } else if (action === 'diagnostics') {
      if (lspCfg.configured && lspCfg.actions?.includes('diagnostics')) {
        const r = await lsp.diagnostics(args.path ? String(args.path) : null, ctx.signal);
        payload = { action, ...r, content: r.content || JSON.stringify(r) };
      } else {
        if (!args.path) return { content: '参数错误：无 LSP 服务器时 diagnostics 需要 path（node --check 降级）。', error: 'MISSING_PATH', source: 'node-check' };
        const r = await syntaxDiagnostic(String(args.path), workspace, ctx.signal);
        payload = { action, diagnostics: [r], source: 'node-check', accuracy: 'static', content:
          `[${r.ok ? 'SYNTAX_OK' : 'SYNTAX_ERROR'}] ${r.path}（来源 node --check，非 LSP 语义诊断）` + (r.error ? `\n${r.error}` : '') };
      }
    } else if (action === 'dependency_graph') {
      // P02: 跨文件依赖关系图
      const r = indexer.buildDependencyGraph();
      payload = { action, ...r, content: formatDependencyGraph(r) };
    } else if (action === 'call_hierarchy') {
      // P03: 跨文件调用关系
      if (!args.symbol) return { content: '参数错误：call_hierarchy 需要 symbol。', error: 'MISSING_SYMBOL' };
      const r = indexer.callRelationships(String(args.symbol), { depth: normDepth(args.depth), limit: normLimit(args.limit) });
      payload = { action, ...r, content: formatCallHierarchy(r) };
    } else if (action === 'impact_analysis') {
      // P04: 影响面分析
      if (!args.path && !args.symbol) return { content: '参数错误：impact_analysis 需要 path 或 symbol。', error: 'MISSING_ARGS' };
      const r = indexer.impactAnalysis({ file: args.path ? String(args.path) : null, symbol: args.symbol ? String(args.symbol) : null, depth: normDepth(args.depth), limit: normLimit(args.limit) });
      payload = { action, ...r, content: r.error ? `参数错误：${r.error}` : formatImpact(r) };
    }
    return { outcome: 'COMPLETED', content: payload.content ?? JSON.stringify(payload), ...stripContent(payload) };
  } catch (e) {
    return { outcome: 'FAILED', content: `code_intel 执行失败：${e.message}`, error: e.message };
  }
}

function normLimit(v) { const n = Number(v); return Number.isInteger(n) && n > 0 ? Math.min(n, 200) : 50; }
function normDepth(v) { const n = Number(v); return Number.isInteger(n) && n > 0 ? Math.min(n, 10) : 2; }
function stripContent(o) { const { content, ...rest } = o; return rest; }
function locLine(s) {
  if (s.role) return `  ${s.file}:${s.line}:${s.column}  ${s.role}`;
  return `  ${s.file}:${s.line}:${s.column}  ${s.kind} ${s.name}${s.exported ? ' [export]' : ''}`;
}
function formatSymbols(list, truncated, imports) {
  if (!list.length && !(imports || []).length) return '未找到匹配符号（静态索引可能不完整）。';
  const head = `符号（${list.length}${truncated ? '+' : ''}，accuracy=static）：`;
  const body = list.map((s) => `  ${s.file}:${s.line}:${s.column}  ${s.kind} ${s.name}${s.exported ? ' [export]' : ''}`);
  if (imports?.length) body.push('', `导入（${imports.length}）：`, ...imports.map((im) => `  L${im.line} ${im.source}`));
  return [head, ...body].join('\n');
}

/** 格式化依赖图输出 */
function formatDependencyGraph(r) {
  const cycleLabel = { acyclic: '无环（已解析边范围内）', has_cycles: '存在环', cannot_prove_acyclic: '无法证明无环（存在未解析盲区）' }[r.cycleStatus] || r.cycleStatus;
  const lines = [`依赖图（accuracy=static）：${r.nodes.length} 节点 / ${r.edges.length} 已解析边 / ${r.externalDeps.length} 外部 / ${r.unresolvedImports.length} 未解析 / 环状态=${cycleLabel}`];
  if (r.edges.length > 0) {
    lines.push('');
    lines.push('边（前 50）：');
    for (const e of r.edges.slice(0, 50)) {
      lines.push(`  ${e.from} → ${e.to} (${e.source}, L${e.line}, ${e.type})`);
    }
    if (r.edges.length > 50) lines.push(`  ... 共 ${r.edges.length} 条边`);
  }
  if (r.cycles.length > 0) {
    lines.push('');
    lines.push('循环依赖：');
    for (const c of r.cycles.slice(0, 10)) {
      lines.push(`  ${c.join(' → ')}`);
    }
    if (r.cycles.length > 10) lines.push(`  ... 共 ${r.cycles.length} 个循环`);
  }
  if (r.unresolvedImports.length > 0) {
    lines.push('');
    lines.push(`未解析相对 import（${r.unresolvedImports.length}，前 20）：`);
    for (const d of r.unresolvedImports.slice(0, 20)) {
      lines.push(`  ${d.from} → ${d.source} (L${d.line}) [目标不存在]`);
    }
    lines.push('  注：这些是本地缺失文件（多为验收脚本引用虚构模块），不是第三方包。');
  }
  if (r.externalDeps.length > 0) {
    lines.push('');
    lines.push(`外部依赖（${r.externalDeps.length}，前 20）：`);
    for (const d of r.externalDeps.slice(0, 20)) {
      lines.push(`  ${d.from} → ${d.source} (L${d.line}, ${d.type})`);
    }
  }
  lines.push('');
  lines.push(r.note);
  return lines.join('\n');
}

/** 格式化调用关系输出 */
function formatCallHierarchy(r) {
  const lines = [`调用关系（${r.symbol}，accuracy=static）：`];
  if (r.definitions?.length) {
    lines.push(`定义（${r.definitions.length}）：`);
    for (const d of r.definitions) lines.push(locLine(d));
  }
  if (r.callers?.length) {
    lines.push(`调用者（${r.callers.length}）：`);
    for (const c of r.callers) {
      lines.push(`  ${c.file}:${c.line}:${c.column}  ${c.confirmed ? 'confirmed' : 'candidate'}`);
    }
  } else {
    lines.push('调用者：无');
  }
  if (r.callees?.length) {
    lines.push(`被调用（${r.callees.length}）：`);
    for (const c of r.callees) {
      lines.push(`  ${c.name} → ${c.file}:${c.line} (${c.kind})${c.via ? ` [via ${c.via}]` : ''}`);
    }
  }
  if (r.unresolved?.length) {
    lines.push(`未解析调用（${r.unresolved.length}）：`);
    for (const u of r.unresolved.slice(0, 20)) {
      lines.push(`  ${u.name} @ L${u.line}`);
    }
  }
  if (r.note) lines.push('', r.note);
  return lines.join('\n');
}

/** 格式化影响面分析输出 */
function formatImpact(r) {
  const target = r.target?.file || r.target?.symbol || 'unknown';
  const lines = [`影响面分析（${target}，accuracy=static）：`];
  if (r.affectedFiles?.length) {
    lines.push(`受影响文件（${r.affectedFiles.length}${r.truncated ? '+' : ''}）：`);
    for (const a of r.affectedFiles) {
      lines.push(`  ${a.file} [${a.confidence}] — ${a.reasons.join('; ')}`);
    }
  } else {
    lines.push('受影响文件（下游）：无');
  }
  if (r.upstreamDeps?.length) {
    lines.push(`上游依赖（修改目标时不受影响，仅供参考，${r.upstreamDeps.length}）：`);
    for (const u of r.upstreamDeps) {
      lines.push(`  ${u.file} — ${u.reasons.join('; ')}`);
    }
  }
  if (r.unresolved?.length) {
    lines.push(`未确定关系（${r.unresolved.length}）：`);
    for (const u of r.unresolved) lines.push(`  ${u.name || u.file || '?'} — ${u.reason}`);
  }
  lines.push('', r.note);
  return lines.join('\n');
}

export function registerCodeIntelTools(registry) {
  registry.register({
    name: 'code_intel',
    description:
      '统一代码智能查询：符号搜索/文件符号/定义定位/跨文件引用/导入关系/语法诊断/依赖图/调用关系/影响面分析。' +
      '用于在不通读源码的情况下理解代码结构与跨文件关系。基于静态词法索引（accuracy=static，非完整语义分析）；' +
      '未配置语言服务器时诊断降级为 node --check。路径为工作区相对路径。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS, description: '查询类型：symbol_search/document_symbols/goto_definition/find_references/imports/diagnostics/dependency_graph/call_hierarchy/impact_analysis/status' },
        query: { type: 'string', description: 'symbol_search 的符号名（子串匹配）' },
        path: { type: 'string', description: '相对工作区的文件路径（document_symbols/goto_definition/imports/diagnostics/impact_analysis）' },
        symbol: { type: 'string', description: 'goto_definition/find_references/call_hierarchy/impact_analysis 的目标符号名' },
        kind: { type: 'string', enum: ['function', 'class', 'method', 'variable'], description: 'symbol_search 的符号类型过滤（可选）' },
        limit: { type: 'integer', description: '结果数量上限，默认 50，最大 200' },
        depth: { type: 'integer', description: '分析深度（call_hierarchy/impact_analysis），默认 2，最大 10' },
      },
      required: ['action'],
    },
    sideEffect: false,
    timeoutMs: 30000,
    handler: codeIntel,
  });
}
