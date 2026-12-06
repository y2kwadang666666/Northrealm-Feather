<div align="center">

# NORTHREALM FEATHER

### 北 境 灵 羽

**Let your ideas take flight.**

`Open Source` · `Lightweight` · `Resource-Efficient` · `Local-Model-First`

</div>

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

Northrealm Feather is an independently engineered, lightweight, resource-efficient, general-purpose **Agent Harness**. It is optimized for local models and constrained computing environments — limited VRAM, quantized weights, small KV caches, and 8K–32K context windows — while remaining fully model-agnostic: it runs against any OpenAI-compatible endpoint, whether a local inference server or a cloud API.

Feather carries its own pinned Node.js runtime, has zero third-party application dependencies, and runs as a single portable folder.

## Features

- **Independent Agent core.** A complete model-calling loop with streaming, tool execution, and task state management — no external agent framework required.
- **Model-agnostic.** Works with any OpenAI-compatible model endpoint (local or cloud); local models are a first-class use case, not an afterthought.
- **Task delegation.** Decomposes complex work into subtasks that run in isolated contexts, keeping a single window free of unrelated detail. Subtasks inherit the parent's permissions, cancellation signal, and budget, and report results back to the parent.
- **Attention control.** Builds every model request through a single context builder that enforces a token budget, protects user goals and constraints, deduplicates repeated tool output, and — only when deterministic trimming is insufficient — falls back to a semantic summary.
- **Reliable execution.** A seven-state task model, side-effect-safe recovery (an unresolved tool call is never blindly replayed), cancellation that kills the child process tree, and a command policy that rejects dangerous commands before they run.
- **Session persistence.** Sessions are stored as append-only event logs; a task can be resumed after an interruption, with completed work preserved.
- **Portable deployment.** A single folder with a bundled Node.js runtime. No installer, no package manager, no admin rights.

## Quick start

Feather ships as a portable program. Download the release archive, extract it, and run `Start.cmd` (Windows) or `node app/cli/main.mjs` (if you already have Node.js 22+):

```
Start.cmd doctor                       # report runtime, config, and available models
Start.cmd run "Read the src/ directory and summarize what this project does"
Start.cmd run "Write fizzbuzz.mjs, run it, and confirm the first 15 outputs"
Start.cmd chat                         # interactive session
Start.cmd resume <task-id>             # resume an interrupted task
Start.cmd log <session-id>             # inspect a session's event log
```

### Configuration

Edit `config/feather.json`:

```jsonc
{
  "model": "qwen3-8b",        // model name, as reported by your model service
  "baseURL": "http://127.0.0.1:11434/v1",   // any OpenAI-compatible endpoint
  "contextWindow": 32768,     // logical context window the harness targets
  "maxOutputTokens": 4096,
  "maxSteps": 12,             // step budget per task
  "language": "auto"          // "zh" | "en" | "auto"
}
```

`Doctor` lists the models exposed by your configured endpoint so you can copy the exact model name. A model service is a user-provided external capability: Feather starts and remains usable (sessions, config, logs) even when it is offline.

## Architecture

Feather is a single Node.js 22+ ESM process with zero third-party dependencies.

```
cli/main.mjs                 entry point: run / resume / chat / sessions / log / doctor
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
  runtime/policy.mjs         command permission policy (deny-list, fail-closed)
```

The full module contracts — states, data shapes, error semantics, and the context-layering rules — are documented in [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md).

## Performance and resource usage

Feather is engineered to raise the effective utilization of the intelligence a given model already has, rather than to require a larger model:

- **Fewer wasted tokens.** Deduplication collapses byte-identical tool output; the working set keeps recent work and evicts only older, recoverable detail; a semantic summary is invoked only when deterministic trimming cannot satisfy the budget.
- **Prefix stability.** The system prompt is byte-stable, so a model backend can reuse its KV-cache prefix across requests. Each request records a prefix hash as a logical-prefix-stability indicator (not a physical cache-hit metric).
- **Bounded work.** A per-task step budget and a no-progress detector stop unproductive loops rather than letting them run to the limit.

Exact per-environment numbers depend on the model and hardware in use; the project records measured baselines in its internal audit materials.

## Roadmap

- Semantic compaction tuning under sustained context pressure.
- Desktop UI (a CLI-only surface exists today).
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
