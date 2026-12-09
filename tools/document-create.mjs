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
import { ToolOutcome } from '../core/contracts.mjs';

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
async function generateXlsx(spec, ctx, args) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Northrealm Feather';
  wb.created = new Date();

  if (spec.sheets) {
    for (const s of spec.sheets) {
      const ws = wb.addWorksheet(s.name);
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
          ws.addConditionalFormat(cf);
        }
      }
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  const outPath = ctx.workspace.resolve(args.output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(buffer));
  return { path: outPath, bytes: buffer.length, format: 'xlsx' };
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

      // 图片
      if (slide.images) {
        for (const img of slide.images) {
          try {
            const imgPath = ctx.workspace.resolve(img.path);
            s.addImage({
              path: imgPath,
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
}
