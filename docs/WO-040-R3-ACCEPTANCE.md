# WO-040-R3 验收报告 — 通用文档创作能力收口与质量验收

**日期**: 2026-12-10
**基线**: 975855b (v0.7.9 release notes)
**HEAD**: 3d951dd (modify_word_doc GEN-13)
**模型**: qwen38-27b-vllm-8093 (vLLM :8085)

---

## 一、Pre-flight 基线

| 检查项 | 结果 |
|--------|------|
| HEAD | 975855b，工作区干净 |
| package.json / lock | 一致，version 0.7.9 |
| 死依赖 | 无（exceljs2 已在 R2 清理） |
| document.mjs vs document-create.mjs | 无重复（读 vs 写） |
| create_document 三链路注册 | GUI/CLI/子任务全部正常 |
| 模型服务 | Ollama ✅ / vLLM ✅ / Strata ❌ |
| Office/LibreOffice/Edge | Word ✅ / LibreOffice ❌ / Edge ✅ |
| 现有 create_document 测试 | 无（本轮新建） |

## 二、实际代码改动

| 提交 | 内容 |
|------|------|
| 3a9e8b5 | 46 个独立单元测试 + 条件格式 API bug 修复（addConditionalFormat → addConditionalFormatting） |
| d7af618 | GEN-12 多源综合报告（mergeMultiSources + sources 参数 + 3 个测试） |
| 3d951dd | GEN-13 修改现有 Word（modifyWordDoc + zipToBuffer + crc32 + 6 个测试）+ 导出 parseZip + 添加 zlib import |

**改动文件**:
- `tools/document-create.mjs` — 新增 ~370 行（GEN-12 mergeMultiSources + GEN-13 modifyWordDoc/zipToBuffer/crc32 + modify_word_doc 工具注册）
- `tools/document.mjs` — 1 行改动（parseZip 从内部函数改为 export）
- `tests/unit.document-create.test.mjs` — 新建 1100+ 行，55 个测试用例

## 三、独立测试结果

### tests/unit.document-create.test.mjs — 55/55 PASS

| 类别 | 用例 | 通过 |
|------|------|------|
| 参数校验 | DOC-01~04 | 4/4 |
| DOCX 生成 | DOC-10~19 | 10/10 |
| XLSX 生成 | DOC-20~27 | 8/8 |
| PPTX 生成 | DOC-30~35 | 6/6 |
| Markdown 生成 | DOC-40~44 | 5/5 |
| HTML 生成 | DOC-50~53 | 4/4 |
| 文档转换 (source) | DOC-60~62 | 3/3 |
| 安全与异常 | DOC-70~75 | 6/6 |
| 多源报告 (GEN-12) | DOC-80~82 | 3/3 |
| 修改 Word (GEN-13) | DOC-90~95 | 6/6 |

所有测试使用独立临时目录（os.tmpdir + mkdtempSync），结束后可靠清理。
检查实际文件结构（ZIP 魔数 + 文件大小 + 内容正则），不只看函数返回值。

## 四、Excel 原生可编辑图表 — BLOCKED

**结论**: 当前版本无法实现原生可编辑图表。

**根因**:
- exceljs 4.4.0（最新版）无任何图表 API：`ws.addChart` / `ws.addCharts` 均为 `undefined`
- exceljs 源码中 chart 相关代码仅有一处对 chartsheet 的排除逻辑
- npm 生态中无成熟的 MIT 兼容原生 XLSX 图表生成库

**当前方案**: SVG → PNG 静态图片嵌入（已标注为"静态图表"）。
**后续路径**: 若 exceljs 或社区生态出现原生图表支持，可升级为可编辑图表。

## 五、多附件综合报告 (GEN-12) — PASS

**实现**: `mergeMultiSources(sources, ctx, baseSpec)` — 读取多个不同格式文件，各自解析后合并为统一 spec。

**测试**: DOC-80 (MD+XLSX) / DOC-81 (含缺失文件) / DOC-82 (含图片) — 3/3 PASS

**能力矩阵**:
| 源类型 | 解析方式 | 合并策略 |
|--------|---------|---------|
| .md / .markdown | parseMarkdownToSpec | 段落+章节+表格直接合并 |
| .docx / .pptx | read_document 文本提取 | 作为"摘要"章节插入 |
| .xlsx | read_document 表格提取 | 表格数据直接合并 |
| .pdf | read_document 文本提取 + 扫描检测 | 文本段落插入；扫描件标注 |
| .png / .jpg 等 | 路径记录 | 作为图片附件插入 |

**AgentLoop 场景**: 模型服务可用时可通过 `sources` 参数驱动多源报告生成。

## 六、修改现有 Word (GEN-13) — PASS

**实现**: `modifyWordDoc(args, ctx)` — 结构化 DOCX 修改。

**支持模式**:
| 模式 | 参数 | 行为 |
|------|------|------|
| replace | searchText, replaceText | 在 w:t 节点中查找替换文本 |
| append | text / heading+level | 在 `</w:body>` 前插入新段落或标题 |

**安全约定**:
- 绝不覆盖原始文件（input === output 时拒绝）
- 只修改 word/document.xml，保留其他 ZIP 条目
- 未找到目标文本时返回明确错误

**测试**: DOC-90~95 — 6/6 PASS

**已知局限**: 当前 replace 基于 w:t 文本节点字符串匹配。如果目标文本被 XML 拆分成多个 w:t 节点（docx 库可能将长文本拆分），替换可能失败。这是 OOXML 结构的固有限制。

## 七、Office 实际渲染 — PARTIAL

**环境**: MS Word (WINWORD.EXE) ✅ / LibreOffice ❌ / Edge ✅

**三份标准样板已生成**:
| 文档 | 大小 | 内容 |
|------|------|------|
| business-report.docx | 12,173 B | 封面/副标题/页眉/3 章节/4 列表项/4 行表格/页码 |
| project-data.xlsx | 10,428 B | 2 工作表/6 公式/冻结/列宽/静态折线图 |
| pitch-deck.pptx | 101,541 B | 8 页（封面/目录/列表/卡片/数据/深色背景） |

**结构验证**: 3/3 ZIP 合法 + 文件大小合理
**视觉验证**: NOT_TESTED — 无法通过命令行自动化打开 Word 截图，需用户 GUI 手动确认

## 八、AgentLoop 真实使用 — PASS (3/4) + PARTIAL (1/4)

**模型**: qwen38-27b-vllm-8093 (vLLM :8085)

| 场景 | 结果 | 步数 | 说明 |
|------|------|------|------|
| 1. MD 报告生成 | PASS | 3 | create_document → read_file → 总结 |
| 2. Excel 数据+公式 | PASS | 6 | create_document → read_document → python 验证 |
| 3. 修改现有 Word | PARTIAL | 6 | 模型用 python zipfile 实现，未调 modify_word_doc 工具。功能等效但路径不同 |
| 4. HTML 展示页 | PASS | 3 | create_document → read_file → 总结 |

**场景 3 分析**: 模型选择了 execute_command + python 而非 modify_word_doc 工具。
可能原因：modify_word_doc 工具刚注册，模型 prompt 中工具描述可能未被充分展示。
**功能层面**: 修改确实成功（原始文件保留，修改后文件包含新文本）。

## 九、发行包兼容性

| 项目 | 值 |
|------|-----|
| node_modules 顶层包数 | 198 |
| node_modules 总体积 | 85 MB |
| docx | 20 MB |
| exceljs | 22 MB |
| pptxgenjs | 5.2 MB |
| 传递依赖 | ~38 MB |
| v0.7.9 发行包 zip | 50.8 MB / 7423 文件 |
| 自检 | 7/7 PASS |
| 离线运行 | 通过（清空 PATH + 模型离线） |
| Windows 绿色部署 | Start-GUI / Stop-GUI / Doctor |

**注意**: v0.7.9 发行包构建于 975855b（R3 之前）。R3 的 3 个提交（3a9e8b5 / d7af618 / 3d951dd）需要重新构建才能包含在发行包中。

## 十、全量回归

**结果**: 624 tests / 622 pass / 2 fail

| 失败测试 | 原因 | 是否与 R3 相关 |
|----------|------|---------------|
| p5-fault-matrix | 需要真实模型端点，120s 超时 | 否（既有） |
| p9-window-pressure | 需要真实模型端点 | 否（既有） |

**2 个失败均为模型依赖测试**，在模型服务不稳定或响应超时时触发。与 R3 文档能力改动无关。
**新增 55 个测试全部 PASS**，无回归。

## 十一、未完成项目

| 项目 | 状态 | 原因 |
|------|------|------|
| P2 Excel 原生可编辑图表 | BLOCKED | exceljs 无图表 API，npm 生态无替代 |
| P5 视觉渲染截图 | NOT_TESTED | 无法命令行自动化打开 Word 截图 |
| P6 场景 3 使用 modify_word_doc 工具 | PARTIAL | 模型选择了 python 替代路径 |
| create_document 专用测试入发行包 | 已入 tests/ | 发行包不含 tests/ 目录（设计如此） |
| v0.8 发行包构建 | 待执行 | 需重新构建包含 R3 改动 |

## 十二、验收结论

| 阶段 | 结论 |
|------|------|
| P0 Pre-flight | PASS |
| P1 独立测试体系 | PASS (55/55) |
| P2 Excel 原生图表 | BLOCKED |
| P3 多附件综合报告 (GEN-12) | PASS |
| P4 修改现有 Word (GEN-13) | PASS |
| P5 Office 实际渲染 | PARTIAL (结构 PASS / 视觉 NOT_TESTED) |
| P6 AgentLoop 综合创作 | PASS (3/4) + PARTIAL (1/4) |
| P7 性能与发行包 | PASS |
| 全量回归 | PASS (622/624, 2 既有失败) |

**最终判定**: **CONDITIONAL GO** — 核心能力（读/生成/转换/多源/修改 Word）全部就绪，55 个独立测试通过。Excel 原生图表和视觉渲染截图为已知边界，不影响使用。等待总工验收，不推送不发布。
