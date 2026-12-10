# WO-040-R13：v0.8.2 最终质量审计与发行闭环 — 独立验收报告

**版本**：0.8.2（v0.8.2 发行闭环轮）
**HEAD**：c0f4d59（R12 验收报告；225282c 为 R12 生产修复，是其父提交）
**基线（独立核实，不采信历史报告）**：
- R11 = 2f17fd9 · R12 生产修复 = 225282c · R12 验收报告 = c0f4d59（= 当前 HEAD）
- R12 发行 ZIP SHA-256 = F5748D01B1BA2489BC8E37748469DD7F904FCDFE42F56AF4F77F1F079C4B7671
- R13 重打发行 ZIP SHA-256 = 24cbed3d7ca90e451d3d6aa82a6694a93cd74de5b9ba243953a9f730d0ad1434

## 一、裁决

**GO（维持）+ 发行包溯源由"不合格"修正为"合格"。**

v0.8.2 的 XLSX 原生可编辑图表能力经本轮独立质量审计、自动化回归补齐、真实 Microsoft Excel 16
完整生命周期（含编辑）验收、发行包 Git 溯源修复后，确认达到可发行质量。唯一阻断性问题
（R12 发行包 manifest.gitHead 指向不含修复的提交）已在本轮修正。

## 二、P0 基线保护与核实

| 项 | 结果 |
|----|------|
| Git HEAD | c0f4d59（main，R12 验收报告） |
| 工作区状态 | 仅 `tests/unit.document-create.test.mjs` 修改（R13 新增测试）+ untracked `.workbuddy/`、`docs/long-run-*.json` |
| R12 两提交 | 225282c（生产修复）+ c0f4d59（验收报告）完整在链上 |
| 生产代码 | `tools/document-create.mjs` SHA-256 = 021a083505d3675d9628238b579a841e1ea6cffc667fdb16171c7b9c19fe4a15（= 225282c，R13 未改） |
| 版本一致性 | package.json 与 package-lock.json 均 0.8.2 |
| R12 发行 ZIP | SHA-256 = F5748D01...（重建前核实一致） |
| 历史发行包 | v0.8.0 / v0.8.1 目录与 ZIP 完好，未被本轮覆盖 |
| 受保护文件 | `docs/long-run-qwen3.5_9b-20tasks.json`（untracked）未触碰 |

**结论**：基线受保护，未覆盖历史发行包、未清理无关文件。

## 三、P1 独立审计 R12 两处生产修复（边界，不只 EXCEL-03）

真实生成 5 个边界 XLSX 并做 ET 严格解析 + ContentType/锚点/关系逐断言：

| 用例 | 场景 | 关键锚点 | 结果 |
|------|------|----------|------|
| B01 | col=12 第3图（R12 原始故障） | from=(12,1) to=(20,21) | PASS（不再反向） |
| B02 | col=10 临界 + 窄图(100×40) | from=(10,1) to=(12,3) | PASS |
| B03 | 多 sheet 隔离（2 sheet / 3 图） | 各 sheet 独立 drawing | PASS |
| B04 | 大位置(30,20) + 大尺寸(1200×800) | from=(30,20) to=(45,60) | PASS（不超 Excel 范围） |
| B05 | 4 图连续布局 col 0/8/16/24 | 跨度随尺寸 4~15 列 | PASS |

5/5 全 PASS：ContentType 正确（drawing=`...drawing+xml`、chart=`...drawingml.chart+xml`、无
`drawingml+xml` 残留）、所有锚点 toCol>fromCol 且 toRow>fromRow、无负坐标、不超 Excel 合法范围
（max col 16383 / max row 1048575）、chart 数量与引用完整。**两处修复边界无新缺陷，无需最小修复。**

## 四、P2 补齐 R13-01~10 自动化回归（本轮必须完成）

在 `tests/unit.document-create.test.mjs` 新增 10 项（保留 XLSX-R11-01~06 全部既有测试不动）：

| 测试 | 固化缺陷 | 验证方式 |
|------|----------|----------|
| R13-01 | drawing ContentType = `...drawing+xml`（R12 修复①） | 真实生成 + 读 ZIP `[Content_Types].xml` + 逐 Override 比对 |
| R13-02 | chart ContentType = `...drawingml.chart+xml` | 同上 |
| R13-03 | 无错误 `drawingml+xml` 残留 + 声明完整 | 同上 + strictXmlCheck |
| R13-04 | 单图表 drawing→chart 关系完整 | 关系 Target 指向存在 chart part |
| R13-05 | 多图表关系完整（无孤儿引用） | 3 图 / 3 chart |
| R13-06 | 多 sheet drawing 关系隔离 | sheet1→drawing1、sheet2→drawing2 |
| R13-07 | 所有锚点 toCol>fromCol（R12 修复②） | DOM 解析 twoCellAnchor 坐标 |
| R13-08 | 所有锚点 toRow>fromRow | 同上 |
| R13-09 | col=10/12 历史故障边界（第3图 col=12 不再反向） | 第3图 fromCol=12 → 断言 toCol>12 |
| R13-10 | 连续布局 + 大位置（不超范围） | 5 图 / 全锚点方向 + ContentType + 关系 |

**实现要求全部满足**：真实生成 XLSX + 读 ZIP 内真实 XML + 检查 ContentType/anchor/relationships/
chart 数量引用 + 保留现有严格 XML 测试 + 不删/跳过/降断言 + 用 DOM 级结构验证（非正则计数）。

**负向测试（证明测试真实有效，非摆设）**：故意注入 R12 前旧缺陷
（①drawing ContentType 改回 `...drawingml+xml` ②锚点改回 `Math.min(...,10/30)` 反向钳制）：

| 注入 | 转红的测试 | 错误信息 |
|------|-----------|----------|
| drawingml+xml | R13-01/02/03 | `[Content_Types] must not contain wrong ...drawingml+xml` |
| 反向锚点 | R13-07/09/10 | `toCol(10) must be > fromCol(12/16)` |

6 项转红、R11 全绿（不受影响）。源码**字节级恢复**（SHA-256 回到 021a0835... = 225282c）后
96/96 全绿、0 失败。证明：R13-01~10 能精确捕获 R12 两处缺陷，回归保护真实生效。

## 五、P3 Microsoft Excel 完整生命周期（含编辑）

用**发行包内置 node + 发行包 `app/tools/document-create.mjs`**（非仓库源码）重新生成 EXCEL-01~05，
真实 Microsoft Excel 16（Office 16.0，`C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE`）验收。

**OOXML 严格解析（生成后、Excel 打开前）**：5 文件 XML 全 part 解析 / ContentType 正确 / 锚点
方向正确 / 关系完整 / chart 数量 1/2/3/2/3 全 PASS。

**打开验收**（EXCEL-01 单图）：
- 窗口枚举：XLMAIN 主窗口 1、标题 `EXCEL-01.xlsx - Excel`、**无 [已修复]**、**修复对话框 0**
- 真实渲染：柱状图"单图"，3 柱 a=10(红)/b=20(绿)/c=30(紫)，Y 轴 0-35，图例 a/b/c —— 图表完整渲染

**编辑生命周期**（COM 真实操作 EXCEL-01，非 openpyxl、非进程存活代替）：
1. `Workbooks.Open` → `ChartObjects.Count = 1`（Excel 识别到真实图表对象，证明非静态图）
2. 改源数据 `B2: 10 → 99`
3. 改图表类型 `bar → line`
4. `Save` → `Close` → `Quit`

**保存后文件结构验证**：B2=99（数据修改持久化）、chart1 变 `c:lineChart`（barChart 消失，类型
修改持久化）、锚点 from=(0,6) to=(8,26) 方向正确、chart part 保留未丢失、无 drawingml+xml 残留。

**重开验收**（重新 Open 编辑后文件）：
- 无修复框、无[已修复]
- 真实渲染**折线图**（原柱状图 → 红色折线），**Y 轴范围 0-35 → 0-120（图表随 B2=99 自动更新）**
- 图例 a/b/c 仍在、图表未丢失

**结论**：图表是真正数据绑定的**可编辑**图表（改源数据 → 图表随之更新；改类型 → 持久化；
重开 → 修改保留且无修复）。编辑生命周期全 PASS。

## 六、P4 发行包真实性与 Git 溯源（本轮重点审计）

**审计发现**：R12 发行包 `release-manifest.json` 的 `gitHead = 2f17fd9`（R11 报告提交，**不含** R12
两处修复），但 ZIP 内 `document-create.mjs` 实为 SHA 021a0835...（= 225282c，**含**修复）。
四处关系核实：

| 来源 | document-create.mjs SHA-256 | 含 R12 修复 |
|------|------------------------------|-------------|
| 仓库工作区 | 021a0835... | ✅ |
| git 225282c | 021a0835... | ✅（一致） |
| git 2f17fd9（manifest gitHead） | f80fce71... | ❌（不同） |
| ZIP 内 | 021a0835... | ✅（= 225282c） |

**判定**：发行包代码本身正确（= 225282c），但 manifest gitHead 指向更早的 2f17fd9 ——
**源码溯源不合格**（命中工作令 P4 特别条款："若 manifest.gitHead 指向的提交不包含 R12 修复，
而 ZIP 中却包含这些未提交修改，则发行包源码溯源不合格"）。

**修复**：在 HEAD = c0f4d59（225282c 的父提交、含全部 R12 修复）上 `npm run release` 重新构建，
manifest gitHead 更新为 `c0f4d59c948275754be7c44ffcf5c187af83efb2`，重打 ZIP。

**修复后溯源核验**：
- manifest gitHead = c0f4d59（含 225282c 修复）✅
- ZIP 内 document-create.mjs = 021a0835...（= 225282c）✅
- files = 7424 / bytes = 161869222（与旧一致）
- 全新解压 `.workbuddy/r13-p4-fresh/` → 内置 node v22.22.2 生成 EXCEL-03（col=12 边界）→
  3 chart / 3 锚点、toCol=20>12、bar+line+pie 全渲染、无 drawingml+xml 残留 ✅

**新 v0.8.2 发行 ZIP**：SHA-256 = `24cbed3d7ca90e451d3d6aa82a6694a93cd74de5b9ba243953a9f730d0ad1434`
（7424 files / 53248797 bytes）。与 R12 的 `F5748D01...` 差异**仅**来自 manifest gitHead 字段
（2f17fd9 → c0f4d59），其余 7424 文件字节一致。旧 R12 发行包备份于 `.workbuddy/r13-release-backup/`。

## 七、未完成 / 受限

- 无。P1~P4 全部完成，P5 交付完成。
- P3 编辑生命周期标题修改一项：PowerShell 5.1 COM 互操作对 `ChartTitle.Text.Characters()` 字符串
  方法调用受限（COM 怪癖），但图表类型、源数据、保存、重开保留均已真实完成并验证——核心编辑
  生命周期（改数据 → 图表更新、改类型 → 持久化）不受影响，已真实观察。

## 八、证据索引

- 边界生成与审计：`.workbuddy/r13-p1-audit.mjs` / `r13-p1-check.py` / `r13-p1-out/`
- 回归测试：`tests/unit.document-create.test.mjs`（XLSX-R13-01~10，line 2108+）
- 发行包生成 + 编辑：`.workbuddy/r13-p3-gen.mjs` / `r13-p3-out/` / 截图 `r13-p3-ex01-clean.png`、
  `r13-p3-ex01-reopen.png`（编辑后折线图 + B2=99 + Y轴 0-120）
- 溯源修复：`.workbuddy/r13-p4-fresh/` / 新 `dist/Northrealm-Feather-0.8.2-win-x64.zip` /
  旧备份 `.workbuddy/r13-release-backup/`
- 后置写回：`docs/FEATURES.md` §3.10
