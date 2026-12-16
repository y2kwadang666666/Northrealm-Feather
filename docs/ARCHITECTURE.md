# Architecture

This document describes the module boundaries, data flow, state and persistence, failure semantics, and security boundaries of the Feather core. Each module named here has a corresponding file in the repository.

---

## 1. Runtime form

Feather is a single-process command-line application written in ESM JavaScript for Node.js 22 or newer, with **no third-party runtime dependencies**. There is no server, no daemon, and no database service.

The release is a self-contained package: it bundles a Node.js runtime and is launched from `Start.cmd` after extraction, so the end user installs nothing.

The application root is resolved by `runtime/appRoot.mjs` using a deterministic precedence chain — the `FEATHER_HOME` environment variable, then the portable marker, then the code location — and is **never** derived from the current working directory. Configuration lives under `<root>/config/`, data under `<root>/data/`, and logs under `<root>/logs/`.

```
cli/main.mjs                      Entry point: run / chat / resume / sessions / log / doctor
   │
   ├── core/loop.mjs              Agent loop (drive) + resumeTask (safe resumption)
   │      ├── core/context.mjs    Context builder (runs on every request; working set + dedup + compaction fallback)
   │      │      └── core/budget.mjs       Token estimation / dynamic budget / deterministic trimming
   │      ├── core/state.mjs      Task state machine (guarded transitions + events)
   │      ├── core/task.mjs       Task delegation (delegate_task; subtask context isolation)
   │      ├── models/gateway.mjs  Model gateway (SSE streaming + incremental tool calls + error classification + bounded retry)
   │      ├── tools/registry.mjs  Tool execution (schema validation / timeout / cancel / output budget / artifact archiving)
   │      │      ├── tools/fs.mjs      list / read / write / edit (tristate + anchors + hash + multi) / batch_edit / search / read_output
   │      │      └── tools/terminal.mjs execute_command (cancellable, kills the process tree, gated by policy)
   │      └── storage/session.mjs Session persistence (meta + events.jsonl + artifacts) + findTask
   │             └── core/events.mjs       Append-only JSONL event store
   │
   ├── runtime/paths.mjs          Workspace path guard (fail closed)
   ├── runtime/policy.mjs         Command permission policy (deny-list, fail closed, not a sandbox)
   ├── runtime/appRoot.mjs        Application root resolution (config / data / log location)
   ├── core/contracts.mjs         State enums / error codes / structured error
   └── core/i18n.mjs              UI strings (zh / en, zero dependency)
```

Build and verification tooling (not part of the runtime dependency surface):

```
scripts/build-release.mjs        Assembles the portable package with bundled runtime + self-checks
scripts/lib/fsx.mjs              Recursive copy (works around fs.cpSync where unavailable)
scripts/acceptance.mjs           Repeatable acceptance suite
scripts/probe-model.mjs          Model endpoint probe (PASS / FAIL with evidence)
```

---

## 2. Core execution path

The full path of a single task, mirroring the implementation:

```
cli: feather run "<task>"
 ├─ loadConfig()                  parse feather.json / environment → apiKey is never printed
 ├─ bootstrap()                   createWorkspaceGuard + createSessionStore + createToolRegistry
 ├─ store.create()                write meta.json, create events.jsonl, emit session.created
 └─ runTask()                     [core/loop.mjs]
     ├─ createTask() → task.created                task established (READY)
     ├─ transitionTask(RUNNING)                    state transition + task.state event
     └─ while (true):
         ├─ step guard: stepIndex >= maxSteps → FAILED(step_budget_exhausted)   // never reported as COMPLETED
         ├─ buildContext()                        estimate → dynamic budget → deterministic trim when needed
         │     └─ does not fit → CONTEXT_OVERFLOW (reported as an error, never silently dropped)
         ├─ chatStreamWithRetry()                 SSE parsing → content / reasoning / toolCalls / usage
         │     ├─ text deltas → onDelta → live CLI output
         │     ├─ tool arguments aggregated by index → malformed JSON marked complete=false
         │     └─ retryable errors (unreachable / timeout / 5xx) retried at most once; 4xx and cancel are not retried
         ├─ record assistant message (incl. tool_calls) → message event
         ├─ no tool calls → task.result + transitionTask(COMPLETED) → return
         └─ tool calls present → each one (serial, order-preserving):
             ├─ registry.execute()                schema validation → timeout / cancel → output budget
             │     ├─ FAILED / TOOL_ARG_INVALID / TOOL_NOT_FOUND / TOOL_TIMEOUT
             │     ├─ side-effecting tool times out or is cancelled → OUTCOME_UNKNOWN ("do not re-execute" made explicit)
             │     └─ oversized output → truncated + full text archived + retrievable via read_tool_output
             ├─ append tool message → message event
             └─ no-progress detection: the same tool+args repeating N times → FAILED(no_progress)
```

Every model request passes through `buildContext`; the loop never assembles history on its own.

Task delegation: `core/task.mjs` registers a `delegate_task` tool. A subtask runs in its own session with a clean context (it does not inherit the parent's conversation history), inherits the parent's cancellation signal, permission boundary, model configuration, and workspace, and reports back a result summary and file references rather than its full execution history.

---

## 3. State and persistence

| Object | Location | Notes |
|---|---|---|
| Session metadata | `.feather/sessions/<id>/meta.json` | workspace and model parameters; **no apiKey** |
| Execution events | `.feather/sessions/<id>/events.jsonl` | append-only; messages, state transitions, tool calls and results, and usage all live here |
| Messages | derived from events (in-memory `session.messages`) | rebuilt from events on restart; ordering matches the event stream |
| Full tool output | `.feather/artifacts/<id>/*.txt` | persisted on overflow so the model can read it back |
| Task state | `task.state` events | on crash recovery, a task still `RUNNING` is marked `INTERRUPTED` |

**Invariant**: the event log is the single source of truth; in-memory structures are only projections of it.

---

## 4. Failure semantics

| Situation | Outcome / error code | Consequence |
|---|---|---|
| Arguments are not complete JSON | `MODEL_INCOMPLETE_TOOL_CALL` → FAILED | execution refused; the model is asked to supply full arguments |
| Unknown tool | `TOOL_NOT_FOUND` | a hint about available tools is returned |
| Invalid arguments | `TOOL_ARG_INVALID` | the offending fields are listed in a structured form |
| Read-only tool times out | `TOOL_TIMEOUT` → FAILED | safe to retry |
| **side-effecting tool times out / is cancelled** | `OUTCOME_UNKNOWN` | **automatic retry is prohibited**; verify state before retrying |
| Model unreachable / timeout / 5xx | `MODEL_UNAVAILABLE` / `MODEL_TIMEOUT` / `MODEL_HTTP_ERROR` | retried at most once |
| 4xx / user cancellation | `MODEL_HTTP_ERROR` / `CANCELLED` | not retried |
| Context does not fit the budget | `CONTEXT_OVERFLOW` | the task fails; nothing is silently dropped |
| Path leaves the workspace | `PATH_DENIED` | refused (fail closed) |

---

## 5. Security boundaries

The implemented protections and their limits are stated together.

| Mechanism | Implemented | Boundary |
|---|---|---|
| Workspace path constraint | `runtime/paths.mjs` (post-resolution prefix check + realpath verification) | guards against `..` traversal, absolute-path escape, and symlink escape |
| Argument validation | JSON Schema subset | not full Draft-07 |
| Tool output budget | truncation + artifact + read-back | 256 KB per single read |
| Command execution | real execution, process-tree kill on timeout | **no OS-level sandbox**: no user / network / filesystem isolation |
| Credentials | read only from environment / config; never written to logs or meta | plaintext storage in the environment is the user's responsibility |

> **Explicit statement**: path checks and command-string checks are **not** a security sandbox. System-level isolation is out of scope for the current release.

---

## 6. Not yet implemented

- No multi-agent teams or concurrent scheduling (delegation is limited to subtasks on a single process).
- Semantic compaction exists only as a fallback when a summarizer is supplied; deterministic trimming is the default.
- No KV-cache metrics collection (the system prompt bytes are kept stable).
- No graphical UI (CLI only).
- No MCP integration.
- No SQLite (file-based storage today).
