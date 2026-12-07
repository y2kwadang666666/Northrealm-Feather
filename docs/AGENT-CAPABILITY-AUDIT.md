# Agent 能力现状审计

> 生成依据：NRF-WO-022 阶段 A。审计以源码调用链为准，不把 README、设计稿或未来计划写成已有能力。

## 1. 工程现场

| 项目 | 实际状态 |
|---|---|
| 仓库 | `J:\北境项目\北境灵羽` |
| 当前分支 | `main` |
| HEAD | `a718f37` |
| origin/main | `c0ac49c` |
| 工作树 | 干净（审计开始时） |
| 正式测试入口 | `package.json` 中 `npm test` 等价于 `node --test tests/*.mjs` |
| FEATURES.md | 当前不存在 |
| Ollama 服务 | `http://127.0.0.1:11434`，版本 0.40.21 |
| 本地小模型 | `qwen3:8b`（8.2B Q4_K_M）、`qwen3.5:4b`（4.2B Q4_K_M）、`qwen3.5:9b`（9.0B Q4_K_M） |

## 2. 执行链

当前产品入口有两条，最终都进入同一套 Agent Core：

- CLI：`cli/main.mjs` → `loadConfig()` → `bootstrap()` → `runTask()` / `resumeTask()`（`core/loop.mjs`）。
- GUI：`gui/server.mjs` → `/api/chat` → `runTask()` / `resumeTask()`（`core/loop.mjs`）。

`core/loop.mjs` 的 `drive()` 是实际执行核心，每个 step 依次做：

1. 检查取消、暂停、步数预算。
2. 通过 `core/context.mjs` 的 `buildContext()` 构建上下文（活跃工作集、去重、裁剪、语义压缩、换出清单）。
3. 通过 `models/gateway.mjs` 的 `chatStreamWithRetry()` 请求模型（SSE、工具调用解析、有限重试）。
4. 通过 `tools/registry.mjs` 的 `execute()` 串行执行工具（schema 校验、超时、取消、输出预算）。
5. 把 assistant 消息与 tool 结果写回 `session.messages` 并追加到事件日志。
6. 根据无进展、循环、验证通过等确定性信号做有限纠偏或安全终止。
7. 无工具调用时进入 COMPLETED；步数耗尽进入 FAILED；取消进入 CANCELLED；模型服务暂时不可用进入 WAITING。

## 3. 能力矩阵

分类定义：

- A：已实现、已接线、真实运行可验证
- B：已实现，但没有进入正常执行路径
- C：已实现部分能力，存在明显缺口
- D：只有接口、配置或设计定义
- E：当前不存在

| # | 能力 | 分类 | 证据 |
|---|---|---|---|
| 1 | 自然语言任务理解 | C | 由模型完成；框架只负责把用户目标作为 user 消息送入请求 |
| 2 | 任务拆解 | C | `core/task.mjs` 提供 `delegate_task`；由模型自主决定是否调用 |
| 3 | 多步骤规划 | C | 无独立计划器；模型按 step 循环决定下一步 |
| 4 | 工具选择 | C | 模型根据 tools schema 选择；框架提供注册表与校验 |
| 5 | 工具参数构造 | C | 模型构造；`tools/registry.mjs` 做 JSON Schema 子集校验 |
| 6 | 工具连续调用 | A | `core/loop.mjs` 串行执行工具并回填结果 |
| 7 | 多工具组合 | A | 同一 step 内支持多个工具调用，按序执行 |
| 8 | 文件读取 | A | `tools/fs.mjs` 的 `read_file`，带行号与范围 |
| 9 | 文件写入 | A | `tools/fs.mjs` 的 `write_file` |
| 10 | 文件修改 | A | `tools/fs.mjs` 的 `edit_file` 精确替换 |
| 11 | 终端命令执行 | A | `tools/terminal.mjs` 的 `execute_command`，含超时与取消 |
| 12 | 项目代码分析 | C | 依赖模型读取、搜索、推理 |
| 13 | 代码修改与测试 | C | 工具齐全，实际效果依赖模型 |
| 14 | 文档处理 | C | 附件元数据注入 + `read_attachment` 读取 |
| 15 | 数据处理 | C | 依赖模型与已有文件/终端工具 |
| 16 | 外部信息检索 | E | 当前无搜索、浏览器或 API 工具 |
| 17 | 错误识别 | C | 工具错误结构化返回；模型自行判断 |
| 18 | 错误恢复 | C | 有限重试、无进展纠偏、循环纠偏；非完整恢复器 |
| 19 | 结果验证 | C | 框架能检测测试命令的通过证据并提示，但完成判定仍依赖模型 |
| 20 | 任务中断与恢复 | A | `resumeTask()` 支持 INTERRUPTED、WAITING、PAUSED；拒绝悬挂工具调用 |
| 21 | 跨会话历史读取 | C | 同一 session 内按 call_id 召回历史工具输出；跨会话历史不可直接读取 |
| 22 | 项目约定遵循 | A | `runtime/project-doc.mjs` 读取工作区约定并注入系统提示 |
| 23 | 长任务状态管理 | C | 事件日志持久化任务状态与消息 |
| 24 | 多模态输入处理 | C | 图片附件通过视觉协议传递；文档附件通过 `read_attachment` |

## 4. 已接线的核心机制

- **上下文预算**：`core/budget.mjs` 与 `core/context.mjs` 做动态预算、工作集裁剪、重复折叠、语义压缩、换出清单。
- **工具执行**：`tools/registry.mjs` 做 schema 校验、超时、取消、输出预算与 artifact 归档。
- **事件持久化**：`core/events.mjs` 追加 JSONL；`storage/session.mjs` 从事件重建消息与任务状态。
- **副作用保护**：副作用工具超时或取消时标记 `OUTCOME_UNKNOWN`；`resumeTask()` 拒绝悬挂工具调用。
- **模型服务健康**：`runtime/model-health.mjs` 监测端点状态，任务可进入 WAITING 等待恢复。
- **项目约定**：`runtime/project-doc.mjs` 在工作区存在约定文件时注入系统提示。

## 5. 当前主要缺口

### 5.1 个性化指令未进入真实模型请求

GUI 的"个性化"分类已有 `#sc-persona` 输入框，前端会把 `persona` 通过 `PUT /api/config` 写入 `config/feather.json`。但 `gui/server.mjs` 的 `PUT /api/config` 只处理 `activeModel`、`maxSteps`、`language`、`port`，不写 `persona`；`GET /api/config` 也不返回 `persona`；`resolveModelConfig()` 不解析 `persona`；`core/loop.mjs` 的系统提示也不包含用户个性化指令。

因此当前真实模型请求不包含用户个性化指令，属于明确缺口。

### 5.2 无外部信息检索

当前工具集只有文件系统、终端、历史输出召回、附件读取和任务委托。没有 web 搜索、网页抓取、API 调用或 MCP 集成。模型无法获取当前工作区之外的事实性信息。

### 5.3 任务完成判定仍依赖模型

框架能检测"测试命令通过"并提示模型收尾，但没有独立的任务目标验证器。模型输出的"已完成"不能被框架单独证实。对文件修改类任务，框架能记录写入事件，但不能独立判断修改是否满足用户目标。

### 5.4 缺少 FEATURES.md

工作令要求每个模块完成后在 `docs/FEATURES.md` 写入完整功能定义。当前仓库没有该文件，只有 `docs/ARCHITECTURE.md` 与 `docs/CORE_CONTRACTS.md`。

### 5.5 本地小模型上下文限制

`qwen3:8b` 的 Ollama 元数据上下文为 40960，`qwen3.5:4b` 与 `qwen3.5:9b` 为 262144，但工作令约束 KV 最大 32K，实际测试应按 32768 配置窗口。框架默认 32768，与约束一致。

## 6. 保护项核对

| 保护项 | 现状 |
|---|---|
| GUI 与设置中心 | 已实现，包含 8 个分类 |
| 模型 CRUD | 已实现（`/api/config/save-model`、`/api/config/delete-model`） |
| 活动模型切换 | 已实现 |
| 任务状态与事件记录 | 已实现 |
| 会话持久化 | 已实现 |
| 暂停、继续、停止 | 已实现 |
| 思考过程显示 | GUI 已支持 reasoning 折叠显示 |
| 项目约定加载 | 已实现 |
| 工具调用 | 已实现 |
| 文件读取和写入 | 已实现 |
| 8K/16K 上下文预算机制 | 已实现，默认 32768 |
| 错误检测与验证 | 已实现 |
