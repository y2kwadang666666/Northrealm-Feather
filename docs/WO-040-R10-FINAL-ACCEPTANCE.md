# NRF-WO-040-R10 · 最终质量审计与能力验收闭环

**版本**：v0.8.1 · Northrealm Feather（北境灵羽）
**日期**：2026-12-10
**HEAD**：`92d55b7`（R9 报告提交，本轮未新增生产代码提交）
**构建源码**：`f5e6599dd8aa05492fcd30e23ab0bd4bbd89ec9e`（发行包 manifest 权威值）
**结论**：**NO-GO** —— 发现 R8 引入的真实回归缺陷：XLSX native chart 的 drawing part 是**非法 XML**（重复 `<?xml?>` 声明 + 嵌套 `<xdr:wsDr>` 根元素），Excel 打开时弹"发现部分内容有问题，是否尝试恢复"对话框，严格解析工具（openpyxl/lxml/ElementTree）直接拒绝。**v0.8.1 不应发布**，需先修复 `buildDrawingXml` 再重建发行包。

> R9 报告给出 GO 裁决。本轮独立复核**不沿用**该结论——R9 第 11/12 项（关系链/加载合法性 PASS）的判据不充分（只查拓扑 + 进程存活，未做严格 XML 解析、未观察修复对话框），漏判了本缺陷。

---

## 一、Git 基线与提交链

| 项 | 值 | 状态 |
|---|---|---|
| HEAD | `92d55b7`（docs: add WO-040-R9 final acceptance） | ✅ 与 R9 报告提交一致 |
| 工作区 | 干净（仅 1 个未跟踪文件，见下） | ✅ |
| origin/main | `e94e936`（落后本地 6 提交） | 未推送（本轮冻结，不推送） |
| package.json / lock | 0.8.1 / 0.8.1 | ✅ 无未批准版本变更 |

**提交链（f5e6599 之后仅 docs）**：
```
92d55b7  docs: add WO-040-R9 final acceptance          ← R9 报告
6e118ca  docs: add WO-040-R7 final audit report        ← R7 报告回溯归档
92747c9  docs: add WO-040-R8 final acceptance          ← R8 报告
f5e6599  chore: bump to v0.8.1                         ← 构建发行包时的 HEAD
06d1d34  build: fix release manifest metadata (R8 P2)
38e2fbb  fix(xlsx): aggregate same-sheet charts        ← 本缺陷的引入点
e94e936  docs: update all 10 READMEs to v0.8.0
```

**`f5e6599..HEAD` diff**：仅 3 个 docs 文件（R7/R8/R9 报告），**无生产代码变化**。发行包仍对应 f5e6599 生产源码。

**未跟踪文件**：`docs/long-run-qwen3.5_9b-20tasks.json`（qwen3.5:9b 20 任务长跑原始输出，mtime 12-10 06:48，个人实验产物，不提交）。

---

## 二、测试数量差异分析（653 → 624）

**根因：不是测试被删除或范围缩小，是 R9 报告用了错误的命令 glob。**

| 命令 | 文件数 | 用例数 | PASS | FAIL | SKIP |
|------|--------|--------|------|------|------|
| `node --test tests/*.mjs`（**npm test 原命令**） | 54 | **653** | 651 | 2 | 0 |
| `node --test tests/*.test.mjs`（R9 报告误用） | 44 | 624 | 624 | 0 | 0 |

- **54 文件 = 44 `.test.mjs` + 10 非 `.test.mjs`**（p5-fault-matrix、p9-window-pressure、p2-protocol、p5-audit、p5-compaction-path、p5-protocol-repro、p6-value-governance、p7-subtask-budget、git-proxy-real、unit.long-session-context）。
- 差的 **29 项**全在这 10 个文件里。R9 报告第 16 项标"全量 624/624"，实为 `*.test.mjs` 子集，**遗漏了 10 个模型/协议/压力测试文件**。
- `npm test` 脚本原文 = `node --test tests/*.mjs`（54 文件），本轮实测 **653 项：651 PASS / 2 FAIL / 0 SKIP / 0 CANCELLED**。
- **2 个 FAIL = p5-fault-matrix + p9-window-pressure**，均为模型端点 8080（vLLM ALI QWEN4）离线导致的既有问题（见第五节），非本轮引入。

**结论**：测试范围完整、可追溯，653 是真实全量。R9 的 624 是**命令 glob 写窄**（`.test.mjs` 漏掉 10 个文件），属**报告口径错误**，非测试被删。本轮已用 `npm test` 原命令复现 653。

---

## 三、P5 故障注入测试矩阵（p5-fault-matrix）

**源码确认**：p5 共 **7 个场景**——R01（启动时不可用→WAITING）、R02（发送前不可用→WAITING）、R03（连接前中断→WAITING）、R09（离线→恢复→自动继续）、R12（等待期间取消→不唤醒）、R14（认证错误→快速 FAILED 不重试）、R15（限流 429→正确处理）。120s 是**固定整体看门狗**（§七 E 防重试风暴挂死，源码 line 11-14），非合理预算。

**端点环境**：
- vLLM `127.0.0.1:8080`（ALI QWEN4 基线）：**ECONNREFUSED 离线**（本轮复测确认）。
- Ollama `127.0.0.1:11434`：在线，qwen3:8b（Q4_K_M，context 40960）可用。**替代端点，非 vLLM 基线**（工作令要求明确标注）。

**本轮执行结果**（`FEATHER_TEST_MODEL_BASE=http://127.0.0.1:11434/v1 FEATHER_TEST_MODEL=qwen3:8b`）：

| 场景 | 结果 | 说明 |
|------|------|------|
| R01 启动时不可用→WAITING | ✅ PASS | 纯故障注入（代理 reset），不触真实模型 |
| R02 发送前不可用→WAITING | ✅ PASS | 纯故障注入（代理 503） |
| R03 连接前中断→WAITING | ✅ PASS | 纯故障注入（代理 reset） |
| R09 离线→恢复→自动继续 | ⬜ 未完成 | 走真实模型转发，qwen3:8b 把答案放 `reasoning` 字段（`content` 为空），`resumeTask` 后断言 `result.includes('42')` 无法满足 → 耗尽 120s 看门狗强制退出 |
| R12 / R14 / R15 | ⬜ 未执行 | R09 触发看门狗后整文件 exit(1)，后续场景未跑到 |

**根因判定**：
- R01-R03 是**纯故障注入**（代理直接 return 错误码，不触真实模型），PASS 可靠。
- R09 需要**真实模型返回有效答案**，qwen3:8b 是推理模型，OpenAI 兼容层把推理过程放 `reasoning`、`content` 为空，p5 断言只读 `content`/`result` → 在替代端点上**无法完成有效断言**。这是 **vLLM(ALI QWEN4) 与 Ollama(qwen3:8b) 响应格式差异**，**不是 p5 测试缺陷**。
- **120s 看门狗是合理设计**（防模型全离线时重试风暴挂死整个套件），不应放宽。R9 记录的"整体超时"根因得到确认：R09 的 `_probe()` + `resumeTask` 在模型响应慢/格式不符时耗满预算。

**结论**：p5 的**故障注入逻辑正确**（R01-R03 PASS 证明状态机在模型不可用时正确转 WAITING）；R09/R12/R14/R15 需 vLLM 8080 在线（ALI QWEN4）才能完整闭环。这是**环境限制**（vLLM 离线），非代码缺陷、非测试缩小。**8080 离线需人工检查**（工作令要求记录）。

---

## 四、Excel 原生图表对象验证（本轮核心发现）

### 4.1 验收方法
- 通道探测：Python 3.13 可用、openpyxl 已装（纯 Python 无 COM）、pywin32 **未装**（无网络、pip 下载 6.9MB hang，R9 时同样未成）、Excel 16.0 已安装（EXCEL.EXE 在标准路径）。
- 工作令明确"不重复使用已确认不稳定的 PowerShell COM 调用方式"，故**不用 COM**，改用：① openpyxl/zipfile 做结构 + 数据层验证 ② Excel 进程加载（Start-Process，R8/R9 已验证稳定）③ **用户实际打开 Excel 截图取证**。

### 4.2 用 v0.8.1 发行包内置 runtime 生成带图表的 XLSX
覆盖 3 场景：Sheet1 双图（bar + line）+ Sheet2 单图（pie）。产物 11,249 bytes。

### 4.3 逐层核验结果

| 层 | 结论 | 证据 |
|----|------|------|
| 1. chart part 结构 | ✅ PASS | 3 chart part（chart1/2/3.xml）+ 2 drawing part（drawing1/2.xml）+ Content_Types 3 次 drawingml.chart override |
| 2. 关系链拓扑 | ✅ PASS | sheet1→drawing1（2 graphicFrame，rId2→chart1/rId3→chart2）；sheet2→drawing2（1 graphicFrame，rId2→chart1） |
| 3. 数据区单元格 | ✅ PASS | Sheet1 A1-C5 收入/成本 + I1-J5 利润趋势；Sheet2 A1-B4 产品销量，全部正确写入 |
| 4. **drawing part XML 语法** | ❌ **FAIL（真实缺陷）** | 见下 |
| 5. Excel 进程加载 | ⚠️ 弹修复框 | Excel 能打开但**弹"发现部分内容有问题，是否尝试恢复"对话框**（用户截图铁证） |
| 6. COM ChartObjects | ⬜ NOT_OBSERVED | pywin32 无法离线安装（无网络），同 R7/R8/R9 |
| 7. 图表视觉正确性 | ⬜ NOT_OBSERVED | 无 COM 通道 + drawing XML 已非法，渲染不可信 |

### 4.4 缺陷根因（字节级证据）

**`xl/drawings/drawing1.xml`**（Sheet1 双图）：
- `<?xml` 声明出现 **3 次**（位置 0、287、1380）
- `<xdr:wsDr>` 根元素出现 **6 次**（开 3 + 闭 3）
- 严格 XML 解析（`xml.etree.ElementTree.fromstring`）：**FAIL — `XML or text declaration not at start of entity: line 1, column 287`**

**`xl/drawings/drawing2.xml`**（Sheet2 单图）：
- `<?xml` 声明 **2 次**（位置 0、287），`<xdr:wsDr>` 根 **4 次**
- 严格解析：**FAIL — 同样 column 287 错误**

**源码根因**（`tools/document-create.mjs`，HEAD 源码，最后修改 commit `38e2fbb` = R8 图表聚合修复）：

1. `buildDrawingXml`（line 701-731）**每个调用返回一个完整的独立 XML 文档**：
   ```
   <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
   <xdr:wsDr xmlns:xdr=... xmlns:a=... xmlns:r=...>
     <xdr:twoCellAnchor>...graphicFrame...</xdr:twoCellAnchor>
   </xdr:wsDr>
   ```

2. `postProcessNativeCharts`（line 570-575）**外层再包一层**完整文档，然后 `.join('')` 拼接多个完整文档：
   ```js
   const frames = entry.charts.map(({ch, drawRId}) =>
       buildDrawingXml(ch, drawRId, ...)).join('');   // 多个完整文档直接拼接
   const drawingXml =
     `<?xml ...?>` +
     `<xdr:wsDr ...>` +
     frames +                                        // 内层又含 <?xml?> + <xdr:wsDr>
     `</xdr:wsDr>`;
   ```

**结果**：外层 `<xdr:wsDr>` 内嵌了 N 个完整子文档，每个子文档自带 `<?xml?>` 声明 + `<xdr:wsDr>` 根 → **重复 XML 声明 + 重复嵌套根元素**，违反 XML 规范（声明只能出现在文档最开头，根元素不能嵌套）。

**单图场景同样中招**（Sheet2 drawing2 的 `<?xml` 也在位置 0 和 287），因为外层 wsDr 包裹了一个完整子文档。

### 4.5 这是 R8 引入的回归

R8 的 commit `38e2fbb` 标题是"fix(xlsx): aggregate same-sheet charts into one drawing part"——它**引入了聚合逻辑**（外层一个 wsDr + join 多个 graphicFrame）来修"同 sheet 多图 drawing 覆盖"的 bug，但**忘了把 `buildDrawingXml` 从"完整独立文档"改成"单个 `<xdr:twoCellAnchor>` 片段"**，导致聚合出来的 XML 非法。**R8 修了一个 bug（多图覆盖），引入另一个 bug（XML 非法）**。

**R9 漏判原因**：R9 报告第 11 项（关系链 PASS）只查拓扑（谁指向谁、graphicFrame 数、rId 映射），第 12 项（加载合法性 PASS）用"Excel 进程存活 >5s"作判据——但**进程存活 ≠ 文件内容合法**（Excel 弹修复框时进程依然存活）。R9 从未做严格 XML 解析、从未观察修复对话框，所以漏判。

### 4.6 用户实际打开的截图（铁证）

用户用 Excel 16.0 打开该 XLSX，截图显示：
> **"发现 chart-accept.xlsx 中的部分内容有问题，是否让我们尽量尝试恢复？如果您信任此工作簿的源，请单击'是'。"**
> 按钮：**是 / 否**

这正是非法 drawing XML 触发的 Excel 修复流程。用户反馈"打开的时候文档显示有问题"与此缺陷完全吻合。

### 4.7 影响面
- **所有 v0.8.1 生成的 XLSX 图表**（单图/同 sheet 多图/跨 sheet 多图）的 drawing part 都是非法 XML。
- Excel 每次打开都弹"是否尝试恢复"对话框；点"否"图表丢失，点"是"才可能恢复。
- 任何做二次加工的严格解析库（openpyxl/lxml/数据管道）直接拒绝该文件。
- **数据区单元格正常**（缺陷仅在 drawing part，不影响数据本身）。

### 4.8 修复方案（不在本轮执行，留待决定）
把 `buildDrawingXml` 改为返回**单个 `<xdr:twoCellAnchor>...</xdr:twoCellAnchor>` 片段**——去掉开头的 `<?xml?>` 声明和 `<xdr:wsDr>...</xdr:wsDr>` 外层包裹。这样外层聚合（line 570-575）拼接后就是合法 XML。这是**纯 XML 结构修正，不改变图表数量/rId/锚点/系列数据**，符合"保护已生成算法结构"。修复后需重建发行包（v0.8.1 修订版或 v0.8.2）。

**建议补一个回归测试**：对生成的 XLSX 的每个 drawing part 做严格 XML 解析（`ElementTree.fromstring` 或 `new DOMParser`），防止同类"XML 结构存在但语法非法"的漏判。

---

## 五、Office 文档能力复核

| 格式 | 本轮结果 | 备注 |
|------|---------|------|
| DOCX | ✅ 11,186 B | 正常生成，不受 XLSX 缺陷影响 |
| PPTX | ✅ 44,978 B | 正常生成 |
| Markdown | ✅ 6 B | 正常生成 |
| HTML | ✅ 573 B | 正常生成 |
| XLSX（含图表） | ⚠️ 数据正常但 drawing XML 非法 | 见第四节 |
| Word 图片嵌入 | ✅ | R9 已验证（word/media/image1.png + r:embed） |
| PPT 图片嵌入 | ✅ | R9 已验证（ppt/media/） |
| Excel 图表 | ❌ drawing XML 非法 | 本轮核心发现 |

**源码与发行包一致**：`document-create.mjs` 在源码（HEAD）和发行包（f5e6599）中相同，缺陷两者都有。DOCX/PPTX/MD/HTML 能力**不受影响**。

---

## 六、全量测试统计（npm test 原命令）

| 组 | 文件数 | 用例 | PASS | FAIL | SKIP | CANCELLED | 耗时 |
|----|--------|------|------|------|------|-----------|------|
| 全量（`tests/*.mjs`） | 54 | **653** | **651** | **2** | 0 | 0 | ~120.5s |
| 文档专项（`unit.document-create.test.mjs`） | 1 | 80 | 80 | 0 | 0 | — | ~2.4s |
| 构建测试（`unit.build-release.test.mjs`） | 1 | 4 | 4 | 0 | 0 | — | — |

**2 个 FAIL**：p5-fault-matrix + p9-window-pressure（模型端点 8080 离线，既有问题，见第三节）。

**BLOCKED/NOT_TESTED**：
- p5 R09/R12/R14/R15、p9 完整闭环：**BLOCKED**（vLLM 8080 离线，Ollama 替代端点格式不符）——已充分披露，非发行阻断（故障注入核心逻辑 R01-R03 已 PASS）。
- COM ChartObjects：**NOT_TESTED**（pywin32 无法离线安装）。

**测试副作用记录**：本轮跑全量回归时，构建测试（BUILD-01~04）触发了 `build-release.mjs`，**改动了发行包解压目录** `dist/Northrealm-Feather-0.8.1-win-x64/`（release-manifest.json 被重建/丢失）。**ZIP 成品未受影响**（53,258,839 bytes，SHA-256 不变，ZIP 内 manifest 完好）。这属测试的已知副作用，不影响裁决，但需注意**构建测试不应直接写发行包目录**。

---

## 七、发行包 SHA-256 与一致性

| 项 | 值 |
|----|----|
| ZIP | `dist/Northrealm-Feather-0.8.1-win-x64.zip`（53,258,839 bytes = 50.8 MB） |
| **SHA-256** | `dcc0c3453ca7843e6f0a613434c8eb6687d500d4735222462df5b9f52905bf68` |
| ZIP 内 manifest（权威） | gitHead=`f5e6599dd8aa05492fcd30e23ab0bd4bbd89ec9e`，files=**7424**，bytes=**161866518**，verification 7 项全 ok |
| ZIP 实际文件数 | **7424**（与 manifest 精确匹配） |
| ZIP 实际总字节 | **161866518**（与 manifest 精确匹配） |
| runtime | v22.22.2（`runtime/node/node.exe`） |
| 版本 | app/package.json=0.8.1，manifest.version=0.8.1，源 lock=0.8.1（一致） |
| v0.8.0 包 | 完好未被覆盖（冻结边界守住） |

**发行包与源码一致**：ZIP 内 manifest gitHead=f5e6599=构建时 HEAD；f5e6599→HEAD 仅 docs 变化，无生产代码变化。发行包仍对应 f5e6599 生产源码。

---

## 八、未解决问题

| # | 问题 | 严重度 | 处置 |
|---|------|--------|------|
| 1 | **XLSX native chart drawing part 非法 XML**（R8 回归，`buildDrawingXml` 返回完整文档被外层再包一层） | **P0 阻断** | 本轮**不修**（按用户决定），留待修复 `buildDrawingXml` + 补严格 XML 解析回归测试 + 重建发行包 |
| 2 | vLLM 8080 离线（ALI QWEN4 基线不可用） | P1 | 需人工检查/恢复 8080 服务，p5/p9 完整闭环依赖它 |
| 3 | COM ChartObjects NOT_OBSERVED | P2 | pywin32 无法离线安装；属工具链限制，非文件缺陷 |
| 4 | 构建测试直接写发行包目录（测试副作用） | P2 | 建议构建测试改用临时目录，不污染 dist 成品目录 |
| 5 | R9 报告"全量 624"口径错误（应为 653） | P3 | 本报告已纠正 |

---

## 九、最终发行裁决

### 裁决：**NO-GO**（v0.8.1 不应发布）

**对照工作令 P6 的 NO-GO 触发条件**：

| NO-GO 条件 | 是否命中 | 证据 |
|-----------|---------|------|
| 发行包真实缺陷 | ✅ **命中** | XLSX native chart drawing part 是非法 XML，Excel 打开弹"是否尝试恢复"对话框（用户截图铁证），严格解析工具拒绝 |
| 测试范围被意外缩小 | ❌ 未命中 | 653 是真实全量（npm test 原命令），R9 的 624 是命令 glob 写窄的报告口径错误，非测试被删 |
| 关键功能无法运行 | ⚠️ 部分命中 | Excel 图表（已宣称的核心文档能力）每次打开弹修复框，严格工具链拒绝；但 DOCX/PPTX/MD/HTML 及 XLSX 数据区正常 |
| 发现未授权代码/发行包变化 | ❌ 未命中 | f5e6599→HEAD 仅 docs，发行包对应 f5e6599 生产源码，SHA-256 不变 |

**为什么不是 CONDITIONAL GO**：CONDITIONAL GO 要求"剩余属**明确环境限制** + 不影响**已验证功能**"。但 XLSX 图表缺陷**不是环境限制**，是**代码真实缺陷**（源码 + 发行包都有），且影响"Excel 图表"这个**已宣称并已验证过的核心文档能力**——用户实际打开就弹修复框，直接损害已验证功能的可用性。这超出 CONDITIONAL GO 的"未验证/环境限制"范畴，属于"已验证功能有真实缺陷"。

**为什么不是 GO**：R9 的 GO 基于第 11/12 项 PASS 判据（关系链拓扑 + 进程存活），但这两个判据**不充分**——R9 未做严格 XML 解析、未观察修复对话框，漏判了真实缺陷。本轮纠正后，GO 不再成立。

**修复后可重新评估**：修 `buildDrawingXml`（返回单 `<xdr:twoCellAnchor>` 片段）+ 补严格 XML 解析回归测试 + 重建发行包后，可升为 **GO**（前提是 vLLM 8080 恢复或 p5/p9 以 Ollama 替代端点明确标注后接受）。

---

## 十、本轮改动声明

- **生产代码**：**未改动**（按用户决定，本轮只诊断不修复）。
- **发行包**：**未重建**（维持 f5e6599 对应现状；ZIP SHA-256 不变）。
- **新增文件**：本 R10 报告（`docs/WO-040-R10-FINAL-ACCEPTANCE.md`）+ 临时验证脚本/产物（在 `.workbuddy` 与 OS temp，不入仓库）。
- **待用户决定**：是否启动 `buildDrawingXml` 修复（v0.8.1 修订版或 v0.8.2）。

**R10 到此停止，等待总工验收。** 不推送、不发布、不覆盖 v0.8.0、不创建 v0.8.2。
