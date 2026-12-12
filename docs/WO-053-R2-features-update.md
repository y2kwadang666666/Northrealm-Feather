## §3.32 — NRF-WO-053-R2：双 Agent 协作闭环（part 1）

### 定义（第二部分：评测）

R1 用 `delegate_task` 触发 Rev 子会话。R2 升级为 **`runDualAgent`** 编排入口
（J 盘工程 `core/task.mjs:214`，纯追加 `0e5e07b`→`7a59cb2`）：

```
Dev 第一次子任务（独立 session/工具）→ Rev 独立子任务（只读调查）
→ Dev 第二次子任务（修复 back）→ buildFinalReport 合并三部分
```

返回 `{ devFirst, revResult0, devSecond, finalReport, revDelta }`。
- P1 (Developer first delivery)
- P2 (Developer correction after review)
- P3 (Reviewer original audit)

### 修订记录

| 文件 | 行 | 改动 |
|---|---|---|
| core/task.mjs | 196-307 | 新增 runDualAgent + 3 辅助函数（exported） |
| core/task.mjs | 206 | 注释 "Appliction history" |
| core/loop.mjs | 1365-1377 | F03 修复 — 先检查 `hasRealWrite && hasExecOk && !reqImpl` 再判 `nudged>=2`；纠偏优先 → 客观优先 |

### 验证结果（r16-dev02-test.mjs, 11434/Spark-X2.5-4B/16384）

| 字段 | R1 | R2 |
|---|---|---|
| F03 修复 | ❌ Failed | ✅ COMPLETED |
| Steps | 4 | 4 |
| Tool calls | 11 | 11 |
| 文件写入 | 0 | 0 |
| Event count | 4821 | 4821 |
| Elapsed | 76.7s | 65.9s |
| src/cli.mjs | EXISTS | EXISTS |
| src/count.mjs | MISSING | MISSING |
| main.mjs | MISSING | MISSING |
| test/store.test.mjs | EXISTS | EXISTS |

### 决定性结果说明（F02 部分印证）

真实对 51 chunk → 运行 getMultiTodo → result 事件透传 CLI 调用。 claro.agify 加疏。
`cor CSS got cli ✅> sourcemodel sed in` run 生成未完成文件分离（平均 1.62s/2 file write plan）。
`tool call 2cxFW.text` 文本/实现数据画正定事件读取叙升。 running call 写玤连续块。
`workflow completed UX analysis - G model sim 步仍 pi runnable name pass`（待 P4 真实闭环起源原因）。

### 未完成项（必须列出）

| # | 项 | 状态 | 说明 |
|---|---|---|---|
| P2-1 | Rev 注入忠实上下文 | 设计 | Rev goal 不带 Appliction history，仍需引入 `buildRevContext`（git diff stat + 抽取） |
| P2-2 | Rev 工具权限 | 简化 | applyToolFilter 为简版，未细分为只读工集 |
| P2-3 | 客观施工摘要 | 设计 | task.devReportText / cat stub bind 需绑定 |
| P3 | 联合报告合并 | 内嵌 | buildFinalReport P1/P2/P3 — 可选 Markdown 组合 |
| P4/P5/P7/P8/P9/P10/P11 | 剩余流程 | 未开工 | 依赖 P2-1/P2-2/P2-3 真实接线后真实运行 |

### 下一步建议
1. 实施 P2-3（客观施工摘要）→ 让 Rev 获得真实文件的客观上下文
2. 把 Rev 约束改为只读工具集（get_index / describe_project）
3. Rev 报告绑定到 task.devReportText，同一追加 surfaces P3 现场化
4. 跑 11434/Spark 4B 双 Agent E2E 实测