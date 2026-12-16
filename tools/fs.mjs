/**
 * 【做什么】文件系统工具：list_directory / read_file / write_file / edit_file / search_files / read_tool_output。
 * 【为什么存在】要求的最小开发闭环。没有这些，Agent 无法真的改代码。
 * 【如何实现】全部经 workspace.resolve 做边界校验；读取必须支持行范围，禁止默认全文灌入上下文。
 * 【与谁关联】注册进 tools/registry；依赖 runtime/paths 的守卫。
 * 【不可破坏的约定】
 * - 任何路径都必须过 workspace.resolve（Fail-Closed）。
 * - 写入必须报告"新建/覆盖、字节数"，不得出现"声称成功但文件未变"。
 * - 读取必须带行号并支持范围，避免把大文件整块塞进上下文。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ToolOutcome } from '../core/contracts.mjs';
import { estimateText } from '../core/budget.mjs';
import { moveToTrash, listTrash, restoreTrash, getTrashDirName, ensureGitExclude } from '../core/trash.mjs';

const MAX_READ_BYTES = 256 * 1024;   // 单次读取上限
const MAX_LIST_ENTRIES = 200;
const DEFAULT_READ_LINES = 200;
const MAX_SEARCH_RESULTS = 60;

/**
 * 预算感知读取（从源头解决"读了就被裁掉"）。
 *
 * 【问题】旧 readFile 默认返回 200 行（实测约 5,600 tokens）。在 4K 逻辑窗口下，
 * 历史预算只有约 1,170 tokens，于是"读进来的内容必然在下一次请求前被全部裁掉"——
 * 模型看不到内容就无法编辑，只能重读，形成读→裁→读的换页抖动。
 *
 * 【思路】不增加压缩，而是**让读取结果本身就适配当前预算**：按 token 预算自动限制
 * 返回行数，使这段内容真的能留在下一次请求里被模型使用（"小而完整的周转"优于
 * "大而必被扔掉的一次性读取"）。
 *
 * 【边界】
 * - 模型显式给 `max_lines` 时**优先尊重**（用户/模型有明确意图，Harness 不越权改写）。
 * - 绝不静默截断后伪装成完整文件：始终由 footer 明确"共 N 行，已显示 X-Y"。
 * - 预算极小时至少返回 MIN_BUDGET_LINES 行，避免返回空内容让模型完全无法判断。
 */
const MIN_BUDGET_LINES = 4;

/**
 * 文件骨架：在极小预算下用"结构行"代替"连续片段"，提高信息密度。
 *
 * 【为什么】实测 4K：连续返回 4 行（约 150 tokens）只够看到文件开头几行，模型既看不到
 * 缺陷位置也看不到函数边界，只能反复重读。同样 150 tokens 若用来放"函数声明 + throw +
 * 控制流 + BUG 标记"这些结构性行，模型能立刻知道"哪个函数、哪几行可能有问题"，
 * 再按 start_line 精读——这就是"压缩换信息密度"，而不是"少给内容"。
 * 【确定性】纯正则提取，不调模型、不做语义推断。
 * 【诚实】标题明确标注"骨架视图"，绝不把骨架伪装成完整文件内容。
 */
const SKELETON_PATTERNS = [
  { re: /\bBUG\b|\bTODO\b|\bFIXME\b|\bXXX\b/, priority: 0 },
  { re: /\bthrow\b/, priority: 0 },
  { re: /^\s*(export\s+)?(async\s+)?function\s+\w+/, priority: 1 },
  { re: /^\s*(export\s+)?class\s+\w+/, priority: 1 },
 // 【必须收紧】只认"函数式赋值"，否则 `const total = 0;` 这类普通赋值会把骨架塞满无信息行。
  { re: /^\s*(export\s+)?const\s+\w+\s*=\s*(async\s+)?(\([^)]*\)\s*=>|function\b)/, priority: 1 },
  { re: /^\s*import\s+/, priority: 2 },
  { re: /^\s*export\s*\{/, priority: 2 },
  { re: /^\s*(if|else\s+if|for|while|switch)\s*\(/, priority: 2 },
  { re: /\breturn\b/, priority: 2 },
];

function buildSkeleton(all, maxLines) {
  const hits = [];
  for (let i = 0; i < all.length; i++) {
    const line = all[i];
    if (!line.trim()) continue;
    for (const p of SKELETON_PATTERNS) {
      if (p.re.test(line)) {
        hits.push({ i, priority: p.priority });
        break;
      }
    }
  }
  // 优先级（BUG/throw 最前）+ 行号顺序，保留前 maxLines 条
  hits.sort((a, b) => a.priority - b.priority || a.i - b.i);
  const picked = hits.slice(0, maxLines).sort((a, b) => a.i - b.i);
  return picked.map(({ i }) => `${String(i + 1).padStart(5)}│ ${all[i]}`);
}

/** 按 token 预算估算可连续返回的行数（预留表头/尾注开销） */
function linesFittingBudget(all, start, budgetTokens) {
  const reserveForFrame = 60; // 表头（路径+范围）与尾注（共 N 行/继续读）的估算开销
  const avail = Math.max(0, budgetTokens - reserveForFrame);
  let used = 0;
  let count = 0;
  for (let i = start - 1; i < all.length; i++) {
    const t = estimateText(all[i]).tokens + 1; // +1 近似换行与行号开销
    if (used + t > avail) break;
    used += t;
    count += 1;
  }
  return Math.max(MIN_BUDGET_LINES, count);
}

/** 带范围的文件读取 */
export function readFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  if (!fs.existsSync(target)) {
    return { outcome: ToolOutcome.FAILED, error: 'FILE_NOT_FOUND', content: `文件不存在：${ctx.workspace.relative(target)}` };
  }
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    return { outcome: ToolOutcome.FAILED, error: 'NOT_A_FILE', content: `这是目录，请用 list_directory：${ctx.workspace.relative(target)}` };
  }
  if (stat.size > MAX_READ_BYTES) {
    return {
      outcome: ToolOutcome.FAILED,
      error: 'FILE_TOO_LARGE',
      content: `文件过大（${stat.size}B > ${MAX_READ_BYTES}B），请用 start_line/max_lines 分段读取。`,
    };
  }

  const raw = fs.readFileSync(target, 'utf8');
  const all = raw.split('\n');
  const start = Math.max(1, Number.isInteger(args.start_line) ? args.start_line : 1);
  const relPath0 = ctx.workspace.relative(target);

 // 引用摘要模式（真实读过、只不展开内容）
 // 【为什么】一批读 7 个文件时预算只够"完整展开"1~2 个。把其余文件的**全文塞成碎片**既读不懂
 // 也占预算；直接返回"未执行"又会诱导模型重发同一批（实测新循环）。折中是：文件真实读取，
 // 但只回一行"路径+行数+字节"，并说明如何展开。模型知道"文件存在、多大"，需要时按 start_line 精确进入。
 // 【不伪造】这不是"未执行"，而是"已读取、内容因预算未展开"，与 NOT_STARTED 语义完全不同。
 // 【不越权】模型显式给了 start_line/max_lines 时一律按显式意图读取，不降级为引用。
  if (ctx.referenceOnly === true && !Number.isInteger(args.start_line) && !Number.isInteger(args.max_lines)) {
 // 【极简文案】实测 4K：6 条引用若各带一句"如何展开"的说明（约 40 tokens/条），
 // 合计就吃掉 240 tokens，使"1 个完整文件 + 引用"仍超预算。只留"路径+行数"，
 // 展开方法由换出清单统一说一次，把每条压到约 15 tokens。
    return { content: `${relPath0} [${all.length}行,未展开]` };
  }

 // 模型显式指定 max_lines → 尊重；否则若上下文有预算信息 → 按预算决定视图；
 // 都没有 → 退回旧默认 200 行（大窗口/无预算信息时行为与旧版一致）。
  const explicit = Number.isInteger(args.max_lines);
  const budgetTokens = Number.isInteger(ctx.tokenBudget) && ctx.tokenBudget > 0 ? ctx.tokenBudget : 0;

 // 【骨架视图判定】只在"这个文件的全文确实装不进本次预算"时才启用骨架。
 // 【为什么不用固定阈值】 实测：固定阈值会让 8K 也走骨架，导致模型看到
 // 结构却读不到实现，反而多跑几轮（8K 从 5-6 步退化到 10 步/40.6K）。正确判据是
 // "文件全文 token > 本次预算"——够读全文就给全文（最快），只有真装不下才降级为结构行。
  const fileTokens = estimateText(raw).tokens;
  const SKELETON_MIN_LINES = 24;
  const useSkeleton = !explicit && budgetTokens > 0
    && fileTokens > budgetTokens * 1.1
    && all.length > SKELETON_MIN_LINES;

  let maxLines;
  let budgetLimited = false;
  if (explicit) {
    maxLines = Math.min(args.max_lines, 1000);
  } else if (budgetTokens > 0) {
 // 【关键】先把"整个文件装不进预算"作为限行前提：
 // 若全文 token ≤ 预算，就**给全文**——碎片化（能装下却只给 30/34 行）会让模型看不到文件末尾，
 // 只能重读，反而把 8K 从 5-6 步退化到 23-28 步（ 实测教训）。
    if (fileTokens <= budgetTokens * 1.1 && start === 1) {
      maxLines = all.length;
    } else {
      maxLines = Math.min(linesFittingBudget(all, start, budgetTokens), 1000);
      budgetLimited = maxLines < DEFAULT_READ_LINES;
    }
  } else {
    maxLines = DEFAULT_READ_LINES;
  }

  const batchN = Number.isInteger(ctx.batchSize) && ctx.batchSize > 0 ? ctx.batchSize : 1;
  const relPath = ctx.workspace.relative(target);

  if (useSkeleton) {
    // 骨架最多取 6 行结构行。
    // 【为什么只 6 行且不给长提示】实测：表头+长提示合计 72 tokens，比 6 行内容还贵；
    // 7 个文件同时读时这些重复说明就是"负信息密度"。故把说明压进表头（"[骨架,非全文]"），
    // 提示统一由换出清单说一次，单条结果只承载结构行本身。
    const skel = buildSkeleton(all, 5);
    if (skel.length > 0) {
      return {
        content: `${relPath} [骨架,非全文 ${all.length}行/${stat.size}B;用start_line精读]\n${skel.join('\n')}`,
      };
    }
    // 没有识别到结构行（如纯数据文件）→ 退回连续片段
  }

  const slice = all.slice(start - 1, start - 1 + maxLines);
  const end = start - 1 + slice.length;
  const numbered = slice
    .map((line, i) => `${String(start + i).padStart(5)}│ ${line}`)
    .join('\n');

 // 尾注：始终如实说明总行数与已显示范围（禁止把截断伪装成完整）。
 // 【受限时用紧凑写法】预算紧张时省略"或指定 max_lines"等冗余字，把固定开销降到最低。
  const footer = end < all.length
    ? (budgetLimited
        ? `\n…共${all.length}行,已显示${start}-${end},续读start_line=${end + 1}`
        : `\n…（共 ${all.length} 行，已显示 ${start}-${end}；继续读请用 start_line=${end + 1}${explicit ? '' : ' 或指定 max_lines'}）`)
    : `\n（文件结束，共 ${all.length} 行）`;

 // 容错提示：当因预算被动缩短时，明确告诉模型"为什么少"以及"该怎么办"。
 // 低精度/小窗口模型不具备稳定推断能力，Harness 必须把边界显式说清，而不是让模型困惑重试。
 // 【必须极短】实测：6 行结果里若提示占 120 tokens（40%），7 个文件合计就会超 4K 预算。
 // 辅助信息不得挤占主体内容——只保留"原因+建议"两个要点。
  const budgetNote = budgetLimited
    ? `\n⚠预算紧(${batchN}调用×~${budgetTokens}tok),仅${slice.length}行;建议单文件读取或search_files定位`
    : '';

  return { content: `${relPath}  [${start}-${end}/${all.length}]\n${numbered}${footer}${budgetNote}` };
}

/** 目录列表 */
export function listDirectory(args, ctx) {
  const target = ctx.workspace.resolve(args.path ?? '.');
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) {
    return { outcome: ToolOutcome.FAILED, error: 'NOT_A_DIRECTORY', content: `不是目录：${ctx.workspace.relative(target)}` };
  }
  const entries = fs.readdirSync(target, { withFileTypes: true })
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, MAX_LIST_ENTRIES);

  const lines = entries.map((e) => {
    if (e.isDirectory()) return `d  ${e.name}/`;
    try {
      const s = fs.statSync(path.join(target, e.name));
      return `f  ${e.name}  (${s.size}B)`;
    } catch {
      return `f  ${e.name}`;
    }
  });
  const more = fs.readdirSync(target).length > MAX_LIST_ENTRIES ? `\n…（条目超过 ${MAX_LIST_ENTRIES}，已截断）` : '';
  return { content: `${ctx.workspace.relative(target)}/\n${lines.join('\n')}${more}` };
}

/**
 * 计算文件内容的 SHA-256 前 16 位 hex（用于版本保护条件修改）。
 * 【为什么】mtime/文件大小不能代替真实内容校验——原子替换、某些文件系统
 * 不更新 mtime、大小相同但内容不同都会导致误判。SHA-256 是内容级证据。
 * 【性能】小文件（≤8MB）直接读 Buffer 计算；大文件走流式（复用 trash.mjs 思路）。
 */
function sha256Short16(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

/** 写入（覆盖或新建） */
export function writeFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  const existed = fs.existsSync(target);
  // 产物变化必须由执行层给出客观事实，不能让上层从目录扫描或文本推测。
  // 覆盖前读取原文用于比较：写入相同内容（幂等、假修复）时 contentChanged=false。
  let prev = null;
  let before = 0;
  if (existed) {
    try {
      prev = fs.readFileSync(target, 'utf8');
      before = Buffer.byteLength(prev, 'utf8');
    } catch { prev = null; before = fs.statSync(target).size; }
  }

  // P03: 版本保护——expectedHash 不匹配时拒绝写入
  if (existed && typeof args.expectedHash === 'string' && args.expectedHash.length >= 16) {
    const prevBuf = fs.readFileSync(target);
    const actualHash = sha256Short16(prevBuf);
    if (actualHash !== args.expectedHash.toLowerCase()) {
      return {
        outcome: ToolOutcome.FAILED,
        error: 'CONTENT_HASH_MISMATCH',
        content: `拒绝写入 ${ctx.workspace.relative(target)}：文件内容已变化（期望 ${args.expectedHash.slice(0, 8)}…，实际 ${actualHash}）。请重新读取文件后再修改。`,
        __artifact: { path: ctx.workspace.relative(target), existed: true, contentChanged: false, resultCode: 'hash_mismatch' },
      };
    }
  }

  const content = String(args.content ?? '');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  const after = fs.statSync(target).size;
  // 大文件（>8MB）不做全量文本比对，退化为大小差异判断，避免一次性占用过多内存。
  const bigFile = prev !== null && prev.length > 8 * 1024 * 1024;
  const contentChanged = !existed
    || (bigFile ? before !== after : prev !== content);
  const rel = ctx.workspace.relative(target);
  return {
    content: `已写入 ${rel}\n状态：${existed ? '覆盖' : '新建'}  ${before}B → ${after}B`,
    __artifact: { path: rel, existed, bytesBefore: before, bytesAfter: after, contentChanged, resultCode: contentChanged ? 'ok' : 'no_change' },
  };
}

/**
 * 精确替换（WO-112 P02-P04：三态语义 + 锚点定位 + 版本保护 + 多位置编辑 + 编码保留）。
 *
 * 【行为契约（单 edit）】
 * - find 匹配 0 次 → 不修改文件，返回 resultCode='not_found'
 * - find 匹配 1 次 → 执行替换，返回 resultCode='ok'
 * - find 匹配 >1 次且 all !== true → 拒绝修改，返回 resultCode='ambiguous'
 * - find 匹配 >1 次且 all === true → 全部替换，返回 resultCode='replaced_all'
 *
 * 【多位置编辑（P04）】
 * - 传入 edits 数组（每项含 find/replace/all/context_before/context_after/line_range）
 * - 先验证所有 edit 的匹配（全部必须在原始文件上各自唯一匹配或 all=true）
 * - 检查所有替换区间无重叠
 * - 全部通过 → 一次性写入；任一失败 → 不写入任何修改
 * - 返回每个 edit 的独立结果 + 汇总
 *
 * 【版本保护（P03）】expectedHash 不匹配时拒绝修改。
 * 【编码保留】检测 BOM，保留 CRLF/LF 行尾。
 */
export function editFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  if (!fs.existsSync(target)) {
    return { outcome: ToolOutcome.FAILED, error: 'FILE_NOT_FOUND', content: `文件不存在：${ctx.workspace.relative(target)}` };
  }

  const buf = fs.readFileSync(target);

  // P03: 版本保护
  if (typeof args.expectedHash === 'string' && args.expectedHash.length >= 16) {
    const actualHash = sha256Short16(buf);
    if (actualHash !== args.expectedHash.toLowerCase()) {
      return {
        outcome: ToolOutcome.FAILED,
        error: 'CONTENT_HASH_MISMATCH',
        content: `拒绝修改 ${ctx.workspace.relative(target)}：文件内容已变化（期望 ${args.expectedHash.slice(0, 8)}…，实际 ${actualHash}）。请重新读取文件后再修改。`,
        __artifact: { path: ctx.workspace.relative(target), existed: true, contentChanged: false, resultCode: 'hash_mismatch' },
      };
    }
  }

  const hasBOM = buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
  const original = hasBOM ? buf.slice(3).toString('utf8') : buf.toString('utf8');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const rel = ctx.workspace.relative(target);
  const beforeBytes = buf.length;
  const lines = original.split(eol);

  // ── 构建 edit 列表（统一单 edit 和多 edit 两条路径） ──
  let editList;
  if (Array.isArray(args.edits) && args.edits.length > 0) {
    editList = args.edits.map((e) => ({
      find: String(e.find ?? ''),
      replace: String(e.replace ?? ''),
      all: e.all === true,
      context_before: typeof e.context_before === 'string' ? e.context_before : null,
      context_after: typeof e.context_after === 'string' ? e.context_after : null,
      line_range: Array.isArray(e.line_range) && e.line_range.length === 2 ? e.line_range : null,
    }));
  } else {
    if (!String(args.find ?? '')) return { outcome: ToolOutcome.FAILED, error: 'INVALID_ARGS', content: '参数错误：find 不能为空。' };
    editList = [{
      find: String(args.find ?? ''),
      replace: String(args.replace ?? ''),
      all: args.all === true,
      context_before: typeof args.context_before === 'string' ? args.context_before : null,
      context_after: typeof args.context_after === 'string' ? args.context_after : null,
      line_range: Array.isArray(args.line_range) && args.line_range.length === 2 ? args.line_range : null,
    }];
  }

  // ── 辅助：在原始 lines 上查找一个 edit 的所有匹配 ──
  function findMatches(edit, baseLines) {
    const matches = [];
    let searchStart = 0, searchEnd = baseLines.length;
    if (edit.line_range) {
      searchStart = Math.max(0, Number(edit.line_range[0]) - 1);
      searchEnd = Math.min(baseLines.length, Number(edit.line_range[1]));
    }
    const findLines = edit.find.split(eol);
    const findLen = findLines.length;
    if (findLen === 1) {
      for (let i = searchStart; i < searchEnd; i++) {
        if (baseLines[i].includes(edit.find)) matches.push({ line: i + 1, startLine: i + 1, endLine: i + 1, partial: true });
      }
    } else {
      for (let i = searchStart; i <= searchEnd - findLen; i++) {
        let ok = true;
        for (let j = 0; j < findLen; j++) {
          if (baseLines[i + j] !== findLines[j]) { ok = false; break; }
        }
        if (ok) matches.push({ line: i + 1, startLine: i + 1, endLine: i + findLen });
      }
    }
    // 锚点消歧
    if (matches.length > 1 && (edit.context_before || edit.context_after)) {
      const filtered = matches.filter((m) => {
        if (edit.context_before) {
          const s = Math.max(0, m.line - 4);
          const above = baseLines.slice(s, m.line - 1).join(eol);
          if (!above.includes(edit.context_before)) return false;
        }
        if (edit.context_after) {
          const s = m.line;
          const below = baseLines.slice(s, Math.min(baseLines.length, m.line + 3)).join(eol);
          if (!below.includes(edit.context_after)) return false;
        }
        return true;
      });
      if (filtered.length > 0) return filtered;
    }
    return matches;
  }

  // ── 阶段 1：验证所有 edit ──
  const editResults = [];
  let allValid = true;
  const allTargetSpans = []; // 用于重叠检查

  for (let ei = 0; ei < editList.length; ei++) {
    const edit = editList[ei];
    if (!edit.find) {
      editResults.push({ index: ei, resultCode: 'invalid', matchCount: 0, reason: 'find 为空' });
      allValid = false;
      continue;
    }
    const matches = findMatches(edit, lines);
    const mc = matches.length;
    if (mc === 0) {
      editResults.push({ index: ei, resultCode: 'not_found', matchCount: 0 });
      allValid = false;
      continue;
    }
    if (mc > 1 && !edit.all) {
      editResults.push({ index: ei, resultCode: 'ambiguous', matchCount: mc });
      allValid = false;
      continue;
    }
    editResults.push({ index: ei, resultCode: edit.all && mc > 1 ? 'replaced_all' : 'ok', matchCount: mc, targets: matches });
    // 记录目标区间（1-based 行范围）用于重叠检查
    const targets = edit.all ? matches : [matches[0]];
    for (const t of targets) {
      allTargetSpans.push({ editIndex: ei, startLine: t.startLine, endLine: t.endLine });
    }
  }

  // ── 阶段 2：重叠检查 ──
  // 按 startLine 排序，检查相邻区间是否重叠
  allTargetSpans.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  for (let i = 1; i < allTargetSpans.length; i++) {
    if (allTargetSpans[i].startLine <= allTargetSpans[i - 1].endLine) {
      const prev = allTargetSpans[i - 1];
      const cur = allTargetSpans[i];
      editResults.push({ index: -1, resultCode: 'overlap', reason: `edit #${prev.editIndex} (L${prev.startLine}-${prev.endLine}) 与 edit #${cur.editIndex} (L${cur.startLine}-${cur.endLine}) 重叠` });
      allValid = false;
      break;
    }
  }

  // 任一 edit 失败 → 不写入
  if (!allValid) {
    const failed = editResults.filter((r) => r.resultCode !== 'ok' && r.resultCode !== 'replaced_all');
    // 单 edit 时保持旧格式兼容性
    if (editList.length === 1) {
      const f = failed[0];
      if (f.resultCode === 'not_found') {
        return {
          content: `未找到匹配内容，文件未修改：${rel}\nresultCode=not_found（匹配 0 处）`,
          __artifact: { path: rel, existed: true, bytesBefore: beforeBytes, bytesAfter: beforeBytes, contentChanged: false, replacedCount: 0, resultCode: 'not_found', matchCount: 0 },
        };
      }
      if (f.resultCode === 'ambiguous') {
        return {
          content: `匹配到 ${f.matchCount} 处，拒绝修改（默认仅允许唯一匹配）：${rel}\nresultCode=ambiguous\n提示：可添加 context_before/context_after 或 line_range 消歧，或设 all=true 替换全部。`,
          __artifact: { path: rel, existed: true, bytesBefore: beforeBytes, bytesAfter: beforeBytes, contentChanged: false, replacedCount: 0, resultCode: 'ambiguous', matchCount: f.matchCount },
        };
      }
    }
    return {
      content: `多位置编辑失败（未写入任何修改）：${rel}\n` + failed.map((f) => `  edit #${f.index}: ${f.resultCode}${f.reason ? ' — ' + f.reason : ''}${f.matchCount !== undefined ? ` (匹配${f.matchCount}处)` : ''}`).join('\n'),
      __artifact: { path: rel, existed: true, bytesBefore: beforeBytes, bytesAfter: beforeBytes, contentChanged: false, replacedCount: 0, resultCode: 'rejected', edits: editResults },
    };
  }

  // ── 阶段 3：执行替换 ──
  // 【R1 P06】跨行感知替换：
  // 当 find 或 replace 包含 eol 时，行级 split/join 会丢失 eol 边界语义
  // （如 'remove this\n' → findLines=['remove this',''] → 多行匹配扩展到下一行
  //  → replace='' → replaceLines=[''] → splice 插入空行 → 残留空行）。
  // 修复：跨行 edit 直接在原始文本上做字符串替换（保留 eol 语义），
  // 单行 edit 仍走行级逻辑（性能 + 锚点消歧）。
  // totalReplaced 统一计数两种路径的替换次数。
  let next = original;
  let totalReplaced = 0;

  // 分类：跨行 vs 单行
  const crossLineEdits = [];
  const singleLineEdits = [];
  for (const edit of editList) {
    if (edit.find.includes(eol) || edit.replace.includes(eol)) {
      crossLineEdits.push(edit);
    } else {
      singleLineEdits.push(edit);
    }
  }

  // 先处理跨行 edit（在原始文本上，从后往前按出现位置）
  if (crossLineEdits.length > 0) {
    const positioned = crossLineEdits.map((edit) => {
      if (edit.all) {
        const positions = [];
        let idx = 0;
        while ((idx = next.indexOf(edit.find, idx)) !== -1) {
          positions.push(idx);
          idx += edit.find.length;
        }
        return { edit, positions };
      }
      const idx = next.indexOf(edit.find);
      return { edit, positions: idx >= 0 ? [idx] : [] };
    });
    positioned.sort((a, b) => b.positions[0] - a.positions[0]);
    for (const { edit, positions } of positioned) {
      if (edit.all) {
        const count = positions.length;
        next = next.split(edit.find).join(edit.replace);
        totalReplaced += count;
      } else if (positions.length > 0) {
        next = next.substring(0, positions[0]) + edit.replace + next.substring(positions[0] + edit.find.length);
        totalReplaced += 1;
      }
    }
  }

  // 再处理单行 edit（在已处理跨行的文本上，按行逻辑）
  if (singleLineEdits.length > 0) {
    const curLines = next.split(eol);
    const allReplacements = [];
    for (const edit of singleLineEdits) {
      const matches = findMatches(edit, curLines);
      if (matches.length === 0) continue;
      const targets = edit.all ? matches : [matches[0]];
      for (const t of targets) {
        allReplacements.push({ startLine: t.startLine, endLine: t.endLine, replaceText: edit.replace, partial: t.partial, findText: edit.find });
      }
    }
    allReplacements.sort((a, b) => b.startLine - a.startLine);
    for (const r of allReplacements) {
      if (r.partial) {
        curLines[r.startLine - 1] = curLines[r.startLine - 1].replace(r.findText, r.replaceText);
      } else {
        const replaceLines = r.replaceText.split(eol);
        curLines.splice(r.startLine - 1, r.endLine - r.startLine + 1, ...replaceLines);
      }
    }
    totalReplaced += allReplacements.length;
    next = curLines.join(eol);
  }
  const outBuf = Buffer.concat([
    hasBOM ? Buffer.from([0xEF, 0xBB, 0xBF]) : Buffer.alloc(0),
    Buffer.from(next, 'utf8'),
  ]);
  fs.writeFileSync(target, outBuf);
  const afterBytes = outBuf.length;

  // 汇总结果
  const summary = editList.length > 1
    ? editResults.map((r) => `  edit #${r.index}: ${r.resultCode} (匹配${r.matchCount}处)`).join('\n')
    : '';

  return {
    content: `已修改 ${rel}\n替换 ${totalReplaced} 处  ${beforeBytes}B → ${afterBytes}B${summary ? '\n' + summary : ''}`,
    __artifact: {
      path: rel, existed: true,
      bytesBefore: beforeBytes, bytesAfter: afterBytes,
      contentChanged: next !== original,
      replacedCount: totalReplaced,
      resultCode: totalReplaced > 1 ? 'multi' : 'ok',
      matchCount: totalReplaced,
      edits: editList.length > 1 ? editResults : undefined,
    },
  };
}

/**
 * 多文件批量编辑（WO-112 P05：预检→执行两阶段）。
 *
 * 【行为契约】
 * - 第一阶段（预检）：对每个文件逐一校验路径/存在性/原文匹配/版本摘要。
 *   任何文件预检失败 → 不开始写入，返回每个文件的预检结果。
 * - 第二阶段（执行）：按顺序写入。每个文件写入前再次校验内容摘要（防止预检与执行之间被修改）。
 *   某文件写入失败 → 停止后续写入，返回已修改/未修改/恢复状态。
 * - 不实现跨文件事务：已写入的文件不会自动回滚（如实报告）。
 *
 * 【参数】
 * - files: 数组，每项 { path, edits: [{find, replace, all, ...}] }
 *   或 { path, find, replace, all, ... }（单 edit 简写）
 *   可选 expectedHash 做版本保护
 */
export function batchEdit(args, ctx) {
  const files = Array.isArray(args.files) ? args.files : null;
  if (!files || files.length === 0) {
    return { outcome: ToolOutcome.FAILED, error: 'INVALID_ARGS', content: '参数错误：files 数组不能为空。' };
  }

  const results = [];
  let precheckFailed = false;

  // ── 阶段 1：预检 ──
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const rel = f.path;
    let target;
    try { target = ctx.workspace.resolve(rel); }
    catch (e) {
      results.push({ path: rel, status: 'path_denied', error: e.message });
      precheckFailed = true;
      continue;
    }
    if (!fs.existsSync(target)) {
      results.push({ path: rel, status: 'not_found' });
      precheckFailed = true;
      continue;
    }

    // 版本保护
    const buf = fs.readFileSync(target);
    if (typeof f.expectedHash === 'string' && f.expectedHash.length >= 16) {
      const actualHash = sha256Short16(buf);
      if (actualHash !== f.expectedHash.toLowerCase()) {
        results.push({ path: rel, status: 'hash_mismatch', expected: f.expectedHash.slice(0, 8), actual: actualHash });
        precheckFailed = true;
        continue;
      }
    }

    // 验证所有 edit 的匹配
    const original = buf.toString('utf8');
    const eol = original.includes('\r\n') ? '\r\n' : '\n';
    const lines = original.split(eol);
    const edits = Array.isArray(f.edits) ? f.edits : [{ find: f.find, replace: f.replace, all: f.all, context_before: f.context_before, context_after: f.context_after, line_range: f.line_range }];

    let editOk = true;
    const editDetails = [];
    for (const edit of edits) {
      if (!edit.find) { editDetails.push({ resultCode: 'invalid' }); editOk = false; continue; }
      const findLines = edit.find.split(eol);
      const matches = [];
      let sStart = 0, sEnd = lines.length;
      if (Array.isArray(edit.line_range) && edit.line_range.length === 2) {
        sStart = Math.max(0, Number(edit.line_range[0]) - 1);
        sEnd = Math.min(lines.length, Number(edit.line_range[1]));
      }
      if (findLines.length === 1) {
        for (let li = sStart; li < sEnd; li++) if (lines[li].includes(edit.find)) matches.push(li + 1);
      } else {
        for (let li = sStart; li <= sEnd - findLines.length; li++) {
          let ok = true;
          for (let j = 0; j < findLines.length; j++) if (lines[li + j] !== findLines[j]) { ok = false; break; }
          if (ok) matches.push(li + 1);
        }
      }
      // 锚点消歧
      if (matches.length > 1 && (edit.context_before || edit.context_after)) {
        const filtered = matches.filter((ln) => {
          if (edit.context_before) {
            const s = Math.max(0, ln - 4);
            if (!lines.slice(s, ln - 1).join(eol).includes(edit.context_before)) return false;
          }
          if (edit.context_after) {
            const s = ln;
            if (!lines.slice(s, Math.min(lines.length, ln + 3)).join(eol).includes(edit.context_after)) return false;
          }
          return true;
        });
        if (filtered.length > 0) matches.length = 0; filtered.forEach((v) => matches.push(v));
      }
      const mc = matches.length;
      if (mc === 0) { editDetails.push({ resultCode: 'not_found', matchCount: 0 }); editOk = false; }
      else if (mc > 1 && edit.all !== true) { editDetails.push({ resultCode: 'ambiguous', matchCount: mc }); editOk = false; }
      else editDetails.push({ resultCode: 'ok', matchCount: mc });
    }
    if (!editOk) {
      results.push({ path: rel, status: 'edit_failed', edits: editDetails });
      precheckFailed = true;
    } else {
      results.push({ path: rel, status: 'ready', edits: editDetails });
    }
  }

  // 预检有失败 → 不写入
  if (precheckFailed) {
    const failed = results.filter((r) => r.status !== 'ready');
    return {
      content: `批量编辑预检失败（未写入任何文件）：\n` + failed.map((r) => `  ${r.path}: ${r.status}${r.error ? ' — ' + r.error : ''}`).join('\n'),
      __artifact: { contentChanged: false, resultCode: 'precheck_failed', files: results },
    };
  }

  // ── 阶段 2：执行 ──
  const modified = [];
  const failed = [];
  for (const r of results) {
    const target = ctx.workspace.resolve(r.path);
    // 执行前再次校验（防止预检与执行之间被修改）
    const buf = fs.readFileSync(target);
    const f = files.find((x) => x.path === r.path);
    if (typeof f?.expectedHash === 'string' && f.expectedHash.length >= 16) {
      const actualHash = sha256Short16(buf);
      if (actualHash !== f.expectedHash.toLowerCase()) {
        failed.push({ path: r.path, status: 'hash_mismatch_during_exec' });
        continue;
      }
    }

    const hasBOM = buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
    const original = hasBOM ? buf.slice(3).toString('utf8') : buf.toString('utf8');
    const eol = original.includes('\r\n') ? '\r\n' : '\n';
    const edits = Array.isArray(f.edits) ? f.edits : [{ find: f.find, replace: f.replace, all: f.all, context_before: f.context_before, context_after: f.context_after, line_range: f.line_range }];

    // 【R1 P06】跨行感知：find 或 replace 包含 eol 时，用直接字符串操作（与 edit_file 一致），
    // 否则走行级 splice 逻辑。
    const crossLineEdits = [];
    const singleLineEdits = [];
    for (const edit of edits) {
      if (edit.find && edit.find.includes(eol)) crossLineEdits.push(edit);
      else if (edit.replace && edit.replace.includes(eol) && !edit.find.includes(eol)) crossLineEdits.push(edit);
      else singleLineEdits.push(edit);
    }

    let nextText = original;
    let totalReplaced = 0;

    // ── 跨行编辑：直接字符串替换（从后往前定位） ──
    if (crossLineEdits.length > 0) {
      const positions = [];
      for (const edit of crossLineEdits) {
        let idx = -1;
        if (edit.all === true) {
          // all=true：替换所有出现
          let pos = 0;
          while ((pos = nextText.indexOf(edit.find, pos)) !== -1) {
            positions.push({ start: pos, end: pos + edit.find.length, replaceText: edit.replace });
            pos += edit.find.length;
          }
        } else {
          idx = nextText.indexOf(edit.find);
          if (idx !== -1) positions.push({ start: idx, end: idx + edit.find.length, replaceText: edit.replace });
        }
      }
      positions.sort((a, b) => b.start - a.start);
      for (const p of positions) {
        nextText = nextText.slice(0, p.start) + p.replaceText + nextText.slice(p.end);
        totalReplaced++;
      }
    }

    // ── 单行编辑：行级 splice ──
    if (singleLineEdits.length > 0) {
      const lines = nextText.split(eol);
      const replacements = [];
      for (const edit of singleLineEdits) {
        const findLines = edit.find.split(eol);
        let sStart = 0, sEnd = lines.length;
        if (Array.isArray(edit.line_range) && edit.line_range.length === 2) {
          sStart = Math.max(0, Number(edit.line_range[0]) - 1);
          sEnd = Math.min(lines.length, Number(edit.line_range[1]));
        }
        const foundLines = [];
        if (findLines.length === 1) {
          for (let li = sStart; li < sEnd; li++) if (lines[li].includes(edit.find)) foundLines.push(li + 1);
        } else {
          for (let li = sStart; li <= sEnd - findLines.length; li++) {
            let ok = true;
            for (let j = 0; j < findLines.length; j++) if (lines[li + j] !== findLines[j]) { ok = false; break; }
            if (ok) foundLines.push(li + 1);
          }
        }
        if (foundLines.length > 1 && (edit.context_before || edit.context_after)) {
          const filtered = foundLines.filter((ln) => {
            if (edit.context_before) {
              const s = Math.max(0, ln - 4);
              if (!lines.slice(s, ln - 1).join(eol).includes(edit.context_before)) return false;
            }
            if (edit.context_after) {
              const s = ln;
              if (!lines.slice(s, Math.min(lines.length, ln + 3)).join(eol).includes(edit.context_after)) return false;
            }
            return true;
          });
          if (filtered.length > 0) foundLines.length = 0; filtered.forEach((v) => foundLines.push(v));
        }
        const targets = edit.all === true ? foundLines : foundLines.slice(0, 1);
        for (const t of targets) {
          replacements.push({ startLine: t, endLine: t + findLines.length - 1, replaceText: edit.replace });
          totalReplaced++;
        }
      }
      replacements.sort((a, b) => b.startLine - a.startLine);
      for (const rp of replacements) {
        const repLines = rp.replaceText.split(eol);
        lines.splice(rp.startLine - 1, rp.endLine - rp.startLine + 1, ...repLines);
      }
      nextText = lines.join(eol);
    }

    if (totalReplaced === 0) {
      failed.push({ path: r.path, status: 'no_edit_applied' });
      continue;
    }
    const outBuf = Buffer.concat([
      hasBOM ? Buffer.from([0xEF, 0xBB, 0xBF]) : Buffer.alloc(0),
      Buffer.from(nextText, 'utf8'),
    ]);
    fs.writeFileSync(target, outBuf);
    modified.push({ path: r.path, bytesBefore: buf.length, bytesAfter: outBuf.length });
  }

  const allOk = failed.length === 0;
  return {
    content: `批量编辑${allOk ? '完成' : '部分失败'}：${modified.length}/${files.length} 文件已修改` +
      (failed.length > 0 ? `\n失败：\n` + failed.map((f) => `  ${f.path}: ${f.status}`).join('\n') : ''),
    __artifact: {
      contentChanged: modified.length > 0,
      resultCode: allOk ? 'batch_ok' : 'batch_partial',
      modified, failed,
      totalFiles: files.length,
    },
  };
}

/** 文本搜索（跳过二进制与大目录） */
export function searchFiles(args, ctx) {
  const root = ctx.workspace.resolve(args.path ?? '.');
  const query = String(args.query ?? '');
  if (!query) return { outcome: ToolOutcome.FAILED, error: 'INVALID_ARGS', content: '参数错误：query 不能为空。' };

  let re;
  try { re = new RegExp(query, 'i'); }
  catch { re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }

  const results = [];
  const skipDirs = new Set(['.git', 'node_modules', '.feather', 'tmp', getTrashDirName()]);

  const walk = (dir) => {
    if (results.length >= MAX_SEARCH_RESULTS) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (results.length >= MAX_SEARCH_RESULTS) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDirs.has(e.name)) continue;
        walk(full);
      } else if (e.isFile()) {
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        if (st.size > MAX_READ_BYTES) continue;
        let text;
        try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
        if (text.includes('\u0000')) continue; // 跳过二进制
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i])) {
            results.push(`${ctx.workspace.relative(full)}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
            if (results.length >= MAX_SEARCH_RESULTS) return;
          }
        }
      }
    }
  };
  walk(root);

  if (!results.length) return { content: `未找到匹配：${query}` };
  return { content: `匹配 ${results.length} 处${results.length >= MAX_SEARCH_RESULTS ? '（已截断）' : ''}：\n${results.join('\n')}` };
}

/** 回读被截断的工具完整输出（只允许读 artifacts 目录内） */
/**
 * 历史工具结果精确召回（按调用ID从事件日志读**原始输出**）。
 *
 * 【解决什么真实缺口】此前"召回"只有两条路：①artifact（仅覆盖 >8000 字符的大输出）；
 * ②重新 read_file 该路径——但那得到的是**当前**文件内容，文件一旦被改过，
 * 历史读取结果就永久丢失了。这就把"恢复历史证据"降级成了"读现在的文件"，两者语义完全不同。
 *
 * 【为什么这能成立】会话事件日志（data/sessions/<id>/events.jsonl）本来就逐条持久化
 * 每一条 tool 结果消息（含完整 content）。因此**不需要新存储、不需要新索引**，
 * 只要按 tool_call_id 倒序扫描找到那条 message 事件即可还原当时的原始输出。
 *
 * 【明确语义】返回内容首行标注"[历史工具结果 · 非当前文件/当前状态]"，
 * 让模型能区分"历史版本"与"当前真实状态"（/-H）。
 *
 * 【安全边界】①只读本会话的事件日志（路径由 ctx.sessionDir 提供，不接受任意路径）；
 * ②只读 message 事件里的 tool 结果，不返回 assistant 推理或其它会话数据；
 * ③**绝不重新执行任何命令**（这是纯文件读取，副作用为零）。
 *
 * 【分段】支持 offset/limit，默认返回前 4000 字符，避免一次灌满上下文。
 */
function readHistoricalToolResult(args, ctx) {
  const dir = ctx.sessionDir;
  if (!dir) return { content: '当前环境未提供会话目录，无法按调用ID召回历史结果；请改用 read_file 读取当前文件。' };
  const file = path.join(dir, 'events.jsonl');
  if (!fs.existsSync(file)) return { content: '本会话事件日志不存在，无法召回历史结果。' };

  const wantId = String(args.call_id).trim();
  if (!wantId) return { content: '参数错误：call_id 不能为空。' };

  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { content: `读取会话事件日志失败：${e.message}` };
  }
  const lines = raw.split('\n');

 // 支持"完整 call_id"或"短ID(末 12 位)"两种写法：
 // 换出清单里为了省 token 只写末 12 位（见 core/context.mjs 的 shortId），
 // 召回端必须能认。匹配规则：完全相同 或 以给定后缀结尾（且后缀 ≥8 位，避免过短误匹配）。
  const matches = (id) => {
    const s = String(id ?? '');
    if (!s) return false;
    if (s === wantId) return true;
    return wantId.length >= 8 && s.endsWith(wantId);
  };

  // 倒序扫描：从最近的事件往前找（最近的更可能被召回）
  const hits = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    const msg = ev?.type === 'message' ? ev.data?.message : null;
    if (!msg || msg.role !== 'tool' || !matches(msg.tool_call_id)) continue;
    hits.push({ idx: i, content: String(msg.content ?? ''), id: String(msg.tool_call_id) });
    if (hits.length >= 2) break; // 只需知道是否歧义
  }

  if (hits.length === 0) {
    return {
      content: `未找到调用ID ${wantId} 的历史工具结果。` +
        `请确认 call_id 是否正确（它来自你之前调用工具时返回的 tool_call_id，或换出清单里的 #短ID），或改用 read_file 读取当前文件。`,
    };
  }

  const hit = hits[0];
  const content = hit.content;
  const offset = Math.max(0, Number.isInteger(args.offset) ? args.offset : 0);
  const limit = Math.min(Number.isInteger(args.limit) ? args.limit : 4000, 20000);
  const slice = content.slice(offset, offset + limit);
  const isFileRead = /^\S.*\s\[\d+-\d+\/\d+\]/.test(content);
  const ambiguous = hits.length >= 2
    ? `\n注意：存在多条第 ${wantId} 结尾的调用记录，已返回最近一条(${hit.id})；如需精确请用完整 call_id。`
    : '';
  return {
    content:
      `[历史工具结果 · 第${hit.idx + 1}条事件 · 非当前文件/当前状态；文件此后可能已修改]\n` +
 // 诚实标注保存范围：这里返回的是**事件日志里当时保存的那份**内容。
 // 若当时工具输出被截断（大输出只落了 head + artifact 引用），这里同样是截断版——
 // 不能把它描述成"原始完整文件"。完整版要按内容里的 artifact 标记另行读取。
      `[保存范围] 这是当时那次调用写入事件日志的内容；如当时被截断，此处也是截断版（完整版见其 artifact 标记）。\n` +
      `${isFileRead ? '提示：如需当前文件真实内容，请用 read_file 重新读取。\n' : ''}` +
      `[${offset}-${offset + slice.length}/${content.length}]\n${slice}` +
      (offset + slice.length < content.length ? `\n…继续读请用 offset=${offset + slice.length}` : '') +
      ambiguous,
  };
}

export function readToolOutput(args, ctx) {
 // 优先支持按调用ID召回真实历史结果（不得重置为"重读当前文件"）
  if (args.call_id) return readHistoricalToolResult(args, ctx);

  const artifactDir = ctx.artifactDir;
  if (!artifactDir) return { outcome: ToolOutcome.FAILED, error: 'ARTIFACT_STORE_DISABLED', content: '当前环境未启用 artifact 目录。' };
  const name = String(args.artifact ?? '');
  if (!name) return { outcome: ToolOutcome.FAILED, error: 'INVALID_ARGS', content: '参数错误：artifact 不能为空（或用 call_id 召回历史工具结果）。' };

  const file = path.resolve(artifactDir, path.basename(name));
  if (!file.startsWith(path.resolve(artifactDir))) {
    return { outcome: ToolOutcome.FAILED, error: 'PATH_FORBIDDEN', content: '拒绝：只能读取 artifacts 目录内的文件。' };
  }
  if (!fs.existsSync(file)) {
    return { outcome: ToolOutcome.FAILED, error: 'ARTIFACT_NOT_FOUND', content: `artifact 不存在：${path.basename(file)}` };
  }

  const stat = fs.statSync(file);
  if (stat.size > 8 * 1024 * 1024) {
    return { outcome: ToolOutcome.FAILED, error: 'FILE_TOO_LARGE', content: `artifact 过大（${stat.size}B），请指定 offset/limit。` };
  }

  const text = fs.readFileSync(file, 'utf8');
  const offset = Math.max(0, Number.isInteger(args.offset) ? args.offset : 0);
  const limit = Math.min(Number.isInteger(args.limit) ? args.limit : 4000, 20000);
  const slice = text.slice(offset, offset + limit);
  return {
    content: `artifact ${path.basename(file)}  [${offset}-${offset + slice.length}/${text.length}]\n${slice}` +
      (offset + slice.length < text.length ? `\n…继续读请用 offset=${offset + slice.length}` : ''),
  };
}

/**
 * 读取用户上传的附件内容（受控入口，独立于工作区文件工具）。
 * 【做什么】按 attachment_id + session_id 从会话附件目录读取文件正文，支持 offset/limit 分块。
 * 【为什么存在】附件存储目录（data/sessions/<id>/attachments/）与用户工作区不是同一目录，
 * 普通 read_file 工具被 workspace guard 限制在工作区内，无法读取附件。
 * 此工具是"受控附件读取入口"：基于明确的 Session + Attachment ID 授权关系，
 * 不扩大普通文件工具的任意路径权限，不允许跨会话访问。
 * 【如何实现】
 * - 入参：attachment_id（UUID）、session_id（会话 ID）、offset/limit（可选，分块读取）
 * - 校验：session_id 必须真实存在（meta.json）；attachment_id 必须在该 session 的
 * attachment.add 事件中登记且 sessionId 匹配
 * - 读取：从 data/sessions/<session_id>/attachments/<storedName> 读取
 * - 安全：realpath 校验防符号链接逃逸；storedName 必须是普通文件名（无路径分隔符）
 * - 返回：附件文件名、MIME、大小、本次读取范围、正文（默认 8000 字符，上限 50000）
 * 【与谁关联】被 registerAttachmentTool 注册；依赖会话目录结构（meta.json + events.jsonl + attachments/）
 * 【不可破坏的约定】
 * - 不允许跨会话读取（attachment 必须属于指定的 session_id）
 * - 不允许绕过 session 直接按 storedName 读取
 * - 不暴露附件目录的绝对路径给模型（只返回相对文件名）
 */
export function readAttachment(args, ctx) {
  const dataDir = ctx.dataDir; // 由 registry 注入（storage 根目录）
  if (!dataDir) return { outcome: ToolOutcome.FAILED, error: 'attachment store not configured', content: '当前环境未启用附件存储。' };
  const attachmentId = String(args.attachment_id ?? '');
  const sessionId = String(args.session_id ?? '');
  if (!attachmentId || !sessionId) {
    return { outcome: ToolOutcome.FAILED, error: 'missing required args', content: '参数错误：attachment_id 和 session_id 都必填。' };
  }
  // 会话目录合法性（拒绝路径穿越）
  if (sessionId.includes('/') || sessionId.includes('\\') || sessionId.includes('..')) {
    return { outcome: ToolOutcome.FAILED, error: 'invalid session id', content: '拒绝：非法会话 ID。' };
  }
  const sessDir = path.join(dataDir, 'sessions', sessionId);
  if (!fs.existsSync(path.join(sessDir, 'meta.json'))) {
    return { outcome: ToolOutcome.FAILED, error: 'session not found', content: `会话不存在：${sessionId}` };
  }
  // 从事件日志找 attachment.add（必须属于本 session）
  // 修复：跨会话隔离。
  // attachment.add 事件的 sessionId 必须与请求的 sessionId 严格相等，
  // 防止同一 attachment_id 在不同会话中被误读。
  const eventsFile = path.join(sessDir, 'events.jsonl');
  if (!fs.existsSync(eventsFile)) {
    return { outcome: ToolOutcome.FAILED, error: 'no events', content: '会话没有事件日志，找不到附件记录。' };
  }
  let found = null;
  try {
    const lines = fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean);
    for (const ln of lines) {
      let ev;
      try { ev = JSON.parse(ln); } catch { continue; }
      if (ev.type === 'attachment.add' && ev.data?.attachment?.id === attachmentId &&
          ev.data.attachment.sessionId === sessionId) {
        found = ev.data.attachment;
        break;
      }
    }
  } catch { /* 读取失败 */ }
  if (!found) {
    return { outcome: ToolOutcome.FAILED, error: 'attachment not found', content: '该会话中找不到此附件（ID 不匹配或属于其他会话）。' };
  }
  // 路径校验 + realpath 防逃逸
  const storedName = found.storedName;
  if (!storedName || storedName.includes('/') || storedName.includes('\\') || storedName.includes('..')) {
    return { outcome: ToolOutcome.FAILED, error: 'invalid stored name', content: '拒绝：附件存储名非法。' };
  }
  const attachDir = path.join(sessDir, 'attachments');
  const filePath = path.join(attachDir, storedName);
  if (!fs.existsSync(filePath)) {
    return { outcome: ToolOutcome.FAILED, error: 'file missing', content: '附件文件在磁盘上不存在（可能已被清理）。' };
  }
  try {
    const realAttach = fs.realpathSync(attachDir);
    const realFile = fs.realpathSync(filePath);
    if (!realFile.startsWith(realAttach + path.sep)) {
      return { outcome: ToolOutcome.FAILED, error: 'path escape', content: '拒绝：附件路径逃逸出会话目录。' };
    }
  } catch (e) {
    return { outcome: ToolOutcome.FAILED, error: 'path verification failed', content: `路径校验失败：${e.message}` };
  }
  // 读取 + 分块
  const buf = fs.readFileSync(filePath);
  if (buf.length > 10 * 1024 * 1024) {
    return { outcome: ToolOutcome.FAILED, error: 'file too large', content: '附件过大（>10MB），无法读取。' };
  }
  const fullText = buf.toString('utf8');
  const offset = Math.max(0, Number.isInteger(args.offset) ? args.offset : 0);
  const limit = Math.min(Number.isInteger(args.limit) ? args.limit : 8000, 50000);
  const chunk = fullText.slice(offset, offset + limit);
  const totalLen = fullText.length;
  const remaining = totalLen - (offset + chunk.length);
  return {
    content: `附件：${found.filename} (${found.mime}, ${buf.length} 字节)\n读取范围：字符 ${offset}-${offset + chunk.length} / 共 ${totalLen}` +
      (remaining > 0 ? `\n（继续读取请用 offset=${offset + chunk.length}）` : '') +
      `\n---\n${chunk}`,
  };
}

/** 统一注册 */
export function registerFsTools(registry) {
  registry.register({
    name: 'list_directory',
    description: '列出目录内容。用于了解项目结构。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '相对工作空间的目录，默认 .' } },
      required: [],
    },
    sideEffect: false,
    timeoutMs: 15000,
    handler: listDirectory,
  });

  registry.register({
    name: 'read_file',
    description: '读取文件内容，带行号。大文件请用 start_line/max_lines 分段。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作空间的文件路径' },
        start_line: { type: 'integer', description: '起始行，从 1 开始' },
        max_lines: { type: 'integer', description: '最多读取行数，默认 200' },
      },
      required: ['path'],
    },
    sideEffect: false,
    timeoutMs: 15000,
    handler: readFile,
  });

  registry.register({
    name: 'write_file',
    description: '写入文件（新建或覆盖）。会返回字节数变化，可用于确认写入生效。可选 expectedHash 做版本保护。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作空间的文件路径' },
        content: { type: 'string', description: '完整文件内容' },
        expectedHash: { type: 'string', description: '文件当前内容的 SHA-256 前16位（版本保护，不匹配则拒绝写入）' },
      },
      required: ['path', 'content'],
    },
    sideEffect: true,
    timeoutMs: 20000,
    handler: writeFile,
  });

  registry.register({
    name: 'edit_file',
    description: '在文件中精确替换。单edit: find唯一才执行，多次默认拒绝。多edit: 传edits数组一次修改多处，全部验证通过才写入。支持 context_before/context_after/line_range 消歧。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作空间的文件路径' },
        find: { type: 'string', description: '要被替换的原文（单edit模式，需精确匹配）' },
        replace: { type: 'string', description: '替换后的内容（单edit模式）' },
        all: { type: 'boolean', description: 'true=替换全部匹配（默认false，仅允许唯一匹配）' },
        context_before: { type: 'string', description: '匹配点上方必须出现的文本（消歧用）' },
        context_after: { type: 'string', description: '匹配点下方必须出现的文本（消歧用）' },
        line_range: { type: 'array', items: { type: 'integer' }, description: '搜索行范围 [start, end]（1-based）' },
        edits: { type: 'array', description: '多位置编辑（传入此项时忽略顶层 find/replace）。每项含 find/replace/all/context_before/context_after/line_range。全部验证通过才写入，任一失败则不修改。' },
        expectedHash: { type: 'string', description: '文件当前内容的 SHA-256 前16位（版本保护）' },
      },
      required: ['path'],
    },
    sideEffect: true,
    timeoutMs: 20000,
    handler: editFile,
  });

  registry.register({
    name: 'search_files',
    description: '在项目内搜索文本或正则，返回文件:行号:内容。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索文本或正则表达式' },
        path: { type: 'string', description: '搜索起点目录，默认 .' },
      },
      required: ['query'],
    },
    sideEffect: false,
    timeoutMs: 20000,
    handler: searchFiles,
  });

  registry.register({
    name: 'batch_edit',
    description: '多文件批量编辑（预检→执行两阶段）。先验证所有文件的匹配，全部通过才写入；任一失败则不修改任何文件。',
    parameters: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          description: '文件编辑列表。每项: { path, edits: [{find,replace,all,context_before,context_after,line_range}] } 或 { path, find, replace, all, ... }。可选 expectedHash 做版本保护。',
        },
      },
      required: ['files'],
    },
    sideEffect: true,
    timeoutMs: 60000,
    handler: batchEdit,
  });

  registry.register({
    name: 'read_tool_output',
 // 【两种用法必须说清】call_id 是"召回那次调用的原始历史输出"（文件后来变了也照样拿到当时内容）；
 // artifact 是"回读被截断的大输出全文"。前者回答"当时是什么"，后者回答"完整是什么"。
 // 这两个都不能替代"读当前文件真实状态"——那要用 read_file。
    description: '回读历史工具输出。call_id=召回某次调用的原始输出（历史版本，非当前状态）；artifact=回读被截断的完整大输出。读当前文件请用 read_file。offset/limit 可选。',
    parameters: {
      type: 'object',
      properties: {
        call_id: { type: 'string', description: '要召回的那次工具调用的 tool_call_id（历史原始输出）' },
        artifact: { type: 'string', description: 'artifact 文件名（被截断的大输出全文）' },
        offset: { type: 'integer', description: '起始字符偏移' },
        limit: { type: 'integer', description: '读取字符数' },
      },
      required: [],
    },
    sideEffect: false,
    timeoutMs: 15000,
    handler: readToolOutput,
  });

  registry.register({
    name: 'read_attachment',
    description: '读取用户上传的附件文件内容。传 attachment_id 和 session_id，offset/limit 可选（大文件分块读取）。用于查看用户附带的文档、代码、数据文件。',
    parameters: {
      type: 'object',
      properties: {
        attachment_id: { type: 'string', description: '附件 UUID（来自对话中的附件元数据）' },
        session_id: { type: 'string', description: '附件所属会话 ID' },
        offset: { type: 'integer', description: '起始字符偏移，默认 0' },
        limit: { type: 'integer', description: '最多读取字符数，默认 8000，上限 50000' },
      },
      required: ['attachment_id', 'session_id'],
    },
    sideEffect: false,
    timeoutMs: 15000,
    handler: readAttachment,
  });

  // ── 回收站工具 ──
  // 【设计】灵羽删除文件 = 移动到 .feather-trash/，不永久删除。
  // delete_file 是唯一的删除入口，所有删除操作都走回收站。
  // list_trash 查看回收站内容，restore_file 恢复文件。
  // 不提供清空回收站、永久删除、自动清理功能。

  registry.register({
    name: 'delete_file',
    description:
      '删除文件或目录（安全删除，移入回收站 .feather-trash/，不永久删除）。' +
      '适用于清理临时文件、删除模型生成的文件、删除开发过程中的文件。' +
      '删除后可用 list_trash 查看、restore_file 恢复。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作空间的文件或目录路径' },
        reason: { type: 'string', description: '删除原因（可选，记录到回收站元数据）' },
      },
      required: ['path'],
    },
    sideEffect: true,
    timeoutMs: 30000,
    async handler(args, ctx) {
      const target = ctx.workspace.resolve(args.path);
      ensureGitExclude(ctx.workspace.root);
      const result = await moveToTrash({
        projectRoot: ctx.workspace.root,
        sourcePath: target,
        contextType: 'project',
        contextId: 'default',
        taskName: ctx.taskName || '',
        reason: String(args.reason || ''),
      });
      if (result.success) {
        return {
          content: `✅ ${result.message}\n` +
            `回收站路径：.feather-trash/projects/default/${result.operationId}/\n` +
            `如需恢复，调用 restore_file 并传入 operation_id="${result.operationId}"`,
          // 删除是真实的产物变化：文件从工作区消失。报告结构化事实，
          // 让完成判定不必退化为整目录快照对比。
          __artifact: { path: args.path, contentChanged: true, deleted: true },
        };
      }
      return {
        content: `❌ 删除失败：${result.error}` +
          (result.sourcePreserved ? '\n⚠️ 源文件已保留，未丢失。' : ''),
      };
    },
  });

  registry.register({
    name: 'list_trash',
    description:
      '查看项目回收站（.feather-trash/）中的已删除文件和目录。' +
      '按时间倒序显示，包含原始路径、删除时间、文件大小。',
    parameters: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          enum: ['all', 'projects', 'conversations'],
          description: '过滤类型（默认 all）',
        },
      },
      required: [],
    },
    sideEffect: false,
    timeoutMs: 15000,
    handler(args, ctx) {
      const result = listTrash(ctx.workspace.root, args.filter || 'all');
      if (!result.entries.length) {
        return { content: '回收站为空。' };
      }
      const lines = result.entries.map((e) => {
        const type = e.isDirectory ? 'd' : 'f';
        const sizeStr = e.totalBytes > 1024 * 1024
          ? `${(e.totalBytes / 1024 / 1024).toFixed(1)}MB`
          : e.totalBytes > 1024
            ? `${(e.totalBytes / 1024).toFixed(1)}KB`
            : `${e.totalBytes}B`;
        return `[${type}] ${e.operationId}  ${e.deletedAt}  ${sizeStr}  ${e.filesCount}文件\n    原路径: ${e.sourcePath}`;
      });
      return {
        content: `回收站共 ${result.entries.length} 项（${result.totalBytes} 字节）：\n\n${lines.join('\n')}`,
      };
    },
  });

  registry.register({
    name: 'restore_file',
    description:
      '从回收站恢复已删除的文件或目录到原始位置。' +
      '如果原始位置已存在同名文件，拒绝覆盖（需指定 restore_to 到其他路径）。',
    parameters: {
      type: 'object',
      properties: {
        operation_id: { type: 'string', description: '回收站操作 ID（来自 list_trash 或 delete_file 返回）' },
        restore_to: { type: 'string', description: '恢复到另一个路径（可选，原始位置冲突时使用）' },
      },
      required: ['operation_id'],
    },
    sideEffect: true,
    timeoutMs: 30000,
    async handler(args, ctx) {
      const result = await restoreTrash({
        projectRoot: ctx.workspace.root,
        operationId: String(args.operation_id || ''),
        restoreTo: args.restore_to ? ctx.workspace.resolve(args.restore_to) : undefined,
      });
      if (result.success) {
        return { content: `✅ ${result.message}\n恢复路径：${result.restoredPath}` };
      }
      if (result.conflict) {
        return {
          content: `⚠️ 恢复冲突：${result.error}\n` +
            `原始位置已存在同名文件。拒绝覆盖。请指定 restore_to 到其他路径。`,
        };
      }
      return { content: `❌ 恢复失败：${result.error}` };
    },
  });
}
