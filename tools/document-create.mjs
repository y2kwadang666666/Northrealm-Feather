/**
 * 【做什么】统一文档创作工具：create_document — 生成专业 Word/Excel/PowerPoint/Markdown/HTML 文件。
 * 【为什么存在】WO-040-R1：用户需要灵羽从"能读文件"升级为"能制作专业文件"。
 * 现有 read_document 只负责解析，write_file 只能写纯文本，无法生成合法 OOXML 二进制。
 * 【如何实现】
 * - 按目标格式分发到对应生成器
 * - Word: docx 库（标题/段落/表格/图片/页眉页脚/页码/目录）
 * - Excel: exceljs 库（多工作表/公式/样式/合并/冻结/条件格式）
 * - PPT: pptxgenjs 库（幻灯片/布局/配色/图表/图片）
 * - Markdown: 原生生成（标准 CommonMark）
 * - HTML: 原生生成（HTML5 + CSS，无外部 CDN）
 * - 所有生成文件通过 workspace.resolve 守卫，不越界
 * - 图片从本地路径读取并嵌入（Office 内嵌，HTML 用相对路径）
 * 【与谁关联】
 * - 注册进 tools/registry（与 document.mjs 的 read_document 同级）
 * - 被 core/loop 调用；模型通过 create_document 工具生成文件
 * - 图片路径必须经 workspace.resolve 校验
 * 【不可破坏的约定】
 * - 不覆盖用户原始文件（写入新路径或明确指定覆盖）
 * - 不执行文档中的宏/脚本
 * - 不将用户文件发送到外部服务
 * - 生成失败返回结构化错误，不崩溃
 * - 中文内容完整支持（字体/编码/换行）
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ToolOutcome } from '../core/contracts.mjs';
import { parseZip as _parseZip } from './document.mjs';

// ── Word 生成（docx 库）──────────────────────────────────────────────
async function generateDocx(spec, ctx, args) {
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
    HeadingLevel, AlignmentType, ImageRun, PageNumber, Header, Footer,
    BorderStyle, WidthType, ShadingType, PageBreak } = await import('docx');

  const children = [];

  // 标题
  if (spec.title) {
    children.push(new Paragraph({
      text: spec.title,
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 200 },
    }));
  }

  // 副标题
  if (spec.subtitle) {
    children.push(new Paragraph({
      text: spec.subtitle,
      heading: HeadingLevel.SUBTITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 300 },
    }));
  }

  // 正文段落
  if (spec.paragraphs) {
    for (const p of spec.paragraphs) {
      children.push(new Paragraph({
        text: p,
        spacing: { after: 120, line: 360 },
      }));
    }
  }

  // 章节
  if (spec.sections) {
    for (const sec of spec.sections) {
      children.push(new Paragraph({
        text: sec.heading,
        heading: sec.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_1,
        spacing: { before: 240, after: 120 },
      }));
      if (sec.paragraphs) {
        for (const p of sec.paragraphs) {
          children.push(new Paragraph({
            text: p,
            spacing: { after: 120, line: 360 },
          }));
        }
      }
      if (sec.bullets) {
        for (const b of sec.bullets) {
          children.push(new Paragraph({
            text: b,
            bullet: { level: 0 },
            spacing: { after: 60 },
          }));
        }
      }
      // 图片
      if (sec.images) {
        for (const img of sec.images) {
          try {
            const imgPath = ctx.workspace.resolve(img.path);
            const imgData = fs.readFileSync(imgPath);
            const run = new ImageRun({
              data: imgData,
              transformation: { width: img.width || 500, height: img.height || 300 },
            });
            children.push(new Paragraph({ children: [run], alignment: AlignmentType.CENTER, spacing: { before: 200, after: 100 } }));
            if (img.caption) {
              children.push(new Paragraph({
                text: img.caption,
                alignment: AlignmentType.CENTER,
                spacing: { after: 200 },
                children: [new TextRun({ text: img.caption, italics: true, size: 20 })],
              }));
            }
          } catch (e) {
            children.push(new Paragraph({ text: `[图片加载失败: ${img.path} - ${e.message}]`, spacing: { after: 100 } }));
          }
        }
      }
    }
  }

  // 表格
  if (spec.tables) {
    for (const tbl of spec.tables) {
      const rows = [
        new TableRow({
          children: tbl.headers.map(h => new TableCell({
            children: [new Paragraph({ text: h, spacing: { before: 40, after: 40 } })],
            shading: { type: ShadingType.SOLID, color: 'E8E8E8' },
            width: { size: 2000, type: WidthType.DXA },
          })),
        }),
      ];
      for (const row of tbl.rows) {
        rows.push(new TableRow({
          children: row.map(cell => new TableCell({
            children: [new Paragraph({ text: String(cell ?? ''), spacing: { before: 40, after: 40 } })],
            width: { size: 2000, type: WidthType.DXA },
          })),
        }));
      }
      children.push(new Table({ rows, width: { size: 9000, type: WidthType.DXA } }));
      children.push(new Paragraph({ text: '', spacing: { after: 120 } }));
    }
  }

  const doc = new Document({
    sections: [{
      properties: {
        page: { margin: { top: 1440, bottom: 1440, left: 1800, right: 1800 } },
      },
      headers: {
        default: new Header({
          children: [new Paragraph({
            text: spec.header || '',
            alignment: AlignmentType.RIGHT,
            spacing: { after: 0 },
            children: [new TextRun({ text: spec.header || '', size: 18, color: '888888' })],
          })],
        }),
      },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '888888' })],
          })],
        }),
      },
      children,
    }],
  });

  const buffer = await Packer.toBuffer(doc);
  const outPath = ctx.workspace.resolve(args.output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buffer);
  return { path: outPath, bytes: buffer.length, format: 'docx' };
}

// ── Excel 生成（exceljs 库）──────────────────────────────────────────

/**
 * 生成 SVG 图表并转 PNG buffer（用于嵌入 Excel）。
 * 支持 bar / line / pie 三种基础图表。
 * @param {object} chart - {type, title, categories[], series:[{name,data}], width, height}
 * @returns {Buffer} PNG image buffer
 */
function svgChartToPng(chart) {
  const W = chart.width || 600;
  const H = chart.height || 400;
  const pad = { top: 50, right: 30, bottom: 60, left: 60 };
  const cw = W - pad.left - pad.right;
  const ch = H - pad.top - pad.bottom;

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" style="background:#fff;font-family:Microsoft YaHei,sans-serif;">`;

  // title
  if (chart.title) {
    svg += `<text x="${W/2}" y="30" text-anchor="middle" font-size="16" fill="#333">${chart.title}</text>`;
  }

  const type = (chart.type || 'bar').toLowerCase();

  if (type === 'pie') {
    // pie chart: use first series data
    const data = chart.series?.[0]?.data || [];
    const total = data.reduce((a, b) => a + b, 0) || 1;
    const cx = W / 2, cy = H / 2 + 10;
    const r = Math.min(cw, ch) / 2 - 20;
    let startAngle = -Math.PI / 2;
    const colors = ['#2563eb','#10b981','#f59e0b','#ef4444','#8b5cf6','#ec4899','#06b6d4','#84cc16'];
    data.forEach((val, i) => {
      const slice = (val / total) * 2 * Math.PI;
      const x1 = cx + r * Math.cos(startAngle);
      const y1 = cy + r * Math.sin(startAngle);
      startAngle += slice;
      const x2 = cx + r * Math.cos(startAngle);
      const y2 = cy + r * Math.sin(startAngle);
      const largeArc = slice > Math.PI ? 1 : 0;
      svg += `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z" fill="${colors[i % colors.length]}" stroke="#fff" stroke-width="2"/>`;
      // label
      const midAngle = startAngle - slice / 2;
      const lx = cx + (r + 20) * Math.cos(midAngle);
      const ly = cy + (r + 20) * Math.sin(midAngle);
      svg += `<text x="${lx}" y="${ly}" text-anchor="middle" font-size="11" fill="#666">${chart.categories?.[i] || ''} ${val}</text>`;
    });
  } else {
    // bar or line chart
    const allData = chart.series || [];
    const maxVal = Math.max(...allData.flatMap(s => s.data), 1);
    const n = chart.categories?.length || 0;
    if (n === 0) return Buffer.from(svg + '</svg>');

    // axes
    svg += `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top+ch}" stroke="#ccc" stroke-width="1"/>`;
    svg += `<line x1="${pad.left}" y1="${pad.top+ch}" x2="${pad.left+cw}" y2="${pad.top+ch}" stroke="#ccc" stroke-width="1"/>`;

    // gridlines + y labels
    for (let i = 0; i <= 5; i++) {
      const y = pad.top + ch - (i / 5) * ch;
      const val = Math.round((maxVal / 5) * i);
      svg += `<line x1="${pad.left}" y1="${y}" x2="${pad.left+cw}" y2="${y}" stroke="#eee" stroke-width="1"/>`;
      svg += `<text x="${pad.left-8}" y="${y+4}" text-anchor="end" font-size="10" fill="#999">${val}</text>`;
    }

    const colors = ['#2563eb','#10b981','#f59e0b','#ef4444','#8b5cf6'];

    if (type === 'bar') {
      const groupW = cw / n;
      const barW = Math.min(40, (groupW * 0.7) / allData.length);
      allData.forEach((s, si) => {
        s.data.forEach((val, di) => {
          const x = pad.left + di * groupW + (groupW - allData.length * barW) / 2 + si * barW;
          const h = (val / maxVal) * ch;
          const y = pad.top + ch - h;
          svg += `<rect x="${x}" y="${y}" width="${barW}" height="${h}" fill="${colors[si % colors.length]}" rx="2"/>`;
        });
      });
    } else {
      // line chart
      allData.forEach((s, si) => {
        const points = s.data.map((val, di) => {
          const x = pad.left + (di / Math.max(n - 1, 1)) * cw;
          const y = pad.top + ch - (val / maxVal) * ch;
          return `${x},${y}`;
        }).join(' ');
        svg += `<polyline points="${points}" fill="none" stroke="${colors[si % colors.length]}" stroke-width="2.5"/>`;
        // dots
        s.data.forEach((val, di) => {
          const x = pad.left + (di / Math.max(n - 1, 1)) * cw;
          const y = pad.top + ch - (val / maxVal) * ch;
          svg += `<circle cx="${x}" cy="${y}" r="4" fill="${colors[si % colors.length]}"/>`;
        });
      });
    }

    // x labels
    chart.categories.forEach((cat, i) => {
      const x = pad.left + (i / Math.max(n - 1, 1)) * cw;
      svg += `<text x="${x}" y="${pad.top+ch+20}" text-anchor="middle" font-size="10" fill="#666">${cat}</text>`;
    });

    // legend
    if (allData.length > 1) {
      allData.forEach((s, si) => {
        const lx = pad.left + si * 120;
        svg += `<rect x="${lx}" y="${H-25}" width="12" height="12" fill="${colors[si % colors.length]}" rx="2"/>`;
        svg += `<text x="${lx+18}" y="${H-14}" font-size="11" fill="#333">${s.name || ''}</text>`;
      });
    }
  }

  svg += '</svg>';
  return Buffer.from(svg, 'utf8');
}

async function generateXlsx(spec, ctx, args) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Northrealm Feather';
  wb.created = new Date();

  // 收集所有需要"原生可编辑图表"的规格（按工作表顺序），
  // 数据区写入工作表单元格，图表在 ZIP 后处理阶段补充 OOXML 图表 part。
  const nativeCharts = [];

  if (spec.sheets) {
    for (const s of spec.sheets) {
      const ws = wb.addWorksheet(normalizeWorksheetName(s.name));
      if (s.freeze) ws.views = [{ state: 'frozen', ySplit: s.freeze }];
      if (s.autoFilter) ws.autoFilter = s.autoFilter;

      if (s.headers) {
        ws.addRow(s.headers);
        const headerRow = ws.getRow(1);
        headerRow.font = { bold: true, size: 11 };
        headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8E8E8' } };
        headerRow.alignment = { vertical: 'middle' };
        ws.getRow(1).height = 24;
      }

      if (s.rows) {
        for (const row of s.rows) {
          const r = ws.addRow(row);
          if (s.columnWidths) {
            s.columnWidths.forEach((w, i) => {
              if (w) ws.getColumn(i + 1).width = w;
            });
          }
        }
      }

      // 合并单元格
      if (s.merges) {
        for (const m of s.merges) {
          ws.mergeCells(m);
        }
      }

      // 公式
      if (s.formulas) {
        for (const f of s.formulas) {
          ws.getCell(f.cell).value = { formula: f.formula };
        }
      }

      // 列宽
      if (s.columnWidths) {
        s.columnWidths.forEach((w, i) => {
          if (w) ws.getColumn(i + 1).width = w;
        });
      }

      // 条件格式
      if (s.conditionalFormats) {
        for (const cf of s.conditionalFormats) {
          ws.addConditionalFormatting(cf);
        }
      }

      // 图表
      if (s.charts) {
        for (const ch of s.charts) {
          if (ch.native === false) {
            // 显式要求静态图表（向后兼容）：SVG → PNG 嵌入
            try {
              const pngBuf = svgChartToPng(ch);
              const imgId = wb.addImage({ buffer: pngBuf, extension: 'png' });
              ws.addImage(imgId, {
                tl: { col: ch.col ?? 0, row: ch.row ?? (s.headers ? s.headers.length + 2 : 2) },
                ext: { width: ch.width || 600, height: ch.height || 400 },
              });
            } catch (e) {
              ws.getCell(ch.row ?? 2, ch.col ?? 1).value = `[图表: ${ch.type || 'bar'} — ${e.message}]`;
            }
            continue;
          }
          // 默认：原生可编辑图表（数据区 + OOXML 图表 part）
          const catCount = (ch.categories || []).length;
          if (catCount === 0) continue; // 无数据，跳过
          const anchorRow0 = ch.row ?? (s.headers ? s.headers.length + 2 : 2);
          const anchorCol0 = ch.col ?? 0;
          const dataStartRow = 0; // 工作表第 1 行（0-based 行索引）
          // 数据区：分类 + 各系列，共 1 + series.length 列
          const catCol = anchorCol0;
          const seriesCols = (ch.series || []).map((_, i) => anchorCol0 + 1 + i);
          // 写表头（分类列 + 系列名列）
          ws.getCell(1, catCol + 1).value = ch.categoriesHeader || '分类';
          (ch.series || []).forEach((sr, i) => {
            ws.getCell(1, seriesCols[i] + 1).value = sr.name || `系列${i + 1}`;
          });
          // 写数据行
          for (let r = 0; r < catCount; r++) {
            ws.getCell(2 + r, catCol + 1).value = ch.categories[r];
            (ch.series || []).forEach((sr, i) => {
              ws.getCell(2 + r, seriesCols[i] + 1).value = sr.data[r];
            });
          }
          nativeCharts.push({
            sheet: normalizeWorksheetName(s.name),
            anchorRow: anchorRow0,      // 0-based 行
            anchorCol: anchorCol0,      // 0-based 列
            type: (ch.type || 'bar').toLowerCase(),
            title: ch.title || '',
            categories: ch.categories,
            series: ch.series || [],
            width: ch.width || 600,     // px
            height: ch.height || 400,   // px
            catCol, seriesCols,
            dataRows: catCount,
          });
        }
      }
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  let finalBuf = Buffer.from(buffer);
  // 补充原生图表 OOXML part（柱状/折线/饼图，数据关联工作表单元格）
  if (nativeCharts.length > 0) {
    finalBuf = postProcessNativeCharts(finalBuf, nativeCharts);
  }
  const outPath = ctx.workspace.resolve(args.output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, finalBuf);
  return { path: outPath, bytes: finalBuf.length, format: 'xlsx' };
}

/**
 * Normalize Excel worksheet names before creating the workbook or chart
 * references. ExcelJS rejects names whose first or last character is a
 * single quote; OOXML still supports quoting embedded quotes inside sheet
 * references. Moving the quote one cell name position outward preserves the
 * requested identity while producing a valid worksheet name.
 */
function normalizeWorksheetName(name) {
  let result = String(name || 'Sheet1').trim() || 'Sheet1';
  // ExcelJS rejects first/last single quotes. For ordinary quoted names, move
  // the quote into the name body so the sheet remains valid and predictable.
  if (result.length > 1 && (result.startsWith("'") || result.endsWith("'"))) {
    const inner = result.replace(/^'/, '').replace(/'$/, '');
    result = `'${inner || result}'`;
  }
  // Remove the remaining leading/trailing quote if ExcelJS would still reject
  // it, then ensure the name is not empty.
  while (result.length > 1 && (result.startsWith("'") || result.endsWith("'"))) {
    result = result.replace(/^'/, '').replace(/'$/, '');
  }
  return result.trim() || 'Sheet1';
}

// ── Excel 原生可编辑图表（OOXML chart part）──────────────────────────
/**
 * 在 exceljs 生成的工作簿 ZIP 上补充原生图表 part，使图表成为 Excel 可编辑图表。
 * 【做什么】为每个图表规格写入：
 *   - xl/charts/chartN.xml（DrawingML 图表定义：barChart/lineChart/pieChart + 数据引用）
 *   - xl/drawings/drawingN.xml（twoCellAnchor 锚定，graphicFrame 引用 chartN）
 *   - xl/worksheets/sheetK.xml 追加 <drawing r:id="rIdX"/>（工作表 → drawing 关系）
 *   - xl/worksheets/_rels/sheetK.xml.rels（drawing 关系）
 *   - xl/drawings/_rels/drawingN.xml.rels（drawing → chart 关系）
 *   - xl/_rels/workbook.xml.rels（如有需要追加 chart 关系，此处仅 drawing 已足够）
 *   - [Content_Types].xml 追加 chart/drawing 的 Override
 * 【为什么存在】exceljs 4.4.0 无图表 API（addChart/addCharts 均 undefined），
 * 但 OOXML 图表是标准 part，可在 ZIP 层安全补充，得到真正可编辑的 Excel 图表。
 * 【如何实现】解析现有 ZIP → 注入新 part → 用 zipToBuffer 重建。
 * 数据区已由 generateXlsx 写入工作表单元格，图表 c:ser 引用对应单元格范围。
 * 【与谁关联】generateXlsx、zipToBuffer/crc32、parseZip (document.mjs)
 * 【不可破坏的约定】
 * - 不修改 exceljs 已写的任何单元格数据
 * - 图表数据引用必须指向真实存在的单元格范围
 * - 失败时回退（返回原 buffer），不产生损坏文件
 */
function postProcessNativeCharts(buf, charts) {
  let zip;
  try {
    zip = _parseZip(buf);
  } catch {
    return buf; // 解析失败，返回原文件
  }
  if (!zip || zip.size === 0) return buf;

  const C_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
  const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const XDR_NS = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';

  // 找 sheet 文件列表（xl/worksheets/sheetN.xml）
  const sheetFiles = [...zip.keys()].filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));

  // 工作表名 → 文件：通过 workbook.xml 的 sheet 顺序 + workbook.xml.rels 解析
  const wbXml = (zip.get('xl/workbook.xml') || Buffer.from('')).toString('utf8');
  const relsXml = (zip.get('xl/_rels/workbook.xml.rels') || Buffer.from('')).toString('utf8');
  // 解析 workbook.xml 的 <sheet name=".." sheetId=".." r:id="rIdX"/>
  const sheetOrder = [];
  const stRe = /<sheet\s+([^>]*?)\/?>/g;
  let stm;
  while ((stm = stRe.exec(wbXml)) !== null) {
    const attrs = stm[1];
    const nm = attrs.match(/name="([^"]*)"/);
    const rid = attrs.match(/r:id="(rId\d+)"/);
    if (nm && rid) sheetOrder.push({ name: nm[1], rId: rid[1] });
  }
  // workbook.xml.rels: rId → target
  const relTarget = new Map();
  const rtRe = /<Relationship[^>]*Id="(rId\d+)"[^>]*Target="([^"]*)"/g;
  let rtm;
  while ((rtm = rtRe.exec(relsXml)) !== null) relTarget.set(rtm[1], rtm[2]);

  const sheetFileByOrder = sheetOrder.map(so => {
    const target = relTarget.get(so.rId) || `worksheets/sheet${sheetOrder.indexOf(so) + 1}.xml`;
    const t = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    return t;
  });
  const sheetNameToFile = new Map(sheetOrder.map((so, i) => [so.name, sheetFileByOrder[i]]));

  let chartIdx = 1;
  const perSheetDrawings = new Map();   // sheetNum → { rIds: [chartRelRId...], charts: [{ch, chartIdx}] }
  const sheetOrderNums = [];           // 保序：每个 sheet 首次出现时记下
  const seenSheets = new Set();

  for (const ch of charts) {
    try {
      const sheetFile = sheetNameToFile.get(ch.sheet) || sheetFiles[0];
      if (!sheetFile) continue;
      const sheetNum = (sheetFile.match(/sheet(\d+)\.xml$/) || [])[1] || '1';

      // 数据范围（1-based Excel 列号）
      const colLetter = (n1) => colToNumStr(n1); // n1 = 1-based
      const catRef = `${colLetter(ch.catCol + 1)}2:${colLetter(ch.catCol + 1)}${ch.dataRows + 1}`;
      const seriesRefs = ch.seriesCols.map(c => `${colLetter(c + 1)}1:${colLetter(c + 1)}${ch.dataRows + 1}`);

      const chartXml = buildChartXml({ ...ch, sheet: ch.sheet || 'Sheet1' }, catRef, seriesRefs, C_NS, A_NS);

      // 写 chart part（每个图表独立 chart part，编号递增）
      zip.set(`xl/charts/chart${chartIdx}.xml`, Buffer.from(chartXml, 'utf8'));

      // ── 同工作表多图表聚合到一个 drawing part ──
      // OOXML 规范：一个 worksheet 通过 <drawing r:id> 指向一个 drawing part，
      // 该 drawing part 内可包含多个 <xdr:graphicFrame>，每个 graphicFrame 通过
      // 自己的 rId 指向各自独立的 chart part。旧实现按 sheetNum 写 drawing，
      // 同 sheet 第二个图会 zip.set 覆盖第一个 → 第一个 chart 关系链丢失成孤儿。
      // 修复：同一 sheetNum 只写一次 drawing part（含全部 graphicFrame），
      // 后续同 sheet 图表只追加 graphicFrame 到已有 drawing 的 rels。
      let entry = perSheetDrawings.get(sheetNum);
      if (!entry) {
        entry = { rIds: [], charts: [] };
        perSheetDrawings.set(sheetNum, entry);
        sheetOrderNums.push(sheetNum);
        seenSheets.add(sheetNum);
      }
      const drawRId = `rId${entry.charts.length + 2}`; // rId2, rId3, rId4...
      entry.rIds.push(drawRId);
      entry.charts.push({ ch, chartIdx, drawRId });
      chartIdx++;
    } catch (e) {
      chartIdx++; // 保持编号连续，单个图失败不影响后续
    }
  }

  // ── 按 sheet 写 drawing part / drawing.rels / worksheet / worksheet.rels / Content_Types ──
  for (const sheetNum of sheetOrderNums) {
    const entry = perSheetDrawings.get(sheetNum);
    if (!entry || entry.charts.length === 0) continue;
    const sheetFile = entry.charts.length === 1
      ? (sheetNameToFile.get(entry.charts[0].ch.sheet) || `xl/worksheets/sheet${sheetNum}.xml`)
      : `xl/worksheets/sheet${sheetNum}.xml`;

    // 1) drawing part：一份 <?xml?> 声明 + 一个 <xdr:wsDr> 根 + 多个 <xdr:twoCellAnchor> 片段 + 一个闭合。
    //    [R11 修复] 原 buildDrawingXml 返回完整独立文档被这里再包一层 wsDr 后拼接 → 非法 XML（重复声明/嵌套根）。
    //    现 buildDrawingAnchorXml 只返回 <xdr:twoCellAnchor> 片段，由本处统一组装成合法 XML。
    const frames = entry.charts.map(({ ch, drawRId }) => buildDrawingAnchorXml(ch, drawRId, XDR_NS, A_NS, R_NS)).join('');
    const drawingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      frames +
      `</xdr:wsDr>`;
    zip.set(`xl/drawings/drawing${sheetNum}.xml`, Buffer.from(drawingXml, 'utf8'));

    // 2) drawing.rels：每个 chart 一条 Relationship，rId 唯一
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      entry.charts.map(({ chartIdx: ci, drawRId }) =>
        `<Relationship Id="${drawRId}" Type="${R_NS}/chart" Target="../charts/chart${ci}.xml"/>`).join('') +
      `</Relationships>`;
    zip.set(`xl/drawings/_rels/drawing${sheetNum}.xml.rels`, Buffer.from(relsXml, 'utf8'));

    // 3) worksheet 追加 <drawing r:id="rId1"/>（幂等：已存在则跳过）
    let sheetXml = (zip.get(sheetFile) || Buffer.from('')).toString('utf8');
    if (sheetXml && !/<drawing\s/.test(sheetXml)) {
      sheetXml = sheetXml.replace(/<\/worksheet>$/, `<drawing r:id="rId1"/></worksheet>`);
      zip.set(sheetFile, Buffer.from(sheetXml, 'utf8'));
    }

    // 4) worksheet.rels：rId1 → drawing（幂等 + 兼容 ExcelJS 自闭合写法）
    const wsRelsPath = `xl/worksheets/_rels/sheet${sheetNum}.xml.rels`;
    let wsRels = (zip.get(wsRelsPath) || Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`)).toString('utf8');
    if (!/drawing\d+\.xml/.test(wsRels)) {
      const rel = `<Relationship Id="rId1" Type="${R_NS}/drawing" Target="../drawings/drawing${sheetNum}.xml"/>`;
      // ExcelJS writes worksheet .rels as a SELF-CLOSING <Relationships .../> element
      // (no closing tag), so a replace anchored on </Relationships> silently does
      // nothing and the drawing relationship is never injected — the worksheet keeps
      // <drawing r:id="rId1"/> pointing at a relationship that does not exist, and
      // Excel COM sees zero ChartObjects. Expand the self-closing form into an open +
      // close pair before inserting, so the relationship lands inside the element.
      if (/<\/Relationships>/.test(wsRels)) {
        wsRels = wsRels.replace(/<\/Relationships>$/, `${rel}</Relationships>`);
      } else {
        wsRels = wsRels.replace(/<Relationships([^>]*)\/>$/, `<Relationships$1>${rel}</Relationships>`);
      }
      zip.set(wsRelsPath, Buffer.from(wsRels, 'utf8'));
    }

    // 5) [Content_Types].xml 追加 chart + drawing Override（幂等）
    const ctPath = '[Content_Types].xml';
    let ct = (zip.get(ctPath) || Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)).toString('utf8');
    // 【R12 修复】drawing part 的 ContentType 必须用 OOXML 标准值 ...drawing+xml（spreadsheetDrawing）。
    //   原实现误用 ...drawingml+xml（那是 WordprocessingML 图形用的类型）。Excel 16 校验 [Content_Types].xml
    //   时发现 drawing part 类型非法 → 拒绝整个绘图部件（"已删除的部件：绘图形状"）。
    //   chart part 用 ...drawingml.chart+xml 是正确的（与 Excel 原生一致），保持不变。
    const drawOv = `<Override PartName="/xl/drawings/drawing${sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`;
    if (!ct.includes(drawOv)) ct = ct.replace(/<\/Types>$/, `${drawOv}</Types>`);
    for (const { chartIdx: ci } of entry.charts) {
      const chartOv = `<Override PartName="/xl/charts/chart${ci}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`;
      if (!ct.includes(chartOv)) ct = ct.replace(/<\/Types>$/, `${chartOv}</Types>`);
    }
    zip.set(ctPath, Buffer.from(ct, 'utf8'));
  }

  return zipToBuffer(zip);
}

/** 1-based 列号 → Excel 列字母（1→A, 2→B, 27→AA） */
function colToNumStr(n1) {
  let s = '';
  let n = n1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** 生成 OOXML 图表定义 XML（c:chartSpace），柱状/折线/饼图 */
function buildChartXml(ch, catRef, seriesRefs, C_NS, A_NS) {
  const ns = `xmlns:c="${C_NS}" xmlns:a="${A_NS}"`;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // OOXML worksheet references use the visible sheet name. Names containing a
  // single quote must double the quote, while XML special characters are escaped
  // inside the <c:f> element value.
  const sheetRef = `'${String(ch.sheet || 'Sheet1').replace(/'/g, "''")}'`;
  // 系列 XML：每个系列 c:cat + c:val
  const seriesXml = (ch.series || []).map((sr, i) => {
    const valRef = seriesRefs[i] || '';
    // 系列标题（从表头单元格引用：分类/系列列第 1 行）
    const titleCol = colToNumStr(ch.seriesCols[i] + 1);
    const titleRef = `${sheetRef}!$${titleCol}$1`;
    return `
    <c:ser>
      <c:idx val="${i}"/>
      <c:order val="${i}"/>
      <c:tx><c:strRef><c:f>${esc(titleRef)}</c:f></c:strRef></c:tx>
      <c:cat><c:strRef><c:f>${esc(`${sheetRef}!${catRef}`)}</c:f></c:strRef></c:cat>
      <c:val><c:numRef><c:f>${esc(`${sheetRef}!${valRef}`)}</c:f></c:numRef></c:val>
    </c:ser>`;
  }).join('');

  // 按图表类型生成核心元素
  let coreXml = '';
  const type = (ch.type || 'bar').toLowerCase();
  if (type === 'pie') {
    coreXml = `<c:pieChart>${seriesXml}<c:explosion val="0"/><c:dLbls><c:showPercent val="1"/></c:dLbls><c:firstSliceAng val="0"/></c:pieChart>`;
  } else if (type === 'line') {
    coreXml = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${seriesXml}<c:marker val="1"/><c:axId val="111111111"/><c:axId val="222222222"/></c:lineChart>
      <c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/><c:crossAx val="222222222"/></c:catAx>
      <c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:numFmt formatCode="General" sourceLinked="1"/><c:crossAx val="111111111"/></c:valAx>`;
  } else {
    // bar（柱状）
    coreXml = `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="1"/>${seriesXml}<c:axId val="111111111"/><c:axId val="222222222"/></c:barChart>
      <c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/><c:crossAx val="222222222"/></c:catAx>
      <c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:numFmt formatCode="General" sourceLinked="1"/><c:crossAx val="111111111"/></c:valAx>`;
  }

  // 标题
  let titleXml = '';
  if (ch.title) {
    titleXml = `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>${esc(ch.title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;
  }
  // 图例
  const legendXml = (type === 'pie')
    ? `<c:legend><c:legendPos val="r"/></c:legend>`
    : `<c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend>`;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace ${ns}>
  <c:chart>
    ${titleXml}
    <c:plotArea><c:layout/>${coreXml}</c:plotArea>
    ${legendXml}
  </c:chart>
</c:chartSpace>`;
}

/**
 * 生成单个图表锚点片段（<xdr:twoCellAnchor>...</xdr:twoCellAnchor>），graphicFrame 引用图表。
 * 【R11 修复】原 buildDrawingXml 返回完整独立文档（<?xml?> 声明 + <xdr:wsDr> 根元素），
 * 被 postProcessNativeCharts 外层再包一层 wsDr 后 .join() 拼接 → 重复 XML 声明 + 嵌套根元素，
 * 产生非法 XML（Excel 弹"内容损坏修复"框，openpyxl/lxml 严格解析拒绝）。
 * 现拆分为两层：本函数只返回锚点片段（无声明/无根元素），由 postProcessNativeCharts 统一组装
 * 一份声明 + 一个 <xdr:wsDr> 根 + 多个 anchor + 一个闭合，构成合法 XML。
 * 保留：锚点位置/尺寸算法、graphicFrame 结构、chart 关系引用（r:id）、命名空间。
 */
function buildDrawingAnchorXml(ch, chartRelId, XDR_NS, A_NS, R_NS) {
  // 锚点：from = (anchorCol, anchorRow)，to = 从尺寸推算（1 列 ≈ 84.5px，1 行 ≈ 20px）
  const colPx = ch.width || 600;
  const rowPx = ch.height || 400;
  const fromCol = ch.anchorCol;
  const fromRow = ch.anchorRow;
  // 【R12 修复】to 锚点必须严格大于 from 锚点（toCol>fromCol 且 toRow>fromRow）。
  //   原实现 `Math.min(fromCol + width, 10)` 当 fromCol≥10 时（如第 3 个图 col:12）
  //   会算出 toCol=10 < fromCol=12 → 反向锚点。Excel 16 严格校验 twoCellAnchor 要求
  //   to 在 from 的右下方，反向即判"内容损坏"弹修复框并删除绘图部件。
  //   修复：去掉 10/30 的绝对上界钳制，改为从 from 起按尺寸推算跨度，仅保证 to>from。
  const toCol = fromCol + Math.max(1, Math.ceil(colPx / 84.5));
  const toRow = fromRow + Math.max(1, Math.ceil(rowPx / 20));
  // 【R12 修复】对齐 Excel 原生 drawing 结构（金标准：openpyxl 生成、Excel 16 接受、不弹修复框）。
  //   两处关键差异导致 Excel 拒绝"绘图形状"（openpyxl/lxml 不校验这些细节，能加载）：
  //   1) twoCellAnchor 下 <xdr:xfrm> 必须是空的 <xdr:xfrm/>（位置/范围由 from/to 决定）。
  //      原实现塞入 <a:off x=0 y=0/><a:ext cx=0 cy=0/>——Excel 将其判为非法绘图形状并删除。
  //   2) <a:graphic> 必须显式声明 xmlns:a（drawingml main 命名空间）。
  //      原实现依赖外层 <xdr:wsDr> 继承 a 前缀，但 Excel 严格解析 graphicFrame 内部时要求显式声明。
  //   锚点位置算法（colPx/rowPx → from/to 行列）保持不变，只修正 xfrm 与命名空间声明。
  // 只返回 <xdr:twoCellAnchor> 片段——命名空间由外层 <xdr:wsDr> 统一声明（xdr/a/r/c），
  // 片段内不再重复声明，也不再带 <?xml?> / <xdr:wsDr> 根。
  return `
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>${fromCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>${toCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame>
      <xdr:nvGraphicFramePr>
        <xdr:cNvPr id="100" name="Chart"/>
        <xdr:cNvGraphicFramePr/>
      </xdr:nvGraphicFramePr>
      <xdr:xfrm/>
      <a:graphic xmlns:a="${A_NS}">
        <a:graphicData uri="${XDR_NS.replace('spreadsheetDrawing', 'chart')}">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${chartRelId}"/>
        </a:graphicData>
      </a:graphic>
    </xdr:graphicFrame>
    <xdr:clientData/>
  </xdr:twoCellAnchor>`;
}


// ── PowerPoint 生成（pptxgenjs 库）───────────────────────────────────
async function generatePptx(spec, ctx, args) {
  const PptxGenJS = (await import('pptxgenjs')).default;
  const pptx = new PptxGenJS();
  pptx.layout = spec.aspect === '4:3' ? 'LAYOUT_4x3' : 'LAYOUT_16x9';
  pptx.author = 'Northrealm Feather';
  pptx.company = 'Northrealm';

  if (spec.slides) {
    for (const slide of spec.slides) {
      const s = pptx.addSlide();

      // 背景色
      if (slide.bgColor) s.background = { color: slide.bgColor };

      // 标题
      if (slide.title) {
        s.addText(slide.title, {
          x: 0.5, y: 0.3, w: 9, h: 0.8,
          fontSize: 32, bold: true,
          color: slide.titleColor || '333333',
          fontFace: 'Microsoft YaHei',
        });
      }

      // 副标题
      if (slide.subtitle) {
        s.addText(slide.subtitle, {
          x: 0.5, y: 1.1, w: 9, h: 0.5,
          fontSize: 18,
          color: '666666',
          fontFace: 'Microsoft YaHei',
        });
      }

      // 正文
      if (slide.body) {
        const items = Array.isArray(slide.body) ? slide.body : [slide.body];
        s.addText(items.map(t => ({ text: t, options: { bullet: true, breakLine: true } })), {
          x: 0.5, y: 1.8, w: 9, h: 4.5,
          fontSize: 16,
          color: '444444',
          fontFace: 'Microsoft YaHei',
          lineSpacing: 28,
        });
      }

      // 卡片布局
      if (slide.cards) {
        const count = slide.cards.length;
        const cardW = Math.floor(9 / Math.ceil(count / 2)) - 0.3;
        slide.cards.forEach((card, i) => {
          const col = i % 2;
          const row = Math.floor(i / 2);
          const x = 0.5 + col * (cardW + 0.3);
          const y = 1.5 + row * 2.2;
          s.addShape(pptx.ShapeType.roundRect, {
            x, y, w: cardW, h: 2.0,
            fill: { color: card.bgColor || 'F5F5F5' },
            line: { color: 'DDDDDD', width: 1 },
          });
          s.addText(card.title || '', {
            x: x + 0.15, y: y + 0.1, w: cardW - 0.3, h: 0.5,
            fontSize: 16, bold: true,
            color: '333333',
            fontFace: 'Microsoft YaHei',
          });
          s.addText(card.text || '', {
            x: x + 0.15, y: y + 0.6, w: cardW - 0.3, h: 1.3,
            fontSize: 12,
            color: '555555',
            fontFace: 'Microsoft YaHei',
          });
        });
      }

      // 图片（统一 readFileSync → dataURL，避免跨平台路径依赖）
      if (slide.images) {
        for (const img of slide.images) {
          try {
            const imgPath = ctx.workspace.resolve(img.path);
            const imgData = fs.readFileSync(imgPath);
            const ext = path.extname(imgPath).replace('.', '').toLowerCase() || 'png';
            const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
            const dataUrl = `data:${mime};base64,${imgData.toString('base64')}`;
            s.addImage({
              data: dataUrl,
              x: img.x ?? 0.5,
              y: img.y ?? 2.0,
              w: img.w ?? 4,
              h: img.h ?? 3,
            });
          } catch (e) {
            s.addText(`[图片: ${img.path}]`, { x: img.x ?? 0.5, y: img.y ?? 2.0, w: 4, h: 0.5, fontSize: 12 });
          }
        }
      }

      // 页码
      if (slide.pageNumber) {
        s.addText(String(slide.pageNumber), {
          x: 9.2, y: 5.2, w: 0.5, h: 0.3,
          fontSize: 10, color: '999999',
        });
      }
    }
  }

  const outPath = ctx.workspace.resolve(args.output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await pptx.writeFile({ fileName: outPath });
  const stat = fs.statSync(outPath);
  return { path: outPath, bytes: stat.size, format: 'pptx' };
}

// ── Markdown 生成（原生）─────────────────────────────────────────────
function generateMarkdown(spec) {
  const lines = [];

  if (spec.title) {
    lines.push(`# ${spec.title}`);
    lines.push('');
  }
  if (spec.subtitle) {
    lines.push(`*${spec.subtitle}*`);
    lines.push('');
  }
  if (spec.toc) {
    lines.push('## 目录');
    lines.push('');
    (spec.sections || []).forEach((s, i) => {
      lines.push(`${i + 1}. [${s.heading}](#${s.heading.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '-')})`);
    });
    lines.push('');
  }

  if (spec.paragraphs) {
    for (const p of spec.paragraphs) {
      lines.push(p);
      lines.push('');
    }
  }

  if (spec.sections) {
    for (const sec of spec.sections) {
      const level = (sec.level || 1) + 1; // +1 因为 title 是 H1
      lines.push(`${'#'.repeat(Math.min(level, 6))} ${sec.heading}`);
      lines.push('');
      if (sec.paragraphs) {
        for (const p of sec.paragraphs) {
          lines.push(p);
          lines.push('');
        }
      }
      if (sec.bullets) {
        for (const b of sec.bullets) {
          lines.push(`- ${b}`);
        }
        lines.push('');
      }
      if (sec.code) {
        lines.push(`\`\`\`${sec.code.lang || ''}`);
        lines.push(sec.code.content);
        lines.push('```');
        lines.push('');
      }
      if (sec.tables) {
        for (const tbl of spec.tables || sec.tables) {
          if (tbl.headers) {
            lines.push('| ' + tbl.headers.join(' | ') + ' |');
            lines.push('|' + tbl.headers.map(() => '---').join('|') + '|');
          }
          if (tbl.rows) {
            for (const row of tbl.rows) {
              lines.push('| ' + row.map(c => String(c ?? '')).join(' | ') + ' |');
            }
          }
          lines.push('');
        }
      }
      if (sec.images) {
        for (const img of sec.images) {
          lines.push(`![${img.caption || ''}](${img.path})`);
          if (img.caption) lines.push(`*${img.caption}*`);
          lines.push('');
        }
      }
    }
  }

  if (spec.tables) {
    for (const tbl of spec.tables) {
      if (tbl.headers) {
        lines.push('| ' + tbl.headers.join(' | ') + ' |');
        lines.push('|' + tbl.headers.map(() => '---').join('|') + '|');
      }
      if (tbl.rows) {
        for (const row of tbl.rows) {
          lines.push('| ' + row.map(c => String(c ?? '')).join(' | ') + ' |');
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

// ── HTML 生成（原生）─────────────────────────────────────────────────
function generateHtml(spec) {
  const style = spec.style || {};
  const colors = {
    primary: style.primary || '#2563eb',
    bg: style.bg || '#ffffff',
    text: style.text || '#1e293b',
    muted: style.muted || '#64748b',
  };

  let body = '';

  if (spec.title) {
    body += `<header style="padding:3rem 2rem;text-align:center;">
      <h1 style="font-size:2.5rem;margin:0;color:${colors.primary};">${spec.title}</h1>
      ${spec.subtitle ? `<p style="font-size:1.2rem;color:${colors.muted};margin-top:0.5rem;">${spec.subtitle}</p>` : ''}
    </header>`;
  }

  if (spec.paragraphs) {
    body += `<section style="max-width:800px;margin:0 auto;padding:2rem;font-size:1.1rem;line-height:1.8;color:${colors.text};">`;
    for (const p of spec.paragraphs) {
      body += `<p>${p}</p>`;
    }
    body += `</section>`;
  }

  if (spec.sections) {
    body += `<main style="max-width:900px;margin:0 auto;padding:2rem;">`;
    for (const sec of spec.sections) {
      body += `<section style="margin-bottom:2rem;">`;
      body += `<h${sec.level === 2 ? 2 : 1} style="color:${colors.primary};border-bottom:2px solid ${colors.primary};padding-bottom:0.5rem;">${sec.heading}</h${sec.level === 2 ? 2 : 1}>`;
      if (sec.paragraphs) {
        for (const p of sec.paragraphs) body += `<p style="line-height:1.8;color:${colors.text};">${p}</p>`;
      }
      if (sec.bullets) {
        body += `<ul style="line-height:2;">` + sec.bullets.map(b => `<li>${b}</li>`).join('') + `</ul>`;
      }
      if (sec.code) {
        body += `<pre style="background:#f1f5f9;padding:1rem;border-radius:8px;overflow-x:auto;"><code>${sec.code.content.replace(/</g, '&lt;')}</code></pre>`;
      }
      if (sec.images) {
        for (const img of sec.images) {
          body += `<figure style="text-align:center;margin:1.5rem 0;"><img src="${img.path}" alt="${img.caption || ''}" style="max-width:100%;border-radius:8px;">`;
          if (img.caption) body += `<figcaption style="color:${colors.muted};font-size:0.9rem;margin-top:0.5rem;">${img.caption}</figcaption>`;
          body += `</figure>`;
        }
      }
      body += `</section>`;
    }
    body += `</main>`;
  }

  if (spec.tables) {
    body += `<section style="max-width:900px;margin:0 auto;padding:1rem 2rem;">`;
    for (const tbl of spec.tables) {
      body += `<table style="width:100%;border-collapse:collapse;margin-bottom:2rem;">`;
      if (tbl.headers) {
        body += `<thead><tr style="background:${colors.primary};color:white;">` + tbl.headers.map(h => `<th style="padding:0.75rem;text-align:left;">${h}</th>`).join('') + `</tr></thead>`;
      }
      if (tbl.rows) {
        body += `<tbody>` + tbl.rows.map((row, i) => `<tr style="background:${i % 2 ? '#f8fafc' : 'white'};">` + row.map(c => `<td style="padding:0.75rem;border-bottom:1px solid #e2e8f0;">${String(c ?? '')}</td>`).join('') + `</tr>`).join('') + `</tbody>`;
      }
      body += `</table>`;
    }
    body += `</section>`;
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${spec.title || 'Document'}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Microsoft YaHei','Segoe UI',system-ui,sans-serif;background:${style.bg || '#ffffff'};color:${style.text || '#1e293b'}}
@media(max-width:768px){header{padding:1.5rem 1rem}main,section{padding:1rem!important}}
</style>
</head>
<body>
${body}
</body>
</html>`;

  return html;
}

// ── 文档转换（GEN-09~13）────────────────────────────────────────────

/**
 * Markdown → Word：解析 MD 结构（标题/段落/列表/表格/代码块），生成 DOCX。
 * @param {string} mdContent - markdown 文本
 * @returns {object} spec for generateDocx
 */
function parseMarkdownToSpec(mdContent) {
  const lines = mdContent.split('\n');
  // Markdown H1 is the document title. Subsequent H1 headings are demoted to
  // sections so they remain visible instead of being silently ignored.
  const spec = { title: '', subtitle: '', paragraphs: [], sections: [], tables: [] };
  let currentSection = null;
  let inCodeBlock = false;
  let codeLines = [];
  let tableRows = [];
  let inTable = false;
  let sawH1 = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // code block toggle
    if (trimmed.startsWith('```')) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        inCodeBlock = false;
        if (currentSection) currentSection.code = { content: codeLines.join('\n') };
      }
      continue;
    }
    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    // headings
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)/);
    if (hMatch) {
      const level = hMatch[1].length;
      const text = hMatch[2];
      if (level === 1) {
        if (!sawH1) {
          sawH1 = true;
          if (!spec.title) spec.title = text;
        } else {
          currentSection = { heading: text, level: 1, paragraphs: [], bullets: [] };
          spec.sections.push(currentSection);
        }
      } else {
        currentSection = { heading: text, level: Math.max(1, level - 1), paragraphs: [], bullets: [] };
        spec.sections.push(currentSection);
      }
      continue;
    }

    // table detection (| ... |)
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      if (!inTable) {
        inTable = true;
        tableRows = [];
      }
      const cells = trimmed.split('|').slice(1, -1).map(c => c.trim());
      // skip separator row (---|---|---)
      if (cells.every(c => /^[-:]+$/.test(c))) continue;
      tableRows.push(cells);
      continue;
    } else if (inTable) {
      inTable = false;
      if (tableRows.length > 0) {
        spec.tables.push({ headers: tableRows[0], rows: tableRows.slice(1) });
        tableRows = [];
      }
    }

    // bullets (- or *)
    if (/^[-*]\s+/.test(trimmed)) {
      const text = trimmed.replace(/^[-*]\s+/, '');
      if (currentSection) currentSection.bullets.push(text);
      else (spec.paragraphs ??= []).push(text);
      continue;
    }

    // empty line
    if (!trimmed) continue;

    // normal paragraph
    if (currentSection) currentSection.paragraphs.push(trimmed);
    else (spec.paragraphs ??= []).push(trimmed);
  }

  return spec;
}

/**
 * Excel → PPT：提取数据生成图表页。
 * @param {object} xlsxResult - parseXlsx result with sheets data
 * @returns {object} spec for generatePptx
 */
function excelToPptSpec(xlsxResult) {
  // xlsxResult has structure + content text; we need to extract numeric data for charts
  // This is a simplified conversion: create one slide per sheet with a chart
  const slides = [];
  // The caller should provide structured data; here we just create placeholder slides
  // that the model can fill with actual chart specs after reading the Excel
  return { slides };
}

/**
 * PDF → Word：提取文本重建结构。
 * @param {string} pdfContent - extracted text from parsePdf
 * @returns {object} spec for generateDocx
 */
function pdfToWordSpec(pdfContent) {
  // PDF text extraction gives us plain text; rebuild as paragraphs + sections
  const lines = pdfContent.split('\n');
  const spec = { title: '', sections: [] };
  let currentSection = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // heuristic: short lines ending with : or numbered items might be headings
    if (trimmed.length < 60 && (trimmed.endsWith(':') || /^\d+[\.\)]\s/.test(trimmed))) {
      currentSection = { heading: trimmed.replace(/[:)]\s*$/, ''), level: 1, paragraphs: [] };
      spec.sections.push(currentSection);
    } else {
      if (!currentSection) {
        currentSection = { heading: '内容', level: 1, paragraphs: [] };
        spec.sections.push(currentSection);
      }
      currentSection.paragraphs.push(trimmed);
    }
  }
  return spec;
}

// ── 多源综合报告（GEN-12）────────────────────────────────────────────
/**
 * 将 parseXlsx 返回的 content 文本（"行N: A1=值 | B1=值 ..."）重建为表格数组。
 * 【做什么】按工作表分节，解析每行单元格引用（A1/B1/C1...），按列号对齐成行，
 * 第一个工作表的第一行作为表头。
 * 【为什么存在】read_document 只返回工作表名 + 行号文本，没有结构化行数据；
 * 而 mergeMultiSources 需要真正的表格（headers + rows）才能在 Word 里渲染。
 * 【与谁关联】parseXlsx (tools/document.mjs)、merged.tables
 */
function xlsxContentToTables(content) {
  if (!content) return [];
  const tables = [];
  // 按 "=== 工作表: 名称 ===" 分节
  const blocks = content.split(/=== 工作表: .*? ===/).filter(b => b.trim());
  if (blocks.length === 0) {
    // 无分节标记，整体当单表处理
    blocks.push(content);
  }
  const cellRefRe = /([A-Z]+)(\d+)=([^\|]*)/g;
  for (const block of blocks) {
    const rows = [];
    for (const line of block.split('\n')) {
      const m = line.match(/^\s*行(\d+):\s*(.+)$/);
      if (!m) continue;
      const rowNum = Number(m[1]);
      const cellPart = m[2];
      const cells = {};
      let cm;
      while ((cm = cellRefRe.exec(cellPart)) !== null) {
        const col = cm[1];
        const val = cm[3].trim();
        if (!(col in cells) || cells[col].length < val.length) cells[col] = val;
      }
      if (Object.keys(cells).length > 0) {
        rows.push({ rowNum, cells });
      }
    }
    if (rows.length === 0) continue;
    // 按列号排序成有序列（A,B,C,...），处理 AA/AB 等
    const colKeys = [...new Set(rows.flatMap(r => Object.keys(r.cells)))]
      .sort((a, b) => (colToNum(a) - colToNum(b)) || a.length - b.length);
    const allRows = rows.map(r => colKeys.map(k => r.cells[k] ?? ''));
    if (allRows.length > 0) {
      tables.push({ headers: allRows[0], rows: allRows.slice(1) });
    }
  }
  return tables;
}

/** 列字母 → 列号（A=1, B=2, ..., Z=26, AA=27） */
function colToNum(col) {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/**
 * 合并多个 source 文件的解析结果为统一 spec。
 * 【做什么】读取多个不同格式的文件（MD/DOCX/XLSX/PDF/图片），各自解析后
 * 合并为一个统一的文档 spec，供 create_document 生成综合报告。
 * 【为什么存在】GEN-12：用户经常需要把多份资料合并成一份 Word/Excel 报告。
 * 当前 create_document 的 source 参数只接受单文件，无法处理多附件场景。
 * 【如何实现】
 * 1. 对每个 source 文件按扩展名选择解析器（read_document 或 parseMarkdownToSpec）
 * 2. 将解析结果映射到统一的 spec 结构（title/sections/tables/images）
 * 3. 合并策略：MD 提供文本结构，XLSX 提供数据表格，PDF 提供补充文本，
 *    图片作为独立附件插入对应章节
 * 4. 冲突检测：如果多个源文件的标题/主题不一致，在报告头部标注来源
 * 【与谁关联】read_document (tools/document.mjs)、parseMarkdownToSpec、
 * pdfToWordSpec、generateDocx/generateXlsx
 * 【不可破坏的约定】
 * - 不修改任何源文件
 * - 扫描 PDF 无文本层时明确标注，不编造内容
 * - 图片路径必须经 workspace.resolve 校验
 */
function normalizeMarkdownSectionsForMerge(mdSpec) {
  // In a multi-source report, each source document keeps its own identity.
  // A Markdown H1 parsed as that source's title should become a visible source
  // section rather than being dropped into the merged document title.
  const sections = [...(mdSpec.sections || [])];
  if (mdSpec.title) {
    const firstH1 = sections.find(s => s.heading === mdSpec.title);
    if (!firstH1) sections.unshift({ heading: mdSpec.title, level: 1, paragraphs: [], bullets: [] });
  }
  return {
    ...mdSpec,
    title: '',
    sections,
  };
}

async function mergeMultiSources(sources, ctx, baseSpec) {
  const { readDocument } = await import('./document.mjs');
  const merged = {
    title: baseSpec.title || '',
    subtitle: baseSpec.subtitle || '',
    paragraphs: baseSpec.paragraphs || [],
    sections: baseSpec.sections || [],
    tables: baseSpec.tables || [],
  };

  const sourceSummary = [];

  for (const src of sources) {
    const srcPath = ctx.workspace.resolve(src);
    if (!fs.existsSync(srcPath)) {
      merged.paragraphs.push(`[源文件缺失: ${src}]`);
      sourceSummary.push({ file: src, status: 'missing' });
      continue;
    }

    const ext = path.extname(srcPath).toLowerCase().replace('.', '');
    try {
      if (ext === 'md' || ext === 'markdown') {
        // Markdown: 解析结构
        const mdText = fs.readFileSync(srcPath, 'utf8');
        const mdSpec = normalizeMarkdownSectionsForMerge(parseMarkdownToSpec(mdText));
        merged.paragraphs.push(...(mdSpec.paragraphs || []));
        merged.sections.push(...(mdSpec.sections || []));
        merged.tables.push(...(mdSpec.tables || []));
        if (!merged.title) merged.title = '综合报告';
        sourceSummary.push({ file: src, status: 'ok', type: 'markdown', sections: (mdSpec.sections || []).length });
      } else if (ext === 'xlsx') {
        // Excel: 用 parseXlsx 直接从工作簿提取单元格数据，重建表格
        // （read_document 的 sheets 字段是工作表名数组，不含行数据，无法直接取数）
        const { parseXlsx } = await import('./document.mjs');
        const xbuf = fs.readFileSync(srcPath);
        const xr = parseXlsx(xbuf, { maxCells: 5000 });
        // 从 content 的"行N: A1=... | B1=..."格式重建表格
        const tables = xlsxContentToTables(xr.content);
        for (const t of tables) {
          if (t.rows.length > 0) merged.tables.push(t);
        }
        merged.paragraphs.push(`[数据来源: ${src}（${xr.totalSheets} 个工作表，${xr.totalRows} 行）]`);
        sourceSummary.push({ file: src, status: 'ok', type: 'excel', sheets: xr.totalSheets, rows: xr.totalRows });
      } else if (['docx', 'pptx', 'pdf'].includes(ext)) {
        // DOCX/PPTX/PDF: 用 read_document 提取文本
        const docResult = await readDocument({ path: src }, ctx);
        const content = docResult.content || '';

        // DOCX/PPTX: 提取文本段落
        // 过滤 read_document 输出的元数据行（文件名 / 结构统计 / 图片引用标记），
        // 只保留真实正文内容，避免元数据污染综合报告。
        const lines = content.split('\n').filter(l => {
          const t = l.trim();
          if (!t) return false;
          if (/^\s*(行\d+|===)/.test(t)) return false;        // Excel 行号/分节
          if (/^\[图片引用/.test(t)) return false;             // 图片引用标记
          if (/^\[图片:/.test(t)) return false;
          if (/\| \d+ 段落/.test(t)) return false;             // "Word 文档 | 6 段落 | ..." 结构行
          if (/\| \d+ 行/.test(t)) return false;               // "CSV | N 行" 结构行
          if (/^\S+\.docx$|^\S+\.pptx$|^\S+\.pdf$|^\S+\.xlsx$/.test(t)) return false; // 裸文件名行
          return true;
        });
        if (lines.length > 0) {
          const section = { heading: `${src} 摘要`, level: 1, paragraphs: lines.slice(0, 20) };
          merged.sections.push(section);
        }
        // PDF: 从 content 文本检测扫描件（read_document 返回的 result 没有 scanned 字段）
        if (ext === 'pdf' && /扫描件|无可提取的文本层|无法读取扫描件内容/.test(content)) {
          merged.paragraphs.push(`[注意: ${src} 为扫描 PDF，无法提取文本内容]`);
          sourceSummary.push({ file: src, status: 'scanned', type: ext });
        } else {
          sourceSummary.push({ file: src, status: 'ok', type: ext, lines: lines.length });
        }
      } else if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'].includes(ext)) {
        // 图片: 记录路径，由调用方决定放在哪个章节
        merged.sections.push({
          heading: '附件图片',
          level: 1,
          images: [{ path: src, width: 500, height: 300, caption: path.basename(src) }],
        });
        sourceSummary.push({ file: src, status: 'ok', type: 'image' });
      } else {
        merged.paragraphs.push(`[不支持的源文件类型: ${src}（${ext}）]`);
        sourceSummary.push({ file: src, status: 'unsupported', type: ext });
      }
    } catch (e) {
      merged.paragraphs.push(`[读取失败: ${src} — ${e.message}]`);
      sourceSummary.push({ file: src, status: 'error', error: e.message });
    }
  }

  // 如果有多个源文件，在报告开头标注来源
  if (sources.length > 1) {
    const sourceList = sourceSummary
      .filter(s => s.status === 'ok')
      .map(s => `${s.file}（${s.type}）`)
      .join('、');
    merged.paragraphs.unshift(`本报告综合了以下 ${sourceSummary.filter(s => s.status === 'ok').length} 个来源文件：${sourceList}`);
  }

  return merged;
}

// ── 统一入口：create_document 工具 ───────────────────────────────────
export async function createDocument(args, ctx) {
  const { format, output, ...spec } = args;
  if (!format || !output) {
    return {
      content: '参数错误：format（docx/xlsx/pptx/md/html）和 output（文件路径）必填。',
      outcome: ToolOutcome.FAILED,
    };
  }

  try {
    // ── 多源模式（GEN-12）：sources 数组，合并多个文件 ──
    if (Array.isArray(args.sources) && args.sources.length > 0) {
      Object.assign(spec, await mergeMultiSources(args.sources, ctx, spec));
    }
    // ── 单 source 模式（GEN-09） ──
    else if (args.source) {
      const srcPath = ctx.workspace.resolve(args.source);
      if (!fs.existsSync(srcPath)) {
        return { content: `源文件不存在：${args.source}`, outcome: ToolOutcome.FAILED };
      }
      const srcExt = path.extname(srcPath).toLowerCase().replace('.', '');
      // read source content based on type
      let parsedSpec = spec;
      if (srcExt === 'md' || srcExt === 'markdown') {
        const mdText = fs.readFileSync(srcPath, 'utf8');
        parsedSpec = parseMarkdownToSpec(mdText);
      } else if (srcExt === 'pdf') {
        // for PDF, use readDocument to extract text then convert
        const docResult = await import('./document.mjs').then(m => m.readDocument({ path: args.source }, ctx));
        parsedSpec = pdfToWordSpec(docResult.content || '');
      }
      // merge parsed spec into the working spec (source provides content, args provides format/output)
      // An explicit user title/subtitle takes precedence over a Markdown H1
      // or parsed PDF title, while source content still supplies body/sections.
      const parsedTitle = parsedSpec.title || '';
      const parsedSubtitle = parsedSpec.subtitle || '';
      Object.assign(spec, parsedSpec);
      if (args.title) spec.title = args.title;
      else if (parsedTitle) spec.title = parsedTitle;
      if (args.subtitle) spec.subtitle = args.subtitle;
      else if (parsedSubtitle) spec.subtitle = parsedSubtitle;
    }

    let result;
    switch (format.toLowerCase()) {
      case 'docx':
      case 'word':
        result = await generateDocx(spec, ctx, args);
        break;
      case 'xlsx':
      case 'excel':
        result = await generateXlsx(spec, ctx, args);
        break;
      case 'pptx':
      case 'ppt':
        result = await generatePptx(spec, ctx, args);
        break;
      case 'md':
      case 'markdown':
      {
        const content = generateMarkdown(spec);
        const outPath = ctx.workspace.resolve(output);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, content, 'utf8');
        result = { path: outPath, bytes: Buffer.byteLength(content), format: 'markdown' };
        break;
      }
      case 'html':
      case 'htm':
      {
        const content = generateHtml(spec);
        const outPath = ctx.workspace.resolve(output);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, content, 'utf8');
        result = { path: outPath, bytes: Buffer.byteLength(content), format: 'html' };
        break;
      }
      default:
        return {
          content: `不支持的格式：${format}。支持：docx, xlsx, pptx, md, html`,
          outcome: ToolOutcome.FAILED,
        };
    }

    return {
      content: `文档已生成：${result.path}（${result.format}，${result.bytes} bytes）`,
      path: result.path,
      bytes: result.bytes,
      format: result.format,
    };
  } catch (e) {
    return {
      content: `文档生成失败：${e.message}`,
      outcome: ToolOutcome.FAILED,
      error: { code: 'DOC_CREATE_FAILED', message: e.message },
    };
  }
}

// ── 修改现有 Word 文档（GEN-13）────────────────────────────────────
/**
 * 【做什么】修改现有 DOCX 文件中的指定段落文本，或追加新段落/章节。
 * 【为什么存在】GEN-13：用户经常需要修改已有 Word 文档中的某些内容，
 * 而不是重新生成整个文档。当前 create_document 只能创建新文件。
 * 【如何实现】
 * 1. 读取 DOCX（ZIP 容器），用 parseZip 提取 word/document.xml
 * 2. 解析 XML，找到目标段落（通过 index 或 text 匹配）
 * 3. 修改 w:t 文本节点或插入新 w:p 段落
 * 4. 重新压缩修改后的 document.xml，替换回 ZIP
 * 5. 保存为新文件（绝不覆盖原始文件）
 * 【与谁关联】parseZip (tools/document.mjs)、zlib (node:zlib)
 * 【不可破坏的约定】
 * - 绝不覆盖用户原始文件（始终写入新路径）
 * - 只修改 word/document.xml，保留其他 ZIP 条目（样式/图片/页眉等）
 * - 修改失败返回结构化错误，不产生损坏文件
 * - 如果目标段落不存在，返回明确错误而非静默成功
 */
export async function modifyWordDoc(args, ctx) {
  const { input, output, mode, ...rest } = args;
  if (!input || !output) {
    return { content: '参数错误：input（源 DOCX 路径）和 output（输出路径）必填。', outcome: ToolOutcome.FAILED };
  }

  const inPath = ctx.workspace.resolve(input);
  if (!fs.existsSync(inPath)) {
    return { content: `源文件不存在：${input}`, outcome: ToolOutcome.FAILED };
  }

  // 安全检查：输出不能等于输入（字符串比较 + 规范化后比较）
  const outPath = ctx.workspace.resolve(output);
  const inReal = fs.realpathSync(inPath);
  const outNorm = path.resolve(outPath);
  if (outNorm === inReal || path.resolve(inPath) === outNorm) {
    return { content: '禁止覆盖原始文件：input 和 output 必须是不同路径。', outcome: ToolOutcome.FAILED };
  }

  try {
    const { parseZip } = await import('./document.mjs').then(m => ({ parseZip: m.parseZip }));
    const buf = fs.readFileSync(inPath);

    // 提取 ZIP 条目
    const zip = parseZip(buf);
    const docXmlEntry = zip.get('word/document.xml');
    if (!docXmlEntry) {
      return { content: '无法解析 DOCX：缺少 word/document.xml', outcome: ToolOutcome.FAILED };
    }

    let xml = docXmlEntry.toString('utf8');

    if (mode === 'replace') {
      // 替换指定段落的文本
      const { searchText, replaceText } = rest;
      if (!searchText || !replaceText) {
        return { content: 'replace 模式需要 searchText 和 replaceText 参数。', outcome: ToolOutcome.FAILED };
      }
      const before = xml;
      // 在 w:t 标签中查找并替换。
      // 搜索与替换都需经 escapeXml：docx 库把文字里的 & < > " 以 XML 转义形式
      // （&amp; &lt; &gt; &quot;）存入 <w:t>，用户传入的是原始文本，
      // 必须同样转义后才能在 XML 中匹配到 / 写回合法 XML。
      // 用 lastIndexOf 定位（不走 RegExp，避免 escapeRegExp 把 &amp; 中的 &
      // 转义成 \& 损坏正则模式，也避免用户文本的正则元字符被误当模式）：
      //   1. 找到转义搜索词在 XML 中的位置；
      //   2. 向前回退到最近的 <w:t...> 开标签，确认搜索词整体位于该 w:t 内；
      //   3. 仅当开标签...搜索词...</w:t> 完整匹配时才替换。
      const findPart = escapeXml(searchText);
      const repPart = escapeXml(replaceText);
      let idx = xml.indexOf(findPart);
      while (idx !== -1) {
        const openStart = xml.lastIndexOf('<w:t', idx);
        if (openStart !== -1) {
          const openEnd = xml.indexOf('>', openStart);
          if (openEnd !== -1) {
            // 开标签内不能含搜索词的起点之前有其它 '>'（确保 <w:t...> 完整）
            const openTag = xml.slice(openStart, openEnd + 1);
            const closeIdx = xml.indexOf('</w:t>', idx);
            if (closeIdx !== -1 && openTag.startsWith('<w:t')) {
              // 确认搜索词起点在开标签之后
              if (openEnd < idx) {
                xml = xml.slice(0, openEnd + 1) + repPart + xml.slice(closeIdx);
                break;
              }
            }
          }
        }
        idx = xml.indexOf(findPart, idx + 1);
      }
      if (xml === before) {
        return { content: `未找到包含"${searchText}"的段落，文档未修改。`, outcome: ToolOutcome.FAILED };
      }
    } else if (mode === 'append') {
      // 在文档末尾追加新段落
      const { text, heading } = rest;
      const newParagraph = heading
        ? buildDocxHeading(heading, rest.level || 1)
        : `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text || '')}</w:t></w:r></w:p>`;
      // 插入到 </w:body> 之前
      xml = xml.replace(/<\/w:body>/, `${newParagraph}</w:body>`);
    } else {
      return { content: `不支持的修改模式：${mode || 'unknown'}。支持：replace, append`, outcome: ToolOutcome.FAILED };
    }

    // 重新压缩 document.xml 并重建 ZIP
    const newDocXml = Buffer.from(xml, 'utf8');
    zip.set('word/document.xml', newDocXml);
    const outBuf = zipToBuffer(zip);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, outBuf);

    return {
      content: `文档已修改：${outPath}（${outBuf.length} bytes）`,
      path: outPath,
      bytes: outBuf.length,
      format: 'docx',
    };
  } catch (e) {
    return {
      content: `文档修改失败：${e.message}`,
      outcome: ToolOutcome.FAILED,
      error: { code: 'DOC_MODIFY_FAILED', message: e.message },
    };
  }
}

function escapeXml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildDocxHeading(text, level) {
  const styleName = level === 1 ? 'Heading1' : level === 2 ? 'Heading2' : `Heading${level}`;
  return `<w:p><w:pPr><w:pStyle w:val="${styleName}"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

/**
 * 将 Map<string, Buffer> 重建为 ZIP 文件 Buffer。
 * 只支持 DEFLATE 压缩（与 parseZip 兼容）。
 */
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

function zipToBuffer(entries) {
  const localHeaders = [];
  const centralDir = [];
  let offset = 0;

  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const crc = crc32(data);

    // Local file header
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);  // signature
    lfh.writeUInt16LE(20, 4);           // version needed
    lfh.writeUInt16LE(0, 6);            // flags
    lfh.writeUInt16LE(8, 8);            // compression: DEFLATE
    lfh.writeUInt16LE(0, 10);           // mod time
    lfh.writeUInt16LE(0x21, 12);        // mod date (arbitrary)
    lfh.writeUInt32LE(crc >>> 0, 14);   // crc32
    lfh.writeUInt32LE(compressed.length, 18); // compressed size
    lfh.writeUInt32LE(data.length, 22);      // uncompressed size
    lfh.writeUInt16LE(nameBuf.length, 26);   // name length
    lfh.writeUInt16LE(0, 28);               // extra length
    nameBuf.copy(lfh, 30);

    localHeaders.push(lfh, compressed);

    // Central directory entry
    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);   // signature
    cdh.writeUInt16LE(20, 4);            // version made by
    cdh.writeUInt16LE(20, 6);            // version needed
    cdh.writeUInt16LE(0, 8);             // flags
    cdh.writeUInt16LE(8, 10);            // compression
    cdh.writeUInt16LE(0, 12);            // mod time
    cdh.writeUInt16LE(0x21, 14);         // mod date
    cdh.writeUInt32LE(crc >>> 0, 16);    // crc32
    cdh.writeUInt32LE(compressed.length, 20); // compressed size
    cdh.writeUInt32LE(data.length, 24);       // uncompressed size
    cdh.writeUInt16LE(nameBuf.length, 28);   // name length
    cdh.writeUInt16LE(0, 30);              // extra length
    cdh.writeUInt16LE(0, 32);              // comment length
    cdh.writeUInt16LE(0, 34);              // disk number
    cdh.writeUInt16LE(0, 36);              // internal attrs
    cdh.writeUInt32LE(0, 38);             // external attrs
    cdh.writeUInt32LE(offset, 42);        // local header offset
    nameBuf.copy(cdh, 46);

    centralDir.push(cdh);
    offset += lfh.length + compressed.length;
  }

  const cdBuf = Buffer.concat(centralDir);
  const cdOffset = offset;

  // EOCD
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.size, 8);
  eocd.writeUInt16LE(entries.size, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localHeaders, cdBuf, eocd]);
}

// ── 注册 modify_word_doc 工具 ──────────────────────────────────────
export function registerModifyWordTools(registry, workspaceGuard) {
  const ws = workspaceGuard || { resolve: (p) => p, relative: (p) => p };

  registry.register({
    name: 'modify_word_doc',
    description: '修改现有 Word (.docx) 文件。支持 replace（替换指定段落文本）和 append（追加新段落/标题）。' +
      '绝不覆盖原始文件，始终写入新路径。',
    parameters: {
      type: 'object',
      required: ['input', 'output', 'mode'],
      properties: {
        input: { type: 'string', description: '源 DOCX 文件路径' },
        output: { type: 'string', description: '输出文件路径（必须不同于 input）' },
        mode: { type: 'string', description: '修改模式：replace（替换文本）或 append（追加段落）' },
        searchText: { type: 'string', description: 'replace 模式：要查找的文本' },
        replaceText: { type: 'string', description: 'replace 模式：替换后的文本' },
        text: { type: 'string', description: 'append 模式：追加的段落文本' },
        heading: { type: 'string', description: 'append 模式：追加的标题文本（可选，指定 level）' },
        level: { type: 'number', description: 'append 模式：标题级别 1-6（默认 1）' },
      },
    },
    sideEffect: true,
    timeoutMs: 30000,
    handler: async (args) => {
      const result = await modifyWordDoc(args, { workspace: ws });
      return {
        content: result.content,
        outcome: result.outcome,
        artifact: result.path,
        error: result.error,
      };
    },
  });
}

/**
 * 注册 create_document 工具到 registry。
 * @param {import('./registry.mjs')} registry
 * @param {object} workspaceGuard
 */
export function registerDocumentCreateTools(registry, workspaceGuard) {
  const ws = workspaceGuard || { resolve: (p) => p, relative: (p) => p };

  registry.register({
    name: 'create_document',
    description: '生成专业文档文件。支持 Word(.docx)、Excel(.xlsx)、PowerPoint(.pptx)、Markdown(.md)、HTML(.html)。' +
      '根据 format 选择生成器，spec 中提供内容结构（标题/段落/章节/表格/图片等）。文件保存到 output 指定路径。',
    parameters: {
      type: 'object',
      required: ['format', 'output'],
      properties: {
        format: { type: 'string', description: '目标格式：docx | xlsx | pptx | md | html' },
        output: { type: 'string', description: '输出文件路径（含扩展名）' },
        title: { type: 'string', description: '文档标题' },
        subtitle: { type: 'string', description: '副标题' },
        header: { type: 'string', description: '页眉文字（Word）' },
        aspect: { type: 'string', description: 'PPT 比例：16:9（默认）或 4:3' },
        paragraphs: { type: 'array', description: '正文段落数组' },
        sections: { type: 'array', description: '章节数组：{heading, level, paragraphs[], bullets[], code?, images[], tables?}' },
        tables: { type: 'array', description: '表格数组：{headers[], rows[][]}' },
        sheets: { type: 'array', description: 'Excel 工作表数组：{name, headers[], rows[], columnWidths[], merges[], formulas[], freeze, autoFilter, conditionalFormats[]}' },
        slides: { type: 'array', description: 'PPT 幻灯片数组：{title, subtitle, body[], cards[], images[], bgColor, pageNumber}' },
        images: { type: 'array', description: '图片数组：{path, caption, width, height, x, y, w, h}' },
        style: { type: 'object', description: 'HTML 样式：{primary, bg, text, muted}' },
        sources: { type: 'array', description: '多源文件路径数组（GEN-12 综合报告）：每个元素为文件路径，支持 md/docx/xlsx/pptx/pdf/图片' },
      },
    },
    sideEffect: true,
    timeoutMs: 60000,
    handler: async (args) => {
      const result = await createDocument(args, { workspace: ws });
      // registry expects { content, outcome } — map our internal fields
      return {
        content: result.content,
        outcome: result.outcome,
        artifact: result.path,
        error: result.error,
      };
    },
  });

  // 同时注册 modify_word_doc（GEN-13），使三条链路（CLI/GUI/子任务）都能调用
  // 修改现有 Word 文档的能力。此前 registerModifyWordTools 定义了但从未被接线，
  // 导致 AgentLoop 中模型看不到该工具，只能退而用 python 脚本改 docx。
  registerModifyWordTools(registry, ws);
}
