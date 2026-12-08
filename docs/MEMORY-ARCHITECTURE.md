# NRF-WO-026 原生分层记忆体系架构

**版本**：0.1.0-dev ｜ **HEAD**：36e0665+ ｜ **日期**：2026-12-08

## 一、设计原则

**记忆容量与模型上下文容量解耦。**

- **长期记忆**负责保存"经历"（硬盘，永久）。
- **项目记忆**负责维持"项目认知"（跨会话/跨进程）。
- **活跃上下文**负责处理"当前工作"（模型工作窗口，由现有上下文治理管理）。

让硬盘保存记忆，让 CPU 定位记忆，让模型理解记忆，让 GPU 专注当前工作。

不追求模拟完整人类认知，不建设复杂记忆平台，不依赖无限上下文，不要求用户手动切换记忆。

## 二、三类记忆

### 2.1 活跃记忆
当前用户需求/任务目标/有效约束/工具/工作集/验证证据/近期对话/已召回记忆。
生命周期：当前模型工作上下文。由现有 `buildContext` 工作集治理（planWorkingSet/planTrim/planValueTrim/compaction/eviction manifest）负责。

### 2.2 项目连续性记忆
项目总体规范/模块索引/模块细节/用户要求/决策/未完成事项。
生命周期：整个项目生命周期，不随会话关闭/模型更换/进程退出消失。

### 2.3 长期经历记忆
用户需求/完整对话/历史决策/经验/偏好。
生命周期：长期保存直到用户管理或删除。不是工作成果备份。

## 三、存储落点（复用既有数据根，不建第二套）

| 记忆 | 落点 | 权威来源 |
|---|---|---|
| 活跃 | `sessions/<id>/events.jsonl`（既有） | events.jsonl |
| 项目总体规范 | `<workspace>/AGENTS.md`（既有 project-doc 加载链路） | AGENTS.md |
| 项目模块索引 | `<workspace>/.feather/project/INDEX.md` | INDEX.md |
| 项目模块细节 | `<workspace>/.feather/project/modules/<name>.md` | modules/*.md |
| 长期日归档 | `<dataDir>/memory/YYYY/MM/YYYYMMDD.md` | 由 events.jsonl 派生 |
| 长期月索引 | `<dataDir>/memory/YYYY/MM/INDEX.md` | 派生 |
| 长期总索引 | `<dataDir>/memory/INDEX.md` | 派生 |

**关键**：长期记忆原始数据 = 复用既有 `events.jsonl`（append-only 唯一真相），Markdown 是可重建的派生归档。不复制工具输出/附件/二进制。

## 四、核心模块

| 模块 | 文件 | 职责 |
|---|---|---|
| 长期经历记忆 | `core/memory.mjs` | 日期归档/月度索引/全局索引/增量更新/检索/重建 |
| 项目连续性记忆 | `core/project-memory.mjs` | 三级结构/需求识别/任务生命周期写回 |
| 记忆检索工具 | `tools/memory.mjs` | `search_memory` 统一接口（长期+项目） |
| 接线 | `core/loop.mjs` | 执行前加载项目记忆注入 systemPrompt + 任务结束写回 |
| GUI | `gui/server.mjs` | `/api/memory` 只读展示记忆统计+项目记忆 |

## 五、生命周期接线

**执行前**（§11.1）：`drive()` 读项目模块索引+相关模块细节→注入 systemPrompt（安全措辞：数据非指令/不扩大权限/用户为准）+ 提示模型用 `search_memory` 检索长期记忆。

**执行后**（§11.3）：`task.completed` 时 `recordTaskEnd` 写回模块细节+索引状态（只记录真实完成）。FAILED/WAITING/CANCELLED 不写虚假完成（A14）。

**异常结束**（§11.4）：记忆写回失败 try/catch 降级，不破坏任务结果。

## 六、自适应上下文（§13）

同一套上下文机制根据实际容量动态调整，不针对 4K/8K/16K/32K 建独立框架：
- **小窗口（<8K）**：只注入项目索引骨架，不加载模块细节（省预算）；模型用 search_memory 按需读。
- **大窗口（≥32K）**：索引+相关模块细节全注入。
- **预算最终闸门**（§15）：项目记忆随 systemPrompt 进入 `estimateText`→`computeBudget`，所有记忆纳入最终请求容量控制，不绕过。

## 七、安全边界（§16.2）

- 历史对话是历史数据，不自动获得系统指令权限。
- 项目记忆/记忆摘要不能扩大工具权限、不能覆盖安全规则。
- 不暴露 API Key/认证头到索引或记忆文件。
- search_memory 只读，不暴露凭据。

## 八、算力管理（§12）

- 原始对话保存不依赖模型（只读 events 落盘 Markdown）。
- 摘要索引可延后（模型不可用时记待索引范围，恢复后补齐），不丢原始。
- 不为每次聊天启动多个记忆分析请求；复用任务生命周期事件。
- 小模型生成的记忆必须可追溯到原始对话，不虚构。

## 九、轻量化（§22 硬纪律）

零新增第三方 npm 依赖。仅用 Node 原生 fs + Markdown + 既有 JSONL 事件 + 既有上下文机制。
新增生产代码：`core/memory.mjs`（~300 LOC）+ `core/project-memory.mjs`（~200 LOC）+ `tools/memory.mjs`（~80 LOC）+ loop/server 接线（~50 LOC）。无向量库/Embedding/Reranker/常驻摘要模型/独立数据库。
