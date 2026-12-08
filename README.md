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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.1.0--dev%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

<div align="center">

## A small, dependency-free, fast portable Agent Harness.

</div>

## Screenshots

| New chat | Conversation |
|---|---|
| ![New chat](docs/screenshots/en/01-new-chat.png) | ![Conversation](docs/screenshots/en/02-conversation.png) |

| Settings | Model switcher |
|---|---|
| ![Settings](docs/screenshots/en/03-settings.png) | ![Model switcher](docs/screenshots/en/04-model-menu.png) |

---

## Why Feather

- **Starts in ~250 ms.** No dependency install, no build step — one folder, double-click to run.
- **Runs on a home GPU.** Built for 6–8 GB cards with quantized models and a small working context.
- **Zero dependencies.** One bundled Node.js runtime, plain JavaScript, no framework or database.
- **Remembers across sessions.** Dated history and project notes live on disk, independent of context size.
- **Works with any model.** Any OpenAI-compatible endpoint, local or cloud; no vendor lock-in.

**Built for the consumer GPU you already own.** Northrealm Feather is a general-purpose
**Agent Harness** designed for a normal home desktop rather than a datacenter: **6–8 GB of
VRAM**, a **quantized model** (Q4/Q5/Q8), a **quantized KV cache**, and a **small KV cache**
(4K–8K of working context instead of a nominal 128K). Everything is tuned inside those limits,
toward a single goal: **speed**. It stays fully model-agnostic — any OpenAI-compatible endpoint,
local or cloud — but local models on modest hardware are the primary design target, not an
afterthought.

**Pure by construction.** Zero application dependencies, zero `npm install`, no web framework,
no Electron, no database daemon, no container, no installer, no registry writes, no PATH edits.
The whole product is one folder that starts instantly: a bundled pinned Node.js runtime plus
plain JavaScript. Nothing else ships — no plugins, no telemetry, no background services.


## Features

- **Independent Agent core.** A complete model-calling loop with streaming, tool execution, and task state management — no external agent framework required.
- **Model-agnostic.** Works with any OpenAI-compatible model endpoint (local or cloud); local models are a first-class use case, not an afterthought.
- **Task delegation.** Decomposes complex work into subtasks that run in isolated contexts, keeping a single window free of unrelated detail. Subtasks inherit the parent's permissions, cancellation signal, and budget, and report results back to the parent.
- **Attention control.** Builds every model request through a single context builder that enforces a token budget, protects user goals and constraints, deduplicates repeated tool output, and — only when deterministic trimming is insufficient — falls back to a semantic summary.
- **Reliable execution.** A seven-state task model, side-effect-safe recovery (an unresolved tool call is never blindly replayed), cancellation that kills the child process tree, and a command policy that rejects dangerous commands before they run.
- **Model service resilience.** Feather treats a model service as an external capability that can come and go. When a local model server is briefly offline, a running task enters a waiting state instead of failing; the service is re-checked with bounded backoff, and the task resumes automatically once the service is back. A failed connection never takes down the application.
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

Measured on a normal desktop with a consumer GPU; latency figures are local GUI endpoints, timings are one 8K task repeated under two configurations. Numbers are from this repository's own runs and are reproducible.

### Local GUI latency (p50 / p95, ms)

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### Prefix stability: same 8K task, two layouts

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

Moving the eviction list to the end of the request raised prefix reuse from 44.1% to 54.7% and cut task time from 27.2 s to 20.6 s (−24%). At 16K, in-task reuse reached 81.9%.

Feather is engineered to raise the effective utilization of the intelligence a given model already has, rather than to require a larger model:

- **Fewer wasted tokens.** Deduplication collapses byte-identical tool output; the working set keeps recent work and evicts only older, recoverable detail; a semantic summary is invoked only when deterministic trimming cannot satisfy the budget.
- **Prefix stability.** The system prompt is byte-stable, so a model backend can reuse its KV-cache prefix across requests. Each request records a prefix hash as a logical-prefix-stability indicator (not a physical cache-hit metric).
- **Bounded work.** A per-task step budget and a no-progress detector stop unproductive loops rather than letting them run to the limit.

## Roadmap

- Semantic compaction tuning under sustained context pressure.
- Richer GUI capabilities: attachments, drag-and-drop images, and per-model reasoning options.
- Long-run endurance and leak-detection harnesses.
- Comparative benchmarking under identical conditions.

## Contributing

Issues and pull requests are welcome. The codebase is deliberately small; contributions that keep the core lean and dependency-free are preferred. See [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) for the module boundaries and change process.

## License

Apache License 2.0. See [LICENSE](LICENSE).

The bundled Node.js runtime is third-party software under the MIT license; see `licenses/THIRD-PARTY-NOTICES.md` in the release package.

---

<div align="center">

**Let your ideas take flight.**

</div>
