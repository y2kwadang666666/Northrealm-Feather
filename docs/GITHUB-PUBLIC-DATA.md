# 北境灵羽 GitHub 公开数据规范（NRF-WO-024 §19）

本文档定义公开发布时可展示的性能与能力数据。所有数据必须真实、准确、可追溯到原始证据文件，并明确测试范围。

## 1. 可以公开的数据

### 1.1 环境与模型
| 项目 | 值 | 来源 |
|---|---|---|
| 运行环境 | Windows 绿色发行，原生 Node.js，零第三方 npm 运行依赖 | `project/package.json`（`dependencies: {}`） |
| 本地模型 | qwen3.5:9b（9.0B/262144ctx）、qwen3:8b（8.2B/40960ctx）、qwen3.5:4b（4.2B） | Ollama `ollama list` |
| 模型服务 | Ollama 本地（http://127.0.0.1:11434/v1） | 实测 |
| 生产代码规模 | 19 文件 / 4681 LOC（core 2706 / tools 867 / storage 310 / runtime 798） | 源码统计 |

### 1.2 能力基线（NRF-WO-023，16K 上下文）
| 模型 | 软件工程 | 办公文档 | 数据处理 | 文件管理 | 只读分析 | 小型网页 | 独立成果 |
|---|---|---|---|---|---|---|---|
| qwen3.5:9b | PASS | PASS | FAIL | PASS | PASS | PASS | 5/6 |
| qwen3.5:4b | PASS | PASS | FAIL | PASS | PASS | PASS | 5/6 |

来源：`docs/capability-baseline-results.json`。注：C1 数据处理（精确数值 17475/9990）两模型均未通过，待 WO-024 §7 工具补偿研究（程序复算）重判，不直接归模型边界。

### 1.3 稳定性与资源
| 项目 | 值 | 来源 |
|---|---|---|
| 20 任务连续（9B） | RSS +3268KB / heap +680KB / external +2KB（30s 空闲无继续增长） | `docs/resource-audit-results.json` |
| 60 分钟同进程（9B，L02 原始） | 368 任务，进程稳定（RSS 52→100MB 无泄漏趋势）；253 context 溢出 + 49 无进展 | `docs/stability-qwen3.5_9b-60min.json` |
| 长会话治理修复后 30 任务（9B） | 100% 成功，0 context 溢出，RSS Δ24.69MiB | `docs/long-session-qwen3.5_9b-30tasks.json` |

注：L02 原始 60 分钟暴露长会话上下文治理缺陷（旧任务 user 全部永久保护→溢出），已修复（activeTaskId 治理）。修复后 30 递增任务 100% 成功。60 分钟/4 小时长周期复验待执行。

### 1.4 工具能力补偿（NRF-WO-025）
| 模型 | 数据处理 C01-C05（程序复算） | 真实工具恢复 R03 | 已满足目标 | §15 单任务复杂长链路 |
|---|---|---|---|---|
| qwen3.5:9b | 5/5 PASS | PASS（测试失败→修复） | PASS（不乱改已满足文件） | PASS（5 步：读 3 文件→定位→修改→验证→报告） |
| qwen3.5:4b | 5/5 PASS | PASS | PASS | PASS（8 步，程序独立复算） |

来源：`docs/capability-compensation-results.json`、`docs/recovery-real-results.json`、`docs/long-task-chain-results.json`。注：小模型（含 4B）可通过 execute_command 工具运行 Node 程序完成精确数据处理（CSV 分组/JSON 转换/文件哈希/精确计算），推翻"精确计算=模型能力边界"假设；§15 单任务长链路证明小模型能在单任务内自主完成"读多文件→定位根因→修改→运行验证→工作报告"完整工程链路（验收 1 实际运行输出 `Revenue: 57`、验收 2 工作报告含关键信息、验收 3 源码去除 ¥ 拼接，三项程序独立复算）。

### 1.5 原生分层记忆体系（NRF-WO-026）
| 能力 | 9B | 4B | 说明 |
|---|---|---|---|
| 跨会话恢复项目（R01） | PASS | PASS | 要求落盘 AGENTS.md+新会话遵循（JSDoc+clamp） |
| 跨模块工作（R02） | PASS | PASS | 读模块索引+search_memory 读相关模块 |
| 需求变更（R03） | FAIL | PASS | 4B 读项目记忆 OAuth2；9B 未主动读 |
| 历史回忆（R04） | PARTIAL | PARTIAL | 记忆正确存储+检索逻辑通过（M06/M07），模型未主动检索 |
| 长期/项目记忆确定性 | PASS | PASS | M01-M18 18 项确定性测试（10000 任务历史不无限增长） |

来源：`docs/memory-real-results.json`、`tests/unit.memory.test.mjs`、`tests/unit.project-memory.test.mjs`、`tests/unit.adaptive-context.test.mjs`。注：记忆体系采用"硬盘保存记忆（events.jsonl 原始+Markdown 归档）、CPU 定位（索引+确定性检索）、模型理解（search_memory）、GPU 专注当前工作"。长期记忆原始数据复用既有 events.jsonl（不建第二套存储），记忆容量与模型上下文容量解耦。小模型（含 4B）可完成跨会话项目恢复与跨模块工作；历史回忆受小模型工具调用可靠性限制（§19.7），记忆存储与检索逻辑本身确定性验证通过。

## 2. 不允许公开的错误结论（§19.2）

| 禁止 | 原因 |
|---|---|
| 把 COMPLETED 统计为任务成功率 | COMPLETED ≠ 独立成果验收（WO-022 24 个 COMPLETED 重审为 14/24 独立通过） |
| 把没有触发故障描述为成功恢复 | 0 拒绝 = 故障未真实作用于请求（NOT_TRIGGERED，非 PASS） |
| 把 100 秒连续运行描述为长期稳定性 | 短周期，需 60 分钟/4 小时真实数据 |
| 把 20 任务资源采样描述为绝对无泄漏 | 需长期趋势 + 对象生命周期证据 |
| 把 9B/4B 各 5/6 小样本描述为所有任务能力相同 | 小样本，任务类型有限 |
| 把秒/任务描述为 Token/s 推理速度 | 单位不同，秒/任务是端到端任务时长 |
| 把模型文件体积描述为实际显存占用 | 文件 GB ≠ 显存占用 |
| 把逻辑 8K 描述为真实物理 8K KV | 逻辑窗口 ≠ 物理 KV 容量 |
| 把测试计划描述为完成结果 | 计划 ≠ 已运行证据 |

## 3. 展示要求（§19.3）

- 优先用简洁表格，明确：测试环境、模型、任务范围、验收方式、样本数量、数据版本。
- 不使用内部施工语言、第一人称自我评价。
- 不发布真实用户会话、私人路径、密钥、内部工作令。
- 发布前复核数据与原始证据文件一致性。
- 未完成的长周期测试（60 分钟/4 小时）如实标 NOT_TESTED/IN_PROGRESS，不提前宣布。

## 4. 数据追溯

每个公开数字必须可追溯到 `docs/` 下的原始 JSON 证据文件或 `npm test` 输出。本文件中的"来源"列即追溯路径。
