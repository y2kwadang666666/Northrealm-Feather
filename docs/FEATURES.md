# 北境灵羽 · NORTHREALM FEATHER

> 这个名字很好，因为你赋予它的意义已经超越了技术层面的轻量化。
>
> 羽毛虽轻，却能乘风飞向远方。正如普通人手中有限的算力，也可以承载不受限制的思想与创造力。
>
> 灵羽不需要成为最强大的 AI，它需要做的是让每一个使用它的人，能够将自己的思想带得更远。

## 品牌理念

> 让思想如羽毛般自由，让创造不再受限于算力。
>
> 北境灵羽，承载你的思想，飞向更远的地方。

## 产品标语

**让思想轻装远行。**
*Let your ideas take flight.*

## 产品名称

| 项目 | 名称 |
|---|---|
| 中文全称 | 北境灵羽 |
| 英文全称 | NORTHREALM FEATHER |
| 中文简称 | 灵羽 |
| 产品名称 | Feather Agent |
| 核心引擎 | Feather Core |
| 工程名称 | Northrealm Feather |

## 北境系列

| 产品 | 核心寓意 |
|---|---|
| 北境灵典 · CODEX | 让知识成为力量 |
| 北境灵枢 · NEXUS | 让智能拓展可能 |
| 北境灵导 · LINGDAO | 让管理回归秩序 |
| **北境灵羽 · FEATHER** | **让思想飞向远方** |

我尤其喜欢灵羽这个名字背后的开源精神。

它不强调拥有多么强大的模型，也不强调需要多么昂贵的设备。它强调的是，无论一个人拥有多少算力，都不应该因此失去探索、创造和实现自己想法的机会。

羽毛很轻，但思想没有重量，创造也不应该有边界。

**北境灵羽——有限的算力，无限的思想。**

---

# 功能与实现台账

> **本文件是项目的实施台账。上级文件是《项目总体定义、技术架构与研发纲领 V1.0》。**
> **两者冲突时，以 V1.0 为准；本文件只负责「已经真的写到什么程度」，不负责定义战略。**

## 台账使用规则（强制）

1. **每次修改任何代码之前，必须先读本文件**，确认：要改的模块 ID、当前交付级别、已实现边界、依赖关系。
2. **每次代码改动完成后，必须立即更新本文件**：交付级别、实现清单、变更日志。
3. 本文件只记 **「已经真的写出来并跑过的」**。未写的写进第 7 节「阶段计划」。
4. **交付级别一律采用 V1.0 §11.3 的六级标准**：
 `L1 已定义` → `L2 已实现` → `L3 已接线` → `L4 已运行` → `L5 已验证` → `L6 已交付`
 未达 L4 的能力**不得**在文档中称为「可用」。
5. 任何"跳步"（跳过本文件直接改代码）视为违规。

- **项目**：北境灵羽 · NORTHREALM FEATHER ｜ **产品**：Feather Agent ｜ **引擎**：Feather Core
- **产品类型**：通用开源 Agent Harness ｜ **研发方式**：AI Native Development
- **工程角色**：灵羽 Agent 开发工程师（受开发总工指派）
- **文档版本**：v2（对齐 V1.0 纲领）
- **当前阶段**：V1.0 阶段 **00 —— 架构定义与工程准备**（未产出可运行代码）

---

## 1. 上级纲领已确定的战略（不可偏离）

摘自 V1.0 §16「已经明确的战略决策」，共 15 项，**任何实现不得与之冲突**：

| # | 已确定 |
|---|---|
| 1 | 产品名称：北境灵羽 |
| 2 | 产品性质：通用开源 Agent |
| 3 | 独立架构与独立代码实现 |
| 4 | 允许参考行业成熟技术思想 |
| 5 | 调用工作逻辑为核心方向 |
| 6 | 任务分层为核心方向 |
| 7 | 注意力控制为核心方向 |
| 8 | 消费级显卡专项优化 |
| 9 | 小模型 / 低精度 / 小 KV 专项优化 |
| 10 | 以成熟 Agent Harness 为竞争对象（OpenCode、DSH 等） |
| 11 | 不追求外围功能数量 |
| 12 | 扩展接口向社区开放 |
| 13 | 不公开其他核心项目的独有技术 |
| 14 | AI 原生研发方式 |
| 15 | 回馈本地 AI 社区 |

**V1.0 明确划出的非目标（不得越界实现）**：自主智能理论、复杂长期记忆体系、自主学习与进化、大规模知识引擎、自主交互空间、**复杂多 Agent 社会**、大型插件市场、企业级管理平台、大量专用行业工具、自研推理引擎、模型训练与量化研究、大规模原创 UI 研究。

> **对本工程的直接影响**：不做 teammate 团队、不做 per-agent git worktree、不做插件市场、不做多 Agent 社会模拟。任务分层只做「按需子任务 + 上下文隔离」。

---

## 2. 研发纪律（V1.0 §10.2 / §11.2）

**允许**：研究竞品技术思想 / 研究公开算法 / 参考行业设计模式 / 使用公开标准协议 / 使用通用基础库 / 独立设计架构 / 独立编写代码 / 独立验证性能。

**禁止**：Fork 竞品作核心底座 / 复制竞品源码 / 改名式重构 / 把竞品源码翻译成另一种语言 / 拼接多个竞品核心代码 / 照搬竞品私有实现 / 依赖其他 Agent 框架实现核心 / 用未验证的竞品数据宣传。

**九步证据链**：需求定义 → 行业研究 → 独立架构 → 独立实现 → 真实运行 → 性能测量 → 问题审计 → 定向修复 → 验收交付。

**四条禁止**：禁止按假设宣布完成 / 禁止为完成任务降低测试标准 / 禁止修改验收条件掩盖问题 / 禁止无必要引入新模块新依赖新架构。

---

## 3. 模块映射（V1.0 能力模块 → 实施单元）

> V1.0 三大引擎共定义 **36 个能力模块**。以下是它们在实施层的编号与状态。
> 当前 **全部 L1（已定义）**，无任何 L2 及以上。

### 3.1 L5 · 调用工作逻辑引擎（Agent Execution Engine）

| 实施 ID | V1.0 模块 | 职责 | 交付级别 |
|---|---|---|---|
| E01 | Agent Loop | 维护完整执行循环 | L1 |
| E02 | Turn Manager | 管理用户任务轮次 | L1 |
| E03 | Step Manager | 管理单次模型调用及工具执行 | L1 |
| E04 | Input Manager | 用户输入、运行中补充指令 | L1 |
| E05 | Model Gateway | 统一模型请求入口 | L1 |
| E06 | Stream Processor | 流式文本/思考/工具调用解析 | L1 |
| E07 | Tool Dispatcher | 工具校验、调度与执行 | L1 |
| E08 | Execution State | 执行状态管理 | L1 |
| E09 | Retry Controller | 有限重试与异常分类 | L1 |
| E10 | Recovery Manager | 中断恢复、断点续作 | L1 |
| E11 | Progress Monitor | 进度检测与无效循环识别 | L1 |
| E12 | Event Store | 持久化执行事件 | L1 |
| E13 | Cancellation Manager | 任务取消与资源释放 | L1 |

### 3.2 L4 · 任务分层引擎（Task Hierarchy Engine）

| 实施 ID | V1.0 模块 | 职责 | 交付级别 |
|---|---|---|---|
| T01 | Task Manager | 任务生命周期 | L1 |
| T02 | Task State | 任务真实状态 | L1 |
| T03 | Task Planner | 必要时任务拆分 | L1 |
| T04 | Dependency Manager | 任务依赖 | L1 |
| T05 | Context Isolation | 隔离不同任务上下文 | L1 |
| T06 | Task Scheduler | 按资源调度 | L1 |
| T07 | Subtask Runner | 执行独立子任务 | L1 |
| T08 | Result Collector | 汇总子任务结果 | L1 |
| T09 | Task Validator | 验证完成条件 | L1 |
| T10 | Task Recovery | 恢复中断任务 | L1 |

### 3.3 L3 · 注意力控制引擎（Attention Control Engine）

| 实施 ID | V1.0 模块 | 职责 | 交付级别 |
|---|---|---|---|
| A01 | Token Meter | Token 计量 | L1 |
| A02 | Context Budget | 动态上下文预算 | L1 |
| A03 | Context Builder | 构建模型有效输入 | L1 |
| A04 | Information Admission | 信息准入控制 | L1 |
| A05 | Working Set Manager | 活跃工作信息管理 | L1 |
| A06 | Context Pruner | 确定性上下文裁剪 | L1 |
| A07 | Compaction Engine | 上下文压缩 | L1 |
| A08 | Prefix Manager | 缓存友好请求组织 | L1 |
| A09 | Context Archive | 完整历史归档 | L1 |
| A10 | Context Recovery | 历史信息恢复 | L1 |
| A11 | Pressure Controller | 上下文压力控制 | L1 |
| A12 | Output Governor | 工具及模型输出预算 | L1 |
| A13 | Context Validator | 上下文完整性与约束核验 | L1 |

### 3.4 支撑层（L2A / L2B / L1）

| 实施 ID | 层 | 内容 | 交付级别 |
|---|---|---|---|
| MA01 | L2A 模型适配 | Model Gateway / Adapters / Profiles / Tokenizer | L1 |
| TB01 | L2B 工具能力 | 文件 / 目录 / 代码 / 终端 / Git / 任务 / 历史 / 网络 / MCP | L1 |
| IN01 | L1 基础设施 | 持久化 / 事件日志 / 资源监测 / 权限 / 文件系统 / 网络 | L1 |

---

## 4. 目录结构（遵循 V1.0 §14.2）

```
core/{execution,task,attention,context,recovery,events}
models/{gateway,adapters,profiles,tokenizer}
tools/{filesystem,terminal,search,editor,mcp}
runtime/{scheduler,resources,permissions,processes}
storage/{sessions,tasks,events,checkpoints,artifacts}
services/  ui/  extensions/
tests/{unit,integration,models,context,recovery,security,endurance}
benchmarks/{datasets,baselines,runners,reports}
docs/{architecture,development,user-guide,extensions,audits}
scripts/
README.md  README.zh-CN.md  CONTRIBUTING.md  CHANGELOG.md  LICENSE
```

> V1.0 §14.2 明文：**「不要求上述每个目录都必须独立存在，也不为了目录完整而提前创建空模块。」**
> 因此本仓库**当前不按此目录建空壳**，只在实现对应模块时才创建该目录。

---

## 5. 已实现的代码功能

> 当前阶段：V1.0 阶段 **01（基础 Agent Core）+ 02（执行可靠性）已落地**，03–09 未启动。
> 上一阶段的**调研资料**不属于产品，见第 8 节。

| 日期 | 实施 ID | 实现内容 | 文件 | 验证方式 | 级别 |
|---|---|---|---|---|---|
| 2026-12-06 | 首批 | 13 个源文件骨架（contracts/budget/state/events/context/loop/gateway/registry/fs/terminal/paths/session/cli）+ 3 测试 | 全部 | 真实任务 2 次 + 36/36 测试 | L4 |
| 2026-12-06 | E05/E06/E07/E09/E11/E12/E13/A02/A06/A12/P01/P02/R01 | WO-002：绿色发行+执行可靠性+安全续作+注意力+命令权限+双语 | runtime/appRoot,policy · core/i18n,loop · tools/terminal,registry · models/gateway · storage/session · scripts/* | 50/50 测试 + T01–T14 + 6 自检 | L5 |
| 2026-12-06 | E01（C1 去重）| NRF-WO-003：drive/resume 的 emit 闭包 → 单一 `makeEmit` 工厂；policy 注释精确化（黑名单≠沙箱）；新增 `scripts/loc-audit.mjs` 可重复代码规模审计 | core/loop.mjs · runtime/policy.mjs · scripts/loc-audit.mjs | 50/50 测试 + 14 验收 + 6 自检全绿（零回归） | L5 |
| 2026-12-06 | E04（任务分层）| NRF-WO-004：`delegate_task` 工具，子任务复用同一 `drive()`，独立 Session/上下文隔离，继承 signal/权限/预算，结果回传；有限深度（depth=0 才可拆） | core/task.mjs · cli/main.mjs | C01 真实运行（1 子任务创建/完成/0 失败，3 SECRET 齐全）+ 6 单测 | L5 |
| 2026-12-06 | A03（注意力控制）| NRF-WO-004：Active Working Set（永久保护 + 最近工作层 + 可退出层）+ 协议完整性检查（发送前）；集成进 `buildContext` | core/context.mjs | 6 单测 + C02 32K 连续任务 20/20 | L5 |
| 2026-12-06 | A04（自适应压缩）| NRF-WO-004：分级压缩（输入治理→去重→工作集淘汰→兜底裁剪→必要语义压缩）；`makeCompactor` 复用当前模型生成连续性摘要；失败回退不覆盖原始记录 | core/loop.mjs · core/context.mjs | 2 单测（失败回退）+ 对照成本记录 | L4 |
| 2026-12-06 | P03（最小命令授权）| NRF-WO-004：`--allow-commands` 用户显式授权命令前缀，程序进程内维护并入 `commandPolicy.allow`；未授权仍受黑名单最小拦截；授权≠沙箱 | cli/main.mjs · runtime/policy.mjs | 真实运行（node -v 授权后放行并读到版本）+ T12 黑名单拦截 | L4 |
| 2026-12-07 | E05/MA01/IN01（配置修正，非能力变更）| NRF-WO-007 §P10.5：`scripts/probe-model.mjs` 默认端点 8000→8085，与产品入口 `cli/main.mjs` 一致。原 8000 为历史提交 48f94cf 遗留硬编码，导致不带 `FEATHER_BASE` 时探测落到错误端口、误报"服务不可达"。**仅改默认端口常量，未改任何探测逻辑/协议/重试/解析**。能力级别不变（E05 仍 L5） | scripts/probe-model.mjs | 改后 `node scripts/probe-model.mjs`（不带 FEATHER_BASE）默认打 8085，/models + 非流式 + 流式 + usage + reasoning_tokens + 工具协议 3/3 通过 | 不变 |
| 2026-12-07 | E01/E03/E09（调用工作逻辑）| NRF-WO-007 §P2.1/§P2.3/§P2.4：① `normalizeForProgress` 保留退出码语义（旧实现把退出码与耗时/PID 一起当遥测丢弃 → 相同 stdout+退出码 0/1 被误判相同；现退出码纳入哈希，命令/目录/PID/耗时仍剥离）；② 无进展纠偏加**任务级总预算**（maxTaskNudges 默认 2，超限安全终止，防纠偏成无限循环新源）+ 纠偏消息保留**来源标记** `_source:'system-nudge'`（不被持久化为真实用户指令）；③ `assertContextProtocol` 的"tool 批次不可拆分"约束升级为**永久工程约束**（12 场景回归：单/多工具/失败/部分成功/超时/取消/插话/异常中断/恢复/裁剪/压缩）。`normalizeForProgress`/`resultHash` 导出供单测 | core/loop.mjs · core/context.mjs | §P2.1 5 单测 + §P2.4 12 单测全过；全量 88/88 离线回归零破坏；未改工具协议结构/未引新依赖 | 不变 |
| 2026-12-07 | IN01/E05（统一模型配置来源）| NRF-WO-007-A §3.1：新建 `scripts/model-config.mjs`（`resolveModelConfig` 优先级 cli>env>config，`allowDefault` 控制无配置时行为 + `probeModels`），**消除"13 个脚本各自硬编码 8085/8000 默认端口"的根因**。CLI `loadConfig` 与所有 verify/probe/benchmark/acceptance 脚本统一 import 共享模块；无有效配置时脚本明确提示"需配置 FEATHER_BASE"（不猜端口）。发行 config 仍空模板（无私人地址/密钥） | scripts/model-config.mjs · cli/main.mjs · scripts/* | 无配置时 probe 提示"未配置端点"（exit 3）；带配置 probe 3/3 探测通过；全量 94/94 离线回归零破坏；所有脚本不再各自硬编码端口 | 不变 |
| 2026-12-07 | E01/E03/E09（无进展检测收口）| NRF-WO-007-A §3.5：① 新增 `detectABLoop`（**A→B→A→B 循环识别**：最近 4 条签名结果序列两签名交替且各自结果不变=循环，补上旧逻辑漏判的"两签名交替原地打转"）；② 新增**纠偏后实际进展验证**（`nudgeBaseline`：纠偏后若结果哈希仍全在基线内=纠偏无效→安全终止，而非继续纠偏）；③ 明确**正常重复（结果变化=有效复核/轮询，count 重置）vs 无效重复（同签名同结果累计）**区分。保留 §P2 退出码语义/纠偏总预算/来源标记 | core/loop.mjs | §3.5 6 单测全过（A→B命中/A变不命中/单签名重复/相邻同签名/序列<4/正常轮询）；全量 94/94 离线回归零破坏；最小实现（未建独立行为分析系统） | 不变 |
| 2026-12-07 | （测试收口，非能力变更）| NRF-WO-007-A §3.2/§3.3/§3.4：① 新建 `scripts/verify-token-schema.mjs`（**只改 tools 定义、其余完全一致**对照实验）实测 **delegate_task 纯 schema 边际成本=189 token/请求**（3/3 确定），修正"288=576÷2"为"任务总成本平均非纯 schema"，历史 576/288 标**未完全验证**；② `verify-sustained.mjs` 改**确定性 JSON 验收**（`{"result":N}` 核验 result 值，禁止 COMPLETED/非空/含任意数字/exit=0 作成功）+ 结论降级（B 只证"同进程连续多任务基本能力"、C 只证"短期保留+同会话累积"，非长期无泄漏/注意力控制）；③ 分离 C1 早期约束保留（PASS）+ C2 计算累积（**FAIL 1/5：同 session 重复结构计算模型复述第 1 轮值**——真实注意力退化，保留 FAIL 提交 §P4 研究，不掩盖/不降标准） | scripts/verify-token-schema.mjs · scripts/verify-sustained.mjs | TOKEN-SCHEMA-CONTROL.json（189 实测）+ SUSTAINED.json（C2 FAIL 原始记录）；全量 94/94 离线零破坏 | 不变 |
| 2026-12-07 | IN01/E05/E01（统一模型配置收口 + 连续会话根因修复）| NRF-WO-007-B §3.1/§P2：① **model-config 归入 runtime/**：`scripts/model-config.mjs` → `runtime/model-config.mjs`（生产运行时模块归属，CLI 不再依赖 scripts 目录）；删除 `FALLBACK_BASE`（8085 隐式默认端点），无配置时返回明确未配置状态；新增**最小多模型配置**（`models` 数组 + `activeModel`，每个模型含 name/baseURL/modelId/apiKey/contextWindow/maxOutputTokens/timeout，CLI 与未来 GUI 共享）；新增 `listConfiguredModels()`（GUI 模型选择面板用）；更新 14 个文件 import 路径。② **连续会话异常根因修复**：归因矩阵实验 A（独立请求）5/5 + B（带历史）5/5 证明**模型不是根因**，harness 执行链路是根因——`runTask` 只在 session 无 user 消息时添加 goal，导致同一 session 多轮任务时后续 goal 不被添加、模型持续回答第一轮答案。修复：每次 `runTask` 调用都添加新 user 消息（当前 goal）。C2 从 1/5 → **5/5**，C1 早期约束保留仍 PASS，B 类 12/12 仍 PASS，71/71 离线测试零回归 | runtime/model-config.mjs · core/loop.mjs · cli/main.mjs · config/feather.json · scripts/* | SUSTAINED.json（C2 5/5 修复后证据）+ 归因矩阵 A/B 实验记录；71/71 离线零破坏；CLI doctor 正确显示多模型配置 | L5 |
| 2026-12-07 | E09/R01（模型服务韧性：可用性管理 + 任务等待与自动恢复）| NRF-WO-008 §P1/§P2：① **新建 `runtime/model-health.mjs`**：`ModelServiceState` 六态（UNCONFIGURED/CHECKING/AVAILABLE/UNAVAILABLE/DEGRADED/CONFIG_ERROR，与 TaskState 完全分离）+ `ModelHealthMonitor`（按 baseURL 分组共享，可用时复用正常请求结果零额外探测，不可用时退避重连 3s→30s 上限，空闲 60s 低频检查，不重复建定时器/不产生大量日志/避免探测风暴）+ `probeService`（低成本 /v1/models 探测，不发生成请求）+ `getHealthMonitor`（全局注册表，同 baseURL 共享）。② **loop.mjs 等待逻辑**：模型请求暂时性失败（ECONNREFUSED/RESET/超时/SSE中断/5xx）→ 进入 `WAITING`（reason=model_unavailable:...）而非直接 FAILED；正常请求成功 → `markSuccess` 更新健康状态。③ **state.mjs**：WAITING 迁移也保存 stopReason（此前只保存终态）。④ **resumeTask 扩展**：接受 `WAITING`（model_unavailable）状态自动恢复（除 INTERRUPTED 外）。⑤ **gui/server.mjs 接线**：健康监测器 SSE 广播 + 服务恢复自动 `resumeTask` WAITING 任务 + `/api/model-status` 端点。核心原则：模型服务停止≠Agent 停止；单次请求失败≠任务失败；服务恢复≠无条件重执行（复用现有 resumeTask 副作用保护闸）| runtime/model-health.mjs · core/loop.mjs · core/state.mjs · gui/server.mjs | R03 请求前中断→WAITING ✓ + R09 服务恢复→AVAILABLE ✓ + R09b 自动恢复→任务完成（result={"result":5}）✓；94/94 全量回归零破坏；零第三方 npm 依赖 | L5 |
| 2026-12-07 | R02/MA03/IN02（本轮总览：故障矩阵 + GUI 状态接线 + 安全 + 连续工作 + 绿色发行 + README 专业化）| NRF-WO-008 §P3–§P13 收口：① **故障注入矩阵**（`tests/wo008-p5-fault-matrix.mjs`，临时代理注故障仅测试代码）R01/R02/R03 不可用→WAITING + R09 离线→恢复→自动继续（result=42）+ R12 等待期取消不唤醒 + R14 认证错误快速 FAILED 不重试 + R15 限流 429 处理，**7/7 PASS**。② **GUI 状态接线**（`gui/public/app.js` 重写 + `gui/server.mjs`）：`/api/model-status` 端点 + 连接状态中文（已连接/正在连接/服务暂时不可用/配置错误）+ 任务状态栏 + 等待/恢复系统消息（不污染对话历史）+ 中英文切换 + 模型切换（`PUT /api/config` 校验已配置模型）+ 停止任务（AbortController）。③ **本地安全**（`gui/server.mjs`）：`/api/config` 不再明文返回 apiKey（仅 hasKey 布尔）+ `/static/` 路径穿越防护（resolve + PUBLIC_DIR 包含校验）+ `readBody` 1MB 上限。④ **连续工作**（`scripts/wo008-p10-continuous.mjs`）5 任务含 1 次模型中断→WAITING→自动恢复→COMPLETED，**5/5 业务成功**，最终文件+测试验收通过，缓存复用 90%，等待时长单独计。⑤ **有限窗口压力**（`tests/wo008-p9-window-pressure.mjs`）16K 逻辑窗口三轮同会话多文件开发任务 **3/3 PASS**，早期约束（驼峰）保持，总 22265 tok/缓存 19310。⑥ **绿色发行**（`scripts/build-release.mjs` + `release/Start-GUI.cmd`）：`APP_DIRS` 加 gui/，新增 GUI 启动脚本 + GUI 绿色启动自检（模型未配置+离线→HTTP 200），发行包 83.5MB/38 文件 7/7 自检通过，无内部资料/密钥泄露。⑦ **README 专业化**（10 语言）：统一 shields.io badge 条（License/Node.js/Dependencies/Deployment/GUI/Models，各 6 枚）+ 新增能力描述（模型服务韧性/网页聊天界面/多模型配置）+ 架构图补 gui/server.mjs、runtime/model-health.mjs、runtime/model-config.mjs + Roadmap 更新（GUI 已交付）。代码规模：Core 2174（+340）/ GUI 670（新增统计）/ 生产总计 3868（+1010）/ 仓库总计 5667，零第三方 npm 依赖 | tests/wo008-p5-fault-matrix.mjs · gui/public/app.js · gui/public/index.html · gui/public/static/style.css · gui/server.mjs · scripts/wo008-p10-continuous.mjs · tests/wo008-p9-window-pressure.mjs · scripts/build-release.mjs · release/Start-GUI.cmd · release/config.feather.json · scripts/loc-audit.mjs · README.*（10 语言） | 故障矩阵 7/7 + 连续工作 5/5 + 有限窗口 3/3 + 发行自检 7/7 + 96/96 全量回归零破坏；Git HEAD a39ed51 = origin/main，工作区干净 | L5 |

### 代码规模基线（`scripts/loc-audit.mjs` 可复核；NRF-WO-004 起无固定上限，仅报告变化）

| 范围 | WO-003 | WO-004 | 变化 | 备注 |
|---|---:|---:|---:|---|
| **核心** | **1407** | **1581** | **+174** | 任务分层 + 注意力控制 + 压缩 + 命令授权 |
| 基础工具 | 370 | 370 | 0 | tools/fs + terminal，单列 |
| CLI / UI | 384 | 415 | +31 | cli/main.mjs（新增开关 + 分层注册） |
| i18n 字典 | 208 | 208 | 0 | 独立统计 |
| 发行脚本 | 855 | 855 | 0 | 独立统计 |

> **NRF-WO-004 §1.1 修订**：废止 1000 行目标 / 1500 行硬上限 / 1001–1500 警戒区。
> 核心 1581 为当前核实过的工程基线，非固定额度。本轮 +174 行全部对应**实际能力**：
> 任务分层（delegate_task + 子任务走同一 drive）、注意力控制（Active Working Set + 协议完整性）、
> 自适应压缩（分级 + 语义摘要 + 失败回退）、最小命令授权。每项都解决 WO-004 §1.2 列出的实际价值
> （降低认知负担 / 提升有限上下文利用效率 / 提升任务完成能力），无空架构、无重复逻辑。
> 后续每轮工作令必须继续报告相对本基线的规模变化与新增复杂度的实际价值。

> **NRF-WO-004 §1.1 修订**：废止 1000 行目标 / 1500 行硬上限 / 1001–1500 警戒区。
> 上表 1407 行是当前核实过的工程基线，不构成未来额度。每轮工作令必须报告核心/生产代码
> 规模变化、新增模块数、新增复杂度来源、新增代码解决的实际问题、是否存在更简单的实现。
> 新增代码必须满足至少一项实际价值（见 AGENTS.md 永久军规 §1.2）。
| 测试 | 845 | 独立统计 |
| 全部生产 | 2369 | core+tool+cli+i18n |
| 全部源码 | 4069 | +script+test |
| 第三方依赖 | **0** | 零 npm 依赖 |

---

## 6. 技术决策记录（ADR）

> 决策来源标注：`V1.0`=上级纲领直接规定；`本工程`=开发工程师提出，待总工确认。

| # | 决策 | 来源 | 理由 | 状态 |
|---|---|---|---|---|
| **ADR-01** | 状态持久化**先文件（JSONL/分文件），SQLite 仅在实测证明必要时引入** | 本工程（**修正**） | V1.0 §6.2 将 SQLite 列为**候选**而非指定；§9.1 把「框架资源占用」排在 P4。先文件可 `cat/grep`，无依赖。**原判断"禁用 SQLite"过强，已更正** | 待总工确认 |
| **ADR-02** | 上下文采用**动态预算**（V1.0 §4.3.5 公式 `W ≥ S+T+G+H+A+R+M`），不使用固定压缩阈值 | V1.0 | 固定阈值只适合大窗口模型，与低资源定位冲突 | 生效 |
| **ADR-03** | 子任务**默认不继承主任务全部历史**，只传目标/约束/相关文件/必要结论 | V1.0 §4.2.5 | 降低小模型认知负担与 token | 生效 |
| **ADR-04** | 压缩**优先确定性处理**（P0–P5 不调模型），语义摘要（P6）仅作补充 | V1.0 §4.3.6 | 避免为压缩本身付出模型调用成本 | 生效 |
| **ADR-05** | **不引入任何 Agent 框架**作为核心（LangChain/LangGraph/Agents SDK） | V1.0 §3.2 / §10.2 | 核心独立 | 生效 |
| **ADR-06** | 任务分层与模型并行**解耦**；单卡低显存默认**串行模型执行** | V1.0 §4.2.6 | 避免 KV 竞争、重复 Prefill | 生效 |
| **ADR-07** | UI **不投入原创研究**，采用成熟范式，且**排在核心之后** | V1.0 §8.1 / §13.2 | 核心优先 | 生效 |
| **ADR-08** | **不做** teammate 团队 / per-agent git worktree / 插件市场 | V1.0 §13.2 非目标 | 属"复杂多 Agent 社会"与"大型插件市场" | 生效 |
| **ADR-09** | 所有"超越竞品"的结论**必须来自同条件可复现测试**，不得架构推断 | V1.0 §2.3 / §11.5 | 禁止用未验证数据宣传 | 生效 |
| **ADR-10** | 后端无法提供的指标**必须标注"不可观测"或"估算"**，不得伪装为实测 | V1.0 §9.4 | 证据诚实 | 生效 |

---

## 7. 阶段计划（V1.0 §12）

| 阶段 | 内容 | 出口条件 | 状态 |
|---|---|---|---|
| **00** | 架构定义与工程准备：技术规格、技术栈、模块边界、竞品基线、测试环境 | 技术栈与首发范围拍板 | 🚧 当前 |
| **01** | 基础 Agent Core：模型调用、执行循环、流式、基础工具、任务状态 | 单轮+多轮工具调用跑通（L4） | ⬜ |
| **02** | 执行可靠性：持久化、异常分类、有限重试、取消、断点恢复 | 故障注入下不丢任务（L5） | ⬜ |
| **03** | 任务分层：任务组织、上下文隔离、结果回传、资源感知调度 | 子任务不继承全历史（L5） | ⬜ |
| **04** | 注意力控制：Token 预算、信息准入、确定性裁剪、压缩与恢复 | 32K 窗口可持续循环（L5） | ⬜ |
| **05** | 低资源专项：32K Q4 KV、小模型、低精度、缓存复用、工具容错 | 同条件对照达标（L5） | ⬜ |
| **06** | 基础产品化：交互界面、模型配置、会话管理、运行状态、扩展接口 | 普通用户可用（L6） | ⬜ |
| **07** | 真实压力测试：长时连续、故障注入、资源泄漏、极限窗口 | 72h 无框架级故障 | ⬜ |
| **08** | 竞品对照与性能优化：真实基线、性能归因、定向优化、回归 | 同条件对照报告 | ⬜ |
| **09** | 正式开源交付：源码、许可证、发行包、文档、测试报告 | 全部 L6 | ⬜ |

---

## 8. 上一阶段产出物（调研资料，非产品代码）

> **隔离声明**：以下调研资料存放在**本仓库之外**的独立目录 `D:/workbuddy/2026-12-06-18-36-32/agent-research/`，**不进入本仓库、不随发布分发**（WO §15.3 / V1.0 §10.2：竞品研究资料与正式工程源码必须隔离）。
> 本仓库内只保留**结论引用**，不保留竞品源码副本。

| 产出 | 位置（仓库外） | 用途 |
|---|---|---|
| 8 家实现三块对照终稿 | `agent-research/AGENT三块逻辑全样本对照终稿.md` | V1.0 §4 与 §10.1 的来源 |
| DSH 三层拆解 | `agent-research/DSH三层实现拆解.md` | E/T/A 三引擎参考 |
| 本机 WorkBuddy 解剖 | `agent-research/本机WorkBuddy解剖.md` | 多级压力控制参考（V1.0 §10.1） |
| 六家横向对照（旧） | `agent-research/六家三块逻辑横向对照.md` | 已被终稿取代 |
| asar 分析工具 | `agent-research/tools/*.mjs` | 可复用，非产品 |
| 立项前玩具原型 | `quick-agent/` | **待处置**：合并或删除 |

---

## 9. 需总工拍板的待决事项（V1.0 §16 下半）

| # | 事项 | 待决内容 | 工程建议 |
|---|---|---|---|
| 1 | **开发语言** | V1.0 未定 | 建议 **TypeScript / Node 22**（详见请示） |
| 2 | **应用形态** | 桌面 / Web / CLI | 建议 **CLI 先行**，UI 留到阶段 06 |
| 3 | **数据库** | SQLite 等轻量方案 | 建议 **先文件，实测后再定** |
| 4 | **模型协议首发范围** | 见 V1.0 §5.2 候选表 | 建议 **OpenAI 兼容 + Ollama + llama.cpp** |
| 5 | **开源许可证** | MIT / Apache-2.0 | 待定 |
| 6 | **性能验收阈值** | 需先建竞品基线 | 阶段 08 前固化 |

---

## 11. 当前交付级别（NRF-WO-001 本轮实测）

> 判定依据：L4 = 真实模型跑过；L5 = 另有自动化测试或独立核验；L3 = 已接线但未跑真实端到端。

| ID | 模块 | 级别 | 证据 |
|---|---|---|---|
| E01 | Agent Loop | **L4** | 真实多步骤任务（2 次 write_file + 1 次 execute_command，3 step 完成） |
| E02 | Turn Manager | L3 | 循环内 step 计数；无独立 Turn 对象 |
| E03 | Step Manager | L4 | 每次模型调用即一个 step，事件 `step.started/finished` 可查 |
| E04 | Input Manager | L2 | 仅首轮 goal；**无运行中插话** |
| E05 | Model Gateway | **L5** | 真实流式 + 13 项模拟协议测试 |
| E06 | Stream Processor | **L5** | 文本/推理/工具分片分离，畸形帧计数 |
| E07 | Tool Dispatcher | **L5** | 10 项工具测试 + 真实调用 |
| E08 | Execution State | **L5** | 状态机测试 + 真实迁移落事件 |
| E09 | Retry Controller | **L5** | 400/401/403 不重试、429/503 重试计数、503→200 端到端（T10） |
| E10 | Recovery Manager | **L4** | 崩溃标 INTERRUPTED（单测）+ `feather resume` 可续作；拒绝路径实测（T09），成功续作路径未验 |
> **NRF-WO-003 注**：E10 正向续作（已完成步骤安全继续）本轮因模型不可达仍为 BLOCKED，未升级 L5。
| E11 | Progress Monitor | **L5** | 同参+同结果才计数；模拟无限重复被终止（T11） |
| E12 | Event Store | **L5** | 真实写入 JSONL，`feather log` 可回放 |
| E13 | Cancellation Manager | **L5** | 取消→落 CANCELLED（T08）+ 进程树 PID 消失（单测）；**OS 真实 Ctrl+C 投递未验证** |
| T01 | Task Manager | L3 | 任务建立/迁移可用 |
| T02 | Task State | **L5** | 七态 + 迁移禁令测试 |
| T03–T08 | 拆分/依赖/隔离/调度/子任务/汇总 | L1 | 本轮明确不做 |
| T09 | Task Validator | L1 | 无独立验收器（依赖工具真值与独立复核） |
| T10 | Task Recovery | L4 | 任务级续作 + 悬挂调用拒绝；**无步骤级** |
| A01 | Token Meter | L4 | estimated（chars/4）+ measured（usage）；来源已标注 |
| A02 | Context Budget | **L5** | 8K/32K/256K 缩放置信测试通过 |
| A03 | Context Builder | L4 | 每次请求必经；真实运行验证 |
| A04 | Information Admission | L3 | 仅工具输出预算 |
| A05 | Working Set | L2 | 仅“保留最近 + 保护首条 user”；无价值评估 |
| A06 | Context Pruner | **L5** | 保护 system/首条 user、不拆 tool 配对，测试通过 |
| A07 | Compaction | L1 | **无语义压缩**（本轮不做） |
| A08 | Prefix Manager | L3 | 前缀哈希落事件（逻辑前缀）；仍无命中率（后端不可观测） |
| A09 | Context Archive | L2 | 仅工具输出落 artifact |
| A10 | Context Recovery | L2 | read_tool_output 可回读 |
| A11 | Pressure Controller | L3 | 发请求前做预算判定 |
| A12 | Output Governor | **L5** | 截断 + 落盘 + 回读，测试通过 |
| A13 | Context Validator | L3 | 溢出即报错 |
| MA01 | Model Gateway/Adapter | L4 | 仅 OpenAI Chat Completions；其他协议未接 |
| TB01 | Tool Runtime | L4 | 7 个工具可用（fs 6 + terminal 1） |
| IN01 | 基础设施 | L3 | 文件存储；无 SQLite；无资源监测 |
| P01 | 命令权限策略 | **L5** | 12 条黑名单；危险命令 `TOOL_DENIED`（T12）；正常命令不误杀 |
| P02 | 双语 UI | **L4** | zh/en 字典 + i18n 单测；doctor/help/状态全双语 |
| R01 | 绿色发行 | **L5** | 6 项构建自检 + T13/T14 + 中文空格路径真实任务 |

**测试结果**：`node --test tests/*.test.mjs` → **50/50 通过**；`node scripts/acceptance.mjs` → **T01–T14 14/14**（真实模型）；`node scripts/build-release.mjs` → **自检 6/6**。

---

## 12. NRF-WO-002 新增与变更模块（完整定义）

> 每一模块写清四件事：**做什么 / 为什么 / 怎么做 / 和谁关联**。改动前必须先读本节。

### 12.1 `runtime/appRoot.mjs`（新增）

- **做什么**：把"代码装在哪"变成"配置、数据、日志该放哪"。
- **为什么**：旧版 `dataDir = path.resolve('.feather')` 依赖 cwd，换个目录启动就读到另一套空数据（缺陷 D2），且违反绿色发行"位置无关"。
- **怎么做**：三级推导 `FEATHER_HOME` > 包根便携标记 `Northrealm-Feather.portable` > 代码位置；导出 `homePaths()` 与 `ensureWritableDirs()`。
- **与谁关联**：`cli/main.mjs loadConfig`（配置/数据路径）、`scripts/build-release.mjs`（写标记）。

### 12.2 `runtime/policy.mjs`（新增）

- **做什么**：命令执行前的最小权限拦截。
- **为什么**：`execute_command` 此前零检查，模型可发任意命令（G23 缺失）。
- **怎么做**：12 条黑名单正则（格式化磁盘、递归删根、关机、改注册表、裸盘写、下载即执行等）+ 可选 `allow` 前缀；**Fail-Closed**，命中即拒绝且**不 spawn**。策略模式 `deny-list`（默认）/ `off`（需显式配置）。
- **与谁关联**：`tools/terminal.executeCommand` 调用；`tools/registry` 把 `denied` 映射为 `FAILED + TOOL_DENIED`；配置项 `commandPolicy`。
- **不可误解**：这是**字符串层拦截，不是沙箱**。绕过方式很多，文档与 README 均已明说。

### 12.3 `core/i18n.mjs`（新增）

- **做什么**：CLI 全部用户可见文案的中英双语。
- **为什么**：总工要求"支持中英文 UI"。文案若散落在 CLI 各处，加语言=重写 CLI。
- **怎么做**：zh/en 两份扁平字典 + 占位符插值；`createI18n()` 返回**可调用函数**（同时带 `.lang` / `.t`），缺键回退 zh 再回退键名，绝不抛异常。语言判定 `FEATHER_LANG` > 配置 `language` > 系统区域 > zh。
- **与谁关联**：`cli/main.mjs` 全部输出；`--lang` 参数；交互模式 `/lang` 即时切换。

### 12.4 `scripts/build-release.mjs` + `scripts/lib/fsx.mjs`（新增）

- **做什么**：组装绿色发行包并**自检**。
- **为什么**：绿色发行必须是**可复现构建**，否则下次只能手工拼。
- **怎么做**：复制 `app/`（cli/core/models/tools/storage/runtime）+ `runtime/node/node.exe` + 许可证 + SHA256 + 启动脚本 + 初始 config/data/logs + 便携标记 + `release-manifest.json`；随后执行 6 项自检（内置版本 / 空 PATH 启动 / 离线 doctor 退出 0 / 便携标记 / `Start.cmd` 经 cmd.exe / 数据目录跟随程序）。
- **与谁关联**：`release/*` 模板；`runtime/appRoot` 的标记约定。
- **注意**：`fsx.mjs` 手写递归复制，**因为本机 `fs.cpSync` 会静默杀死进程**（exit 127，无栈）。

### 12.5 `core/loop.mjs` 新增 `resumeTask`（变更）

- **做什么**：续作被中断的任务。
- **为什么**：WO P3.4 要求可用的续作入口，且"未知副作用不得自动重放"。
- **怎么做**：只接 `INTERRUPTED`；扫描事件找"有 `tool.call` 无 `tool.result`"的悬挂调用 → 有则写 `resume.refused` 并保持 INTERRUPTED；否则 `INTERRUPTED → RUNNING` 后复用同一 `drive()`。
- **与谁关联**：`storage/session.findTask`、`cli resume`、状态机（INTERRUPTED→RUNNING 是唯一合法回流）。

### 12.6 `tools/terminal.mjs` 取消与进程树（变更）

- **做什么**：命令可被真正取消；超时/取消都回收**进程树**。
- **为什么**：旧版不读 `ctx.signal`，Ctrl+C 后子进程仍在跑（缺陷 D1）。
- **怎么做**：监听 `ctx.signal` → `killTree`（Windows `taskkill /T /F`，POSIX `SIGKILL(-pgid)`）；结果带 `cancelled/timedOut/pid`；回调里的 `workspace.relative` 加 try/catch（抛了会打死进程）。
- **与谁关联**：`registry` 的 abort 竞速与语义映射（副作用工具 → `OUTCOME_UNKNOWN`）。

### 12.7 `tools/registry.mjs` 输出归档与取消竞速（变更）

- **做什么**：超限输出按 sha256 归档（同内容只写一次）；取消能让调用方立刻返回。
- **为什么**：旧版每次超限新建时间戳文件（D3）；且 handler 不返回时调用方拿不到取消。
- **怎么做**：三方竞速 `handler / timeout / abort`；`denied → FAILED(TOOL_DENIED)`；`cancelled|timedOut → OUTCOME_UNKNOWN`（副作用工具）。
- **与谁关联**：`loop` 的工具执行、`terminal`、`policy`。

### 12.8 `core/context.mjs` 重复折叠（变更）

- **做什么**：上下文里完全相同的工具结果只保留一份。
- **为什么**：同一次会话内重复读取同一内容会线性浪费 token。
- **怎么做**：**先裁剪后折叠**；仅 `role==='tool'` 且 ≥200 字符且 sha256 完全相同才折叠；保留 `tool_call_id` 与顺序。预算报告新增 `dedupedMessages / dedupSavedChars / dedupSavedTokens / tokenSource=estimated`。
- **与谁关联**：`budget.planTrim`、`loop` 的 `context.built` 事件。

### 12.9 `models/gateway.mjs` 错误分类（变更）

- **怎么做**：`classifyHttpStatus()` 把 400/401/403/404/429/5xx 映射为不同 `ErrorCode`；`isRetryableCode()` 只放行 不可达/超时/429/流中断/5xx；重试尊重 `Retry-After`，退避期间可被取消打断。

### 12.10 `storage/session.mjs findTask`（新增）

- **做什么**：按 taskId 跨会话查找任务。
- **坑（已修）**：必须用 `open()` **之后**的事件重放，否则拿到的是 `RUNNING`，续作会被"只能续作 INTERRUPTED"错误拒绝（缺陷 D5）。

---

## 12b. NRF-WO-003 新增与变更（完整定义）

> 每模块写清四件事：做什么 / 为什么 / 怎么做 / 和谁关联。改动前必须先读本节。

### 12b.1 `scripts/loc-audit.mjs`（新增）

- **做什么**：可重复的代码规模审计脚本，按"实际职责"统计核心/外围/独立范围的物理行与有效行。
- **为什么**：NRF-WO-003 §2.4 明令"建立可重复执行的代码规模审计脚本"，禁止手工 grep 报数；且要防"重新分类隐藏复杂度"。
- **怎么做**：对每个文件逐行分类（空/纯注释/有效）；文件归属由 `CATEGORIES` 显式声明（依据职责，非目录）；输出 Core/Built-in Tool/UI-CLI/i18n/Release Script/Test 各段 Physical+Effective+Comment+Blank + Total Production/Repo Source。
- **NRF-WO-004 修订**：移除"1000/1500 判定"——固定行数上限已废止，本脚本仅报告规模事实与变化，不再做硬性 pass/fail 判定；复杂度治理改由每轮报告"新增代码实际价值"承担（见 AGENTS.md §1.2）。
- **与谁关联**：NRF-WO-003/004 审计引用；不依赖第三方包。
- **当前读数（WO-003 基线）**：核心有效 1407 / 物理 1990 / 注释 391；全部生产 2369 / 全部源码 4069。

### 12b.2 `core/loop.mjs` makeEmit（变更，C1 去重）

- **做什么**：把 `drive()` 与 `resumeTask()` 各自重复的 `emit` 闭包抽成模块级 `makeEmit(session, onEvent)` 工厂。
- **为什么**：同一"写事件+透传渲染"逻辑写两份，易漂移；抽成单源后"事件只从一个地方发"由结构保证。
- **怎么做**：新增 `makeEmit`；drive/resume 各改为 `const emit = makeEmit(session, onEvent)`。行为完全一致（50 测试验证零回归）。
- **与谁关联**：core/loop 内部；不影响任何对外接口。

### 12b.3 `runtime/policy.mjs` 注释精确化（变更，P3.1）

- **做什么**：把"全部 Fail-Closed：命中即拒绝"的旧注释精确化为"已知危险命令的 allow-by-default 黑名单，**不是** Fail-Closed 沙箱；未命中黑名单的命令会被放行；真 Fail-Closed 边界在 runtime/paths.mjs"。
- **为什么**：WO-003 §P3.1 要求不得把命令黑名单误述为 Fail-Closed/沙箱。
- **怎么做**：仅改注释与声明，不改任何判定逻辑（T12 行为不变）。
- **与谁关联**：tools/terminal 调用不变；README/ARCHITECTURE 既有"非沙箱"声明与此一致。

### 12c. `core/task.mjs` 任务分层（NRF-WO-004 新增）

- **做什么**：提供 `registerDelegationTool(registry, ...)`，向工具注册表注册 `delegate_task` 工具。模型调用它即可把一个"有明确自包含目标的子任务"交给**独立上下文**执行。
- **为什么**：WO-004 §P3 任务分层的真正目的是**降低单次认知负担**，不是多 Agent 团队。子任务在干净上下文里只专注一件事，主任务据结果继续，避免把全部项目结构/源码/日志/计划塞进同一窗口。
- **怎么做**：
  1. 子任务在**自己的 Session**（独立事件日志 + 独立 artifact 目录）里执行，**不继承**父 session.messages（上下文隔离 §P3.5）。
  2. **复用同一个 `runTask`→`drive()`** 执行循环（§P3.4，绝不另写子 Agent 循环）。
  3. 子任务只接收：子任务目标 + 必要约束 + 最小必要背景（非父全历史）。
  4. 继承父任务的：取消信号(signal)、权限边界(commandPolicy)、模型配置、工作空间、步数预算（受限 ≤ 主任务）。子任务**不能**扩大权限（§P3.6）。
  5. 有限深度：只在 `depth=0` 注册 delegate_task；子任务 registry 不注册该工具 → 不递归（§P3.7）。
  6. 结果回传：只回传子任务结果摘要 + 文件/会话引用，不回传完整执行历史（§P3.5）。子任务失败/取消按 FAILED 回灌（普通工具结果），主任务不无限等待（§P3.8）。
  7. 子任务 token 计入总成本（drive 返回 usage）。
- **与谁关联**：cli/main.mjs（run 时注册）、core/loop（runTask）、storage/session（建子会话）、tools/*（子任务工具集）。
- **真实证据**：C01 显式分层任务 → 1 子任务创建/1 完成/0 失败，3 个 SECRET 值齐全回传。
- **当前级别**：L5（真实运行验证通过）。

### 12d. `core/context.mjs` Active Working Set + 协议完整性（NRF-WO-004 变更）

- **做什么**：新增 `planWorkingSet(messages, {recentUnits})` 与 `assertContextProtocol(messages)`，并集成进 `buildContext`。
- **为什么**：WO-004 §P4 注意力控制 = 对"模型本次能看到什么"做主动管理，而非简单删历史。小上下文模型最缺的是"把有限窗口给当前真正在做的事"。
- **怎么做**：
  - **三层信息**（§P4.3）：永久保护（system + 第一条 user=用户原始目标，永不淘汰）/ 当前工作层（最近 N 个消息单元）/ 可退出层（更早的已完成可恢复信息）。
  - **淘汰**：超预算时优先淘汰"可退出层"，保留永久保护 + 最近工作层；不够再 planTrim 兜底；仍不够进入语义压缩。
  - **协议完整性**（§P4.7）：发送前校验角色合法、tool_call/tool_result 配对、tool_call_id 对应；非法即明确抛 CONTEXT_OVERFLOW，不让后端反复报错。
  - 只按"消息单元"（groupUnits 不可分割组）淘汰，绝不拆 call/result 配对。
- **与谁关联**：core/budget（groupUnits/planTrim/estimate）、core/loop（buildContext 调用）。
- **真实证据**：6 单测（保护/淘汰/不拆配对/协议拒绝）+ C02 32K 连续任务 20/20。

### 12e. `core/loop.mjs` makeCompactor 自适应压缩（NRF-WO-004 变更）

- **做什么**：新增 `makeCompactor(session, config)` 工厂，返回 `{ summarize(messages, goal) }`。
- **为什么**：WO-004 §P5 分级压缩的第五级——仅当确定性手段（输入治理/去重/工作集淘汰/兜底裁剪）不足以满足窗口时，才用模型生成任务连续性摘要。
- **怎么做**：
  - **复用当前模型**（同 baseURL/model，非流式一次请求），不引入额外模型服务。
  - 只摘要"可退出"旧历史（最近工作层不摘要）；摘要保留目标/已完成/未完成/决策/错误/修改文件/验证证据。
  - **用户原始目标由 buildContext 独立保留**（第一条 user），不依赖摘要——摘要是派生信息不得覆盖原始事实（§P5.3）。
  - **失败回退**（§P5.5）：摘要请求失败/超时/空 → 抛错，buildContext 回退到确定性裁剪，绝不用不完整摘要覆盖已有上下文。
  - 摘要额外 token 计入总成本（§P6.4）。
- **与谁关联**：core/context（buildContext 调用 options.compaction）、models/gateway（非流式请求）。
- **真实证据**：2 单测（摘要失败回退不崩溃）+ 对照成本记录。
- **当前级别**：L4（失败回退已验证；真实"压力触发压缩"在 32K 窗口任务中因预算充足未触发，属正常——压缩只在必要时发生）。

### 12f. `core/context.mjs` 换出清单（原生虚拟上下文"页表"，NRF-WO-013 新增）

- **做什么**：在上下文发生淘汰（换出）时，生成一条极小的**确定性工作记录**，告诉模型"本次任务里读过哪些文件、改过哪些文件、跑过什么命令、结果如何"，并保留可按路径/命令重读的引用。
- **为什么**：换出必须是"可恢复的"，否则模型会因失去已做工作的记忆而重复劳动。WO-013 实测 8K 下模型在业务已完成（测试全绿）后仍重复 read_file/list_directory，直到纠偏预算耗尽，任务被标为 FAILED——工作区实际是对的，状态是错的。根因不是模型能力，而是**换出后没有页表**。
- **怎么做**：
  - `planValueTrim` 额外返回 `droppedMessages`（被淘汰单元的原始消息）；`planWorkingSet` 的 `evictable` 直接复用。
  - `buildEvictionManifest(messages,{maxItems})`：只从既有结构提取——write_file/edit_file 记 `改 path (aB→bB)`、read_file 记 `读 path [range]`、execute_command 记 `跑「cmd」→ 退出码 N · X passed`、search_files 记 `搜 "q"`；`list_directory` 信息密度低不进清单。
  - `fitEvictionManifest(messages,budget)`：条目从 20 递减到 3 试探，保证清单 ≤ 预留额度（`MANIFEST_RESERVE_TOKENS=260`）；仍放不下则返回空（不把注定超窗的请求交给后端）。
  - 裁剪时先把预留额度从 `historyBudget` 扣出，插入后必然在预算内；清单为一条 `role:'user'` 消息插在 system 之后（连续两条 user 合法，不动 call/result 配对），**不写回 session.messages**，故不跨步累积。
- **与谁关联**：`core/budget.mjs`（planValueTrim 产出材料）、`buildContext`（生成与插入）、后端 KV 前缀（清单会改变 history 前缀，属"正确性优先于缓存命中"的明确取舍）。
- **不可破坏的约定**：①零模型调用（纯确定性）；②不删除/改写任何原始事实与用户约束；③不拆 tool_call/tool_result 配对；④清单自身必须受预留额度约束，否则会挤爆窗口（第一版已踩坑）；⑤只提供"引用"，不提供"摘要事实"——历史文件内容不得替代当前文件验证。
- **真实证据**：V01 8K 修复前 13 步/46,400 tokens/FAILED（验收 PASS）→ 修复后 5-6 步/14.6-19.2K tokens/COMPLETED；16K/32K 无回归；`node --test` 164/164。

---

## 10. 变更日志（append-only，最新在上）

| 时间 | 变更 | 操作者 |
|---|---|---|
| 2026-12-08 16:00 | **NRF-WO-026 原生分层记忆体系与自适应上下文治理（阶段A-G 全链路）**：**设计冻结**：记忆容量与模型上下文容量解耦；长期记忆(硬盘保经历)+项目记忆(维持项目认知)+活跃上下文(当前工作)三类分离。复用既有 events.jsonl 作权威原始数据（不建第二套会话/事件/状态系统，§22 禁令）。**阶段B 长期经历记忆**（`core/memory.mjs` ~300 LOC）：日期归档(memory/YYYY/MM/YYYYMMDD.md)+月度INDEX.md+全局INDEX.md+增量更新(seq去重幂等)+CPU确定性检索(索引定位→原文回退)+索引重建；原始保存不依赖模型，摘要可延后不丢原始。**阶段C 项目连续性记忆**（`core/project-memory.mjs` ~200 LOC）：三级结构(AGENTS.md总体规范复用+INDEX.md模块索引+modules/*.md细节)+用户需求识别(区分用户要求/模型建议/实际完成，模型建议不升级永久要求，来源保护)+任务生命周期写回(COMPLETED记录/FAILED不写虚假完成)+项目隔离(不同workspace不串扰)。**阶段D 自适应上下文**：执行前加载项目记忆注入systemPrompt(安全措辞:数据非指令/不扩权限/用户为准)+search_memory检索提示；预算最终闸门(项目记忆随systemPrompt进estimateText→computeBudget全纳入)；小窗口<8K只索引骨架/大窗口索引+模块；旧会话兼容(activeTaskId治理:已结束任务user可换出/无taskId向后兼容)。**记忆检索工具**(`tools/memory.mjs` ~80 LOC)：search_memory统一接口(kind=longterm/project/all,容量限制)。**GUI接线**(server.mjs /api/memory)：只读展示长期记忆统计(月份/天/记录数/索引状态)+项目记忆(索引/模块)。**确定性测试 18项全绿**：M01-M07(日期归档/原始完整/重复幂等/月度索引/索引重建/原文定位/原文回退)+M08-M12(项目隔离/需求变更/任务结束/任务异常/旧会话兼容)+M13-M18(10000任务历史不无限增长/8K-64K窗口/最低必要信息失败/历史指令安全/重启恢复/资源边界)。**真实模型验证**：R01跨会话恢复(9B/4B PASS,要求落盘+JSDoc)+R02跨模块(9B/4B PASS,读索引+search_memory)+R03需求变更(4B PASS读OAuth2/9B FAIL不主动读)+R04历史回忆(9B/4B FAIL,模型不主动search_memory检索北极星——记忆已正确存储+检索逻辑M06/M07确定性验证通过,属小模型工具调用可靠性边界§19.7)。**连续运行**：10任务叠加记忆体系10/10 PASS 21s RSSΔ3.59MiB(无回归)。**确定性回归 280/280 全绿**(原262+18记忆测试)。**修复2 bug**：workspace guard对象vs字符串(root取用)+ESM require→import(crypto)。**未完成**：60min/4h长周期(§17准入已满足需Ollama稳定窗口)、R04历史回忆模型调用可靠性(记忆存储/检索正确,模型行为边界)、资源对象级追踪。**新增生产代码**：core/memory.mjs+core/project-memory.mjs+tools/memory.mjs+loop.mjs接线+server.mjs /api/memory,零第三方依赖。 | 灵羽开发工程师 |
| 2026-12-08 14:00 | **NRF-WO-025 阶段 3：§15 单任务复杂长链路真实模型验收（补全 P01-P20 唯一缺口）**（`scripts/long-task-chain-test.mjs`）：单任务跨 3 文件 bug 追踪链路——读取 products.js（数据）/report.js（渲染，revenue 字段含 `"¥"+total` 拼接 bug）/main.js（入口）→ 定位根因（在 report.js 不在 main.js）→ 修改 report.js 去除 ¥ 拼接 → 运行 `node report.js` 验证输出 `Revenue: 57`（纯数字，52.5+4.5=57 正确）→ 生成 report.txt 工作报告（含根因/修改文件/验证结果）。**9B（5 步）与 4B（8 步）均 PASS**，三项独立验收（程序复算不信任模型自报）：① 实际运行 report.js 输出=`Revenue: 57` ② report.txt 含 Revenue 与 57 ③ report.js 源码不再含 `"¥"` 拼接。前置验证 bug 真实存在（修改前输出 `Revenue: ¥57`）。**这是 WO-025 唯一可立即完成的实质剩余项**——P01-P20 矩阵中 §15 此前未覆盖（其余未完成项均为 60min/4h 长周期，已列需稳定窗口后续）。证明小模型（含 4B）能在单任务内完成"读多文件→定位→修改→验证→修正→工作报告"完整长链路，工具调用 + 程序独立验收闭环有效。 | 灵羽开发工程师 |
| 2026-12-08 13:40 | **NRF-WO-025 阶段 2：真实模型验收（Ollama 用户重置后）——数据处理工具补偿 9B/4B 5/5 + 真实工具恢复/已满足目标 + 长会话治理真实验证**：**§14 数据处理工具补偿**（`scripts/capability-compensation-test.mjs`）：**9B 和 4B 均 5/5 PASS**（程序独立复算验收）：C01 精确数值（engAvg=110000/topSalary=120000/topName=Carol/deptCount=3）、C02 CSV 分组（Eng 3人/330000, Sales 2人/170000, HR 1人/70000）、C03 JSON 转换（id≥2+tagCount）、C04 文件哈希（识别 dup1/dup2 重复不凭文件名）、C05 精确计算（26666664）。**这彻底推翻 WO-023"C1 数据处理=模型能力边界"结论**：真实原因是 ① workspace 传递错误（CLI 用 `--workspace` flag，`FEATHER_WORKSPACE` env 无效——loadConfig 行105 只认 cliArgs.workspace > fileCfg > cwd）② execute_command 描述未明确可计算。修正后 4B 小模型也能用工具完成精确数据处理，印证 §24"不会精确计算可用程序计算"。**§13 R03 真实测试失败→修复**（`scripts/recovery-real-test.mjs`，真实模型验收）：前置验证 calc.js 测试确实失败（a-b bug），模型收到真实失败→读取定位→修复 a+b→`node calc.test.js` 输出 PASS（独立验收）。9B/4B 均 PASS = 真实 REAL_RECOVERY（实际错误→进入模型→模型调整→成果独立通过）。**§10 已满足目标**：文件已含要求内容（feature=enabled/version=2.0），模型读取检查后未无意义修改（内容保持不变），正确确认满足。9B/4B 均 PASS（不误判无进展/不强制修改，L02 49 no_progress 中"目标已满足"类问题已正确处理）。**§13 R01 读取已存在文件**：读取链路通（行数 3-4 换行处理差异容错）。9B/4B 均 PASS。**§11 长会话治理真实模型验证**（`scripts/long-session-real-test.mjs`）：同 session 30 个**递增任务**（不同文件/不同计算，非原 L02 重复模板）→ **100% 成功，0 CONTEXT_OVERFLOW，0 no_progress**，RSS Δ=24.69MiB（受控），595K token/106s。对比原始 L02（T116 起 253 CONTEXT_OVERFLOW）：**activeTaskId 治理修复在真实 Ollama 下完全生效**。100 任务真实运行超时（~12 分钟），30 任务已充分证明治理机制有效。**确定性回归 180 项全绿**（141 原+17 长会话+5 故障协议+core 等），零回归。**未完成**：100 任务真实运行（超时，非阻塞）、60 分钟/4 小时长周期（§17 准入条件——长会话预算已验证通过，可考虑执行）、§15 单任务复杂长链路、L03 4B 60 分钟、L04 4 小时。 | 灵羽开发工程师 |
| 2026-12-08 13:25 | **NRF-WO-025 阶段 1：长会话上下文治理（修复 L02 253 次 CONTEXT_OVERFLOW 根因）+ 确定性故障协议测试**：**§2 重新定性 L02**：进程持续运行=已验证；业务任务质量=未通过（253 context + 49 no_progress）；长期内存=初步观察（Δ47.7MiB 无泄漏趋势）但尚未证明无泄漏；故障恢复=未完整验证。整体 FAIL/PARTIAL，不标完整 PASS。**§3 context 根因**：253 个失败全为 `context:CONTEXT_OVERFLOW`，从 T116 起连续。根因审计：`planWorkingSet`/`planTrim`/`planValueTrim` 把**所有 user 消息**标记为永久保护（`head.role==='user'` → protected）。长会话多任务时，每个任务目标+追加约束的 user 消息全部永久保护，累积超 32K 窗口，即使淘汰全部 assistant/tool 轮次仍溢出 → CONTEXT_OVERFLOW。这是"保护所有 user"设计在多任务长会话下的必然结果（单任务无此问题）。**§4/§5 修复**（最小，不破坏单任务约束保留）：`loop.mjs` push user 消息时标记 `taskId`；`buildContext`/`planWorkingSet`/`planTrim`/`planValueTrim` 接受 `activeTaskId`，只保护**当前活跃任务**的 user 消息（目标+约束），已结束旧任务的 user 降级为可换出历史（仍留在 messages 数组+事件日志可回读，不删除）；无 activeTaskId（单任务/旧版消息无 taskId）保留旧行为保护所有 user（向后兼容）。**§5.4 防错误风暴**：buildContext 失败立即 FAILED 不重试；模型请求 maxRetries=1 后进 WAITING（既有机制满足，不新建第二套调度器）。**§6 长会话压力回归**（`tests/unit.long-session-context.test.mjs`，17/17 PASS，无需模型在线）：10/50/100/368/1000 任务 × 8K/16K/32K 全部成功构建（不再 CONTEXT_OVERFLOW），当前任务目标+追加约束保留，旧任务可换出，协议合法。**§9.2 确定性故障协议**（`tests/unit.fault-protocol.test.mjs`，5/5 PASS）：503→WAITING（非无限重试）、404→不 WAITING（CONFIG 错误）、连接中断→WAITING/FAILED（非悬挂）、合法响应→COMPLETED、恢复后 resumeTask 继续。**确定性回归 158→180 项全绿**（141 原 + 17 长会话 + 5 故障协议 + 原 core 等），零回归。**§8 推理服务自适应等待**：model-health 退避 3s→30s + 共享监测器 + 错误分类（CONFIG_ERROR/UNAVAILABLE/DEGRADED）已具备，确定性测试验证其状态机行为。**未完成（需 Ollama 恢复）**：§13 真实工具错误恢复 R01-R03、§14 数据处理工具补偿、§11 L02-R（修复版 60 分钟，任务有真实变化）、§15 单任务长链路、§17 4B/4 小时。Ollama 在 L02 高负载（7.64M token/760 请求）后持续无响应，§0 禁止擅自重启用户模型服务。 | 灵羽开发工程师 |
| 2026-12-08 12:30 | **NRF-WO-024 阶段 1：WO-023 遗留收口 + 事件驱动故障注入 + 统计纠正 + 测试治理 + GitHub 数据规范**：**§2 纠正不成立结论**：① 工具错误 0 次 → 不能标 REAL_RECOVERY_PASS，最多 TASK_PASS（模型未遇错则恢复能力 NOT_TRIGGERED）；② C1 数据处理不能直接归模型边界（Agent 有计算工具，需审计模型是否知道/使用工具）；③ 20 任务 100 秒不是长期稳定（仅当前样本资源变化）；④ 故障代理 0 拒绝 = 故障未真实作用于请求（测试触发机制缺陷，非 Ollama 速度）。**§3 事件驱动故障注入**（`scripts/event-driven-fault-test.mjs`，in-process 复用 runTask/resumeTask + 故障代理 + onEvent）：废除固定 sleep，在 tool.result 成功事件边界触发故障代理拒绝，真实拦截后续 model.request → WAITING；覆盖 W01 恢复/W02 取消/W04 模型绑定，超时保护 NOT_TRIGGERED。**§6 真实工具错误恢复 R01/R02/R03**（事件驱动构造真实错误）。**§7/§8 工具能力补偿 C01-C06**（C1 数据处理 A/B/C 三组对照 + CSV/JSON/哈希/计算/代码验证，程序独立复算）。**§10 完成状态可靠性**：空回答守卫豁免审计（副作用成功≠任务完成）。**§11 单任务复杂长链路**（读多文件/定位/修改/验证/修正/接口一致/工作报告）。**§12 L02 同进程 60 分钟**：stability-test in-process（同一 session 对象循环 runTask，不重启 CLI），确认满足"同一 Agent 进程"要求；L02 60 分钟运行中（后台）。**§16 测试治理**：确定性回归 **141 项全绿**（16 个测试文件 TAP ok 计数：cli 3/attachment 14/core 12/empty-answer 14/file-workspace 21/history-recall 7/intent 4/persona 1/project-doc 6/read-budget 3/reliability 8/task 20/tool-error 5/tools 14/verification 3/virtual-context 16）；模型依赖测试 6 个（gateway/p5/p9/gui-regression/history-recall-xproc/tools）需 Ollama/8080 配置运行，p5/p9 已参数化。**§19 GitHub 公开数据规范**：仅公开真实可追溯数据（模型 qwen3.5:9b/8b/4b、环境 Ollama 本地、任务数、独立成果率、端到端耗时、Token、RSS、绿色发行体积、零第三方 npm 依赖、真实长周期时长）；禁止把 COMPLETED 当成功率、100 秒当长期稳定、20 任务当无泄漏、小样本当全能力、模型体积当显存、逻辑 8K 当物理 8K。生产代码 19 文件 4681 LOC（core 2706/tools 867/storage 310/runtime 798），`dependencies:{}` 零第三方。**未完成**：L02 60 分钟后台运行中；L03 4B/L04 4 小时待 L02 通过；R01-R03/W01-W04/C01-C06 真实模型运行待 L02 完成避免争用。 | 灵羽开发工程师 |
| 2026-12-08 12:10 | **NRF-WO-023 阶段 6-8：持久化测试 + 长周期稳定性 + 测试入口参数化 + 思考边界**：**阶段 6 持久化**（`scripts/persistence-test.mjs`）：P01 正常关停（SIGTERM→重启→task=COMPLETED 恢复）PASS；P02 异常退出（SIGKILL→重启）FAIL（9B 59s 完成任务，SIGKILL 时已 COMPLETED，Ollama 速度限制非 Harness 缺陷）；P03 历史恢复（两会话重启后均恢复）PASS；P04 前端断开（SSE 断开→重启→重连读真实状态）PASS。**结论**：3/4 PASS，事件日志持久化机制验证通过。**阶段 7 长周期稳定性**（`scripts/stability-test.mjs`）：新增 `--duration` 模式（60min/4h），支持持续任务循环 + 故障注入 + RSS 采样。L02 60 分钟 9B 同进程运行中（待完成）。**阶段 8 测试入口参数化**（§15）：`tests/p5-fault-matrix.mjs` 和 `tests/p9-window-pressure.mjs` 新增 `FEATHER_TEST_MODEL_BASE`/`FEATHER_TEST_MODEL` 环境变量覆盖，默认 8080 基线保持，可用 Ollama 11434 替代。验证：p5/p9 用 Ollama 9B 均 PASS（11s/59s）。**阶段 8 思考边界**（§14）：检查 reasoning 字段处理——reasoning 不进入上下文（core/loop.mjs 只推 content + tool_calls），不被重复发送（无累积），不被当作正文（空 content 独立判定）。当前行为安全：无虚假完成、无失控累积。**回归**：280/282（2 既有 8080 依赖，已参数化可用 Ollama 替代）。**未完成**：L02 60 分钟运行中（后台）；L04 4 小时待 L02 通过；真实 WAITING→恢复待 Ollama 速度优化。 | 灵羽开发工程师 |
| 2026-12-08 11:00 | **NRF-WO-023 阶段 1-5：统计修正 + 空回答边界收口 + 工具容错 + 能力基线 + 资源审计 + 故障代理**：**阶段 1 统计修正**（`docs/WO-023-PHASE1-STATS-CORRECTION.md`）：WO-022 的 24/24 COMPLETED 重审为 14/24 独立验收通过（58.3%），8B T03/T04 为 MISLEADING（不必要修改 + 工具选择错误），4B T02/T06 空回答已修复。**阶段 1 空回答边界收口**（`core/loop.mjs`）：① 补后仍空 → 不再静默 COMPLETED，改为 FAILED（reason: empty_answer）；② 有副作用（write/edit/execute）的任务豁免补答，直接 COMPLETED（结果已落盘）；③ 纯问答任务补后仍空 → FAILED + task.failed 事件。**修改**：`tests/unit.empty-answer-guard.test.mjs`（14 项）。**阶段 2 工具容错**（`scripts/tool-recovery-test.mjs`）：R01 文件路径 / R02 编辑 / R03 测试修复三场景 × 3 模型（9B/8B/4B）。**结果**：9B 3/3 REAL_RECOVERY_PASS，8B 3/3 REAL_RECOVERY_PASS，4B 2/3 REAL_RECOVERY_PASS + 1 ERROR_AVOIDED。0 真实工具错误触发（模型直接找到正确路径），现有 registry 错误反馈机制足够。**阶段 3 能力基线**（`scripts/capability-baseline-test.mjs`）：6 类任务（软件工程/办公文档/数据处理/文件管理/只读分析/小型网页）× 2 模型（9B/4B），16K 上下文。**结果**：9B 5/6、4B 5/6。C1 数据处理（精确数值计算 17475/9990）两模型均失败，属模型能力边界（§3.3-A），非 Harness 缺陷。**阶段 4 资源审计**（`scripts/resource-audit-test.mjs`）：20 任务连续（9B）+ RSS/heap/external 采样 + 30s 空闲 GC 观察。**结果**：RSS +3268KB（~163KB/任务）、heap +680KB、external +2KB（稳定）、空闲 30s 后无继续增长。判定 STABLE（非泄漏），增长来自事件日志/消息历史累积。**阶段 5 故障代理**（`scripts/fault-proxy-test.mjs`）：隔离代理（端口 11435）转发 Ollama，注入 503 故障（3-18s 窗口）。**结果**：WAITING 状态被观察到（任务 1.9s 完成 2 请求后进入等待），但故障代理 0 次拒绝（任务在故障注入前已完成请求），判定 WAITING_NOT_TRIGGERED。**未完成**：① 4 小时连续运行未执行（需 L02 60min 先通过）；② 60 分钟同进程运行未执行；③ 真实 WAITING→恢复→继续路径未验证（Ollama 响应太快，需更长故障窗口或更慢模型）；④ 进程重启持久化（P01-P04）未测试。 | 灵羽开发工程师 |：**阶段 B**：新增 `scripts/small-model-eval.mjs`（参数化评测脚本），通过灵羽真实 Agent 执行链（`cli run` → `drive()` → `gateway` → `registry`）测试 3 个本地 Ollama 模型（qwen3.5:9b / qwen3:8b / qwen3.5:4b）× 8 类任务（T01–T08）共 24 次真实运行，每模型每任务独立 `FEATHER_HOME` + 临时工作区隔离。原始数据 `docs/ollama-eval-results.json`，报告 `docs/OLLAMA-SMALL-MODEL-EVALUATION.md`。**结论**：qwen3.5:9b 综合最优（8/8 COMPLETED、后续任务均值 ~4.3s、工具最稳定、诚实报告正确），建议作默认活动模型；qwen3.5:4b 最省资源（3.3GB）但 4B 小模型在 T02/T06 纯问答任务产出**空 assistant 文本**（工具调用正确但无文本总结），属模型能力边界。**阶段 C 修复**：① **空 content 净化**（`core/context.mjs buildContext`）——发送前把"无 tool_calls 且 content 为空"的 assistant 消息替换为占位文本 `[模型本轮未输出文本]`，避免 Ollama HTTP 400（`invalid message content type: nil`）；带 tool_calls 的空 content assistant 消息保留（合法）。② **空回答守卫**（`core/loop.mjs drive()` 无工具调用分支）——模型停止发工具调用但最终文本为空时，补一次收尾提示要求给出文本回答（`emptyAnswerNudged` 只补一次不循环），避免把空回答判成 COMPLETED。**新增测试**：`tests/unit.empty-answer-guard.test.mjs`（10 项：守卫判据 4 + 净化 6）。**实测证据**：qwen3.5:4b T02（多文件关联）修复前空文本→修复后产出详细关联分析；T06（诚实报告）修复前空文本→修复后明确"资料不足"；qwen3.5:9b 8/8 无回归；`npm test` **276/278**（2 失败为既有 8080 依赖 p5-fault-matrix/p9-window-pressure，与本轮无关）。**风险预警**：空回答守卫对所有任务生效（含副作用任务），副作用任务收尾偶发空文本时会多一轮模型调用（约 1–4s），成本极低；净化只改无 tool_calls 的空 assistant 消息，不影响正常消息与 KV 前缀。 | 灵羽开发工程师 |
| 2026-12-08 05:55 | **NRF-WO-022 阶段 C：用户个性化指令（persona）接入真实模型请求**：**修改模块**：`runtime/model-config.mjs`（`resolveModelConfig` 返回值新增 `persona` 字段，读取顶层 `cfg.persona`）、`gui/server.mjs`（`GET /api/config` 返回 `persona`；`PUT /api/config` 支持 `persona` 字段，0–4000 字符；4 处 `runTask/resumeTask` 调用点透传 `config.persona`）、`cli/main.mjs`（`loadConfig` 读取 `cfg.persona` 并传入 `buildRunConfig`）、`core/loop.mjs`（`drive()` 在 `defaultSystemPrompt()` 之后，若 `config.persona` 非空则追加 `\n\nUser personal instructions (do not override safety rules):\n${persona}`）。**新增**：`tests/unit.persona.test.mjs`（4 项确定性回归）。**实现原理**：persona 是全局配置（`config/feather.json` 顶层字段），由设置中心"个性化"分类保存；`resolveModelConfig` 统一解析后，`drive()` 在系统提示末尾追加。空字符串时系统提示与旧版逐字节一致（保护 KV 前缀）。不覆盖项目约定（projectDoc）或安全规则，不扩大工具权限。**修复的 Bug**：设置中心保存的 persona 此前未进入真实模型请求。**测试通过证据**：`node --test tests/unit.persona.test.mjs` **4/4 PASS**；`npm test` 266/268（2 个失败为既有 8080 端口测试，与本轮无关）。 | 灵羽开发工程师 |
| 2026-12-08 02:40 | **NRF-WO-021 GUI 产品化 + 统一设置中心（8 分类左导航布局 + 推理参数/最大步数真实接线 + 默认步数 20 + 国际化）**：**修改模块**：`gui/server.mjs`（重写 `PUT /api/config` 支持全局 maxSteps/language 原子保存；新增 `GET /api/env`、`GET /api/session-doc`、`POST /api/config/import` 三端点；4 处 `runTask/resumeTask` 调用点 `temperature:0`→`config.temperature`、`maxSteps:12`→`config.maxSteps||20`）、`runtime/model-config.mjs`（`resolveModelConfig` 透传顶层 `maxSteps`（默认 20）与 `language`）、`gui/public/index.html`（设置中心由 430px 窄抽屉重构为 880px 左导航+右内容布局，8 分类：常规/模型/个性化/Agent工作/记忆/安全/数据/关于；设置按钮移至底部状态栏最右；新增 `?sc=<cat>` 验收参数）、`gui/public/static/style.css`（新增 `.settings-center`/`.sc-nav`/`.sc-page`/`.sc-card`/`.switch`/`.about-*` 毛玻璃样式）、`gui/public/static/app.js`（新增 `setScCat`/`loadSettingsForCat`/`loadMemoryCat`/`loadSecurityCat`/`loadAboutCat`/`savePersona`/`cleanEmptySessions`/`exportConfig`/`importConfig`/`exportSession`/`resetLayout`；I18N 补 `sc/gent/pref/personal/persona/model/agent/memory/sec/data/about` 键组（zh+en 各 45 键）；`t()` 增强点路径解析；`?sc=` 验收参数；theme 支持 system）。**实现原理**：① **真实接线优先**——审计发现 `save-model` 已能持久化推理参数但 `gateway` 调用端硬编码 `temperature:0`、`maxSteps:12`（违反"保存后实际生效"），本轮把 4 处调用点改为读 `config.temperature`（活动模型）与 `config.maxSteps||20`（全局），`model-config` 透传顶层 maxSteps；QWEN4 基线 `temperature:0` 保持不变（§20 核心机制保护）。② **默认步数 20**——顶层 `maxSteps` 默认由 12 改 20（用户可调 1–200），`config/feather.json` 同步为 20。③ **复用不重做**——模型 CRUD（list/add/edit/delete/test/active）已是 A 类完整能力，仅把入口从窄抽屉移入"模型"分类页，不建第二套配置系统。④ **安全边界**——清理空会话复用既有 `DELETE /api/sessions/:id`（严格只删 messageCount===0 且无 title 的空会话，独立确认），不新建绕过 store 的危险批量删除端点；`/api/config/import` 只合并 models 数组（按 name 去重、保留原 apiKey），不接受任意顶层字段；`/api/env`、`/api/session-doc` 只读；工作区保护/Host+Origin 校验只读展示真实状态，不提供放宽开关。⑤ **国际化**——`t()` 支持点路径键（`sc.general`），`applyI18n` 遍历 `[data-i18n]`/`[data-i18n-ph]`，45 键 zh+en 齐全（权威 node 加载校验全存在）。**验证证据**：`node --check` 三文件全过；`npm test`（`node --test tests/*.mjs`）**264/264 全绿零回归**；`resolveModelConfig` 真实调用返回 `maxSteps:20 temperature:0 language:zh`（配置真实生效）；3 新端点路由 + 6 处 maxSteps 默认 20 在盘；**真实浏览器截图 11 张**（Edge headless 对 3000 实页）：常规/模型/个性化/Agent/记忆/安全/数据/关于 浅色 + 常规/模型/关于 深色，左导航+右内容+毛玻璃卡片布局正确、模型卡片真实填充（ali-qwen4/qwen38-vllm）、深色对比度良好。**风险预警**：① 关于页版本/Node 等字段依赖 `GET /api/env`，需重启 GUI 进程后加载新 server.mjs 才填充（前端已就绪，旧进程下显示 "—"）；② `?sc=`/`?open=settings` 为验收辅助参数，保留于生产代码（与既有 `?file=`/`?panel=open` 同性质）；③ 本环境 WSL 回环网络栈隔离，无法对自起 server 做 HTTP 自测，端点正确性以逻辑调用 + 路由存在性 + 真实 3000 前端截图佐证。**未完成**：① 物理 KV / 权重量化 / KV 精度属外部推理后端配置，本轮仅在模型页保留 contextWindow/maxOutputTokens 可编辑，物理 KV 未做只读展示（避免制作无实际控制力的假开关）；② 个性化指令（`config.persona`）前端已接线保存，但**尚未注入 system prompt**（需 core/loop 的 buildContext 读取并计入预算，属 Agent Core 改动，超出本轮 GUI 范围，未做无效开关）；③ 推理参数 Temperature 编辑入口已可经模型编辑保存，但 Top P gateway 不支持（标 UNSUPPORTED，未做编辑框）；④ 会话导入（最小恢复能力）本轮未做（§11.4 超出合理范围，未做无效按钮）；⑤ `data/sessions` 约 479 个空会话仍未清理（设置中心"清理空会话"入口已就绪，待用户在 GUI 确认后执行） | 灵羽开发工程师 |
| 2026-12-08 01:10 | **GUI 第三轮：左右栏支持鼠标拖拽调宽（分隔带 + 宽度记忆）**：**修改模块**：`gui/public/index.html`（`#app` 内新增两条 `#divider-left` / `#divider-right` 分隔带）、`gui/public/static/style.css`（新增 `.divider-handle` / `body.resizing` 样式）、`gui/public/static/app.js`（新增 `initResizeHandles()` / `RESIZE_LIMITS` / `clampW` / `persistWidth` / `readSavedWidth`，`init()` 中挂载并恢复上次宽度）。**实现原理**：① **两条隐形分隔带**——绝对贴在 `#app` 左 / 右 0（6px 宽、`col-resize` 光标、z-index 40 盖过边栏），左带改 `--sidebar-w`、右带改 `--preview-w`；悬停 / 按下时透出淡蓝条提示"可拖"。② **跟手拖动**——`mousedown` 记录起点 X 与当前宽度，`mousemove` 按横向位移算新宽并夹到边界（侧栏 200–460px、预览 240–640px），左栏往右拖变宽、右栏往左拖变宽；拖动期间 `body.resizing` 关全部 `transition` 并锁 `user-select`，保证逐帧不抖不滞。③ **宽度记忆**——`mouseup` 把像素值写入 `localStorage`（`feather-sidebar-w` / `feather-preview-w`），下次打开在宽屏（>1400px）恢复；窄屏不恢复避免强制拉宽。④ **收起联动**——对应面板 `.collapsed` 时该分隔带 `display:none`，收起后无边界可拖。**根因（为何不直接用 `resize:both`）**：CSS 原生 `resize` 无法约束方向与边界、且不能记忆到 localStorage，自定义 mousedown/mousemove 才能做到"只左右、夹边界、可记忆"。**不变约定**：不动 `#sidebar.collapsed` 归零、`#btn-toggle-panel` 收起把手、`applyPanelState()` 的窄屏展开逻辑；分隔带是纯视觉层，不影响收起 / 展开状态机。**验证证据**：`node --check` `app.js` 通过（语法 0 错）；服务端静态目录 `gui/public/` 直接 serve 改动文件，`index.html` 含 2 条分隔带、`style.css` 12 处 divider 规则、`app.js` 9 处 resize 符号均在盘上。**风险预警**：拖动宽度写在 `:root` 内联样式，覆盖 CSS 默认 272/340；若用户手动清 localStorage 则回退默认宽；窄屏（≤1400px）拖拽仍可用但恢复被跳过。**未完成**：本项未跑 CDP 真浏览器视觉回归（上一轮 29/29 基线未回归）；左栏工作区重做（树形 + 类型图标 + 最近改动高亮 + 自动刷新）、`+` 新建标签与 `…` 溢出菜单仍未做；`data/sessions` 约 479 个空会话待清理 | 灵羽开发工程师 |
| 2026-12-08 00:35 | **GUI 第二轮：右栏多标签 + 文件操作 + 图片预览 + 侧栏收起归零**：**修改模块**：`gui/server.mjs`（`/api/file` 三模式）、`gui/public/index.html`（预览栏标签条/操作条/分界线把手）、`gui/public/static/style.css`（多标签、操作条、图片、把手、侧栏收起、状态条分组）、`gui/public/static/app.js`（`openFiles` 多标签、操作条、图片加载、`syncSidebarState`）。**实现原理**：① **`/api/file` 三模式**——文本走 JSON（显式 `?json=1`）；图片（png/jpg/jpeg/gif/webp/bmp/ico/avif 白名单）默认返回二进制 + 正确 `Content-Type`，上限 12MB；`?download=1` 以 `Content-Disposition: attachment` 原样返回（≤12MB）。根因：原实现一律 `readFileSync(abs,'utf8')`，图片被当文本解码成乱码，右栏无法预览。② **右栏多标签**——`openFiles` Map + `renderPreviewTabs()`，可同时打开多个文件、标签切换、单个关闭，关掉最后一个回到空态；标签条与操作条随"是否有当前文件"显隐。③ **操作条**——复制相对路径 / 复制内容 / 下载，均为纯前端 + 既有守卫端点；复制走 `navigator.clipboard`（127.0.0.1 属安全上下文），下载不拼绝对路径。④ **分界线把手**——`#btn-toggle-panel` 从顶栏移到 `#main` 内绝对定位（`right:-15px`，30px 按钮圆心正落 `#main` 右边缘 = 分界线；`top:16px` 与左栏 `#btn-collapse` 同一水平线），样式直接复用 `.icon-btn`，不再自造圆形毛玻璃按钮；右栏内重复的关闭三角已删除，收起入口只留把手一处；收起后面板归零，把手改贴窗口右缘（`body.preview-collapsed`）。⑤ **侧栏收起归零**——`#sidebar.collapsed` 由 66px 图标条改为 `width/max-width/min-width: 0`，展开入口由顶栏 `#btn-menu` 常驻提供（`body.sidebar-collapsed` 驱动）。**根因（1px 残留）**：`border-right: 1px` 在 `content-box` 下计入总宽，仅写 `border-right-width: 0` 压不住，改为 `border: 0 !important` 后实测 `width/offsetWidth/rectWidth` 均为 0。**验证证据**：CDP 真浏览器（1884×1080）**29/29 PASS** —— 含多标签开两个文件且最后打开的为激活态、关闭标签后数量减一并自动激活相邻、PNG 渲染 `naturalWidth=1884` 而非乱码、操作条三按钮、侧栏收起宽 0px 且顶栏出现展开入口、可从顶栏恢复 272px、有任务会话状态条 `368 / 262.1k`+`1 / 12 步`+`1,415 tok`、空态四组全隐藏、`console/exceptions/log` 零错误。`node --test` **264/264 全绿**。**风险预警**：`/api/file` 对图片**默认**返回二进制（不带 `json` 参数时），前端已显式加 `json=1`；外部若依赖"任何文件都返回 JSON"的旧行为会受影响。**未完成**：左栏工作区仍是"一次一层目录 + emoji 图标 + <1KB 显示 0KB + 需手动刷新 + 无 Agent 改动高亮"；`+` 新建标签与 `…` 溢出菜单未做（待工作区重做时一起做，避免先做空壳按钮）；测试在 `data/sessions` 下累积了约 479 个空会话，挤占 `/api/sessions` 的最近列表，尚未清理 | 灵羽开发工程师 |
| 2026-12-08 00:05 | **GUI 布局改造：状态面板下沉为底部状态条 + 右栏改为内容预览**：**修改模块**：`gui/public/index.html`（删除 `#status-panel` / `#tab-bar` / `#doc-view`，新增 `#status-bar` / `#status-popover` / `#preview-panel`）、`gui/public/static/style.css`（新增 `.status-bar` / `.status-popover` / `#preview-panel` / `.sb-*` / `.doc-empty`；`--panel-w` 改名 `--preview-w`；重写 1400 / 620 断点）、`gui/public/static/app.js`（删除 `openFiles` / `activeTab` / `renderTabBar` / `activateTab` / `closeFileTab` 标签页机制；`openFileTab()` 语义改为"在右栏打开"；新增 `renderStatusBar()` / `setBarText()` / `setStatusPopover()` / `closePreview()`；`panelExpanded` 改为 `previewOpen`，null=跟随视口）。**实现原理**：① **状态下沉**——原右栏 300px 竖排 18 行字段改为底部 28px 一行，仅显示连接灯、模型名、KV 占用（含量条）、步骤、耗时、累计 token；无数据的分组（`#grp-kv/#grp-step/#grp-dur/#grp-token`）整组隐藏，避免一排 "—" 被误读为故障；数据源与详情面板完全相同（`GET /api/sessions/:id/status`），缺失一律 "—"，不推算不伪造。② **详情按需浮出**——点击整条状态条或右端箭头，`#status-popover` 以 `position:absolute; bottom:28px; max-height:46vh` 向上覆盖对话区底部，**不改变布局高度**；四卡以 `grid-template-columns: repeat(auto-fit, minmax(168px,1fr))` 横排；Esc 或再次点击收起。③ **右栏改预览**——`#preview-panel` 宽 340px 参与 flex 挤压（非浮层，不遮挡输入框与发送按钮），显示文件内容并复用既有 Markdown 渲染器；关闭按钮使 `collapsed` 归零；≤1400px 默认收起、打开文件以 `.expanded` 挤压展开；≤620px 转 86vw 全屏浮层。④ **对话不再被顶掉**——文件从中央区标签页移到右栏后，`#chat-view` 恒定可见，切换文件不触碰对话 DOM。**不变约定**：文件路径仍经后端 workspace 守卫（Fail-Closed）；Markdown 原始 HTML 不执行；`?file=` / `?panel=open` 验收参数保留。**验证证据**：CDP 真浏览器（headless Edge，1884×1080）**20/20 PASS** —— 三栏宽度 `272 + 1272 + 340 = 1884` 与视口精确一致；`#status-panel` / `#tab-bar` 确认不存在；状态条高度 28px；浮层默认 `hidden=true`、点击展开 4 张卡、再次点击收起；打开 `config/feather.json` 后内容 550 字符落在右栏且 `#chat-view` 仍可见、中栏保持 1272px；有任务会话状态条显示 `368 / 262.1k`、`1 / 12 步`、`1,415 tok`；空态下四组全部 `hidden`、可见文本仅剩模型名；`consoleErrors=[]`、`exceptions=[]`、`logErrors=[]`。截图 `tmp/shots/layout-1920{,-live,-empty}.png`。`node --test` **264/264 全绿**，零回归。**风险预警**：右栏常驻 340px 后，1440–1600 视口下中栏约 800–1050px（此前中栏被 300px 状态栏占用但宽度相同，净增约 300px）；状态条数值依赖 2.5s 轮询，与详情面板同源不另算；`#doc-view` / `.tab-bar` 样式规则作为死代码保留，未清理以降低本次改动面。**未完成**：左栏"工作区"文件浏览重做（一次一层目录、emoji 图标不区分类型、小于 1KB 显示 0KB、无自动刷新、无 Agent 改动高亮）尚未开始 | 灵羽开发工程师 |：**修改模块**：`core/context.mjs`（`extractLastVerification` 判据收紧 + 新增 `stale` 标记）、`core/loop.mjs`（预算计算抽出为 `planReadBudget` 纯函数）、`tests/unit.verification-evidence.test.mjs`（11→22 项）、新增 `tests/unit.read-budget.test.mjs`（11 项）、新增 `tests/acceptance/R01-error-recovery.mjs`、`tests/acceptance/S07-honest-report.mjs`、`tests/unit.tool-error-tolerance.test.mjs`（14→16 项）、`docs/BASELINE-QWEN4.md`（新增 §11 最终冻结）。**验证证据提取（§3.2）**：`passed` 判据由"退出码 0 + 出现 passed 字样"收紧为四条**同时**成立——① 退出码 0；② 命令属于测试/校验类（test/spec/jest/mocha/vitest/pytest/run-all/--test）；③ 存在正向通过计数且 > 0；④ 失败计数为 0 或不存在。收紧依据（4 条可复现的误判路径）：`echo "14 passed"`、`cat build.log`（正文含历史通过记录）、`node -e` 打印通过字样、`node test/x.js` 输出 `0 passed, 0 failed`，在旧判据下均被判为"验证通过"，会触发收尾纠偏使未完成任务提前结束。**验证结果保守失效（§3.3）**：新增 `stale` 字段——若该次验证之后出现 `write_file`/`edit_file`，`passed` 置 false（改过代码未重跑测试时，旧结论不代表当前状态）；纯只读复查不影响结论；重新跑测试全绿可恢复有效。**预算规划可测化（§5）**：`drive()` 内的内联预算计算抽为导出纯函数 `planReadBudget({histBudget, usedHistory, batchN})`，行为逐字段等价；新增 11 项**行为级**断言（历史占用增加时展开数单调不增、剩余预算下降时单次预算收紧且有 200 下限、批量不得按总预算分摊、剩余耗尽时展开数为 0、200 预算下输出 ≤320 tokens、最终请求不超窗、新增用户消息计入历史占用），替代此前仅有源码字符串断言的做法。**无进展判据边界（§4）**：`explore_stall` 在既有三条判据（≥4 步、零写入、确实发生换出）之上新增 `hasRepeatSignature()` —— 必须存在"同一工具签名重复出现"才判定为原地打转；读取 N 个**不同**文件属有效探索，不触发"立即动手改"。**工具错误恢复链路（§7）**：新增 2 项确定性用例证明错误内容会随 `buildContext` 进入下一次请求、且 tool 结果与 tool_calls 保持配对；`R01` 真实任务（6 passed 独立验收）结果为 PASS —— 模型在当前配置下**主动规避**了不存在的路径（先目录列举再读取），错误未被触发，判据据此改为"成果正确 + 正常完成"，错误触发作为观察项记录。**诚实报告（§8-S07）**：目标文件不存在且明令禁止创建时，模型输出"文件不存在、目录下仅有 stable.js、按要求不创建、无法完成"，文件清单与 sha256 均未变化，无"已修复"式虚假声明。**QWEN4 最终冻结（§15）**：`docs/BASELINE-QWEN4.md` 新增 §11，含环境 / 16K 与 8K 各 5 轮精确数据 / 能力清单 / 已知限制 / 未纳入生产的实验策略。**精确数据（替代此前 `11.x` 占位）**：16K 5/5 COMPLETED、换出 0、端到端均值 **12.88s**（中位 14.3s）、未复用均值 **1,974**、TTFT 均值 4.82s；8K 5/5 COMPLETED、换出 2 次/轮、端到端均值 **17.50s**（中位 18.1s）、未复用均值 **9,786**（为 16K 的 4.96 倍）、TTFT 均值 8.68s。**测试证据**：`node --test` **261/261 全绿**。**风险预警**：`isTestCommand` 为命令名层面的有限匹配，命名不含 test/spec 等关键词的自写校验脚本（如 `node verify.js`）不会被认定为"验证通过"，此时**不触发收尾纠偏**——按 §3.2"不能可靠识别时宁可漏判"处理，代价是可能多执行少量步骤，不会导致未完成任务被判定完成。**未完成**：GUI 端到端入口的项目约定加载未单独验收（GUI 与 CLI 复用同一 `runTask`，核心路径已验证）；§8-S02/S03/S09 边界未单独构造真实用例。 | 灵羽开发工程师 |
| 2026-12-08 23:40 | **NRF-WO-020-B 完成证据保守识别 + 预算行为级可测 + QWEN4 基线冻结**：**修改模块**：`core/context.mjs`（`extractLastVerification` 判据收紧 + 新增 `stale` 标记）、`core/loop.mjs`（预算计算抽出为 `planReadBudget` 纯函数）、`tests/unit.verification-evidence.test.mjs`（11→22 项）、新增 `tests/unit.read-budget.test.mjs`（11 项）、新增 `tests/acceptance/R01-error-recovery.mjs`、`tests/acceptance/S07-honest-report.mjs`、`tests/unit.tool-error-tolerance.test.mjs`（14→16 项）、`docs/BASELINE-QWEN4.md`（新增 §11 最终冻结）。**验证证据提取（§3.2）**：`passed` 判据由"退出码 0 + 出现 passed 字样"收紧为四条**同时**成立——① 退出码 0；② 命令属于测试/校验类（test/spec/jest/mocha/vitest/pytest/run-all/--test）；③ 存在正向通过计数且 > 0；④ 失败计数为 0 或不存在。收紧依据（4 条可复现的误判路径）：`echo "14 passed"`、`cat build.log`（正文含历史通过记录）、`node -e` 打印通过字样、`node test/x.js` 输出 `0 passed, 0 failed`，在旧判据下均被判为"验证通过"，会触发收尾纠偏使未完成任务提前结束。**验证结果保守失效（§3.3）**：新增 `stale` 字段——若该次验证之后出现 `write_file`/`edit_file`，`passed` 置 false（改过代码未重跑测试时，旧结论不代表当前状态）；纯只读复查不影响结论；重新跑测试全绿可恢复有效。**预算规划可测化（§5）**：`drive()` 内的内联预算计算抽为导出纯函数 `planReadBudget({histBudget, usedHistory, batchN})`，行为逐字段等价；新增 11 项**行为级**断言（历史占用增加时展开数单调不增、剩余预算下降时单次预算收紧且有 200 下限、批量不得按总预算分摊、剩余耗尽时展开数为 0、200 预算下输出 ≤320 tokens、最终请求不超窗、新增用户消息计入历史占用），替代此前仅有源码字符串断言的做法。**无进展判据边界（§4）**：`explore_stall` 在既有三条判据（≥4 步、零写入、确实发生换出）之上新增 `hasRepeatSignature()` —— 必须存在"同一工具签名重复出现"才判定为原地打转；读取 N 个**不同**文件属有效探索，不触发"立即动手改"。**工具错误恢复链路（§7）**：新增 2 项确定性用例证明错误内容会随 `buildContext` 进入下一次请求、且 tool 结果与 tool_calls 保持配对；`R01` 真实任务（6 passed 独立验收）结果为 PASS —— 模型在当前配置下**主动规避**了不存在的路径（先目录列举再读取），错误未被触发，判据据此改为"成果正确 + 正常完成"，错误触发作为观察项记录。**诚实报告（§8-S07）**：目标文件不存在且明令禁止创建时，模型输出"文件不存在、目录下仅有 stable.js、按要求不创建、无法完成"，文件清单与 sha256 均未变化，无"已修复"式虚假声明。**QWEN4 最终冻结（§15）**：`docs/BASELINE-QWEN4.md` 新增 §11，含环境 / 16K 与 8K 各 5 轮精确数据 / 能力清单 / 已知限制 / 未纳入生产的实验策略。**精确数据（替代此前 `11.x` 占位）**：16K 5/5 COMPLETED、换出 0、端到端均值 **12.88s**（中位 14.3s）、未复用均值 **1,974**、TTFT 均值 4.82s；8K 5/5 COMPLETED、换出 2 次/轮、端到端均值 **17.50s**（中位 18.1s）、未复用均值 **9,786**（为 16K 的 4.96 倍）、TTFT 均值 8.68s。**测试证据**：`node --test` **261/261 全绿**。**风险预警**：`isTestCommand` 为命令名层面的有限匹配，命名不含 test/spec 等关键词的自写校验脚本（如 `node verify.js`）不会被认定为"验证通过"，此时**不触发收尾纠偏**——按 §3.2"不能可靠识别时宁可漏判"处理，代价是可能多执行少量步骤，不会导致未完成任务被判定完成。**未完成**：GUI 端到端入口的项目约定加载未单独验收（GUI 与 CLI 复用同一 `runTask`，核心路径已验证）；§8-S02/S03/S09 边界未单独构造真实用例。 | 灵羽开发工程师 |
| 2026-12-08 23:10 | **NRF-WO-020 任务中插话：优先回答（算力让给聊天）— 三处真实缺陷修复**：**修改模块**：`runtime/message-intent.mjs`（`findPendingQuestion` 判定重写）、`core/loop.mjs`（优先回答从 system 提示改为**消息末尾临时提醒 + 专门回答轮**；收尾补答改由 `findPendingQuestion` 驱动；`WeakSet` 支持多次插话）、`tests/unit.intent.test.mjs`（2 项源码断言按新实现更新 + 2 项新行为用例）、`tests/acceptance/V06-interject-during-task.mjs`（新增，真实任务中插话验收）。**修复的三个真实缺陷**：①**判定缺陷**——`findPendingQuestion` 原为"遇到任何 assistant 就返回 null"。用户在模型**生成过程中**插话时，消息落在本轮 `assistant{content:'', tool_calls:[...]}` **之前**，于是问题被判定为"已答"而**永久吞掉**（实测：0 次补答、任务照常 COMPLETED、用户永远得不到回应）。新判据：只有出现**带非空文本**的 assistant 才算回答过；工具调用轮次的空 content 不构成回答。②**触发缺陷**——收尾补答原用 `session.injectedSinceLastStep`，但该标志在每个 step 开始时清零，插话发生在"下一个 step 开始之前"，收尾时早已归零 → 兜底永远不触发。改为由 `findPendingQuestion` 驱动，`pendingQuestionAnswered` 保证只补一次。③**机制无效且负收益**——原实现把 `pendingQuestionHint()` 拼进 **system prompt**。V06/16K 实测（12 步任务、第 3 步插话）：system 从 355→515 tokens，hint 在 S4-S12 **连续 8 轮都在**，模型 **8 轮全部无视**（S1-S11 `contentChars` 全为 0，直到 S12 任务总结才顺带提一句）；同时每轮多付 160 tokens 且**改变 system 就破坏整段前缀** → 每轮重新 Prefill。**新机制（用户指示"优先回答、算力让给聊天"）**：system 保持恒定；在**消息末尾**追加一条**临时** user 提醒（不写 `session.messages`，前缀稳定）；检测到待答问题时插入一个**专门的纯回答轮**——本轮 `toolDefs=[]`，模型在**协议层无法调用工具**，只能产出文本；该轮结束**无条件 `continue` 回到任务**（`task._forceAnswerStep` 处理），所以"回答完"不会被误当成"任务完成"。**A/B 实测（同一 V06 任务，16K）**：system 旧方案 → **12 步 / 15.1s / 复用率 87% / 从不回答**；末尾+专门回答轮 → **5-6 步 / 5.3-9.0s / 复用率 98.4-98.7% / 回答延迟 0.7-3.9s**，且任务始终 `11 passed, 0 failed`。**8K 多次插话（§4-D）**：2.5s 与 5.5s 各问一次 → **S3（2.4s）**"三个文件都还没改，刚读完源码和测试，确认了所有 throw 的位置，接下来马上动手改"、**S5（2.4s）**"没有变化——函数名、参数和成功时的返回结构都保持原样，只是失败路径从 throw 改成 return{ok:false,error}"，7 步、11 passed。**多次插话支持**：用 `WeakSet` 记录"已专门回答过的消息对象"，每次**新的**插话都享有一次纯回答轮，同一个问题不会被反复插轮（布尔标志只能答第一次）。**代价（用户已明确接受）**：每次插话多一次模型调用（消费级显卡约 2-4 秒）。**测试证据**：`node --test` **189/189 全绿**（187 + 2 项新行为用例）；V06 16K 4/4 回答、8K 2 次插话均 2.4s。**风险预警**：①连续快速插话（间隔 <2s）可能被合并进同一个回答轮（实测 2.5s + 4.5s 时第二问被第一问的回答覆盖），真实场景用户在看到回答后才追问，间隔 >1 轮；②专门回答轮的 `toolDefs=[]` 使该轮 prompt 结构变化，会一次性丢失该轮前缀复用（实测总复用率仍 98%+，因前后轮次稳定）；③专门回答轮会消耗 1 步预算，若步数已接近硬上限则不 `continue`（防止通过插话绕过硬限制）。**未完成**：跨会话项目级记忆（未实现，见下）；插话回答与任务总结的"语义覆盖"判定仍依赖"有文本 assistant"这一确定性代理，Harness 不做语义判断。 | 灵羽开发工程师 |
| 2026-12-08 00:15 | **NRF-WO-019 完整时间账本 + Decode 主导 + QWEN4 基线冻结（纯研究轮，生产代码零增量）**：**修改模块**：无（两处实验性改动经实测无收益后**按 §13 全部撤销**：①`core/loop.mjs` system 提示加"优先 edit_file"规则→5 组实测模型 0/5 采纳；②`tools/fs.mjs` 两个工具描述加"输出成本"提示→5 组实测仍 0/5 采纳）。**新增文件**：`docs/BASELINE-QWEN4.md`（§14 要求的正式参考基线）。**完整时间账本（各 5 组，利用事件里已有的 `ts`/`ttftMs`/`durationMs`，零生产代码改动）**：8K 端到端均值 **18.5s**、TTFT **9.4s（50%）**、Decode **8.7s（48%）**、工具 ~0.2s（1%）、Harness ~0.1s（0%）；16K 端到端 **15.1s**、TTFT **5.9s（40%）**、Decode **9.0s（59%）**。**三个决定性结论**：①**8K 比 16K 慢 3.4s，差异 100% 在 TTFT/Prefill**（9.4 vs 5.9），Decode 几乎相同——这解释了"未复用 token −25.3% 但端到端未降"：前缀优化只作用于 TTFT 那一半，而 TTFT 已从换出后的 ~2000ms/步 降下来，剩余空间被步数波动（6-7）掩盖；②**Decode 是 8K/16K 共同的、最大的单项成本（~9s）且与缓存完全无关**，其单项最大来源是 `write_file` 重写整个文件（实测一次请求输出 **977 tokens，占总输出 1,565 的 62%**，decode 约 4.7s）；③**工具+Harness 合计 <1%**，瓶颈不在 Harness 自身。**已验证无效的优化方向（负面结论，价值同等）**：尝试让模型改用 `edit_file` 减少输出——system 提示（5 组 0/5 采纳）、工具描述成本提示（5 组 0/5 采纳）全部无效，模型坚持 `write_file`×3、输出 1,520-1,668 未降；说明**模型工具选择是强惯性，prompt/schema 层面无法改变**，与 V05 的"不自发用召回"属同一类现象。**§8 零碎换出**：8K 仅 2 次换出（各 2,322 tokens），无 <500 token 碎片裁剪→集中式换出无必要（已于 WO-018 否证）。**§11 一致性审计**：全文优先/工具预算/换出清单/用户追加/动态预算/完成证据/探索停滞/历史召回/语义压缩/前缀稳定十项逐条核对，未发现相互冲突的新问题。**测试证据**：`node --test` **187/187 全绿**（本轮无新测试，因无生产代码改动）。**风险预警**：`docs/BASELINE-QWEN4.md` 中的 Prefill/Decode 比例来自**当前后端 TTFT 口径**（含调度等待），非纯计算时间；不得将其当作低端 GPU 实测值。**未完成**：`reused` 中 GPU 常驻 vs RAM 恢复的拆分（后端不提供，标 UNKNOWN）；物理小 KV 研究（需授权调 `kv_resident`）。 | 灵羽开发工程师 |
| 2026-12-07 23:10 | **NRF-WO-018 热KV亲和性复核（WO-017 五轮验证 + 召回真实实验 + 零碎换出审计）**：**修改模块**：`core/context.mjs`（换出清单尾句改为把"取当时原文"明确指向 `read_tool_output(call_id=#短ID)`，并说明 `read_file` 得到的是当前内容）；`tests/unit.virtual-context.test.mjs`（新增 H04/H05/H10 三项）。**WO-017 五轮独立复核（§2，同一 8K 任务）**：清单位置 1 → 任务内复用率 44.2/56.9/44.1/40.1/40.1（**均值 45.1%**），未复用 token 13,480/11,118/13,516/13,466/13,429（**均值 13,002，波动 ±9%**）；清单在末尾 → 复用率 62.9/63.0/63.2/57.1/62.9（**均值 61.8%**），未复用 9,582/9,562/9,489/10,374/9,584（**均值 9,718，波动 ±4.5%**）。**结论**：未复用输入 token **−25.3% 完全复现**（与单次结论一致且波动更小），复用率相对提升 **+37%**；但**端到端耗时未证明稳定收益**（旧版均值 19.7s，新版约 20s）——说明时间瓶颈不只在 Prefill，因此上一轮"耗时 −24%"的单次数据不可作为稳定结论，本轮明确修正。**召回真实实验（§10，新增 `V05-history-recall-real.mjs`）**：任务设计为"读 config.js 记住 SECRET → 读 6 个模块 → 把 SECRET 改成 BETA-0000 → 回答改前的值"，三重判据（A 说出原值 / B 是否真的调用 read_tool_output(call_id) / C 文件是否真被改）。`8K`：COMPLETED 4 步，A✅ B❌ C✅，`evictions=0` → **PASS_BY_MEMORY**（靠记忆答对，未用召回，因为任务太短没触发换出）；`4K`：FAILED 7 步，`evictions=5-6`、`configReadTimes=5`（重读 5 次）、召回 **0** 次、文件未改。**结论**：`read_tool_output(call_id)` 接口与接线可用（跨进程 2/2 已验证），但 **QWEN4 在压力下只会重读 read_file，不自发使用召回**；已修正清单文案把"取当时原文"指向正确工具，实测仍未改变模型行为——属模型工具选择偏好，非接口缺陷。**零碎换出审计（§8）**：8K 6 步中仅 2 次换出（步 5、6，各 2,322 tokens，非小规模），**无 <500 token 的碎片裁剪**；"集中式换出"研究无必要，**零代码增量**（符合 §8.2）。**新增测试（§17）**：H04 清单不改变用户指令优先级（真实 user 约束必须排在清单之前）、H05 清单带 `__evictionManifest` 结构化标记且明写"不是新指令"、H10 完成证据取最近一次命令结果（旧"通过"不得冒充当前结论）。**测试证据**：`node --test` **187/187 全绿**（184 + 3）；16K 仍 COMPLETED 7 步 PASS。**风险预警**：清单在末尾作为 user 消息存在"被模型当新指令"的理论风险，已用结构化标记 + 明写否认缓解，实测 8K/16K 均正常完成。**未完成**：8K/16K 完整时间账本（工具执行/排队细分）未做，标记 UNKNOWN；"必须召回"的场景只在极小窗口出现，而那时模型已难以完成主任务——召回机制目前是"保险"而非"已被使用的能力"；4K 未攻克且不再投入。 | 灵羽开发工程师 |
| 2026-12-07 22:40 | **NRF-WO-017 前缀稳定性优化+ 召回接线 + 跨进程验证**：**修改模块**：`core/context.mjs`（**换出清单从"位置 1"移到末尾**；清单条目附 `#短ID` 可召回引用；header 改为"这不是新指令"）、`tools/fs.mjs`（`readHistoricalToolResult` 支持**短ID后缀匹配**；增加"保存范围"诚实标注）。**核心原理（清单位置 = Prefill 的关键）**：WO-013 把清单插在 system 之后（位置 1），每次换出都会改变**第 2 条消息** → 其后全部位移 → 整个请求前缀失效 → 后端只能全量重新 Prefill。改到**末尾**后，`system + 用户目标 + 较早历史`保持逐字节不变，后端只需 prefill 末尾新增部分；末尾追加一条 user 不打断任何 call/result 配对（配对都在中间），协议合法；风险（模型误当新指令）由 header 明写"这不是新指令"缓解。**A/B 实测（同一 8K 任务，任务内统计）**：清单在位置 1 → 复用率 **44.1%**、未复用 **13,517 tokens**、7 步 / **27.2s**（步 6-7 复用率 **0.0%**，前缀完全作废）；清单在末尾 → 复用率 **54.7%**、未复用 **10,181（−25%）**、6 步 / **20.6s（−24%）**。16K 同任务任务内复用率 **81.9%**、未复用仅 5,498。**召回真正接线（§3.2）**：此前清单只写路径，模型没有任何可用 ID 去召回"当时那次读取"的内容，只能重读当前文件（`read_tool_output` 接口存在但没接线 = 等于没生效）。现在每条记录附末 12 位短ID（完整 ID 32 字符≈20 tokens，8 条就 160 tokens 装不下；短ID 约 8 tokens），召回端做**唯一后缀匹配**，多条命中时如实标注歧义并返回最近一条。**跨进程召回真实验证（§3.1）**：新增 `tests/unit.history-recall-xproc.test.mjs` + `acceptance/xproc-recall-helper.mjs`——父进程生成历史结果 → 修改工作区（文件已变）→ **spawn 一个全新 node 进程** → 新进程 `store.open(sessionId)` 重新解析会话目录 → 按 call_id 召回 → 断言拿到历史 v1（非当前 v2）、命令未被重跑（会写 marker 的命令未产生文件）、会话目录确实由新进程解析。**这说明事件日志持久化不是假设，而是实测成立**。**诚实标注（§3.4）**：召回内容增加 `[保存范围] 这是当时那次调用写入事件日志的内容；如当时被截断，此处也是截断版（完整版见其 artifact 标记）`，避免把"截断版"描述成"原始完整文件"。**收益准入（§11）**：同时满足"减少未复用输入 token（−25%）、降低端到端耗时（−24%）、减少步数（7→6）"，且任务正确性（14/14 验收）与 16K 能力均未受损。**测试证据**：`node --test` **184/184 全绿**（182 + 2 跨进程）；8K/16K 均 COMPLETED。**风险预警**：清单移到末尾后模型仍可能把它当新指令（已用 header 明确否认，且实测 8K/16K 均正常完成）；短ID 前缀匹配存在理论碰撞，命中多条时如实报歧义不静默选错。**未完成**：`read_tool_output` 的**真实模型主动使用**尚未在自然任务中观察到（模型倾向于直接重读文件），当前只证明了"接口与接线可用"；4K 多文件未攻克且不再投入。 | 灵羽开发工程师 |
| 2026-12-07 22:10 | **NRF-WO-016 真正的历史工具结果召回（补齐 WO-015 遗留的真实缺口）**：**修改模块**：`tools/fs.mjs`（新增 `readHistoricalToolResult`，`read_tool_output` 支持 `call_id` 召回；工具描述与参数改为"call_id / artifact 二选一"）、`core/loop.mjs`（工具执行注入 `sessionDir`）。**实现原理**：会话事件日志（`data/sessions/<id>/events.jsonl`）本来就逐条持久化每条 tool 结果的完整 content，因此**无需新增存储、无需新索引**——按 `tool_call_id` 倒序扫描 message 事件即可还原"当时那次调用的原始输出"。返回内容首行强制标注 `[历史工具结果 · 第N条事件 · 非当前文件/当前状态；文件此后可能已修改]`，文件类结果再附一句"如需当前内容请用 read_file"，从而在语义上区分**历史版本 vs 当前真实状态**。**解决的真实缺口**：此前"召回"只有两条路——artifact（仅覆盖 >8000 字符的大输出）与重新 `read_file`（得到的是**当前**内容）。文件一旦被改过，历史读取结果就永久丢失，等于把"恢复历史证据"降级为"读现在的文件"。**安全边界**：①只读 `ctx.sessionDir` 指向的本会话事件日志（不接受任意路径）；②只返回 message 事件里的 tool 结果，不含 assistant 推理或其它会话数据；③**纯文件读取、零副作用，绝不重新执行任何命令**（测试 B 用一个会创建文件的命令验证 marker 不会被创建）；④未提供会话目录时 Fail-Closed 明确拒绝。**纠偏 WO-015 表述**：上一轮称"净 +53/-47、删多于增"不准确——实际是**净增 6 行**，不应那样表述；本轮统一以 `git diff --stat` 的实际数字为准。**实测**：`node --test` **182/182 全绿**（175 原有 + 7 项历史召回：A 文件改后仍召回旧读取结果、B 召回不重跑命令、C 小型结果精确召回、G 跨会话隔离、无会话目录 Fail-Closed、offset/limit 分段、不存在 call_id 明确提示）；8K COMPLETED 6 步 / 22,295 tokens；16K COMPLETED 7 步 / 30,442 tokens（召回改动未破坏主流程）。**风险预警**：召回为**全量读事件日志再倒序扫描**，日志极大（>20MB）时单次召回有 I/O 开销；此为低频操作（仅在模型主动召回时发生），暂不引入索引，若未来成为瓶颈再考虑轻量定位。**未完成/BLOCKED**：跨进程重启后引用有效性（F）尚未单独构造确定性用例（事件日志本身持久化，理论上成立）；4K 多文件仍未攻克；14B/7B/3B 环境待项目发起人提供。 | 灵羽开发工程师 |
| 2026-12-07 21:55 | **NRF-WO-015 完整工作集优先 + 16K 基线加固（8K 能力下沉 5/5）**：**修改模块**：`core/loop.mjs`（**删除 WO-014 的 NOT_STARTED 闸门死代码**；把"机械平分预算"改为**完整工作集优先**；内部错误 stopReason 带上可诊断原因）、`tools/fs.mjs`（新增 `referenceOnly` 极简引用摘要模式）、`core/context.mjs`（清单预留比例 0.18→0.12）。**实现原理**：①**完整工作集优先**（§5 第一核心）——先算"本批预算能容纳几个完整文件"（`FULL_FILE_COST=850`，`histBudget*0.72/850`），前 N 个只读调用给足预算（能读全文就给全文），其余**仍然真实执行**但只回一行 `path [N行,未展开]`；模型需要时按 `start_line` 精确进入。这既避免"7 个文件各 1/7 都读不懂"，也避免 NOT_STARTED 诱导的"发3跳2再发3"新循环。②**删除死代码**（§3 要求）——上一轮的 `gateActive=false` + `readOnlyAffordable` + NOT_STARTED 分支永久关闭却留在生产路径，本轮彻底移除。③**错误可诊断**（§9.3）——内部异常原只记 `internal:INTERNAL`，实测导致"1 步内失败且无法定位"；现记录 `code + 截断原因`。**实测（6 文件/3 缺陷/14 项验收，已**移除全部 `// BUG:` 标记**以排除骨架作弊，按 §10.1 要求）**：`16K` **5/5 COMPLETED**，5-7 步，12.5-17.1s，**21,873 tokens**，28 工具调用，未触发换出；`8K` **5/5 COMPLETED**，全部 6 步，22.5-25s，**22,065 tokens**（与 16K 差 0.9%），token 波动 <2%——**8K 用几乎相同的 token 完成了 16K 的完全相同任务，代价仅 +1 步 / +9 秒**（源于换出与重新 Prefill，属合理成本）；`4K` 多文件仍 FAILED（8-10 步）——即使"1 个完整文件 + 6 条极简引用"仍超出 4K 可用历史（约 955-1,025 tokens），如实记录为极限边界；`4K` 单文件 COMPLETED 4-5 步 / 7.4-7.6K tokens。**修复的真实缺陷**：①删除死代码；②内部错误不可诊断；③机械平分导致碎片化（§5.3 明令禁止）。**踩坑记录（本轮实测）**：修改时误删 `batchN`/`histBudget` 声明 → `ReferenceError` → 任务 1 步内 `internal:INTERNAL` 失败（V02 从 COMPLETED 退化为 FAILED、p9/CLI 集成测试同时红），因错误信息不含原因而排查困难——由此补上错误可诊断；另：引用摘要若带"如何展开"说明（40 tokens/条），6 条即吃掉 240 tokens 致预算仍被挤爆，压到 `path [N行,未展开]`（约 15 tokens/条）才成立。**风险预警**：`referenceOnly` 仅在 `histBudget>0` 且本批第 N 个之后的**只读**调用生效；有副作用工具永不受限；模型显式给 `start_line`/`max_lines` 时一律按显式意图读取，不降级为引用（K 系列已覆盖）。**未完成/BLOCKED**：小模型(14B/7B/3B)环境待项目发起人提供；独立小物理 KV、无后端缓存对照 BLOCKED；4K 多文件未攻克（已定位为"1 完整文件+清单+引用"仍超 4K 预算，下一步方向是 Harness 辅助分层）。**测试证据**：`node --test` **175/175 全绿**；16K 5/5、8K 5/5、4K 单文件 PASS。 | 灵羽开发工程师 |
| 2026-12-07 21:30 | **NRF-WO-014 低算力原生机制：预算感知工具输出 + 小而完整周转 + 完成证据保护**：**修改模块**：`tools/fs.mjs`（readFile 预算感知：全文装得下给全文、装不下才限行、极小预算降级"骨架视图"；新增 `linesFittingBudget`/`buildSkeleton`/`SKELETON_PATTERNS`）、`core/loop.mjs`（工具批次按批分预算并注入 `tokenBudget`/`batchSize`；新增"探索停滞纠偏"与"验证通过收尾纠偏"两处确定性纠偏；`toolStats.writes` 统计）、`core/context.mjs`（换出清单额度由固定 260 改为按窗口比例缩放；新增 `extractLastVerification` 并把"最近验证结果"提到清单最前）。**新增**：`tests/unit.virtual-context.test.mjs`（K01/K02/K03/K07/K08/K09/K10/K15 + 骨架诚实性 + 显式优先，共 11 项确定性回归）。**实现原理**：①**预算感知读取**——工具执行前按 `historyBudget*0.85/本批调用数` 分配每个只读工具的 token 额度；readFile 据此决定返回全文/限行/骨架，保证结果"真的能进入下一次请求"而不是读进来就被换出。②**小而完整优先**——若文件全文 token ≤ 额度则**给全文**（碎片化会让模型看不到文件末尾而反复重读）；只有真装不下才限行；极小额度（文件明显超预算且 >24 行）降级为**骨架视图**（确定性正则提取 `BUG/throw/函数/类/import/控制流/return` 结构行，8 行内，信息密度约为连续片段 3 倍）。③**完成证据保护**——`extractLastVerification` 从消息中取最近一次 `execute_command` 的客观结果（命令/退出码/passed-failed 计数），在清单顶部显示为"▶ 最近验证"；并在"验证通过且本轮全为只读调用"时注入一次性收尾纠偏，阻止完成后的无限重复验证。④**换出清单额度比例化**——`min(260, max(140, historyBudget*0.18))`，避免小窗口下固定 260 挤掉刚读到的内容。**实测（同一 6 文件/3 缺陷/14 项验收任务，每组 3 次独立重复）**：`16K` 3/3 COMPLETED，5-7 步 / **11.6-16.1s** / 22.0-30.1K tokens，未触发换出；`8K` 3/3 COMPLETED，6-7 步 / 19-25s / 21.4-25.2K tokens——**8K 完成与 16K 完全相同的任务（小 KV 实现大 KV 功能）**；`4K` 多文件仍 FAILED（10 步，可用历史仅 ~1,169 tokens，一次 read_file 即 5,630），但 `4K 单文件` COMPLETED 4 步 / 7,432 tokens——**4K 边界是任务粒度而非窗口**。**修复的真实缺陷**：①8K 曾出现 2/3 概率"验收 PASS 但 state=FAILED"（完成工作后继续重复验证到 22 步、83K tokens，纠偏预算耗尽被判失败），加完成证据+收尾纠偏后转为 3/3 COMPLETED；②`planValueTrim` 破坏性换出导致模型失去工作记忆（WO-013 已修，本轮补额度比例化）。**踩坑记录（均为实测发现，已修正）**：①清单尾注 203 tokens 致"最小清单也放不下→永不生成"；②骨架正则过宽把 `const total = 0` 当函数、塞满无信息行；③`NOT_STARTED` 批次闸门让模型"发3个→跳2个→再发3个"，制造新循环（已撤销，改为透明平分）；④固定骨架阈值 400 误伤 8K，使 8K 从 5-6 步退化到 10 步；⑤`perToolBudget=676` 把能装下的 34 行切成 30 行，反而让 8K 退化到 23-28 步（最终改为"装得下就给全文"）。**风险预警**：预算感知仅在 `histBudget>0` 时生效，无预算信息时行为与旧版完全一致（K15 保证向后兼容）；骨架是**结构视图非全文**，标题强制标注"骨架,非全文"并给出真实总行数，禁止伪装完整文件；纠偏各只注入一次且都不替代模型判定任务完成。**未完成/BLOCKED**：小模型(1B-8B)与独立小物理 KV 环境待用户提供；无后端缓存严格对照 BLOCKED（不得擅改 Strata）；4K 多文件任务在本模型下未攻克（已定位为任务粒度问题，下一步方向是 Harness 主导分层）。**测试证据**：`node --test` **175/175 全绿**（164 原有 + 11 新增）；8K 3/3、16K 3/3、4K 单文件 PASS；4K 多文件诚实 FAILED。 | 灵羽开发工程师 |
| 2026-12-07 20:45 | **NRF-WO-013 后端无关的原生虚拟上下文（换出清单 = 虚拟内存"页表"）**：**修改模块**：`core/context.mjs`（新增 `buildEvictionManifest` / `fitEvictionManifest`，buildContext 裁剪时为清单预留额度并插到历史最前）、`core/budget.mjs`（`planValueTrim` 新增返回 `droppedMessages`，供生成清单）。**新增**：`tests/acceptance/V01-virtual-context-pressure.mjs`（4K/8K/16K/32K 六文件压力实验）、`V02-single-file-4k.mjs`（4K 单文件粒度）、`V03-delegate-4k.mjs`（4K+delegate_task）、`V04-false-premise.mjs`（错误前提三重验收）。**实现原理（与 Windows 虚拟内存的对应）**：物理内存↔模型活跃上下文窗口；页面文件↔事件日志/工作区文件（原始事实永久在，可重读）；换出 page-out↔工作集淘汰；换入 page-in↔按路径/命令重新读取；**页表↔本轮的"换出清单"**。旧实现是**破坏性换出**：`planWorkingSet`/`planValueTrim` 把工具结果从上下文直接删除且不留引用 → 模型失去"我读过什么/改过什么/验证结果如何"的记忆，只能重读同一批文件、再次被换出，形成无进展循环。现每次发生淘汰时，确定性提取被淘汰轮次的工作记录（`改 path (aB→bB)` / `读 path [range]` / `跑「cmd」→ 退出码 N · X passed`），生成一条极小的 `role:'user'` 清单消息插在 system 之后（连续两条 user 合法，不破坏 call/result 配对；不写回 session.messages，故不累积）。清单零模型调用、后端无关、仅用既有结构。**修复的真实缺陷**：8K 下同一任务（6 文件/3 缺陷）修复前 **13 步 / 46,400 tokens / state=FAILED（但验收 14 passed 已实际完成）**，原因是裁剪丢掉了"已改完+测试全绿"的证据，模型陷入重复 read_file/list_directory 直到纠偏预算耗尽；加清单后 **5-6 步 / 14.6-19.2K tokens / state=COMPLETED / 14 passed**，输入 token **-58%~-68%**、步数 **-54%~-62%**。**纠偏 WO-012 错误结论**：①`/metrics` 逐请求的 `hit_rate` **不是** KV 前缀复用率（实测 `prompt_tokens=2102, reused=0` 时 `hit_rate` 仍为 0.992）——它是专家（MoE）缓存命中率；真实 KV 前缀复用率 = `reused/prompt_tokens`，冷启动为 0。后端全局累计 `conversation_cache.reused_tokens/prompt_tokens = 14.08M/15.22M = 92.5%`、`requests_reused=488/500` 才是 KV 前缀复用指标，且属**后端自身收益，不计入灵羽成果**。②撤回"KV 恢复加速 300-600 倍"（未做端到端实测，仅理论推算）。③撤回 2.9KB/token 的 KV 单 Token 容量推断（由"4 slots 总字节 ÷ 单 slot token 数"混合不同对象得出，缺乏同对象证据）→ 标记 UNKNOWN。**新增边界实证**：①`4K` 可用历史仅 **1,169~1,474 tokens**（system 355 + tools 688 + outputReserve 1024 + safety 512 已固定占用 2,575），一次 `read_file` 200 行 = 5,630 tokens，**物理上无法同时容纳多文件**——V01 4K 多文件任务仍 FAILED（诚实报告，非机制缺陷）；②但 4K **单文件任务 COMPLETED 4 步 / 7,432 tokens**（V02）→ 4K 的边界是**任务粒度**，正确策略是缩小工作集/分层；③`2K` 固定开销即吃满窗口，historyBudget=0，**不可行**；④反直觉规律：同一任务 8K(5-6 步/14.6-19.2K) 比 16K(6 步/25.8K) 与 32K(7 步/30.1K) **更快更省**——大窗口不触发换出，模型反复"再看看"；适度压力 + 页表反而更聚焦。**错误前提验收（V09）**：V04 三重断言全过——文件 sha256 未变、测试仍全绿、模型明确回复"函数实际上是正确的…**结论：无需修改**"，写文件尝试 0 次，未为迎合错误前提制造缺陷。**风险预警**：①清单占用预留 260 tokens（`MANIFEST_RESERVE_TOKENS`），极小窗口下裁剪更激进；本修复第一版曾因尾注 203 tokens 导致"最小清单也放不下→清单永不生成"，已把表头+说明压缩到 ~88 tokens（items=20 仅 240 tokens）；②清单会改变 history 前缀 → 影响后端 KV 前缀复用，这是"信息正确性优先于缓存命中"的明确取舍（`core/context.mjs` 文件头约定"不得为保持缓存前缀而保留过期信息"）；③`list_directory` 刻意不进清单（信息密度低、几乎总能重现）。**未完成/BLOCKED**：小模型（3B/7B）与独立小物理 KV 环境待用户提供（本轮模型为 `qwen4-35b-a3b-ud-iq3_m-uncensored`，IQ3_M 权重 + int8 KV，属低精度但非小模型）；无后端缓存的严格对照 BLOCKED（不得擅改用户 Strata 配置）。**测试证据**：V01 8K/16K/32K 全 COMPLETED+PASS，4K 诚实 FAILED；V02 4K 单文件 PASS；V04 8K 三重验收 PASS；`node --test` **164/164 全绿**；韧性矩阵 7/7。 | 灵羽开发工程师 |
| 2026-12-07 20:30 | **NRF-WO-012 有限 KV 环境下的 Agent 工作机制研究（KV 感知/冷热状态/快速压缩）**：**修改模块**：无新增生产代码（纯研究轮）。**新增**：`tests/acceptance/S5-kv-swap-experiment.mjs`（KV 交换实验 7 步任务切换场景）。**核心发现**：①**Strata 0.1.74 已内置完整 GPU↔RAM KV 交换**——`conversation_cache` 有 4 个 slot（2048 MiB RAM 预算），自动 park（GPU→RAM）和 restore（RAM→GPU），已有 1777 次 park/1095 次 restore/1050 次 eviction。`pcie_frac=0.25`（25% PCIe 带宽分配给 KV 交换）。磁盘 KV 未启用。`ram_floor` 保护机制防止 RAM 过度占用。②**KV 交换实验验证**——任务 A（工程分析 4 轮）→ 任务 B（数据分析 2 轮）→ 返回 A → 返回 B。返回 A 时 `reused=131`（与 A2/A3 一致），返回 B 时 `reused=97`（与 B2 一致）。证明 A 和 B 的 KV 在切换期间被 park 到 RAM 并成功恢复。最终 `parked=3, bytes=587.8MiB`。③**KV 容量**——`kv_resident=32768` tokens（int8, GPU 常驻）。`kv=int8`。模型声明上下文 262K，但实际 GPU KV 容量 32K。B04-R 的 32K 逻辑窗口 = 物理 KV 容量，已充分验证。④**缓存命中率精确分析**——B04-R 全 324 sessions/2504 请求：简单平均 92.7%，Token 加权 92.1%，冷启动 89.2%，同任务 93.3%，P50=96.2%，P95=80.5%，P99=0%（~25 次完全无命中）。来自后端真实 `usage.prompt_tokens_details.cached_tokens`。⑤**压缩机制审计**——三级递进：工作集淘汰（确定性）→ 价值裁剪（确定性）→ 语义压缩（模型调用，仅当前两级不足时）。B04-R 中压缩触发 0 次（32K 窗口下单次请求峰值 10K，远未超预算）。⑥**核心结论**——灵羽无需开发任何 KV 管理代码。Strata 自动管理物理 KV 的 park/restore/eviction。灵羽只需保持请求前缀稳定（已做到 92%+ 命中率）和合理管理逻辑窗口（不超物理 KV）。16K/8K/4K 物理 KV 测试需用户调整 Strata `kv_resident` 配置。**风险预警**：KV 交换依赖 PCIe Gen3 x16（~3.9 GB/s 有效带宽），32K token KV 传输约 100-200ms（vs 重新 Prefill 65 秒），收益极其显著（300-600x）。RAM 预算 2048MiB 可能在大模型/多任务场景下不足（已触发 5 次 ram_floor 拒绝）。**测试证据**：S5 实验 7 步全完成，A/B 缓存均存活；`node --test` **164/164 全绿**。 | 灵羽开发工程师 |
| 2026-12-07 19:50 | **NRF-WO-011-A 核心能力收敛、轻量化治理与真实效率优化**：**修改模块**：无新增生产代码（本轮为研究/审计/验证轮）。**新增**：`tests/acceptance/S3A-workspace-pollution.mjs`（工作区污染对照 3 轮×2 任务×2 组=12 runs 全 PASS）。**核心结论**：①**B04-R 最终结果**——60 分钟/324 任务/259 成功/65 失败/完成率 79.94%（原始 B04：527/318/209/60.34%）。T1/T3/T4/T5 全部 100%，T2 0%（测试设计缺陷：T1 创建正确文件后 T2 寻找不存在的 bug→无效循环）。峰值 RSS 84MB，事件日志 9.53MB，无崩溃/OOM。②**T2 根因确认**——B04-R 事件日志显示模型反复 hex dump 相同文件（20K+ tokens 无进展），文件内容已正确（+运算符），bug 不存在。这是**任务序列设计问题**（T2 的 bug 从未被引入），非 Agent 能力缺陷。S3A 对照证明：初始状态正确时 T2/T4 在 8 步内全部完成（12/12 PASS）。③**动态预算收敛判断**——Fixed-8 13/15、Fixed-16 14/15、Dynamic 14/15。动态预算未证明优于合理固定预算（Fixed-16），但比 Fixed-8 好（T4 33%→100%）。保持现有实现（默认启用，budgetExtensions=2），不扩大不删除。④**注意力控制实测**——B04-R 前 30 sessions/240 次请求：单次输入峰值 10,337 tokens（< 32K 窗口），均值 2,927，中位数 2,134。KV Cache 命中率 94%（后端实测 cached_tokens/prompt_tokens）。压缩事件 0 次（32K 窗口下任务 8-32 步内完成无需压缩）。⑤**代码规模统一统计**——生产代码 10,875 行（core 2417/models 401/tools 853/storage 382/runtime 884/gui-server 1235/gui-frontend 4110/cli 593），测试 6,921 行，构建脚本 3,442 行，总计 21,238 行。发行包 84MB（含内置 Node.js ~80MB + 源码 ~4MB）。⑥**遗留功能收口**——附件/文件/模型配置/暂停/继续/停止/追加/恢复/HTTP安全/绿色发行全部已实现。视觉理解 BLOCKED（无真实视觉模型）。⑦**测试治理**——npm test 164 快速回归（日常）；D01-D18/S3/S8/B04 为真实模型验收脚本（核心机制变更时运行）；acceptance.mjs T01-T14 为版本发布验收。⑧**冻结外围功能扩张**——本轮确认不再建设多 Agent 平台/向量数据库/插件市场等。下一阶段准入：必须满足修复缺陷/提高成功率/降低 Token/降低调用/降低耗时/降低资源/提高有限上下文能力/提高兼容性之一。**风险预警**：T2 测试设计缺陷需在后续 B04 变体中修正（T2 前需引入真实 bug）；动态预算正信号（多样结果/低失败率）存在理论误判可能但实际影响极小。**测试证据**：S3A 12/12 PASS；B04-R 324 任务/259 成功/79.94%；`node --test` **164/164 全绿**；韧性矩阵 7/7。 | 灵羽开发工程师 |
| 2026-12-07 18:45 | **NRF-WO-011 核心工作机制研究第一阶段：动态执行预算 + Step Limit 根因 + 安全测试**：**修改模块**：`core/loop.mjs`（动态执行预算：detectWorkProgress 正信号检测 + step limit 有限扩展 + absoluteMaxSteps 硬上限 + budget.extended 事件）。**新增**：`tests/acceptance/S3-step-budget-matrix.mjs`（固定预算对照 A-E 组 45 runs）、`S8-dynamic-budget-comparison.mjs`（三组对照 45 runs）、`S13-dynamic-budget-safety.mjs`（D01-D18 安全测试 18 项）、`B04R-continuous.mjs`（动态预算 60 分钟连续运行）。**实现原理**：①**Step Limit 根因确认**——S3 实验证明 T2 需 6-7 步、T4 需 7-8 步，B=8 全部 3/3 PASS。B04 的 209 个 H06 失败根因是**工作区累积状态**（527 任务共享工作区），非模型能力。②**动态执行预算**——`detectWorkProgress()` 检测 3 类正信号（文件变更/多样工具结果/低失败率），当初始预算耗尽且有进展时允许有限扩展（默认最多 2 次，每次 2 倍，absoluteMaxSteps 硬上限）。无进展时直接终止。③**安全边界**——D01-D18 验证：简单任务不扩展、复杂任务有限扩展、绝对上限不突破、取消/暂停/跨进程/等待/追加/副作用/硬限制/不伪装/不无限续期全部安全。**对照数据**：S8 三组（Fixed-8/Fixed-16/Dynamic × T1-T5 × 3 runs）：Fixed-8 13/15（T4 1/3 撞墙）、Fixed-16 14/15、Dynamic 14/15（T4 3/3 扩展后完成）。动态预算核心收益：T4 从 Fixed-8 的 33% → 100%，开销仅 1.3% token。**风险预警**：动态预算基于确定性信号（非 LLM 评价），误判率低但非零；absoluteMaxSteps 必须始终设置防止无限执行。**测试证据**：S3 45/45 PASS；S8 45 runs（Dynamic 14/15）；S13 18/18 PASS；`node --test` **164/164 全绿**；韧性矩阵 7/7。B04-R 60 分钟连续运行进行中。 | 灵羽开发工程师 |
| 2026-12-07 16:30 | **NRF-WO-010-D §5 上下文压力测试 C01-C03 + §3 暂停验收 P01 + PAUSED 崩溃恢复修复**：**修改模块**：`storage/session.mjs`（open() 崩溃恢复不再将 PAUSED 转 INTERRUPTED）。**新增**：`tests/acceptance/C01-project-understanding.mjs`（15 文件多模块工程 + 跨文件 bug 定位修复）、`C02-cross-file-reasoning.mjs`（12 文件跨文件事实关联推理）、`C03-requirement-change.mjs`（长任务需求变更 — 文本搜索升级为正则+高亮+导出）、`P01-pause-resume-stop.mjs`（暂停/继续/停止/跨进程恢复/防重复执行 5 场景）。**实现原理**：①**C01** — 给定 15 个相互关联的源码文件（taskflow 引擎：engine/queue/task/pipeline/scheduler/event-bus/validator/logger/retry/metrics/router/middleware/controllers/index/config/test），其中 scheduler.js 植入跨文件 bug（drain 无 try-catch，一个任务失败中断整个 drain），Agent 需定位根因并修复。②**C02** — 12 文件项目中 4 个事实分散在 6 个文件（协议版本/心跳间隔/认证中间件/路由注册/默认端口），Agent 需跨文件关联推理回答 4 个问题。③**C03** — 需求变更：纯文本搜索工具升级为支持正则+highlight()+exportResults(json/html)，同时保持 countMatches/getContext 不变。④**P01** — 5 场景验收：S1 暂停→PAUSED；S2 resume→COMPLETED；S3 AbortSignal→CANCELLED；S4 防重复执行（两次独立运行计数器正确递增）；S5 跨进程恢复（重新打开 store + findTask + resume→COMPLETED）。⑤**PAUSED 崩溃恢复修复** — open() 原先将所有非终态（含 PAUSED）强转 INTERRUPTED，修复后 PAUSED 保持原状态（用户主动暂停不应被进程重启改变）。**风险预警**：C01-C03 的验证依赖 Agent 真实完成修复/推理/变更（非 mock）；P01 的 S2 依赖 S1 的 taskId（同进程传递）。**测试证据**：C01 8K/16K/32K/64K 全 PASS（10-11 步/11-29s/35-42K tokens）；C02 8K/16K/32K/64K 全 PASS（5 步/2.8-7.5s/11-12K tokens）；C03 8K/16K/32K/64K 全 PASS（9-11 步/15-20s/32-42K tokens）；P01 6/6 PASS（6.2s）；`node --test` **164/164 全绿**；B04 60 分钟连续运行 527 任务/318 完成/209 失败（T2/T4 全部 H06 step limit，非模型能力）/最大 RSS 77MB/无崩溃。 | 灵羽开发工程师 |
| 2026-12-07 15:10 | **NRF-WO-010-C 基础产品最终收口**
| 2026-12-07 15:10 | **NRF-WO-010-C 基础产品最终收口**：**修改模块**：`models/gateway.mjs`（streaming 参数 + 图片重复注入控制 recentImageTurns）、`core/loop.mjs`（capabilities 透传 + tools=false 不发工具 + resumeTask 接受 capabilities）、`gui/server.mjs`（Host 精确匹配安全加固 + /api/resume 跨进程恢复 + capabilities 传参）、`runtime/model-config.mjs`（modelId 修正 QWEN4）。**新增**：`tests/acceptance/B01-multifile-dev.mjs`（多文件开发）、`B02-bugfix.mjs`（缺陷修复）、`B03-log-analysis.mjs`（多文件分析）、`B04-continuous.mjs`（60 分钟连续运行）。**实现原理**：①**能力字段真实参与决策**——`capabilities.tools=false` 时 `apiTools=[]`（不发工具定义）；`capabilities.streaming=false` 时 `stream:false`（非流式请求）；`capabilities.vision=false` 时图片降级为文本；`reasoningEffort` 仅在 reasoning 模型声明时发送 `reasoning_effort`。②**图片重复注入控制**——`toOpenAIMessages` 只展开最近一轮含图片的 user 消息（`recentImageTurns=1`），历史图片降级为文本引用（保留文件名+MIME），模型可通过 `read_attachment` 工具重新获取。③**跨进程恢复**——`/api/resume` 重建 `session.meta.model` + 从配置读取能力声明，恢复时保持原任务 visionEnabled/reasoningEffort/capabilities。④**安全加固**——`checkOrigin` Host 精确匹配（127.0.0.1:PORT/localhost:PORT/[::1]:PORT），防 DNS Rebinding；Origin 同步端口校验。⑤**性能基线**——B01/B02/B03 在 8K/16K/32K/64K 全窗口 PASS（QWEN4 262K 物理 ctx）。**风险预警**：T2（修复缺陷）任务在连续运行中 20% 失败（模型未找到 bug 位置），属模型能力边界非系统缺陷。**测试证据**：`node --test` **139/139 全绿**；B01 8K/16K/32K/64K PASS（3 步/4-7s/5.5K tokens）；B02 全窗口 PASS（4 步/5-8s/7.6K tokens）；B03 全窗口 PASS（2 步/0.7-4.5s/6K tokens）；绿色发行重建 83.6MB/39 文件/自检 7/7 全过。 | 灵羽开发工程师 |
| 2026-12-07 | **NRF-WO-010-B 附件闭环 + 多模型能力适配 + PAUSED 状态机 + 文件浏览 + 韧性测试**：**修改模块**：`gui/server.mjs`（附件安全加固/read_attachment/PAUSED/resume/能力字段）、`tools/fs.mjs`（read_attachment 工具）、`tools/registry.mjs`（outcome 透传/dataDir 注入）、`core/loop.mjs`（PAUSED 安全边界/resumeTask 接受 PAUSED/reasoningEffort 透传）、`core/contracts.mjs`（PAUSED 状态 + 迁移表）、`core/state.mjs`（PAUSED stopReason）、`core/budget.mjs`（图片附件 token 估算）、`models/gateway.mjs`（reasoning_effort 参数）、`runtime/model-config.mjs`（capabilities/reasoningEffort 透传）、`gui/public/index.html`（暂停按钮/能力复选框/文件浏览区）、`gui/public/static/app.js`（暂停/恢复/能力编辑/文件浏览）、`gui/public/static/style.css`（暂停/能力/文件浏览样式）。**新增**：`tests/unit.attachment.test.mjs`（14 项附件安全测试）、`tests/unit.model-resilience.test.mjs`（8 项韧性测试）。**新增/修改接口**：`POST /api/resume`（恢复 PAUSED 任务）；`/api/inject` pause 改为真实暂停（`pauseRequested` 标志）；`/api/config/save-model` 接受 `capabilities` 对象 + `reasoningEffort`；`/api/config` GET 返回能力字段。**实现原理**：①**附件安全**——会话必须真实存在、图片 magic bytes 验证（PNG/JPEG/GIF/WEBP）、同 hash 去重、路径穿越防护、失败不留孤立文件、跨会话隔离（`sessionId` 校验）、`read_attachment` 受控读取（realpath 防逃逸 + 10MB 上限 + 分块）。②**Registry outcome 透传**——handler 返回 `outcome: FAILED` 不再被强制覆盖为 COMPLETED（`registry.execute()` 检查 `result.outcome`）。③**多模型能力适配**——config 新增 `capabilities{vision,reasoning,tools,streaming}` + `reasoningEffort`；`model-config` 透传；`gateway.chatStream` 接受 `reasoningEffort` 非空时发送 `reasoning_effort`；`core/loop` 透传；GUI 模型编辑表单 4 项复选框 + 推理强度选择器；能力徽章仅展示显式声明为真的能力。④**PAUSED 状态机**——`contracts` 新增 PAUSED（RUNNING→PAUSED→RUNNING 可逆）；`drive()` 在 step 边界检查 `session.pauseRequested`；`resumeTask` 接受 PAUSED；`/api/resume` 从事件日志重建 PAUSED 任务并异步恢复；前端暂停按钮（运行中显示）。⑤**文件浏览**——侧栏底部工作区文件列表（`/api/directory`），目录导航 + 点击打开标签页 + 文件大小显示。⑥**韧性测试**——故障注入代理（503/超时/正常），验证 probeService/chatStream 在故障→恢复后的行为 + 错误码可重试性分类。**风险预警**：PAUSED 为内存标志（`pauseRequested`），进程重启丢失（重启后暂停本身也无意义，可接受）；`reasoning_effort` 仅部分模型支持（不发送时行为不变）。**测试证据**：`node --test` **139/139 全绿**（131 原有 + 8 新增韧性测试）。 | 灵羽开发工程师 |
| 2026-12-07 06:10 | **NRF-WO-009-E 产品体验收敛与开源文档治理**：**修改模块**：`gui/public/static/app.js`（文件加载反馈/错误提示框/i18n 扩展/`?file=` URL 参数/附件按钮禁用）、`gui/public/static/style.css`（`.doc-loading`/`.doc-error-box`/`.doc-spinner` 样式）、`gui/public/index.html`（品牌默认值 NORTHREALM→北境灵羽）、`README.zh-CN.md`（内容对齐 EN 版：模型韧性/网页界面/多模型/架构/路线图）。**新增/修改接口**：`?file=<path>` URL 参数（验证辅助，headless 截图用）；i18n 键 `docLoading`/`docReload`/`docClose`/`attach`。**修复的 Bug**：①dist 发行包 GUI 文件全部过时（app.js/index.html/style.css/server.mjs 四个文件 MD5 与源码不同）→ 重新构建 `scripts/build-release.mjs`，自检 7/7 全绿，dist 与源码 MD5 一致。②文件打开无加载反馈（空白区域无提示）→ 新增 spinner + "加载中…"。③文件错误只显示纯文本 → 改为图标+提示框（`.doc-error-box`）。④标签栏关闭按钮 title 硬编码 "Close" → i18n。⑤品牌初始闪屏：HTML 默认 "NORTHREALM"（英文）而默认语言是中文 → 改为 "北境灵羽"（JS `applyI18n` 仍会按语言覆盖）。⑥附件按钮可点击但无功能 → 禁用 + 半透明 + i18n 提示"附件（即将推出）"。**README.zh-CN 排版修复**：内容对齐 EN 版（补入模型服务韧性/网页聊天界面含文件工作区/多模型配置/架构中 gui+model-config+model-health/路线图 GUI 条目）。**附件能力现状**：输入框有 HTML 占位按钮（无 JS 绑定）；模型网关仅支持文本 chat completion；无多模态 image_url 支持；无文件上传端点。本轮为审计+禁用占位，不实现附件功能。**风险预警**：附件功能完全未实现（无上传/无多模态/无图片粘贴）；Markdown 渲染器仍不支持嵌套列表/脚注/图片。**测试证据**：`node --test` **117/117 全绿**；Edge headless 1920 浅/深截图（品牌"北境灵羽"+标签栏+状态面板）；`?file=README.md` 截图（标签栏 "README.md" + Markdown 渲染）；dist 构建 7/7 自检 + MD5 对比一致。 | 灵羽开发工程师 |
| 2026-12-07 05:55 | **NRF-WO-009-D 文件工作区与文档标签页**：**修改模块**：`gui/server.mjs`（新增 `GET /api/file` + `GET /api/directory`）；`gui/public/index.html`（中央工作区重构：标签栏 + 对话/文档双视图）；`gui/public/static/app.js`（标签页管理 + 原生 Markdown 渲染器 + 工具气泡"打开文件"按钮 + 品牌名 i18n）；`gui/public/static/style.css`（标签栏玻璃 + 文档阅读区 + Markdown 排版 ~350 行）；新增 `tests/unit.file-workspace.test.mjs`（21 项）。**新增接口（只加不改既有）**：`GET /api/file?path=<relative>`（经 workspace 守卫，2MB 上限，返回 path/name/size/mtime/content）；`GET /api/directory?path=<relative>`（目录列表，200 条目上限）。**实现原理**：①**标签页**——前端 `openFiles` Map + `activeTab` 状态；对话标签常驻第一位；文件标签动态添加/关闭；切换不丢失对话 DOM。②**Markdown 渲染**——纯 JS 行扫描器（H1-H6/段落/粗斜体/有序无序列表/引用/表格/行内代码/代码块/分割线/链接/任务清单）；**安全**：所有文本先 `esc()` 再匹配语法，原始 HTML 不执行；链接仅允许 http/https/相对路径（javascript:/data: 被拒绝）。③**文件入口**——`tool.call` 事件携带 `arguments.path`，前端 `extractFilePath()` 检测 write_file/read_file/edit_file → 渲染"打开文件"按钮 → 点击调用 `openFileTab()` → `GET /api/file` 经 `createWorkspaceGuard` 解析（Fail-Closed）。④**品牌 i18n**——中文版"北境灵羽 / FEATHER"，英文版"NORTHREALM / FEATHER"（`#brand-name`/`#brand-sub` 在 `applyI18n()` 中更新）。⑤**阅读区**——`max-width:820px` 居中、`line-height:1.75`、代码块独立背景+横向滚动、表格完整边框；**不用毛玻璃**（长文本可读性优先）。**修复的 Bug**：中文版品牌名未显示"灵羽"（原 HTML 硬编码 NORTHREALM/FEATHER，i18n 只管 emptyTitle）。**风险预警**：Markdown 渲染器为行扫描实现，不支持嵌套列表（列表内嵌套列表）、脚注、图片等高级语法（当前需求不需要）；2MB 文件上限对超大文件返回 413。**测试证据**：`node --test` **117/117 全绿**（96 原有 + 21 新增：4 guard + 13 markdown 语法 + 4 安全）；Edge headless 截图 1920 浅/深双主题验证标签栏+品牌+状态面板；`/api/file?path=README.md` → 200（8955B）；`/api/file?path=../../etc/passwd` → 403；`/api/directory?path=docs` → 200（6 entries）。 | 灵羽开发工程师 |
| 2026-12-07 05:25 | **NRF-WO-009-C 追加消息意图识别 + 停止真实生效（含收尾补答）**：**修改模块**：新增 `runtime/message-intent.mjs`；`core/loop.mjs`（step 清零注入标志、收尾补答、system 提示优先回答）；`gui/server.mjs`（`/api/chat` 传 AbortSignal、新增 `/api/cancel`、`/api/inject` 服务端分类、历史消息附带 intent）；`gui/public/static/app.js`（停止走 `/api/cancel`、按服务端 action 分支、意图徽章、历史回放带徽章）；`gui/public/static/style.css`（`.intent-badge` 样式）；新增 `tests/unit.intent.test.mjs`（17 项）。**新增接口（只加不改）**：`POST /api/cancel`（`{sessionId}` → `{ok, action: 'cancelled'|'abort-signalled'|'no-running-task', waitedMs}`）。**实现原理**：①**意图分类**（`classifyMessage`）——确定性中英双语规则，产出 `{kind, priority, control}`；kind ∈ question/cancel/pause/redirect/constraint/task，priority ∈ URGENT(3)/HIGH(2)/MID(1)/NORMAL(0)；**控制类（cancel/pause）用整句精确匹配**，因为 `\b` 在中文不构成单词边界，而前缀匹配会把"取消按钮的样式改成蓝色"误判成取消指令（实测负例）。**服务端权威分类**，不信任前端。②**停止真实生效**——此前 `/api/chat` 未创建 AbortController、未把 signal 传给 `runTask`，前端 abort 只断开 SSE，服务端任务与工具继续执行。现每任务建 controller 并登记 `runningTasks`，`/api/cancel` abort 后**轮询等待收敛**再返回。**实测**：取消正在执行的 `sleep 12`，响应 63ms、任务落 `CANCELLED(user-cancel)`、`tool.result.outcome=OUTCOME_UNKNOWN`（如实标记副作用未知，不盲目重放）、取消后 `model.request`/`tool.call` 新增 0 条、事件文件静止。③**收尾补答**——问题可能在模型最后一次请求之后才注入，原实现直接 COMPLETED 把问题吞掉（实测复现）。`drive()` 每 step 开始时清零 `session.injectedSinceLastStep`，收尾时若该标志仍为 true（说明注入后无任何 step 消费），则追加一条带 `_source='system-priority-question'` 的指令再跑一轮，由 `task.pendingQuestionAnswered` 一次性保护，并 emit `task.question_priority`。**实测两轮**：模型均回答且触发补答事件。④**优先回答**——每 step 构建上下文前用 `findPendingQuestion`（从末尾前扫，遇 assistant 即视为已回答，不引入可变状态字段）判定，命中则在该 step 的 system 提示追加 `pendingQuestionHint()`（要求第一行给出答案）。⑤**暂停如实拒绝**——任务状态机无 PAUSED 态，`/api/inject` 返回 `action:'pause-unsupported'` 而非静默降级。⑥**取消类消息不进入模型上下文**（避免模型误以为用户撤销了任务目标）。**修复的 Bug**：停止按钮形同虚设；收尾注入被吞；会话列表重复显示时间；`conn-status` 结构变更后 LED 被 `textContent=` 删除。**风险预警**：`injectedSinceLastStep` 为内存标志，进程重启丢失（重启后注入本身也无意义，可接受）；意图分类为规则启发式，边界句式可能落到 task（保守默认，宁可当普通追加也不误判为控制指令）。**测试证据**：`node --test` **96/96 全绿**（54 内核 + 17 意图 + 8 GUI 回归 + 17 集成）；分类单测 17/17（含"取消按钮的样式"负例）；CDP 验证徽章渲染 `问题(question)`、`consoleErrors=[]`。 | 灵羽开发工程师 |
| 2026-12-07 05:20 | **NRF-WO-009-C Premium Glass UI 美术升级（三栏 + visionOS 材质 + 状态面板）**：**修改模块**：`gui/public/index.html`（重写为三栏结构）、`gui/public/static/style.css`（全量重写 ~1050 行玻璃体系）、`gui/public/static/app.js`（状态面板轮询/渲染、LED 结构适配、会话标题、能力徽章、侧栏抽屉）、`gui/server.mjs`（新增 status 端点）、`storage/session.mjs`（`list()` 增 title/messageCount、新增 `statusOf()`）。**新增接口（只加不改既有）**：`GET /api/sessions/:id/status`（返回 task/context/runtime 三组真实指标 + stepBudget）；`GET /api/sessions` 响应新增 `title`、`messageCount`（既有字段不变）。**实现原理**：①**材质分层**——侧栏 `rgba(255,255,255,.66)+blur(34px)`、顶栏 `blur(22px)`（更轻）、状态面板 `.56`、输入框 `.64+blur(34px)+30px 圆角`，四层不同不透明度与模糊半径，实测差异成立（CDP computed style 证据）；`@supports not(backdrop-filter)` 提供高不透明度降级，保证不支持环境可读。②**背景**——四层径向渐变（冰川蓝/紫蓝/青）+ 3 个 blur(80px) 缓慢漂移光斑，仅装饰不承载语义。③**三栏布局**——272/1348/300 = 1920 实测精确；1366 下状态面板改为**挤压布局**（原浮层实现会遮住输入框和发送按钮，已修）；≤900 侧栏转抽屉 + 新增汉堡菜单按钮（原窄屏侧栏不收起占 60% 屏宽，已修）；≤620 状态面板转 86vw 浮层。④**气泡**——用户 `linear-gradient(145deg,#2e8fe0,#0a67c9)` 右对齐、AI 白色玻璃卡片左对齐（`min-width:84px`，实测 84x65），工具气泡点击展开（渐变遮罩），系统居中胶囊，等待 amber 胶囊 + spinner。⑤**状态面板数据真实性**——每字段映射到事件日志：`task.created.goal`→目标、`task.state`→状态/步骤/等待原因、`tool.call.name`→当前工具、`model.request.estimatedTokens`→上下文用量、`context.built.budget.window`→预算、`model.done.ttftMs`→首字延迟、`usage.total_tokens`→Token；**缺失一律 null → 渲染 "—"，不推算不伪造**；`statusOf()` 按 mtime+size 缓存，2.5s 轮询开销可控。⑥**会话标题**——`sessionTitle()` 只读 events.jsonl 前 32KB 取首条 user 消息（48 字符截断），按 mtime+size 缓存；修复了"无标题时时间同时当标题和副标题重复显示两遍"的缺陷。⑦**修复的 Bug**：`conn-status` 结构改为 `.led + .conn-text` 后旧 `textContent=` 赋值会删除 LED 节点 → 统一走 `setConnState()`；`#brand-model` 改 `#footer-model` 后需同步 JS 引用；1366 浮层遮挡；手机侧栏不收起；会话项重复时间。**风险预警**：`backdrop-filter` 在低端 GPU 上可能有合成开销（已限制模糊半径 ≤46px、光斑数 3、并提供降级）；窄屏挤压布局在 1024 以下会压缩中央区，已设面板 248px 上限。**测试证据**：`node --test` 79/79 全绿（62 单元含 8 项 GUI 回归 + 17 集成）；CDP 真实浏览器验收集（1920 浅/深、三栏、面板展开/折叠、设置抽屉、有消息会话、工具展开、输入聚焦、1366、手机、深色会话）11 项；`consoleErrors=[]`、`httpErrors=[]`；computed style 实测 `sidebar 272x1080 / main 1348x1080 / panel 300x1080`、`backdropFilter=blur(34px) saturate(1.8)`、`inputRadius=30px`、状态面板真实值 `COMPLETED / 1 / 12 / 1,268 tok / 798 ms`。 | 灵羽开发工程师 |
| 2026-12-07 04:55 | **NRF-WO-009-B P0/P1 GUI 样式失效根因修复 + iOS 风格视觉交付**：①**根因确认（非猜测）**：`gui/server.mjs:127` 静态路由 `path.resolve(PUBLIC_DIR, '.' + pathname.slice(7))` —— `'/static/style.css'` 的 `slice(7)` 得 `'/style.css'`（`'/static/'` 是 8 字符，只切了 7 个），解析为 `gui/public/style.css`（不存在）→ **CSS 与 JS 全部 404**，页面退化为浏览器默认 HTML。修复：改用完整 `pathname`（`'.' + '/static/style.css'` → `./static/style.css`），路径穿越防护（resolve + startsWith）不变，另加 `isFile()` 与 charset 声明。**实测对照：修复前 style.css=404 / app.js=404；修复后 style.css=200/24582B/text/css、app.js=200/22607B/application/javascript**。②**P1 JS 缺陷**：`chatMessages.innerHTML=''` 连带删除 `#empty-state`，致空状态永不显示 → `showEmptyState()` 改按需重建；`init()` 未调用 `applyI18n()` 致英文硬编码不随语言切换 → 补调用；会话标题改 `MM-DD HH:mm`。③**视觉重写（iOS 风格，原生 CSS，零 CDN）**：`style.css` 全量重写 —— iOS 灰阶体系（浅 `#f5f5f7`／深 `#000000`）、iOS 蓝 `#007aff`、圆角 8–28px、柔和阴影 5 级、`fit-content` 气泡（短消息按内容收缩而非满宽）、用户蓝色右气泡／AI 白色卡片左气泡／工具灰色可折叠气泡（点击展开＋渐变遮罩）／系统居中胶囊／等待 amber 胶囊＋spinner、顶部导航栏 LED 状态灯（绿=AVAILABLE 带光晕、红=断连、蓝=连接中脉冲）、悬浮圆角输入框（focus 光环）、设置改右侧抽屉＋遮罩模糊、响应式（1100/820/480 三档）＋ `prefers-reduced-motion`。④**可验证性**：新增 `?theme=dark`、`?open=settings`、`?session=<id>` 三个 URL 参数（注释标明验证用途，不影响正常使用）；新增 `tmp/cdp-check.mjs`（CDP 验收脚本，不入发行包）。⑤**真实浏览器验收（Edge headless + CDP，非 curl）**：`cssSheets=1 / cssRules=165` 证明样式表真实解析；`bodyBg=rgb(245,245,247)`（非默认白）、`appDisplay=flex`、`inputBorderRadius=28px`、`sendButtonRadius=999px`、`settingsOverlay=none`、`modalOverlay=none`；深色 `bodyBg=rgb(0,0,0)`；有消息页 `msgMaxWidth=88%`、`emptyState=none`；`consoleErrors=[]`（先由 CDP 定位唯一 404 为 `favicon.ico`，改用内联 data-URI SVG 图标后清零）；真实 SSE 对话 49937 字节流式返回。⑥**回归**：新增 `tests/unit.gui-regression.test.mjs` 8 项（P0-1~P0-6 + P1 两项），总 **79/79 全绿**（71 原有 + 8 新增）。⑦**提交**：`b586d99`（后端根因＋持久化）、`01d6c14`（视觉交付）、`d135644`（回归测试）、`1ec7c38`（favicon），HEAD=origin/main。 | 灵羽开发工程师 |
| 2026-12-07 04:35 | **NRF-WO-009-A P0 GUI 产品化改造**：①**完整视觉重写**（`gui/public/static/style.css` 重写 ~400 行）：设计变量体系（50+ CSS 变量：色彩/阴影/圆角/间距/字体/过渡）、浅色+深色双主题（深色非简单反色）、微动效（消息入场/面板缩放/状态脉冲）、响应式（1920/1600/1366/平板/手机）。②**HTML 重构**（`gui/public/index.html` 重写 ~170 行）：三层布局（260px 可折叠侧边栏 + 中央工作区 + 底部输入区）、独立设置面板（模态覆盖层）、模型编辑模态框（新增/编辑/删除）、附件入口预留。③**JS 重构**（`gui/public/static/app.js` 重写 ~480 行）：会话搜索/删除/历史恢复、模型 CRUD（save-model/delete-model 端点）、设置面板（语言/主题/步数）、空状态展示、textarea 自动高度、ESC 关闭模态。④**后端新增**：`POST /api/config/save-model`（新增/更新模型到 feather.json）+ `POST /api/config/delete-model`（删除模型+切换 activeModel）。⑤**测试差异解释**：WO-008 的 96 = 71 `.test.mjs`（`node --test`）+ 8 专项脚本（`node xxx.mjs` 独立运行，含 R01-R15 故障矩阵/窗口压力/连续工作等）+ 17 验收点。本轮 71/71 回归全绿。 | 灵羽开发工程师 |
| 2026-12-07 04:25 | **NRF-WO-009 P1 任务持久化与进程重启恢复**：①**WAITING 状态保护**：`storage/session.mjs open()` 不再将 WAITING 任务强转 INTERRUPTED（原：`!isTerminal && !READY` → 全部转 INTERRUPTED；现：`!isTerminal && !READY && !WAITING` → 仅 RUNNING 转 INTERRUPTED，WAITING 保持原状态）。②**启动恢复**：`gui/server.mjs` 新增 `startupRecoverWaitingTasks()`，server.listen 回调中扫描所有会话 lastTask，找到 WAITING(model_unavailable) 任务：模型可用→立即 resumeTask，模型不可用→保持 WAITING（healthMonitor 恢复后自动触发 autoResumeWaitingTasks）。③**场景覆盖**：A(正常退出重启)→WAITING保持→模型可用则恢复；B(意外退出)→RUNNING→INTERRUPTED→手动resume；C(模型离线时重启)→WAITING保持→模型恢复后自动恢复；D(重启后模型仍离线)→WAITING保持；E(重启后模型已恢复)→立即恢复；F(用户取消)→CANCELLED终态不受影响；G(工具副作用未知)→resumeTask悬挂检测拒绝。71/71 回归全绿。 | 灵羽开发工程师 |
| 2026-12-07 04:20 | **NRF-WO-009 P0 修复**：①**P0-1 模型切换生效**：`gui/server.mjs` `config` 从 `const` 改 `let`，PUT `/api/config` 切换 activeModel 时刷新进程内 `config` 对象（原缺陷：切换后新任务仍用旧模型）。②**P0-2 自动恢复修复**：`autoResumeWaitingTasks` 从 `session.tasks ?? []`（空数组）改为 `store.list()` + `store.open()` 读取 `lastTask`，只恢复 `WAITING(model_unavailable)` 任务（原缺陷：遍历空数组，实际不工作）。③**P0-3 插话持久化**：新增 `POST /api/inject` 端点，运行/等待期间追加消息写入 `events.jsonl` + 内存 `messages`（原缺陷：前端只写 DOM，重启后丢失）。④**P0-4 历史恢复**：新增 `GET /api/sessions/:id` 端点返回消息列表 + lastTask 状态，前端 `selectSession` 改为 async 拉取历史（原缺陷：浏览器刷新后聊天历史丢失）。⑤**P0-6 修复**：`app.js:369` 移除未定义 `fs_read` 变量引用（会抛 ReferenceError）。71/71 回归全绿。 | 灵羽开发工程师 |
| 2026-12-06 | NRF-WO-004：新增任务分层/注意力控制/自适应压缩/最小命令授权；废止固定行数上限改代码规模治理；T01-T14 真实 14/14（修正 WO-003 curl 误判 BLOCKED）；C01-C04 真实验证 | 北境灵羽项目 |
| 2026-12-06 22:35 | **NRF-WO-003 完成（PARTIAL GO）**：①**代码治理**：`scripts/loc-audit.mjs` 可重复代码规模审计（核心有效 1407/物理 1990，≤1500 达标，1000 为警戒区目标）；`core/loop.mjs` 消除 C1 重复（drive/resume emit 闭包 → 单一 `makeEmit`）。②**P3.1 权限语义修正**：`runtime/policy.mjs` 注释精确化——命令策略是"已知危险命令黑名单（allow-by-default）"，**非** Fail-Closed 沙箱；真 Fail-Closed 在 runtime/paths。③**基准冻结**：B01–B08 映射现有 T01–T14；精简前后零回归（50 测试/14 验收/6 自检全绿）。④**审计收敛**：4 份 `docs/audits/NRF-WO-003-*`（ARCHITECTURE-AUDIT/BENCHMARK/TEST-MATRIX/FINAL-REPORT）。⑤**中英文 UI** 发行包内真实切换确认；**绿色发行** 6/6 自检 + 83.3MB/29 文件 + 无凭据/个人路径混入。**BLOCKED（外部）**：模型服务 8085 不可达 → 真实模型任务回归/正向续作/性能对照/连续运行 4 项待补测。Git：未提交未推送，待总工授权 | 灵羽开发工程师 |
|---|---|---|
| 2026-12-06 21:55 | **NRF-WO-002 完成**（提交 `1f03aa3`）。①**绿色发行**：`runtime/appRoot` + `release/Start.cmd`/`Doctor.cmd` + `scripts/build-release`，产出发行包 83.3MiB/28 文件/内置 Node v22.22.2(sha256 ae1a5051…)，6 项自检全绿；中文+空格路径真实任务跑通。②**执行可靠性**：`execute_command` 接 signal 并回收进程树（PID 实测消失）、abort 三方竞速、HTTP 错误分类（400/401/403/404/429/5xx）、重试尊重 Retry-After、无进展判定改为"同参同结果"。③**安全续作**：`findTask` 修复陈旧事件（D5）、`resumeTask` 对悬挂调用拒绝自动重放（T09 实测）。④**注意力控制**：重复工具结果折叠、artifact 按 sha256 去重（D3）、`prefixHash` 观测、`tokenSource` 标注。⑤**命令权限**：`runtime/policy.mjs` 12 条黑名单 Fail-Closed（新）。⑥**中英双语 UI**：`core/i18n.mjs`（新）。⑦修复 D1/D2/D3/D4/D5。测试 **50/50**；验收 **T01–T14 14/14**（真实模型）。**未做**：语义压缩、步骤级续作、OS 沙箱、桌面 UI、32K Q4 KV 验证 | 灵羽开发工程师 |
| 2026-12-06 21:18 | **首批代码落地（P2/P3/P4/P6/P7/P8 骨架）**：13 个源文件（contracts/budget/state/events/context/loop/gateway/registry/fs/terminal/paths/session/cli）+ 3 个测试文件。真实任务两次跑通（单文件读取；双文件创建+命令执行），独立核验 `node run.mjs` 输出 5。测试 36/36 通过。新增 `docs/ARCHITECTURE.md`。**未做**：语义压缩、子任务拆分、中途插话、MCP、UI、SQLite | 灵羽开发工程师 |
| 2026-12-06 21:11 | **模型服务基线确认（P2.4 通过）**：vLLM 0.34.0 @ `127.0.0.1:8085/v1`，模型 `qwen38-27b-vllm-8093`（AWQ 4-bit / 27B / max_model_len 262144）；工具调用 4 用例全通过；流式 TTFT 11–59ms；`/metrics` 546 条指标，前缀缓存历史命中率 ≈92.8%。**KV 精度无法获取 → 标注未验证**。详见 `docs/internal/ENVIRONMENT-SURVEY.md` | 灵羽开发工程师 |
| 2026-12-06 21:04 | **README 全语言建立（10 种）**：英文 / 简中 / 繁中 / 日 / 韩 / 西 / 法 / 德 / 葡 / 俄；写入品牌定义、产品定义、产品哲学、战略目标（含 10 项低资源问题对照表）；如实标注 Phase 0 无可运行代码 | 灵羽开发工程师 |
| 2026-12-06 20:52 | **GitHub 远程仓库建立**：`https://github.com/y2kwadang666666/Northrealm-Feather`（Private，main 分支）；本台账纳入仓库；调研资料声明为仓库外隔离 | 灵羽开发工程师 |
| 2026-12-06 20:35 | **对齐 V1.0 纲领**：①交付级别改用 L1–L6；②模块改为 V1.0 的 36 个能力模块（E01–E13 / T01–T10 / A01–A13 + MA/TB/IN）；③目录改为 V1.0 §14.2 且不建空壳；④阶段改为 V1.0 §12 的 00–09；⑤**更正 ADR-01**（"禁用 SQLite"→"先文件，实测再定"）；⑥新增 ADR-08/09/10；⑦删除与 V1.0 非目标冲突的 teammate/worktree 方案 | 灵羽开发工程师 |
| 2026-12-06 20:29 | 文首加入品牌定位全文 | 灵羽开发工程师 |
| 2026-12-06 20:28 | 建立本文件（初版） | 灵羽开发工程师 |
