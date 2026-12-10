# 北境灵羽 WO-050 — P0 现有能力与架构全面审计（只读）

**日期**：2026-12-11
**定位**：P0 只读审计。不修改生产代码、不新建模块。先审计现有能力，禁止重复建设。
**基线**：HEAD=97cfc84（v0.8.2 发布态），生产代码零未提交改动。

> 本审计对 10 大模块逐项区分五类状态：
> ① 已实现且运行正常 ② 已实现但行为不完整 ③ 已实现但未接入执行链 ④ 已接入但缺有效测试 ⑤ 确实不存在。
> 每项问题必须对应真实证据（文件/行号/既有报告），不得为完成工作令人为制造问题。

---

## 一、现有能力矩阵（10 模块 × 五状态）

| 模块 | 主文件 | 状态 | 证据（行号/报告） |
|---|---|---|---|
| **AgentLoop** | core/loop.mjs | ① 已实现且运行正常 | runTask/resumeTask(L1561/1597)；步数预算+动态扩展 planReadBudget(L310)；无进展负信号 resultHash/hasRepeatSignature(L219/278)；正信号 detectWorkProgress(L241)；AB 循环 detectABLoop(L334) |
| **Context** | core/context.mjs | ① 已实现且运行正常 | 分层 L0-L4；L1 目标/约束永不裁剪；工作集三级淘汰 planWorkingSet(L63)+价值优先 planValueTrim+budget 恒等式；语义压缩兜底；换出清单按窗口比例(L577) |
| **Memory** | core/memory.mjs, project-memory.mjs | ① 已实现且运行正常 | 三级项目记忆(AGENTS.md/INDEX.md/modules)；需求来源保护+supersedes 失效隔离+[已失效]标识(L209)；模型建议不升级为用户要求(L213)；跨会话历史召回 search_memory |
| **Task** | core/task.mjs, state.mjs | ① 已实现且运行正常 | delegate_task 子任务继承权限/工作空间/取消/预算(L100-111)；上下文隔离不继承父历史(L81)；有限深度(L56)；失败回灌(L152)；七态状态机+终态不可迁出+每次迁移落事件 |
| **Gateway** | models/gateway.mjs | ① 已实现且运行正常 | 流式调用+错误分类(完整错误码集 CORE_CONTRACTS §5)+有界重试；MODEL_INCOMPLETE_TOOL_CALL 不预执行 |
| **Model Health** | runtime/model-health.mjs | ① 已实现且运行正常 | 五态(CHECKING/AVAILABLE/DEGRADED/UNAVAILABLE/CONFIG_ERROR)；退避重连(L153-180)；区分配置错误 vs 服务不可用；空闲低频检查；成功复用零额外探测(L140) |
| **Load Control** | runtime/load-control.mjs | ① 已实现且运行正常 | 三档(NORMAL/CONSERVATIVE/LOW_LOAD)；快速降档无间隔(L370)+缓慢升档需连续成功+观察窗口(L340)；严重异常后端级共享冷却(L407)；经验持久化；区分服务级 vs 配置级异常(L439) |
| **Tools** | tools/fs.mjs, terminal.mjs, memory.mjs, document*.mjs | ① 已实现且运行正常 | fs 11 工具(read 分段 L543/write 字节确认 L561/edit 精确唯一 L576/search/read_tool_output 召回 L610/delete→trash)；execute_command 超时/取消杀进程树+如实 exitCode；http/git；文档创作底座(WO-040) |
| **Session** | storage/session.mjs | ① 已实现且运行正常 | 事件单一真相(events.jsonl 派生消息/任务)；resume 从事件重建(L104-130)；检查点派生；标题缓存按 mtime+size 失效 |
| **GUI** | gui/server.mjs | ① 已实现且运行正常 | cancel 真实中止(L657)；pause 在 step 边界进 PAUSED(L674)；resume 从事件日志恢复 PAUSED(L860)；status 快照(L383)+model-status(L616)+usage 展示(L847)；注入指令 |

**矩阵结论**：10 大模块**全部处于①"已实现且运行正常"**，无⑤"确实不存在"、无③"已实现未接入执行链"的结构性缺口。执行链完整：CLI/GUI → runTask(drive) → context 构建 → gateway 调用 → tools 执行 → session 落盘 → memory 写回。

---

## 二、真实问题清单（按优先级，均带证据）

### P1 约束系统（最高优先级）

| # | 问题 | 证据 | 性质 |
|---|---|---|---|
| P1-1 | **约束保护机制已实现但缺"连续 30 关联任务+中途改需求"的端到端回归证据** | context L1 保护+project-memory supersedes 已实现(FEATURES §2/§5)；WO-039 D03 约束保持在 8K 下 PARTIAL（未触发 eviction）；现有测试多为单任务/小批量 | ④ 已接入但缺有效测试（长程约束保持） |
| P1-2 | **子任务约束继承依赖模型显式传 constraints 参数，无父约束自动注入** | task.mjs L62 子任务只接收模型传入的 constraints/hint(L113-120)，父任务硬约束不自动进入子目标 → 模型若省略 constraints 则子任务失去父约束 | ② 已实现但行为不完整（约束继承靠模型自觉） |
| P1-3 | **暂停/模型切换后约束恢复依赖事件日志重建，未验证"废弃要求不复活"** | project-memory supersedes 失效隔离已实现(L230-243)；但 resume 路径(GUI L860 从事件重建 task)是否重新加载失效隔离后的项目记忆，缺专门回归 | ④ 已接入但缺有效测试（恢复后约束完整性） |

### P2 自主纠错与验证（第二优先级）

| # | 问题 | 证据 | 性质 |
|---|---|---|---|
| P2-1 | **纠错依赖模型读真实错误信息，harness 无"修改后必须复验"的强制门禁** | terminal 如实返回 exitCode+stderr；system prompt 提示"verify the real state"(loop L130)；但无确定性机制强制"写文件后读回/改代码后跑测试"，靠模型自觉 | ② 已实现但行为不完整（结果复验靠模型） |
| P2-2 | **WO-039 错误恢复 3/3 PASS，但缺"改 A 模块破坏 B 模块"的回归检测** | WO-039 P5 错误恢复 3/3(路径/测试/命令)；无"跨模块副作用破坏"的定向测试 | ④ 已接入但缺有效测试（跨模块破坏检测） |
| P2-3 | **"模型声称完成但实际未完成"靠状态机兜底，无独立完成度核验** | 状态机"模型说完成≠完成"(state.mjs L3)；但完成判定仍由模型产出 result 驱动，无文件级/测试级独立核验钩子 | ② 已实现但行为不完整 |

### P3 长期任务与持续运行

| # | 问题 | 证据 | 性质 |
|---|---|---|---|
| P3-1 | **L4 连续开发 6/8，步数预算(20)是硬瓶颈** | WO-039 关键发现 #6：YAML 解析器需 40+ 步，20 步限制致 T3/T8 失败；动态扩展 detectWorkProgress 已实现但阈值保守 | ② 已实现但行为不完整（预算扩展阈值偏保守） |
| P3-2 | **模型服务中断恢复 + 进程重启恢复缺端到端自动化** | model-health 退避重连+session resume 已实现；WO-039 llama.cpp/Strata BLOCKED、进程重启恢复无自动化场景 | ④ 已接入但缺有效测试（中断/重启恢复） |

### P4 开发工具链

| # | 问题 | 证据 | 性质 |
|---|---|---|---|
| P4-1 | **大型项目代码定位/引用链依赖 search_files 文本搜索，无符号级(定义/引用/调用链)索引** | fs search_files 是文本/正则搜索(L594)；无 LSP/符号索引 → 大型项目定位靠反复搜索 | ② 已实现但行为不完整（无符号索引） |
| P4-2 | **工具输出预算 planReadBudget 已优化，但"反复读同一文件"的去重无强制** | planReadBudget(L310)按剩余预算规划；无已读文件缓存/去重强制，模型可能重复读大文件 | ② 已实现但行为不完整 |

### P5 低精度模型基准（含 Q2/Q3 同等优化要求）

| # | 问题 | 证据 | 性质 |
|---|---|---|---|
| P5-1 | **Q2/Q3 量化精度无任何实测基准（与 Q4/Q5/Q8 同等优化缺口）** | 生产代码零处引用 Q2-Q8（模型无关设计）；基准仅 qwen3.5:9b/27b（Q4 档）；WO-039 4B/8B NOT_TESTED、llama.cpp/Strata BLOCKED；**Q2/Q3 无实测数据** | ④/⑤ 缺有效测试 + 量化档覆盖缺口 |
| P5-2 | **4B 量化模型工程能力仅有能力小表，缺 12 项 T01-T12 完整基准** | WO-039 4B 小模型 NOT_TESTED；README 有 4B 能力小表(6 项)但非 T01-T12 完整回归 | ④ 缺有效测试 |
| P5-3 | **12 项 T01-T12 基准无统一自动化编排** | 现有分散在 acceptance/p5-*/p9-*；无统一 runner 覆盖 T01-T12 + 资源(RSS/堆)采集 | ④ 缺有效测试 |

### P6 GUI 长期开发易用性

| # | 问题 | 证据 | 性质 |
|---|---|---|---|
| P6-1 | **GUI 呈现真实状态，但"剩余工作/已完成清单"结构化展示不足** | GUI 有 status/usage/model-status/stepBudget(L383/847)；"已完成哪些/还剩哪些"靠模型 result 文本，无结构化 todo 清单视图 | ② 已实现但行为不完整（进度结构化不足） |

---

## 三、架构依赖关系

```
CLI/GUI ──▶ runTask/resumeTask (core/loop drive)
              │
              ├─▶ buildContext (core/context)  ◀── 分层 L0-L4 / 工作集淘汰 / 换出清单
              │        └─▶ computeBudget (core/budget)
              ├─▶ loadProjectMemory (core/project-memory)  ◀── 三级记忆 / supersedes 失效
              ├─▶ gateway (models/gateway)  ──▶ ModelHealthMonitor + LoadController (runtime)
              │        └─ 错误码集 → 降档/重连/CONFIG_ERROR 分流
              ├─▶ registry.execute (tools/*)  ◀── fs/terminal/document/memory/http/git
              │        └─▶ delegate_task (core/task) → 子 runTask（同 drive，隔离上下文）
              ├─▶ storage/session (events.jsonl 单一真相)  ◀── resume 重建 / 检查点
              └─▶ recordTaskEnd (core/project-memory)  ◀── 任务后写回
```

**关键不变量（不可破坏）**：
1. 子任务**复用同一 drive**，绝不另写子 Agent 循环（task.mjs L122）。
2. 上下文 L1 目标/约束**永不裁剪**，裁剪必须确定性（CORE_CONTRACTS §4）。
3. 模型服务生命周期操作**一律拒绝**（LoadControl/ModelHealth 只观测不控制，policy.mjs 拦截）。
4. 事件是唯一真相，状态由 events.jsonl 派生（session.mjs）。
5. 工作区路径守卫 Fail-Closed（runtime/paths.mjs）。
6. 量化精度对 harness **透明**（代码零引用 Q2-Q8）——这是模型无关设计的正确形态，Q2/Q3 优化体现在**基准覆盖**而非代码改动。

---

## 四、优化优先级（P0 结论 → 最小修复计划输入）

**核心判断**：10 模块执行链完整、无结构性缺失。**本轮不是"建新模块"，而是"补确定性机制 + 补长程/低精度回归基准"。** 优先用确定性机制而非加长系统提示词（研发原则 3/6）。

| 优先级 | 工作项 | 对应问题 | 最小修复方向（待 P1 立项细化） | 是否改生产代码 |
|---|---|---|---|---|
| **P1** | 约束长程保持回归 + 子任务父约束自动注入 | P1-1/P1-2/P1-3 | ① 建 30 关联任务+中途改需求+重启恢复的端到端回归（确定性断言，不靠模型自称）；② 子任务目标自动附带父任务硬约束（从 L1 提取，不靠模型传参）；③ resume 后重校验失效隔离 | 是（小改：子约束注入）+ 测试 |
| **P2** | 确定性结果复验门禁 | P2-1/P2-2/P2-3 | ① write/edit 后强制读回校验（harness 注入）；② 改代码后自动跑定向测试钩子；③ 完成判定加文件级/测试级独立核验 | 是（小改：复验钩子）+ 测试 |
| **P3** | 长任务预算扩展 + 中断/重启恢复 | P3-1/P3-2 | ① 动态扩展阈值基于 detectWorkProgress 正信号放宽（非无限扩）；② 模型服务中断/进程重启恢复自动化场景 | 是（小改：阈值）+ 测试 |
| **P4** | 代码定位效率（符号/已读去重） | P4-1/P4-2 | ① 轻量符号索引（函数/类定义+引用，确定性 grep 增强，非 LSP）；② 已读文件去重提示 | 是（小改）+ 测试 |
| **P5** | **低精度模型 12 项基准 + Q2/Q3 同等优化** | P5-1/P5-2/P5-3 | 建 T01-T12 统一 runner；**Q2/Q3 与 Q4/Q5/Q8 同等纳入基准**（记录真实模型/量化/后端/硬件/有效上下文）；区分模型能力 vs harness 缺陷 | 否（纯基准/测试，不改生产代码） |
| **P6** | GUI 进度结构化 | P6-1 | 从事件日志派生"已完成/剩余"结构化清单（不造假百分比） | 是（小改）+ 测试 |

**Q2/Q3 同等优化说明（总工补充要求）**：
- harness 本身模型无关、代码不感知量化档（正确设计，**不改代码**）。
- Q2/Q3"同等优化"落实为：**P5 基准必须把 Q2/Q3 量化模型纳入 T01-T12 回归**，与 Q4/Q5/Q8 同口径，记录真实量化精度/后端/硬件/有效上下文。
- 若 Q2/Q3 实测暴露 harness 在极低精度下的确定性缺陷（如无进展检测误判、约束提取失败），再针对该缺陷做最小修复——**以实测证据驱动，不预设**。

---

## 五、P0 交付结论

1. **能力矩阵**：10 模块全部①"已实现且运行正常"，执行链完整，无结构性缺失。
2. **真实问题**：16 项（P1×3 / P2×3 / P3×2 / P4×2 / P5×3 / P6×1 / 含 Q2/Q3 覆盖缺口），全部带证据，无人工制造。
3. **架构依赖**：单一 drive + 分层上下文 + 事件单一真相 + 服务只观测不控制，六条不变量明确。
4. **优化优先级**：P1 约束 > P2 纠错 > P3 长任务 > P4 工具 > P5 低精度基准(含 Q2/Q3) > P6 GUI；**优先确定性机制，优先补基准，不新建模块**。

**下一步**：按 P1 → P2 顺序立项最小修复（每项对应真实问题 + 复现证据 + 定向测试），P5 低精度基准（含 Q2/Q3 同等纳入）可在基准环境就绪后并行。**全量回归集中在 P7 最终验收**；P0 不推送 GitHub、不改生产代码。

> 本审计为只读。WO-050 后续每个修复批次遵循：编码前置断言（影响哪些 FEATURES.md 模块）→ 最小修改 → 定向回归 → FEATURES.md 后置写回。
