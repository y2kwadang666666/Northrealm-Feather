# ADR-001 · Technology stack

- **Status**: Accepted
- **Date**: 2026-12-06
- **Decision owner**: Feather core engineering

---

## 1. Decision

**Primary language and runtime: JavaScript (ESM, TypeScript-style typing) on Node.js 22.**

- Source form: `.mjs` (ESM), **no build step** (no `tsc`, no bundler), so the code runs and reads directly.
- Runtime: Node.js `>= 22` (developed against v22.22.2).
- Dependency policy: **zero third-party runtime dependencies** — only Node built-ins (`node:fs`, `node:http` / `fetch`, `node:path`, `node:crypto`, `node:test`). Type constraints are enforced through JSDoc plus runtime validation rather than compile time.
- Persistence: **file first (JSONL + JSON)**; SQLite is a candidate to adopt once measured to be necessary (see §5).

## 2. Candidate evaluation (based on the actual environment)

| Candidate | Availability in the environment (measured) | Conclusion |
|---|---|---|
| **Node.js 22** | ✅ v22.22.2, npm 10.9.7 | **selected** |
| Python 3.13 | ⚠️ interpreter present, but **no pip / pip3**, so dependencies cannot be installed and the app cannot be packaged | excluded |
| Rust | ❌ cargo / rustc not installed | excluded (would require installing a large toolchain) |
| Go | ❌ not installed | excluded |
| Bun / Deno | ❌ not installed | excluded |

> **Availability is the primary driver**: the deliverable must be a real, runnable program without installing large system components or downloading large dependencies. **Node is the only candidate that is both already installed and able to meet every requirement with zero dependencies.**

## 3. Per-dimension evaluation (why Node, and at what cost)

| Dimension | Assessment |
|---|---|
| **Core runtime overhead** | Node holds roughly 40–60 MB RSS (see §6); acceptable for the harness's own overhead. Model inference dominates total wall time — language-level performance alone does not make the whole system faster. |
| **Async I/O and streaming** | native `fetch` exposes `ReadableStream`; SSE frames parse naturally; no third-party SDK needed. |
| **Long-running stability** | the event loop suits long-lived connections; the harness spends most of its time waiting on inference, not on CPU. |
| **Process management** | `child_process.spawn` gives precise control over cwd / env / stdio and can kill the process tree (`taskkill /T` on Windows). |
| **Concurrency and cancellation** | `AbortController` / `AbortSignal` are native and flow through both fetch and child processes. |
| **Cross-platform** | the same source runs on Windows / macOS / Linux; path handling via `node:path`. |
| **Memory footprint** | moderate; the token meter uses a heuristic estimate rather than loading a large tokenizer table. |
| **Model protocol adaptation** | OpenAI Chat Completions / Responses, Anthropic, and Gemini are all HTTP + JSON, so hand-written adapters suffice. |
| **Persistence** | JSONL append is fast; SQLite can be reached through `node:sqlite` (a built-in experimental module in Node 22) or an external CLI, so it does not block the current release. |
| **Build and distribution** | zero build: `node cli/main.mjs` runs it. A single-file executable can be produced later via Node SEA. |
| **AI-assisted development efficiency** | high (the codebase is developed in an AI-native workflow, so iteration speed is a key constraint). |
| **Community maintenance cost** | low (no build chain, no dependency hell). |

**Costs (recorded honestly):**

1. **CPU-heavy paths are weaker than Rust/C**: token estimation, large-text processing, and SHA computation. The current heuristic estimate is acceptable in magnitude; if a future stage proves the hot path is a bottleneck, **only that pure-function module** is replaced (module boundaries are already designed as I/O-free pure functions), without overturning the architecture.
2. **No compile-time type checking**: covered by JSDoc + runtime schema validation + `node --test` assertions. **Risk: interface drift is only caught by tests.**
3. **Single-process memory ceiling**: large files must be handled with streaming and external persistence; a file is never read into memory whole.

## 4. Why not multi-language / multi-process

The system is a single-process CLI, and the three engines collaborate within one process through function calls. **No IPC or service split is introduced.** Multi-language, multi-service, or multi-process architectures are adopted only when there is a clear, demonstrated need; there is none here.

## 5. Persistence: file first, SQLite pending measurement

- **Implemented now**: `storage/sessions/<sessionId>/events.jsonl` (append-only) + `meta.json` + `artifacts/` (large tool outputs).
- **Rationale**: the lightest solution that meets the requirement. JSONL can be inspected with `cat` / `grep`, has no dependencies, and carries no schema-migration cost.
- **Conditions for adopting SQLite** (only if measurement shows they are met):
  1. event-retrieval latency degrades once sessions exceed ~1000;
  2. cross-session structured queries are needed (aggregating by token / duration);
  3. crash consistency proves that file writes are insufficient.
- **Access path on Node**: Node 22 already ships `node:sqlite` (experimental), so it would add no third-party dependency; evaluated when the conditions above are met.

## 6. Measured baseline (local, Node's own overhead)

| Metric | Measured value | How captured |
|---|---|---|
| Node version | v22.22.2 | `node --version` |
| Empty-process RSS | see internal audit records | `process.memoryUsage()` |
| Startup to CLI ready | see internal audit records | `performance.now()` |

The numeric values for memory and startup latency are recorded in the internal performance-baseline audit rather than in this document.

## 7. Consequences

- The directory layout creates only modules that actually exist; no empty scaffolding.
- Every module must have **zero third-party dependencies**; introducing one requires a separate ADR stating its purpose and license.
- Core pure logic (budget computation, the state machine, compaction decisions) is **forbidden from calling I/O directly**, keeping the boundary open for localized replacement later.

## 8. Rejected alternatives (one line each)

| Alternative | Reason rejected |
|---|---|
| Rust | toolchain not installed; installing large system components is out of scope; would slow AI-native iteration |
| Python | no pip, so dependency management and packaging are not possible |
| Go | not installed, and there is no pip equivalent for quick acquisition |
| Multi-language mix | violates "no multi-language without a clear need" |
