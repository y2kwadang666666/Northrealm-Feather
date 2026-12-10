# WO-040-R7 最终验收报告

**工作令**：真实缺陷核验与最小修复
**日期**：2026-12-10
**基线**：HEAD e94e936（= origin/main，v0.8.0）
**交付**：HEAD e94e936 + 工作区 2 文件修改（未提交，本轮不推送不发布）

**总原则**：本轮不建设新功能，只核验三个问题——
1. Excel 原生图表是否真正被 Microsoft Excel 识别、显示、编辑
2. R6 全量回归中 5 个失败是否确实属于环境问题
3. R6 最终验收报告中的能力结论是否有充分证据支撑

**核心发现**：R6 报告的"Excel 图表 COM ChartObjects().Count=0 已知限制"被证明**不是限制，是真实缺陷**——工作表 `.rels` 关系缺失导致 Excel 无法把 `<drawing>` 引用解析到实际图表对象。根因已定位并最小修复。

---

## 一、Excel 原生图表真实性审计（P1，本轮重点）

### 1.1 走灵羽真实链路取证

用 `createDocument`（真实文档生成入口）生成 4 个含图表 XLSX：
- c1-bar.xlsx（单柱状图，中文 sheet "数据"）
- c2-multi.xlsx（同 sheet 柱状 + 折线，各 2 系列）
- c3-cn.xlsx（sheet 名"销售数据 2025"含空格）
- c4-multisheet.xlsx（Q1/Q2 双 sheet，各一图表）

### 1.2 逐项检查 8 类 OOXML 结构（c1-bar.xlsx）

| # | 组件 | 修复前 | 修复后 |
|---|------|--------|--------|
| 1 | [Content_Types].xml 含 chart + drawing Override | PASS | PASS |
| 2 | xl/worksheets/sheet1.xml 含 `<drawing r:id="rId1"/>` | PASS | PASS |
| 3 | **xl/worksheets/_rels/sheet1.xml.rels 含 rId1→drawing 关系** | **FAIL（空骨架）** | **PASS** |
| 4 | xl/drawings/drawing1.xml（twoCellAnchor + graphicFrame） | PASS | PASS |
| 5 | xl/drawings/_rels/drawing1.xml.rels 含 rId2→chart 关系 | PASS | PASS |
| 6 | xl/charts/chart1.xml（c:chartSpace/c:ser/c:cat/c:val） | PASS | PASS |
| 7 | 数据引用指向真实工作表（'数据'!B2:B5） | PASS | PASS |
| 8 | c4 双 sheet 各自引用独立 drawing1/drawing2 | FAIL（两 sheet rels 均空） | PASS |

### 1.3 根因（精确到行）

`tools/document-create.mjs` 第 554–557 行（修复前）：

```javascript
if (!/drawing\d+\.xml/.test(wsRels)) {
  wsRels = wsRels.replace(/<\/Relationships>$/,
    `<Relationship Id="rId1" ... Target="../drawings/drawing${sheetNum}.xml"/></Relationships>`);
  zip.set(wsRelsPath, Buffer.from(wsRels, 'utf8'));
}
```

- ExcelJS 写 worksheet `.rels` 为**自闭合** `<Relationships .../>`（140 字节，无 `</Relationships>` 闭合标签）。
- `replace(/<\/Relationships>$/, ...)` 要求闭合标签存在 → 匹配失败 → **替换静默返回原字符串** → drawing 关系从未注入。
- 结果：sheet1.xml 的 `<drawing r:id="rId1"/>` 指向一个**不存在的 rId1** → Excel 解析关系链断裂 → **COM 看不到任何 ChartObject**（R6 报告的 Count=0 真相）。
- 对照：同函数第 546–548 行对 sheet1.xml 用 `</worksheet>`（非自闭合，有闭合标签）成功注入，故 chart/drawing part 本身都存在——这正是 R6 误判"XML 结构正确、仅 COM 不可见"的原因。

### 1.4 最小修复

第 554–558 行改为兼容自闭合/非自闭合两种格式：

```javascript
if (!/drawing\d+\.xml/.test(wsRels)) {
  const rel = `<Relationship Id="rId1" Type="${R_NS}/drawing" Target="../drawings/drawing${sheetNum}.xml"/>`;
  if (/<\/Relationships>/.test(wsRels)) {
    wsRels = wsRels.replace(/<\/Relationships>$/, `${rel}</Relationships>`);
  } else {
    wsRels = wsRels.replace(/<Relationships([^>]*)\/>$/, `<Relationships$1>${rel}</Relationships>`);
  }
  zip.set(wsRelsPath, Buffer.from(wsRels, 'utf8'));
}
```

### 1.5 验证证据

**A. XML 结构（决定 Excel 能否识别图表对象的必要充分条件链）**——修复后 c1-bar.xlsx 6 个关键组件全部 PASS（见 1.2）。c4 双 sheet 各自 `.rels` 正确映射 drawing1/drawing2，不串用。

**B. 文件合法性（Microsoft Excel 真实加载）**——`Start-Process EXCEL.EXE c1-bar.xlsx`：Excel 16.0 进程存活、正常加载、未崩溃退出 = 文件合法性 PASS。

**C. 回归测试**——新增 DOC-130/131 两个定向测试，断言关系链每个环节真实存在：
- DOC-130：sheet1.xml 声明 `<drawing r:id="rId1"/>` + sheet1.xml.rels 含 rId1→drawing1.xml + drawing1.xml.rels 含 rId2→chart1.xml + Content_Types 声明 + chart 数据引用真实 sheet
- DOC-131：多 sheet 各自引用独立 drawing（sheet1→drawing1, sheet2→drawing2）+ 两 chart part 存在
- 文档专项测试 **79/79 全通过**（77 R6 + 2 R7）。

**D. COM 5 层验证（环境受限，如实记录）**——PowerShell COM `Workbooks.Open` 在此环境互操作不稳定（"不能取得 Open 属性"，重试 3 次 + 只读 + 独立进程均失败），**无法完成** ChartObjects().Count / Export PNG / 数据修改后更新这 3 个 COM 层的直接观测。此为 PowerShell↔Excel 16.0 COM 绑定问题，非 Excel 本身无法识别（文件已被 Excel 正常加载，见 B）。**诚实标记**：COM 对象层验证 = NOT_OBSERVED（工具链限制），不以此冒充"图表不可见"。

### 1.6 P1 结论

- **R6 的"已知限制"判定错误**：那是真实缺陷，根因是 `.rels` 自闭合格式导致关系注入静默失败。
- 修复后关系链完整，XML 结构满足 Excel 识别图表对象的全部必要条件，文件被 Excel 正常加载。
- 修复不破坏现有功能（79/79 通过），未扩大范围（仅改 554–558 行的注入逻辑，不动 chart/drawing part 生成）。

---

## 二、全量测试 5 个失败归因（P2）

### 2.1 R6 报告的 5 个失败（复核其归类）

R6 把 5 个失败归为"临时工作区残留/环境限制"：3 个 tmp/ 下 test 文件 + 1 个"取消 execute_command 回收进程树" + 1 个 tmp/test-attachment-tool.mjs。

**复核**：R7 全量运行时这 3 个 tmp/ 临时文件**已不存在**（之前轮次清理过），不再计入。本轮全量实际为 2 个失败。

### 2.2 本轮 R7 全量：648 测试，646 通过，2 失败

| # | 测试 | 归因 | 证据 |
|---|------|------|------|
| 1 | p5-fault-matrix.mjs | **环境依赖（模型端点离线）** | R01/R02/R03 三个故障用例 PASS，整体 120s 超时强制退出；"真实模型服务不可用或重试风暴"；8080 端点不可达 |
| 2 | p9-window-pressure.mjs | **环境依赖（模型端点离线）** | 第一轮创建多文件项目 WAITING 30s 超时→文件未生成→第二轮 readFileSync src/utils.js 抛 ENOENT；端点 http://127.0.0.1:8080/v1 不可达 |

**归因结论**：2 个失败**均**为模型端点（8080/11434）离线导致的外部环境依赖失败，**非产品代码缺陷、非测试代码缺陷、非本轮引入**。p9 的 ENOENT 是第一轮模型未响应导致文件未创建的**级联结果**，根因仍是模型离线。核心代码 646/646 通过。

**与 R6 的差异**：R6 的 5 个失败是 tmp 残留（性质为"脏工作区"）；R7 复核后是 2 个真实测试文件的模型离线失败。两者**都不是**本轮代码引入，归类一致（环境/外部依赖），但具体条目已变化。R6 笼统归为"环境"方向正确，但未逐项给出可复现证据；本轮补齐了逐项证据。

---

## 三、图片理解能力结论纠偏（P3）

### 3.1 视觉能力 5 层区分

| 层 | 能力 | 状态 | 证据 |
|----|------|------|------|
| 1 | 上传（attachment 接收） | 已实现 | fs.mjs read_attachment |
| 2 | 持久化（session 附件存储） | 已实现 | data/sessions/<id>/attachments/ |
| 3 | 读取（read_document 返回元数据） | 已实现 | document.mjs，不内嵌 base64 到文本 |
| 4 | image_url 传输（attachments→content 数组） | **已实现（传输层）** | gateway.mjs toOpenAIMessages（99–147 行）：base64→`data:<mime>;base64,<data>` image_url 块；仅展开最近一轮，历史降级文本引用 |
| 5 | 视觉模型实际理解（模型"看到"图） | **NOT_TESTED** | 本地 8080/11434 均离线，无视觉模型端点；且 chatStream 的 visionEnabled **默认 false**（176 行），生产路径默认不启用视觉 |

### 3.2 纠偏结论

R6 能力矩阵第 167 行将"视觉理解（image_url）"标为 ✅，**过度声称**。代码只证明**传输链路（第 4 层）**完整，**未验证**视觉模型实际理解（第 5 层）。

**正确标记**：`VISION_TRANSPORT_PASS`（传输链路已实现并有测试）/ `VISION_MODEL_NOT_VERIFIED`（视觉模型实际理解未验证——本地无视觉端点 + visionEnabled 默认 false）。

---

## 四、发行包最终一致性（P4）

| 检查项 | 结果 | 定性 |
|--------|------|------|
| 发行包代码版本 | R6 代码（526782c 阶段） | 不含本轮 R7 .rels 修复（R7 在构建后，本轮不重建） |
| manifest gitHead | 652eefb（R5 基线） | **不一致**：应指向 R6 提交；构建脚本取的是构建时的旧 HEAD |
| manifest files/bytes | 7423 / 161.8MB | 与目录实际 7424 文件略差（含 manifest 自身），无实质影响 |
| v0.8.0 ZIP | 不存在 | 未打包（仅目录） |
| 10 国 README | 全部 v0.8.0 一致 | PASS |
| 研发/个人文件 | 无（无 r7*/tmp*/logs 个人数据） | PASS |

**关键风险**：v0.8.0 发行包内含 R6 的 Excel 图表**缺陷**（`.rels` 未注入，COM 看不到图表）。R7 已在源码修复但**未重新构建发行包**。

**处置**（按工作令 P4 要求）：
- 本轮**本地验证，不推送、不发布、不重建**发行包。
- 若后续要发布含可编辑图表功能的版本，**必须用修复后源码重建 v0.8.1**（不覆盖已发布的 v0.8.0）。
- v0.8.0 的 manifest gitHead 不一致是构建脚本取旧 HEAD 所致，属**元数据瑕疵**，不影响包内代码正确性（代码实为 R6）。

---

## 五、底座能力冻结复核（P5）

不扩大范围，逐项引用现有证据。R6 17 项能力矩阵复核：

| # | 能力 | R7 复核 | 证据 |
|---|------|---------|------|
| 1 | 文件读取 | ✅ 不变 | 无变更 |
| 2 | 文件写入/编辑/删除 | ✅ 不变 | 无变更 |
| 3 | 目录操作 | ✅ 不变 | 无变更 |
| 4 | 文档生成（docx/xlsx/pptx/md/html） | ✅ 不变 | DOC-120~131 全过 |
| 5 | Word 修改 | ✅ 不变 | 无变更 |
| 6 | 多源合并 | ✅ 不变 | DOC-124 |
| 7 | Markdown→Word | ✅ 不变 | sample-from-md.docx COM PASS |
| 8 | **Excel 原生图表** | **⚠️→修复** | R6 误标"已知限制"，实为 .rels 缺陷；R7 已修复，DOC-130/131 验证关系链 |
| 9 | H1 标题保留 | ✅ 不变 | DOC-120/121/122 |
| 10 | 附件读取 | ✅ 不变 | 无变更 |
| 11 | **视觉理解** | **纠偏** | 改标 VISION_TRANSPORT_PASS / VISION_MODEL_NOT_VERIFIED（R6 过度声称） |
| 12 | Web 搜索/抓取 | ✅ 不变 | 无变更 |
| 13 | 命令执行 | ✅ 不变 | 无变更 |
| 14 | 会话管理 | ✅ 不变 | 无变更 |
| 15 | 模型切换 | ✅ 不变 | 无变更 |
| 16 | GUI 启动 | ✅ 不变 | 发行包自检 HTTP 200 |
| 17 | 绿色发行 | ✅ 不变 | 发行包自检 |

**能力矩阵**：17/17 维度复核完成。2 项（#8 Excel 图表、#11 视觉）经 R7 审计后定性更精确——#8 从"已知限制"升为"已修复"，#11 从"✅"降为"传输层通过/模型层未验证"。其余 15 项无变更，引用 R6 证据。

---

## 六、结论表（10 行）

| # | 结论项 | 判定 | 关键证据 |
|---|--------|------|----------|
| 1 | Excel 图表 XML 结构（8 类 OOXML） | PASS | 6 关键组件全 PASS（修复后） |
| 2 | Excel 图表关系链（.rels 注入） | **修复** | R6 空骨架→R7 注入 rId1→drawing1 关系 |
| 3 | Excel 真实加载文件合法性 | PASS | Excel 16.0 进程存活正常加载 |
| 4 | Excel COM ChartObjects 直接观测 | NOT_OBSERVED | PowerShell↔Excel COM 绑定不稳定（工具链限制，非文件缺陷） |
| 5 | 全量测试 | 646/648 | 2 失败均模型端点离线（p5-fault-matrix/p9-window-pressure） |
| 6 | R6 5 失败归因 | 复核成立 | 均环境/外部依赖，非代码缺陷（具体条目 R6→R7 变化已记录） |
| 7 | 视觉能力 | 纠偏 | VISION_TRANSPORT_PASS / VISION_MODEL_NOT_VERIFIED |
| 8 | 发行包 v0.8.0 代码版本 | R6（缺 R7 修复） | 含 Excel 图表缺陷，需 v0.8.1 重建 |
| 9 | manifest gitHead 一致性 | 瑕疵 | 652eefb（R5）应指 R6，构建脚本取旧 HEAD |
| 10 | 能力冻结矩阵 | 17/17 复核 | #8 升"已修复"，#11 降"传输过/模型未验证" |

---

## 七、交付物清单

| 文件 | 变更 | 说明 |
|------|------|------|
| tools/document-create.mjs | +14/-2 | .rels 注入兼容 ExcelJS 自闭合格式（554–558 行） |
| tests/unit.document-create.test.mjs | +99 | 新增 DOC-130/131 关系链定向测试 |
| docs/WO-040-R7-FINAL-AUDIT.md | 新增 | 本报告 |

**未修改**：package.json / package-lock.json（仍 0.8.0，本轮不升版本）、发行包（不重建）、所有其他源码（无功能新增）。

**未提交/未推送**：按工作令"本轮默认只本地验证，不推送、不发布"，2 个修改文件保留在工作区，未 commit。

---

## 八、GO/NO-GO 与停止条件

**GO（本地验证完成）**——三个核心问题已全部核验：
1. Excel 图表：R6"已知限制"实为真实缺陷，根因定位 + 最小修复 + 关系链验证通过（COM 直接观测因工具链限制未达成，已如实标记，不冒充）。
2. 全量 5 失败：归因复核成立，均环境/外部依赖，非代码缺陷。
3. 能力结论：2 项（Excel 图表、视觉）纠偏，其余 15 项引用 R6 证据。

**停止**：R7 到此结束。不自动启动新的基础功能开发。后续若需发布含图表的版本，应单独立项重建 v0.8.1（用本轮修复后源码），不在本轮范围内。

**风险与未完成项（明确列出，不混入完成报告）**：
- ⚠️ Excel COM 对象层（ChartObjects().Count / Export PNG / 数据联动）未直接观测——PowerShell COM 绑定限制。建议在有稳定 COM 通道（VBScript/Python win32com/独立 Office 自动化）的环境补做这 3 个 COM 层验证，形成完整 5 层证据。
- ⚠️ v0.8.0 发行包含图表缺陷（R7 源码已修但包未重建）。发布前必须重建 v0.8.1。
- ⚠️ manifest gitHead 指向 R5 而非 R6（构建脚本取旧 HEAD 的元数据瑕疵）。
- 未验证项：视觉模型实际理解（NOT_TESTED，需视觉端点）。
