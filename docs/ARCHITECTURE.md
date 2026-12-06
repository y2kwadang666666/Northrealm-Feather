# 架构（ARCHITECTURE）

本文件描述**已落地的真实结构**，不是概念图。凡本文件写出的模块，仓库中都有对应文件。

---

## 1. 运行时形态

单进程 CLI（Node.js ≥ 22，ESM，**零第三方依赖**）。没有服务端、没有守护进程、没有数据库服务。

**发行形态是绿色包**：自带 Node 运行时，解压后 `Start.cmd` 启动，不需要用户安装任何运行环境。
程序根由 `runtime/appRoot.mjs` 推导（`FEATHER_HOME` > 便携标记 > 代码位置），**不使用 cwd**；
配置在 `<程序根>/config/`，数据在 `<程序根>/data/`，日志在 `<程序根>/logs/`。

```
cli/main.mjs                      唯一入口：run / resume / chat / sessions / log / doctor
   │
   ├── core/loop.mjs              Agent Loop（step 驱动整个闭环）+ resumeTask（安全续作）
   │      ├── core/context.mjs    Context Builder（每次请求必经；含重复结果折叠）
   │      │      └── core/budget.mjs       估算 / 动态预算 / 确定性裁剪
   │      ├── core/state.mjs      任务状态机（受控迁移 + 事件）
   │      ├── models/gateway.mjs  Model Gateway（SSE 流式 + 工具增量 + 错误分类 + 有限重试）
   │      ├── tools/registry.mjs  工具注册 / 校验 / 超时 / 取消 / 输出预算 / 内容哈希归档
   │      │      ├── tools/fs.mjs      list/read/write/edit/search/read_output
   │      │      └── tools/terminal.mjs execute_command（可取消、杀进程树、过权限策略）
   │      └── storage/session.mjs 会话持久化（meta + events.jsonl + artifacts）+ findTask
   │             └── core/events.mjs       append-only JSONL 事件存储
   │
   ├── runtime/paths.mjs          工作空间边界守卫（Fail-Closed）
   ├── runtime/policy.mjs         命令权限策略（deny-list，Fail-Closed，非沙箱）
   ├── runtime/appRoot.mjs        程序根推导（配置/数据/日志定位）
   └── core/contracts.mjs         状态枚举 / 错误码 / 结构化错误
   └── core/i18n.mjs              中英文 UI 文案（zh / en，零依赖）
```

构建与验收（不属于运行时依赖）：

```
scripts/build-release.mjs        组装绿色发行包 + 内置运行时 + 自检（6 项）
scripts/lib/fsx.mjs              递归复制（绕开本机不可用的 fs.cpSync）
scripts/acceptance.mjs           T01–T14 可重复验收
scripts/probe-model.mjs          模型服务探测（PASS/FAIL + 证据）
```

---

## 2. 核心执行路径（真实调用链）

一次任务的完整路径，与代码一一对应：

```
cli: feather run "<task>"
 ├─ loadConfig()                      解析 feather.json / 环境变量 → 不打印 apiKey
 ├─ bootstrap()                       createWorkspaceGuard + createSessionStore + createToolRegistry
 ├─ store.create()                    写 meta.json，建 events.jsonl，发 session.created
 └─ runTask()  [core/loop.mjs]
     ├─ createTask() → task.created           任务建立（READY）
     ├─ transitionTask(RUNNING)               状态迁移 + task.state 事件
     └─ while (true):
         ├─ 步数守卫：stepIndex >= maxSteps → FAILED(step_budget_exhausted)   ← 绝不伪装 COMPLETED
         ├─ buildContext()                    估算 → 动态预算 → 必要时确定性裁剪
         │     └─ 无法装下 → CONTEXT_OVERFLOW（报错，不静默丢信息）
         ├─ chatStreamWithRetry()             SSE 解析 → content / reasoning / toolCalls / usage
         │     ├─ 文本增量 → onDelta → CLI 实时输出
         │     ├─ 工具参数按 index 聚合 → JSON.parse 失败标记 complete=false
         │     └─ 可重试错误（不可达/超时/5xx）最多重试 1 次；4xx 与取消不重试
         ├─ 记录 assistant 消息（含 tool_calls）→ message 事件
         ├─ 无 toolCalls → task.result + transitionTask(COMPLETED) → 返回
         └─ 有 toolCalls → 逐个（串行、保序）：
             ├─ registry.execute()            schema 校验 → 超时/取消 → 输出预算
             │     ├─ FAILED / TOOL_ARG_INVALID / TOOL_NOT_FOUND / TOOL_TIMEOUT
             │     ├─ 副作用工具超时或取消 → OUTCOME_UNKNOWN（明示"不要重复执行"）
             │     └─ 输出超限 → 截断 + 全文落 artifacts + 可 read_tool_output 回读
             ├─ 追加 tool 消息 → message 事件
             └─ 无进展检测：同一 tool+args 连续 N 次 → FAILED(no_progress)
```

**每次模型请求都必须经过 `buildContext`**（P6.1 硬约束），循环层不得自行拼接历史。

---

## 3. 状态与持久化

| 对象 | 存放位置 | 说明 |
|---|---|---|
| 会话元信息 | `.feather/sessions/<id>/meta.json` | workspace 与模型参数；**不含 apiKey** |
| 执行事件 | `.feather/sessions/<id>/events.jsonl` | append-only；消息、状态迁移、工具调用与结果、usage 全部在内 |
| 消息 | 由 events 派生（内存 `session.messages`） | 重启后从事件重建，顺序与事件一致 |
| 工具完整输出 | `.feather/artifacts/<id>/*.txt` | 超预算时落盘，模型可回读 |
| 任务状态 | events 中的 `task.state` | 崩溃恢复时若发现上次仍在 RUNNING → 标记 `INTERRUPTED` |

**不变量**：事件是唯一真相；内存结构只是投影。

---

## 4. 失败语义（与 V1.0 §4.1.6 对齐）

| 情形 | Outcome / 错误码 | 后果 |
|---|---|---|
| 参数不是完整 JSON | `MODEL_INCOMPLETE_TOOL_CALL` → FAILED | 拒执行，要求模型重给参数 |
| 未知工具 | `TOOL_NOT_FOUND` | 返回可用工具提示 |
| 参数不合法 | `TOOL_ARG_INVALID` | 结构化列出错误项 |
| 只读工具超时 | `TOOL_TIMEOUT` → FAILED | 可重试 |
| **副作用工具超时/取消** | `OUTCOME_UNKNOWN` | **禁止自动重试**，要求先核验 |
| 模型不可达/超时/5xx | `MODEL_UNAVAILABLE` / `MODEL_TIMEOUT` / `MODEL_HTTP_ERROR` | 最多重试 1 次 |
| 4xx / 用户取消 | `MODEL_HTTP_ERROR` / `CANCELLED` | 不重试 |
| 上下文装不下 | `CONTEXT_OVERFLOW` | 任务 FAILED，不静默丢弃 |
| 路径越界 | `PATH_DENIED` | Fail-Closed 拒绝 |

---

## 5. 安全边界（真实能力与边界必须同时说明）

| 机制 | 已实现 | 边界 |
|---|---|---|
| 工作空间路径约束 | ✅ `runtime/paths.mjs`（解析后前缀检查 + realpath 校验） | 防 `..` 穿越、绝对路径越界、符号链接逃逸 |
| 参数校验 | ✅ JSON Schema 子集 | 不做完整 Draft-07 |
| 工具输出预算 | ✅ 截断 + artifact + 回读 | 单次读取上限 256KB |
| 命令执行 | ✅ 真实执行、超时杀进程树 | **无操作系统级沙箱**：不做用户/网络/文件系统隔离 |
| 凭据 | ✅ 只从环境变量/配置读，不写日志、不写 meta | 明文存于环境变量由用户自行负责 |

> **明确声明**：路径检查与命令字符串检查**不等于**安全沙箱。系统级隔离属于后续阶段，不在本轮范围。

---

## 6. 当前不存在的部分（避免误读）

- 无任务拆分 / 子 Agent / 并发调度（T03–T08 未实现）
- 无语义压缩（A07 未实现，只有确定性裁剪）
- 无 KV Cache 指标采集（A08 仅保证 system 提示词字节稳定）
- 无正式 UI（仅 CLI）
- 无 MCP 接入
- 无 SQLite（当前为文件存储）
