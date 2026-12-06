<div align="center">

# NORTHREALM FEATHER

### 北 境 灵 羽

**Let your ideas take flight.**

`Open Source` · `AI Native` · `Local LLM Friendly` · `Independent Engineering`

***Limited computing power. Unlimited imagination.***

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

## Why this project exists

A feather is light, yet it can ride the wind far away.

The same is true of ideas: limited compute in ordinary hands can still carry unbounded thought and creativity.

Feather does not need to be the most powerful AI in the world. What it must do is carry each person's thinking further than they could take it alone.

Feather does not emphasize how powerful a model is, nor how expensive the hardware must be. What it emphasizes is this: **no matter how much compute you have, you should never lose the chance to explore, to create, and to realize your own ideas.**

A feather is light, but thought has no weight, and creation should have no borders.

> **Northrealm Feather — limited computing power, unlimited imagination.**

---

## Brand

**Mission**

> Let ideas be as free as a feather. Let creation no longer be limited by compute.
>
> Northrealm Feather carries your ideas, and flies them further.

**Tagline**

> **Pack light. Think far.**
>
> *Let your ideas take flight.*

**Naming**

| Item | Name |
|---|---|
| Full name (Chinese) | 北境灵羽 |
| Full name (English) | NORTHREALM FEATHER |
| Short name (Chinese) | 灵羽 |
| Product | Feather Agent |
| Core engine | Feather Core |
| Engineering name | Northrealm Feather |

**The Northrealm family**

| Product | What it stands for |
|---|---|
| 北境灵典 · CODEX | Let knowledge become power |
| 北境灵枢 · NEXUS | Let intelligence extend possibility |
| 北境灵导 · LINGDAO | Let management return to order |
| **北境灵羽 · FEATHER** | **Let ideas fly further** |

---

## What Feather is

A fully independently developed, general-purpose open-source **Agent Harness**: it runs on its own, owns a complete model-calling mechanism, executes tasks, manages context, and provides basic human interaction.

Feather is bound to no specific model, model vendor, or inference backend. It can drive high-performance cloud models and local models running on consumer GPUs — and is specifically engineered for **small models, low-precision quantized models, limited context windows, and low-performance inference environments**.

Feather's core value is not to add intelligence to a model. It is to raise the **actual utilization efficiency of the intelligence a model already has**, through better Agent engineering.

> **Make the same model, on the same hardware, complete more effective work — with fewer resources, less time, and higher stability.**

In practice:

- Single process. No database server, no daemon cluster, no container.
- Model-agnostic by design; local LLMs are first-class, not an afterthought.
- Built around the constraints people actually have: limited VRAM, quantized weights, small KV cache, 8K–32K windows.
- Three core engines: **execution logic**, **task hierarchy**, **attention control**.

## Ships as a green program

> **Unzip. Double-click. That is the entire installation.**

No `npm install`. No Python. No Java. No database server. No daemon. No container. No admin rights. No PATH surgery. No registry writes.

Feather ships **its own pinned Node.js runtime inside the folder**. A single script starts it, always using the runtime it brought with it — whatever Node version you happen to have installed is irrelevant, and is never used.

| | Typical agent framework | **Feather** |
|---|---|---|
| Install steps | clone → install deps → configure runtime | **unzip** |
| Runtime you must provide | Node / Python + package manager | **none — bundled** |
| External services | often a DB or a daemon | **none** |
| Move the folder elsewhere | breaks paths, loses history | **keeps config and history** |
| Model service offline | app fails to start | **app still starts; sessions, config, logs still usable** |
| Third-party app dependencies | dozens | **zero** |

It also runs from a Chinese path, a path with spaces, another drive, or any working directory — paths are derived from **where the program lives**, never from where you happened to launch it.

---

## What Feather is not

- Not a chat client wrapped around a model API.
- Not a thin wrapper over another agent framework.
- Not a plugin marketplace, an enterprise platform, or a multi-agent society simulator.
- Not a fork, translation, or repackaging of any existing agent product.

Architecture, module boundaries, data structures and code are Feather's own. Ideas may be studied from the wider industry; implementation is independent.

---

## Product philosophy

The value of thought should not be decided by how much compute you have.

Not everyone owns a high-end GPU, a large GPU cluster, or a sufficient cloud-model budget — but everyone should have the opportunity to explore, learn, create, and realize their own ideas.

Northrealm Feather aims to make limited hardware produce greater real value through better software engineering.

Feather does not ask users to upgrade their hardware so that it can run. It makes the Agent adapt, as far as possible, to the hardware and models users already have.

This is the open-source philosophy of Northrealm Feather, and the reason the project exists.

---

## Goals

### Goal 1 — A genuinely good general-purpose Agent core

Complete an Agent Harness that can **run independently, work over long periods, and keep executing complex tasks**.

Feather is not a chat client wrapped around a model, and not a peripheral application that needs another Agent framework in order to function.

It must own its **execution engine, model-calling mechanism, task organization mechanism, attention control mechanism, state management mechanism, and failure-recovery mechanism**.

### Goal 2 — Efficient execution under low-resource conditions

The constraints local-AI users actually face, and what Feather has to solve for each of them:

| What the user faces | What Feather must solve |
|---|---|
| Not enough VRAM | Reduce unnecessary context and concurrency footprint |
| Slow model prefill | Avoid repeated input and repeated computation |
| Slow model decode | Cut wasted output and unnecessary reasoning |
| Small KV cache | Raise effective context utilization |
| Low KV-cache precision | Reduce information interference in long contexts |
| Low weight quantization | Improve instruction following and tool-call reliability |
| Limited small-model ability | Lower the cognitive load of any single task |
| Long tasks break easily | Reliable state persistence and recovery |
| Forgetting after compaction | Higher fidelity when compacting context |
| Model repeats the same actions | Detect ineffective loops and duplicated work |

---

## Status

> **Phase 01–02: a runnable core exists, and it already ships as a green program.**
> Every capability below has real running evidence. Nothing is claimed here before it runs.

**Verified by actually running it**

| Capability | Evidence |
|---|---|
| Real model calls, streaming, tool calling | real 27B model via vLLM; TTFT and backend token usage recorded per request |
| Multi-step agent loop | 3-step and 5-step tasks completed end to end; step budget enforced, never faked as success |
| Real file & shell tools | files written to disk and independently re-checked; command exit codes recorded |
| Cancellation that actually stops | child **process tree** verified dead by PID after cancel |
| Timeout that actually stops | same, after timeout |
| Safe resume | after a hard kill mid-command, resume **refuses** to replay the unresolved call |
| Command policy | dangerous commands rejected before spawn (`TOOL_DENIED`) |
| Green distribution | bundled runtime, empty PATH, offline model, Chinese+space path, moved folder |
| Automated verification | 50 unit/integration tests, 14 acceptance cases |

**Not yet there (stated, not hidden)**

- No semantic compaction — only deterministic trimming and byte-identical deduplication.
- No step-level resume — recovery is task-level.
- **No OS-level sandbox.** `execute_command` runs with your privileges; the command policy is string-level interception, not isolation.
- 32K Q4 KV behaviour is **not** verified: only the harness's own logical window limit has been tested.
- No desktop UI yet.

| Phase | Focus | Status |
|---|---|---|
| 00 | Architecture, tech stack, module boundaries, baselines | **done** |
| 01 | Agent core: model calls, execution loop, streaming, base tools, task state | **runnable** |
| 02 | Execution reliability: persistence, error classes, retries, cancel, recovery | **runnable** (6 of 8 fault-injection boundaries untested) |
| 03 | Task hierarchy: decomposition, context isolation, result hand-back | not started |
| 04 | Attention control: token budget, admission, pruning, compaction, recovery | **partial** (no semantic compaction) |
| 05 | Low-resource tuning: 32K windows, small models, quantization, cache reuse | not started |
| 06 | Minimal product surface (desktop UI), model config, sessions | CLI only |
| 07 | Long-run stress: endurance, fault injection, leak detection | not started |
| 08 | Benchmarking against comparable harnesses, under identical conditions | not started |
| 09 | Open-source release: license, packages, docs, test reports | package exists; license pending |

This README grows with the code. A capability appears here only after it runs and passes verification — not when it is planned.

---

## Engineering principles

1. **Task correctness** before everything else.
2. **Execution stability** before speed.
3. **Real task throughput** before token statistics.
4. **Token and KV-cache efficiency** before framework elegance.
5. **Framework overhead** kept deliberately small.
6. **Surface polish** last.

Hard rules we do not bend:

- A model saying "done" is not evidence that a task is done.
- An unknown tool outcome is never retried blindly — side effects must be verified first.
- "Defined", "implemented", "wired", "running", "verified", "delivered" are six different states. We do not blur them.
- No performance claim without a reproducible, same-condition baseline.

---

## Documentation

| Document | Purpose |
|---|---|
| [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) | Internal contracts: states, data shapes, module boundaries, error semantics |
| [docs/decisions/](docs/decisions/) | Architecture Decision Records |

More documentation (architecture, user guide, extension guide, audits) will be published as the corresponding work is completed.

---

## Contributing

The project is in its earliest phase. Issues and discussions are welcome; contribution guidelines will be published together with the first usable release.

## License

**To be finalized.** [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) is the current preference — it permits commercial use, modification and redistribution, while providing an explicit patent grant. No license file is shipped until the decision is formally made.

---

<div align="center">

**Built for everyone. Optimized for the hardware you already own.**

*A gift to the open-source AI community.*

**有限的算力，无限的思想。**

</div>
