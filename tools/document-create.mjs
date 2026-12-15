// Document creation: generates Word, Excel, PowerPoint, Markdown, and HTML files with native formatting.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ToolOutcome } from '../core/contracts.mjs';
import { parseZip as _parseZip } from './document.mjs';

async function generateDocx(spec, ctx, args) {
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
    HeadingLevel, AlignmentType, ImageRun, PageNumber, Header, Footer,
    BorderStyle, WidthType, ShadingType, PageBreak } = await import('docx');

  const children = [];

  if (spec.title) {
    children.push(new Paragraph({
      text: spec.title,
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 200 },
    }));
  }

  if (spec.subtitle) {
    children.push(new Paragraph({
      text: spec.subtitle,
      heading: HeadingLevel.SUBTITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 300 },
    }));
  }

  if (spec.paragraphs) {
    for (const p of spec.paragraphs) {
      children.push(new Paragraph({
        text: p,
        spacing: { after: 120, line: 360 },
      }));
    }
  }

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


function svgChartToPng(chart) {
  const W = chart.width || 600;
  const H = chart.height || 400;
  const pad = { top: 50, right: 30, bottom: 60, left: 60 };
  const cw = W - pad.left - pad.right;
  const ch = H - pad.top - pad.bottom;

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" style="background:#fff;font-family:Microsoft YaHei,sans-serif;">`;

  if (chart.title) {
    svg += `<text x="${W/2}" y="30" text-anchor="middle" font-size="16" fill="#333">${chart.title}</text>`;
  }

  const type = (chart.type || 'bar').toLowerCase();

  if (type === 'pie') {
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
      const midAngle = startAngle - slice / 2;
      const lx = cx + (r + 20) * Math.cos(midAngle);
      const ly = cy + (r + 20) * Math.sin(midAngle);
      svg += `<text x="${lx}" y="${ly}" text-anchor="middle" font-size="11" fill="#666">${chart.categories?.[i] || ''} ${val}</text>`;
    });
  } else {
    const allData = chart.series || [];
    const maxVal = Math.max(...allData.flatMap(s => s.data), 1);
    const n = chart.categories?.length || 0;
    if (n === 0) return Buffer.from(svg + '</svg>');

    svg += `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top+ch}" stroke="#ccc" stroke-width="1"/>`;
    svg += `<line x1="${pad.left}" y1="${pad.top+ch}" x2="${pad.left+cw}" y2="${pad.top+ch}" stroke="#ccc" stroke-width="1"/>`;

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
      allData.forEach((s, si) => {
        const points = s.data.map((val, di) => {
          const x = pad.left + (di / Math.max(n - 1, 1)) * cw;
          const y = pad.top + ch - (val / maxVal) * ch;
          return `${x},${y}`;
        }).join(' ');
        svg += `<polyline points="${points}" fill="none" stroke="${colors[si % colors.length]}" stroke-width="2.5"/>`;
        s.data.forEach((val, di) => {
          const x = pad.left + (di / Math.max(n - 1, 1)) * cw;
          const y = pad.top + ch - (val / maxVal) * ch;
          svg += `<circle cx="${x}" cy="${y}" r="4" fill="${colors[si % colors.length]}"/>`;
        });
      });
    }

    chart.categories.forEach((cat, i) => {
      const x = pad.left + (i / Math.max(n - 1, 1)) * cw;
      svg += `<text x="${x}" y="${pad.top+ch+20}" text-anchor="middle" font-size="10" fill="#666">${cat}</text>`;
    });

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

      if (s.merges) {
        for (const m of s.merges) {
          ws.mergeCells(m);
        }
      }

      if (s.formulas) {
        for (const f of s.formulas) {
          ws.getCell(f.cell).value = { formula: f.formula };
        }
      }

      if (s.columnWidths) {
        s.columnWidths.forEach((w, i) => {
          if (w) ws.getColumn(i + 1).width = w;
        });
      }

      if (s.conditionalFormats) {
        for (const cf of s.conditionalFormats) {
          ws.addConditionalFormatting(cf);
        }
      }

      if (s.charts) {
        for (const ch of s.charts) {
          if (ch.native === false) {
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
          const catCount = (ch.categories || []).length;
          if (catCount === 0) continue;
          const anchorRow0 = ch.row ?? (s.headers ? s.headers.length + 2 : 2);
          const anchorCol0 = ch.col ?? 0;
          const dataStartRow = 0;
          const catCol = anchorCol0;
          const seriesCols = (ch.series || []).map((_, i) => anchorCol0 + 1 + i);
          ws.getCell(1, catCol + 1).value = ch.categoriesHeader || '分类';
          (ch.series || []).forEach((sr, i) => {
            ws.getCell(1, seriesCols[i] + 1).value = sr.name || `系列${i + 1}`;
          });
          for (let r = 0; r < catCount; r++) {
            ws.getCell(2 + r, catCol + 1).value = ch.categories[r];
            (ch.series || []).forEach((sr, i) => {
              ws.getCell(2 + r, seriesCols[i] + 1).value = sr.data[r];
            });
          }
          nativeCharts.push({
            sheet: normalizeWorksheetName(s.name),
            anchorRow: anchorRow0,
            anchorCol: anchorCol0,
            type: (ch.type || 'bar').toLowerCase(),
            title: ch.title || '',
            categories: ch.categories,
            series: ch.series || [],
            width: ch.width || 600,
            height: ch.height || 400,
            catCol, seriesCols,
            dataRows: catCount,
          });
        }
      }
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  let finalBuf = Buffer.from(buffer);
  if (nativeCharts.length > 0) {
    finalBuf = postProcessNativeCharts(finalBuf, nativeCharts);
  }
  const outPath = ctx.workspace.resolve(args.output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, finalBuf);
  return { path: outPath, bytes: finalBuf.length, format: 'xlsx' };
}

function normalizeWorksheetName(name) {
  let result = String(name || 'Sheet1').trim() || 'Sheet1';
  if (result.length > 1 && (result.startsWith("'") || result.endsWith("'"))) {
    const inner = result.replace(/^'/, '').replace(/'$/, '');
    result = `'${inner || result}'`;
  }
  while (result.length > 1 && (result.startsWith("'") || result.endsWith("'"))) {
    result = result.replace(/^'/, '').replace(/'$/, '');
  }
  return result.trim() || 'Sheet1';
}

function postProcessNativeCharts(buf, charts) {
  let zip;
  try {
    zip = _parseZip(buf);
  } catch {
    return buf;
  }
  if (!zip || zip.size === 0) return buf;

  const C_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
  const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const XDR_NS = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';

  const sheetFiles = [...zip.keys()].filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));

  const wbXml = (zip.get('xl/workbook.xml') || Buffer.from('')).toString('utf8');
  const relsXml = (zip.get('xl/_rels/workbook.xml.rels') || Buffer.from('')).toString('utf8');
  const sheetOrder = [];
  const stRe = /<sheet\s+([^>]*?)\/?>/g;
  let stm;
  while ((stm = stRe.exec(wbXml)) !== null) {
    const attrs = stm[1];
    const nm = attrs.match(/name="([^"]*)"/);
    const rid = attrs.match(/r:id="(rId\d+)"/);
    if (nm && rid) sheetOrder.push({ name: nm[1], rId: rid[1] });
  }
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
  const perSheetDrawings = new Map();
  const sheetOrderNums = [];
  const seenSheets = new Set();

  for (const ch of charts) {
    try {
      const sheetFile = sheetNameToFile.get(ch.sheet) || sheetFiles[0];
      if (!sheetFile) continue;
      const sheetNum = (sheetFile.match(/sheet(\d+)\.xml$/) || [])[1] || '1';

      const colLetter = (n1) => colToNumStr(n1);
      const catRef = `${colLetter(ch.catCol + 1)}2:${colLetter(ch.catCol + 1)}${ch.dataRows + 1}`;
      const seriesRefs = ch.seriesCols.map(c => `${colLetter(c + 1)}1:${colLetter(c + 1)}${ch.dataRows + 1}`);

      const chartXml = buildChartXml({ ...ch, sheet: ch.sheet || 'Sheet1' }, catRef, seriesRefs, C_NS, A_NS);

      zip.set(`xl/charts/chart${chartIdx}.xml`, Buffer.from(chartXml, 'utf8'));

      let entry = perSheetDrawings.get(sheetNum);
      if (!entry) {
        entry = { rIds: [], charts: [] };
        perSheetDrawings.set(sheetNum, entry);
        sheetOrderNums.push(sheetNum);
        seenSheets.add(sheetNum);
      }
      const drawRId = `rId${entry.charts.length + 2}`;
      entry.rIds.push(drawRId);
      entry.charts.push({ ch, chartIdx, drawRId });
      chartIdx++;
    } catch (e) {
      chartIdx++;
    }
  }

  for (const sheetNum of sheetOrderNums) {
    const entry = perSheetDrawings.get(sheetNum);
    if (!entry || entry.charts.length === 0) continue;
    const sheetFile = entry.charts.length === 1
      ? (sheetNameToFile.get(entry.charts[0].ch.sheet) || `xl/worksheets/sheet${sheetNum}.xml`)
      : `xl/worksheets/sheet${sheetNum}.xml`;

    const frames = entry.charts.map(({ ch, drawRId }) => buildDrawingAnchorXml(ch, drawRId, XDR_NS, A_NS, R_NS)).join('');
    const drawingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      frames +
      `</xdr:wsDr>`;
    zip.set(`xl/drawings/drawing${sheetNum}.xml`, Buffer.from(drawingXml, 'utf8'));

    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      entry.charts.map(({ chartIdx: ci, drawRId }) =>
        `<Relationship Id="${drawRId}" Type="${R_NS}/chart" Target="../charts/chart${ci}.xml"/>`).join('') +
      `</Relationships>`;
    zip.set(`xl/drawings/_rels/drawing${sheetNum}.xml.rels`, Buffer.from(relsXml, 'utf8'));

    let sheetXml = (zip.get(sheetFile) || Buffer.from('')).toString('utf8');
    if (sheetXml && !/<drawing\s/.test(sheetXml)) {
      sheetXml = sheetXml.replace(/<\/worksheet>$/, `<drawing r:id="rId1"/></worksheet>`);
      zip.set(sheetFile, Buffer.from(sheetXml, 'utf8'));
    }

    const wsRelsPath = `xl/worksheets/_rels/sheet${sheetNum}.xml.rels`;
    let wsRels = (zip.get(wsRelsPath) || Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`)).toString('utf8');
    if (!/drawing\d+\.xml/.test(wsRels)) {
      const rel = `<Relationship Id="rId1" Type="${R_NS}/drawing" Target="../drawings/drawing${sheetNum}.xml"/>`;
      if (/<\/Relationships>/.test(wsRels)) {
        wsRels = wsRels.replace(/<\/Relationships>$/, `${rel}</Relationships>`);
      } else {
        wsRels = wsRels.replace(/<Relationships([^>]*)\/>$/, `<Relationships$1>${rel}</Relationships>`);
      }
      zip.set(wsRelsPath, Buffer.from(wsRels, 'utf8'));
    }

    const ctPath = '[Content_Types].xml';
    let ct = (zip.get(ctPath) || Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)).toString('utf8');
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

function buildChartXml(ch, catRef, seriesRefs, C_NS, A_NS) {
  const ns = `xmlns:c="${C_NS}" xmlns:a="${A_NS}"`;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const sheetRef = `'${String(ch.sheet || 'Sheet1').replace(/'/g, "''")}'`;
  const seriesXml = (ch.series || []).map((sr, i) => {
    const valRef = seriesRefs[i] || '';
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

  let coreXml = '';
  const type = (ch.type || 'bar').toLowerCase();
  if (type === 'pie') {
    coreXml = `<c:pieChart>${seriesXml}<c:explosion val="0"/><c:dLbls><c:showPercent val="1"/></c:dLbls><c:firstSliceAng val="0"/></c:pieChart>`;
  } else if (type === 'line') {
    coreXml = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${seriesXml}<c:marker val="1"/><c:axId val="111111111"/><c:axId val="222222222"/></c:lineChart>
      <c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/><c:crossAx val="222222222"/></c:catAx>
      <c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:numFmt formatCode="General" sourceLinked="1"/><c:crossAx val="111111111"/></c:valAx>`;
  } else {
    coreXml = `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="1"/>${seriesXml}<c:axId val="111111111"/><c:axId val="222222222"/></c:barChart>
      <c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/><c:crossAx val="222222222"/></c:catAx>
      <c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:numFmt formatCode="General" sourceLinked="1"/><c:crossAx val="111111111"/></c:valAx>`;
  }

  let titleXml = '';
  if (ch.title) {
    titleXml = `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>${esc(ch.title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;
  }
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

function buildDrawingAnchorXml(ch, chartRelId, XDR_NS, A_NS, R_NS) {
  const colPx = ch.width || 600;
  const rowPx = ch.height || 400;
  const fromCol = ch.anchorCol;
  const fromRow = ch.anchorRow;
  const toCol = fromCol + Math.max(1, Math.ceil(colPx / 84.5));
  const toRow = fromRow + Math.max(1, Math.ceil(rowPx / 20));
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

async function generatePptx(spec, ctx, args) {
  const PptxGenJS = (await import('pptxgenjs')).default;
  const pptx = new PptxGenJS();
  pptx.layout = spec.aspect === '4:3' ? 'LAYOUT_4x3' : 'LAYOUT_16x9';
  pptx.author = 'Northrealm Feather';
  pptx.company = 'Northrealm';

  if (spec.slides) {
    for (const slide of spec.slides) {
      const s = pptx.addSlide();

      if (slide.bgColor) s.background = { color: slide.bgColor };

      if (slide.title) {
        s.addText(slide.title, {
          x: 0.5, y: 0.3, w: 9, h: 0.8,
          fontSize: 32, bold: true,
          color: slide.titleColor || '333333',
          fontFace: 'Microsoft YaHei',
        });
      }

      if (slide.subtitle) {
        s.addText(slide.subtitle, {
          x: 0.5, y: 1.1, w: 9, h: 0.5,
          fontSize: 18,
          color: '666666',
          fontFace: 'Microsoft YaHei',
        });
      }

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
      const level = (sec.level || 1) + 1;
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


function parseMarkdownToSpec(mdContent) {
  const lines = mdContent.split('\n');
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

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      if (!inTable) {
        inTable = true;
        tableRows = [];
      }
      const cells = trimmed.split('|').slice(1, -1).map(c => c.trim());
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

    if (/^[-*]\s+/.test(trimmed)) {
      const text = trimmed.replace(/^[-*]\s+/, '');
      if (currentSection) currentSection.bullets.push(text);
      else (spec.paragraphs ??= []).push(text);
      continue;
    }

    if (!trimmed) continue;

    if (currentSection) currentSection.paragraphs.push(trimmed);
    else (spec.paragraphs ??= []).push(trimmed);
  }

  return spec;
}

function excelToPptSpec(xlsxResult) {
  const slides = [];
  return { slides };
}

function pdfToWordSpec(pdfContent) {
  const lines = pdfContent.split('\n');
  const spec = { title: '', sections: [] };
  let currentSection = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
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

function xlsxContentToTables(content) {
  if (!content) return [];
  const tables = [];
  const blocks = content.split(/=== 工作表: .*? ===/).filter(b => b.trim());
  if (blocks.length === 0) {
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
    const colKeys = [...new Set(rows.flatMap(r => Object.keys(r.cells)))]
      .sort((a, b) => (colToNum(a) - colToNum(b)) || a.length - b.length);
    const allRows = rows.map(r => colKeys.map(k => r.cells[k] ?? ''));
    if (allRows.length > 0) {
      tables.push({ headers: allRows[0], rows: allRows.slice(1) });
    }
  }
  return tables;
}

function colToNum(col) {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function normalizeMarkdownSectionsForMerge(mdSpec) {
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
        const mdText = fs.readFileSync(srcPath, 'utf8');
        const mdSpec = normalizeMarkdownSectionsForMerge(parseMarkdownToSpec(mdText));
        merged.paragraphs.push(...(mdSpec.paragraphs || []));
        merged.sections.push(...(mdSpec.sections || []));
        merged.tables.push(...(mdSpec.tables || []));
        if (!merged.title) merged.title = '综合报告';
        sourceSummary.push({ file: src, status: 'ok', type: 'markdown', sections: (mdSpec.sections || []).length });
      } else if (ext === 'xlsx') {
        const { parseXlsx } = await import('./document.mjs');
        const xbuf = fs.readFileSync(srcPath);
        const xr = parseXlsx(xbuf, { maxCells: 5000 });
        const tables = xlsxContentToTables(xr.content);
        for (const t of tables) {
          if (t.rows.length > 0) merged.tables.push(t);
        }
        merged.paragraphs.push(`[数据来源: ${src}（${xr.totalSheets} 个工作表，${xr.totalRows} 行）]`);
        sourceSummary.push({ file: src, status: 'ok', type: 'excel', sheets: xr.totalSheets, rows: xr.totalRows });
      } else if (['docx', 'pptx', 'pdf'].includes(ext)) {
        const docResult = await readDocument({ path: src }, ctx);
        const content = docResult.content || '';

        const lines = content.split('\n').filter(l => {
          const t = l.trim();
          if (!t) return false;
          if (/^\s*(行\d+|===)/.test(t)) return false;
          if (/^\[图片引用/.test(t)) return false;
          if (/^\[图片:/.test(t)) return false;
          if (/\| \d+ 段落/.test(t)) return false;
          if (/\| \d+ 行/.test(t)) return false;
          if (/^\S+\.docx$|^\S+\.pptx$|^\S+\.pdf$|^\S+\.xlsx$/.test(t)) return false;
          return true;
        });
        if (lines.length > 0) {
          const section = { heading: `${src} 摘要`, level: 1, paragraphs: lines.slice(0, 20) };
          merged.sections.push(section);
        }
        if (ext === 'pdf' && /扫描件|无可提取的文本层|无法读取扫描件内容/.test(content)) {
          merged.paragraphs.push(`[注意: ${src} 为扫描 PDF，无法提取文本内容]`);
          sourceSummary.push({ file: src, status: 'scanned', type: ext });
        } else {
          sourceSummary.push({ file: src, status: 'ok', type: ext, lines: lines.length });
        }
      } else if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'].includes(ext)) {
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

  if (sources.length > 1) {
    const sourceList = sourceSummary
      .filter(s => s.status === 'ok')
      .map(s => `${s.file}（${s.type}）`)
      .join('、');
    merged.paragraphs.unshift(`本报告综合了以下 ${sourceSummary.filter(s => s.status === 'ok').length} 个来源文件：${sourceList}`);
  }

  return merged;
}

export async function createDocument(args, ctx) {
  const { format, output, ...spec } = args;
  if (!format || !output) {
    return {
      content: '参数错误：format（docx/xlsx/pptx/md/html）和 output（文件路径）必填。',
      outcome: ToolOutcome.FAILED,
    };
  }

  try {
    if (Array.isArray(args.sources) && args.sources.length > 0) {
      Object.assign(spec, await mergeMultiSources(args.sources, ctx, spec));
    }
    else if (args.source) {
      const srcPath = ctx.workspace.resolve(args.source);
      if (!fs.existsSync(srcPath)) {
        return { content: `源文件不存在：${args.source}`, outcome: ToolOutcome.FAILED };
      }
      const srcExt = path.extname(srcPath).toLowerCase().replace('.', '');
      let parsedSpec = spec;
      if (srcExt === 'md' || srcExt === 'markdown') {
        const mdText = fs.readFileSync(srcPath, 'utf8');
        parsedSpec = parseMarkdownToSpec(mdText);
      } else if (srcExt === 'pdf') {
        const docResult = await import('./document.mjs').then(m => m.readDocument({ path: args.source }, ctx));
        parsedSpec = pdfToWordSpec(docResult.content || '');
      }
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

export async function modifyWordDoc(args, ctx) {
  const { input, output, mode, ...rest } = args;
  if (!input || !output) {
    return { content: '参数错误：input（源 DOCX 路径）和 output（输出路径）必填。', outcome: ToolOutcome.FAILED };
  }

  const inPath = ctx.workspace.resolve(input);
  if (!fs.existsSync(inPath)) {
    return { content: `源文件不存在：${input}`, outcome: ToolOutcome.FAILED };
  }

  const outPath = ctx.workspace.resolve(output);
  const inReal = fs.realpathSync(inPath);
  const outNorm = path.resolve(outPath);
  if (outNorm === inReal || path.resolve(inPath) === outNorm) {
    return { content: '禁止覆盖原始文件：input 和 output 必须是不同路径。', outcome: ToolOutcome.FAILED };
  }

  try {
    const { parseZip } = await import('./document.mjs').then(m => ({ parseZip: m.parseZip }));
    const buf = fs.readFileSync(inPath);

    const zip = parseZip(buf);
    const docXmlEntry = zip.get('word/document.xml');
    if (!docXmlEntry) {
      return { content: '无法解析 DOCX：缺少 word/document.xml', outcome: ToolOutcome.FAILED };
    }

    let xml = docXmlEntry.toString('utf8');

    if (mode === 'replace') {
      const { searchText, replaceText } = rest;
      if (!searchText || !replaceText) {
        return { content: 'replace 模式需要 searchText 和 replaceText 参数。', outcome: ToolOutcome.FAILED };
      }
      const before = xml;
      const findPart = escapeXml(searchText);
      const repPart = escapeXml(replaceText);
      let idx = xml.indexOf(findPart);
      while (idx !== -1) {
        const openStart = xml.lastIndexOf('<w:t', idx);
        if (openStart !== -1) {
          const openEnd = xml.indexOf('>', openStart);
          if (openEnd !== -1) {
            const openTag = xml.slice(openStart, openEnd + 1);
            const closeIdx = xml.indexOf('</w:t>', idx);
            if (closeIdx !== -1 && openTag.startsWith('<w:t')) {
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
      const { text, heading } = rest;
      const newParagraph = heading
        ? buildDocxHeading(heading, rest.level || 1)
        : `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text || '')}</w:t></w:r></w:p>`;
      xml = xml.replace(/<\/w:body>/, `${newParagraph}</w:body>`);
    } else {
      return { content: `不支持的修改模式：${mode || 'unknown'}。支持：replace, append`, outcome: ToolOutcome.FAILED };
    }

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

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0x21, 12);
    lfh.writeUInt32LE(crc >>> 0, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    localHeaders.push(lfh, compressed);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x21, 14);
    cdh.writeUInt32LE(crc >>> 0, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);

    centralDir.push(cdh);
    offset += lfh.length + compressed.length;
  }

  const cdBuf = Buffer.concat(centralDir);
  const cdOffset = offset;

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
      return {
        content: result.content,
        outcome: result.outcome,
        artifact: result.path,
        error: result.error,
      };
    },
  });

  registerModifyWordTools(registry, ws);
}
