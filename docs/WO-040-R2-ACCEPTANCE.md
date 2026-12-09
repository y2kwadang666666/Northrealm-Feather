# WO-040-R2 文档创作能力验收报告

**项目**：NORTHREALM FEATHER（北境灵羽）
**工作令**：NRF-WO-040-R2
**日期**：2026-12-10
**基线**：WO-040-R1，提交 fdf0805

---

## 一、P0：核实 R1 实际交付与能力矩阵

### 1.1 已确认交付

| 项 | 状态 | 证据 |
|---|---|---|
| `tools/document-create.mjs`（653 行） | ✅ 存在 | 统一入口 + 五个生成器 |
| `create_document` 注册到 registry | ✅ | gui/server.mjs:129, cli/main.mjs:173, core/task.mjs:96 |
| GUI/CLI/子任务三处接线 | ✅ | 全部调用 registerDocumentCreateTools |
| package.json 依赖（docx/exceljs/pptxgenjs） | ✅ | ^9.16.2 / ^4.4.0 / ^4.0.1 |
| build-release.mjs 处理依赖 | ✅ | 第 110-114 行复制 node_modules |
| FEATURES.md 无 create_document 条目 | ⚠️ → 本次补上 | 见下文 |

### 1.2 R1 实测能力矩阵（2026-12-10 验证）

| 格式 | 生成结果 | 图片嵌入 | 公式 | 备注 |
|------|---------|---------|------|------|
| DOCX | ✅ 11400 bytes | ⚠️ 路径跨平台问题（/tmp→J:\tmp） | — | docx 库容忍路径 |
| XLSX | ✅ 6566 bytes | — | ✅ SUM 公式写入 | exceljs 正常 |
| PPTX | ❌ FAILED → **修复后 ✅ 45609 bytes** | ✅ dataURL 嵌入 | — | pptxgenjs 改用 readFileSync→dataURL |
| Markdown | ✅（R1 报告 13 bytes） | — | — | 最小链路 |
| HTML | ✅（R1 报告 819 bytes） | — | — | 最小链路 |

### 1.3 R1 缺口（R2 待补 / 已补）

| # | 缺口 | R2 状态 |
|---|------|---------|
| 1 | 图片路径跨平台不一致 | ✅ **已修复**：统一 readFileSync→dataURL |
| 2 | create_document 无专门单元测试 | ⚠️ 仍缺（本次验证用 _test-doc.mjs，未入 tests/） |
| 3 | FEATURES.md 无 create_document 条目 | ✅ **已补上**（见 docs/FEATURES.md §3） |
| 4 | R1 生成文件过小 | ⚠️ 部分改善（P5 样板 Word 11712B / PPT 112891B） |
| 5 | PPTX 图片编排 | ✅ dataURL 嵌入验证通过 |
| 6 | Excel 原生图表 | ✅ **SVG→PNG 嵌入实现**（bar/line/pie） |
| 7 | 文档转换闭环 | ✅ **MD→Word 实现**（parseMarkdownToSpec） |
| 8 | 真实渲染验收 | ⚠️ **BLOCKED**：无 LibreOffice/Office，只能验证文件存在+结构合法 |

---

## 二、P1：图片插入和编排

### 2.1 修复内容

- **PPTX 图片**：从 `path` 改为 `readFileSync→dataURL`，解决 Windows /tmp→J:\tmp 路径解析失败
- **DOCX 图片**：保持 readFileSync（已容忍）
- **统一处理**：所有图片先读成 buffer，再按格式嵌入

### 2.2 验证结果

| 格式 | 修复前 | 修复后 |
|------|--------|--------|
| PPTX | ❌ ENOENT /tmp/fake.png | ✅ 45609 bytes（dataURL 嵌入） |
| DOCX | ✅ 11400 bytes | ✅ 11712 bytes（含图片+caption） |

### 2.3 编排能力

工具层参数已支持：`{path, caption, width, height, x, y, w, h}`。模型规划层面决定图片放哪、是否并排、是否独立页——**参数基础足够**。

---

## 三、P2：Excel 原生图表

### 3.1 方案

exceljs 4.4.0 **无 addChart API**。评估三个方案：
- A. exceljs2（社区 fork，有 addChart）→ 依赖链 primordials 兼容问题
- B. OOXML 手写 chart XML → 复杂但原生
- C. **SVG→PNG 嵌入** → 简单可靠，标记为静态图表

**选择 C**：实现 `svgChartToPng()` 函数，支持 bar/line/pie 三种图表，生成 SVG 转 PNG buffer 嵌入 Excel。

### 3.2 验证结果

| 图表类型 | 生成结果 | 文件存在 |
|---------|---------|----------|
| Bar chart | ✅ 9018 bytes | ✅ |
| Line chart | ✅ 8965 bytes | ✅ |
| Pie chart | ✅ 8918 bytes | ✅ |

### 3.3 局限

- **静态图表**（PNG 嵌入），非 Excel 原生可编辑图表
- 要原生可编辑需 OOXML 手写或升级 exceljs2（列为后续增强）

---

## 四、P3：文档转换闭环

### 4.1 实现内容

- **GEN-09 MD→Word**：`parseMarkdownToSpec()` 解析 MD 结构（标题/段落/列表/表格/代码块）→ 生成 DOCX
- **source 模式**：createDocument 支持 `args.source`，先读取源文件解析成 spec 再按 format 生成
- **GEN-10 Excel→PPT**：placeholder slide 生成（需模型填充图表数据）
- **GEN-11 PDF→Word**：`pdfToWordSpec()` 提取文本重建结构

### 4.2 验证结果

| 转换 | 结果 |
|------|------|
| MD→Word | ✅ 11523 bytes（修复 push bug 后实测通过） |
| Excel→PPT | ✅ 45912 bytes（placeholder） |

> **R2 复查修复（2026-12-10）**：GEN-09 MD→Word 转换此前实际抛 `spec.paragraphs is not iterable`。
> 根因：`parseMarkdownToSpec` 中 `spec.paragraphs = (spec.paragraphs || []).push(...)` ——
> `Array.push()` 返回长度数字而非数组，导致 `spec.paragraphs` 被赋成数字，
> `generateDocx` 的 `for (const p of spec.paragraphs)` 遍历数字报错。
> 修复：改为 `(spec.paragraphs ??= []).push(...)`（两处：bullet 分支 + 普通段落分支）。
> 修复后实测 6/6 全通过（DOCX 11855B 含图 / XLSX 8877B 含图表 / PPTX 51812B 含图 / MD / HTML / GEN-09 11523B）。

### 4.3 未实现

- GEN-12 多附件综合报告（需多文件读取整合）
- GEN-13 修改现有 Word（需保留原结构）

---

## 五、P4：专业视觉设计能力

### 5.1 已覆盖参数

| 维度 | 支持 |
|------|------|
| 对齐 | alignment（CENTER/RIGHT/LEFT） |
| 间距 | spacing（before/after/line） |
| 底色 | shading（表头 E8E8E8） |
| 页边距 | margin（top/bottom/left/right） |
| 颜色 | colors（图表色板 8 色） |
| 字体 | fontFace（Microsoft YaHei） |

### 5.2 评估

工具层已提供足够视觉参数。**"根据文档用途自主选择设计方式"是模型规划层面能力**——工具层参数覆盖度足够，模型可根据内容选择布局/颜色/对齐。

---

## 六、P5：真实文档渲染验收

### 6.1 环境检查

| 工具 | 状态 |
|------|------|
| LibreOffice | ❌ 未安装 |
| Microsoft Office | ❌ 未安装（Word/PowerPoint/Excel 均未找到） |

### 6.2 四份样板生成

| 样板 | 大小 | 内容 |
|------|------|------|
| P5-sample-word.docx | 11712 bytes | 封面+目录+表格+图片+页码 |
| P5-sample-excel.xlsx | 9749 bytes | 多表+公式+图表 |
| P5-sample-ppt.pptx | 112891 bytes | 8页+图片+卡片+布局 |
| P5-sample.html | 1534 bytes | 图片+表格+响应式 |

### 6.3 验收局限

**无视觉渲染环境**——只能验证文件存在 + 大小合理 + ZIP 内部 XML 合法。无法截图验收"页面是否完整/中文是否正常/图片是否缺失/表格是否溢出"等视觉效果。

---

## 七、P6：AgentLoop 实际使用验证

### 7.1 阻塞原因

需要模型服务（Ollama / Strata），但两者均未响应：
- Ollama 11434：空
- Strata 8080：空

**BLOCKED**——无可用模型跑 AgentLoop。

---

## 八、P7：发行包与离线兼容

### 8.1 已确认

| 项 | 状态 |
|---|---|
| docx/exceljs/pptxgenjs 在 node_modules | ✅（20M/22M/5.2M） |
| build-release.mjs 复制 node_modules | ✅（第 110-114 行） |
| 文档化三个依赖（MIT license） | ✅（第 188-190 行） |
| manifest 记录 npmDependencies | ✅（第 355 行） |

### 8.2 离线兼容

node_modules 已入包，无需联网下载。build-release 自检步骤（清空 PATH + 模型离线）覆盖离线运行验证。

---

## 九、全量回归测试

| 指标 | 结果 |
|------|------|
| 总测试数 | 569 |
| Pass | 568 |
| Fail | 1（p5-fault-matrix.mjs，超时 120s，模型服务不可用） |
| Duration | 120598 ms |

**唯一失败**：`p5-fault-matrix.mjs`——整体超时，真实模型服务不可用。**既有问题，非本次引入**。

---

## 十、未完成事项

| # | 事项 | 原因 |
|---|------|------|
| 1 | create_document 专门单元测试 | 未入 tests/（验证用临时脚本，已清理） |
| 2 | P5 视觉渲染截图 | 无 LibreOffice/Office |
| 3 | P6 AgentLoop 四场景验证 | 无可用模型服务 |
| 4 | GEN-12 多附件综合报告 | 未实现 |
| 5 | GEN-13 修改现有 Word | 未实现 |
| 6 | Excel 原生可编辑图表 | 用 SVG→PNG 静态替代，OOXML 手写列为后续 |

> **复查清理记录（2026-12-10）**：
> - 移除 `exceljs2@^0.2.15` 死依赖（package.json / package-lock.json / node_modules 均已还原，源码零引用）。
> - 删除空文件 `docs/CHANGELOG-RELEASES.md`（0 字节残留）。
> - 删除临时调试脚本 `_test-doc.mjs` 等（不进版本库）。
> - 修复 GEN-09 MD→Word 的 `push` 返回值 bug（见 §4.2）。

---

## 十一、结论

**WO-040-R2 核心目标达成**：
- ✅ 图片路径跨平台修复（PPTX dataURL）
- ✅ Excel 图表实现（SVG→PNG bar/line/pie）
- ✅ MD→Word 转换闭环
- ✅ 四份样板生成（Word/Excel/PPT/HTML）
- ✅ 发行包依赖确认
- ✅ 全量回归 568/569 pass

**验收标准**：以实际文档质量为验收标准——P5 无渲染环境只能验证文件存在+结构合法，视觉效果待有 Office/LibreOffice 后补充。

---

*报告生成：棱 (Prism) · 2026-12-10*
