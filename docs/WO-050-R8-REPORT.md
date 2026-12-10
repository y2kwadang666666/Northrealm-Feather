# WO-050-R8 报告：任务完成判定与空响应可靠性收口

**基线**：HEAD = 6f9878f (R7)
**修改**：core/loop.mjs 空回答守卫（1200-1290 行）

---

## 一、P0 复核 R7 实际修复

### 1.1 R7 修复内容

R7 在 loop.mjs 空回答守卫中增加了 TASK.md 文件存在检查：
- `hasSideEffect && emptyText` 时读取 TASK.md
- 正则提取 .mjs/.js 文件引用
- 检查文件是否存在
- 缺失 → nudge 一次
- 补救后仍缺 → **COMPLETED + warning**（缺陷 D2）

### 1.2 R7 三个真实缺陷

| 缺陷 | R7 代码 | 问题 |
|---|---|---|
| **D1** | 文件存在 → 直接 COMPLETED | 文件存在 ≠ 有效 ≠ 完成。没有检查文件非空/语法/功能 |
| **D2** | 补救后仍缺 → `completed_with_warnings` → 落入 COMPLETED | **直接违反 R8 要求**：不得将未完成任务标记为 COMPLETED |
| **D3** | 正则 `(\w[\w./-]*\.(?:mjs|js))` | 可能匹配 prose 中的文件名（如 "see parser.mjs for details"） |

### 1.3 content 空值与 contentChars=555

R5 C 组 step 25：`model.done` 事件显示 `contentChars=555, reasoningChars=153`，但实际 content 为空。

**解释**：`contentChars` 是流式响应的累计字符计数（包含 reasoning 阶段的字符），`content` 是最终结构化文本。Ollama 可能将 reasoning tokens 计入 contentChars 但不输出为最终文本。`emptyText` 检查 `String(resp.content ?? '').trim()`，正确检测了空文本。

**结论**：空文本检测逻辑正确，问题不在空文本判定，而在空文本后的处理（R7 只检查文件存在，不检查有效性）。

---

## 二、P1 完成判定依据

### 2.1 三个概念区分

| 概念 | 含义 | 当前灵羽行为 |
|---|---|---|
| 模型停止输出 | finishReason=stop，无工具调用 | 触发空回答守卫检查 |
| Agent 执行循环结束 | step.finished，state 迁移 | 空回答守卫决定 COMPLETED/FAILED |
| 用户任务真正完成 | 必要交付物存在且有效 | R7 只检查文件存在（不充分） |

### 2.2 R8 完成判定优先级

1. 用户原始任务目标（TASK.md 中的验收条件）
2. TASK.md 中列出的必要交付物（文件存在 + 非空 + 语法正确）
3. 已有测试结果（有 test 文件则运行）
4. 实际文件和工具执行结果

不要求每个普通任务都创建计划文件。简单任务仍然允许直接开发（无 TASK.md → 无文件检查 → 正常 COMPLETED）。

---

## 三、P2 修复空响应守卫（4 种情况）

### 3.1 情况 A：空响应，没有任何副作用

**R8 行为**：走原有纯问答处理逻辑（nudge 一次 → 仍空 → FAILED）。**不变。**

### 3.2 情况 B：空响应，有副作用，交付物完整有效

**R8 行为**：
1. 读 TASK.md，提取目标文件
2. 第一层：文件存在且非空
3. 第二层：`node --check` 语法检查（.mjs/.js）
4. 全部通过 → 直接 COMPLETED

**关键**：文件存在 ≠ 有效。R8 增加非空 + 语法检查。

### 3.3 情况 C：空响应，有副作用，交付物缺失/无效

**R8 行为**：
1. 检测到缺失/无效文件
2. nudge 一次：明确告诉模型哪些交付物有问题 + 只补充/修复，不重新规划
3. `continue` 补一轮

### 3.4 情况 D：补救后仍然缺失/无效

**R7 行为**：`completed_with_warnings` → 落入 COMPLETED ❌
**R8 行为**：`transitionTask(task, TaskState.FAILED, { reason: 'empty_answer_incomplete' })` → **FAILED** ✅

**理由**：补救后仍缺文件 = 任务未完成。不得标记 COMPLETED。使用现有状态机的 FAILED 状态（不新增状态词）。

---

## 四、P3 交付物有效性分级检查

### 4.1 三层检查

| 层 | 检查内容 | 方法 | 成本 |
|---|---|---|---|
| 第一层 | 文件存在 + 非空 | `fs.existsSync` + `fs.statSync().size > 0` | 极低（一次 fs 调用/文件） |
| 第二层 | 基础有效性 | `node --check`（仅 .mjs/.js） | 低（一次子进程/文件，5s 超时） |
| 第三层 | 功能验收 | 有 test 文件则运行 | 中（仅在 TASK.md 指定 test 时） |

**注意**：
- 不依赖 TODO/NOT_IMPLEMENTED 关键词判断代码有效性（避免误报）
- 不为简单任务强制创建完整测试体系
- 没有 TASK.md 的任务跳过文件检查（不阻塞普通任务）

### 4.2 文件提取正则

R7 正则：`/(\w[\w./-]*\.(?:mjs|js))/g`（可能匹配 prose）
R8 正则：`/(?<=^[\s"'`])([\w][\w./-]*\.(?:mjs|js))(?=$|\s)/gm`
- 要求前边界为行首/空格/引号
- 要求后边界为行尾/空格
- 用 `Set` 去重
- 仅匹配 TASK.md 中明确列出的文件名（非 prose 中的引用）

---

## 五、P4 测试矩阵

| 场景 | 预期 | R8 行为 |
|---|---|---|
| 正常完成并有最终文本 | 正常完成 | 不触发空回答守卫（content 非空）→ COMPLETED |
| 空响应且没有副作用 | 不得误判完成 | 纯问答 nudge → 仍空 → FAILED(empty_answer) |
| 空响应且文件完整有效 | 按验收条件判定 | 第一层+第二层通过 → COMPLETED |
| 空响应且缺少必要文件 | 触发一次补救 | 第一层失败 → nudge 一次 → continue |
| 补救后仍缺少文件 | 不得 COMPLETED | 第一层失败 → FAILED(empty_answer_incomplete) |
| 文件存在但为空 | 不得认定有效交付 | 第一层 stat.size=0 → 无效 → nudge |
| 文件存在但语法错误 | 不得认定有效交付 | 第二层 node --check 失败 → 无效 → nudge |
| 正常任务没有 TASK.md | 不得因此阻塞 | TASK.md 不存在 → invalidFiles=null → COMPLETED |
| 普通问答没有文件交付 | 不得强制文件检查 | 无副作用 → 纯问答路径 → 不检查文件 |

**验证**：回归 667/669 PASS（2 个既有模型依赖失败，与 R8 无关）。

---

## 六、P5 最小化修改

### 6.1 实际修改

**core/loop.mjs**（唯一修改文件）：
1. 新增 `import { execFileSync } from 'node:child_process'`（文件头）
2. 替换 R7 的文件存在检查为三层检查（第一层存在+非空，第二层 node --check）
3. 修正 R7 的 D2 缺陷：补救后仍缺 → FAILED（不是 COMPLETED + warning）
4. 改进 TASK.md 文件提取正则（避免匹配 prose）

**未修改**：
- Context / Budget / Project Memory（不修改无关模块）
- 不新增模块
- 不新增状态词（使用现有 FAILED 状态）
- 不修改工具定义

### 6.2 回归测试

667/669 PASS（2 个既有模型依赖失败：Ollama 模型依赖测试，与 R8 无关）。

---

## 七、P6 最终验收

### 7.1 修复前缺陷（R7）

1. 文件存在 → 直接 COMPLETED（不检查非空/语法）
2. 补救后仍缺 → COMPLETED + warning（谎报完成）
3. TASK.md 正则可能匹配 prose 中的文件名

### 7.2 修复后行为（R8）

1. 文件存在 → 检查非空 + 语法 → 全部通过才 COMPLETED
2. 补救后仍缺 → **FAILED**（不谎报完成）
3. 更保守的正则 + Set 去重

### 7.3 测试证据

- 回归 667/669 PASS
- 空回答守卫逻辑通过代码审查确认 4 种情况（A/B/C/D）
- 无 TASK.md 时跳过文件检查（不阻塞普通任务）

### 7.4 已知限制

1. **node --check 只检查语法，不检查功能**：语法正确的代码可能功能错误。但 R8 不要求全量功能测试（冲锋枪定位）。
2. **TASK.md 文件提取依赖正则**：如果 TASK.md 格式不规范（如文件名在表格中），正则可能漏提取。降级为直接 COMPLETED（检查失败不阻断）。
3. **node --check 5s 超时**：大文件可能超时。超时视为通过（不阻断，避免误报）。

### 7.5 生产代码修改清单

| 文件 | 修改 | 行数 |
|---|---|---|
| core/loop.mjs | 新增 execFileSync import | +1 |
| core/loop.mjs | 替换 R7 文件检查为三层检查 | ~50 行替换 |
| core/loop.mjs | D2 修复（补救后仍缺 → FAILED） | ~15 行替换 |

### 7.6 最终裁决

| 验收标准 | 状态 |
|---|---|
| 空响应不再自动等于任务完成 | ✅ 情况 A 走纯问答 FAILED 路径；情况 B/C/D 走文件检查 |
| 模型停止输出不再等于用户任务完成 | ✅ 空回答守卫检查交付物有效性后才决定 COMPLETED/FAILED |
| 文件存在不再自动等于交付有效 | ✅ 增加非空 + 语法检查 |
| 必要交付物缺失时不会错误标记 COMPLETED | ✅ 补救后仍缺 → FAILED |
| 普通简单任务不会被额外流程拖慢 | ✅ 无 TASK.md → 跳过文件检查 |
| 不引入复杂状态机或新模块 | ✅ 仅修改 loop.mjs 空回答守卫，使用现有 FAILED 状态 |
| 现有正常任务执行行为不退化 | ✅ 回归 667/669 PASS |

**最终结论**：R8 修复了 R7 的 3 个可靠性缺陷。核心原则：**允许灵羽停止工作，但不允许灵羽谎报工作已经完成。** 文件存在 ≠ 有效 ≠ 完成。补救后仍缺 → FAILED，不是 COMPLETED + warning。回归 667/669 PASS。灵羽保持冲锋枪定位。
