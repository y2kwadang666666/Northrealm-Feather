// Document reading: extracts text and structure from Word, Excel, PowerPoint, and PDF files.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ToolOutcome } from '../core/contracts.mjs';

const MAX_DOC_BYTES = 50 * 1024 * 1024;
const DEFAULT_LIMIT = 8000;
const MAX_LIMIT = 50000;
const MAX_SHEET_CELLS = 5000;
const MAX_PDF_PAGES = 200;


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

  if (extMap[ext]) {
    if (['docx', 'xlsx', 'pptx'].includes(extMap[ext])) {
      try {
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(4);
        fs.readSync(fd, buf, 0, 4, 0);
        fs.closeSync(fd);
        if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
          return extMap[ext];
        }
        return extMap[ext];
      } catch {
        return extMap[ext];
      }
    }
    if (extMap[ext] === 'pdf') {
      try {
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(5);
        fs.readSync(fd, buf, 0, 5, 0);
        fs.closeSync(fd);
        if (buf.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
        return 'pdf';
      } catch {
        return 'pdf';
      }
    }
    return extMap[ext];
  }

  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8);
    const n = fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);
    if (n >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) return 'binary';
    if (n >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
    if (n >= 2 && buf[0] === 0xFF && buf[1] === 0xD8) return 'image';
    if (n >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image';
    if (n >= 6 && buf.toString('ascii', 0, 4) === 'GIF8') return 'image';
    if (n >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) return 'unknown';
    if (n >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return 'unknown';
  } catch { /* ignore */ }

  return 'unknown';
}


export function readWithEncoding(filePath) {
  const buf = fs.readFileSync(filePath);

  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return buf.slice(3).toString('utf8');
  }

  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    return buf.slice(2).toString('utf16le');
  }

  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }

  try {
    const text = buf.toString('utf8');
    if (!text.includes('\uFFFD')) {
      return text;
    }
  } catch { /* fall through */ }

  try {
    const decoder = new TextDecoder('gb18030');
    return decoder.decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}


export function parseZip(buf) {
  const entries = new Map();

  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return entries;

  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdCount = buf.readUInt16LE(eocdOffset + 10);

  let ptr = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;

    const compressionMethod = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);

    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;

    const raw = buf.slice(dataStart, dataStart + compressedSize);

    try {
      let content;
      if (compressionMethod === 0) {
        content = raw;
      } else if (compressionMethod === 8) {
        try {
          content = zlib.inflateRawSync(raw);
        } catch {
          content = zlib.inflateSync(raw);
        }
      } else {
        continue;
      }
      entries.set(name, content);
    } catch {
    }
  }

  return entries;
}


function xmlText(xml) {
  let text = xml.replace(/<\?xml[^?]*\?>\s*/g, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
             .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

function xmlTag(xml, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
  const results = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    results.push(m[1]);
  }
  return results;
}

function xmlTagWithAttr(xml, tag, attrName) {
  const re = new RegExp(`<${tag}[^>]*${attrName}="([^"]*)"[^>]*>`, 'gi');
  const results = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    results.push({ value: m[1], index: m.index });
  }
  return results;
}


function parseDocx(buf) {
  const zip = parseZip(buf);
  const docXml = zip.get('word/document.xml');
  if (!docXml) return { structure: '（无法解析）', content: '', images: [], tableCount: 0 };

  const xml = docXml.toString('utf8');

  const paragraphs = [];
  const pRe = /<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g;
  let pm;
  while ((pm = pRe.exec(xml)) !== null) {
    const pXml = pm[0];
    const styleMatch = pXml.match(/<w:pStyle[^>]*w:val="([^"]*)"/);
    const style = styleMatch ? styleMatch[1] : '';
    const text = extractDocxParagraphText(pXml);
    if (text.trim()) {
      const level = headingLevel(style);
      paragraphs.push({ text: text.trim(), level, isTable: false });
    }
  }

  const tableCount = (xml.match(/<w:tbl>/g) || []).length;

  const images = [];
  const imgRelRe = /<w:drawing[\s\S]*?<wp:docPr[^>]*id="(\d+)"[^>]*name="([^"]*)"/g;
  let im;
  while ((im = imgRelRe.exec(xml)) !== null) {
    images.push(im[2] || `image_${im[1]}`);
  }
  const relsXml = zip.get('word/_rels/document.xml.rels');
  if (relsXml) {
    const relsText = relsXml.toString('utf8');
    const imgRelRe2 = /<Relationship[^>]*Type="[^"]*image"[^>]*Target="([^"]*)"/g;
    let rm;
    while ((rm = imgRelRe2.exec(relsText)) !== null) {
      images.push(rm[1]);
    }
  }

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
  if (/标题1|一级标题/.test(style)) return 1;
  if (/标题2|二级标题/.test(style)) return 2;
  if (/标题3|三级标题/.test(style)) return 3;
  return 0;
}


export function parseXlsx(buf, opts = {}) {
  const zip = parseZip(buf);
  const maxCells = opts.maxCells || MAX_SHEET_CELLS;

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

  const ssXml = (zip.get('xl/sharedStrings.xml') || Buffer.from('')).toString('utf8');
  const sharedStrings = [];
  const siRe = /<si>([\s\S]*?)<\/si>/g;
  let sim;
  while ((sim = siRe.exec(ssXml)) !== null) {
    const texts = sim[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) || [];
    sharedStrings.push(texts.map(t => t.replace(/<[^>]+>/g, '')).join(''));
  }

  const relsXml = (zip.get('xl/_rels/workbook.xml.rels') || Buffer.from('')).toString('utf8');
  const relMap = new Map();
  const relRe = /<Relationship[^>]*Id="(rId\d+)"[^>]*Target="([^"]*)"/g;
  let rm2;
  while ((rm2 = relRe.exec(relsXml)) !== null) {
    relMap.set(rm2[1], rm2[2]);
  }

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

    for (const row of rows) {
      if (cellsRead >= maxCells) {
        lines.push(`  …（已读 ${cellsRead} 单元格，超出上限）`);
        break;
      }
      const cellStrs = row.cells.map(c => `${c.ref}=${c.value}`);
      lines.push(`  行${row.rowNum}: ${cellStrs.join(' | ')}`);
    }

    if (targetSheets.length > 1 && lines.length < 10000) {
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


function parsePptx(buf, opts = {}) {
  const zip = parseZip(buf);
  const maxSlides = opts.maxSlides || 50;

  const slideFiles = [...zip.keys()]
    .filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)/)[1]);
      const nb = Number(b.match(/slide(\d+)/)[1]);
      return na - nb;
    });

  const notesFiles = [...zip.keys()]
    .filter(k => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/notesSlide(\d+)/)[1]);
      const nb = Number(b.match(/notesSlide(\d+)/)[1]);
      return na - nb;
    });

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

    const txBodyRe = /<(?:p|a):txBody>([\s\S]*?)<\/(?:p|a):txBody>/g;
    let tm;
    while ((tm = txBodyRe.exec(xml)) !== null) {
      const text = extractPptxText(tm[1]);
      if (text.trim()) {
        lines.push(text.trim());
      }
    }

    if (notesFiles.length > 0) {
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


function parsePdf(buf, opts = {}) {
  const maxPages = opts.maxPages || MAX_PDF_PAGES;
  const text = buf.toString('latin1');

  const streams = [];
  const streamRe = /(\d+) (\d+) obj[\s\S]*?stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm;
  while ((sm = streamRe.exec(text)) !== null) {
    const streamData = sm[3];
    const objStart = text.lastIndexOf('obj', sm.index);
    const objText = text.slice(objStart, sm.index);
    const isFlate = objText.includes('/FlateDecode') || objText.includes('/Filter/FlateDecode');
    streams.push({ data: Buffer.from(streamData), isFlate, offset: sm.index });
  }

  const pagesMatch = text.match(/\/Count\s+(\d+)/g);
  let totalPages = 1;
  if (pagesMatch) {
    totalPages = Math.max(...pagesMatch.map(m => Number(m.match(/\d+/g)[0])));
  }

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

    const ct = content.toString('latin1');
    const btRe = /BT([\s\S]*?)ET/g;
    let bm;
    while ((bm = btRe.exec(ct)) !== null) {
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

  const isScanned = extracted === 0 && totalPages > 0;

  const structure = isScanned
    ? `PDF | ${totalPages} 页 | ⚠️ 扫描件（无可提取文本层）`
    : `PDF | ${totalPages} 页 | 已提取 ${extracted} 文本片段`;

  return { structure, totalPages, content: lines.join('\n'), isScanned };
}

function extractTjArray(arrStr) {
  const parts = arrStr.match(/\(([^)]*)\)/g) || [];
  return parts.map(p => p.slice(1, -1)).join('');
}

function looksLikeTextStream(buf) {
  const sample = buf.slice(0, 2000).toString('latin1');
  return sample.includes('BT') || sample.includes('Tj') || sample.includes('TJ');
}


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

function parseYaml(text, opts = {}) {
  const lines = text.split('\n');
  const maxLines = opts.maxLines || 500;
  const display = lines.slice(0, maxLines);
  const totalLines = lines.length;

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

function parseHtml(text, opts = {}) {
  const title = (text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';

  const headings = [];
  const hRe = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let hm;
  while ((hm = hRe.exec(text)) !== null) {
    const level = Number(hm[1]);
    const t = hm[2].replace(/<[^>]+>/g, '').trim();
    if (t) headings.push({ level, text: t });
  }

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


export function readDocument(args, ctx) {
  let filePath = '';
  let source = '';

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
        const text = readWithEncoding(filePath);
        const allLines = text.split('\n');
        const offset = Math.max(0, Number.isInteger(args.offset) ? args.offset : 0);
        const startLine = Math.floor(offset / 80) + 1;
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
