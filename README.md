<div align="center">

# NORTHREALM FEATHER

### 北 境 灵 羽

**Let your ideas take flight.**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`Open Source` · `Lightweight` · `Resource-Efficient` · `Local-Model-First`

</div>

<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

<div align="center">

## A lightweight local Agent foundation, built for the GPU you already own.

</div>

**Northrealm Feather is a pure local Agent foundation for developers** — a clean, fast,
stable runtime that handles understanding, planning, memory, scheduling, and execution.
It is **not** a collection of built-in features. It is a lean base that programmers extend
with their own tools through a unified extension interface. Two audiences:

- **Home users / tinkerers:** install, point it at a local model, use it. No setup beyond
  a model service.
- **Programmers:** a stable, fast, minimal Agent base for local development. Build your
  own tools, plug them in, and extend what Feather can do — without touching the core.

**Optimized end-to-end for low-precision models (Q4/Q5/Q8), consumer-grade GPUs (6–8 GB VRAM),
and small KV caches (4K–8K working context).** No datacenter, no 128K window, no vendor lock-in.
Feather is tuned so a 9B quantized model on a home desktop can finish real engineering work in
seconds — not minutes.

## Screenshots

| New chat | Conversation |
|---|---|
| ![New chat](docs/screenshots/en/01-new-chat.png) | ![Conversation](docs/screenshots/en/02-conversation.png) |

| Settings | Model switcher |
|---|---|
| ![Settings](docs/screenshots/en/03-settings.png) | ![Model switcher](docs/screenshots/en/04-model-menu.png) |
| Champion mode | Dual-Agent (Developer + Reviewer) |
|---|---|
| ![Champion mode](docs/screenshots/en/05-champion.png) | ![Dual-Agent](docs/screenshots/en/06-dual-agent.png) |

---

## Why Feather

- **The fastest Agent you can run at home.** A 9B quantized model on a consumer GPU finishes a real engineering task in ~5–12 s. 30 tasks in one session take 106 s total with 0 failures.
- **Built for low-precision models and small KV.** Quantized weights (Q4/Q5/Q8) and a 4K–8K working context are the primary design target — not a fallback. The harness squeezes maximum throughput out of what a small model can actually deliver.
- **Starts in ~250 ms.** No dependency install, no build step — one folder, double-click to run.
- **Runs on a home GPU.** 6–8 GB VRAM is the design point. The harness is tuned to that envelope, not to a datacenter.
- **No install step.** One bundled Node.js runtime, plain JavaScript, no framework or database. The three packages bundled for document generation (docx, exceljs, pptxgenjs) ship inside the release folder — there is nothing to `npm install`.
- **Remembers across sessions.** Dated history and project notes live on disk, independent of context size.
- **Works with any model.** Any OpenAI-compatible endpoint, local or cloud; no vendor lock-in.
- **Protects your model service.** Feather treats the model backend as an external capability it must never take down. It detects each backend's profile (Ollama / llama.cpp / vLLM / cloud / unknown) and adapts request intensity to it; it refuses to start, stop, restart, kill, or reconfigure a model service — that decision belongs to the user. A command policy rejects model-service lifecycle operations before they run, while ordinary inference and model queries pass through.
- **Protects your environment.** Load is paced per backend: Ollama starts conservative, llama.cpp runs moderate, vLLM uses high throughput, unknown backends start conservative. Demotion is fast, promotion is slow and observed; per-backend operating experience persists to a small local file, so a restart resumes cautiously instead of forgetting.
- **Never drifts from your project's goals.** Project constraints live in the system prompt (a permanent, never-evicted layer) and on disk (superseded requirements are marked invalid, not deleted). Even after 10,000 messages of history, project goals are retained — constraints are protected by architecture, not by the model's memory.

**The Agent foundation for the hardware you own.** Northrealm Feather is a general-purpose
**local AI Agent foundation** whose entire engineering budget is spent making a **quantized
4B–9B model on a 6–8 GB consumer GPU** do real work as fast as the hardware allows. The core
handles *understanding, planning, memory, scheduling, and execution*; domain capabilities
(Office, data processing, engineering tools, custom business logic) are added by developers
through a unified extension interface — not baked into the core. The design targets are
explicit and non-negotiable: **low-precision weights** (Q4/Q5/Q8), **small KV cache** (4K–8K
working context, not a nominal 128K), **one consumer GPU**, **zero extra services**. Every
optimization in the harness — prefix stability for KV reuse, budget-aware tool output, dynamic
execution budget, no-progress closure, deterministic memory retrieval — exists to raise
throughput inside that envelope. It stays fully model-agnostic: any OpenAI-compatible endpoint,
local or cloud. But a small quantized model on a home GPU is not an afterthought — it is the
product.

**Pure by construction.** Zero application dependencies, zero `npm install`, no web framework,
no Electron, no database daemon, no container, no installer, no registry writes, no PATH edits.
The whole product is one folder that starts instantly: a bundled pinned Node.js runtime plus
plain JavaScript. Nothing else ships — no plugins, no telemetry, no background services.


## Features

- **Independent Agent core.** A complete model-calling loop with streaming, tool execution, and task state management — no external agent framework required. The core is the foundation; extensions plug in through a unified tool interface.
- **Model-agnostic.** Works with any OpenAI-compatible model endpoint (local or cloud); local models are a first-class use case, not an afterthought.
- **Task delegation.** Decomposes complex work into subtasks that run in isolated contexts, keeping a single window free of unrelated detail. Subtasks inherit the parent's permissions, cancellation signal, and budget, and report results back to the parent.
- **Attention control.** Builds every model request through a single context builder that enforces a token budget, protects user goals and constraints, deduplicates repeated tool output, and — only when deterministic trimming is insufficient — falls back to a semantic summary.
- **Reliable execution.** A seven-state task model, side-effect-safe recovery (an unresolved tool call is never blindly replayed), cancellation that kills the child process tree, and a command policy that rejects dangerous commands before they run.
- **Model service resilience.** Feather treats a model service as an external capability that can come and go. When a local model server is briefly offline, a running task enters a waiting state instead of failing; the service is re-checked with bounded backoff, and the task resumes automatically once the service is back. A failed connection never takes down the application.
- **Adaptive load control.** Beyond availability, Feather regulates *sustained* working intensity. A per-backend load controller works in three tiers — normal, conservative, and low-load — and applies request pacing at the single model-request entry point. Demotion is fast (a sustained anomaly drops the tier immediately); promotion is slow (it requires a run of consecutive stable successes plus an observation window, so one quick recovery does not restore full intensity). Recognized Ollama backends start in the conservative tier by default. The controller persists a small amount of per-backend operating experience (current tier, recent anomalies, observed stable interval) to a local file, so a restart resumes from a conservative stance rather than forgetting what it just observed. Throttle waits are always interruptible: a user can stop or cancel a task during a cooldown. The design stays lightweight — a few tiers, a few objective counters, and one small file; no scheduler platform, no resident monitoring model, no database.
- **Web chat interface.** A built-in chat GUI (Node HTTP + server-sent events) provides session management, streaming responses, live tool status, model connection status, and light/dark themes — no Electron, no framework, no login.
- **Multi-model configuration.** Configure multiple model endpoints and switch between them at runtime. The active model, connection state, and per-model capabilities are shared between the CLI and the GUI.
- **Session persistence.** Sessions are stored as append-only event logs; a task can be resumed after an interruption, with completed work preserved.
- **Portable deployment.** A single folder with a bundled Node.js runtime. No installer, no package manager, no admin rights.

## Quick start

Feather ships as a portable program. Download the release archive, extract it, and double-click `Start-GUI.cmd` — it prints the address and port, then opens the web chat interface in your browser automatically. `Stop-GUI.cmd` stops the service from anywhere. With Node.js 22+ installed you can also drive the CLI directly:

```
Start-GUI.cmd                              # web chat UI (auto-opens the browser; /nobrowser to skip)
Stop-GUI.cmd                               # stop the service (respects a custom port)
Doctor.cmd                                 # environment / config / model-service report

runtime\node\node.exe app\cli\main.mjs doctor
runtime\node\node.exe app\cli\main.mjs run "Read the src/ directory and summarize this project"
runtime\node\node.exe app\cli\main.mjs chat
runtime\node\node.exe app\cli\main.mjs resume <task-id>
runtime\node\node.exe app\cli\main.mjs log <session-id>
```

### Configuration

Edit `config/feather.json`. Multiple model endpoints can be defined and selected at runtime:

```jsonc
{
  "activeModel": "local",          // which entry in "models" is currently active
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // any OpenAI-compatible endpoint
      "modelId": "qwen3-8b",       // model name, as reported by your model service
      "contextWindow": 32768,      // logical context window the harness targets
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                  // step budget per task
  "language": "auto"               // "zh" | "en" | "auto"
}
```

`Doctor` lists the models exposed by a configured endpoint so you can copy the exact model name. A model service is a user-provided external capability: Feather starts and remains usable (sessions, config, logs, and the chat GUI) even when it is offline, and a waiting task resumes automatically once the service is reachable again.

## Architecture

Feather is a single Node.js 22+ ESM process with zero third-party dependencies.

```
cli/main.mjs                 entry point: run / resume / chat / sessions / log / doctor
gui/server.mjs               web chat interface (HTTP + SSE), reuses the same agent core
  core/loop.mjs              agent loop: build context → call model → execute tools → continue
    core/context.mjs         context builder (budget, working set, dedupe, compaction fallback)
    core/budget.mjs          token estimation and budget planning
    core/state.mjs           task state machine
    models/gateway.mjs       streaming model calls, error classification, bounded retry
    tools/registry.mjs       tool execution, timeout, cancellation, output budget
    tools/fs.mjs             file tools (list / read / write / edit / search)
    tools/terminal.mjs       command execution (cancellable, process-tree teardown)
    storage/session.mjs      session persistence (event log + artifacts)
  core/task.mjs              task delegation (isolated-context subtasks)
  runtime/paths.mjs          workspace path guard (fail-closed)
  runtime/policy.mjs         command permission policy (deny-list pre-execution guard)
  runtime/model-config.mjs   model configuration (multi-endpoint, CLI/GUI shared)
  runtime/model-health.mjs   model service availability monitoring and recovery
```

The full module contracts — states, data shapes, error semantics, and the context-layering rules — are documented in [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md).

## Memory

Feather keeps memory on disk and loads only what the current task needs, so memory capacity is independent of the model's context window. Long-term experience is archived by date from the append-only session event log; project continuity is kept in a three-level structure (project overview, module index, per-module notes). On each run the relevant project memory is loaded into the system prompt, and on completion the result is written back. A `search_memory` tool lets the model look up past sessions and project notes on demand.

Compared with the common approaches:

- **No vector database, embeddings, or extra services.** Memory is plain Markdown plus the event log you already have; retrieval is deterministic and runs on the CPU, with no third-party dependencies.
- **No fixed-size summary buffer.** Nothing is compressed into a single rolling paragraph. History stays in dated files and is found when needed, so old work does not consume context budget.
- **Project state survives sessions.** Project conventions, module layout, and recorded requirements are reloaded in a new session, instead of being reconstructed from chat each time.
- **Memory is data, not instructions.** Loaded memory is presented as reference material, not as directives; explicit user instructions always take precedence.

## Performance and resource usage

All numbers are measured runs from this repository, not estimates. The v0.5.0 figures
come from four local OpenAI-compatible backends of different classes, so the results map
to a backend *profile* rather than a single fixed machine: a conservative single-process
server (Ollama), a high-throughput batch server (vLLM), and two llama.cpp variants
(a dense 27B with speculative decoding and a 256K-context MoE). Every backend was
exercised through the same `chatStream` path — discovery, profile detection, a real
question, a tool call, streaming, and a health check — and each figure can be reproduced
by running the corresponding script in `scripts/` against your own endpoints. The model
identifiers below are the ones reported by each service at test time.

### Task throughput

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| Run | Tasks | Wall time | Avg / task | p50 | p95 | Failures |
|---|---|---|---|---|---|---|
| Capability baseline (6 categories) | 12 | 88.5 s | 7.4 s | 6.6 s | 12.6 s | 0 |
| Stability, 10 tasks | 10 | 67.6 s | 6.8 s | — | — | 0 |
| Long session, 30 tasks | 30 | 106.1 s | 3.5 s | — | — | 0 |
| Resource audit, 20 tasks | 20 | — | — | — | — | 0 |
| 8-task eval (T01–T08) | 8 | 50.0 s | 6.2 s | 6.2 s | 14.3 s | 0 |

30 consecutive tasks in one session complete in **106 s** (3.5 s average), with **0 context
overflow, 0 no-progress stalls, 0 failures**, and a 24.7 MiB RSS delta across the whole run.

### Small-model capability (qwen3.5:4b, 4B)

| Scenario | Result |
|---|---|
| Cross-session project recovery | PASS |
| Cross-module work | PASS |
| Requirement change mid-task | PASS |
| Single-task complex long chain (8 steps) | PASS |
| Tool failure → self-repair | PASS |
| Satisfied goal: no spurious edits | PASS |

A 4B quantized model completes multi-step engineering work — reading, editing, executing,
verifying — with 0 external services.

### Memory recall (qwen3.5:4b)

| Scenario | Result |
|---|---|
| Cross-session project recovery (R01) | PASS |
| Cross-module context (R02) | PASS |
| Requirement change (R03) | PASS |

### Local GUI endpoint latency (p50 / p95, ms)

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### Prefix stability and KV reuse

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

Moving the eviction list to the end of the request raised prefix reuse from 44.1% to 54.7% and
cut task time from 27.2 s to 20.6 s (−24%). At 16K, in-task KV reuse reached 81.9%.

### Resource footprint

| Metric | Value |
|---|---|
| RSS growth over 20 tasks | 3.2 MiB total (~160 KB / task) |
| Heap growth over 20 tasks | 680 KB total (~34 KB / task) |
| Idle recovery after GC | 12 KB RSS, 22 KB heap |
| RSS over 30-task session | 53.7 → 79.6 MiB (24.7 MiB delta) |

### Multi-backend acceptance (v0.5.0)

The harness was exercised against four local backends, each through Feather's own
`chatStream` path (not raw HTTP): model discovery, profile detection, a real question,
a tool call, streaming, and a health check. All four passed with 0 anomalies.

| Backend class | Model class | Detected profile | Q&A | Tool call | Health |
|---|---|---|---|---|---|
| Ollama (single-process) | 9B, Q4 | ollama / conservative | 1624 ms | 1121 ms | 207 ms |
| vLLM (batch server) | 27B dense | vllm / high-throughput | 317 ms | 527 ms | 22 ms |
| llama.cpp (MTP) | 27B dense, PQ2_0, 240K ctx, speculative | llama-cpp / moderate | 648 ms | 607 ms | 75 ms |
| Strata (MoE) | QWEN4 35B MoE, 256K ctx, 8070 experts | llama-cpp / moderate | 1768 ms | 4559 ms | 11 ms |

Q&A is a short factual question ("answer with just the number"); tool call is a
`get_weather` request; health is a model-list round-trip. The MoE backend is the slowest on
a cold first request (experts load into VRAM) but reaches 111–127 tok/s once cached; vLLM is
the most stable (108 / 115 / 115 ms across three consecutive requests, ~7 ms spread).

### End-to-end agent latency (MoE backend, v0.5.0)

Five representative tasks, run twice each (R1 = cold, R2 = warm cache) through the full
AgentLoop (context build → model call → tool execution → verification):

| Task | R1 total | R2 total | R2 TTFT | R2 tok/s | Result |
|---|---|---|---|---|---|
| Simple question | 163 ms | 46 ms | 30 ms | 43.5 | PASS |
| Reasoning | 851 ms | 57 ms | 34 ms | 35.1 | PASS |
| Code generation | 1178 ms | 161 ms | 27 ms | 111.8 | PASS |
| Tool call | 1711 ms | 241 ms | 25 ms | 112.0 | PASS |
| Long output (107 tok) | 2729 ms | 846 ms | 24 ms | 126.5 | PASS |

10 / 10 succeeded; average total 798 ms, average TTFT 338 ms, aggregate 40.5 tok/s.
The warm-cache TTFT stays under 35 ms, so the harness overhead (streaming, load control,
tool convergence) is negligible against model time.

### Memory does not drift (v0.5.0)

Project goals are kept in two places the eviction layer never touches: the system prompt
(permanent) and the on-disk project store (superseded requirements are marked invalid, not
deleted). A context-builder stress test confirms the guarantee:

| Old-task messages in history | Build time | Final request | Evicted | Project goal retained |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | yes |
| 1,000 | 59 ms | 485 tok | 127K tok | yes |
| 5,000 | 182 ms | 505 tok | 675K tok | yes |
| 10,000 | 354 ms | 507 tok | 1.36M tok | yes |

After 10,000 messages of history, the outgoing request is still ~507 tokens and the project
constraints are intact — the model is never asked to "remember" the goal, because the goal
lives in the protected layer, not in the message history. A requirement change invalidates
the old entry on disk (it does not come back on the next read), and a model's counter-
suggestion is never promoted to a recorded user requirement. 31 deterministic tests cover
these paths; 388 / 388 pass.

### Model-service self-protection (v0.5.0)

Feather detects each backend's profile from its name, port, and reported metadata, then
applies the matching load policy. Inference requests and model queries always pass;
model-service lifecycle operations (start / stop / restart / kill / reconfigure, across
shell, PowerShell, and service commands) are denied before execution. This is a finite
command-parsing boundary, not an OS sandbox — the real guarantee is that Feather has no
code path that starts or stops a model service, so it cannot take the model that powers it
down.

Feather is engineered to raise the effective utilization of the intelligence a given model
already has, rather than to require a larger model:

- **Fewer wasted tokens.** Deduplication collapses byte-identical tool output; the working set keeps recent work and evicts only older, recoverable detail; a semantic summary is invoked only when deterministic trimming cannot satisfy the budget.
- **Prefix stability.** The system prompt is byte-stable, so a model backend can reuse its KV-cache prefix across requests. Each request records a prefix hash as a logical-prefix-stability indicator (not a physical cache-hit metric).
- **Bounded work.** A per-task step budget and a no-progress detector stop unproductive loops rather than letting them run to the limit.
- **Deterministic memory.** Recall is keyword and structure based, runs on the CPU, and needs no embedding model or vector store — the 4B model can search its own history without consuming GPU memory.


### v0.9.0 — 4-Group Adaptive Benchmark (qwen38-27b-vllm, 12/15)

Four groups × three file tiers (S=2 files, M=6 files, L=15 files), each run through
the full AgentLoop with `--no-adaptive` (deterministic path, no subtask delegation):

| Group | Config | S (2 files) | M (6 files) | L (15 files) |
|---|---|---|---|---|
| A | layering off, attention off | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| B | layering on, attention off | 14630 tok, 2 req, PASS | 16303 tok, 2 req, PASS | 20110 tok, 2 req, PASS |
| C | layering off, attention on | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| D | all on | 14630 tok, 2 req, PASS ×3 | 16303 tok, 2 req, PASS ×3 | 20110 tok, 2 req, PASS ×3 |

D vs A token overhead: **2–4%** (was 7–14% on 12/06 baseline). D group ran 3× per tier
for stability; all 18 runs passed with 0 failures, 0 subtasks, 0 compactions.
TTFT: 97–258 ms (warm), first request 468–1620 ms (cold).

### v0.9.0 — B-E Benchmark (qwen3.5:9b Ollama, 12/15)

Baseline (layering off) vs adaptive (layering auto), S (2 files) and L (8 files), 3 runs each:

| Run | Config | Tier | Avg Token | Avg Requests | Median Wall | Median Cached | Success |
|---|---|---|---|---|---|---|---|
| AS | baseline | S (2) | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | baseline | L (8) | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | adaptive | S (2) | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | adaptive | L (8) | 251019 | 9 | 21399 ms | 234711 | 3/3 |

Adaptive mode adds **~4% tokens** (ES vs AS: 29935 vs 28792; EL vs AL: 251019 vs 242435)
for the layering overhead. Wall time is within 2% between baseline and adaptive.
TTFT after cold start: 112–215 ms (S), 118–276 ms (L). Cached tokens: 85–93% of prompt.
All 12 runs passed, 0 failures, 0 compactions, 0 subtasks.


## Extension API (v0.6.0)

v0.6.0 defines the **generic tool extension interface**. Programmers can register custom
tools as standalone ES Module files — no core modification, no rebuild, no plugin framework.

### Module contract

Each extension is a `.mjs` file placed in the extensions directory (default
`~/.feather/data/extensions/`, override via `FEATHER_EXTENSIONS_DIR`):

```javascript
export default {
  name: 'my_tool',           // unique identifier (snake_case)
  description: 'What it does.',  // the model reads this to decide when to call it
  parameters: {              // JSON Schema subset
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = may modify external state
  timeoutMs: 30000,         // execution timeout (default 30 s)

  async handler(args, ctx) {
    // args: validated parameters from the model
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### What Feather provides

| Concern | Handled by |
|---|---|
| Discovery | Startup scan of `.mjs` files (sorted, deterministic) |
| Registration | `registry.register()` — same path as built-in tools |
| Parameter validation | JSON Schema subset (type / required / enum) |
| Execution | Unified executor: timeout / cancellation / output budget |
| Result delivery | Structured result → tool message → model sees it next step |
| Error isolation | One broken module does not block others or startup |
| Name conflict | Built-in tools are never overwritten (Fail-Closed) |

### What Feather does **not** provide

- Plugin marketplace, dependency manager, or version resolver
- Multi-user permissions or enterprise access control
- Hot-reload or background watcher
- OS-level sandbox (extensions run with the process's own privileges — they are
  trusted code that you wrote or deliberately installed)

### Developer workflow

```bash
# 1. Drop your tool into the extensions directory
cp my-tool.mjs ~/.feather/data/extensions/

# 2. Restart Feather — the tool is registered automatically
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. The model now sees it and can call it
$ feather run "Use my_tool to process report.csv"
```

Full reference: [docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md).
Working example: [examples/extensions/file-info.mjs](examples/extensions/file-info.mjs).

## Git & Network (v0.6.1)

### Git-native development

Feather participates in real software development through the system Git CLI (no new
Git tool, no Git SDK — all operations go through `execute_command`):

| Capability | How |
|---|---|
| Repository | `git init`, `git clone`, `git status`, `git log`, `git diff`, `git show` |
| Branching | `git branch`, `git checkout`, merge, conflict detection & resolution |
| Modification | `git add`, `git commit` |
| Sync | `git fetch`, `git pull`, `git push` |
| Remote | `git remote -v`, `git remote add/set-url/remove` |
| Tags | `git tag`, `git tag -d` |

Platform-agnostic: works with any Git protocol remote (GitHub, GitLab, Gitea,
Bitbucket, self-hosted). Authentication reuses the system's Git Credential Manager
or SSH agent — Feather never stores or displays tokens.

Workspace protection is built into Git itself: uncommitted changes block checkout,
untracked files are never auto-cleaned, and force-push/reset require explicit user
authorization through the agent's operation constraints.

### Lightweight HTTP access

A new built-in `http_get` tool lets the model fetch text or JSON from a known URL
using Node.js built-in modules (zero dependencies):

- **Methods**: GET, HEAD
- **Response**: text or JSON (auto-formatted), max 1 MB (truncation flagged)
- **Timeout**: 1 s – 120 s (default 30 s)
- **Redirects**: manual follow, max 5 hops, per-hop safety check
- **Security**: cloud metadata address blocked, non-http/https redirects blocked,
  URL credentials redacted in all output
- **Read-only**: no POST/PUT/DELETE, no script execution, no binary download

### Proxy configuration

The `http_get` tool supports three proxy types, configurable in
`config/feather.json` or via the `FEATHER_PROXY` environment variable:

```jsonc
// config/feather.json
{
  "proxy": "socks5://127.0.0.1:7890",
  // or: "http://127.0.0.1:1080"
  // or: "https://proxy.corp.com:3128"
  // or: "socks5://user:pass@127.0.0.1:7890"
}
```

| Proxy type | Use case |
|---|---|
| `http://host:port` | HTTP forward proxy (CONNECT tunnel for HTTPS targets) |
| `https://host:port` | TLS proxy |
| `socks5://host:port` | SOCKS5 proxy (no-auth or username/password) |

**Model calls are not proxied.** The model always connects to the local `baseURL`
directly (e.g. `http://127.0.0.1:11434/v1`). Only the `http_get` tool and Git
commands read the proxy setting. This is the intended design: the model runs
locally, while GitHub, API documentation, or other remote resources can be
reached through a proxy when the network requires it.

### Git proxy integration

Git commands (clone, fetch, pull, push) share the same proxy configuration as
`http_get`. When a proxy is configured, Feather injects the standard
`http_proxy` / `HTTPS_PROXY` environment variables into the Git subprocess.
For SOCKS5 proxies, `socks5h://host:port` is injected (Git/libcurl supports
the `socks5h` protocol with proxy-side DNS resolution).

This does not modify the user's global Git configuration, Credential Manager,
or SSH agent. Only Git commands receive proxy injection — model calls and
other commands are unaffected.

| Proxy type | Git injection |
|---|---|
| `http://host:port` | `http_proxy` + `HTTPS_PROXY` = proxy URL |
| `https://host:port` | `http_proxy` + `HTTPS_PROXY` = proxy URL |
| `socks5://host:port` | `http_proxy` + `HTTPS_PROXY` = `socks5h://host:port` |

> **Note**: `GIT_HTTP_PROXY` / `GIT_HTTPS_PROXY` are **not** recognized by
> Git 2.55 (verified by test). The standard `http_proxy` / `HTTPS_PROXY`
> variables are used instead.

### Delete protection (v0.6.2)

Feather intercepts common file-deletion commands **before execution** and
redirects the model to the safe `delete_file` tool (trash, restorable):

| Command | Action |
|---|---|
| `rm` / `rm -rf` (workspace path) | Blocked → use `delete_file` |
| `rmdir` / `rd /s` (workspace path) | Blocked → use `delete_file` |
| `del` / `erase` (workspace path) | Blocked → use `delete_file` |
| `Remove-Item` (workspace path) | Blocked → use `delete_file` |
| `git clean -f` / `-fd` / `-x` | Blocked → use `delete_file` per file |
| `git clean -n` (dry-run) | Allowed (read-only) |
| `git rm` (removes working file) | Blocked → use `delete_file` |
| `git rm --cached` (index only) | Allowed (file preserved) |

System-level deletes (drive root, system dirs) are already blocked by the
policy engine. This is a string-level minimum interception, **not** an OS
sandbox — scripts calling `fs.unlink()` directly are outside this protection.

## Project Trash (v0.6.2)

Feather never permanently deletes files. Every deletion is a **move to
`.feather-trash/`** in the project root:

- **Safe delete**: `delete_file` tool moves files/directories to the trash with
  full metadata (original path, timestamp, file list, size).
- **Restore**: `restore_file` puts files back to their original location.
  If the original path is occupied, restoration is refused (no overwrite).
- **Browse**: `list_trash` shows all trashed items sorted by time.
- **Git-safe**: `.feather-trash/` is automatically excluded from Git via
  `.git/info/exclude` (local, not committed, doesn't affect other developers).
- **No auto-clean**: Feather never empties the trash, deletes by age, or
  cleans up for space. The user decides when files are permanently removed.

The trash preserves original directory structure and file metadata. Each
deletion gets a unique operation ID, so duplicate filenames never overwrite
each other.

### Reliability enhancements (v0.7.0)

- **Cross-volume (EXDEV) fault tolerance.** When a same-volume `rename` fails
  with EXDEV, the fallback is split into three independent stages: (1) copy,
  (2) size verification, (3) source unlink. If the source unlink fails after a
  successful copy, both the original and the trash copy are preserved — the
  trash copy is never destroyed.
- **Restore verification.** Cross-volume restore verifies file size after copy
  and before deleting the trash copy. An incomplete copy is removed and the
  trash copy is preserved.
- **Metadata write protection.** A failure writing `metadata.json` no longer
  throws an unhandled exception. The file is already safely in the trash; the
  user is warned that `list_trash` may not show the entry.
- **18 fault-injection tests** covering all EXDEV scenarios, full lifecycle
  closure, Windows Junction/symlink handling, and Git exclude compatibility.

### Delete interception and Git protection

In addition to the built-in `delete_file` tool, Feather intercepts common
destructive shell and Git commands **before execution** and redirects the agent
to the recoverable trash:

| Command | Handling |
|---|---|
| `rm` / `rmdir` / `del` / `rd` / `Remove-Item` (workspace paths) | Blocked, file preserved |
| `git clean -f` / `-fd` / `-x` | Blocked |
| `git rm` (actual deletion) | Blocked |
| `git reset --hard` | Blocked — discards uncommitted changes |
| `git restore <file>` | Blocked — overwrites working-tree file |
| `git checkout -- <file>` | Blocked — overwrites working-tree file |
| `git switch -f` / `git checkout -f` | Blocked — force-overwrites on branch switch |
| `git clean -n` (dry run) | Allowed — read-only preview |
| `git rm --cached` (index only) | Allowed — does not touch working tree |
| `git restore --staged` (index only) | Allowed — does not touch working tree |
| `git checkout <branch>` (normal switch) | Allowed — Git protects uncommitted changes itself |

Paths with spaces and quotes (`rm -rf "my project"`), absolute paths within the
workspace, and relative paths (`./temp`) are all recognized. The user can still
bypass the interception by re-enabling the command in configuration; this is a
**minimum string-level guard, not an OS-level sandbox**.

### Security boundary

Feather's file protection is intentionally limited:

- **Implemented**: built-in trash tools, pre-execution interception of common
  destructive commands, Git coverage-operation protection, and trash data
  integrity (no overwrite, symlink-safe, path-traversal guarded, source
  preserved on failure, EXDEV cross-volume fault tolerance, restore
  verification, metadata write protection).
- **Limitation**: interception is string-level. Deletions inside scripts
  (`fs.unlink()`, `shutil.rmtree()`, `os.remove()`) are not intercepted —
  that would require OS-level permission isolation, which Feather does not
  build.
- **Not claimed**: complete security isolation, absolute undeletability, or
  "files can never be lost". The final safety net is the workspace path guard
  (Fail-Closed) in `runtime/paths.mjs`.

## Roadmap

- **v0.95.0** — Engineering-workflow release. Added code intelligence: symbol search, definition and reference lookup, cross-file dependency analysis, and static call-graph impact analysis. Added precise editing: exact-text matching, multi-occurrence edits, and multi-file batch edits with checkpoint-based recovery. Added task-level file snapshots with change review and single-file / task-level revert in both GUI and CLI. Added project `AGENTS.md` discovery at the workspace root and in subdirectories, scoped to the files each convention applies to. Improved browser rendering and screenshot capture, plus basic multimodal tool feedback. Fixed oversized titles in the conversation-history sidebar (sidebar titles now use the intended 12.5px while the chat header title stays 15.5px). Restored grouped tool calls and the segmented collaboration report when reopening or refreshing a conversation, with success/failure counts derived from structured tool outcomes. 1223 automated tests passing.
- **v0.9.0** — Major release: dual-Agent collaboration (Developer + Reviewer), AI Champion competition with arbitration, free model role assignment, full GUI internationalization (10 languages), model configuration center, file preview (SVG/HTML/PNG/TXT/JSON with source toggle), adaptive load control, dynamic execution budget, project memory, 1004 automated tests.
- **v0.8.2** — Native document creation foundation released: Word (create / images / tables / sections), Excel (create / multiple sheets / formulas / conditional formatting / **native, truly editable charts** — bar/line/pie), PowerPoint (create / layouts / images / basic visual design), Markdown, HTML, multi-source document synthesis, existing-Word modification, document reading and attachment handling, unified GUI/CLI/subtask tool entry. 667/669 automated tests, real Microsoft Excel 16 verified (5/5 scenarios, no repair prompt).
- **v0.8.0** — Document generation hardening: H1 heading preservation in Markdown→Word/Excel/PPT, native Excel chart references with correct sheet names, multi-source merge with per-source H1 retention, Word document modification (modify_word_doc), 77/77 document tests, MS Office COM verified.
- **v0.7.0** — Data protection upgrade: trash reliability (EXDEV fault tolerance + restore verification + metadata protection + 18 fault-injection tests), Git proxy real-connectivity verification (GitHub six-stage pass).
- **v0.6.2** — Project trash (safe delete with restore), Git proxy (standard env vars), delete command interception with Git coverage-operation protection.
- **v0.6.1** — Git-native development, `http_get` tool, proxy support (HTTP/HTTPS/SOCKS5).
- **v0.6.0** — Extension API: generic tool interface, developer documentation, reference examples.
- Office document editing as the first community extension case (not in core).
- Semantic compaction tuning under sustained context pressure.
- Richer GUI capabilities: attachments, drag-and-drop images, and per-model reasoning options.
- Comparative benchmarking against other agent harnesses under identical model and hardware conditions.
- Multi-GPU and CPU-only backends.

## Contributing

Issues and pull requests are welcome. The codebase is deliberately small; contributions that keep the core lean and dependency-free are preferred. See [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) for the module boundaries and change process.

## License

Apache License 2.0. See [LICENSE](LICENSE).

The bundled Node.js runtime is third-party software under the MIT license; see `licenses/THIRD-PARTY-NOTICES.md` in the release package.

---

<div align="center">

**Let your ideas take flight.**

</div>
