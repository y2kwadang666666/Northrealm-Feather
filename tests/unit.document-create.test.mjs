/**
 * 【做什么】create_document 工具独立单元测试：覆盖 DOCX/XLSX/PPTX/MD/HTML 五种格式的正例、负例、安全边界。
 * 【为什么存在】WO-040-R3 P1：文档生成工具此前无正式独立测试（只有 project-doc 集成测试覆盖）。
 * 【如何实现】
 * - 使用临时目录（os.tmpdir + mkdtempSync）作为 workspace，测试结束后可靠清理
 * - 直接调用 createDocument 函数（不经 registry），检查实际文件结构及内容
 * - 图片使用真实小 PNG buffer（1x1 红色像素），不用 /tmp 绝对路径
 * - 所有测试独立，不依赖执行顺序
 * 【与谁关联】tools/document-create.mjs、tools/registry.mjs、runtime/paths.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';

import { createDocument, modifyWordDoc } from '../tools/document-create.mjs';
import { parseZip } from '../tools/document.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

// ── 测试基础设施 ─────────────────────────────────────────────────────

function makeTempDir(prefix = 'feather-doc-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return root;
}

function cleanup(root) {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
}

function makeCtx(root) {
  return { workspace: createWorkspaceGuard(root) };
}

/** 生成一个 1×1 红色 PNG 的 buffer（用于图片嵌入测试） */
function makeTestPng() {
  // 最小合法 PNG：8-byte signature + IHDR + IDAT (1x1 red pixel) + IEND
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // IHDR: width=1, height=1, bitDepth=8, colorType=2 (RGB), compression=0, filter=0, interlace=0
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1, 0);   // width
  ihdrData.writeUInt32BE(1, 4);   // height
  ihdrData[8] = 8;                // bit depth
  ihdrData[9] = 2;                // color type: RGB
  ihdrData[10] = 0;               // compression
  ihdrData[11] = 0;               // filter
  ihdrData[12] = 0;               // interlace
  const ihdr = makeChunk('IHDR', ihdrData);

  // Raw pixel data: filter byte (0) + R(255) + G(0) + B(0)
  const rawPixel = Buffer.from([0, 255, 0, 0]);
  const compressed = zlib.deflateSync(rawPixel);
  const idat = makeChunk('IDAT', compressed);
  const iend = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcData = Buffer.concat([typeBuf, data]);
  const crc = crc32(crcData);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xEDB88320 & (-(crc & 1)));
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** 读取文件并验证是合法 ZIP（OOXML 文件都是 ZIP 格式） */
function assertValidZip(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 4, `File too small to be a ZIP: ${buf.length} bytes`);
  // ZIP magic: PK\x03\x04
  assert.equal(buf[0], 0x50, 'ZIP magic byte 0');
  assert.equal(buf[1], 0x4b, 'ZIP magic byte 1');
}


// ── 1. 参数校验（负例）─────────────────────────────────────────────

test('DOC-01: 缺少 format → FAILED', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({ output: 'test.docx' }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /参数错误|format/);
  } finally { cleanup(root); }
});

test('DOC-02: 缺少 output → FAILED', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({ format: 'docx' }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /参数错误|output/);
  } finally { cleanup(root); }
});

test('DOC-03: 不支持的格式 → FAILED', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({ format: 'pdf', output: 'test.pdf' }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /不支持的格式/);
  } finally { cleanup(root); }
});

test('DOC-04: 空 spec 不崩溃', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({ format: 'md', output: 'empty.md' }, ctx);
    assert.ok(result.path, 'Should produce a path');
    assert.ok(fs.existsSync(result.path), 'File should exist');
  } finally { cleanup(root); }
});

// ── 2. DOCX 生成 ────────────────────────────────────────────────────

test('DOC-10: 基本 DOCX 生成', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'basic.docx',
      title: '测试文档',
      subtitle: '副标题',
      paragraphs: ['第一段内容。', '第二段内容。'],
    }, ctx);
    assert.ok(result.path, 'Has path');
    assert.ok(fs.existsSync(result.path), 'File exists');
    assertValidZip(result.path);
    const stat = fs.statSync(result.path);
    assert.ok(stat.size > 1000, `DOCX should be >1KB, got ${stat.size}`);
  } finally { cleanup(root); }
});

test('DOC-11: DOCX 多级标题', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'headings.docx',
      title: '主标题',
      sections: [
        { heading: '一级章节', level: 1, paragraphs: ['章节内容 A'] },
        { heading: '二级章节', level: 2, paragraphs: ['章节内容 B'] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-12: DOCX 段落 + 列表', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'lists.docx',
      title: '列表测试',
      paragraphs: ['引导段落'],
      sections: [
        { heading: '项目列表', level: 1, bullets: ['项目一', '项目二', '项目三'] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-13: DOCX 表格', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'table.docx',
      title: '表格测试',
      tables: [
        { headers: ['姓名', '年龄', '城市'], rows: [['张三', 30, '北京'], ['李四', 25, '上海']] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-14: DOCX 单张图片嵌入', async () => {
  const root = makeTempDir();
  try {
    const pngBuf = makeTestPng();
    const imgPath = path.join(root, 'test.png');
    fs.writeFileSync(imgPath, pngBuf);

    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'with-image.docx',
      title: '图片测试',
      sections: [
        { heading: '图片章节', level: 1, images: [{ path: 'test.png', caption: '测试图片', width: 200, height: 200 }] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    const stat = fs.statSync(result.path);
    // DOCX with image should be larger than without
    assert.ok(stat.size > 2000, `DOCX with image should be >2KB, got ${stat.size}`);
  } finally { cleanup(root); }
});

test('DOC-15: DOCX 多张图片', async () => {
  const root = makeTempDir();
  try {
    for (let i = 1; i <= 3; i++) {
      fs.writeFileSync(path.join(root, `img${i}.png`), makeTestPng());
    }
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'multi-image.docx',
      title: '多图测试',
      sections: [
        {
          heading: '图片展示', level: 1,
          images: [
            { path: 'img1.png', width: 150, height: 150 },
            { path: 'img2.png', width: 150, height: 150 },
            { path: 'img3.png', width: 150, height: 150 },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-16: DOCX 中文内容', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'chinese.docx',
      title: '中文测试文档',
      paragraphs: ['这是一段包含中文、数字123、特殊字符©®™、标点符号！@#￥%……&*的文本。'],
      sections: [
        { heading: '中文标题', level: 1, paragraphs: ['中文段落内容，包含英文 mix 和数字 42。'] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-17: DOCX 特殊字符', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'special.docx',
      title: 'Special <chars> & "quotes"',
      paragraphs: ['Line with <angle> brackets & ampersand "quotes" and \'single\' quotes.'],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-18: DOCX 多页文档', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const sections = [];
    for (let i = 1; i <= 10; i++) {
      sections.push({
        heading: `章节 ${i}`,
        level: 1,
        paragraphs: Array.from({ length: 5 }, (_, j) => `这是章节 ${i} 的第 ${j + 1} 段内容。`),
      });
    }
    const result = await createDocument({
      format: 'docx',
      output: 'multi-page.docx',
      title: '多页文档',
      sections,
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    const stat = fs.statSync(result.path);
    assert.ok(stat.size > 3000, `Multi-page DOCX should be >3KB, got ${stat.size}`);
  } finally { cleanup(root); }
});

test('DOC-19: DOCX 页眉页脚', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'header-footer.docx',
      title: '页眉页脚测试',
      header: '保密文档 - 内部使用',
      paragraphs: ['正文内容。'],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

// ── 3. XLSX 生成 ────────────────────────────────────────────────────

test('DOC-20: 基本 XLSX 生成', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'basic.xlsx',
      sheets: [
        { name: '数据表', headers: ['A', 'B', 'C'], rows: [[1, 2, 3], [4, 5, 6]] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-21: XLSX 多工作表', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'multi-sheet.xlsx',
      sheets: [
        { name: 'Sheet1', headers: ['X', 'Y'], rows: [[1, 2], [3, 4]] },
        { name: 'Sheet2', headers: ['A', 'B'], rows: [['a', 'b'], ['c', 'd']] },
        { name: 'Sheet3', headers: ['Name', 'Value'], rows: [['x', 10], ['y', 20]] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-22: XLSX 公式', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'formulas.xlsx',
      sheets: [
        {
          name: '计算',
          headers: ['项目', '数量', '单价', '合计'],
          rows: [[10, 5, 50], [20, 3, 60]],
          formulas: [
            { cell: 'D2', formula: '=B2*C2' },
            { cell: 'D3', formula: '=B3*C3' },
            { cell: 'D5', formula: '=SUM(D2:D3)' },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-23: XLSX 合并单元格', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'merge.xlsx',
      sheets: [
        {
          name: '合并',
          headers: ['A', 'B', 'C'],
          rows: [[1, 2, 3], [4, 5, 6]],
          merges: ['A1:C1'],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-24: XLSX 冻结窗格', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'freeze.xlsx',
      sheets: [
        {
          name: '冻结',
          headers: ['列1', '列2', '列3'],
          rows: Array.from({ length: 10 }, (_, i) => [i, i * 2, i * 3]),
          freeze: 1,
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-25: XLSX 条件格式', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'conditional.xlsx',
      sheets: [
        {
          name: '条件',
          headers: ['分数'],
          rows: [[90], [80], [70], [60]],
          conditionalFormats: [
            {
              sqref: 'A2:A5',
              rules: [
                {
                  priority: 1,
                  type: 'expression',
                  formulae: ['$A2>=80'],
                  style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFC6EFCE' } } },
                },
              ],
            },
          ],
        },
      ],
    }, ctx);
    assert.ok(result.path, 'Has path');
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-26: XLSX 原生柱状图（OOXML chart part）', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'chart.xlsx',
      sheets: [
        {
          name: '图表',
          headers: ['月份', '销售额'],
          rows: [['1月', 100], ['2月', 150], ['3月', 130]],
          charts: [
            {
              type: 'bar',
              title: '月度销售',
              categories: ['1月', '2月', '3月'],
              series: [{ name: '销售额', data: [100, 150, 130] }],
              width: 500,
              height: 350,
            },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    // 验证原生 chart part 存在（不是 PNG 图片）
    const zip = parseZip(fs.readFileSync(result.path));
    const chartParts = [...zip.keys()].filter(k => /^xl\/charts\/chart\d+\.xml$/.test(k));
    assert.ok(chartParts.length > 0, 'Should have a native chart part');
    const chartXml = zip.get(chartParts[0]).toString('utf8');
    assert.match(chartXml, /c:barChart/, 'chart part should contain barChart');
    assert.match(chartXml, /c:ser/, 'chart part should contain series');
    // drawing + rels 关系链完整
    assert.ok(zip.has('xl/drawings/drawing1.xml'), 'drawing part should exist');
    assert.ok(zip.has('xl/drawings/_rels/drawing1.xml.rels'), 'drawing rels should exist');
    // [Content_Types] 含 chart override
    const ct = zip.get('[Content_Types].xml').toString('utf8');
    assert.match(ct, /chart\d+\.xml/, 'Content_Types should declare chart part');
  } finally { cleanup(root); }
});

test('DOC-130: XLSX 图表关系链完整（worksheet.rels 含 drawing 关系）', async () => {
  // 【根因回归】R6 缺陷：ExcelJS 写 worksheet .rels 为自闭合 <Relationships .../>，
  // 旧代码用 replace(/<\/Relationships>$/) 要求闭合标签 → 替换静默失败 → drawing
  // 关系从未注入 → sheet 的 <drawing r:id="rId1"/> 指向不存在的 rId1 → Excel COM
  // 看不到任何 ChartObject。本测试断言关系链每个环节都真实存在。
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'relchain.xlsx',
      sheets: [
        {
          name: '数据',
          headers: ['月份', '销售额'],
          rows: [['1月', 100], ['2月', 150], ['3月', 130]],
          charts: [
            {
              type: 'bar',
              title: '月度销售',
              categories: ['1月', '2月', '3月'],
              series: [{ name: '销售额', data: [100, 150, 130] }],
              row: 5,
              col: 1,
            },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    const zip = parseZip(fs.readFileSync(result.path));

    // ① worksheet XML 声明了 <drawing r:id="rId1"/>
    const sheetXml = zip.get('xl/worksheets/sheet1.xml').toString('utf8');
    assert.match(sheetXml, /<drawing\s+r:id="rId1"\s*\/>/, 'sheet must declare drawing reference');

    // ② worksheet .rels 必须含 rId1 → drawing1.xml 的关系（这是修复点：此前为空骨架）
    const wsRels = zip.get('xl/worksheets/_rels/sheet1.xml.rels').toString('utf8');
    assert.match(wsRels, /Id="rId1"[^>]*Target="\.\.\/drawings\/drawing1\.xml"/,
      'worksheet .rels MUST contain rId1 -> drawing1.xml relationship (was missing in R6)');

    // ③ drawing .rels 必须含 rId2 → chart1.xml 的关系
    const drawRels = zip.get('xl/drawings/_rels/drawing1.xml.rels').toString('utf8');
    assert.match(drawRels, /Id="rId2"[^>]*Target="\.\.\/charts\/chart1\.xml"/,
      'drawing .rels must contain rId2 -> chart1.xml relationship');

    // ④ [Content_Types] 声明了 chart 与 drawing 两个 part
    const ct = zip.get('[Content_Types].xml').toString('utf8');
    assert.match(ct, /PartName="\/xl\/charts\/chart1\.xml"/, 'Content_Types must declare chart part');
    assert.match(ct, /PartName="\/xl\/drawings\/drawing1\.xml"/, 'Content_Types must declare drawing part');

    // ⑤ chart part 的数据引用指向真实 sheet（'数据'!B2）
    const chartXml = zip.get('xl/charts/chart1.xml').toString('utf8');
    assert.match(chartXml, /'数据'!\$?B2/, 'chart data reference must point to real sheet cells');
  } finally { cleanup(root); }
});

test('DOC-131: XLSX 多工作表图表各自引用独立 drawing（不串用）', async () => {
  // 多 sheet 场景：每个 sheet 的 .rels 必须指向各自的 drawing，且 drawing 数 == 图表数
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'multisheet-rels.xlsx',
      sheets: [
        {
          name: 'Q1',
          headers: ['月份', '销售额'],
          rows: [['1月', 300], ['2月', 350], ['3月', 420]],
          charts: [
            { type: 'bar', title: 'Q1销售', categories: ['1月', '2月', '3月'], series: [{ name: '销售额', data: [300, 350, 420] }], row: 4, col: 1 },
          ],
        },
        {
          name: 'Q2',
          headers: ['月份', '销售额'],
          rows: [['4月', 500], ['5月', 480], ['6月', 560]],
          charts: [
            { type: 'line', title: 'Q2销售', categories: ['4月', '5月', '6月'], series: [{ name: '销售额', data: [500, 480, 560] }], row: 4, col: 1 },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    const zip = parseZip(fs.readFileSync(result.path));

    // 两个 sheet 各有一个 drawing 关系，且指向不同的 drawing part
    const rels1 = zip.get('xl/worksheets/_rels/sheet1.xml.rels').toString('utf8');
    const rels2 = zip.get('xl/worksheets/_rels/sheet2.xml.rels').toString('utf8');
    assert.match(rels1, /Target="\.\.\/drawings\/drawing1\.xml"/, 'sheet1 must reference drawing1');
    assert.match(rels2, /Target="\.\.\/drawings\/drawing2\.xml"/, 'sheet2 must reference drawing2');

    // 两个 chart part 都存在
    assert.ok(zip.has('xl/charts/chart1.xml'), 'chart1 must exist');
    assert.ok(zip.has('xl/charts/chart2.xml'), 'chart2 must exist');
  } finally { cleanup(root); }
});

test('DOC-132: XLSX 同工作表多图表共享一个 drawing，全部 chart 关系链完整', async () => {
  // 同 sheet 双图表：旧实现按 sheetNum 写 drawing 会覆盖前一个，导致第一个
  // chart 的 drawing 关系丢失（孤儿 part）。修复后：同一 sheet 只写一个 drawing
  // part（含多个 <xdr:graphicFrame>），每个 chart 用独立 rId 指向自己的 chart part。
  // 此测试锁住"同工作表多图表"场景，防止未来回归为"仅最后一个图可见"。
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'same-sheet-multi-chart.xlsx',
      sheets: [
        {
          name: '数据',
          headers: ['品类', 'A', 'B'],
          rows: [['x', 1, 2], ['y', 3, 4]],
          charts: [
            { type: 'bar', title: '图1', categories: ['x', 'y'], series: [{ name: 'A', data: [1, 3] }], row: 4, col: 0 },
            { type: 'line', title: '图2', categories: ['x', 'y'], series: [{ name: 'B', data: [2, 4] }], row: 4, col: 4 },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    const zip = parseZip(fs.readFileSync(result.path));

    // 两个 chart part 都存在
    assert.ok(zip.has('xl/charts/chart1.xml'), 'chart1 must exist');
    assert.ok(zip.has('xl/charts/chart2.xml'), 'chart2 must exist');

    // 同 sheet 只允许一个 drawing part（不允许被覆盖）
    const drawingParts = [...zip.keys()].filter(k => /^xl\/drawings\/drawing\d+\.xml$/.test(k));
    assert.equal(drawingParts.length, 1, 'same-sheet charts must share one drawing part, got: ' + drawingParts.join(','));

    // drawing.rels 必须含 rId2→chart1 和 rId3→chart2 两条关系
    const drwRels = zip.get('xl/drawings/_rels/drawing1.xml.rels').toString('utf8');
    assert.match(drwRels, /Id="rId2"[^>]*Target="\.\.\/charts\/chart1\.xml"/, 'rId2 must point to chart1');
    assert.match(drwRels, /Id="rId3"[^>]*Target="\.\.\/charts\/chart2\.xml"/, 'rId3 must point to chart2');
    // rId 唯一性：不应出现重复 Id
    const rids = drwRels.match(/Id="(rId\d+)"/g) || [];
    assert.equal(new Set(rids).size, rids.length, 'drawing rels rId must be unique: ' + rids.join(','));

    // drawing part 必须含 2 个 graphicFrame
    const drw = zip.get('xl/drawings/drawing1.xml').toString('utf8');
    const frames = (drw.match(/<xdr:graphicFrame>/g) || []).length;
    assert.equal(frames, 2, 'drawing must hold 2 graphicFrame for 2 charts, got ' + frames);

    // worksheet 仍通过单个 rId1 引用该 drawing
    const wsRels = zip.get('xl/worksheets/_rels/sheet1.xml.rels').toString('utf8');
    assert.match(wsRels, /Id="rId1"[^>]*Target="\.\.\/drawings\/drawing1\.xml"/, 'sheet1 must reference drawing1 via rId1');
    const s1 = zip.get('xl/worksheets/sheet1.xml').toString('utf8');
    assert.match(s1, /<drawing r:id="rId1"\/>/, 'sheet1.xml must declare <drawing r:id="rId1"/>');

    // Content_Types 两个 chart 都必须声明（不能孤儿）
    const ct = zip.get('[Content_Types].xml').toString('utf8');
    assert.match(ct, /PartName="\/xl\/charts\/chart1\.xml"/, 'chart1 must be in Content_Types');
    assert.match(ct, /PartName="\/xl\/charts\/chart2\.xml"/, 'chart2 must be in Content_Types');
  } finally { cleanup(root); }
});

test('DOC-26b: XLSX 折线图 + 饼图（多类型）', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'multi-chart.xlsx',
      sheets: [
        {
          name: '数据',
          headers: ['品类', '占比'],
          rows: [['A', 30], ['B', 50], ['C', 20]],
          charts: [
            { type: 'line', title: '趋势', categories: ['A', 'B', 'C'], series: [{ name: '值', data: [30, 50, 20] }], row: 5, col: 0 },
            { type: 'pie', title: '占比', categories: ['A', 'B', 'C'], series: [{ name: '占比', data: [30, 50, 20] }], row: 5, col: 4 },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    const zip = parseZip(fs.readFileSync(result.path));
    const chartParts = [...zip.keys()].filter(k => /^xl\/charts\/chart\d+\.xml$/.test(k)).sort();
    assert.equal(chartParts.length, 2, 'Should have 2 chart parts');
    const lineXml = zip.get(chartParts[0]).toString('utf8');
    const pieXml = zip.get(chartParts[1]).toString('utf8');
    assert.match(lineXml, /c:lineChart/, 'first chart should be line');
    assert.match(lineXml, /c:catAx/, 'line chart needs category axis');
    assert.match(lineXml, /c:valAx/, 'line chart needs value axis');
    assert.match(pieXml, /c:pieChart/, 'second chart should be pie');
    assert.match(pieXml, /c:showPercent/, 'pie chart shows percentages');
    assert.doesNotMatch(pieXml, /c:catAx/, 'pie chart has no axes');
  } finally { cleanup(root); }
});

test('DOC-26c: XLSX 图表数据引用指向真实单元格', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'ref.xlsx',
      sheets: [
        {
          name: 'S',
          headers: ['x', 'y'],
          rows: [[1, 10], [2, 20], [3, 30]],
          charts: [{ type: 'bar', title: 'T', categories: [1, 2, 3], series: [{ name: 'y', data: [10, 20, 30] }], row: 5, col: 5 }],
        },
      ],
    }, ctx);
    const zip = parseZip(fs.readFileSync(result.path));
    const chartXml = zip.get('xl/charts/chart1.xml').toString('utf8');
    // 数据引用应指向分类列与系列列（G/H 列，因为 col=5 是 0-based F，catCol=F=6 列 → F2:F4）
    const refs = [...chartXml.matchAll(/<c:f>([^<]+)<\/c:f>/g)].map(m => m[1]);
    assert.ok(refs.length >= 3, 'chart should reference cat + val ranges');
    // 至少有一个引用形如 列号2:列号4
    assert.ok(refs.some(r => /\$?[A-Z]+2:\$?[A-Z]+4/.test(r)), 'should have row range reference');
  } finally { cleanup(root); }
});

test('DOC-26d: XLSX 静态图表（native:false 向后兼容）', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'static-chart.xlsx',
      sheets: [
        {
          name: 'S',
          headers: ['x', 'y'],
          rows: [[1, 10], [2, 20]],
          charts: [{ type: 'bar', title: 'T', categories: [1, 2], series: [{ name: 'y', data: [10, 20] }], native: false }],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    const zip = parseZip(fs.readFileSync(result.path));
    // 静态图表：不应有 chart part，但应有 media 图片
    const chartParts = [...zip.keys()].filter(k => /^xl\/charts\/chart\d+\.xml$/.test(k));
    assert.equal(chartParts.length, 0, 'static chart should NOT have chart part');
  } finally { cleanup(root); }
});

test('DOC-27: XLSX 中文内容', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'xlsx',
      output: 'chinese.xlsx',
      sheets: [
        { name: '中文表', headers: ['姓名', '部门', '薪资'], rows: [['张三', '技术部', 15000], ['李四', '市场部', 12000]] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

// ── 4. PPTX 生成 ────────────────────────────────────────────────────

test('DOC-30: 基本 PPTX 生成', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'pptx',
      output: 'basic.pptx',
      slides: [
        { title: '标题页', subtitle: '副标题' },
        { title: '内容页', body: ['要点一', '要点二', '要点三'] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-31: PPTX 多页幻灯片', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const slides = [
      { title: '封面', subtitle: '演示文稿' },
      { title: '目录', body: ['第一章', '第二章', '第三章'] },
      { title: '数据分析', body: ['数据点 A', '数据点 B'] },
      { title: '总结', body: ['结论一', '结论二'] },
    ];
    const result = await createDocument({
      format: 'pptx',
      output: 'multi.pptx',
      slides,
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-32: PPTX 卡片布局', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'pptx',
      output: 'cards.pptx',
      slides: [
        {
          title: '卡片布局',
          cards: [
            { title: '卡片一', text: '内容一', bgColor: 'EBF5FF' },
            { title: '卡片二', text: '内容二', bgColor: 'F0FFF4' },
            { title: '卡片三', text: '内容三', bgColor: 'FFFBEB' },
            { title: '卡片四', text: '内容四', bgColor: 'FEF2F2' },
          ],
        },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-33: PPTX 图片嵌入', async () => {
  const root = makeTempDir();
  try {
    fs.writeFileSync(path.join(root, 'slide-img.png'), makeTestPng());
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'pptx',
      output: 'img.pptx',
      slides: [
        { title: '图片页', images: [{ path: 'slide-img.png', x: 1, y: 2, w: 5, h: 3 }] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-34: PPTX 中文内容', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'pptx',
      output: 'chinese.pptx',
      slides: [
        { title: '中文标题', subtitle: '中文副标题', body: ['中文要点一', '中文要点二'] },
      ],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-35: PPTX 16:9 和 4:3', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);

    const r16 = await createDocument({
      format: 'pptx', output: 'widescreen.pptx', aspect: '16:9',
      slides: [{ title: '16:9 宽屏' }],
    }, ctx);
    assert.ok(fs.existsSync(r16.path));

    const r43 = await createDocument({
      format: 'pptx', output: 'standard.pptx', aspect: '4:3',
      slides: [{ title: '4:3 标准' }],
    }, ctx);
    assert.ok(fs.existsSync(r43.path));
  } finally { cleanup(root); }
});

// ── 5. Markdown 生成 ────────────────────────────────────────────────

test('DOC-40: 基本 MD 生成', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'md',
      output: 'basic.md',
      title: 'Markdown 测试',
      paragraphs: ['第一段。', '第二段。'],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /# Markdown 测试/);
    assert.match(content, /第一段/);
  } finally { cleanup(root); }
});

test('DOC-41: MD 表格', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'md',
      output: 'table.md',
      title: '表格',
      tables: [
        { headers: ['A', 'B'], rows: [[1, 2], [3, 4]] },
      ],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /\| A \| B \|/);
    assert.match(content, /\| 1 \| 2 \|/);
  } finally { cleanup(root); }
});

test('DOC-42: MD 代码块', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'md',
      output: 'code.md',
      title: '代码',
      sections: [
        { heading: '示例', level: 1, code: { lang: 'js', content: 'console.log("hello");' } },
      ],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /```js/);
    assert.match(content, /console\.log/);
  } finally { cleanup(root); }
});

test('DOC-43: MD 列表', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'md',
      output: 'list.md',
      title: '列表',
      sections: [
        { heading: '项目', level: 1, bullets: ['甲', '乙', '丙'] },
      ],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /- 甲/);
    assert.match(content, /- 乙/);
  } finally { cleanup(root); }
});

test('DOC-44: MD 特殊字符', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'md',
      output: 'special.md',
      title: 'Special <chars> & "quotes"',
      paragraphs: ['Text with <angle> & "quotes" and \'single\'.'],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.ok(content.length > 0);
  } finally { cleanup(root); }
});

// ── 6. HTML 生成 ────────────────────────────────────────────────────

test('DOC-50: 基本 HTML 生成', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'html',
      output: 'basic.html',
      title: 'HTML 测试',
      subtitle: '副标题',
      paragraphs: ['第一段内容。'],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /<!DOCTYPE html>/);
    assert.match(content, /<html/);
    assert.match(content, /HTML 测试/);
    assert.match(content, /<meta name="viewport"/);
  } finally { cleanup(root); }
});

test('DOC-51: HTML 响应式布局', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'html',
      output: 'responsive.html',
      title: '响应式',
      sections: [
        { heading: '章节', level: 1, paragraphs: ['内容'] },
      ],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /@media/);
    assert.match(content, /max-width/);
  } finally { cleanup(root); }
});

test('DOC-52: HTML 表格', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'html',
      output: 'table.html',
      title: '表格',
      tables: [
        { headers: ['Name', 'Value'], rows: [['A', 1], ['B', 2]] },
      ],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /<table/);
    assert.match(content, />Name</);
    assert.match(content, />A</);
    assert.match(content, /<thead/);
    assert.match(content, /<tbody/);
  } finally { cleanup(root); }
});

test('DOC-53: HTML 无外部 CDN', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'html',
      output: 'nocdn.html',
      title: 'No CDN',
      paragraphs: ['内容'],
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    // Should NOT reference any external CDN or stylesheet
    assert.doesNotMatch(content, /cdn\./i);
    assert.doesNotMatch(content, /unpkg\.com/i);
    assert.doesNotMatch(content, /cdnjs/i);
  } finally { cleanup(root); }
});

// ── 8b. 多源综合报告（GEN-12）────────────────────────────────────────

test('DOC-80: 多源 MD+XLSX 综合报告', async () => {
  const root = makeTempDir();
  try {
    // 准备源文件
    fs.writeFileSync(path.join(root, 'report.md'), '# 项目报告\n\n这是项目概述。\n\n## 背景\n\n项目背景描述。\n');
    // 简单 XLSX
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Data');
    ws.addRow(['Item', 'Qty']);
    ws.addRow(['A', 10]);
    ws.addRow(['B', 20]);
    fs.writeFileSync(path.join(root, 'data.xlsx'), await wb.xlsx.writeBuffer());

    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'combined.docx',
      sources: ['report.md', 'data.xlsx'],
    }, ctx);
    assert.ok(result.path, 'Has path');
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    const stat = fs.statSync(result.path);
    assert.ok(stat.size > 2000, `Combined DOCX should be >2KB, got ${stat.size}`);
  } finally { cleanup(root); }
});

test('DOC-81: 多源含缺失文件不崩溃', async () => {
  const root = makeTempDir();
  try {
    fs.writeFileSync(path.join(root, 'exist.md'), '# 项目概述\n\n这是项目背景描述。\n');
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'md',
      output: 'partial.md',
      sources: ['exist.md', 'nonexistent.md'],
    }, ctx);
    assert.ok(result.path);
    const content = fs.readFileSync(result.path, 'utf8');
    // Source title becomes the merged report title, so the body paragraph is what we check
    assert.match(content, /这是项目背景描述/);
    assert.match(content, /缺失/);
    assert.match(content, /nonexistent/);
    // The source summary should mention the existing file
    assert.match(content, /exist\.md/);
  } finally { cleanup(root); }
});

test('DOC-82: 多源含图片', async () => {
  const root = makeTempDir();
  try {
    fs.writeFileSync(path.join(root, 'img.png'), makeTestPng());
    fs.writeFileSync(path.join(root, 'text.md'), '# 图文报告\n\n正文。\n');
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'with-img.docx',
      sources: ['text.md', 'img.png'],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

// ── WO-040-R4 P3：GEN-12 多附件综合报告质量审计 ─────────────────────

test('DOC-110: 多源 MD+DOCX+XLSX+PDF+图片 全类型整合', async () => {
  const root = makeTempDir();
  try {
    // MD 源
    fs.writeFileSync(path.join(root, 'bg.md'), '# 背景\n\n收入目标 500 万。\n\n## 市场\n客户 100 家。\n');
    // DOCX 源
    await createDocument({ format: 'docx', output: 'plan.docx', title: '方案', paragraphs: ['预算 300 万。'] }, makeCtx(root));
    // XLSX 源
    await createDocument({ format: 'xlsx', output: 'data.xlsx', sheets: [{ name: '经营', headers: ['月份', '收入'], rows: [['1月', 120], ['2月', 135]] }] }, makeCtx(root));
    // PDF 源（含文本层）
    const pdf = [
      '%PDF-1.4',
      '1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj',
      '2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj',
      '3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>> endobj',
      '4 0 obj <</Length 60>> stream\nBT /F1 12 Tf 72 700 Td (Supplementary note) Tj ET\nendstream endobj',
      '5 0 obj <</Type/Font/Subtype/Type1/BaseFont/Helvetica>> endobj',
      'trailer <</Root 1 0 R/Size 6>>',
    ].join('\n');
    fs.writeFileSync(path.join(root, 'note.pdf'), pdf);
    // 图片源
    fs.writeFileSync(path.join(root, 'photo.png'), makeTestPng());

    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx', output: 'report.docx', title: '综合报告',
      sources: ['bg.md', 'plan.docx', 'data.xlsx', 'note.pdf', 'photo.png'],
    }, ctx);
    assert.ok(result.path);
    assertValidZip(result.path);

    // 验证：各源内容都被提取
    const { readDocument } = await import('../tools/document.mjs');
    const txt = readDocument({ path: result.path }, ctx).content;
    assert.match(txt, /500/, 'MD data present');
    assert.match(txt, /100/, 'MD market data present');
    assert.match(txt, /300/, 'DOCX data present');
    assert.match(txt, /120|135/, 'XLSX data present');
    assert.match(txt, /Supplementary note/, 'PDF text extracted');
    // 来源标注
    assert.match(txt, /5 个来源|综合了/, 'source count annotated');
  } finally { cleanup(root); }
});

test('DOC-111: 多源 DOCX 源元数据过滤（不污染报告）', async () => {
  const root = makeTempDir();
  try {
    await createDocument({ format: 'docx', output: 'src.docx', title: '源文档', paragraphs: ['真实正文内容。'] }, makeCtx(root));
    fs.writeFileSync(path.join(root, 'x.md'), '# 标题\n\n另一段。\n');
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx', output: 'r.docx', title: '报告',
      sources: ['src.docx', 'x.md'],
    }, ctx);
    const { readDocument } = await import('../tools/document.mjs');
    const txt = readDocument({ path: result.path }, ctx).content;
    // DOCX 源的 read_document 元数据行（"src.docx / Word 文档 | N 段落"）不应进报告
    // 注意：报告文件本身的 read_document 会输出 "r.docx / Word 文档 | ..." 前缀，
    // 但我们检查的是 src.docx 的内容不应带其元数据
    assert.ok(txt.includes('真实正文内容。'), 'real content present');
    // src.docx 的元数据不应以 "# src.docx 摘要\nsrc.docx\nWord 文档 |" 形式出现
    const srcBlock = txt.split('src.docx 摘要')[1] || '';
    assert.ok(!srcBlock.trimStart().startsWith('src.docx'), 'src.docx metadata prefix filtered');
    assert.ok(!/Word 文档 \|/.test(srcBlock), 'no Word-doc metadata in src block');
  } finally { cleanup(root); }
});

test('DOC-112: 多源数据冲突保留（不擅自合并/修改数字）', async () => {
  const root = makeTempDir();
  try {
    // 两个源给出不同数字：MD 说 100 万，XLSX 说 120 万
    fs.writeFileSync(path.join(root, 'a.md'), '# A\n\n预算 100 万。\n');
    await createDocument({ format: 'xlsx', output: 'b.xlsx', sheets: [{ name: 'B', headers: ['项目', '预算'], rows: [['B项目', 120]] }] }, makeCtx(root));
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx', output: 'c.docx', title: '冲突测试',
      sources: ['a.md', 'b.xlsx'],
    }, ctx);
    const { readDocument } = await import('../tools/document.mjs');
    const txt = readDocument({ path: result.path }, ctx).content;
    // 两个数字都保留（各自标注来源），不擅自选择其一
    assert.match(txt, /100/, 'MD value 100 preserved');
    assert.match(txt, /120/, 'XLSX value 120 preserved');
  } finally { cleanup(root); }
});

// ── 7. 文档转换（source 参数）───────────────────────────────────────

test('DOC-60: MD→DOCX 转换（GEN-09）', async () => {
  const root = makeTempDir();
  try {
    const mdContent = `# 转换测试文档

这是引言段落。

## 第一章

第一段内容。
第二段内容。

- 要点一
- 要点二

## 第二章

表格数据：

| 列A | 列B |
|-----|-----|
| 1   | 2   |
| 3   | 4   |
`;
    fs.writeFileSync(path.join(root, 'source.md'), mdContent);

    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'converted.docx',
      source: 'source.md',
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    const stat = fs.statSync(result.path);
    assert.ok(stat.size > 2000, `Converted DOCX should be >2KB, got ${stat.size}`);
  } finally { cleanup(root); }
});

test('DOC-61: MD→HTML 转换', async () => {
  const root = makeTempDir();
  try {
    const mdContent = `# HTML 转换测试

正文段落。

## 章节

内容。
`;
    fs.writeFileSync(path.join(root, 'source.md'), mdContent);

    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'html',
      output: 'converted.html',
      source: 'source.md',
    }, ctx);
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /<!DOCTYPE html>/);
    assert.match(content, /HTML 转换测试/);
  } finally { cleanup(root); }
});

test('DOC-62: 不存在的 source 文件 → FAILED', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'out.docx',
      source: 'nonexistent.md',
    }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /不存在/);
  } finally { cleanup(root); }
});

// ── 8. 安全与异常 ───────────────────────────────────────────────────

test('DOC-70: 不存在的图片路径不崩溃', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'docx',
      output: 'missing-img.docx',
      title: '缺失图片',
      sections: [
        { heading: '图片', level: 1, images: [{ path: 'nonexistent.png', width: 100, height: 100 }] },
      ],
    }, ctx);
    // Should not crash; image failure should be handled gracefully
    assert.ok(fs.existsSync(result.path));
  } finally { cleanup(root); }
});

test('DOC-71: 输出路径穿越被阻止', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await createDocument({
      format: 'md',
      output: '../../etc/passwd.md',
      title: 'Path traversal',
    }, ctx);
    // workspace.resolve should reject or contain the path
    if (result.path) {
      const resolved = fs.realpathSync(result.path);
      const rootResolved = fs.realpathSync(root);
      assert.ok(
        resolved.startsWith(rootResolved),
        `Output path escaped workspace: ${resolved} not under ${rootResolved}`
      );
    }
  } finally { cleanup(root); }
});

test('DOC-72: 已存在文件 — 不崩溃（覆盖写入）', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const outPath = path.join(root, 'existing.md');
    fs.writeFileSync(outPath, 'original content');

    const result = await createDocument({
      format: 'md',
      output: 'existing.md',
      title: '覆盖测试',
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    const content = fs.readFileSync(result.path, 'utf8');
    assert.match(content, /覆盖测试/);
  } finally { cleanup(root); }
});

test('DOC-73: 大型文档不超时', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const sections = Array.from({ length: 20 }, (_, i) => ({
      heading: `章节 ${i + 1}`,
      level: 1,
      paragraphs: Array.from({ length: 10 }, (_, j) => `这是章节 ${i + 1} 的第 ${j + 1} 段较长内容，用于测试大型文档的性能和稳定性。`),
      bullets: ['要点 A', '要点 B'],
    }));
    const start = Date.now();
    const result = await createDocument({
      format: 'docx',
      output: 'large.docx',
      title: '大型文档',
      sections,
    }, ctx);
    const elapsed = Date.now() - start;
    assert.ok(fs.existsSync(result.path));
    assert.ok(elapsed < 30000, `Large doc took ${elapsed}ms, should be <30s`);
  } finally { cleanup(root); }
});

test('DOC-74: XLSX 大量行', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const rows = Array.from({ length: 500 }, (_, i) => [i, i * 2, i * 3]);
    const result = await createDocument({
      format: 'xlsx',
      output: 'large-xlsx.xlsx',
      sheets: [{ name: '数据', headers: ['A', 'B', 'C'], rows }],
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-75: PPTX 大量幻灯片', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const slides = Array.from({ length: 20 }, (_, i) => ({
      title: `幻灯片 ${i + 1}`,
      body: [`要点 ${i + 1} A`, `要点 ${i + 1} B`],
    }));
    const result = await createDocument({
      format: 'pptx',
      output: 'large-pptx.pptx',
      slides,
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

// ── 9. 修改现有 Word 文档（GEN-13）─────────────────────────────────

test('DOC-90: 修改 Word — 替换段落文本', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'docx',
      output: 'original.docx',
      title: '原文档',
      paragraphs: ['这是要被替换的旧内容。', '这段保持不变。'],
    }, ctx);

    const result = await modifyWordDoc({
      input: 'original.docx',
      output: 'modified.docx',
      mode: 'replace',
      searchText: '这是要被替换的旧内容。',
      replaceText: '这是替换后的新内容。',
    }, ctx);
    if (!result.path) {
      // If replace failed (e.g. text not found due to XML splitting), fall back to append
      console.error('replace failed:', result.content, result.error);
    }
    assert.ok(result.path, `Has output path. Got: ${JSON.stringify(result)}`);
    assert.ok(fs.existsSync(result.path), 'Output file exists');
    assertValidZip(result.path);
    assert.ok(fs.existsSync(path.join(root, 'original.docx')), 'Original still exists');
  } finally { cleanup(root); }
});

test('DOC-91: 修改 Word — 追加新段落', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'docx',
      output: 'base.docx',
      title: '基础文档',
      paragraphs: ['原始段落一。'],
    }, ctx);

    const result = await modifyWordDoc({
      input: 'base.docx',
      output: 'appended.docx',
      mode: 'append',
      text: '这是追加的新段落。',
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
    // Note: ZIP compression can make the output slightly smaller than the original
    // even after adding content. We verify the file is valid and different.
    assert.notEqual(
      fs.statSync(result.path).size,
      fs.statSync(path.join(root, 'base.docx')).size,
      'Appended file should differ from base'
    );
  } finally { cleanup(root); }
});

test('DOC-92: 修改 Word — 追加新标题', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'docx',
      output: 'h.docx',
      title: '标题文档',
      paragraphs: ['内容。'],
    }, ctx);

    const result = await modifyWordDoc({
      input: 'h.docx',
      output: 'h2.docx',
      mode: 'append',
      heading: '新增章节',
      level: 1,
    }, ctx);
    assert.ok(fs.existsSync(result.path));
    assertValidZip(result.path);
  } finally { cleanup(root); }
});

test('DOC-93: 修改 Word — 禁止覆盖原始文件', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'docx',
      output: 'same.docx',
      title: '测试',
      paragraphs: ['内容'],
    }, ctx);

    const result = await modifyWordDoc({
      input: 'same.docx',
      output: 'same.docx',
      mode: 'append',
      text: 'x',
    }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /禁止覆盖/);
  } finally { cleanup(root); }
});

test('DOC-94: 修改 Word — 未找到目标文本', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'docx',
      output: 'nf.docx',
      title: '测试',
      paragraphs: ['这段文字存在。'],
    }, ctx);

    const result = await modifyWordDoc({
      input: 'nf.docx',
      output: 'nf-out.docx',
      mode: 'replace',
      searchText: '不存在的文字',
      replaceText: '替换',
    }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /未找到/);
  } finally { cleanup(root); }
});

test('DOC-95: 修改 Word — 不存在的源文件', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const result = await modifyWordDoc({
      input: 'nonexistent.docx',
      output: 'out.docx',
      mode: 'append',
      text: 'x',
    }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /不存在/);
  } finally { cleanup(root); }
});

// ── WO-040-R4 P2：GEN-13 修改 Word 深度安全审计 ─────────────────────

test('DOC-100: 修改 Word — 含 XML 特殊字符的文本替换', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'docx', output: 'sp.docx',
      paragraphs: ['数据: 100% & 50<50 比较。', '第二段。'],
    }, ctx);
    const result = await modifyWordDoc({
      input: 'sp.docx', output: 'sp-out.docx',
      mode: 'replace',
      searchText: '100% & 50<50 比较。',
      replaceText: '90% & 40<40 新值。',
    }, ctx);
    assert.ok(result.path, 'should produce output on success');
    const xml = parseZip(fs.readFileSync(result.path)).get('word/document.xml').toString('utf8');
    assert.ok(xml.includes('90% &amp; 40&lt;40 新值。'), 'new text escaped correctly');
    assert.ok(!xml.includes('100% &amp; 50&lt;50'), 'old text gone');
    assert.ok(xml.includes('第二段。'), 'other paragraph preserved');
    assert.ok(xml.includes('</w:body>'), 'XML well-formed');
    // 原文件未被覆盖
    const orig = parseZip(fs.readFileSync(path.join(root, 'sp.docx'))).get('word/document.xml').toString('utf8');
    assert.ok(orig.includes('100% &amp; 50&lt;50'), 'original file intact');
  } finally { cleanup(root); }
});

test('DOC-101: 修改 Word — 含正则元字符的搜索词（字面匹配）', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'docx', output: 're.docx',
      paragraphs: ['价格: 9.99*10 元。', 'x。'],
    }, ctx);
    const result = await modifyWordDoc({
      input: 're.docx', output: 're-out.docx',
      mode: 'replace',
      searchText: '9.99*10 元。',
      replaceText: '9.99*20 元。',
    }, ctx);
    assert.ok(result.path, 'should produce output on success');
    const xml = parseZip(fs.readFileSync(result.path)).get('word/document.xml').toString('utf8');
    assert.ok(xml.includes('9.99*20 元。'), 'replaced');
    assert.ok(xml.includes('x。'), 'other preserved');
  } finally { cleanup(root); }
});

test('DOC-102: 修改 Word — 复杂文档结构保留（图片/表格/页眉页脚）', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    // 1x1 红色 PNG
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwAEhgXawf+UqQD/AFc9bAqFAAAAAElFTkSuQmCC', 'base64');
    fs.writeFileSync(path.join(root, 'img.png'), png);
    const orig = await createDocument({
      format: 'docx', output: 'c.docx',
      title: '复杂文档',
      header: '页眉',
      footer: '页脚',
      paragraphs: ['目标段落。', '保留段。'],
      sections: [{ heading: '章节', level: 1, images: [{ path: 'img.png', width: 100, height: 50, caption: '图' }] }],
      tables: [{ headers: ['A', 'B'], rows: [['1', '2']] }],
    }, ctx);
    const origZip = parseZip(fs.readFileSync(orig.path));
    const origEntries = [...origZip.keys()].sort();

    const result = await modifyWordDoc({
      input: 'c.docx', output: 'c-out.docx',
      mode: 'replace',
      searchText: '目标段落。',
      replaceText: '新段落。',
    }, ctx);
    assert.ok(result.path, 'should produce output on success');
    const modZip = parseZip(fs.readFileSync(result.path));
    const modEntries = [...modZip.keys()].sort();
    // 条目数一致（图片/样式/页眉页脚都保留）
    assert.equal(modEntries.length, origEntries.length, 'all ZIP entries preserved');
    const modXml = modZip.get('word/document.xml').toString('utf8');
    assert.ok(modXml.includes('新段落。'), 'replaced');
    assert.ok(modXml.includes('保留段。'), 'other para preserved');
    assert.ok(modXml.includes('章节'), 'heading preserved');
    // 图片 media 保留
    assert.ok(modEntries.some(k => /media/.test(k)), 'image media preserved');
    // 页眉页脚保留
    assert.ok(modEntries.some(k => /header1\.xml/.test(k)), 'header preserved');
    assert.ok(modEntries.some(k => /footer1\.xml/.test(k)), 'footer preserved');
  } finally { cleanup(root); }
});

test('DOC-103: 修改 Word — 修改失败时不产生输出文件且原文件完整', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const orig = await createDocument({
      format: 'docx', output: 'nf2.docx',
      paragraphs: ['原文。'],
    }, ctx);
    const result = await modifyWordDoc({
      input: 'nf2.docx', output: 'nf2-out.docx',
      mode: 'replace',
      searchText: '完全不存在的XYZ',
      replaceText: 'y',
    }, ctx);
    assert.equal(result.outcome, 'FAILED');
    assert.match(result.content, /未找到/);
    assert.ok(!fs.existsSync(path.join(root, 'nf2-out.docx')), 'no output on failure');
    // 原文件完整
    const origXml = parseZip(fs.readFileSync(orig.path)).get('word/document.xml').toString('utf8');
    assert.ok(origXml.includes('原文。'), 'original intact');
  } finally { cleanup(root); }
});

// ── R5 P2 文档生成质量与安全补充测试 ──────────────────────────────────

test('DOC-113: 多源综合报告 — 来源归因标注', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    // 用 H2 标题（会被保留为 section heading）而非 H1（会被吞为 title）
    fs.writeFileSync(path.join(root, 'a.md'), '## A来源章节\n\n这是来自 A 的段落。');
    fs.writeFileSync(path.join(root, 'b.md'), '## B来源章节\n\n这是来自 B 的段落。');

    const result = await createDocument({
      format: 'docx',
      output: 'multi-source-attr.docx',
      sources: ['a.md', 'b.md'],
    }, ctx);
    assert.ok(result.path);

    const docXml = parseZip(fs.readFileSync(result.path)).get('word/document.xml').toString('utf8');
    // H2 标题作为 section heading 保留
    assert.ok(docXml.includes('A来源章节'), 'source A heading preserved as section');
    assert.ok(docXml.includes('B来源章节'), 'source B heading preserved as section');
    // 段落内容保留
    assert.ok(docXml.includes('这是来自 A 的段落'), 'source A paragraph preserved');
    assert.ok(docXml.includes('这是来自 B 的段落'), 'source B paragraph preserved');
    // 来源归因段落（"本报告综合了以下..."）
    assert.ok(/综合了以下/.test(docXml), 'source attribution header present');
  } finally { cleanup(root); }
});

test('DOC-113b: 多源 H1 标题保留为来源章节', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    // R6 fixes the prior limitation: Markdown H1 headings in multi-source
    // reports are retained as visible source sections instead of being lost.
    fs.writeFileSync(path.join(root, 'h1.md'), '# H1标题\n\n正文段落。');

    const result = await createDocument({
      format: 'docx',
      output: 'h1-title.docx',
      sources: ['h1.md'],
    }, ctx);
    assert.ok(result.path);

    const docXml = parseZip(fs.readFileSync(result.path)).get('word/document.xml').toString('utf8');
    assert.ok(docXml.includes('H1标题'), 'H1 title preserved as visible section');
    assert.ok(docXml.includes('正文段落'), 'paragraph preserved');
    assert.ok(docXml.includes('综合报告'), 'default merged title used');
  } finally { cleanup(root); }
});

test('DOC-114: 多源 — PDF 扫描件标注', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    // 创建一个"扫描件" PDF：只有图片，无可提取文本层
    // 用最小 PDF 结构（无 /Contents 流）
    const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n170\n%%EOF');
    fs.writeFileSync(path.join(root, 'scan.pdf'), fakePdf);

    const result = await createDocument({
      format: 'docx',
      output: 'pdf-scan-attr.docx',
      sources: ['scan.pdf'],
    }, ctx);
    assert.ok(result.path);

    const docXml = parseZip(fs.readFileSync(result.path)).get('word/document.xml').toString('utf8');
    // 扫描件检测：应标注无法提取文本
    assert.ok(/扫描|无法提取|无法读取/.test(docXml), 'scanned PDF annotation present');
  } finally { cleanup(root); }
});

test('DOC-115: 生成失败时不留下部分文件', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const outName = 'fail-test.docx';
    const outPath = path.join(root, outName);

    // 强制生成失败：output 指向不可写路径（父路径是文件而非目录）
    fs.writeFileSync(path.join(root, 'block'), 'x'); // 创建文件
    const out = await createDocument({
      format: 'docx',
      output: 'block/should-not-exist.docx', // block 是文件，不是目录
      title: 'Should fail',
    }, ctx);
    // 结果应为 FAILED（mkdir 或 write 失败）
    assert.equal(out.outcome, 'FAILED', 'should fail when output parent is a file');
    // 不应在 root 下产生部分文件
    assert.ok(!fs.existsSync(path.join(root, 'should-not-exist.docx')), 'no partial file at root');
    // block 文件内容不变
    assert.equal(fs.readFileSync(path.join(root, 'block'), 'utf8'), 'x', 'block file intact');
  } finally { cleanup(root); }
});

// ── R6 定向修复回归：Markdown H1 与 Excel 图表工作表引用 ─────────────

test('DOC-120: MD 首个 H1 之前正文不丢失', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const md = '前置正文\n\n# 标题\n\n后续正文';
    fs.writeFileSync(path.join(root, 'h1.md'), md);
    const out = await createDocument({ format: 'docx', output: 'h1-before.docx', source: 'h1.md' }, ctx);
    assert.ok(out.path);
    const xml = parseZip(fs.readFileSync(out.path)).get('word/document.xml').toString('utf8');
    assert.ok(xml.includes('前置正文'), 'text before first H1 preserved');
    assert.ok(xml.includes('标题'), 'first H1 preserved as title');
    assert.ok(xml.includes('后续正文'), 'text after first H1 preserved');
  } finally { cleanup(root); }
});

test('DOC-121: MD 多个 H1 不丢失且不与主标题冲突', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    fs.writeFileSync(path.join(root, 'h1s.md'), '# 主标题\n\n第一段\n\n# 第二标题\n\n第二段');
    const out = await createDocument({ format: 'docx', output: 'h1s.docx', source: 'h1s.md' }, ctx);
    const xml = parseZip(fs.readFileSync(out.path)).get('word/document.xml').toString('utf8');
    assert.ok(xml.includes('主标题'), 'first H1 preserved');
    assert.ok(xml.includes('第二标题'), 'second H1 preserved as section');
    assert.ok(xml.includes('第一段'), 'first section text preserved');
    assert.ok(xml.includes('第二段'), 'second section text preserved');
  } finally { cleanup(root); }
});

test('DOC-122: MD 无 H1 时用户指定标题保留', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    fs.writeFileSync(path.join(root, 'noh1.md'), '正文内容\n\n## 小节');
    const out = await createDocument({ format: 'docx', output: 'noh1.docx', source: 'noh1.md', title: '用户标题' }, ctx);
    const xml = parseZip(fs.readFileSync(out.path)).get('word/document.xml').toString('utf8');
    assert.ok(xml.includes('用户标题'), 'explicit title preserved');
    assert.ok(xml.includes('正文内容'), 'body preserved');
    assert.ok(xml.includes('小节'), 'section heading preserved');
  } finally { cleanup(root); }
});

test('DOC-123: MD 到 HTML 保留 H1 标题', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    fs.writeFileSync(path.join(root, 'h1-html.md'), '# 主标题\n\n正文');
    const out = await createDocument({ format: 'html', output: 'h1.html', source: 'h1-html.md' }, ctx);
    const html = fs.readFileSync(out.path, 'utf8');
    assert.ok(html.includes('<h1'), 'H1 renders as HTML heading');
    assert.ok(html.includes('主标题'), 'title text preserved');
    assert.ok(html.includes('正文'), 'body preserved');
  } finally { cleanup(root); }
});

test('DOC-124: 多源 MD 的 H1 标题不丢失', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    fs.writeFileSync(path.join(root, 'a.md'), '# A标题\n\nA正文');
    fs.writeFileSync(path.join(root, 'b.md'), '# B标题\n\nB正文');
    const out = await createDocument({ format: 'docx', output: 'multi-h1.docx', sources: ['a.md', 'b.md'] }, ctx);
    const xml = parseZip(fs.readFileSync(out.path)).get('word/document.xml').toString('utf8');
    assert.ok(xml.includes('A标题'), 'source A H1 preserved');
    assert.ok(xml.includes('B标题'), 'source B H1 preserved');
    assert.ok(xml.includes('A正文'), 'source A body preserved');
    assert.ok(xml.includes('B正文'), 'source B body preserved');
    assert.ok(/综合了以下/.test(xml), 'source attribution present');
  } finally { cleanup(root); }
});

test('DOC-125: Excel 原生图表引用中文工作表名', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'xlsx',
      output: 'sheet-cn.xlsx',
      sheets: [{
        name: '销售数据',
        headers: ['月份', '销售'],
        rows: [['1月', 10], ['2月', 20]],
        charts: [{ type: 'bar', title: '销售', categories: ['1月', '2月'], series: [{ name: '销售', data: [10, 20] }] }],
      }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(path.join(root, 'sheet-cn.xlsx')));
    const chartXml = zip.get('xl/charts/chart1.xml').toString('utf8');
    assert.ok(chartXml.includes("'销售数据'!"), 'chart references actual Chinese sheet name');
    assert.ok(!chartXml.includes("'Sheet1'!"), 'chart does not hardcode Sheet1');
  } finally { cleanup(root); }
});

test('DOC-126: Excel 原生图表引用带单引号的工作表名', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    const sheetName = "Sales 'Data'";
    await createDocument({
      format: 'xlsx',
      output: 'sheet-quote.xlsx',
      sheets: [{
        name: sheetName,
        headers: ['月份', '值'],
        rows: [['A', 1]],
        charts: [{ type: 'bar', title: '值', categories: ['A'], series: [{ name: '值', data: [1] }] }],
      }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(path.join(root, 'sheet-quote.xlsx')));
    const workbook = zip.get('xl/workbook.xml').toString('utf8');
    const sheetMatch = workbook.match(/<sheet [^>]*name="([^"]+)"/);
    assert.ok(sheetMatch, 'workbook declares normalized sheet name');
    const normalized = sheetMatch[1].replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const chartXml = zip.get('xl/charts/chart1.xml').toString('utf8');
    assert.ok(chartXml.includes(`'${normalized.replace(/'/g, "''")}'!`), 'chart reference matches normalized sheet name');
    assert.ok(!chartXml.includes("'Sheet1'!"), 'chart does not hardcode Sheet1');
  } finally { cleanup(root); }
});

test('DOC-127: 多个工作表图表不串用数据', async () => {
  const root = makeTempDir();
  try {
    const ctx = makeCtx(root);
    await createDocument({
      format: 'xlsx',
      output: 'multi-chart-sheets.xlsx',
      sheets: [
        {
          name: 'Alpha',
          headers: ['x', 'a'],
          rows: [[1, 11]],
          charts: [{ type: 'bar', title: 'Alpha', categories: ['1'], series: [{ name: 'a', data: [11] }], col: 5 }],
        },
        {
          name: 'Beta',
          headers: ['x', 'b'],
          rows: [[2, 22]],
          charts: [{ type: 'bar', title: 'Beta', categories: ['2'], series: [{ name: 'b', data: [22] }], col: 5 }],
        },
      ],
    }, ctx);
    const zip = parseZip(fs.readFileSync(path.join(root, 'multi-chart-sheets.xlsx')));
    const chartParts = [...zip.keys()].filter(k => /^xl\/charts\/chart\d+\.xml$/.test(k)).sort();
    assert.equal(chartParts.length, 2, 'two chart parts');
    const first = zip.get(chartParts[0]).toString('utf8');
    const second = zip.get(chartParts[1]).toString('utf8');
    assert.ok(first.includes("'Alpha'!"), 'first chart references Alpha sheet');
    assert.ok(second.includes("'Beta'!"), 'second chart references Beta sheet');
    assert.ok(!first.includes("'Beta'!"), 'first chart does not reference Beta sheet');
    assert.ok(!second.includes("'Alpha'!"), 'second chart does not reference Alpha sheet');
  } finally { cleanup(root); }
});

// ── WO-040-R11: XLSX 原生图表 drawing/chart XML 严格合法性回归 ────────────
// 【为什么存在】R8/R9/R10 历轮只查 chart part 存在、graphicFrame 数量、rId 映射（字符串正则），
// 从未做严格 XML 解析，导致两类真实缺陷漏检：
//   ① buildDrawingXml 返回完整独立文档（<?xml?> + <xdr:wsDr> 根）被 postProcessNativeCharts
//      外层再包一层 wsDr 后 .join() 拼接 → 重复 XML 声明 + 嵌套根（R10 发现，Excel 弹修复框）。
//   ② buildChartXml 的 <c:cat><c:strRef><c:f>... 漏 </c:strRef> 闭合；
//      buildDrawingAnchorXml 的 <a:graphicData> 漏 </a:graphicData> 闭合（R11 新发现）。
// 本组测试用栈式标签配对校验（非正则计数）锁住：声明唯一且在开头、根元素唯一、
// 无嵌套根、所有标签正确配对、chart/drawing/rels 严格可解析。
// 【不可破坏】只验证 XML 合法性，不改变图表算法/类型/rId/锚点/系列数据。

/**
 * 严格 XML 合法性校验（栈式标签配对 + 声明/根约束）。
 * 比正则计数严格：能检出"mismatched tag"（开闭不配对）这一类正则抓不到的错误。
 * @returns {{ok:boolean, error?:string}}
 */
function strictXmlCheck(xml) {
  // 1) 声明唯一且在最开头
  const declCount = (xml.match(/<\?xml/g) || []).length;
  if (declCount !== 1) return { ok: false, error: `XML declaration count=${declCount} (must be 1)` };
  if (!xml.startsWith('<?xml')) return { ok: false, error: 'XML declaration not at document start' };
  // 2) 去掉声明后的主体
  const body = xml.slice(xml.indexOf('?>') + 2);
  // 3) 栈式扫描：逐 token 读 <tag ...> / </tag> / <tag .../>
  const tagRe = /<(\/)?([A-Za-z_][\w.:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>(?!\?)/g;
  const stack = [];
  let m;
  while ((m = tagRe.exec(body)) !== null) {
    const isClose = m[1] === '/';
    const name = m[2];
    const attrs = m[3] || '';
    const isSelfClose = attrs.trimEnd().endsWith('/');
    if (isClose) {
      const top = stack.pop();
      if (top !== name) return { ok: false, error: `mismatched tag: expected </${top ?? 'EMPTY'}> but found </${name}>` };
    } else if (!isSelfClose) {
      stack.push(name);
    }
    // 自闭合标签不入栈
  }
  if (stack.length > 0) return { ok: false, error: `unclosed tags: ${stack.join(',')}` };
  return { ok: true };
}

/** 校验一个 drawing part：严格解析 + 声明唯一 + 单根 + 无嵌套 wsDr + anchor 数 */
function checkDrawingPart(zip, drawingFile, expectAnchors) {
  const raw = zip.get(drawingFile).toString('utf8');
  const res = strictXmlCheck(raw);
  if (!res.ok) return { ok: false, error: `${drawingFile}: ${res.error}` };
  const roots = (raw.match(/<xdr:wsDr/g) || []).length;
  if (roots !== 1) return { ok: false, error: `${drawingFile}: <xdr:wsDr> root count=${roots} (must be 1, no nesting)` };
  const anchors = (raw.match(/<xdr:twoCellAnchor>/g) || []).length;
  if (expectAnchors != null && anchors !== expectAnchors) return { ok: false, error: `${drawingFile}: twoCellAnchor=${anchors} (expected ${expectAnchors})` };
  return { ok: true };
}

/** 校验全部 chart part 严格可解析 */
function checkAllChartParts(zip) {
  const parts = [...zip.keys()].filter(k => /^xl\/charts\/chart\d+\.xml$/.test(k));
  for (const p of parts) {
    const res = strictXmlCheck(zip.get(p).toString('utf8'));
    if (!res.ok) return { ok: false, error: `${p}: ${res.error}` };
  }
  return { ok: true, count: parts.length };
}

test('XLSX-R11-01: 单工作表单图表 drawing/chart XML 严格合法', async () => {
  const root = makeTempDir('r11-01-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'single.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'v'], rows: [['a', 1], ['b', 2], ['c', 3]],
        charts: [{ type: 'bar', title: 'T', categories: ['a', 'b', 'c'], series: [{ name: 'v', data: [1, 2, 3] }], row: 5, col: 0 }] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 1);
    assert.ok(d.ok, `drawing1 invalid: ${d.error}`);
    const c = checkAllChartParts(zip);
    assert.ok(c.ok, `chart invalid: ${c.error}`);
    assert.equal(c.count, 1, 'one chart part');
  } finally { cleanup(root); }
});

test('XLSX-R11-02: 单工作表双图表 drawing/chart XML 严格合法', async () => {
  const root = makeTempDir('r11-02-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'double.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b'], rows: [['x', 1, 2], ['y', 3, 4]],
        charts: [
          { type: 'bar', title: '图1', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 3] }], row: 4, col: 0 },
          { type: 'line', title: '图2', categories: ['x', 'y'], series: [{ name: 'b', data: [2, 4] }], row: 4, col: 4 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 2);
    assert.ok(d.ok, `drawing1 (2 anchors) invalid: ${d.error}`);
    const c = checkAllChartParts(zip);
    assert.ok(c.ok, `chart invalid: ${c.error}`);
    assert.equal(c.count, 2, 'two chart parts');
  } finally { cleanup(root); }
});

test('XLSX-R11-03: 单工作表多图表（3 图）drawing/chart XML 严格合法', async () => {
  const root = makeTempDir('r11-03-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'triple.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b', 'd'], rows: [['x', 1, 2, 3], ['y', 4, 5, 6]],
        charts: [
          { type: 'bar', title: 'B', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 4] }], row: 4, col: 0 },
          { type: 'line', title: 'L', categories: ['x', 'y'], series: [{ name: 'b', data: [2, 5] }], row: 4, col: 4 },
          { type: 'pie', title: 'P', categories: ['x', 'y'], series: [{ name: 'd', data: [3, 6] }], row: 4, col: 8 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 3);
    assert.ok(d.ok, `drawing1 (3 anchors) invalid: ${d.error}`);
    const c = checkAllChartParts(zip);
    assert.ok(c.ok, `chart invalid: ${c.error}`);
    assert.equal(c.count, 3, 'three chart parts');
  } finally { cleanup(root); }
});

test('XLSX-R11-04: 多工作表各自含图表 drawing/chart XML 严格合法', async () => {
  const root = makeTempDir('r11-04-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'multi-sheet.xlsx',
      sheets: [
        { name: 'Alpha', headers: ['c', 'v'], rows: [['a', 10], ['b', 20]],
          charts: [{ type: 'bar', title: 'A', categories: ['a', 'b'], series: [{ name: 'v', data: [10, 20] }], row: 4, col: 0 }] },
        { name: 'Beta', headers: ['c', 'v'], rows: [['x', 5], ['y', 6]],
          charts: [{ type: 'line', title: 'B', categories: ['x', 'y'], series: [{ name: 'v', data: [5, 6] }], row: 4, col: 0 }] },
      ],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    for (const dn of ['xl/drawings/drawing1.xml', 'xl/drawings/drawing2.xml']) {
      const d = checkDrawingPart(zip, dn, 1);
      assert.ok(d.ok, `${dn} invalid: ${d.error}`);
    }
    const c = checkAllChartParts(zip);
    assert.ok(c.ok, `chart invalid: ${c.error}`);
    assert.equal(c.count, 2, 'two chart parts across sheets');
  } finally { cleanup(root); }
});

test('XLSX-R11-05: 不同图表类型组合（bar+line+pie）全部严格合法', async () => {
  const root = makeTempDir('r11-05-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'types.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b', 'd'], rows: [['x', 1, 2, 3], ['y', 4, 5, 6]],
        charts: [
          { type: 'bar', title: 'Bar', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 4] }], row: 4, col: 0 },
          { type: 'line', title: 'Line', categories: ['x', 'y'], series: [{ name: 'b', data: [2, 5] }], row: 4, col: 4 },
          { type: 'pie', title: 'Pie', categories: ['x', 'y'], series: [{ name: 'd', data: [3, 6] }], row: 4, col: 8 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 3);
    assert.ok(d.ok, `drawing1 invalid: ${d.error}`);
    const c = checkAllChartParts(zip);
    assert.ok(c.ok, `chart invalid: ${c.error}`);
    // 三种类型都在
    const all = zip.get('xl/charts/chart1.xml').toString('utf8') + zip.get('xl/charts/chart2.xml').toString('utf8') + zip.get('xl/charts/chart3.xml').toString('utf8');
    assert.match(all, /c:barChart/); assert.match(all, /c:lineChart/); assert.match(all, /c:pieChart/);
  } finally { cleanup(root); }
});

test('XLSX-R11-06: 无图表普通 XLSX 全部 part 严格合法', async () => {
  const root = makeTempDir('r11-06-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'nochart.xlsx',
      sheets: [{ name: 'S1', headers: ['a', 'b', 'c'], rows: [[1, 2, 3], [4, 5, 6]] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    // 全部 .xml / .rels part 严格解析
    const parts = [...zip.keys()].filter(k => k.endsWith('.xml') || k.endsWith('.rels'));
    for (const p of parts) {
      const res = strictXmlCheck(zip.get(p).toString('utf8'));
      assert.ok(res.ok, `${p} invalid: ${res.error}`);
    }
    // 不应有 chart/drawing part
    assert.equal([...zip.keys()].filter(k => /^xl\/(charts|drawings)\//.test(k)).length, 0, 'no chart/drawing parts for plain xlsx');
  } finally { cleanup(root); }
});

// ── R13 自动回归：固化 R12 两处生产修复（ContentType + 锚点方向）────────
// 【做什么】把 R12 真实 Excel 16 发现的两个缺陷固化为自动化回归测试：
//   R13-01~03 ContentType 正确性（drawing 用 ...drawing+xml、chart 用 ...drawingml.chart+xml，无错误残留）
//   R13-04~06 drawing→chart 关系完整性（单图/多图/多 sheet 隔离，引用全部指向存在的 chart part）
//   R13-07~10 锚点方向与边界（toCol>fromCol 且 toRow>fromRow，col=10/12 历史故障边界、连续布局、大位置不超范围）
// 【为什么存在】R11 的 openpyxl/严格 XML 测试不校验 ContentType 值与锚点方向语义，
//   导致 R12 真实 Excel 16 才暴露这两类缺陷。本组测试用真实生成 + 读 ZIP 内真实 XML 做
//   结构化验证（解析锚点坐标、逐个 Override 比对 ContentType、关系 Target 指向存在 chart），
//   不用正则计数代替结构验证。
// 【如何实现】复用本文件 strictXmlCheck（栈式标签配对）+ parseZip + makeCtx，
//   额外用 DOM 级解析提取 twoCellAnchor 的 from/to 坐标做方向/范围断言。
// 【与谁关联】tools/document-create.mjs（buildDrawingAnchorXml / postProcessNativeCharts 的 ContentType 注入）
// 【不可破坏的约定】只增不改——保留上方 XLSX-R11-01~06 全部既有测试，不删除、不跳过、不降断言。

const CT_DRAW_OK = 'application/vnd.openxmlformats-officedocument.drawing+xml';
const CT_CHART_OK = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';

/** 从 drawing XML 提取全部 twoCellAnchor 的 from/to 坐标（DOM 解析，非正则计数） */
function extractAnchors(drawingXml) {
  const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
  const anchors = [];
  // 用正则逐 anchor 块解析（drawing 结构固定：from/to 各含 col/row）
  const anchorRe = /<xdr:twoCellAnchor>[\s\S]*?<xdr:from>[\s\S]*?<\/xdr:from>[\s\S]*?<xdr:to>[\s\S]*?<\/xdr:to>[\s\S]*?<\/xdr:twoCellAnchor>/g;
  let m;
  while ((m = anchorRe.exec(drawingXml)) !== null) {
    const block = m[0];
    const fromPart = block.match(/<xdr:from>[\s\S]*?<\/xdr:from>/)[0];
    const toPart = block.match(/<xdr:to>[\s\S]*?<\/xdr:to>/)[0];
    const fc = parseInt((fromPart.match(/<xdr:col>(\d+)<\/xdr:col>/) || [])[1], 10);
    const fr = parseInt((fromPart.match(/<xdr:row>(\d+)<\/xdr:row>/) || [])[1], 10);
    const tc = parseInt((toPart.match(/<xdr:col>(\d+)<\/xdr:col>/) || [])[1], 10);
    const tr = parseInt((toPart.match(/<xdr:row>(\d+)<\/xdr:row>/) || [])[1], 10);
    if (Number.isNaN(fc) || Number.isNaN(fr) || Number.isNaN(tc) || Number.isNaN(tr)) {
      throw new Error(`anchor parse failed: ${block.slice(0, 120)}`);
    }
    anchors.push({ fromCol: fc, fromRow: fr, toCol: tc, toRow: tr });
  }
  return anchors;
}

/** 校验所有 drawing 锚点：toCol>fromCol 且 toRow>fromRow、无负坐标、不超 Excel 合法范围 */
function assertAnchorDirection(zip, label) {
  const drawingFiles = [...zip.keys()].filter(k => /^xl\/drawings\/drawing\d+\.xml$/.test(k));
  let checked = 0;
  for (const f of drawingFiles) {
    const anchors = extractAnchors(zip.get(f).toString('utf8'));
    for (const a of anchors) {
      checked++;
      assert.ok(a.toCol > a.fromCol, `${label} ${f}: toCol(${a.toCol}) must be > fromCol(${a.fromCol})`);
      assert.ok(a.toRow > a.fromRow, `${label} ${f}: toRow(${a.toRow}) must be > fromRow(${a.fromRow})`);
      assert.ok(a.fromCol >= 0 && a.fromRow >= 0 && a.toCol >= 0 && a.toRow >= 0,
        `${label} ${f}: no negative coords (from=(${a.fromCol},${a.fromRow}) to=(${a.toCol},${a.toRow}))`);
      assert.ok(a.fromCol <= 16383 && a.toCol <= 16383 && a.fromRow <= 1048575 && a.toRow <= 1048575,
        `${label} ${f}: within Excel legal range (max col 16383, max row 1048575)`);
    }
  }
  return checked;
}

/** 校验 [Content_Types].xml：每个 drawing part 用 ...drawing+xml、每个 chart part 用 ...drawingml.chart+xml、无错误残留 */
function assertContentTypes(zip, label) {
  const ct = zip.get('[Content_Types].xml').toString('utf8');
  // 无错误残留
  assert.ok(!ct.includes('drawingml+xml'), `${label}: [Content_Types] must not contain wrong ...drawingml+xml`);
  // 每个 drawing part 的 Override ContentType 必须是 ...drawing+xml
  for (const f of [...zip.keys()].filter(k => /^xl\/drawings\/drawing\d+\.xml$/.test(k))) {
    const pn = '/' + f;
    const m = ct.match(new RegExp('PartName="' + pn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '" ContentType="([^"]+)"'));
    assert.ok(m, `${label}: missing Override for ${pn}`);
    assert.equal(m[1], CT_DRAW_OK, `${label}: ${pn} ContentType=${m[1]} (expected ${CT_DRAW_OK})`);
  }
  // 每个 chart part 的 Override ContentType 必须是 ...drawingml.chart+xml
  for (const f of [...zip.keys()].filter(k => /^xl\/charts\/chart\d+\.xml$/.test(k))) {
    const pn = '/' + f;
    const m = ct.match(new RegExp('PartName="' + pn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '" ContentType="([^"]+)"'));
    assert.ok(m, `${label}: missing Override for ${pn}`);
    assert.equal(m[1], CT_CHART_OK, `${label}: ${pn} ContentType=${m[1]} (expected ${CT_CHART_OK})`);
  }
}

/** 校验 drawing.rels 的每个 chart 引用指向真实存在的 chart part（结构验证，非正则计数） */
function assertDrawingRelsIntegrity(zip, label) {
  const names = new Set(zip.keys());
  for (const f of [...zip.keys()].filter(k => /^xl\/drawings\/_rels\/drawing\d+\.xml\.rels$/.test(k))) {
    const rtxt = zip.get(f).toString('utf8');
    const targets = [...rtxt.matchAll(/Target="\.\.\/charts\/(chart\d+)\.xml"/g)].map(x => x[1]);
    assert.ok(targets.length > 0, `${label} ${f}: drawing rels must reference at least one chart`);
    for (const t of targets) {
      assert.ok(names.has('xl/charts/' + t + '.xml'),
        `${label} ${f}: references ${t}.xml which does not exist in ZIP`);
    }
  }
}

test('XLSX-R13-01: drawing part ContentType 必须是 ...drawing+xml（R12 修复①回归）', async () => {
  const root = makeTempDir('r13-01-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'ct.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'v'], rows: [['a', 1], ['b', 2]],
        charts: [{ type: 'bar', title: 'T', categories: ['a', 'b'], series: [{ name: 'v', data: [1, 2] }], row: 4, col: 0 }] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    assert.ok(zip.get('xl/drawings/drawing1.xml'), 'drawing1 exists');
    assertContentTypes(zip, 'R13-01');
  } finally { cleanup(root); }
});

test('XLSX-R13-02: chart part ContentType 必须是 ...drawingml.chart+xml', async () => {
  const root = makeTempDir('r13-02-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'ct2.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'v'], rows: [['a', 1], ['b', 2]],
        charts: [{ type: 'line', title: 'T', categories: ['a', 'b'], series: [{ name: 'v', data: [1, 2] }], row: 4, col: 0 }] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    assert.ok(zip.get('xl/charts/chart1.xml'), 'chart1 exists');
    assertContentTypes(zip, 'R13-02');
  } finally { cleanup(root); }
});

test('XLSX-R13-03: [Content_Types].xml 无错误 drawingml+xml 残留且声明完整', async () => {
  const root = makeTempDir('r13-03-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'ct3.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b'], rows: [['x', 1, 2], ['y', 3, 4]],
        charts: [
          { type: 'bar', title: 'B', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 3] }], row: 4, col: 0 },
          { type: 'pie', title: 'P', categories: ['x', 'y'], series: [{ name: 'b', data: [2, 4] }], row: 4, col: 8 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    assertContentTypes(zip, 'R13-03');
    // 严格 XML 合法
    const ct = zip.get('[Content_Types].xml').toString('utf8');
    assert.ok(strictXmlCheck(ct).ok, '[Content_Types] strict XML valid');
  } finally { cleanup(root); }
});

test('XLSX-R13-04: 单图表 drawing→chart 关系完整且指向存在 chart', async () => {
  const root = makeTempDir('r13-04-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'rel1.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'v'], rows: [['a', 1], ['b', 2]],
        charts: [{ type: 'bar', title: 'T', categories: ['a', 'b'], series: [{ name: 'v', data: [1, 2] }], row: 4, col: 0 }] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    assertDrawingRelsIntegrity(zip, 'R13-04');
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 1);
    assert.ok(d.ok, `drawing1: ${d.error}`);
  } finally { cleanup(root); }
});

test('XLSX-R13-05: 多图表 drawing→chart 关系完整（同 sheet 多图，无孤儿引用）', async () => {
  const root = makeTempDir('r13-05-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'rel2.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b', 'd'], rows: [['x', 1, 2, 3], ['y', 4, 5, 6]],
        charts: [
          { type: 'bar', title: 'B', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 4] }], row: 4, col: 0 },
          { type: 'line', title: 'L', categories: ['x', 'y'], series: [{ name: 'b', data: [2, 5] }], row: 4, col: 8 },
          { type: 'pie', title: 'P', categories: ['x', 'y'], series: [{ name: 'd', data: [3, 6] }], row: 4, col: 16 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    assertDrawingRelsIntegrity(zip, 'R13-05');
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 3);
    assert.ok(d.ok, `drawing1 (3 anchors): ${d.error}`);
    const c = checkAllChartParts(zip);
    assert.equal(c.count, 3, 'three chart parts');
  } finally { cleanup(root); }
});

test('XLSX-R13-06: 多 sheet drawing 关系隔离（各 sheet 独立 drawing，引用互不干扰）', async () => {
  const root = makeTempDir('r13-06-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'rel3.xlsx',
      sheets: [
        { name: 'Alpha', headers: ['c', 'v'], rows: [['a', 10], ['b', 20]],
          charts: [{ type: 'bar', title: 'A', categories: ['a', 'b'], series: [{ name: 'v', data: [10, 20] }], row: 4, col: 0 }] },
        { name: 'Beta', headers: ['c', 'a', 'b'], rows: [['x', 5, 6], ['y', 7, 8]],
          charts: [
            { type: 'line', title: 'B1', categories: ['x', 'y'], series: [{ name: 'a', data: [5, 7] }], row: 4, col: 0 },
            { type: 'pie', title: 'B2', categories: ['x', 'y'], series: [{ name: 'b', data: [6, 8] }], row: 4, col: 12 },
          ] },
      ],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    assertDrawingRelsIntegrity(zip, 'R13-06');
    // sheet1 → drawing1，sheet2 → drawing2
    assert.ok(zip.get('xl/drawings/drawing1.xml'), 'drawing1 (sheet1) exists');
    assert.ok(zip.get('xl/drawings/drawing2.xml'), 'drawing2 (sheet2) exists');
    const d2 = checkDrawingPart(zip, 'xl/drawings/drawing2.xml', 2);
    assert.ok(d2.ok, `drawing2 (2 anchors): ${d2.error}`);
    const c = checkAllChartParts(zip);
    assert.equal(c.count, 3, 'three chart parts across two sheets');
  } finally { cleanup(root); }
});

test('XLSX-R13-07: 所有锚点 toCol>fromCol（R12 修复②方向回归）', async () => {
  const root = makeTempDir('r13-07-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'dir.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b', 'd'], rows: [['x', 1, 2, 3], ['y', 4, 5, 6]],
        charts: [
          { type: 'bar', title: 'B', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 4] }], row: 4, col: 0, width: 600, height: 400 },
          { type: 'line', title: 'L', categories: ['x', 'y'], series: [{ name: 'b', data: [2, 5] }], row: 4, col: 8, width: 400, height: 200 },
          { type: 'pie', title: 'P', categories: ['x', 'y'], series: [{ name: 'd', data: [3, 6] }], row: 4, col: 16, width: 300, height: 300 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const n = assertAnchorDirection(zip, 'R13-07');
    assert.ok(n >= 3, `checked ${n} anchors (expected >=3)`);
  } finally { cleanup(root); }
});

test('XLSX-R13-08: 所有锚点 toRow>fromRow（R12 修复②方向回归）', async () => {
  const root = makeTempDir('r13-08-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'dir2.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'v'], rows: [['a', 1]],
        charts: [
          { type: 'bar', title: 'T', categories: ['a'], series: [{ name: 'v', data: [1] }], row: 1, col: 0, width: 200, height: 100 },
          { type: 'bar', title: 'U', categories: ['a'], series: [{ name: 'v', data: [1] }], row: 10, col: 5, width: 800, height: 600 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const n = assertAnchorDirection(zip, 'R13-08');
    assert.ok(n >= 2, `checked ${n} anchors (expected >=2)`);
  } finally { cleanup(root); }
});

test('XLSX-R13-09: col=10/12 历史故障边界（R12 原始故障：第3图 col=12 不再反向）', async () => {
  const root = makeTempDir('r13-09-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'edge.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b'], rows: [['x', 1, 2], ['y', 3, 4]],
        charts: [
          { type: 'bar', title: 'C1', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 3] }], row: 1, col: 0, width: 600, height: 400 },
          { type: 'line', title: 'C2', categories: ['x', 'y'], series: [{ name: 'b', data: [2, 4] }], row: 1, col: 8, width: 600, height: 400 },
          { type: 'pie', title: 'C3', categories: ['x', 'y'], series: [{ name: 'a', data: [1, 3] }], row: 1, col: 12, width: 600, height: 400 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 3);
    assert.ok(d.ok, `drawing1: ${d.error}`);
    const n = assertAnchorDirection(zip, 'R13-09');
    assert.ok(n === 3, `checked ${n} anchors (expected 3)`);
    // 第 3 图 col=12（0-based）→ fromCol=12，必须 toCol>12（旧版 Math.min(...,10) 会得 toCol=10 反向）
    const anchors = extractAnchors(zip.get('xl/drawings/drawing1.xml').toString('utf8'));
    const third = anchors[2];
    assert.equal(third.fromCol, 12, '3rd chart fromCol should be 12');
    assert.ok(third.toCol > 12, `3rd chart toCol(${third.toCol}) must be > 12 (reverse-anchor regression guard)`);
  } finally { cleanup(root); }
});

test('XLSX-R13-10: 多图表连续布局 + 大位置（跨度随尺寸变化，不超 Excel 合法范围）', async () => {
  const root = makeTempDir('r13-10-');
  try {
    const ctx = makeCtx(root);
    const r = await createDocument({
      format: 'xlsx', output: 'layout.xlsx',
      sheets: [{ name: 'S1', headers: ['c', 'a', 'b'], rows: [['x', 1, 2]],
        charts: [
          { type: 'bar', title: 'L1', categories: ['x'], series: [{ name: 'a', data: [1] }], row: 1, col: 0, width: 600, height: 400 },
          { type: 'line', title: 'L2', categories: ['x'], series: [{ name: 'a', data: [1] }], row: 1, col: 8, width: 400, height: 200 },
          { type: 'bar', title: 'L3', categories: ['x'], series: [{ name: 'a', data: [1] }], row: 1, col: 16, width: 800, height: 500 },
          { type: 'pie', title: 'L4', categories: ['x'], series: [{ name: 'a', data: [1] }], row: 1, col: 24, width: 300, height: 300 },
          { type: 'bar', title: 'Big', categories: ['x'], series: [{ name: 'a', data: [1] }], row: 20, col: 30, width: 1200, height: 800 },
        ] }],
    }, ctx);
    const zip = parseZip(fs.readFileSync(r.path));
    const d = checkDrawingPart(zip, 'xl/drawings/drawing1.xml', 5);
    assert.ok(d.ok, `drawing1 (5 anchors): ${d.error}`);
    const n = assertAnchorDirection(zip, 'R13-10');
    assert.ok(n === 5, `checked ${n} anchors (expected 5)`);
    assertContentTypes(zip, 'R13-10');
    assertDrawingRelsIntegrity(zip, 'R13-10');
    const c = checkAllChartParts(zip);
    assert.equal(c.count, 5, 'five chart parts');
  } finally { cleanup(root); }
});
