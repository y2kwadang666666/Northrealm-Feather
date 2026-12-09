# v0.7.9 — Northrealm Feather Release

**Commit**: `15cf84a`
**Date**: 2026-12-10
**Package**: `Northrealm-Feather-0.7.9-win-x64.zip` (50.8 MB, 7423 files)
**Runtime**: Node.js v22.22.2 (bundled, MIT)
**Self-check**: 7/7 PASS (CLI, doctor, GUI, cmd, portable-marker, data-dir, runtime)

---

## Document Creation & Editing — Office Agent Support

### Read / Parse (`read_document`, zero external dependencies)

| Format | Capabilities |
|--------|-------------|
| .docx | Headings, paragraphs, tables, image positions |
| .xlsx | Multiple sheets, cell values, formulas, merged cells, column widths |
| .pptx | Slides, titles, body text, notes |
| .pdf | Text layer (BT/ET), page count, scanned-page detection |
| .md | Headings, paragraphs, lists, code blocks, tables |
| .html | Title, body text, links, tables |
| .csv | Rows, columns, headers |
| .json | Structured data |
| .xml | Elements, attributes |
| .yaml | Key-value pairs, nested structures |
| .log | Plain text with line numbers |
| images | Metadata only (vision understanding via model API image_url protocol) |

Read-only: original files are never modified. Macros, scripts, and embedded
programs inside documents are never executed.

### Generate / Create (`create_document`, docx + exceljs + pptxgenjs)

| Format | Capabilities |
|--------|-------------|
| .docx | Title, sections, paragraphs, tables, images, header/footer, page numbers |
| .xlsx | Multiple sheets, formulas, styles, merged cells, freeze panes, charts (static image) |
| .pptx | Slides, layouts, cards, images, page numbers (16:9 / 4:3) |
| .md | Headings, paragraphs, sections, lists, code blocks, tables, images |
| .html | Responsive HTML5 + inline CSS |

- Image embedding: DOCX and PPTX support Base64 dataURL (cross-platform safe)
- Formulas: XLSX supports writing Excel formulas (SUM, AVERAGE, etc.)
- Charts: XLSX uses SVG → PNG static image (exceljs has no native addChart API)
- Path safety: all generated files are guarded by workspace.resolve; original files are never overwritten

### Convert (`create_document` with `source` parameter)

| Source | Target |
|--------|--------|
| Markdown (.md) | Word (.docx) — parses MD structure into professionally formatted DOCX |

Usage: `create_document({ format: "docx", source: "report.md" })`

### Known Limitations (current version)

- Modifying existing Word/Excel/PPT files (read-then-edit-then-save) — not implemented
- Multi-attachment combined reports (multiple source files → single Word/Excel) — not implemented
- Visual rendering screenshots (no LibreOffice/Office environment; file structure verified, no visual proof)
- PDF generation (read-only, no generation)
- Excel natively editable charts (currently static image substitute)

---

## Other Changes in This Release

- **Provider type**: model config now supports explicit provider (ollama / vllm / strata / openai)
- **KV context dropdown**: context window selector changed from number input to K-value dropdown (4K / 8K / 16K / 32K / 64K / 128K / 256K / 512K / 1M)
- **GEN-09 fix**: Markdown → Word conversion bug fixed (`Array.push()` returns length, not array)
- **Image path fix**: DOCX/PPTX image embedding unified to readFileSync → dataURL (Windows cross-platform path issue resolved)
- **Dead dependency cleanup**: exceljs2 removed from package.json, lock file, and node_modules
- **README**: new "Document Creation & Editing" section with full capability matrix

## Commit Chain

```
396e772 (v0.7.0, origin/main)
  └── 7ff18df (R4)
       └── 04cf76a (R5)
            └── 7bb37c6 (GUI i18n)
                 └── 3628f1f (v0.7.1)
                      └── f1bfe84 (i18n badge + version)
                           └── da0b4f3 (WO-039-B tests)
                                └── 9f875a7 (WO-040 document parsing)
                                     └── 90652e8 (v0.7.2)
                                          └── bf27000 (provider + KV dropdown)
                                               └── fdf0805 (R1 document generation)
                                                    └── d5ace4c (R2 fix + acceptance report)
                                                         └── 15cf84a (v0.7.9 bump + README) ← HEAD
```
