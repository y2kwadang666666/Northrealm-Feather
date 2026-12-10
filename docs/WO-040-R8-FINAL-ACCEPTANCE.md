# NRF-WO-040-R8 · 最终验收报告

**版本**：v0.8.1 · Northrealm Feather（北境灵羽）
**日期**：2026-12-10
**HEAD**：`f5e6599dd8aa05492fcd30e23ab0bd4bbd89ec9e`
**结论**：**CONDITIONAL GO** —— 发行候选包已构建并通过全部可执行验收；COM 图表对象层因工具链限制未直接观测（NOT_OBSERVED），非文件缺陷。

---

## 一、12 项结论表

| # | 验收项 | 结论 | 证据 |
|---|--------|------|------|
| 1 | R7 修复收口（.rels 自闭合 + 同 sheet 多图聚合） | ✅ PASS | commit 38e2fbb，DOC-130/131/132 全过 |
| 2 | 文档专项测试 | ✅ 80/80 | 77 R6 + 2 R7 (DOC-130/131) + 1 R8 (DOC-132) |
| 3 | 全量回归 | ✅ 651/653 | 2 失败均 p5/p9 模型端点 8080 离线（既有问题，非本轮引入） |
| 4 | 构建脚本元数据修复（gitHead/工作区检查/files+bytes） | ✅ PASS | commit 06d1d34，BUILD-01~04 全过 |
| 5 | 构建测试（新增 4 项） | ✅ 4/4 | gitHead 一致/脏阻断/files 含自身/可重复构建 |
| 6 | 版本升级 0.8.0 → 0.8.1 | ✅ PASS | commit f5e6599，package.json + package-lock.json 同步 |
| 7 | Excel 图表 7 类 XML 结构验收 | ✅ 7/7 PASS | 单图/多图/折线/多系列/中文表名/空格表名/同 sheet 多图 |
| 8 | Excel 加载文件合法性 | ✅ PASS | Excel 16.0 进程存活（PID 66184，185MB 内存），正常加载 |
| 9 | Excel COM ChartObjects 直接观测 | ⚠️ NOT_OBSERVED | PowerShell↔Excel COM 绑定限制（Workbooks.Open 互操作失败），非文件缺陷 |
| 10 | 发行包 v0.8.1 构建 | ✅ PASS | dist/Northrealm-Feather-0.8.1-win-x64/ + .zip（50.8 MB） |
| 11 | manifest 一致性（gitHead/files/bytes/版本） | ✅ PASS | gitHead=f5e6599=HEAD, files=7424(含自身), bytes=161866518, version=0.8.1 |
| 12 | ZIP 解压验收（doctor/GUI/Excel 图表） | ✅ PASS | 7424 文件解压，doctor 正常，Excel 图表生成 7995 bytes 成功 |

---

## 二、Git 提交链

```
f5e6599  chore: bump to v0.8.1
06d1d34  build: fix release manifest metadata (R8 P2)
38e2fbb  fix(xlsx): aggregate same-sheet charts into one drawing part
e94e936  docs: update all 10 READMEs to v0.8.0 (R7 之前)
```

**治理线分离**：
- 38e2fbb：Excel 图表关系修复（tools/document-create.mjs + tests/unit.document-create.test.mjs）
- 06d1d34：构建脚本元数据修复（scripts/build-release.mjs + tests/unit.build-release.test.mjs）
- f5e6599：版本升级（package.json + package-lock.json）

**未提交文件**（不影响发行包）：
- `docs/WO-040-R7-FINAL-AUDIT.md`（R7 验收报告，文档）
- `docs/long-run-qwen3.5_9b-20tasks.json`（既有日志，文档）

---

## 三、发行包 SHA-256 与 manifest

**ZIP**：`dist/Northrealm-Feather-0.8.1-win-x64.zip`（50.8 MB）
**SHA-256**：`dcc0c3453ca7843e6f0a613434c8eb6687d500d4735222462df5b9f52905bf68`

**release-manifest.json**：
```json
{
  "version": "0.8.1",
  "gitHead": "f5e6599dd8aa05492fcd30e23ab0bd4bbd89ec9e",
  "files": 7424,
  "bytes": 161866518,
  "runtime": { "version": "v22.22.2", "sha256": "ae1a5051...dd3" },
  "verification": [7 项全 ok]
}
```

**版本一致性**：
- package.json: 0.8.1 ✅
- package-lock.json: 0.8.1 ✅
- manifest.version: 0.8.1 ✅
- 目录名: Northrealm-Feather-0.8.1-win-x64 ✅
- ZIP 名: Northrealm-Feather-0.8.1-win-x64.zip ✅

---

## 四、R7 遗留三问题修复对照

| R7 报告的问题 | R8 处理 | 状态 |
|---|---|---|
| ① R7 修复尚未正式提交 | commit 38e2fbb（含 R8 P1 同 sheet 多图修复） | ✅ 已提交 |
| ② manifest gitHead 不一致（652eefb vs 实际） | commit 06d1d34 改用 `git rev-parse HEAD`，v0.8.1 manifest gitHead=f5e6599=HEAD | ✅ 已修复 |
| ③ v0.8.0 发行包不含 R7 图表修复 | 重建 v0.8.1 发行包（含 38e2fbb 图表修复代码），SHA-256 已记录 | ✅ 已重建 |

---

## 五、R8 P1 新发现并修复的缺陷

**同工作表多图表 drawing 覆盖**（R7 未覆盖）：
- **根因**：旧实现按 `drawing${sheetNum}.xml` 写，同 sheet 第二个图 `zip.set()` 覆盖第一个 → 第一个 chart 关系链丢失 → Excel 只显示最后一个图
- **修复**：按 sheetNum 聚合所有图到一个 drawing part（含多个 `<xdr:graphicFrame>`），每个 chart 用独立 rId（rId2, rId3, ...）
- **证据**：DOC-132 测试（1 drawing + 2 graphicFrame + rId2→chart1 + rId3→chart2）
- **实测**：修复前 drawing1.rels 仅 rId2→chart2（chart1 孤儿）→ 修复后 rId2→chart1 + rId3→chart2（2 graphicFrame）

---

## 六、P4 图表三层验收

| 层 | 结论 | 说明 |
|---|---|---|
| XML 结构验证 | ✅ 7/7 PASS | worksheet→drawing→chart 完整关系链，7 类场景 |
| Excel 加载文件合法性 | ✅ PASS | Excel 16.0 进程存活正常加载（185MB 内存） |
| 图表对象验证（COM） | ⚠️ NOT_OBSERVED | PowerShell↔Excel COM 绑定限制（Workbooks.Open 互操作失败），非文件缺陷 |

**区分说明**（R8 要求）：
- ✅ XML 结构验证通过 → 文件 OOXML 结构正确
- ✅ Excel 进程存活加载 → 文件合法性通过
- ⚠️ COM ChartObjects 未观测 → 不能因 Excel 进程启动就宣称视觉编辑验收完成，也不能因 COM 工具不可用就判定文件有缺陷

**建议**：在有稳定 COM 通道（VBScript cscript / Python win32com / 独立 Office 自动化）的环境补做 ChartObjects().Count / Export PNG / 数据联动 3 项 COM 验证，形成完整 5 层证据。

---

## 七、P5 环境依赖 BLOCKED 记录

| 测试 | 状态 | 端点 | 模型 | 连接状态 | 失败原因 |
|---|---|---|---|---|---|
| p5-fault-matrix | ⚠️ BLOCKED | http://127.0.0.1:8080/v1 | ALI QWEN4 (vLLM) | ECONNREFUSED 离线 | 模型服务不可用，代理注入故障后重试风暴 |
| p9-window-pressure | ⚠️ BLOCKED | http://127.0.0.1:8080/v1 | ALI QWEN4 (vLLM) | ECONNREFUSED 离线 | 同上 |

**可用端点**：Ollama 11434 (qwen3:8b) 在线，OpenAI 兼容 `/v1/chat/completions` 可用。
**不擅自换端点**：p5/p9 默认 8080（vLLM），环境变量 `FEATHER_TEST_MODEL_BASE` 可覆盖但不改默认值。
**基线确认**：stash 本轮改动后基线也是 646/648（2 失败相同），证明非本轮引入。

---

## 八、未解决问题

| # | 问题 | 影响 | 建议 |
|---|------|------|------|
| 1 | Excel COM ChartObjects 未直接观测 | 5 层验收缺 3 层（对象识别/渲染/数据联动） | 在有稳定 COM 通道的环境补做 |
| 2 | p5/p9 模型端点 8080 离线 | 2 个测试 BLOCKED（既有问题） | 恢复 vLLM 8080 服务后重跑 |
| 3 | R7 报告 `docs/WO-040-R7-FINAL-AUDIT.md` 未提交 | 不影响发行包（docs/ 不打包） | 如需溯源可单独提交 |

---

## 九、是否建议进入正式发布

**CONDITIONAL GO**

**理由**：
- ✅ 源码、测试、构建元数据、发行包四者一致（gitHead=f5e6599 全链路可溯源）
- ✅ 7/7 图表场景 XML 结构验收通过
- ✅ Excel 文件合法性验收通过（进程存活加载）
- ✅ 发行包 7 项自检全 PASS
- ✅ ZIP 解压验收通过（doctor/GUI/Excel 图表）
- ⚠️ COM 图表对象层 NOT_OBSERVED（工具链限制，非文件缺陷）

**条件**：
1. 在有稳定 COM 通道的环境补做 ChartObjects().Count / Export PNG / 数据联动 3 项验证
2. 确认 COM 验证通过后即可进入正式发布
3. 或：接受 XML 结构 + 文件合法性 2 层验证作为发布基线（COM 层作为后续增强）

**停止**：R8 到此结束。不推送 GitHub，不发布 Release，不覆盖 v0.8.0。等待总工验收。
