# Core Contracts

This document defines the inputs, outputs, state, and boundaries of the modules inside Feather Core. All implementations must conform to these contracts; a contract change must update this file first, then the code.

---

## 1. State enumerations

### 1.1 TaskState (task lifecycle)

| State | Meaning | Can be entered from | Can transition to |
|---|---|---|---|
| `READY` | established, not yet executed | — | RUNNING, CANCELLED |
| `RUNNING` | executing | READY, WAITING, INTERRUPTED | COMPLETED, FAILED, CANCELLED, INTERRUPTED, WAITING |
| `WAITING` | waiting (permission / external resource) | RUNNING | RUNNING, CANCELLED, INTERRUPTED |
| `COMPLETED` | finished normally; artifacts persisted | RUNNING | — |
| `FAILED` | definite failure (with reason) | RUNNING, WAITING | — |
| `CANCELLED` | cancelled by the user | READY, RUNNING, WAITING | — |
| `INTERRUPTED` | interrupted / process exit / outcome unknown | RUNNING, WAITING | RUNNING (explicit recovery only) |

**Prohibited:**

- A terminal state (`COMPLETED` / `FAILED` / `CANCELLED`) must never transition back to `RUNNING`.
- Task state must never be expressed with a boolean or a single `done` flag.
- A failed or cancelled task must never be displayed as running.

### 1.2 ToolOutcome (tool-execution semantics)

| Value | Meaning | Side-effect protection rule |
|---|---|---|
| `NOT_STARTED` | not yet started | safe to retry |
| `COMPLETED` | definite success | **must not be re-executed** |
| `FAILED` | definite failure | retry only as the failure reason dictates |
| `OUTCOME_UNKNOWN` | cannot confirm whether a side effect occurred | **automatic retry is prohibited; verify the actual state first** |
| `CANCELLED` | cancelled | check whether partial results remain |

**Hard rule:** for a tool with `sideEffect: true`, a dropped connection, process exit, or lost response must **not** trigger automatic replay.

### 1.3 TokenSource (source of the measurement)

| Value | Meaning |
|---|---|
| `measured` | measured by the backend `usage` field |
| `estimated` | local heuristic estimate (must be explicitly labeled a conservative estimate) |
| `unavailable` | not observable; must not be fabricated |

**Prohibited:** describing a fixed character-count estimate as "accurate token measurement"; treating API input tokens directly as actual prefill tokens.

---

## 2. Data structures (plain objects, not bound to any vendor SDK type)

### Session
```js
{
  id: string,              // uuid
  createdAt: string,       // ISO
  workspace: string,       // absolute workspace path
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
  tool_calls?: Array<{ id: string, name: string, arguments: object }>,  // assistant only
  tool_call_id?: string,                                                // tool only
  meta?: { tokens?: number, source?: TokenSource }
}
```

### Task
```js
{
  id: string,
  sessionId: string,
  goal: string,            // the user's original goal (protected; never dropped during compaction)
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
  content: string,          // text fed back to the model (subject to the output budget)
  artifact?: string,        // path of the full output on disk (required when truncated)
  truncated?: boolean,
  error?: { code, message, detail? },
  durationMs: number
}
```

### ToolDefinition
```js
{
  name: string,
  description: string,          // aimed at low-capability models; keep it concise
  parameters: object,           // JSON Schema subset: type / properties / required / enum
  sideEffect: boolean,          // true => OUTCOME_UNKNOWN forbids automatic retry
  timeoutMs: number,
  handler: async (args, ctx) => { content, artifact?, meta? }
}
```

### ContextBudget
```js
{
  window: number,        // W
  system: number,        // S  system instructions
  tools: number,         // T  tool definitions
  goal: number,          // G  goal and constraints
  history: number,       // H  necessary history
  active: number,        // A  active working information
  outputReserve: number, // R  output reserve
  safety: number,        // M  safety margin
  available: number      // available active space = W - (S+T+G+H+R+M)
}
```
**Relation**: `W >= S + T + G + H + A + R + M`.
**Hard rule**: at no point may an oversized input crowd out the output space (`available >= 0`); otherwise trimming or a pause is required.

### ExecutionEvent (append-only event)
```js
{ seq: number, ts: string, type: string, data: object }
```
**Minimum event-type set**:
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

## 3. Module boundaries

| Module | May do | **Must not** do |
|---|---|---|
| `core/budget` | pure computation: estimate tokens, compute the budget, decide how much to trim | read/write files, call the model, or have any side effect besides reading the clock |
| `core/context` | assemble messages and trim by budget | send requests directly |
| `core/loop` | orchestrate steps; call gateway / tools / storage | hand-assemble JSON string history (must go through context) |
| `core/state` | validate state transitions | infer business semantics |
| `models/gateway` | HTTP + SSE parsing, error classification | decide whether the loop continues |
| `tools/*` | perform concrete actions and report structured results | decide the retry policy |
| `storage/*` | append events, read events, save artifacts | participate in decision-making |
| `runtime/paths` | workspace boundary validation (fail closed) | perform file operations themselves |
| `cli/*` | parse arguments, render output | implement a second, simplified agent loop |

---

## 4. Context-building contract (layered)

| Layer | Content | Included in model context |
|---|---|---|
| L0 base | system instructions, tool definitions, runtime rules | ✅ always |
| L1 task core | original goal, key constraints, current state, important decisions | ✅ always (**never trimmed**) |
| L2 active work | current files, recent tool results, working process | ✅ within budget |
| L3 recoverable history | historical tasks, old versions, old tool results | ⚠️ evicted first when over budget; references kept |
| L4 full record | raw messages, events, compaction records | ❌ persisted only; read back on demand |

**Trimming hard constraints:**

1. Never break the pairing between a `tool_call` and its `tool_result` (protocol integrity).
2. Never drop a user-stated constraint or the original goal.
3. If a valid context cannot be built safely, **report an error or pause** — never silently drop key information.
4. Trimming order must be deterministic (same input, same output); no dependence on randomness.

---

## 5. Error semantics

```js
{ code: string, message: string, detail?: object }
```

**Error-code set** (single source of truth; all failure paths produce this shape, never a bare string):

| Code | Scenario |
|---|---|
| `MODEL_UNAVAILABLE` | endpoint unreachable / connection failure |
| `MODEL_TIMEOUT` | request timeout |
| `MODEL_BAD_REQUEST` | 400: arguments or context rejected by the backend; retry is pointless |
| `MODEL_AUTH_ERROR` | 401/403: key or permission problem; retry is pointless |
| `MODEL_NOT_FOUND` | 404: wrong endpoint or model name; retry is pointless |
| `MODEL_RATE_LIMIT` | 429: retry with backoff |
| `MODEL_HTTP_ERROR` | 5xx and other non-2xx responses |
| `MODEL_BAD_STREAM` | SSE frame malformed / mid-stream break, unparseable |
| `MODEL_INCOMPLETE_TOOL_CALL` | tool arguments not fully received (must not be executed prematurely) |
| `TOOL_NOT_FOUND` | unknown tool |
| `TOOL_ARG_INVALID` | argument validation failed (returned structured, not a bare exception) |
| `TOOL_TIMEOUT` | tool timeout |
| `TOOL_FAILED` | tool failed with a captured error |
| `TOOL_DENIED` | denied by the permission policy (not executed) |
| `CONTEXT_OVERFLOW` | the context cannot be built within the budget (distinct from a structural protocol error) |
| `PROTOCOL_INVALID` | malformed message structure: orphan tool result / dangling unsettled call / illegal role |
| `PATH_DENIED` | path leaves the workspace / path traversal |
| `CANCELLED` | user cancellation |
| `CONFIG_INVALID` | invalid configuration |
| `INTERNAL` | unexpected internal error |

---

## 6. Contract change process

1. Update this file first (with the rationale for the change).
2. Then update the corresponding module entries in `docs/FEATURES.md`.
3. Finally change the code and add tests.
4. The three steps must not be reordered.
