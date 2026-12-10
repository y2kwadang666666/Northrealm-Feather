# WO-050-R10 报告：任务完成判定端到端验证与边界收口

**基线**：HEAD = 6e88f7c (R9)
**修改**：core/loop.mjs 文件提取正则（+反斜杠）+ tests（+2 项 Windows 路径测试）

---

## 一、P0 复核 R9 实际实现

### 1.1 核验项

| 核验项 | 结果 |
|---|---|
| 三结果判定逻辑（pass/fail/unable） | ✅ 正确 |
| 文件交付物提取 | ⚠️ Windows 反斜杠路径损坏（P1 发现） |
| 工作区路径边界保护 | ✅ `path.resolve` + `path.relative` 正确 |
| nudge 补救次数限制 | ✅ `emptyAnswerNudged` 一次性开关 |
| COMPLETED/FAILED 状态迁移 | ✅ 使用现有 TaskState.FAILED + reason 字段 |
| GUI 最终状态显示 | ✅ `task.state === 'FAILED'` → 红色 LED（app.js:1201） |
| Session 恢复状态处理 | ✅ 终态不被覆盖（session.mjs:106-107） |
| 绕过完成判定路径 | ✅ 无绕过（只有 `toolCalls.length === 0` 触发守卫） |
| 普通任务额外检查 | ✅ 非空文本直接 COMPLETED（L1400-1402） |

### 1.2 三种结果语义确认

| 结果 | 语义 | 行为 |
|---|---|---|
| **check-pass** | 所有交付物通过检查 | COMPLETED |
| **check-fail** | 交付物无效（缺失/空/语法错误） | nudge 一次 → 仍 fail → FAILED(empty_answer_incomplete) |
| **check-unable** | 检查无法执行（Node 不可用/超时/环境异常） | FAILED(check_unable) |

- pass 确实代表检查通过（文件存在+非空+语法通过）
- fail 确实只触发一次补救（`emptyAnswerNudged` 一次性开关）
- unable 确实保留环境异常原因（`node_unavailable`/`node_check_timeout`/`check_error`）
- 无绕过路径
- 普通任务不受额外检查影响

---

## 二、P1 文件提取边界审计

### 2.1 R9 两个提取模式

1. **Markdown 列表项**：`^[ \t]*[-*+]\s+\`?([\w][\w./-]*\.(?:mjs|js))\`?(?=$|\s)`
2. **行内代码**：`` `([\w][\w./-]*\.(?:mjs|js))` ``

### 2.2 边界测试（11 场景）

| 场景 | 输入 | 结果 | 预期 | 判定 |
|---|---|---|---|---|
| 1 | `- parser.mjs` | `['parser.mjs']` | 提取 | ✅ |
| 2 | `` - `parser.mjs` `` | `['parser.mjs']` | 提取 | ✅ |
| 3 | prose 提及 parser.mjs | `[]` | 不提取 | ✅ |
| 4 | 代码块中 parser.mjs | `[]` | 不提取 | ✅ |
| 5 | `src\parser.mjs` (Windows) | `['srcparser.mjs']` | `['src\parser.mjs']` | ❌ **缺陷** |
| 6 | 重复 `a.mjs` | `['a.mjs','b.mjs']` | 去重 | ✅ |
| 7 | `../outside.mjs` | 排除 | 排除 | ✅ |
| 8 | `/etc/passwd.mjs` | 排除 | 排除 | ✅ |
| 9 | `src/lib/parser.mjs` | `['src/lib/parser.mjs']` | 提取 | ✅ |
| 10 | `1. src/main.mjs` (编号) | `[]` | 不提取（非交付物） | ✅ 可接受 |
| 11 | 混合 prose+行内代码+列表 | 正确提取 | 正确 | ✅ |

### 2.3 真实缺陷：Windows 反斜杠路径损坏

**问题**：正则字符类 `[\w./-]` 不包含反斜杠 `\`。Windows 路径 `src\parser.mjs` 中 `\p` 被 `\w` 匹配吞掉，导致捕获到损坏的路径 `srcparser.mjs`（缺少 `\`，缺少 `s` 作为边界）。

**修复**：字符类加入 `\`：`[\w./\\-]`

```
R9:  /([\w][\w./-]*\.(?:mjs|js))/
R10: /([\w][\w./\\-]*\.(?:mjs|js))/
```

**验证**：
- `src\parser.mjs` → `['src\\parser.mjs']` ✅
- `src/main.js` → `['src/main.js']` ✅
- 不影响 Unix 路径（`/` 已在字符类中）

---

## 三、P2 三结果与状态迁移验证

### 3.1 10 项测试（定向测试覆盖）

| 场景 | 预期 | 测试 | 结果 |
|---|---|---|---|
| 检查通过 | COMPLETED | #3, #9 | ✅ |
| 检查失败 | nudge 一次 | #4, #5, #6 | ✅ |
| 补救后通过 | COMPLETED | （需 Ollama，P3） | ⚠️ 未完成 |
| 补救后仍失败 | FAILED | #7, #8 | ✅ |
| Node 不可用 | FAILED(check_unable) | #10 | ✅ |
| 检查超时 | FAILED(check_unable) | #10 | ✅ |
| 权限不足 | FAILED(check_unable) | #10 (EACCES) | ✅ |
| 无 TASK.md | 正常执行 | #11, #12 | ✅ |
| 空响应无副作用 | 不得完成 | #2 | ✅ |
| 正常文本响应 | 不受干扰 | #1, #14 | ✅ |

### 3.2 FAILED(check_unable) 识别

- GUI 显示：`task.state === 'FAILED'` → 红色 LED（app.js:1201），**正确识别为 FAILED**
- 失败原因：`reason: 'check_unable'` + `detail: '检查无法执行：node_unavailable'`，**正确显示为环境异常而非代码失败**
- 使用现有 FAILED 状态 + reason 字段，**未新增状态词**

---

## 四、P3 真实执行链测试

### 4.1 状态

**未完成**：Ollama 不可用（127.0.0.1:11434 无响应），无法执行需要真实模型的测试。

### 4.2 计划执行链（待 Ollama 可用后执行）

| 场景 | 验证 |
|---|---|
| A. 模型写入完整文件，正常结束 | 事件日志：模型请求→工具调用→文件写入→check-pass→COMPLETED |
| B. 模型写入不完整文件，空响应结束 | 事件日志：模型请求→工具调用→文件写入→check-fail→nudge→... |
| C. 模型补救后仍未完成 | 事件日志：nudge→仍空→check-fail→FAILED(empty_answer_incomplete) |
| D. 检查环境不可用 | 事件日志：check-unable→FAILED(check_unable) |

### 4.3 替代验证

使用全量回归 682/684 PASS 替代（2 个既有模型依赖失败）。

---

## 五、P4 性能与副作用检查

### 5.1 分析

R10 修改仅影响文件提取正则（加入 `\` 到字符类），**不改变检查逻辑**：

| 指标 | R9 | R10 | 变化 |
|---|---|---|---|
| 普通问答（无副作用） | 直接 COMPLETED | 直接 COMPLETED | 无变化 |
| 简单任务（有 TASK.md） | fs.existsSync + statSync + node --check | 同 R9 | 无变化 |
| 文件检查耗时 | O(files) × (fs + node --check) | 同 R9 | 无变化 |
| 空响应守卫执行次数 | 仅空响应时 | 仅空响应时 | 无变化 |
| Token 消耗 | 不影响 | 不影响 | 无变化 |

### 5.2 回归数据

- **R9**：680/682 PASS
- **R10**：682/684 PASS（+2 Windows 路径测试）
- **2 个既有失败**：p5-fault-matrix (120s 超时)、p9-window-pressure (90s 超时)，均需要 Ollama，与 R10 无关
- **总耗时**：125s（R9: 120s，差异在模型调用波动范围内）

### 5.3 结论

**正常路径无明显性能退化**。R10 仅修改正则字符类（+1 字符），不增加任何额外 I/O 或计算。

---

## 六、P5 修复与交付

### 6.1 实际修改

**core/loop.mjs**（唯一生产代码修改）：
- 文件提取正则字符类 `[\w./-]` → `[\w./\\-]`（+反斜杠），支持 Windows 路径
- 2 个正则（markdown 列表 + 行内代码）各 +1 字符

**tests/unit.empty-answer-guard.test.mjs**（测试更新）：
- 同 R10 正则修复
- 新增 2 项 Windows 路径测试（列表 + 行内代码）
- 总计 29 项（R9: 27 + R10: 2）

**未修改**：
- Context / Budget / Project Memory / Gateway
- 不新增模块
- 不新增状态词
- 不修改工具定义

### 6.2 测试证据

- 定向测试：**29/29 PASS**
- 全量回归：**682/684 PASS**（2 个既有模型依赖失败）
- node --check core/loop.mjs：语法通过

### 6.3 已知限制

1. **P3 真实执行链测试未完成**：Ollama 不可用，无法执行需要真实模型的测试。待 Ollama 可用后补充。
2. **Windows 路径检查**：修复提取正则后，`path.resolve` + `path.relative` 在工作区边界校验中正确解析反斜杠路径。但 `node --check` 在 Windows 上对反斜杠路径的行为未实测（Ollama 不可用）。
3. **node --check 5s 超时**：超时视为 check-unable（R9 已修复），不阻断任务但如实标记 FAILED。

### 6.4 生产代码修改清单

| 文件 | 修改 | 行数 |
|---|---|---|
| core/loop.mjs | 正则字符类 +反斜杠 | 2 行（2 个正则各 +1 字符） |
| tests/unit.empty-answer-guard.test.mjs | 同正则 + 2 项 Windows 测试 | ~10 行 |

### 6.5 最终裁决

| 验收标准 | 状态 |
|---|---|
| 文件提取准确，不误判普通引用 | ✅ 11 场景验证（prose/代码块不提取，列表/行内代码提取） |
| 三种检查结果具有明确语义 | ✅ pass/fail/unable 分别对应 COMPLETED/FAILED/FAILED |
| 不存在绕过完成判定的路径 | ✅ 只有空响应+有副作用触发守卫 |
| 补救失败不会被标记 COMPLETED | ✅ check-fail + 已 nudge → FAILED |
| 检查环境异常不会被伪装成检查通过 | ✅ check-unable → FAILED(check_unable) |
| GUI 和 Session 状态保持一致 | ✅ GUI 显示 FAILED 红色，Session 终态不覆盖 |
| 普通任务没有明显性能退化 | ✅ 682/684 PASS，仅正则 +1 字符 |
| 没有引入不必要的新模块和复杂度 | ✅ 仅修改正则，零新模块 |

**未完成项**：
- P3 真实执行链测试（A/B/C/D 四种场景）：Ollama 不可用，待补充

**最终结论**：R10 完成了端到端验证与边界收口。唯一真实缺陷是 Windows 反斜杠路径损坏（提取正则缺 `\`），已修复。P3 真实执行链测试因 Ollama 不可用未完成，如实记录。回归 682/684 PASS。灵羽保持冲锋枪定位。
