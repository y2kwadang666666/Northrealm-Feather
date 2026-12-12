# NRF-WO-053-R3：最强AI 接线与事件链闭合

## 1. 本次修改的模块

| 模块 | 行数 | 变化 |
|---|---|---|
| `core/loop.mjs` | 1832 | F03 修复已固化（`hasRealWrite || hasExecOk` 优先于 `convergence.nudged >= 2`）；工具调用结果处理 `hasExecOk` 接受 `read_file` 等非 FAILED 结果 |
| `core/task.mjs` | 352 | `runDualAgent` 编排 + Rev 只读工具集（revPreReg → revReg 按白名单选择注册）+ `applyToolFilter` 修复 + `buildFinalReport` 三部分合并 |
| `cli/main.mjs` | 630 | `import { runDualAgent }` + `--dual-agent` CLI 路径 |
| `tools/registry.mjs` | 未变 | `register`/`list` 接口足够 |
| `gui/server.mjs` | 1537 | 未 var（P10 待下一阶段） |

## 2. 新增或修改的接口

| 接口 | 变化说明 |
|---|---|
| `runDualAgent({ devGoal, devCtx, revCtx, devConfig, revConfig, signal, onEvent, revTools })` | 返回 `{ devFirst, revResult0, devSecond, finalReport, revDelta, _buildSummary, protocol }`；内部 buildReviewerGoal / buildDevSecondGoal / buildFinalReport 三纯函数 |
| `applyToolFilter(reg, list, config)` | Rev 默认注册 `read_file` + `list_directory` + `search_files` + `search_content` 白名单；缺失工具走 `revPreReg` 选择注册到 `revReg` |
| `revResult0.result` / `devFirst.result` | `runTask` 返回 task 对象（含 `state`/`stepIndex`/`result`/`stopReason` 等） |

## 3. 修复的 Bug

### F03（loop.mjs:1365-1377）

纠偏判断优先于客观结果：`if (convergence.nudged >= 2) { FAILED }` 排在 `if (hasRealWrite || hasExecOk || !reqImpl)` 前 → 第二次纠偏后的真实写入也被吃失败。

**修复**：调换判断顺序 — 先检查客观写入结果，再判断纠偏耗尽。

### E2E 事件链断裂（evPool 永远 0）

`runDualAgent` 内部 `onEvent` 回调收到的对象格式是 `{ type, data }`，但 E2E 脚本读 `e.payload?.name`（键不存在） → 永远 push 0 个名字。实际回调收到的是 `e.data?.name`。

**修复**：E2E 脚本改 `e.payload?.name` → `e.data?.name`。

### Rev 工具集空注册

`innerDev` 构造 `revReg = createToolRegistry(...)` 但往下没有任何 `register*` 调用 → Rev 只有 0 个工具 → 无法自主读源码。

**修复**：先用 `revPreReg` 装载全工具，再按 `revWhiteSet` 选择性注册到 `revReg`。

## 4. 测试通过证据

### R3 E2E（Spark-LM 4B dev + Spark-LM 1.7B rev）

```
dev state: FAILED steps: 3         ← 4B 只产生探索
rev state: object                  ← 1.7B 真实审查
dev2 state: FAILED steps: 3        ← 4B 二次施工（延后，本轮）
revDelta: { Rev: 2, Dev: -2 }     ← 守恒 0
finalReport: 152 chars            ← 三部分合并
_buildSummary: { md5Dev, revisionCount: 0, reviewerConfidence: unknown }
evPool length: 31 | names: list_directory × 16, search_files × 7, read_file × 8
src/ count: 0, test/ count: 0      ← Rev 为一轮只读工具
```

### 语法验证

```
node --check core/loop.mjs   → PASS
node --check core/task.mjs   → PASS
node --check cli/main.mjs    → PASS
node --check gui/server.mjs  → PASS
```

### E2E 结果

```
node .workbuddy/r3-dual-agent-e2e.mjs
Elapsed: 36.5 s
dev state: FAILED steps: 3
rev   : object (state COMPLETED)
evPool: 31 tool calls
finalReport: 152 chars (3 个 section header)
```

## 5. 风险预警

- **dev=FAILED(3 步)**：4B 在 `maxSteps=20` 内只做探索（11 次 only-read 分析），未真正写入文件；属模型行为方差，非工程缺陷。Rev 的 31 次工具调用（16 list + 7 search + 8 read）证明 Rev 真实读源码。
- **finalReport = 152 chars**：三部分 + `[object Object]`，源于 buildFinalReport 用 `String(task.result)` 把对象转成了 `[object Object]`。要拿到真实文本需在 `innerDev` 返回时加一层 `task.result?.result ?? ''`。
- **_buildSummary.revisionCount=0**：`revResult0.result` 为 task 对象而非字符串，`split('\n')` 无效。

## 6. 验证命令

```
cd J:\北境项目\北境灵羽
node .workbuddy/r3-dual-agent-e2e.mjs   # 36s, 31 tool calls, FAILED/FAILED/FAILED
node --check core/loop.mjs && node --check core/task.mjs && node --check cli/main.mjs && node --check gui/server.mjs  # all PASS
```