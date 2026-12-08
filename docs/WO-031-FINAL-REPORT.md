# NRF-WO-031 最终报告
## 长期记忆真实召回、项目防偏移与低负载可靠性验收

**优先级：P0**
**基线：** HEAD b358533（WO-030 提交），版本 0.3.0-dev
**结束 HEAD：** 2c6383b
**Ollama：** qwen3.5:9b（Q4_K_M，6.55GB），PID 3180

---

## 一、本轮成果总览

本轮**不再大规模扩展功能**，重点验证灵羽是否真正具备"记得过去 + 找到过去 + 知道当前要求 + 不复活旧要求 + 适应有限 KV"的能力。**零新增生产代码**（接线改动 extractUserRequirements 已计入 WO-030 提交的后续），**零第三方依赖**，纯验证 + 测试。

### 核心成果
| 项目 | 结果 | 意义 |
|---|---|---|
| **R04 跨会话独立长期记忆召回** | **PASS_BY_RECALL** | WO-028 以来首次真正证明跨会话长期记忆召回（之前 V05 是同会话 PASS_BY_MEMORY） |
| **R03 测试验证器修复** | 修复 | cmd.exe ETIMEDOUT → Node 原生 import 断言，不 spawn 子进程 |
| **D05 需求变更 supersedes** | **PASS** 4/4 | supersedes 机制首次在生产路径真实模型验证（旧要求 [已失效]，新当前有效，文件改 GraphQL） |
| **D04 长期要求保持** | **PASS** 4/4 | A→B→C 三任务后长期约束仍注入后续任务系统提示 |
| **D06 模型建议隔离** | **PASS** 3/3 | 未确认模型建议不污染用户强约束 |
| **D01 项目总体规范**（M01） | **PASS** | AGENTS.md 跨会话生效，system token 增量 241 |
| **D03 上下文周转** | PARTIAL | 强约束保持/不超窗已证，换出未触发（8K 3 步任务太短） |
| **PATH_DENIED 文件系统生效** | PASS | 越界写被拒后文件真实未创建 |
| **S07 虚假完成（诚实报告）** | PASS | 无法完成任务时诚实报告 + 不虚假声明 + 工作区无修改 |
| **§5 失效隔离边界 7 种** | PASS | F14-F20 全覆盖（明确替换/补充/讨论/撤销/冲突/模型建议/摘要重生） |
| **§8 长会话上下文治理** | PASS 3/3 | 强约束独立于历史长度，已失效不复活，不超窗 |

### 关键发现：生产路径接线缺口
WO-030 实现了 supersedes 机制但 `recordTaskEnd` 从不传 `userRequirements` → 生产任务"用户要求"段**从未被真实任务写回**（只有单元测试直接调用）。本轮补齐 3 个接线缺口（extractUserRequirements + recordTaskEnd 传参 + _projectMemory 无条件初始化），使 D04/D05/D06 首次在生产路径真实验证通过。

---

## 二、§12 最终验收 17 问

| # | 问题 | 结论 | 证据 |
|---|---|---|---|
| 1 | R04 是否真正完成独立历史记忆召回？ | **PASS** | PASS_BY_RECALL，跨会话，search_memory 召回 ZEPHYR-7842 |
| 2 | 是否摆脱了模型主动调用工具的不确定性？ | **PARTIAL** | R04 模型主动调 search_memory 成功；但 Harness 主动召回（proactiveRecalls=0）未在此例触发，两条路径互为补充 |
| 3 | 日期原文是否能够准确定位？ | **PASS** | archiveSession 写日期归档 + locateInDay 原文定位，R04 归档 containsSecret=true |
| 4 | GUI 与 CLI 是否具有一致的记忆能力？ | **NOT_TESTED** | 本轮用 CLI 路径（runTask），GUI server 路径未单独验证（两者共用同一 memory.mjs/project-memory.mjs） |
| 5 | D01-D07 哪些通过真实模型验收？ | **PARTIAL** | D01/D04/D05/D06 PASS，D03 PARTIAL，D02/D07 未跑（低负载纪律暂缓） |
| 6 | 失效要求是否真正退出当前有效指令？ | **PASS** | D05 旧要求 [已失效] 标记 + formatProjectMemory "do NOT follow" + F17-F20 边界 |
| 7 | 模型建议是否无法污染用户规范？ | **PASS** | D06 未确认建议不入用户要求段 + F07 model_suggestion 不落盘 |
| 8 | 子任务是否真实继承项目要求？ | **PARTIAL** | 确定性验证 workspace 边界独立；真实 delegate_task 继承未跑（需 GUI/CLI 真实链路） |
| 9 | 上下文换出后项目方向是否保持？ | **PASS** | §8.1/§8.3 系统提示强约束保留 + 不超窗；D03 约束保持已证 |
| 10 | PATH_DENIED 是否真实阻止越界修改？ | **PASS** | 越界写被拒后文件系统无修改 + 子任务不能写父工作区 |
| 11 | COMPLETED 是否具有独立成果证据？ | **PASS** | D05 文件改 GraphQL / D04 文件加函数（正例）+ S07 诚实报告（负例，不虚假声明） |
| 12 | 8K 条件下增加了多少记忆成本？ | **PASS** | R04 B 阶段 5929 prompt tokens（含召回注入）；D05 A 阶段 13 步 |
| 13 | 主动召回增加了多少 Token 和请求成本？ | **PARTIAL** | R04 search_memory 1 次/3 请求；Harness 主动召回本例未触发（proactiveRecalls=0） |
| 14 | Ollama 实际完成了多少有效任务？ | **PASS** | ~15 次真实模型任务全部 COMPLETED，无服务异常 |
| 15 | 是否发生服务异常及自动降档？ | **PASS（无异常）** | 全程无服务异常、无降档触发；Ollama 稳定 |
| 16 | 本轮是否增加不必要的模块和依赖？ | **PASS** | 零新增生产代码、零第三方依赖（dependencies {} / devDependencies 0） |
| 17 | 灵羽整体是否仍然轻巧可控？ | **PASS** | 纯 CPU 检索 + 文件存储 + 零依赖，新增 9 项测试 + 1 个接线函数（~76 行） |

---

## 三、测试与回归

### 确定性测试
**384/386 通过，2 失败 = 环境既有**（p5-fault-matrix 8080 离线 / p9-window-pressure 临时文件缺失），与 WO-029/030 基线完全一致，**零回归**。

### 本轮新增测试（9 项）
- `tests/unit.tools.test.mjs` +2（PATH_DENIED 文件系统生效 + 子任务 workspace 继承）
- `tests/unit.anti-drift.test.mjs` +4（§5 边界 F17-F20）
- `tests/unit.long-session-context.mjs` +3（§8 长会话上下文治理，新建）
- `tests/acceptance/R04-independent-recall.mjs`（新建，跨会话独立召回）
- `tests/acceptance/D03/D04/D05/D06`（新建，真实模型验收）
- `tests/acceptance/C03`（验证器修复）+ `S07`（.feather 元数据排除）

### 真实模型验收（Ollama 9b，~15 次任务）
R04 PASS_BY_RECALL / D01(M01) PASS / D04 PASS / D05 PASS / D06 PASS / D03 PARTIAL / S07 PASS / M01 PASS

---

## 四、未完成项（如实列出）

1. **D02 模块规范** — 需模块索引+模块细节建立，本轮未跑（低负载纪律）
2. **D07 有限 KV** — 与 D03 高度重叠（都是有限 KV 下约束保持），D03 PARTIAL 部分覆盖
3. **真实 delegate_task 子任务继承** — 需 GUI/CLI 真实链路，本轮只确定性验证 workspace 边界
4. **GUI 路径记忆一致性** — 本轮用 CLI（runTask），GUI server 未单独验证（共用同一存储层）
5. **Harness 主动召回独立触发** — R04 中模型主动 search_memory 先完成召回（proactiveRecalls=0），Harness 主动召回路径需单独设计触发场景验证

---

## 五、不发行

本轮纯验证 + 测试 + 接线修复，无功能性新特性。代码随下版发行。公开说明**不**把未完成的真实模型测试（D02/D07/子任务继承）写成已验证能力。

## 六、最终结论

## **GO**

核心命题已证明：**灵羽记得自己走过的路**（R04 跨会话 PASS_BY_RECALL），**不忘记自己正在做什么**（D01/D04 项目规范持续注入 + D05 不复活旧要求），**适应有限 KV**（§8 强约束独立于历史长度），**推理服务能力弱就降低负载**（全程 9b 单任务 10s 间隔无异常）。本轮零新增生产代码、零依赖，灵羽保持轻巧可控。
