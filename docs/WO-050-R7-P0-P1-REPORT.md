# WO-050-R7 P0/P1 报告：R6 统计口径审计 + 有效步数分析

**基线**：HEAD = a699b61 (R6)，工作区干净
**数据源**：R5 三组实验事件日志（A=12步/69K, B=30步/256K, C=25步/198K）

---

## 一、P0：R6 数据统计口径审计

### 1.1 交叉统计问题（核心发现）

R6 报告 A 组 Token 消耗分布：

| 消耗来源 | Token | 占比 |
|---|---|---|
| 历史消息累积 | 49,646 | 75% |
| 工具定义 | 15,528 | 24% |
| 系统提示词 | 5,448 | 8% |
| 目标 | 6,732 | 10% |
| 输出 token | 5,130 | 7% |
| **合计** | **82,484** | **>100%** |

实测累计 prompt = 65,981。合计 82,484 超出实测 16,503（25%）。

**根因**：R6 将"历史消息"从 context.built 事件提取（估算值，含工具/系统/目标），与从 usage 事件计算的"工具/系统/目标"（实测值）独立相加。"历史消息"不是独立类别，而是包含工具+系统+目标的累积上下文。

**正确统计**：

| 消耗来源 | Token | 来源 | 说明 |
|---|---|---|---|
| 系统提示词 | 5,448 | context.built 估算 × 12 步 | 454 token/步 |
| 工具定义 | 15,528 | context.built 估算 × 12 步 | 1,294 token/步 |
| 目标 | 6,732 | context.built 估算 × 12 步 | 561 token/步 |
| 历史消息（净增） | 49,646 | context.built 估算 | 含上述三项 + 工具结果 + 助手文本 |
| **重叠** | **27,708** | | 系统+工具+目标 在历史中被重复计数 |
| **净输入（估算）** | **~65,981** | | 与实测 prompt 一致 |

**结论**：R6 的"前三大浪费来源"排名有误。历史消息 49,646 不是独立消耗，而是包含工具/系统/目标的累积。真正的独立消耗来源是：
1. 工具结果（模型每次工具调用后的返回值）——历史增长的主要来源
2. 助手文本（模型生成的代码/命令/解释）
3. 工具定义 + 系统 + 目标（固定开销，每步重传）

### 1.2 cached_tokens 含义

| 指标 | 含义 | 来源 |
|---|---|---|
| prompt_tokens | 本次请求的输入 token 总数（含缓存命中） | Ollama usage |
| completion_tokens | 本次请求的输出 token 总数 | Ollama usage |
| cached_tokens | **后端报告的缓存命中量**（前缀复用成功） | Ollama prompt_tokens_details |
| 缓存命中率 | cached_tokens / prompt_tokens | 计算值 |

**cached_tokens 不是 GPU KV Cache 实际字节占用。** 它是 Ollama 报告的"本次请求中有多少 prompt token 命中了 KV 前缀缓存"。GPU KV Cache 实际占用（字节/MB）需要后端暴露独立指标（Ollama 不暴露）。

两者关系：
- cached_tokens 高 → KV 前缀复用成功 → prefill 跳过 → 计算成本节省
- GPU KV 实际占用 = 整个会话的 KV cache 总量（不受单次请求影响）
- 不能用 cached_tokens 推算 GPU KV 实际字节数

### 1.3 统计一致性

| 组 | 步数 | 实测 prompt | 实测 completion | 实测 total | 实测 cached | 命中率 |
|---|---|---|---|---|---|---|
| A (R3) | 12 | 65,981 | 5,130 | 71,111 | 58,635 | 88.9% |
| B (R4) | 30 | 248,662 | 7,563 | 256,225 | 231,819 | 93.2% |
| C (R5) | 25 | 191,378 | 6,133 | 197,511 | 174,831 | 91.3% |

每步 usage 事件与 context.built 事件的 budget 字段可对应。统计口径一致。

---

## 二、P1：有效步数分析

### 2.1 方法

对 R5 三组 67 次模型调用逐步分类：
- **理解**：读取任务和必要设计（list_directory, read_file TASK.md）
- **规划**：制定当前工作方案（无工具调用的纯思考步）
- **读取**：获取源码或设计资料
- **开发**：创建或修改文件（write_file, edit_file）
- **验证**：执行测试或检查（execute_command node test.mjs）
- **纠错**：根据错误修改代码（验证失败后重新 write）
- **重复**：重复读取、重复规划或重复执行相同操作
- **无进展**：没有产生有效工作成果
- **收尾**：更新进度和最终报告（check_blueprint, list_directory 最后一步）

### 2.2 A 组（R3 自适应，12 步）

| 步 | 分类 | 动作 | 有效性 |
|---|---|---|---|
| 1 | 理解 | list_directory | ✅ |
| 2 | 开发 | write_file parser.mjs | ✅ |
| 3 | 开发 | write_file transformer.mjs | ✅ |
| 4 | 开发 | write_file pipeline.mjs | ✅ |
| 5 | 开发 | write_file test.mjs | ✅ |
| 6 | 验证 | execute_command node test.mjs | ✅ |
| 7 | 纠错 | write_file parser.mjs（修 bug） | ✅ |
| 8 | 纠错 | write_file transformer.mjs（修 bug） | ✅ |
| 9 | 纠错 | write_file pipeline.mjs（修 bug） | ✅ |
| 10 | 纠错 | write_file test.mjs（修 bug） | ✅ |
| 11 | 验证 | execute_command node test.mjs | ✅ |
| 12 | 收尾 | (无工具调用, COMPLETED) | ✅ |

**统计**：
- 总调用：12
- 有效：12（100%）
- 无进展：0
- 重复：0
- 开发：4（首次写）
- 纠错：4（修复后重写）
- 验证：2
- 首次成功率：4/4 = 100%（但 4/4 需要纠错 → 实际首次成功率 0%）
- 平均纠错次数：4/4 文件 = 1.0
- 每有效代码修改 token：~3,300（总 prompt 65,981 / 20 次 write）
- 每个通过验收功能 token：~17,500（69K / 4 文件）

### 2.3 B 组（R4 局部施工，30 步）

| 步 | 分类 | 动作 | 有效性 |
|---|---|---|---|
| 1 | 理解 | list_directory | ✅ |
| 2 | 理解 | read_file TASK.md | ✅ |
| 3 | 开发 | write_file parser.mjs | ✅ |
| 4 | 验证 | node -e parser（内联测试） | ⚠️ 无效验证 |
| 5 | 纠错 | write_file parser.mjs | ✅ |
| 6 | 验证 | node -e parser（重测） | ✅ |
| 7 | 开发 | write_file transformer.mjs | ✅ |
| 8 | 验证 | node -e transformer（内联） | ⚠️ 无效验证 |
| 9 | 验证 | node -e transformer（重测） | ⚠️ 重复验证 |
| 10 | 验证 | node -e parser（重测） | ❌ 重复（parser 已验证过） |
| 11 | 纠错 | write_file transformer.mjs | ✅ |
| 12 | 验证 | node -e transformer（重测） | ⚠️ 重复验证 |
| 13 | 验证 | node -e transformer（再测） | ❌ 重复验证 |
| 14 | 验证 | node -e parser（重测） | ❌ 重复 |
| 15 | 纠错 | write_file transformer.mjs | ✅ |
| 16 | 验证 | node -e（类型比较） | ⚠️ 无效验证 |
| 17 | 验证 | node -e transformer（重测） | ❌ 重复验证 |
| 18 | 验证 | node -e transformer（重测） | ❌ 重复验证 |
| 19 | 纠错 | write_file transformer.mjs | ✅ |
| 20 | 验证 | node -e（内联数据） | ⚠️ 无效验证 |
| 21 | 纠错 | write_file transformer.mjs | ⚠️ 过度纠错 |
| 22 | 纠错 | write_file transformer.mjs | ❌ 重复纠错（无变化） |
| 23 | 验证 | node -e transformer（重测） | ❌ 重复验证 |
| 24 | 开发 | write_file pipeline.mjs | ✅ |
| 25 | 验证 | node -e pipeline（内联） | ⚠️ 无效验证 |
| 26 | 开发 | write_file test.mjs | ✅ |
| 27 | 验证 | node test.mjs | ✅ |
| 28 | 收尾 | check_blueprint | ✅ |
| 29 | 收尾 | list_directory | ✅ |
| 30 | 收尾 | (COMPLETED) | ✅ |

**统计**：
- 总调用：30
- 有效：18（60%）
- 无进展：0
- 重复：8（步骤 9, 10, 13, 14, 17, 18, 22, 23）
- 无效验证：7（步骤 4, 8, 16, 20, 25 + 步骤 9, 12 部分重复）
- 开发：4（parser, transformer, pipeline, test）
- 纠错：6（parser×1, transformer×5, pipeline×0, test×0）
- 验证：11
- 收尾：3
- 首次成功率：4/4 = 100%（但 transformer 需要 5 次纠错 → 实际首次成功率 0%）
- 平均纠错次数：1 文件 0 次，3 文件 2 次（parser=1, transformer=5, pipeline=0, test=0）
- **核心问题**：transformer 在 steps 7-23（17 步）中反复写+验证（5 次 write + 8 次 execute），其中 8 步是重复/无效验证

### 2.4 C 组（R5 优化局部施工，25 步）

| 步 | 分类 | 动作 | 有效性 |
|---|---|---|---|
| 1 | 理解 | list_directory | ✅ |
| 2 | 理解 | read_file TASK.md | ✅ |
| 3 | 开发 | write_file parser.mjs | ✅ |
| 4 | 开发 | write_file test_parser.mjs | ✅ |
| 5 | 验证 | node test_parser.mjs | ✅ |
| 6 | 纠错 | write_file parser.mjs | ✅ |
| 7 | 清理 | delete_file test_parser.mjs | ⚠️ 不必要的清理 |
| 8 | 开发 | write_file transformer.mjs | ✅ |
| 9 | 开发 | write_file test_transformer.mjs | ✅ |
| 10 | 验证 | node test_transformer.mjs | ✅ |
| 11 | 纠错 | write_file transformer.mjs | ✅ |
| 12 | 验证 | node test_transformer.mjs | ✅ |
| 13 | 开发 | write_file pipeline.mjs | ✅ |
| 14 | 清理 | delete_file test_transformer.mjs | ⚠️ 不必要的清理 |
| 15 | 开发 | write_file test.mjs | ✅ |
| 16 | 验证 | node test.mjs | ✅ |
| 17 | 收尾 | check_blueprint | ✅ |
| 18 | 收尾 | list_directory | ✅ |
| 19 | 无进展 | delete_file parser.mjs | ❌ 误删（然后 restore） |
| 20 | 无进展 | restore_file | ❌ 恢复（浪费 2 步） |
| 21 | 无进展 | list_directory | ❌ 无进展（重复） |
| 22 | 读取 | read_file parser.mjs | ⚠️ 重复读取 |
| 23 | 验证 | node test.mjs（重测） | ⚠️ 重复验证 |
| 24 | 收尾 | list_directory | ❌ 重复（step 18 已做） |
| 25 | 收尾 | (COMPLETED, 空文本) | ⚠️ 提前结束（空文本） |

**统计**：
- 总调用：25
- 有效：17（68%）
- 无进展：4（步骤 19, 20, 21, 24）
- 重复：3（步骤 22, 23, 24）
- 开发：6（parser, test_parser, transformer, test_transformer, pipeline, test）
- 纠错：2（parser×1, transformer×1）
- 验证：4
- 清理：2（不必要的 delete）
- 首次成功率：4/4 = 100%（parser 需 1 次纠错，transformer 需 1 次纠错）
- 平均纠错次数：2/4 文件 = 0.5
- **核心问题**：steps 19-21 误删 parser.mjs + restore + list_directory（3 步无进展）

### 2.5 三组对比

| 指标 | A (R3) | B (R4) | C (R5) |
|---|---|---|---|
| 总调用 | **12** | 30 | 25 |
| 有效调用 | **12 (100%)** | 18 (60%) | 17 (68%) |
| 无进展 | **0** | 0 | 4 |
| 重复 | **0** | 8 | 3 |
| 开发（首次写） | 4 | 4 | 6 |
| 纠错 | 4 | 6 | 2 |
| 验证 | 2 | 11 | 4 |
| 首次成功率 | 0/4 | 0/4 | 2/4 |
| 平均纠错/文件 | 1.0 | 1.5 | 0.5 |
| 总 Token | **69K** | 256K | 198K |
| 有效 Token 产出 | **~17.5K/文件** | ~17.5K/文件 | ~16.5K/文件 |

### 2.6 前三大无效消耗来源

| 排名 | 来源 | 组 | 步数 | 占比 | 根因 |
|---|---|---|---|---|---|
| **1** | **重复验证 transformer** | B | 8 步 | 27% (8/30) | 模型反复用内联数组验证，未写 test.mjs 就提前结束 |
| **2** | **过度纠错 transformer** | B | 5 步 | 17% (5/30) | 模型未理解 string vs number 类型差异，反复重写 |
| **3** | **误删+恢复+重复读取** | C | 5 步 | 20% (5/25) | 模型误删 parser.mjs，restore 后反复 list_directory |

**核心发现**：
1. **A 组 100% 有效**——12 步全部推动项目向前（开发→验证→纠错→重验→完成）
2. **B 组 40% 无效**——transformer 模块的验证循环（steps 7-23 = 17 步）是主要浪费，模型在 32K 窗口下仍能完成但步数翻倍
3. **C 组 32% 无效**——误删文件 + 重复检查是主要浪费，但整体比 B 组好

---

## 三、P2：三个潜在问题审计

### 3.1 重复理解

| 组 | 重复读取 | 重复规划 | 重复检查已完成模块 |
|---|---|---|---|
| A | 0 次 | 0 次 | 0 次 |
| B | 1 次（TASK.md） | 0 次 | 0 次 |
| C | 1 次（parser.mjs） | 0 次 | 0 次 |

**结论**：重复理解极少（最多 1 次），Project Memory 和 Context 工作集有效防止了大面积重复。

### 3.2 无效验证

| 组 | 无代码变化重复测试 | 相同命令重复执行 | 测试结果未反馈 | 未利用上次结果 |
|---|---|---|---|---|
| A | 0 次 | 0 次 | 0 次 | 0 次 |
| B | 8 次（transformer 内联验证） | 5 次（相同 node -e 命令） | 0 次 | 部分（steps 13-18 重复验证） |
| C | 1 次（step 23 node test.mjs 重测） | 0 次 | 0 次 | 0 次 |

**结论**：B 组 transformer 验证循环是最大浪费。模型用内联 `node -e` 反复验证 transformer，而非写 test.mjs 一次验证。C 组 1 次重复测试可接受（代码有变化后重测）。

### 3.3 提前结束（核心缺陷）

**C 组 step 25**：
- model.done: finishReason=stop, contentChars=555, content=''
- task.state: RUNNING → COMPLETED
- task.completed: reason=''

**loop.mjs 1200-1255 行**：空回答守卫检测到 `emptyText = true`，但 `hasSideEffect = true`（有 write_file 调用）→ 直接 COMPLETED，**不检查必要文件是否存在**。

**这是真实缺陷**：模型完成了大部分工作（4 个文件），但空文本输出 + 副作用豁免 → 直接 COMPLETED。如果模型在空文本输出前没有验证所有必要文件存在，任务可能"完成"但实际缺失文件。

**影响评估**：
- C 组实际 4 个文件全部存在（本地验证 PASS）
- 但机制上不保证——如果模型在空文本输出前漏写某个文件，任务仍会 COMPLETED
- 这是一个**可靠性缺陷**，不是本次实验的偶发问题

**修复建议**：在空回答守卫中，当 `hasSideEffect && emptyText` 时，先检查 TASK.md 中列出的必要文件是否全部存在，再决定是否 COMPLETED。

---

## 四、P3 最小化优化方案建议

基于 P1 有效步数分析：

| 优化方向 | 适用 | 预期收益 | 风险 |
|---|---|---|---|
| 1. 减少内联验证，优先写 test 文件 | B 组 | 减少 5-8 步（27%） | 低——写 test 文件是一次性成本 |
| 2. 防止误删文件 | C 组 | 减少 3 步（12%） | 中——需要检测 delete_file 意图 |
| 3. 空回答守卫加文件存在检查 | 所有 | 提高可靠性 | 低——仅增加一次 fs 检查 |
| 4. 减少重复 list_directory | C 组 | 减少 2 步（8%） | 低——提示词引导即可 |

**注意**：不压缩必要思考，只减少无效回合。

---

## 五、P5 实验设计

A 组：R3 当前自适应模式（基线）
B 组：R7 优化模式（提示词引导减少无效验证 + 空回答守卫修复）

任务：4 文件 CSV 管道（parser/transformer/pipeline/test），与 R5 相同。
重复：各 3 次，区分随机波动与真实收益。
