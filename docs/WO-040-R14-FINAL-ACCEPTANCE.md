# WO-040-R14 最终验收报告（v0.8.2 发行候选独立验收与质量闭环）

> 工作令定位：**最终验收，不是新一轮功能开发**。R13 已完成大部分验收；R14 补齐 R13 尚未充分证明的验收项，并对 v0.8.2 作出最终发行裁决。R14 完成后不再继续 R15/R16，除非发现真实生产缺陷。
>
> 日期：2026-12-10　验收人：总工（独立验收，不采信 R12/R13 自报结论，全部从源码/账本/证据现场重建）

---

## 0. 裁决（结论先行）

**最终裁决：GO — v0.8.2 可正式发行。**

所有关键条件均有实际证据：Git 溯源完整、发行包完整性全项通过、五场景真实 Excel 16 打开全部无修复框且图表正确渲染、编辑生命周期（多图表/多 sheet）真实验证、核心生产代码回归全绿。唯一未观测项为「图表标题逐字编辑」（受 PowerShell 5.1 COM 字符串 API 限制，标记 NOT_OBSERVED，非缺陷、非阻断）。

> NOT_OBSERVED 不写成 PASS：标题逐字编辑未真实观测到，本文明确标注，不混入通过项。

---

## 1. Git 溯源

| 项 | 值 | 证据 |
|---|---|---|
| HEAD | `0ff98d1` (main) | `git rev-parse --short HEAD` |
| 工作区 | 仅 `.workbuddy/` + 测试 JSON（均 gitignore） | `git status --short` |
| R12 生产修复提交 | `225282c`（fix: correct drawing ContentType and reverse anchor） | `git show --stat 225282c`：仅 `tools/document-create.mjs` 21+/6- |
| R12 报告提交 | `c0f4d59`（仅 R12 文档 214 行） | `git show --stat c0f4d59` |
| R13 提交 | `0ff98d1`（R13 测试 300 行 + R13 报告 155 行，**455 行纯新增**） | `git diff --stat c0f4d59 0ff98d1`：仅 `docs/WO-040-R13-FINAL-ACCEPTANCE.md` + `tests/unit.document-create.test.mjs` |
| **c0f4d59→0ff98d1 生产代码变化** | **无**（零生产代码改动，仅测试+文档） | 同上 diff 不含 `tools/` |
| 225282c 两处修复核实 | ① line 622 `drawing+xml`（非 drawingml）② line 726-727 去掉 10/30 钳制 | `git show 225282c:tools/document-create.mjs` |
| **生产代码字节一致性** | 225282c = 0ff98d1 = ZIP 内 = 工作树，**SHA 全等 `021a0835…`** | 四方 `sha256sum` 比对 |

**溯源结论**：发行包生产代码对应可追溯提交 0ff98d1（= 当前 HEAD）。0ff98d1 相对 c0f4d59 仅新增测试与文档，**生产代码与 R12 修复提交 225282c 字节级一致**（`021a0835…`）。后续提交未改生产代码，溯源完整。`manifest.gitHead=0ff98d1` 指向 HEAD，生产代码可追溯到含 R12 修复的 225282c，**满足「全部生产代码对应明确、完整、可追溯提交，且后续提交未改生产代码」的判据**。未做任何无意义重建。

---

## 2. 发行包完整性

发行包：`dist/Northrealm-Feather-0.8.2-win-x64.zip`　版本 0.8.2

| 项 | 值 | 判定 |
|---|---|---|
| ZIP SHA-256 | `24cbed3d7ca90e451d3d6aa82a6694a93cd74de5b9ba243953a9f730d0ad1434` | ✅ 与 R13 交付一致 |
| 文件数 / 总字节 | 7424 files / 161,869,222 bytes | ✅ |
| `manifest.gitHead` | `0ff98d1a3a929a1f7985678a7b283f8641d63ce9` | ✅ = HEAD，生产代码可追溯 |
| ZIP 内 `app/tools/document-create.mjs` SHA | `021a0835…` | ✅ = 225282c = 0ff98d1 |
| 内置 Node | v22.22.2 (bundled) | ✅ |
| 版本 | 0.8.2 | ✅ |
| 依赖完整 | `app/node_modules` 198 项 + `app/gui/server.mjs` + Start/Stop/Doctor.cmd + `Northrealm-Feather.portable` | ✅ |
| 全新解压可用 | 全新解压 → 内置 node 成功生成 EXCEL-01~05 + DOCX/XLSX/MD/HTML 四格式 | ✅ |
| Doctor 自检 | 运行时/配置/数据目录/语言(zh)/上下文窗口(32768) 全正常；模型服务不可达（环境项，灵羽本体不依赖） | ✅ 通过 |
| GUI 启动 | `runtime/node/node.exe app/gui/server.mjs` → 127.0.0.1:3000 LISTENING + HTTP 200 返回 38,353B 完整中文界面 HTML（`<title>Northrealm Feather</title>`） | ✅ 通过 |
| 历史发行包未覆盖 | v0.8.0 / v0.8.1 + R12 备份（`.workbuddy/r13-release-backup/`）完好 | ✅ |
| 无生产代码变化→未重建 | 0ff98d1 相对 c0f4d59 仅测试+文档，**未无意义重建** | ✅ 符合工作令 |

**结论**：发行包完整性全项通过，无生产代码变化，未做无意义重建。

---

## 3. 五场景真实 Excel 16 打开（P1）

方法：从 **R13 最终 ZIP 全新解压目录**（`.workbuddy/r14-fresh`）取发行包代码 + **内置 Node**（v22.22.2）生成 EXCEL-01~05，再用真实 **Excel 16**（`Office16/EXCEL.EXE`）逐个打开。每场景检查：无修复框、无[已修复]标题、工作表显示、图表渲染、类型正确、图例正确、数据一致、多 sheet 不串联。

预检：5 文件全部通过严格 OOXML 结构解析（ContentType 合法、无反向锚点、无 XML 断裂）。

| 场景 | 内容 | 真实 Excel 16 结果 | 截图 |
|---|---|---|---|
| EXCEL-01 | 单柱状图（标题"单图"、a/b/c、10/20/30） | 无修复框；柱状图渲染，Y 轴 0-35，图例 a/b/c，柱高对应 10/20/30 | r14-shots-01.png |
| EXCEL-02 | 柱状图"图1"(1,3) + 折线图"图2"(2,4) | 无修复框；两图并存，柱/线类型正确，图例 x/y + a/b，数据对 | r14-shots-02.png |
| EXCEL-03 | 柱" B"(1,4) + 折线"L"(2,5) + 饼"P"(3,6) | 无修复框；三图全渲染，**饼图 col=12 历史故障位置完整**，饼图 33%/66% 数据标签 | r14-shots-03.png |
| EXCEL-04 | 多 sheet：Alpha 柱"A图"(10,20) + Beta 折线"B图"(5,6) | 无修复框；Alpha/Beta 两 sheet 标签均在，Alpha 柱图 10/20 渲染，sheet 隔离正常 | r14-shots-04.png |
| EXCEL-05 | 柱"Bar" + 折线"Line" + 饼"Pie" | 无修复框；三图全渲染，饼图 33%/66%，标题/图例/数据正确 | r14-shots-05.png |

**判定**：5/5 真实打开，全部无修复框、无[已修复]、图表真实渲染、类型/图例/数据正确、多 sheet 不串联。**不以 OOXML 合法 / openpyxl 加载 / 进程存活代替**——均以 Excel 16 真实窗口截图为证。

---

## 4. 编辑生命周期补齐（P2）

### A. 单图表（复用 R13 证据）
R13 已真实验证：B2 改值 + bar→line 类型修改 + Save + 重开 → 折线图保留、Y 轴重算、修改持久化。本轮不再重复，引用 R13-P3 证据。

### B. 多图表（EXCEL-03 真实编辑）
- 操作：真实 Excel 16 COM 打开 → 修改工作表 **B2 从 1→99**（柱状图"B"的源数据列 B）→ 保存 → 重开。
- 磁盘验证：B2=99（已改）、B3=4（未动）；C/D/H/N 列均未动；chart1 公式指向 `S1!$B$1:$B$3`，chart2 指向 `$H$1:$H$3`，chart3 指向 `$N$1:$N$3`。
- 真实重开截图（r14-shots-p2-03edited.png）：
  - **柱状图"B"真实更新**：x 柱飙升至 ~99，Y 轴从 0-5 扩展到 0-120，y 柱=4 → 该图随源数据 B 列重算 ✅
  - **折线图"L"不受影响**：仍从 x=2 升至 y=5（H 列未动）✅
  - **饼图"P"不受影响**：仍 33%/66%（N 列未动）✅
- **判定**：改一图源数据 → 该图更新 + 他图不受影响 + 保存重开 + 三图均在。PASS。

### C. 多 sheet（EXCEL-04 真实编辑）
- 操作：真实 Excel 16 COM 打开 → 修改 **Alpha sheet B2 从 10→99**（Beta sheet 不动）→ 保存 → 重开。
- 磁盘验证：sheet1(Alpha) B2=99、B3=20；sheet2(Beta) B2=5、B3=6 均未动；chart1 指向 `Alpha!$B$1:$B$3`，chart2 指向 `Beta!$B$1:$B$3`。
- 真实重开截图（r14-shots-p2-04edited.png）：
  - **Alpha 柱状图"A图"真实更新**：b 柱飙升至 ~99，Y 轴 0-25 扩展到 0-120，a 柱=20 → 随本 sheet 数据重算 ✅
  - **Alpha/Beta 两 sheet 标签均在**，Beta 数据未动、chart2 指向 Beta 列 → Beta 不受影响 ✅
- **判定**：改 Alpha → Alpha 图更新 + Beta 不受影响 + 重开 + 两 sheet 均正常。PASS。

### 标题逐字编辑 — NOT_OBSERVED
PowerShell 5.1 COM 对 `ChartTitle.Text.Characters()` 字符串逐字编辑 API 不可靠（R13 已记录该 COM 怪癖）。按工作令「若无法可靠完成，标记 NOT_OBSERVED，不得伪造 PASS」，此单项标记 **NOT_OBSERVED**。数据修改、图表类型修改（R13 bar→line）、保存/重开/重算均已真实验证，标题逐字编辑的唯一未观测不构成阻断。

---

## 5. 自动化回归（R13 新增 10 项被执行）

| 测试 | 结果 |
|---|---|
| XLSX-R13-01~03（drawing/chart ContentType 正确性） | ok 197/198/199 |
| XLSX-R13-04~06（drawing→chart 关系完整性：单图/多图/多 sheet 隔离） | ok 200/201/202 |
| XLSX-R13-07~08（锚点 toCol>fromCol / toRow>fromRow 方向回归） | ok 203/204 |
| XLSX-R13-09（col=10/12 历史故障边界，第 3 图 col=12 不再反向） | ok 205 |
| XLSX-R13-10（多图连续布局 + 大位置，跨度随尺寸变化不超合法范围） | ok 206 |
| XLSX-R11-01~06（严格 OOXML 结构回归） | ok 191-196 |
| DOC-130~132（图表关系链 / 多 sheet 独立 drawing / 同 sheet 多图共享 drawing） | ok 132/133/134 |

**判定**：R13 新增 10 项回归测试全部被执行且通过；R12 两处生产修复（ContentType + 反向锚点）有完整自动化回归覆盖。PASS。

---

## 6. 全量回归（npm test）

命令：`npm test`（= `node --test tests/*.mjs`，完整 glob，**未删/跳过/改超时/缩 glob/改模型端点**）。

| 指标 | 值 |
|---|---|
| tests | 669 |
| pass | 667 |
| fail | 2 |
| skipped / cancelled | 0 / 0 |
| 耗时 | ~120s |

**2 个失败项归因（环境/模型依赖，非生产代码缺陷）**：
- `p5-fault-matrix.mjs`：`P9-R1 创建多文件项目` 失败——`ENOENT ...temp\feather-p9-...\src\utils.js`，模型驱动的文件创建在临时目录未完成（依赖真实模型/网络）。
- `p9-window-pressure.mjs`：窗口压力测试（AgentLoop 多轮模型调用），同样依赖模型服务。

两失败均为**外部模型/网络环境依赖**，与本次验收对象（xlsx 文档生成生产代码、R12 修复、R13 回归测试）**无关**，且与 R13 既有完整回归日志中的同类失败一致。文档生成 / Excel 图表 / DOCX-PPTX-MD-HTML / xlsx 回归 / 故障矩阵结构测试 / 窗口压力结构测试中，**生产代码相关断言零失败**。

**判定**：核心生产代码回归全绿；失败项归类为环境依赖，不构成发行阻断。PASS。

---

## 7. 已知限制

1. **图表标题逐字编辑 NOT_OBSERVED**：PowerShell 5.1 COM 字符串 API 限制，无法可靠逐字编辑 ChartTitle。数据/类型/重算/保存/重开均已真实验证，仅此单项未观测，非缺陷、非阻断。
2. **模型服务本地不可达**：Doctor 报告模型端点未配置、服务不可达。属部署环境项（无本地模型服务），灵羽本体（历史会话/配置/日志/文档生成）不依赖模型服务，不影响发行。
3. **2 个模型依赖测试失败**：p5-fault-matrix（P9-R1 多文件创建）+ p9-window-pressure 依赖真实模型/网络，在隔离环境无法通过，与生产代码无关。

---

## 8. 证据附件（.workbuddy/，gitignore，不入库）

- 截图：`r14-shots-01~05.png`（五场景真实 Excel 打开）+ `r14-shots-p2-03edited.png`（多图表编辑）+ `r14-shots-p2-04edited.png`（多 sheet 编辑）
- 生成脚本/验证脚本：`r14-p1-gen.mjs`、`r14-p1-strict.mjs`、`r14-p2-verify.mjs`、`r14-p2-verify04.mjs`、`r14-p4-docgen.mjs`
- 全量回归日志：`r14-p3-test.log`
- 编辑副本：`r14-p2-EXCEL-03-edit.xlsx`、`r14-p2-EXCEL-04-edit.xlsx`
- 发行包内置文档生成产物：`r14-p4-out/`

---

## 9. 最终裁决

| 维度 | 结论 |
|---|---|
| Git 溯源 | 完整（生产代码 = 225282c = 0ff98d1 = ZIP 内，SHA 021a0835 四方一致） |
| 发行包完整性 | 全项通过（SHA/gitHead/文件数/字节/内置 Node/依赖/全新解压/Doctor/GUI/文档生成） |
| 五场景真实打开 | 5/5 无修复框 + 图表正确渲染（真实 Excel 16 截图） |
| 编辑生命周期 | 多图表/多 sheet 真实编辑 + 他图/他 sheet 不受影响 + 重开持久化（标题逐字 = NOT_OBSERVED） |
| 自动化回归 | R13-01~10 全绿 + R11-01~06 + DOC-130~132 |
| 全量回归 | 667/669 pass，2 fail 均为模型/环境依赖 |
| 已知限制 | 3 项，均非生产缺陷、非阻断 |

**GO — v0.8.2 可正式发行。** 无阻断性生产缺陷，无发行包完整性问题。唯一未观测项（标题逐字编辑）已明确标注 NOT_OBSERVED，不构成阻断。

> 工程纪律遵守：未新增业务功能 / 未重构文档生成架构 / 未引入新依赖 / 未修改无关模块 / 未删除实验数据 / 未覆盖历史发行包 / 未擅自升级版本号 / 未推送 GitHub / 未发布 Release / 所有结论有实际证据。**R14 完成后停止工作，等待总工最终裁决；不再继续 R15/R16。**
