# Changelog

All notable changes to Northrealm Feather (北境灵羽) are documented here.

## [0.95.0] - 2026-12-17

A staged release that improves everyday engineering workflows and fixes the conversation sidebar font size.

- Fixed oversized titles in the conversation history sidebar; sidebar titles now use the intended 12.5px while the chat header title remains 15.5px.
- Added code symbol search, definition and reference lookup, cross-file dependency analysis, and static call-graph impact analysis.
- Added precise text editing, multi-occurrence edits, and multi-file batch edits with checkpoint-based recovery.
- Added task-level file snapshots with change review and single-file/task-level revert in both GUI and CLI.
- Added project AGENTS.md discovery at the workspace root and in subdirectories, scoped to the files each convention applies to.
- Improved browser rendering and screenshot capture, and basic multimodal tool feedback.
- Restored grouped tool calls and the segmented collaboration report when reopening or refreshing a conversation; success/failure counts come from structured tool outcomes.
- Task failures now show a readable reason (for example model not found, auth failure), and the connection test warns when the configured model ID is not available on the server.
- OpenAI-compatible base URLs that omit `/v1` now work automatically: chat requests, model listing, health checks and the connection test normalize `host:port` to `/v1`, while existing custom paths (such as `/api/paas/v4`) are left unchanged.
- Long session titles in the sidebar now ellipsize instead of being clipped; starting a new chat clears the previous task's status and statistics.
- Release packages no longer bundle `config/feather.json`: a blank default config is created on first run, and an existing user config is kept. A new `Upgrade.cmd` migrates config, conversations and workspace from an older package folder, with an automatic backup first.
- Deleting a conversation now removes its stored data on disk as well as from the list, so deleted conversations no longer reappear after a refresh; a running task is refused with a clear message, and deleting the open conversation resets the chat view and status.
- The sidebar now restores automatically when the window is widened after opening in a narrow window (no refresh needed), while an explicit collapse is still respected; static files and the main page are served with `Cache-Control: no-store` and a versioned asset URL, so overwriting an older install no longer uses stale cached scripts or styles.
- Editing a model's Context Window (KV) in Settings now persists correctly: the model list returned by the config endpoint includes context window, max output tokens, temperature and timeout, so reopening the editor shows the saved values instead of falling back to 32K, and custom values are kept. Model health probes now send the configured API key, so key-protected providers are no longer reported as unavailable.

Known limitations: language-server semantics are not included (diagnostics fall back to a syntax check), not every file operation is reversible, and shell file recovery is limited to command interception. Skills, MCP integrations, and web search are not included in this release.

## [0.9.1] - 2026-12-16

### Session management, live execution feedback, and preview stability

A focused hotfix release for issues found in 0.9.0.

- Fixed an issue where the session history could disappear after creating a new conversation.
- Fixed display inconsistencies when switching between conversations, including stale live
  updates and late-arriving history responses from a previous conversation.
- Fixed tool-call summaries to use structured outcome and error fields instead of matching
  wording in output text; improved collapsible reasoning and grouped tool-call records.
- Added live feedback during code generation and tool execution.
- Improved automatic file previews and preview refresh behavior, including stale preview
  cleanup when switching files; added preview panel maximization and layout restoration.
- Improved live statistics for execution steps, elapsed time, tool calls, and token usage;
  unavailable token measurements are no longer reported as zero tokens.
- Improved error handling and overall application stability.

Users of version 0.9.0 are encouraged to upgrade. Please back up your configuration,
conversation history, and workspace files before upgrading.

## [0.9.0] - 2026-12-15

### Major release — Agent collaboration, GUI, and reliability

A significant feature and reliability release, spanning 113 commits since v0.8.2.

**Agent collaboration & dual-model system**
- Dual-Agent (Developer + Reviewer) collaboration with structured verdicts,
  information isolation, and rework loops.
- AI Champion competition mode with independent arbitration model.
- Free model role assignment (dev/review/arbitration) across Ollama,
  llama.cpp, and Strata backends.
- Adaptive dual-model scheduling with backend health checks and load control.

**GUI product experience**
- Full internationalization (10 languages) across all panels, settings,
  and chat UI.
- Model configuration center with CRUD, inference parameters, KV settings,
  and API key protection.
- Settings panel (general / personalization / agent / memory / security /
  data / about).
- File preview system: SVG (visual render + source toggle), HTML (iframe
  preview + source), PNG/JPG, TXT, JSON, with Blob URL lifecycle management
  and CSP hardening.
- Active file tracker, file drag-and-drop into chat, multi-tab document
  viewer with preview tabs.
- Session persistence, model status indicators, task control (pause /
  resume / cancel).

**Reliability & context management**
- Adaptive load control with backend degradation and recovery.
- Dynamic execution budget with step-limit calibration.
- KV cache awareness and context budget governance.
- Project memory, user requirement extraction, and constraint continuity.
- Crash recovery, journal restoration, and attempt lifecycle management.
- 1004 automated tests (1002 pass, 1 known model-dependent, 1 todo).

**Document creation**
- Inherited from v0.8.2: Word, Excel (native editable charts), PowerPoint,
  Markdown, HTML, multi-source synthesis, existing-document modification.

**Infrastructure**
- Green portable deployment (bundled Node.js runtime).
- 10-language README and documentation.
- Apache-2.0 license.

## [0.8.2] - 2026-12-10

### Native document creation foundation — released

Production fix and final release candidate for the native document creation
foundation. This is a hardening release, not a feature expansion.

- **Fixed Excel chart OOXML so Microsoft Excel 16 opens it without a repair
  prompt.** The drawing part content type was corrected to
  `application/vnd.openxmlformats-officedocument.drawing+xml`, the chart part to
  `application/vnd.openxmlformats-officedocument.drawingml.chart+xml`, and the
  `twoCellAnchor` was made to always satisfy Excel's directional requirement
  (`toCol > fromCol` and `toRow > fromRow`). Verified in real Excel 16: 5/5
  scenarios (single/double/triple chart, multi-sheet, bar+line+pie composite)
  open cleanly with no repair dialog and no `[Repaired]` title.
- **Native charts are truly editable.** Chart values reference worksheet cells
  through `<c:f>` formulas (no `numCache`), so editing a cell updates the chart
  on reopen. Verified in real Excel 16: editing a data cell updates the bar
  chart while line/pie charts are unaffected; editing a multi-sheet workbook
  updates only that sheet's chart.

### Frozen capability boundary (WO-040 closed)

- Word: create, images, tables, sections.
- Excel: create, multiple sheets, formulas, conditional formatting, native
  truly-editable charts (bar/line/pie).
- PowerPoint: create, layouts, images, basic visual design.
- Markdown and HTML creation, multi-source document synthesis, existing-Word
  modification, document reading and attachment handling, unified
  GUI/CLI/subtask tool entry.

### Verification

- 667/669 automated tests pass. The 2 failures are model/network-dependent
  (multi-file creation and window pressure) in the current environment and are
  not production defects.
- Real Microsoft Excel 16 visual + COM edit lifecycle verified (7 screenshots).
- Release package integrity verified; GUI starts and serves HTTP 200.

### Known limitation

- Chart **title** word-level editing is recorded as NOT_OBSERVED: a real run
  method exists but no word-level title rewrite has been independently
  confirmed. No code change was made solely to clear this state.

## [0.7.0-r5] - 2026-12-09

### Crash Recovery Audit (R5)

Bug fixes and test additions on top of R4 (7ff18df):

- **Fixed `restoreTrash` variable declaration order.** `actualTrashPath` was
  referenced before declaration in the MOVING-status branch, causing a
  ReferenceError when restoring MOVING entries. The declaration is now placed
  before the status check.
- **Fixed missing `async`/`await` in tool handlers.** `delete_file` and
  `restore_file` in `tools/fs.mjs` called `moveToTrash`/`restoreTrash` without
  `await`, so tool results were Promise objects instead of result objects.
  Both handlers are now `async` with proper `await`.
- **Fixed PM02 Windows EBUSY.** The git-clone cleanup now uses `t.after()` with
  retry logic (5 attempts, 500 ms delay between retries) instead of a single
  `rmSync` call that failed when the git process still held file handles.
- **Fixed R5 test typo.** `cleanProject()` referenced `proi` instead of `proj`.
- **Added 19 crash-recovery tests** (`tests/unit.trash-r5.test.mjs`):
  - 10 abnormal recovery scenarios (E01–E10): MOVING with/without source,
    MOVING with complete/incomplete trash files, double copy, data loss,
    corrupted metadata, restore interruption, repeat restore, name conflict.
  - 2 atomic write verification tests (A01–A02).
  - 2 SHA-256 content verification tests (H01–H02).
  - 5 original R5 tests (M01, S01, T01, T02, PM02).

### Verified

- Full regression: 526/526 passing (all test files).
- AgentLoop end-to-end: create → modify → delete → list_trash → restore →
  read, with content verification. Model: qwen3.5:9b (Ollama, port 11434).
- PM02: 3/3 consecutive passes after fix.
- GUI regression: 8/8 in isolation (port conflict in shared runs is a test
  infrastructure issue, not a product bug).

## [0.7.0] - 2026-12-09

### Security — Data Protection & Project Integrity

This release consolidates all data-safety work from v0.6.2 through v0.6.5 into a single,
production-grade data-protection layer. The core principle is unchanged: **Feather never
permanently deletes user files** — every deletion is a reversible move to the project
trash, and the user retains final control over when files are removed.

#### File Deletion Protection
- **Safe delete with restore.** `delete_file` moves files/directories to `.feather-trash/`
  with full metadata (original path, timestamp, file list, size, operation ID).
  `restore_file` puts them back; `list_trash` browses the trash.
- **Pre-execution command interception.** Common destructive commands (`rm`, `rm -rf`,
  `rmdir`, `del`, `erase`, `Remove-Item`, `git clean -f/-fd/-x`, `git rm`) are blocked
  before execution when they target workspace files. The model is redirected to the
  safe `delete_file` tool. Quoted paths, paths with spaces, and absolute paths are all
  correctly identified.
- **Git coverage-operation protection.** Commands that overwrite uncommitted work
  (`git reset --hard`, `git restore <file>`, `git checkout -- <file>`, `git switch -f`,
  `git checkout -f`) are intercepted. `git restore --staged` and `git clean -n` (dry-run)
  are allowed through — normal Git development is preserved.

#### Trash Reliability (v0.6.5)
- **EXDEV cross-volume fault tolerance.** The move fallback is split into three
  independent stages: (1) copy, (2) size verification, (3) source unlink. A failed
  unlink no longer destroys the already-copied trash entry — both copies survive.
- **Restore verification.** Cross-volume restore verifies file size before deleting
  the trash copy. An incomplete copy is removed and the trash copy is preserved.
- **Metadata write protection.** A failure writing `metadata.json` no longer throws an
  unhandled exception. The file is already safely in the trash; the user is warned.
- **18 new fault-injection tests** covering all EXDEV scenarios, full lifecycle
  closure, Windows Junction/symlink handling, and Git exclude compatibility.

#### Git & Network
- **Git proxy integration.** Git commands (clone, fetch, pull, push) share the same
  proxy configuration as `http_get`. Standard `http_proxy` / `HTTPS_PROXY` environment
  variables are injected into the Git subprocess. SOCKS5 is injected as `socks5h://`
  for proxy-side DNS resolution. Verified against GitHub (Git 2.55.0.windows.3).
- **Proxy types:** HTTP, HTTPS, SOCKS5, SOCKS5H. No global Git config is modified;
  SSH agent and Credential Manager are unaffected.

#### Testing
- 81 deterministic tests passing (trash 20 + trash-r1 18 + trash-r2 17 + Git proxy 8
  + trash-r3 18).
- Full regression: 549/550 (P5 fault-matrix timeout is pre-existing — model
  inference hangs on local endpoints; R01–R03 fault-handling logic passes).
- Delete protection verified with real file operations: 21/22 (one case intercepted
  by the policy blacklist before the delete-interception layer — expected two-layer
  defense).

## [0.6.5] - 2026-12-09

### Fixed
- **Trash EXDEV fault tolerance.** The cross-volume fallback (rename → copy → verify → unlink) is now three independent stages. If the source-file unlink fails after a successful copy, both the original and the trash copy are preserved instead of the trash copy being deleted. Previously a single `try` block wrapped both copy and unlink, and a failed unlink triggered cleanup that could destroy the already-copied trash entry.
- **Restore verification.** Cross-volume restore now verifies file size after copy and before deleting the trash copy. If the copy is incomplete, the incomplete target is removed and the trash copy is preserved.
- **Metadata write protection.** `moveToTrash` no longer throws an unhandled exception if writing `metadata.json` fails. The file is already safely in the trash; the user is warned that `list_trash` may not show the entry.

### Added
- **18 new reliability tests** (R3): EXDEV fault injection (rename succeeds, EXDEV fallback, copy failure, size mismatch, unlink failure, metadata write failure, restore interruption), full trash lifecycle closure (delete → list → restore → verify content), Windows Junction and symlink handling, Git `.git/info/exclude` compatibility (directory and worktree `.git` file formats).
- **Git proxy real connectivity verified.** `git ls-remote`, shallow clone, `git log`, `git fetch`, and `git status` against `https://github.com/git/git.git` all pass on the current environment (Git 2.55.0.windows.3, direct connection). The previous "BLOCKED" status for full clone was due to a transient network limitation.

### Fixed
- **Project memory test timezone.** `makeSession` in `unit.project-memory-deviation.test.mjs` constructed timestamps using local time with a `.000Z` suffix, which `splitDate` parsed as UTC and shifted the date by one day in UTC+8. Replaced with `toISOString()`. Three tests that intermittently failed around 17:00 local time now pass consistently.

### Verified
- 81 deterministic tests passing: 20 trash + 18 trash-r1 + 17 trash-r2 + 8 Git proxy + 18 trash-r3.
- Full regression: 549/550 (P5 fault matrix timeout is pre-existing — model inference hangs on the local Ollama/vLLM endpoints; R01–R03 fault-handling logic passes).
- Delete protection verified with real file operations: 21/22 (one case intercepted by the policy blacklist before the delete-interception layer, which is the expected two-layer defense).

## [0.6.2] - 2026-12-09

### Added
- **Project trash (safe delete with restore).** Feather never permanently deletes files. Every deletion is a move to `.feather-trash/` in the project root. Three new tools: `delete_file` (safe delete → trash), `list_trash` (browse trashed items), `restore_file` (restore to original or alternate location). Each deletion records full metadata (original path, timestamp, file list, size) in `metadata.json`. The trash preserves directory structure, uses unique operation IDs to prevent name collisions, and is automatically excluded from Git via `.git/info/exclude`. Feather does not provide empty-trash, auto-clean, or space-based cleanup — the user decides when files are permanently removed.
- **Git proxy integration.** Git commands (clone, fetch, pull, push) share the same proxy configuration as `http_get`. Feather injects standard `http_proxy` / `HTTPS_PROXY` environment variables into the Git subprocess. SOCKS5 proxies are injected as `socks5h://host:port` (Git/libcurl supports the `socks5h` protocol with proxy-side DNS resolution). Does not modify the user's global Git config, Credential Manager, or SSH agent.
- **Delete command interception.** Common file-deletion commands (`rm`, `rmdir`, `del`, `rd`, `Remove-Item`, `git clean -f`, `git rm`) are intercepted **before execution** when targeting workspace files. The model is redirected to the safe `delete_file` tool (trash, restorable). `git clean -n` (dry-run) and `git rm --cached` (index-only) are allowed through. This is a string-level minimum interception, not an OS sandbox.

### Changed
- **Proxy env vars corrected**: `GIT_HTTP_PROXY` / `GIT_HTTPS_PROXY` (not recognized by Git 2.55, verified by test) replaced with standard `http_proxy` / `HTTPS_PROXY`. SOCKS5 now uses `socks5h://` instead of being skipped.
- `core/loop.mjs` passes `configObj` to tool handler context so `execute_command` can read the proxy field from `feather.json`.
- `tools/fs.mjs` `searchFiles` skipDirs now includes `.feather-trash` (trash content excluded from project search).

### Verified
- 63 deterministic tests passing: 20 trash (T01–T20) + 8 Git proxy (G01–G08) + 18 R1 (D01–D10, P01–P03, PM01–PM02, F01–F03) + 17 R2 (D20–D30 delete interception with quoted/absolute paths + Git coverage operations, T21–T26 trash data reliability).
- Git proxy real connectivity (git-proxy-real.mjs): 4 PASS / 1 BLOCKED — HTTP proxy CONNECT, SOCKS5 proxy (12 requests), proxy-unavailable failure, no-proxy direct. Full successful clone BLOCKED (Git 2.55 Windows HTTP transport limitation).
- Full regression: 531/532 (P5 fault matrix timeout is pre-existing; model endpoint 8080 offline).

### Added (R2 — delete interception enhancement and Git coverage protection)
- **Quoted / absolute / space-path deletion interception.** `rm -rf "my project"`, `rm -rf <absolute workspace path>`, and `rm -rf ./temp` are all correctly intercepted and the file is preserved. The old single-`\S+` match only captured the quote character; a new `extractWorkspacePaths()` helper walks all candidate paths (quoted + bare), filters env vars / redirects / system paths / wildcards, and returns workspace-absolute paths that exist.
- **Git coverage-operation protection.** New pre-execution interception for commands that overwrite or discard uncommitted working-tree changes: `git reset --hard`, `git restore <file>` (without `--staged`), `git checkout -- <file>`, `git switch -f`, `git checkout -f`. Allowed through: `git restore --staged` (index-only), `git checkout <branch>` (normal switch — Git itself protects uncommitted changes), `git reset` (without `--hard`).
- **Security boundary documentation.** README (EN/CN) and FEATURES.md now clearly separate: implemented protections, verified commands, limited security boundary (string-level, not OS sandbox), and unverified external capabilities (BLOCKED items).

## [0.6.1] - 2026-12-09

### Added
- **Git-native development capability.** Feather can now participate in real software development through the existing `execute_command` tool: clone, status, log, diff, branch, checkout, add, commit, fetch, pull, push, remote, and tag. No new Git tool is added — all operations go through the system Git CLI, keeping the platform-agnostic and dependency-free design. Verified with deterministic local tests (init → commit → branch → conflict → resolve → merge), workspace protection (uncommitted changes block checkout), and a public repository read-only test (clone/fetch/diff on git/git.git).
- **Lightweight HTTP access tool (`http_get`).** A new built-in tool lets the model directly fetch text or JSON from a known URL using Node.js built-in `http`/`https` modules (zero dependencies). Supports GET and HEAD, JSON auto-formatting, 1 MB response truncation, 1 s–120 s timeout, manual redirect following (max 5 hops with per-hop safety checks), and structured error returns. Read-only by design — no POST/PUT/DELETE, no script execution, no binary download.
- **Proxy support (HTTP / HTTPS / SOCKS5).** The `http_get` tool reads proxy configuration from `config/feather.json` (`"proxy"` field) or the `FEATHER_PROXY` environment variable. Supported formats:
  - `http://host:port` — HTTP forward proxy (absolute URI for HTTP targets, CONNECT tunnel for HTTPS targets)
  - `https://host:port` — HTTPS proxy (TLS to proxy, then CONNECT tunnel)
  - `socks5://host:port` — SOCKS5 proxy (manual handshake: no-auth or username/password, then CONNECT + TLS tunnel)
  - Authentication: `scheme://user:pass@host:port`
  All three proxy types are implemented with Node.js built-in `net`/`tls`/`http`/`https` modules — zero third-party dependencies.
- **Proxy is independent from model calls.** Model inference uses the local `baseURL` directly (no proxy). Only the `http_get` tool reads the proxy setting. This means the model can run locally while GitHub or other remote resources are accessed through a proxy — a common setup for developers who need to reach GitHub from behind a firewall.
- **HTTP security hardening.** Cloud metadata address (169.254.169.254) is blocked. Redirect targets are checked against the same safety rules (max 5 redirects, protocol must remain http/https). URL credentials (`user:pass@host`) are redacted in all error messages and output. Localhost and private network addresses remain accessible (single-user local software).

### Changed
- `tools/http.mjs` rewritten from `fetch`-based to `node:http`/`node:https`/`node:net`/`node:tls` implementation to enable proxy support (Node 22's built-in `fetch`/undici does not honor system proxy environment variables).
- `cli/main.mjs` passes the loaded config object to `createHttpGetTool()` so the tool can read the `proxy` field.
- 6 new security boundary unit tests (H13–H18): cloud metadata block, redirect-to-non-http-protocol block, credential redaction, localhost allowed, redirect count reported, redirect to file protocol block.

### Verified
- 416 / 416 unit tests passing (398 baseline + 12 HTTP + 6 security boundary).
- Git deterministic tests: init / commit / branch / conflict (real CONFLICT markers) / resolve / merge / remote / tag / Chinese path / space path — all pass.
- Public repository read-only: clone/fetch/status/log/diff on git/git.git — pass.
- Workspace protection: uncommitted changes correctly block `git checkout` — pass.
- HTTP real access: Node.js documentation (695 KB, 200) and GitHub API (6.4 KB, 200) — pass.
- Proxy actual-connection test: BLOCKED (requires a live proxy server; configuration parsing and code paths verified).

### Product note
v0.6.1 positions Feather as a **local development agent** that can genuinely participate in software engineering: it reads and writes code, manages Git repositories, and accesses remote technical resources — all through the system tools it already has (Git CLI, Node.js built-in network modules). No IDE, no GitHub SDK, no browser, no plugin marketplace. The model runs locally; the network can go through a proxy when needed.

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
