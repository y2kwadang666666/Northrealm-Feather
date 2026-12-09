/**
 * WO-040 P10: 文档解析能力验收测试。
 * 创建真实结构的测试文件，通过 readDocument 工具读取，验证解析正确性。
 * 覆盖: TXT(编码) / Markdown / HTML / CSV / JSON / XML / YAML / DOCX / XLSX / PPTX / PDF / 图片
 * 零第三方依赖，纯 Node 内置模块。
 */

import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { test, describe } from 'node:test';

import {
  detectFileType,
  readWithEncoding,
  readDocument,
} from '../../tools/document.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-doc-'));

// ── 工具：创建最小有效 OOXML 文件 ─────────────────────────────────

/** 创建最小 ZIP 文件（含指定条目），用于测试 DOCX/XLSX/PPTX 解析 */
function createMinimalZip(entries) {
  // entries: [{ name, content: Buffer }]
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const contentBuf = e.content;

    // Local File Header
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0); // signature
    lfh.writeUInt16LE(20, 4);         // version
    lfh.writeUInt16LE(0, 6);          // flags
    lfh.writeUInt16LE(0, 8);          // compression: stored
    lfh.writeUInt16LE(0, 10);         // mod time
    lfh.writeUInt16LE(0, 12);         // mod date
    // CRC32
    lfh.writeUInt32LE(crc32(contentBuf), 14);
    lfh.writeUInt32LE(contentBuf.length, 18); // compressed size
    lfh.writeUInt32LE(contentBuf.length, 22); // uncompressed size
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);          // extra length
    nameBuf.copy(lfh, 30);

    localParts.push(lfh, contentBuf);

    // Central Directory Header
    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);  // signature
    cdh.writeUInt16LE(20, 4);          // version made
    cdh.writeUInt16LE(20, 6);          // version needed
    cdh.writeUInt16LE(0, 8);           // flags
    cdh.writeUInt16LE(0, 10);          // compression
    cdh.writeUInt16LE(0, 12);          // mod time
    cdh.writeUInt16LE(0, 14);          // mod date
    cdh.writeUInt32LE(crc32(contentBuf), 16);
    cdh.writeUInt32LE(contentBuf.length, 20);
    cdh.writeUInt32LE(contentBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);          // extra
    cdh.writeUInt16LE(0, 32);          // comment
    cdh.writeUInt16LE(0, 34);          // disk
    cdh.writeUInt16LE(0, 36);          // internal attrs
    cdh.writeUInt32LE(0, 38);          // external attrs
    cdh.writeUInt32LE(offset, 42);     // local header offset
    nameBuf.copy(cdh, 46);

    centralParts.push(cdh);
    offset += lfh.length + contentBuf.length;
  }

  const cdStart = offset;
  const cdBuf = Buffer.concat(centralParts);

  // End of Central Directory
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);            // disk
  eocd.writeUInt16LE(0, 6);            // cd disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);           // comment length

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

// CRC32 实现
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** 创建最小 DOCX */
function createMinimalDocx() {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>项目需求文档</w:t></w:r></w:p>
<w:p><w:r><w:t>本段落描述产品目标。产品目标是提升用户工作效率。</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>功能需求</w:t></w:r></w:p>
<w:p><w:r><w:t>功能一：数据导入。支持 CSV 和 Excel 格式。</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>字段</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>类型</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>string</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
</w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return createMinimalZip([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes) },
    { name: '_rels/.rels', content: Buffer.from(rels) },
    { name: 'word/document.xml', content: Buffer.from(docXml) },
  ]);
}

/** 创建最小 XLSX */
function createMinimalXlsx() {
  const wbXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
<sheet name="数据" sheetId="1" r:id="rId1"/>
<sheet name="配置" sheetId="2" r:id="rId2"/>
</sheets>
</workbook>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  const ssXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
<si><t>姓名</t></si>
<si><t>年龄</t></si>
<si><t>张三</t></si>
<si><t>李四</t></si>
</sst>`;

  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>28</v></c></row>
<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>32</v></c></row>
</sheetData>
</worksheet>`;

  const sheet2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>100</v></c></row>
</sheetData>
</worksheet>`;

  return createMinimalZip([
    { name: '[Content_Types].xml', content: Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>') },
    { name: '_rels/.rels', content: Buffer.from('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
    { name: 'xl/workbook.xml', content: Buffer.from(wbXml) },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(rels) },
    { name: 'xl/sharedStrings.xml', content: Buffer.from(ssXml) },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(sheet1) },
    { name: 'xl/worksheets/sheet2.xml', content: Buffer.from(sheet2) },
  ]);
}

/** 创建最小 PPTX */
function createMinimalPptx() {
  const slide1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld>
<p:spTree>
<p:sp>
<p:nvSpPr><p:cNvPr id="1" name="Title 1"/></p:nvSpPr>
<p:spPr/>
<p:txBody>
<a:bodyPr/>
<a:p><a:r><a:t>产品介绍</a:t></a:r></a:p>
</p:txBody>
</p:sp>
<p:sp>
<p:nvSpPr><p:cNvPr id="2" name="Content 2"/></p:nvSpPr>
<p:spPr/>
<p:txBody>
<a:bodyPr/>
<a:p><a:r><a:t>这是第一张幻灯片的正文内容</a:t></a:r></a:p>
</p:txBody>
</p:sp>
</p:spTree>
</p:cSld>
</p:sld>`;

  const slide2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld>
<p:spTree>
<p:sp>
<p:nvSpPr><p:cNvPr id="1" name="Title 1"/></p:nvSpPr>
<p:spPr/>
<p:txBody>
<a:bodyPr/>
<a:p><a:r><a:t>技术架构</a:t></a:r></a:p>
</p:txBody>
</p:sp>
</p:spTree>
</p:cSld>
</p:sld>`;

  return createMinimalZip([
    { name: '[Content_Types].xml', content: Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>') },
    { name: '_rels/.rels', content: Buffer.from('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>') },
    { name: 'ppt/slides/slide1.xml', content: Buffer.from(slide1) },
    { name: 'ppt/slides/slide2.xml', content: Buffer.from(slide2) },
  ]);
}

/** 创建最小 PDF（原生文本型）*/
function createMinimalPdf() {
  // 构建简单 PDF：1 页，包含 "Hello PDF" 文本
  const objects = [];
  let objNum = 0;
  const offsets = [];

  const addObject = (content) => {
    objNum++;
    offsets.push(objNum);
    objects.push(`${objNum} 0 obj\n${content}\nendobj\n`);
    return objNum;
  };

  // Catalog
  const catalogId = addObject(`<< /Type /Catalog /Pages 2 0 R >>`);
  // Pages
  const pagesId = addObject(`<< /Type /Pages /Kids [3 0 R] /Count 1 >>`);
  // Page
  const pageId = addObject(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`);
  // Content stream: "Hello PDF"
  const text = 'Hello PDF';
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const contentId = addObject(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  // Font
  const fontId = addObject(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);

  // 组装 PDF
  let pdf = '%PDF-1.4\n';
  const bodyStart = pdf.length;
  const body = objects.join('');
  pdf += body;

  // xref table
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objNum + 1}\n`;
  pdf += '0000000000 65535 f \n';
  // 简化 xref：所有条目指向同一位置（测试解析不依赖 xref 准确性）
  for (let i = 1; i <= objNum; i++) {
    pdf += `0000000001 00000 n \n`;
  }

  // trailer
  pdf += `trailer\n<< /Size ${objNum + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

// ── 测试 ─────────────────────────────────────────────────────────

describe('WO-040 P10: 文档解析能力验收', () => {

  test('DOC-01: 中文 TXT (UTF-8)', () => {
    const f = path.join(TMP, 'doc01-utf8.txt');
    fs.writeFileSync(f, '北境灵羽是一个通用 AI Agent 系统。\n它支持文档解析、图片理解和代码开发。', 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('北境灵羽'), '应包含中文内容');
    assert.ok(r.content.includes('UTF-8') || r.content.includes('txt') || r.content.includes('文本'), '应识别为文本');
  });

  test('DOC-01b: 中文 TXT (UTF-8 BOM)', () => {
    const f = path.join(TMP, 'doc01b-bom.txt');
    fs.writeFileSync(f, Buffer.concat([
      Buffer.from([0xEF, 0xBB, 0xBF]), // UTF-8 BOM
      Buffer.from('BOM 文件测试内容', 'utf8'),
    ]));
    const text = readWithEncoding(f);
    assert.ok(!text.startsWith('\uFEFF'), 'BOM 应被去除');
    assert.ok(text.includes('BOM 文件测试内容'));
  });

  test('DOC-01c: 中文 TXT (UTF-16 LE)', () => {
    const f = path.join(TMP, 'doc01c-utf16.txt');
    const content = 'UTF-16 编码测试';
    const buf = Buffer.concat([
      Buffer.from([0xFF, 0xFE]), // UTF-16 LE BOM
      Buffer.from(content, 'utf16le'),
    ]);
    fs.writeFileSync(f, buf);
    const text = readWithEncoding(f);
    assert.ok(text.includes('UTF-16 编码测试'), '应正确解码 UTF-16 LE');
  });

  test('DOC-02: Markdown 含表格和代码', () => {
    const f = path.join(TMP, 'doc02.md');
    const md = `# 项目说明

这是 Markdown 文档。

## 功能列表

| 功能 | 状态 |
|------|------|
| 文档解析 | 已实现 |
| 图片理解 | 开发中 |

\`\`\`python
def hello():
    print("hello")
\`\`\`
`;
    fs.writeFileSync(f, md, 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('Markdown'), '应识别为 Markdown');
    assert.ok(r.content.includes('功能列表'), '应包含标题');
  });

  test('DOC-03: HTML 技术文档', () => {
    const f = path.join(TMP, 'doc03.html');
    const html = `<!DOCTYPE html>
<html>
<head><title>API 参考文档</title></head>
<body>
<h1>API 参考</h1>
<h2>用户接口</h2>
<p>GET /api/users 获取用户列表</p>
<table><tr><th>ID</th><th>名称</th></tr><tr><td>1</td><td>张三</td></tr></table>
<a href="/docs">文档链接</a>
</body>
</html>`;
    fs.writeFileSync(f, html, 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('API 参考'), '应提取标题');
    assert.ok(r.content.includes('HTML'), '应识别为 HTML');
  });

  test('DOC-04: CSV 数据', () => {
    const f = path.join(TMP, 'doc04.csv');
    const csv = 'name,age,city\n张三,28,北京\n李四,32,上海\n王五,25,广州\n';
    fs.writeFileSync(f, csv, 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('CSV'), '应识别为 CSV');
    assert.ok(r.content.includes('张三'), '应包含数据');
    assert.ok(r.content.includes('3'), '应报告行数');
  });

  test('DOC-05: JSON 结构化数据', () => {
    const f = path.join(TMP, 'doc05.json');
    const json = JSON.stringify({ name: '灵羽', version: '0.7.1', features: ['文档', '图片', '代码'] }, null, 2);
    fs.writeFileSync(f, json, 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('JSON'), '应识别为 JSON');
    assert.ok(r.content.includes('灵羽'), '应包含内容');
  });

  test('DOC-06: YAML 配置', () => {
    const f = path.join(TMP, 'doc06.yaml');
    const yaml = 'app:\n  name: feather\n  version: 0.7.1\nmodels:\n  - name: qwen\n    size: 9b\n';
    fs.writeFileSync(f, yaml, 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('YAML'), '应识别为 YAML');
    assert.ok(r.content.includes('feather'), '应包含内容');
  });

  test('DOC-07: DOCX Word 文档', () => {
    const f = path.join(TMP, 'doc07.docx');
    fs.writeFileSync(f, createMinimalDocx());
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('Word'), '应识别为 Word');
    assert.ok(r.content.includes('项目需求文档'), '应提取标题');
    assert.ok(r.content.includes('功能需求'), '应提取二级标题');
    assert.ok(r.content.includes('表格'), '应报告表格数');
  });

  test('DOC-08: XLSX Excel 工作簿', () => {
    const f = path.join(TMP, 'doc08.xlsx');
    fs.writeFileSync(f, createMinimalXlsx());
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('Excel'), '应识别为 Excel');
    assert.ok(r.content.includes('数据'), '应包含工作表名');
    assert.ok(r.content.includes('配置'), '应包含第二个工作表');
    assert.ok(r.content.includes('张三'), '应包含单元格数据');
  });

  test('DOC-09: XLSX 指定工作表', () => {
    const f = path.join(TMP, 'doc09.xlsx');
    fs.writeFileSync(f, createMinimalXlsx());
    const r = readDocument({ path: f, sheet: '配置' }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('配置'), '应读取指定工作表');
    assert.ok(r.content.includes('100'), '应包含该表数据');
  });

  test('DOC-10: PPTX 演示文稿', () => {
    const f = path.join(TMP, 'doc10.pptx');
    fs.writeFileSync(f, createMinimalPptx());
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('PowerPoint'), '应识别为 PowerPoint');
    assert.ok(r.content.includes('产品介绍'), '应提取第一张幻灯片标题');
    assert.ok(r.content.includes('技术架构'), '应提取第二张幻灯片标题');
    assert.ok(r.content.includes('2'), '应报告幻灯片总数');
  });

  test('DOC-11: PDF 原生文本', () => {
    const f = path.join(TMP, 'doc11.pdf');
    fs.writeFileSync(f, createMinimalPdf());
    const type = detectFileType(f);
    assert.equal(type, 'pdf', '应识别为 PDF');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('PDF'), '应报告 PDF 信息');
  });

  test('DOC-12: 图片文件识别', () => {
    const f = path.join(TMP, 'doc12.png');
    // 最小 PNG: 1x1 透明像素
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    );
    fs.writeFileSync(f, png);
    const type = detectFileType(f);
    assert.equal(type, 'image', '应识别为图片');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('图片'), '应返回图片元数据');
  });

  test('DOC-13: 文件类型检测', () => {
    const checks = [
      ['test.txt', 'txt'],
      ['test.md', 'markdown'],
      ['test.html', 'html'],
      ['test.csv', 'csv'],
      ['test.json', 'json'],
      ['test.xml', 'xml'],
      ['test.yaml', 'yaml'],
      ['test.log', 'log'],
      ['test.py', 'source'],
      ['test.js', 'source'],
      ['test.docx', 'docx'],
      ['test.xlsx', 'xlsx'],
      ['test.pptx', 'pptx'],
      ['test.pdf', 'pdf'],
      ['test.png', 'image'],
      ['test.jpg', 'image'],
    ];
    for (const [name, expected] of checks) {
      const f = path.join(TMP, name);
      fs.writeFileSync(f, 'x');
      const detected = detectFileType(f);
      assert.equal(detected, expected, `${name} → ${detected} (expected ${expected})`);
    }
  });

  test('DOC-14: 损坏文件不崩溃', () => {
    const f = path.join(TMP, 'doc14-corrupt.docx');
    fs.writeFileSync(f, Buffer.from('not a zip file at all'));
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.length > 0, '应返回非空结果');
    // 不应抛异常
  });

  test('DOC-15: 不存在的文件', () => {
    const r = readDocument({ path: '/nonexistent/file.txt' }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('不存在'), '应报告文件不存在');
  });

  test('DOC-16: 中文文件名', () => {
    const f = path.join(TMP, '中文文档.txt');
    fs.writeFileSync(f, '中文文件测试', 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('中文文件测试'), '应正确读取中文文件名');
  });

  test('DOC-17: 空文件', () => {
    const f = path.join(TMP, 'doc17-empty.txt');
    fs.writeFileSync(f, '');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.length > 0, '应返回非空（至少文件信息）');
  });

  test('DOC-18: XML 文档', () => {
    const f = path.join(TMP, 'doc18.xml');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <app name="feather" version="0.7.1"/>
  <server port="3000" host="127.0.0.1"/>
</config>`;
    fs.writeFileSync(f, xml, 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('XML'), '应识别为 XML');
    assert.ok(r.content.includes('feather'), '应包含内容');
  });

  test('DOC-19: 日志文件', () => {
    const f = path.join(TMP, 'doc19.log');
    const log = '2026-12-10 10:00:00 INFO Server started\n2026-12-10 10:00:01 INFO Port 3000\n2026-12-10 10:00:05 WARN High memory usage\n';
    fs.writeFileSync(f, log, 'utf8');
    const r = readDocument({ path: f }, { workspace: { resolve: (p) => p, relative: (p) => p } });
    assert.ok(r.content.includes('Server started'), '应包含日志内容');
  });

});

// ── 清理 ─────────────────────────────────────────────────────────
process.on('exit', () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
});
