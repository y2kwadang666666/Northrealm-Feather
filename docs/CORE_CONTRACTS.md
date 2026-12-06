# 核心契约（CORE_CONTRACTS）

本文件定义 Feather Core 内部模块的**输入、输出、状态与边界**。任何实现必须遵守本契约；变更契约必须先改本文件，再改代码。

---

## 1. 状态枚举

### 1.1 TaskState（任务生命周期）

| 状态 | 含义 | 允许迁入自 | 允许迁出至 |
|---|---|---|---|
| `READY` | 已建立，未执行 | — | RUNNING, CANCELLED |
| `RUNNING` | 正在执行 | READY, WAITING, INTERRUPTED | COMPLETED, FAILED, CANCELLED, INTERRUPTED, WAITING |
| `WAITING` | 等待（权限 / 外部资源） | RUNNING | RUNNING, CANCELLED, INTERRUPTED |
| `COMPLETED` | 正常结束，产物已落盘 | RUNNING | — |
| `FAILED` | 明确失败（带原因） | RUNNING, WAITING | — |
| `CANCELLED` | 用户取消 | READY, RUNNING, WAITING | — |
| `INTERRUPTED` | 中断 / 进程退出 / 结果未知 | RUNNING, WAITING | RUNNING（仅显式恢复） |

**禁止**：
- 任何终态（COMPLETED / FAILED / CANCELLED）回到 RUNNING。
- 用布尔值或单一 `done` 标志表示任务状态（WO §7.2）。
- 任务已失败或已取消却仍显示运行。

### 1.2 ToolOutcome（工具执行语义 · WO §7.4、V1.0 §4.1.6）

| 值 | 含义 | 副作用保护规则 |
|---|---|---|
| `NOT_STARTED` | 尚未开始执行 | 可安全重试 |
| `COMPLETED` | 明确成功 | **不得重复执行** |
| `FAILED` | 明确失败 | 依失败原因决定是否重试 |
| `OUTCOME_UNKNOWN` | 无法确认是否已产生副作用 | **禁止自动重试，须先核验真实状态** |
| `CANCELLED` | 被取消 | 须检查是否残留部分结果 |

**硬性**：对 `sideEffect: true` 的工具，网络断开 / 进程退出 / 响应丢失**不得**触发自动重放。

### 1.3 TokenSource（计量来源 · WO §10.2）

| 值 | 含义 |
|---|---|
| `measured` | 后端 usage 实测 |
| `estimated` | 本端启发式估算（必须显式标注为保守估算） |
| `unavailable` | 不可观测，不得伪造 |

**禁止**：将固定字符数估算描述为"准确 Token 计量"；将 API 输入 token 直接当作实际 Prefill token。

---

## 2. 数据结构（plain object，不绑定任何厂商 SDK 类型）

### Session
```js
{
  id: string,              // uuid
  createdAt: string,       // ISO
  workspace: string,       // 工作空间绝对路径
  model: {
    provider: string,      // 'openai-compatible' | 'ollama' | ...
    baseURL: string,
    model: string,
    contextWindow: number,
    maxOutputTokens: number
  }
}
```

### Message
```js
{
  role: 'system' | 'user' | 'assistant' | 'tool',
  content: string,
  tool_calls?: Array<{ id: string, name: string, arguments: object }>,  // 仅 assistant
  tool_call_id?: string,                                                // 仅 tool
  meta?: { tokens?: number, source?: TokenSource }
}
```

### Task
```js
{
  id: string,
  sessionId: string,
  goal: string,            // 用户原始目标（受保护，压缩时不得丢弃）
  state: TaskState,
  createdAt: string,
  updatedAt: string,
  stepIndex: number,
  result?: string,
  stopReason?: string      // 'completed' | 'step_budget' | 'cancelled' | 'error' | 'interrupted'
}
```

### Turn / Step
```js
Turn: { id, taskId, index, startedAt, endedAt? }
Step: { id, turnId, index, phase, startedAt, endedAt?, toolCallIds: string[] }
// phase: 'build_context' | 'model_call' | 'tool_exec' | 'finished'
```

### ToolCall / ToolResult
```js
ToolCall:   { id, name, arguments, rawArguments? }
ToolResult: {
  toolCallId, name,
  outcome: ToolOutcome,
  content: string,          // 回灌给模型的文本（受输出预算约束）
  artifact?: string,        // 完整输出落盘路径（截断时必有）
  truncated?: boolean,
  error?: { code, message, detail? },
  durationMs: number
}
```

### ToolDefinition
```js
{
  name: string,
  description: string,          // 面向低精度模型，简洁
  parameters: object,           // JSON Schema 子集：type/properties/required/enum
  sideEffect: boolean,          // true => OUTCOME_UNKNOWN 时禁止自动重试
  timeoutMs: number,
  handler: async (args, ctx) => { content, artifact?, meta? }
}
```

### ContextBudget
```js
{
  window: number,        // W
  system: number,        // S 系统指令
  tools: number,         // T 工具定义
  goal: number,          // G 目标与约束
  history: number,       // H 必要历史
  active: number,        // A 活跃工作信息
  outputReserve: number, // R 输出预留
  safety: number,        // M 安全余量
  available: number      // 可用活跃空间 = W - (S+T+G+H+R+M)
}
```
**关系式（V1.0 §4.3.5）**：`W >= S + T + G + H + A + R + M`。
**硬性**：任何时候不得因输入过多而挤占输出空间（`available >= 0`，否则必须裁剪或暂停）。

### ExecutionEvent（append-only 事件）
```js
{ seq: number, ts: string, type: string, data: object }
```
**最小事件类型集**：
`session.created` · `task.created` · `task.state` · `turn.started` · `user.message` ·
`step.started` · `model.request` · `model.first_token` · `model.done` · `model.error` ·
`tool.call` · `tool.result` · `step.finished` · `turn.finished` · `task.finished` · `usage` · `context.built`

### UsageMetrics
```js
{
  sessionId, taskId, stepId, model,
  requestCount, inputTokens, outputTokens, tokenCountSource,
  toolCallCount, toolFailureCount, retryCount,
  requestDurationMs, toolDurationMs, taskDurationMs, finishReason
}
```

---

## 3. 模块边界

| 模块 | 允许做的事 | **禁止**做的事 |
|---|---|---|
| `core/budget` | 纯计算：估算 token、计算预算、决定裁剪多少 | 读写文件、调模型、读时钟以外的副作用 |
| `core/context` | 组装 messages、按预算裁剪 | 直接发请求 |
| `core/loop` | 编排 step、调 gateway / tools / storage | 自己拼 JSON 字符串历史（必须经 context） |
| `core/state` | 状态迁移校验 | 推断业务语义 |
| `models/gateway` | HTTP + SSE 解析、错误分类 | 决定是否继续循环 |
| `tools/*` | 执行具体动作、报告结构化结果 | 决定重试策略 |
| `storage/*` | 追加事件、读取事件、保存 artifact | 参与决策 |
| `runtime/paths` | 工作空间边界校验（Fail-Closed） | 执行文件操作本身 |
| `cli/*` | 解析参数、渲染输出 | 实现第二套简化 Agent Loop（WO §12 明令禁止） |

---

## 4. 上下文构建契约（V1.0 §4.3.4 分层）

| 层 | 内容 | 是否进模型上下文 |
|---|---|---|
| L0 基础 | 系统指令、工具定义、运行规则 | ✅ 总是 |
| L1 任务核心 | 原始目标、关键约束、当前状态、重要决策 | ✅ 总是（**不可裁剪**） |
| L2 活跃工作 | 当前文件、近期工具结果、工作过程 | ✅ 按预算 |
| L3 可恢复历史 | 历史任务、旧版本、旧工具结果 | ⚠️ 超预算时优先淘汰，保留引用 |
| L4 完整记录 | 原始消息、事件、压缩记录 | ❌ 仅落盘，按需回读 |

**裁剪硬约束**：
1. 不得破坏 `tool_call` 与 `tool_result` 的配对（模型协议完整性）。
2. 不得删除用户明确约束与原始目标。
3. 无法安全构建有效上下文时，**报错或暂停**，不得静默丢弃关键信息。
4. 裁剪顺序必须确定性（同输入同输出），不得依赖随机。

---

## 5. 错误语义

```js
{ code: string, message: string, detail?: object }
```
最小错误码集：

| code | 场景 |
|---|---|
| `MODEL_UNAVAILABLE` | 端点不可达 / 连接失败 |
| `MODEL_TIMEOUT` | 请求超时 |
| `MODEL_HTTP_ERROR` | 非 2xx |
| `MODEL_BAD_STREAM` | SSE 帧畸形 / 无法解析 |
| `MODEL_INCOMPLETE_TOOL_CALL` | 工具参数未收全（不得提前执行） |
| `TOOL_NOT_FOUND` | 未知工具 |
| `TOOL_ARG_INVALID` | 参数校验失败（结构化返回，不抛裸异常） |
| `TOOL_TIMEOUT` | 工具超时 |
| `CONTEXT_OVERFLOW` | 无法在预算内构建上下文 |
| `PATH_DENIED` | 越出工作空间 / 路径穿越 |
| `CANCELLED` | 用户取消 |

---

## 6. 契约变更流程

1. 先修改本文件（含变更理由）。
2. 再修改 `docs/FEATURES.md` 对应模块条目。
3. 最后改代码，并补测试。
4. 三步顺序不得颠倒。
