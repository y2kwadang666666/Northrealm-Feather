# Changelog

All notable changes to Northrealm Feather (北境灵羽) are documented here.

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
