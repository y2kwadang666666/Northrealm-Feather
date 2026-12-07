/**
 * 【做什么】文件系统工具：list_directory / read_file / write_file / edit_file / search_files / read_tool_output。
 * 【为什么存在】P4.2 要求的最小开发闭环。没有这些，Agent 无法真的改代码。
 * 【如何实现】全部经 workspace.resolve 做边界校验；读取必须支持行范围，禁止默认全文灌入上下文。
 * 【与谁关联】注册进 tools/registry；依赖 runtime/paths 的守卫。
 * 【不可破坏的约定】
 * - 任何路径都必须过 workspace.resolve（Fail-Closed）。
 * - 写入必须报告"新建/覆盖、字节数"，不得出现"声称成功但文件未变"。
 * - 读取必须带行号并支持范围，避免把大文件整块塞进上下文。
 */

import fs from 'node:fs';
import path from 'node:path';
import { ToolOutcome } from '../core/contracts.mjs';

const MAX_READ_BYTES = 256 * 1024;   // 单次读取上限
const MAX_LIST_ENTRIES = 200;
const DEFAULT_READ_LINES = 200;
const MAX_SEARCH_RESULTS = 60;

function toPosix(p) { return p.split(path.sep).join('/'); }

/** 目录列表 */
export function listDirectory(args, ctx) {
  const target = ctx.workspace.resolve(args.path ?? '.');
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) {
    return { content: `不是目录：${ctx.workspace.relative(target)}` };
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

/** 带范围的文件读取 */
export function readFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  if (!fs.existsSync(target)) {
    return { content: `文件不存在：${ctx.workspace.relative(target)}` };
  }
  const stat = fs.statSync(target);
  if (stat.isDirectory()) return { content: `这是目录，请用 list_directory：${ctx.workspace.relative(target)}` };
  if (stat.size > MAX_READ_BYTES) {
    return { content: `文件过大（${stat.size}B > ${MAX_READ_BYTES}B），请用 start_line/max_lines 分段读取。` };
  }

  const raw = fs.readFileSync(target, 'utf8');
  const all = raw.split('\n');
  const start = Math.max(1, Number.isInteger(args.start_line) ? args.start_line : 1);
  const maxLines = Math.min(
    Number.isInteger(args.max_lines) ? args.max_lines : DEFAULT_READ_LINES,
    1000,
  );
  const slice = all.slice(start - 1, start - 1 + maxLines);
  const end = start - 1 + slice.length;
  const numbered = slice
    .map((line, i) => `${String(start + i).padStart(5)}│ ${line}`)
    .join('\n');

  const footer = end < all.length
    ? `\n…（共 ${all.length} 行，已显示 ${start}-${end}；继续读请用 start_line=${end + 1}）`
    : `\n（文件结束，共 ${all.length} 行）`;

  return { content: `${ctx.workspace.relative(target)}  [${start}-${end}/${all.length}]\n${numbered}${footer}` };
}

/** 写入（覆盖或新建） */
export function writeFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  const existed = fs.existsSync(target);
  const before = existed ? fs.statSync(target).size : 0;
  const content = String(args.content ?? '');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  const after = fs.statSync(target).size;
  return {
    content: `已写入 ${ctx.workspace.relative(target)}\n状态：${existed ? '覆盖' : '新建'}  ${before}B → ${after}B`,
  };
}

/** 精确替换 */
export function editFile(args, ctx) {
  const target = ctx.workspace.resolve(args.path);
  if (!fs.existsSync(target)) return { content: `文件不存在：${ctx.workspace.relative(target)}` };

  const original = fs.readFileSync(target, 'utf8');
  const find = String(args.find ?? '');
  const replace = String(args.replace ?? '');
  if (!find) return { content: '参数错误：find 不能为空。' };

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
  };
}

/** 文本搜索（跳过二进制与大目录） */
export function searchFiles(args, ctx) {
  const root = ctx.workspace.resolve(args.path ?? '.');
  const query = String(args.query ?? '');
  if (!query) return { content: '参数错误：query 不能为空。' };

  let re;
  try { re = new RegExp(query, 'i'); }
  catch { re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }

  const results = [];
  const skipDirs = new Set(['.git', 'node_modules', '.feather', 'tmp']);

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
export function readToolOutput(args, ctx) {
  const artifactDir = ctx.artifactDir;
  if (!artifactDir) return { content: '当前环境未启用 artifact 目录。' };
  const name = String(args.artifact ?? '');
  if (!name) return { content: '参数错误：artifact 不能为空。' };

  const file = path.resolve(artifactDir, path.basename(name));
  if (!file.startsWith(path.resolve(artifactDir))) {
    return { content: '拒绝：只能读取 artifacts 目录内的文件。' };
  }
  if (!fs.existsSync(file)) return { content: `artifact 不存在：${path.basename(file)}` };

  const stat = fs.statSync(file);
  if (stat.size > 8 * 1024 * 1024) return { content: `artifact 过大（${stat.size}B），请指定 offset/limit。` };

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
 *   attachment.add 事件中登记且 sessionId 匹配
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
  // §NRF-WO-010-B 修复：跨会话隔离。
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
    description: '回读此前被截断的工具完整输出。artifact 传文件名，offset/limit 可选。',
    parameters: {
      type: 'object',
      properties: {
        artifact: { type: 'string', description: 'artifact 文件名' },
        offset: { type: 'integer', description: '起始字符偏移' },
        limit: { type: 'integer', description: '读取字符数' },
      },
      required: ['artifact'],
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
}
