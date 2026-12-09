/**
 * 【做什么】统一文档解析工具：read_document — 自动识别文件类型，按格式选择解析策略，
 * 返回结构化文本内容（带来源定位）。
 * 【为什么存在】WO-040 P1/P2：用户需要上传 .txt/.md/.html/.csv/.json/.xml/.yaml/.log/.docx/.xlsx/.pptx/.pdf
 * 等格式文件，灵羽需要统一入口读取内容。现有 read_file 只处理纯文本，无法解析二进制格式。
 * 【如何实现】
 * - 按扩展名 + 文件魔数双重判定文件类型
 * - 文本类（txt/md/html/csv/tsv/json/xml/yaml/log/源码）：编码检测 + UTF-8/GBK/UTF-16 读取
 * - OOXML 类（docx/xlsx/pptx）：Node 内置 zlib 解压 ZIP + XML 解析（零第三方依赖）
 * - PDF：基础文本提取（原生文本型），扫描件标记 BLOCKED
 * - 所有解析结果带来源定位（页码/工作表/幻灯片号/行号）
 * - 大文件支持 offset/limit 分段读取
 * 【与谁关联】
 * - 注册进 tools/registry（与 fs/terminal/memory 同级）
 * - 被 core/loop 调用；模型通过 read_document 工具读取附件或工作区文档
 * - 附件路径由 GUI 上传后存到 data/sessions/<id>/attachments/，工作区文件由 workspace.resolve 守卫
 * 【不可破坏的约定】
 * - 不修改原始附件文件
 * - 不执行文档中的宏/脚本/嵌入程序
 * - 不自动访问 HTML 外部资源
 * - 二进制文件不直接当 UTF-8 文本返回
 * - 解析失败返回结构化错误，不崩溃
 * - 零第三方依赖（仅 node:fs/node:zlib/node:path/node:crypto）
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ToolOutcome } from '../core/contracts.mjs';

// ── 常量 ──────────────────────────────────────────────────────────
const MAX_DOC_BYTES = 50 * 1024 * 1024; // 50MB 文档上限
const DEFAULT_LIMIT = 8000;
const MAX_LIMIT = 50000;
const MAX_SHEET_CELLS = 5000; // Excel 单次最多读 5000 单元格
const MAX_PDF_PAGES = 200;    // PDF 单次最多处理 200 页

// ── 文件类型判定 ──────────────────────────────────────────────────

/**
 * 通过扩展名 + 文件魔数判定文件类型。
 * 返回: 'txt' | 'markdown' | 'html' | 'csv' | 'tsv' | 'json' | 'xml' | 'yaml' | 'log' |
 *        'source' | 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'image' | 'binary' | 'unknown'
 */
export function detectFileType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const extMap = {
    '.txt': 'txt', '.text': 'txt',
    '.md': 'markdown', '.markdown': 'markdown',
    '.html': 'html', '.htm': 'html',
    '.csv': 'csv',
    '.tsv': 'tsv',
    '.json': 'json',
    '.xml': 'xml',
    '.yaml': 'yaml', '.yml': 'yaml',
    '.log': 'log',
    '.py': 'source', '.js': 'source', '.mjs': 'source', '.ts': 'source',
    '.c': 'source', '.h': 'source', '.cpp': 'source', '.java': 'source',
    '.rs': 'source', '.go': 'source', '.rb': 'source', '.php': 'source',
    '.sh': 'source', '.bat': 'source', '.ps1': 'source', '.sql': 'source',
    '.css': 'source',
    '.docx': 'docx', '.xlsx': 'xlsx', '.pptx': 'pptx',
    '.pdf': 'pdf',
    '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image',
    '.webp': 'image', '.bmp': 'image', '.ico': 'image',
  };

  // 扩展名匹配
  if (extMap[ext]) {
    // OOXML 魔数验证（ZIP 文件头 PK\x03\x04）
    if (['docx', 'xlsx', 'pptx'].includes(extMap[ext])) {
      try {
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(4);
        fs.readSync(fd, buf, 0, 4, 0);
        fs.closeSync(fd);
        if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
          return extMap[ext];
        }
        // 文件太小或无效 → 信任扩展名（可能是损坏文件，交给解析器处理错误）
        return extMap[ext];
      } catch {
        return extMap[ext];
      }
    }
    // PDF 魔数验证（%PDF）
    if (extMap[ext] === 'pdf') {
      try {
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(5);
        fs.readSync(fd, buf, 0, 5, 0);
        fs.closeSync(fd);
        if (buf.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
        return 'pdf'; // 信任扩展名
      } catch {
        return 'pdf';
      }
    }
    return extMap[ext];
  }

  // 无扩展名 → 尝试魔数
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8);
    const n = fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);
    if (n >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) return 'binary'; // ZIP
    if (n >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
    if (n >= 2 && buf[0] === 0xFF && buf[1] === 0xD8) return 'image'; // JPEG
    if (n >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image'; // PNG
    if (n >= 6 && buf.toString('ascii', 0, 4) === 'GIF8') return 'image';
    if (n >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) return 'unknown'; // UTF-16 BE BOM
    if (n >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return 'unknown'; // UTF-16 LE BOM
  } catch { /* ignore */ }

  return 'unknown';
}

// ── 编码检测与读取 ────────────────────────────────────────────────

/**
 * 检测文件编码并返回 UTF-8 文本。
 * 支持：UTF-8（含 BOM）、UTF-16 LE/BE（含 BOM）、GBK/GB18030（启发式检测）。
 * GBK 检测启发式：文件含 BOM 前 2 字节非 UTF-16 且非 UTF-8 合法序列 → 尝试 GB18030 解码。
 * Node 22 内置 TextDecoder 支持 gb18030。
 */
export function readWithEncoding(filePath) {
  const buf = fs.readFileSync(filePath);

  // UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return buf.slice(3).toString('utf8');
  }

  // UTF-16 LE BOM
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    return buf.slice(2).toString('utf16le');
  }

  // UTF-16 BE BOM
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    // 交换字节序后按 UTF-16LE 解码
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }

  // 无 BOM：尝试 UTF-8
  try {
    const text = buf.toString('utf8');
    // 检查是否含替换字符（UTF-8 解码失败的标志）
    if (!text.includes('\uFFFD')) {
      return text;
    }
  } catch { /* fall through */ }

  // 回退：尝试 GB18030（覆盖 GBK/GB2312）
  try {
    const decoder = new TextDecoder('gb18030');
    return decoder.decode(buf);
  } catch {
    return buf.toString('utf8'); // 最终回退
  }
}

// ── ZIP 解析（OOXML 容器）────────────────────────────────────────

/**
 * 最小 ZIP 解析器：读取中央目录，按文件名提取条目，inflate 解压。
 * 零依赖，仅用 node:zlib.inflateSync / inflateRawSync。
 * @param {Buffer} buf 完整 ZIP 文件内容
 * @returns {Map<string, Buffer>} 文件名 → 解压后内容
 */
export function parseZip(buf) {
  const entries = new Map();

  // 找 End of Central Directory (EOCD) 记录
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return entries; // 不是有效 ZIP

  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdCount = buf.readUInt16LE(eocdOffset + 10);

  // 遍历中央目录
  let ptr = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break; // 不是中央目录条目

    const compressionMethod = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);

    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    // 跳过目录条目
    if (name.endsWith('/')) continue;

    // 从 local file header 获取实际数据偏移
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;

    const raw = buf.slice(dataStart, dataStart + compressedSize);

    try {
      let content;
      if (compressionMethod === 0) {
        // 存储（未压缩）
        content = raw;
      } else if (compressionMethod === 8) {
        // DEFLATE
        try {
          content = zlib.inflateRawSync(raw);
        } catch {
          content = zlib.inflateSync(raw);
        }
      } else {
        continue; // 不支持的压缩方式
      }
      entries.set(name, content);
    } catch {
      // 解压失败，跳过此条目
    }
  }

  return entries;
}

// ── XML 辅助解析 ─────────────────────────────────────────────────

/** 简单 XML 文本提取：去标签，保留文本内容 */
function xmlText(xml) {
  // 去 XML 声明
  let text = xml.replace(/<\?xml[^?]*\?>\s*/g, '');
  // 去注释
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  // 提取标签间文本
  text = text.replace(/<[^>]+>/g, ' ');
  // 压缩空白
  text = text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
             .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

/** 提取指定标签内容 */
function xmlTag(xml, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
  const results = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    results.push(m[1]);
  }
  return results;
}

/** 提取带属性的标签 */
function xmlTagWithAttr(xml, tag, attrName) {
  const re = new RegExp(`<${tag}[^>]*${attrName}="([^"]*)"[^>]*>`, 'gi');
  const results = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    results.push({ value: m[1], index: m.index });
  }
  return results;
}

// ── DOCX 解析 ────────────────────────────────────────────────────

/**
 * 解析 .docx（OOXML Word 文档）。
 * 提取：标题层级、段落、表格（行列）、图片引用。
 * @param {Buffer} buf
 * @returns {{ structure: string, content: string, images: string[], tableCount: number }}
 */
function parseDocx(buf) {
  const zip = parseZip(buf);
  const docXml = zip.get('word/document.xml');
  if (!docXml) return { structure: '（无法解析）', content: '', images: [], tableCount: 0 };

  const xml = docXml.toString('utf8');

  // 提取段落（w:p 标签）
  const paragraphs = [];
  const pRe = /<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g;
  let pm;
  while ((pm = pRe.exec(xml)) !== null) {
    const pXml = pm[0];
    // 检测标题样式
    const styleMatch = pXml.match(/<w:pStyle[^>]*w:val="([^"]*)"/);
    const style = styleMatch ? styleMatch[1] : '';
    const text = extractDocxParagraphText(pXml);
    if (text.trim()) {
      const level = headingLevel(style);
      paragraphs.push({ text: text.trim(), level, isTable: false });
    }
  }

  // 提取表格
  const tableCount = (xml.match(/<w:tbl>/g) || []).length;

  // 提取图片引用
  const images = [];
  const imgRelRe = /<w:drawing[\s\S]*?<wp:docPr[^>]*id="(\d+)"[^>]*name="([^"]*)"/g;
  let im;
  while ((im = imgRelRe.exec(xml)) !== null) {
    images.push(im[2] || `image_${im[1]}`);
  }
  // 也查 rels
  const relsXml = zip.get('word/_rels/document.xml.rels');
  if (relsXml) {
    const relsText = relsXml.toString('utf8');
    const imgRelRe2 = /<Relationship[^>]*Type="[^"]*image"[^>]*Target="([^"]*)"/g;
    let rm;
    while ((rm = imgRelRe2.exec(relsText)) !== null) {
      images.push(rm[1]);
    }
  }

  // 构建结构化输出
  const lines = [];
  let lastLevel = 0;
  for (const p of paragraphs) {
    if (p.level > 0) {
      const hashes = '#'.repeat(p.level) + ' ';
      lines.push(hashes + p.text);
      lastLevel = p.level;
    } else {
      lines.push(p.text);
    }
  }

  const structure = `Word 文档 | ${paragraphs.length} 段落 | ${tableCount} 表格 | ${images.length} 图片引用`;
  return { structure, content: lines.join('\n'), images: [...new Set(images)], tableCount };
}

function extractDocxParagraphText(pXml) {
  const runs = pXml.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || [];
  return runs.map(r => r.replace(/<[^>]+>/g, '')).join('');
}

function headingLevel(style) {
  if (!style) return 0;
  const m = style.match(/^Heading(\d+)$/i) || style.match(/^heading(\d+)$/i) || style.match(/^Title$/i);
  if (m) {
    if (m[0] === 'Title' || m[0] === 'title') return 1;
    return Math.min(6, Number(m[1]) || 1);
  }
  // 中文样式名
  if (/标题1|一级标题/.test(style)) return 1;
  if (/标题2|二级标题/.test(style)) return 2;
  if (/标题3|三级标题/.test(style)) return 3;
  return 0;
}

// ── XLSX 解析 ────────────────────────────────────────────────────

/**
 * 解析 .xlsx（OOXML Excel 工作簿）。
 * 提取：工作表列表、指定工作表的单元格数据（带行号列号）、公式 vs 缓存值。
 * @param {Buffer} buf
 * @param {{ sheet?: string, range?: string, maxCells?: number }} [opts]
 * @returns {{ structure: string, sheets: string[], content: string, totalSheets: number, totalRows: number }}
 */
export function parseXlsx(buf, opts = {}) {
  const zip = parseZip(buf);
  const maxCells = opts.maxCells || MAX_SHEET_CELLS;

  // 读取 workbook.xml 获取工作表列表
  // 逐个提取 <sheet ...> 元素，再独立解析 name/sheetId/r:id 属性，
  // 不依赖属性顺序（exceljs 生成的 sheet 元素在 name 与 r:id 之间夹有 state 属性，
  // 旧的固定顺序正则会漏掉这类工作表）。
  const wbXml = (zip.get('xl/workbook.xml') || Buffer.from('')).toString('utf8');
  const sheetNames = [];
  const sheetTagRe = /<sheet\s+([^>]*?)\/?>/g;
  let st;
  while ((st = sheetTagRe.exec(wbXml)) !== null) {
    const attrs = st[1];
    const nameM = attrs.match(/name="([^"]*)"/);
    const idM = attrs.match(/sheetId="(\d+)"/);
    const ridM = attrs.match(/r:id="(rId\d+)"/);
    if (!nameM || !ridM) continue;
    sheetNames.push({ name: nameM[1], sheetId: idM ? idM[1] : '', rId: ridM[1] });
  }

  // 读取 sharedStrings.xml
  const ssXml = (zip.get('xl/sharedStrings.xml') || Buffer.from('')).toString('utf8');
  const sharedStrings = [];
  const siRe = /<si>([\s\S]*?)<\/si>/g;
  let sim;
  while ((sim = siRe.exec(ssXml)) !== null) {
    const texts = sim[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) || [];
    sharedStrings.push(texts.map(t => t.replace(/<[^>]+>/g, '')).join(''));
  }

  // 读取 rels 确定 sheet 文件映射
  const relsXml = (zip.get('xl/_rels/workbook.xml.rels') || Buffer.from('')).toString('utf8');
  const relMap = new Map();
  const relRe = /<Relationship[^>]*Id="(rId\d+)"[^>]*Target="([^"]*)"/g;
  let rm2;
  while ((rm2 = relRe.exec(relsXml)) !== null) {
    relMap.set(rm2[1], rm2[2]);
  }

  // 确定要读取的工作表
  let targetSheets;
  if (opts.sheet) {
    targetSheets = sheetNames.filter(s => s.name === opts.sheet);
    if (targetSheets.length === 0) {
      return {
        structure: `Excel 工作簿 | ${sheetNames.length} 个工作表: ${sheetNames.map(s => s.name).join(', ')}`,
        sheets: sheetNames.map(s => s.name),
        content: `工作表 "${opts.sheet}" 不存在。可用: ${sheetNames.map(s => s.name).join(', ')}`,
        totalSheets: sheetNames.length,
        totalRows: 0,
      };
    }
  } else {
    targetSheets = sheetNames;
  }

  const lines = [];
  let totalRows = 0;
  let cellsRead = 0;

  for (const sheet of targetSheets) {
    const target = relMap.get(sheet.rId) || `worksheets/sheet${sheet.sheetId}.xml`;
    const sheetPath = 'xl/' + (target.startsWith('/') ? target.slice(1) : target);
    const sheetXml = (zip.get(sheetPath) || Buffer.from('')).toString('utf8');
    if (!sheetXml) continue;

    lines.push(`\n=== 工作表: ${sheet.name} ===`);

    // 解析行
    const rowRe = /<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;
    let rm3;
    const rows = [];
    while ((rm3 = rowRe.exec(sheetXml)) !== null) {
      const rowNum = Number(rm3[1]);
      const cellXmls = rm3[2].match(/<c[^>]*>[\s\S]*?<\/c>|<c[^>]*\/>/g) || [];
      const cells = [];
      for (const cXml of cellXmls) {
        if (cellsRead >= maxCells) break;
        const refMatch = cXml.match(/r="([A-Z]+\d+)"/);
        const cellRef = refMatch ? refMatch[1] : '';
        const typeMatch = cXml.match(/t="([^"]*)"/);
        const type = typeMatch ? typeMatch[1] : 'n';
        const vMatch = cXml.match(/<v>([\s\S]*?)<\/v>/);
        const fMatch = cXml.match(/<f>([\s\S]*?)<\/f>/);

        let value = '';
        if (vMatch) {
          value = vMatch[1];
          if (type === 's') {
            value = sharedStrings[Number(value)] || '';
          } else if (type === 'b') {
            value = value === '1' ? 'TRUE' : 'FALSE';
          }
        }
        if (fMatch) {
          value = `[公式: ${fMatch[1]}] = ${value}`;
        }
        cells.push({ ref: cellRef, value });
        cellsRead++;
      }
      if (cells.length > 0) {
        rows.push({ rowNum, cells });
        totalRows++;
      }
    }

    // 输出（带行号和列号）
    for (const row of rows) {
      if (cellsRead >= maxCells) {
        lines.push(`  …（已读 ${cellsRead} 单元格，超出上限）`);
        break;
      }
      const cellStrs = row.cells.map(c => `${c.ref}=${c.value}`);
      lines.push(`  行${row.rowNum}: ${cellStrs.join(' | ')}`);
    }

    if (targetSheets.length > 1 && lines.length < 10000) {
      // 继续下一个 sheet
    }
  }

  const structure = `Excel 工作簿 | ${sheetNames.length} 个工作表: ${sheetNames.map(s => s.name).join(', ')} | 已读 ${totalRows} 行 / ${cellsRead} 单元格`;
  return {
    structure,
    sheets: sheetNames.map(s => s.name),
    content: lines.join('\n'),
    totalSheets: sheetNames.length,
    totalRows,
  };
}

// ── PPTX 解析 ────────────────────────────────────────────────────

/**
 * 解析 .pptx（OOXML PowerPoint 演示文稿）。
 * 提取：幻灯片顺序、标题、正文、备注、图片引用。
 * @param {Buffer} buf
 * @param {{ slide?: number, maxSlides?: number }} [opts]
 * @returns {{ structure: string, totalSlides: number, content: string, images: string[] }}
 */
function parsePptx(buf, opts = {}) {
  const zip = parseZip(buf);
  const maxSlides = opts.maxSlides || 50;

  // 找所有幻灯片文件
  const slideFiles = [...zip.keys()]
    .filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)/)[1]);
      const nb = Number(b.match(/slide(\d+)/)[1]);
      return na - nb;
    });

  // 找所有备注文件
  const notesFiles = [...zip.keys()]
    .filter(k => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/notesSlide(\d+)/)[1]);
      const nb = Number(b.match(/notesSlide(\d+)/)[1]);
      return na - nb;
    });

  // 找图片
  const images = [...zip.keys()].filter(k => k.startsWith('ppt/media/'));

  const targetSlides = opts.slide
    ? slideFiles.filter(f => Number(f.match(/slide(\d+)/)[1]) === opts.slide)
    : slideFiles.slice(0, maxSlides);

  const lines = [];
  let totalSlides = slideFiles.length;

  for (const sf of targetSlides) {
    const slideNum = Number(sf.match(/slide(\d+)/)[1]);
    const xml = zip.get(sf).toString('utf8');
    lines.push(`\n--- 幻灯片 ${slideNum} ---`);

    // 提取文本框内容（p:txBody 或 a:txBody，取决于命名空间前缀）
    const txBodyRe = /<(?:p|a):txBody>([\s\S]*?)<\/(?:p|a):txBody>/g;
    let tm;
    while ((tm = txBodyRe.exec(xml)) !== null) {
      const text = extractPptxText(tm[1]);
      if (text.trim()) {
        lines.push(text.trim());
      }
    }

    // 备注
    if (notesFiles.length > 0) {
      // 尝试匹配对应备注
      const notesFile = `ppt/notesSlides/notesSlide${slideNum}.xml`;
      if (zip.has(notesFile)) {
        const notesXml = zip.get(notesFile).toString('utf8');
        const notesText = extractPptxText(notesXml);
        if (notesText.trim()) {
          lines.push(`  [备注]: ${notesText.trim()}`);
        }
      }
    }
  }

  const structure = `PowerPoint 演示 | ${totalSlides} 张幻灯片 | ${images.length} 张图片`;
  return { structure, totalSlides, content: lines.join('\n'), images };
}

function extractPptxText(txBodyXml) {
  const paras = txBodyXml.match(/<a:p>([\s\S]*?)<\/a:p>/g) || [];
  return paras.map(p => {
    const runs = p.match(/<a:t>([\s\S]*?)<\/a:t>/g) || [];
    return runs.map(r => r.replace(/<[^>]+>/g, '')).join('');
  }).join('\n');
}

// ── PDF 基础解析 ─────────────────────────────────────────────────

/**
 * 基础 PDF 文本提取（原生文本型 PDF）。
 * 解析：页数、页面文本流、FlateDecode 流。
 * 扫描件（无文本层）→ 标记 BLOCKED。
 * 注意：这是轻量实现，不处理复杂 CID 字体映射。
 * @param {Buffer} buf
 * @param {{ page?: number, maxPages?: number }} [opts]
 * @returns {{ structure: string, totalPages: number, content: string, isScanned: boolean }}
 */
function parsePdf(buf, opts = {}) {
  const maxPages = opts.maxPages || MAX_PDF_PAGES;
  const text = buf.toString('latin1'); // PDF 是 8-bit

  // 找所有 stream 对象
  const streams = [];
  const streamRe = /(\d+) (\d+) obj[\s\S]*?stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm;
  while ((sm = streamRe.exec(text)) !== null) {
    const streamData = sm[3];
    // 检查 /FlateDecode 过滤器
    const objStart = text.lastIndexOf('obj', sm.index);
    const objText = text.slice(objStart, sm.index);
    const isFlate = objText.includes('/FlateDecode') || objText.includes('/Filter/FlateDecode');
    streams.push({ data: Buffer.from(streamData), isFlate, offset: sm.index });
  }

  // 找页数
  const pagesMatch = text.match(/\/Count\s+(\d+)/g);
  let totalPages = 1;
  if (pagesMatch) {
    totalPages = Math.max(...pagesMatch.map(m => Number(m.match(/\d+/g)[0])));
  }

  // 提取文本（简化：从 FlateDecode 流中提取）
  const lines = [];
  let extracted = 0;
  const targetPages = opts.page ? [opts.page] : Array.from({ length: Math.min(totalPages, maxPages) }, (_, i) => i + 1);

  for (const s of streams) {
    if (!s.isFlate && !looksLikeTextStream(s.data)) continue;
    let content;
    try {
      if (s.isFlate) {
        content = zlib.inflateSync(s.data);
      } else {
        content = s.data;
      }
    } catch {
      continue;
    }

    // 提取 BT...ET 块中的文本
    const ct = content.toString('latin1');
    const btRe = /BT([\s\S]*?)ET/g;
    let bm;
    while ((bm = btRe.exec(ct)) !== null) {
      // 提取 Tj 和 TJ 操作符中的字符串
      const tjRe = /\(([^)]*)\)\s*Tj|\[(.*?)\]\s*TJ/g;
      let tjm;
      while ((tjm = tjRe.exec(bm[1])) !== null) {
        let str = tjm[1] !== undefined ? tjm[1] : extractTjArray(tjm[2]);
        str = str.replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\\\/g, '\\')
                 .replace(/\\\(/g, '(').replace(/\\\)/g, ')');
        if (str.trim()) {
          lines.push(str.trim());
          extracted++;
        }
      }
    }
  }

  // 判断是否扫描件（有页面但无文本）
  const isScanned = extracted === 0 && totalPages > 0;

  const structure = isScanned
    ? `PDF | ${totalPages} 页 | ⚠️ 扫描件（无可提取文本层）`
    : `PDF | ${totalPages} 页 | 已提取 ${extracted} 文本片段`;

  return { structure, totalPages, content: lines.join('\n'), isScanned };
}

function extractTjArray(arrStr) {
  // TJ 数组: [(text1) num (text2) num ...]
  const parts = arrStr.match(/\(([^)]*)\)/g) || [];
  return parts.map(p => p.slice(1, -1)).join('');
}

function looksLikeTextStream(buf) {
  // 检查是否包含 BT/ET 或 Tj/TJ 操作符
  const sample = buf.slice(0, 2000).toString('latin1');
  return sample.includes('BT') || sample.includes('Tj') || sample.includes('TJ');
}

// ── 文本类格式解析 ────────────────────────────────────────────────

/** 解析 CSV */
function parseCsv(text, opts = {}) {
  const lines = text.split('\n').filter(l => l.trim());
  if (lines.length === 0) return { structure: 'CSV | 空文件', content: '', totalRows: 0 };

  const delim = detectDelimiter(lines[0]);
  const headers = parseCsvLine(lines[0], delim);
  const dataRows = [];
  const maxRows = opts.maxRows || 200;
  let rowCount = 0;

  for (let i = 1; i < lines.length && rowCount < maxRows; i++) {
    const cells = parseCsvLine(lines[i], delim);
    dataRows.push(cells);
    rowCount++;
  }

  const totalRows = lines.length - 1;
  const lines_out = [];
  lines_out.push(`CSV | ${totalRows} 行 × ${headers.length} 列`);
  lines_out.push(headers.map(h => h.trim()).join(' | '));
  for (const row of dataRows) {
    lines_out.push(row.join(' | '));
  }
  if (rowCount < totalRows) {
    lines_out.push(`…（共 ${totalRows} 行，已显示 ${rowCount}）`);
  }

  return { structure: `CSV | ${totalRows} 行 × ${headers.length} 列`, content: lines_out.join('\n'), totalRows };
}

function detectDelimiter(line) {
  const counts = { ',': 0, '\t': 0, ';': 0, '|': 0 };
  for (const ch of line) {
    if (counts.hasOwnProperty(ch)) counts[ch]++;
  }
  let best = ',';
  let max = 0;
  for (const [d, c] of Object.entries(counts)) {
    if (c > max) { max = c; best = d; }
  }
  return best;
}

function parseCsvLine(line, delim) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        cells.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
  }
  cells.push(current);
  return cells;
}

/** 解析 YAML（简化：支持 key: value 和列表） */
function parseYaml(text, opts = {}) {
  const lines = text.split('\n');
  const maxLines = opts.maxLines || 500;
  const display = lines.slice(0, maxLines);
  const totalLines = lines.length;

  // 提取顶层 key
  const topKeys = [];
  for (const line of display) {
    const m = line.match(/^(\w[\w-]*):\s*(.*)/);
    if (m && !line.startsWith(' ') && !line.startsWith('#')) {
      topKeys.push(m[1]);
    }
  }

  const structure = `YAML | ${totalLines} 行 | ${topKeys.length} 顶层键: ${topKeys.slice(0, 10).join(', ')}`;
  const content = display.map((l, i) => `${String(i + 1).padStart(5)}│ ${l}`).join('\n') +
    (totalLines > maxLines ? `\n…（共 ${totalLines} 行，已显示 ${maxLines}）` : '');
  return { structure, content, totalRows: totalLines };
}

/** 解析 JSON */
function parseJson(text, opts = {}) {
  try {
    const obj = JSON.parse(text);
    const type = Array.isArray(obj) ? `数组[${obj.length}]` : typeof obj;
    const topKeys = Array.isArray(obj) ? [] : Object.keys(obj);
    const structure = `JSON | ${type} | 顶层键: ${topKeys.slice(0, 15).join(', ')}${topKeys.length > 15 ? '…' : ''}`;
    return { structure, content: text.slice(0, opts.maxChars || 8000), totalRows: text.split('\n').length };
  } catch (e) {
    return { structure: 'JSON | ⚠️ 解析失败: ' + e.message, content: text.slice(0, 2000), totalRows: text.split('\n').length };
  }
}

/** 解析 HTML（提取正文、标题、链接、表格） */
function parseHtml(text, opts = {}) {
  // 提取标题
  const title = (text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';

  // 提取 h1-h6
  const headings = [];
  const hRe = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let hm;
  while ((hm = hRe.exec(text)) !== null) {
    const level = Number(hm[1]);
    const t = hm[2].replace(/<[^>]+>/g, '').trim();
    if (t) headings.push({ level, text: t });
  }

  // 提取链接
  const links = [];
  const aRe = /<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let am;
  while ((am = aRe.exec(text)) !== null) {
    const url = am[1];
    const label = am[2].replace(/<[^>]+>/g, '').trim();
    if (label && !url.startsWith('javascript:') && !url.startsWith('#')) {
      links.push({ url, label });
    }
  }

  // 提取表格
  const tables = [];
  const tblRe = /<table[^>]*>([\s\S]*?)<\/table>/gi;
  let tm;
  while ((tm = tblRe.exec(text)) !== null) {
    const rows = [];
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rm;
    while ((rm = rowRe.exec(tm[1])) !== null) {
      const cells = [];
      const cellRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let cm;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        cells.push(cm[1].replace(/<[^>]+>/g, '').trim());
      }
      if (cells.length > 0) rows.push(cells.join(' | '));
    }
    if (rows.length > 0) tables.push(rows);
  }

  // 提取正文（去 script/style/nav/header/footer）
  let body = text
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '')
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

  const structure = `HTML | 标题: "${title.slice(0, 60)}" | ${headings.length} 标题 | ${links.length} 链接 | ${tables.length} 表格`;
  const maxChars = opts.maxChars || 8000;
  return { structure, content: body.slice(0, maxChars), totalRows: text.split('\n').length };
}

/** 解析 Markdown */
function parseMarkdown(text, opts = {}) {
  const lines = text.split('\n');
  const headings = [];
  const codeBlocks = [];
  const tables = [];
  let inCode = false;
  let inTable = false;
  let currentTable = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      inCode = !inCode;
      if (!inCode && currentTable.length > 0) {
        tables.push(currentTable);
        currentTable = [];
      }
      continue;
    }
    if (inCode) continue;

    const hMatch = line.match(/^(#{1,6})\s+(.*)/);
    if (hMatch) {
      headings.push({ level: hMatch[1].length, text: hMatch[2].trim() });
      continue;
    }

    if (line.trim().startsWith('|')) {
      inTable = true;
      const cells = line.split('|').map(c => c.trim()).filter(Boolean);
      currentTable.push(cells.join(' | '));
    } else if (inTable) {
      inTable = false;
      if (currentTable.length > 0) {
        tables.push(currentTable);
        currentTable = [];
      }
    }
  }
  if (currentTable.length > 0) tables.push(currentTable);

  const structure = `Markdown | ${lines.length} 行 | ${headings.length} 标题 | ${tables.length} 表格`;
  const maxLines = opts.maxLines || 500;
  const display = lines.slice(0, maxLines);
  const content = display.map((l, i) => `${String(i + 1).padStart(5)}│ ${l}`).join('\n') +
    (lines.length > maxLines ? `\n…（共 ${lines.length} 行，已显示 ${maxLines}）` : '');
  return { structure, content, totalRows: lines.length };
}

// ── 统一入口 ─────────────────────────────────────────────────────

/**
 * 统一文档读取入口。
 * @param {{path?: string, attachment_id?: string, session_id?: string, sheet?: string, page?: number, maxPages?: number, offset?: number, limit?: number}} args
 * @param {object} ctx
 * @returns {{content: string}}
 */
export function readDocument(args, ctx) {
  let filePath = '';
  let source = '';

  // 附件模式
  if (args.attachment_id && args.session_id) {
    const dataDir = ctx.dataDir;
    if (!dataDir) {
      return { content: '当前环境未启用附件存储。' };
    }
    const sessionId = String(args.session_id);
    if (sessionId.includes('/') || sessionId.includes('\\') || sessionId.includes('..')) {
      return { content: '拒绝：非法会话 ID。' };
    }
    const sessDir = path.join(dataDir, 'sessions', sessionId);
    const eventsFile = path.join(sessDir, 'events.jsonl');
    if (!fs.existsSync(eventsFile)) {
      return { content: '会话不存在或无事件日志。' };
    }
    // 查找附件
    const lines = fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean);
    let found = null;
    for (const ln of lines) {
      let ev;
      try { ev = JSON.parse(ln); } catch { continue; }
      if (ev.type === 'attachment.add' && ev.data?.attachment?.id === args.attachment_id &&
          ev.data.attachment.sessionId === sessionId) {
        found = ev.data.attachment;
        break;
      }
    }
    if (!found) {
      return { content: '找不到该附件。' };
    }
    const storedName = found.storedName;
    if (!storedName || storedName.includes('/') || storedName.includes('\\') || storedName.includes('..')) {
      return { content: '拒绝：附件存储名非法。' };
    }
    filePath = path.join(sessDir, 'attachments', storedName);
    source = `附件: ${found.filename}`;
  } else if (args.path) {
    // 工作区文件模式
    filePath = ctx.workspace.resolve(args.path);
    source = ctx.workspace.relative(filePath);
  } else {
    return { content: '参数错误：必须提供 path（工作区文件）或 attachment_id + session_id（附件）。' };
  }

  if (!fs.existsSync(filePath)) {
    return { content: `文件不存在：${source}` };
  }

  const stat = fs.statSync(filePath);
  if (stat.size > MAX_DOC_BYTES) {
    return { content: `文件过大（${stat.size}B > ${MAX_DOC_BYTES}B），超出文档读取上限。` };
  }

  const fileType = detectFileType(filePath);
  const limit = Math.min(Number.isInteger(args.limit) ? args.limit : DEFAULT_LIMIT, MAX_LIMIT);

  let result;
  try {
    switch (fileType) {
      case 'docx':
      case 'xlsx':
      case 'pptx': {
        const buf = fs.readFileSync(filePath);
        if (fileType === 'docx') {
          const r = parseDocx(buf);
          result = {
            content: `${source}\n${r.structure}\n\n${r.content.slice(0, limit)}` +
              (r.images.length > 0 ? `\n\n[图片引用: ${r.images.slice(0, 10).join(', ')}]` : ''),
          };
        } else if (fileType === 'xlsx') {
          const r = parseXlsx(buf, { sheet: args.sheet, maxCells: 5000 });
          result = {
            content: `${source}\n${r.structure}\n\n${r.content.slice(0, limit)}`,
          };
        } else {
          const r = parsePptx(buf, { slide: args.page, maxSlides: 50 });
          result = {
            content: `${source}\n${r.structure}\n\n${r.content.slice(0, limit)}` +
              (r.images.length > 0 ? `\n\n[图片: ${r.images.slice(0, 10).join(', ')}]` : ''),
          };
        }
        break;
      }
      case 'pdf': {
        const buf = fs.readFileSync(filePath);
        const r = parsePdf(buf, { page: args.page, maxPages: args.maxPages || MAX_PDF_PAGES });
        if (r.isScanned) {
          result = {
            content: `${source}\n${r.structure}\n\n⚠️ 此 PDF 为扫描件，无可提取的文本层。\n当前环境无 OCR 能力，无法读取扫描件内容。\n建议使用支持视觉理解的模型或 OCR 工具处理。`,
          };
        } else {
          result = {
            content: `${source}\n${r.structure}\n\n${r.content.slice(0, limit)}`,
          };
        }
        break;
      }
      case 'csv':
      case 'tsv': {
        const text = readWithEncoding(filePath);
        const r = fileType === 'csv'
          ? parseCsv(text, { maxRows: 200 })
          : { structure: `TSV | ${text.split('\n').length} 行`, content: text.slice(0, limit) };
        result = { content: `${source}\n${r.structure}\n\n${r.content.slice(0, limit)}` };
        break;
      }
      case 'json': {
        const text = readWithEncoding(filePath);
        const r = parseJson(text, { maxChars: limit });
        result = { content: `${source}\n${r.structure}\n\n${r.content}` };
        break;
      }
      case 'xml': {
        const text = readWithEncoding(filePath);
        const maxLines = Math.min(Math.ceil(limit / 40), 500);
        const display = text.split('\n').slice(0, maxLines);
        result = {
          content: `${source}\nXML | ${text.split('\n').length} 行\n\n` +
            display.map((l, i) => `${String(i + 1).padStart(5)}│ ${l}`).join('\n'),
        };
        break;
      }
      case 'yaml': {
        const text = readWithEncoding(filePath);
        const r = parseYaml(text, { maxLines: Math.ceil(limit / 40) });
        result = { content: `${source}\n${r.structure}\n\n${r.content}` };
        break;
      }
      case 'html': {
        const text = readWithEncoding(filePath);
        const r = parseHtml(text, { maxChars: limit });
        result = { content: `${source}\n${r.structure}\n\n${r.content}` };
        break;
      }
      case 'markdown': {
        const text = readWithEncoding(filePath);
        const r = parseMarkdown(text, { maxLines: Math.ceil(limit / 40) });
        result = { content: `${source}\n${r.structure}\n\n${r.content}` };
        break;
      }
      case 'image': {
        // 图片：返回元数据，视觉理解由模型 API 的 image_url 协议处理
        const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
        const ext = path.extname(filePath).toLowerCase();
        const mime = mimeMap[ext] || 'image/' + ext.slice(1);
        result = {
          content: `${source}\n图片文件 | ${mime} | ${stat.size}B\n\n图片内容通过视觉模型 API 的 image_url 协议传递给模型，不在此文本工具中展开。`,
        };
        break;
      }
      case 'txt':
      case 'log':
      case 'source':
      case 'unknown':
      default: {
        // 纯文本 / 源码 / 日志：编码感知读取
        const text = readWithEncoding(filePath);
        const allLines = text.split('\n');
        const offset = Math.max(0, Number.isInteger(args.offset) ? args.offset : 0);
        const startLine = Math.floor(offset / 80) + 1; // 粗估：每行约 80 字符
        const maxLines = Math.min(Math.ceil(limit / 50), 500);
        const start = Math.max(0, startLine - 1);
        const slice = allLines.slice(start, start + maxLines);
        const numbered = slice.map((l, i) => `${String(start + i + 1).padStart(5)}│ ${l}`).join('\n');
        const footer = start + maxLines < allLines.length
          ? `\n…（共 ${allLines.length} 行，已显示 ${start + 1}-${start + slice.length}）`
          : `\n（文件结束，共 ${allLines.length} 行）`;
        result = {
          content: `${source}\n文本 | ${allLines.length} 行 | ${stat.size}B | ${fileType === 'unknown' ? '未知类型' : fileType}\n\n${numbered}${footer}`,
        };
        break;
      }
    }
  } catch (e) {
    return {
      content: `${source}\n解析失败：${e.message}\n\n文件类型: ${fileType}，大小: ${stat.size}B`,
    };
  }

  return result;
}

// ── 注册 ─────────────────────────────────────────────────────────

export function registerDocumentTools(registry) {
  registry.register({
    name: 'read_document',
    description:
      '读取文档文件（自动识别格式）。支持: txt/md/html/csv/tsv/json/xml/yaml/log/源码/' +
      'docx/xlsx/pptx/pdf/图片。' +
      '工作区文件用 path；用户附件用 attachment_id + session_id。' +
      'Excel 可指定 sheet（工作表名）；PDF 可指定 page（页码）。' +
      '大文件自动分段，用 offset/limit 继续读取。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '工作区相对路径（与 attachment_id 二选一）' },
        attachment_id: { type: 'string', description: '附件 UUID（用户上传的文件）' },
        session_id: { type: 'string', description: '附件所属会话 ID' },
        sheet: { type: 'string', description: 'Excel 工作表名（可选，默认全部）' },
        page: { type: 'integer', description: 'PDF 页码或 PPT 幻灯片号（可选）' },
        max_pages: { type: 'integer', description: 'PDF 最多读取页数（默认 200）' },
        offset: { type: 'integer', description: '起始字符偏移（用于分段读取）' },
        limit: { type: 'integer', description: '最多读取字符数（默认 8000，上限 50000）' },
      },
      required: [],
    },
    sideEffect: false,
    timeoutMs: 30000,
    handler: readDocument,
  });
}
