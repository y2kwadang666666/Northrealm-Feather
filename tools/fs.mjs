// File system tools: read, write, list, and search files within the workspace boundary.

import fs from 'node:fs';
import path from 'node:path';
import { ToolOutcome } from '../core/contracts.mjs';
import { estimateText } from '../core/budget.mjs';
import { moveToTrash, listTrash, restoreTrash, getTrashDirName, ensureGitExclude } from '../core/trash.mjs';

const MAX_READ_BYTES = 256 * 1024;
const MAX_LIST_ENTRIES = 200;
const DEFAULT_READ_LINES = 200;
const MAX_SEARCH_RESULTS = 60;

const MIN_BUDGET_LINES = 4;

const SKELETON_PATTERNS = [
  { re: /\bBUG\b|\bTODO\b|\bFIXME\b|\bXXX\b/, priority: 0 },
  { re: /\bthrow\b/, priority: 0 },
  { re: /^\s*(export\s+)?(async\s+)?function\s+\w+/, priority: 1 },
  { re: /^\s*(export\s+)?class\s+\w+/, priority: 1 },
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
  hits.sort((a, b) => a.priority - b.priority || a.i - b.i);
  const picked = hits.slice(0, maxLines).sort((a, b) => a.i - b.i);
  return picked.map(({ i }) => `${String(i + 1).padStart(5)}│ ${all[i]}`);
}

function linesFittingBudget(all, start, budgetTokens) {
  const reserveForFrame = 60;
  const avail = Math.max(0, budgetTokens - reserveForFrame);
  let used = 0;
  let count = 0;
  for (let i = start - 1; i < all.length; i++) {
    const t = estimateText(all[i]).tokens + 1;
    if (used + t > avail) break;
    used += t;
    count += 1;
  }
  return Math.max(MIN_BUDGET_LINES, count);
}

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

  if (ctx.referenceOnly === true && !Number.isInteger(args.start_line) && !Number.isInteger(args.max_lines)) {
    return { content: `${relPath0} [${all.length}行,未展开]` };
  }

  const explicit = Number.isInteger(args.max_lines);
  const budgetTokens = Number.isInteger(ctx.tokenBudget) && ctx.tokenBudget > 0 ? ctx.tokenBudget : 0;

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
    const skel = buildSkeleton(all, 5);
    if (skel.length > 0) {
      return {
        content: `${relPath} [骨架,非全文 ${all.length}行/${stat.size}B;用start_line精读]\n${skel.join('\n')}`,
      };
    }
  }

  const slice = all.slice(start - 1, start - 1 + maxLines);
  const end = start - 1 + slice.length;
  const numbered = slice
    .map((line, i) => `${String(start + i).padStart(5)}│ ${line}`)
    .join('\n');

  const footer = end < all.length
    ? (budgetLimited
        ? `\n…共${all.length}行,已显示${start}-${end},续读start_line=${end + 1}`
        : `\n…（共 ${all.length} 行，已显示 ${start}-${end}；继续读请用 start_line=${end + 1}${explicit ? '' : ' 或指定 max_lines'}）`)
    : `\n（文件结束，共 ${all.length} 行）`;

  const budgetNote = budgetLimited
    ? `\n⚠预算紧(${batchN}调用×~${budgetTokens}tok),仅${slice.length}行;建议单文件读取或search_files定位`
    : '';

  return { content: `${relPath}  [${start}-${end}/${all.length}]\n${numbered}${footer}${budgetNote}` };
}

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

export function writeFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  const existed = fs.existsSync(target);
  let prev = null;
  let before = 0;
  if (existed) {
    try {
      prev = fs.readFileSync(target, 'utf8');
      before = Buffer.byteLength(prev, 'utf8');
    } catch { prev = null; before = fs.statSync(target).size; }
  }
  const content = String(args.content ?? '');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  const after = fs.statSync(target).size;
  const bigFile = prev !== null && prev.length > 8 * 1024 * 1024;
  const contentChanged = !existed
    || (bigFile ? before !== after : prev !== content);
  const rel = ctx.workspace.relative(target);
  return {
    content: `已写入 ${rel}\n状态：${existed ? '覆盖' : '新建'}  ${before}B → ${after}B`,
    __artifact: { path: rel, existed, bytesBefore: before, bytesAfter: after, contentChanged },
  };
}

export function editFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  if (!fs.existsSync(target)) {
    return { outcome: ToolOutcome.FAILED, error: 'FILE_NOT_FOUND', content: `文件不存在：${ctx.workspace.relative(target)}` };
  }

  const original = fs.readFileSync(target, 'utf8');
  const find = String(args.find ?? '');
  const replace = String(args.replace ?? '');
  if (!find) return { outcome: ToolOutcome.FAILED, error: 'INVALID_ARGS', content: '参数错误：find 不能为空。' };

  const occurrences = original.split(find).length - 1;
  if (occurrences === 0) {
    return { content: `未找到匹配内容，文件未修改：${ctx.workspace.relative(target)}` };
  }

  const next = args.all === true
    ? original.split(find).join(replace)
    : original.replace(find, replace);

  fs.writeFileSync(target, next, 'utf8');
  const changed = occurrences === 1 || args.all === true ? occurrences : 1;
  return {
    content: `已修改 ${ctx.workspace.relative(target)}\n替换 ${changed} 处（匹配 ${occurrences} 处）  ${original.length}B → ${next.length}B`,
    __artifact: {
      path: ctx.workspace.relative(target),
      existed: true,
      bytesBefore: Buffer.byteLength(original, 'utf8'),
      bytesAfter: Buffer.byteLength(next, 'utf8'),
      contentChanged: find !== replace && next !== original,
      replacedCount: changed,
    },
  };
}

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
        if (text.includes('\u0000')) continue;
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

  const matches = (id) => {
    const s = String(id ?? '');
    if (!s) return false;
    if (s === wantId) return true;
    return wantId.length >= 8 && s.endsWith(wantId);
  };

  const hits = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    const msg = ev?.type === 'message' ? ev.data?.message : null;
    if (!msg || msg.role !== 'tool' || !matches(msg.tool_call_id)) continue;
    hits.push({ idx: i, content: String(msg.content ?? ''), id: String(msg.tool_call_id) });
    if (hits.length >= 2) break;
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
      `[保存范围] 这是当时那次调用写入事件日志的内容；如当时被截断，此处也是截断版（完整版见其 artifact 标记）。\n` +
      `${isFileRead ? '提示：如需当前文件真实内容，请用 read_file 重新读取。\n' : ''}` +
      `[${offset}-${offset + slice.length}/${content.length}]\n${slice}` +
      (offset + slice.length < content.length ? `\n…继续读请用 offset=${offset + slice.length}` : '') +
      ambiguous,
  };
}

export function readToolOutput(args, ctx) {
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

export function readAttachment(args, ctx) {
  const dataDir = ctx.dataDir;
  if (!dataDir) return { outcome: ToolOutcome.FAILED, error: 'attachment store not configured', content: '当前环境未启用附件存储。' };
  const attachmentId = String(args.attachment_id ?? '');
  const sessionId = String(args.session_id ?? '');
  if (!attachmentId || !sessionId) {
    return { outcome: ToolOutcome.FAILED, error: 'missing required args', content: '参数错误：attachment_id 和 session_id 都必填。' };
  }
  if (sessionId.includes('/') || sessionId.includes('\\') || sessionId.includes('..')) {
    return { outcome: ToolOutcome.FAILED, error: 'invalid session id', content: '拒绝：非法会话 ID。' };
  }
  const sessDir = path.join(dataDir, 'sessions', sessionId);
  if (!fs.existsSync(path.join(sessDir, 'meta.json'))) {
    return { outcome: ToolOutcome.FAILED, error: 'session not found', content: `会话不存在：${sessionId}` };
  }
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
    description: '写入文件（新建或覆盖）。会返回字节数变化，可用于确认写入生效。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作空间的文件路径' },
        content: { type: 'string', description: '完整文件内容' },
      },
      required: ['path', 'content'],
    },
    sideEffect: true,
    timeoutMs: 20000,
    handler: writeFile,
  });

  registry.register({
    name: 'edit_file',
    description: '在文件中精确替换一段文本。find 必须在文件中唯一，或设置 all=true 全部替换。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作空间的文件路径' },
        find: { type: 'string', description: '要被替换的原文（需精确匹配）' },
        replace: { type: 'string', description: '替换后的内容' },
        all: { type: 'boolean', description: '是否替换全部匹配' },
      },
      required: ['path', 'find', 'replace'],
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
    name: 'read_tool_output',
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
