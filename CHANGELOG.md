# Changelog

All notable changes to Northrealm Feather (北境灵羽) are documented here.

## [0.6.0] - 2026-12-09

### Added
- **Generic tool extension API.** Developers can now register custom tools without modifying Feather core code. A new `tools/extension.mjs` loader scans a designated directory at startup, validates module exports, and registers each tool through the same `registry.register()` path used by built-in tools — identical parameter validation, timeout, cancellation, and output budgeting apply.
- **Extension module contract.** Each extension is a single ES module (`export default { name, description, parameters, handler, sideEffect?, timeoutMs? }`). File-sorted loading guarantees determinism. Name conflicts with built-in tools are rejected (Fail-Closed). A single module's load or validation failure does not block other extensions.
- **Handler return compatibility.** External handlers may return either `{ content: '...' }` or a bare string — both are normalized before entering the unified execution pipeline.
- **Developer documentation.** `docs/EXTENSION_DEVELOPMENT.md` covers the full workflow: directory location, module format, parameter schema, handler and ctx usage, error handling, debugging, and reload.
- **Reference tool.** `examples/extensions/file-info.mjs` demonstrates the complete contract (file metadata: size, mtime, type; structured JSON; explicit error for missing files).
- **E2E verification script.** `scripts/wo036-extension-e2e.mjs` runs the full loop (model discovers tool → calls with correct args → receives result → answers based on result) against any configurable backend.

### Changed
- `cli/main.mjs` `bootstrap()` is now async; loads extensions from `~/.feather/data/extensions/` (override via `FEATHER_EXTENSIONS_DIR`) after built-in tools are registered.
- README (EN + ZH): v0.6.0 positioning as a pure local Agent development foundation for programmers; Extension API section with module contract, what Feather provides/doesn't, and developer workflow.
- README (EN + ZH): MoE backend model label corrected to "QWEN4 35B MoE, 256K ctx, 8070 experts".

### Verified
- 398 / 398 unit tests passing.
- Developer self-development loop on vLLM (27B): model writes `csv_stats.mjs` → register → discover → call → result → modify (add median, strip `\r`) → reload → verify. Full chain, no core modification, no manual code intervention.
- Dual-backend E2E: vLLM 4/4, Strata (QWEN4) 4/4.
- Stability: 6/6 (multi-module, sort determinism, exception, timeout, output truncation, cancellation).
- B02 load control: 40/40. B06 task lifecycle: 20/20. No new regressions.

### Product positioning
v0.6.0 defines Feather's two audiences explicitly:
1. **Home users / local AI enthusiasts** — install and use; no extension development required.
2. **Programmers** — a stable, lightweight, fast local Agent foundation. Feather handles understanding, planning, memory, scheduling, and execution. Developers write their own tools and plug them in through the extension API. No plugin marketplace, no multi-user permissions, no heavy framework.

## [0.5.0] - 2026-12-09

### Added
- **Multi-backend acceptance baseline.** Four local backends (Ollama, vLLM, llama.cpp MTP, llama.cpp MoE) were exercised through the harness's own `chatStream` path: model discovery, profile detection, real Q&A, tool calls, streaming, and health checks. All passed with 0 anomalies. See README "Multi-backend acceptance" for the measured data.
- **Memory non-drift guarantee (verified).** Project goals live in the system prompt (permanent, never evicted) and on disk (superseded requirements marked invalid, not deleted). A 10,000-message stress test confirms the outgoing request stays ~507 tokens with constraints intact. 31 deterministic tests cover requirement persistence, supersedes invalidation, model-suggestion exclusion, and lifecycle states.
- **Model-service self-protection.** Backend profile detection (Ollama / llama.cpp / vLLM / cloud / unknown) drives per-backend load policy. Inference and model queries always pass; lifecycle operations (start / stop / restart / kill / reconfigure, across shell, PowerShell, and service commands) are denied before execution. Feather has no code path that starts or stops a model service.
- **Adaptive per-backend load control.** Ollama starts conservative, llama.cpp runs moderate, vLLM uses high throughput, unknown backends start conservative. Fast demotion, slow observed promotion; per-backend operating experience persists to a local file.
- **Fault-recovery tests.** 429 with Retry-After, 503, timeout, connection reset, and service recovery are verified with mock HTTP services (no real model touched).
- **End-to-end agent latency baseline.** Five representative tasks through the full AgentLoop on a MoE backend: 10/10 succeeded, average total 798 ms, average TTFT 338 ms, aggregate 40.5 tok/s; warm-cache TTFT under 35 ms.

### Changed
- README (EN + ZH) now documents the four foundation guarantees an agent base must provide: model-service self-protection, environment protection, performance baseline, and memory non-drift, with measured data from this repository's own runs.

### Verified
- 388 / 388 unit tests passing.
- Release package built from the committed source; manifest verification included.

## [0.4.0-dev] - 2026-12-08

### Added
- Long-term memory verified in real CLI and GUI sessions (dated archive + monthly index, cross-session recall via `search_memory`).
- Context governance confirmed at a real 8K window (working-set eviction, active task protected, no overflow).
- Model suggestions no longer pollute recorded requirements.
- Subtask memory boundary locked (isolated context, no parent-history inheritance, no long-term memory writes).
- Internal governance metadata stripped before any request leaves the process.

## [0.3.0-dev] - 2026-12

### Added
- Core agent loop with streaming, tool execution, and seven-state task management.
- Portable single-folder deployment with bundled Node.js runtime.
- Built-in web chat GUI (HTTP + SSE).

## [0.2.0-dev] - 2026-12

### Added
- Multi-model configuration with runtime switching.
- Session persistence (append-only event log, resumable tasks).

## [0.1.0-dev] - 2026-12

### Added
- First portable build: CLI + GUI, zero third-party dependencies.
