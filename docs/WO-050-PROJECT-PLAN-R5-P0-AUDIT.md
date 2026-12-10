# WO-050-PROJECT-PLAN-R5 P0 审计：R4 结果与生产代码复核

**基线**：HEAD = b572ff5，工作区干净，提交链 6ad5652 → 56e26c6 → 71c7909 → 47a86e0 → b572ff5。

---

## 1. R4 报告声称 vs 实际核实

### 1.1 B 组"9B 模型能力不足"——不成立

R4 报告结论："B 组未完成（9B 能力限制），A 组完成但验收脚本误判"。

**实际核实（从事件日志逐条重建）**：

| 步 | 事件 | 结果 |
|---|---|---|
| 1 | list_directory | 正常 |
| 2 | read TASK.md | 正常 |
| 3 | write parser.mjs（带 TypeScript 类型注解 `text: string`） | 语法错误 |
| 4 | node -e → SyntaxError | 模型识别并修复 |
| 5 | rewrite parser.mjs（JSDoc 注释，无 TS 注解） | 成功 |
| 6 | node -e parseCSV('a,b\\n1,2') → **[]** | 空结果（转义问题） |
| 7 | node -e parseCSV('name,age\\nAlice,30\\nBob,25') → **[]** | 空结果（同上） |
| 8 | read parser.mjs | 检查代码 |
| 9 | node -e text.split('\\n') → ["name,age","Alice,30"] | 发现 split 正常 |
| 10 | node -e parseCSV('name,age\nAlice,30\nBob,25')（单行）→ **正确** | 找到 bug 根源 |
| 11 | write transformer.mjs | 成功 |
| 12 | node -e filter → [{name:"Alice",age:30}] | 正确 |
| 13 | node -e sort desc → [{name:"Alice",age:30},{name:"Bob",age:25}] | 正确（Alice 30 在前 = desc） |
| 14 | rewrite transformer.mjs（增加 string 类型处理） | 成功 |
| 15 | node -e sort desc → 同步骤 13 | 正确 |
| 16 | **空 assistant 消息** → task COMPLETED | **提前终止** |

**B 组的 parser.mjs 和 transformer.mjs 代码实际是正确的**（本地重跑验证通过）。

### 1.2 三个独立问题

**问题 1：实验脚本 `\\n` 转义 bug**
- R4 实验脚本中 R4_PROMPT 使用 `\\n`（双反斜杠），Node.js 在字符串解析后传给模型的是字面 `\n` 而非换行符
- 模型用 `node -e "import('./parser.mjs').then(m=>console.log(m.parseCSV('a,b\\n1,2')))"` 测试
- 实际收到的是 `'a,b\n1,2'`（字面 backslash-n），split('\n') 只产生 1 个元素 → 返回 []
- **模型无法区分"我的代码有 bug"和"测试输入有问题"**
- 影响：模型浪费 4 步在 parser 验证上（步骤 6-10）

**问题 2：模型验证方法论**
- B 组 7 次 `node -e` 全部使用内联数组 `[{name:'Alice',age:30},...]`（age 为数字）
- 从未测试过 string 类型 age（parser 输出的是 string）
- transformer 的 string 类型处理路径未被验证
- 但这不是 B 组失败的直接原因（代码实际正确）

**问题 3：R4 提示词导致任务目标遗忘**
- R4 提示词："请严格按以下顺序施工，每次只处理一个模块"
- 模型执行了模块 1（parser）和模块 2（transformer）后，在第 16 步输出空消息
- 没有继续模块 3（pipeline.mjs）和模块 4（test.mjs）
- 16 步远未到 30 步上限，context 仅用 9206/32768 tokens
- **根因：R4 提示词强调"一次只处理一个模块"，弱化了"必须完成全部 4 个文件"的整体目标**
- 模型把"完成当前模块"误判为"任务完成"

### 1.3 A 组验收脚本 bug

- 任务要求：test.mjs 全部通过输出 "PASS"
- A 组 test.mjs 实际输出："所有测试通过！"（中文，10/10 通过，exit code 0）
- 验收脚本：`finalPass = out.includes('PASS')` → false
- **A 组实际 PASS 但被判 FAIL**

---

## 2. 生产代码核实

### 2.1 R4 提示词（loop.mjs）

R4 在 loop.mjs 中添加了局部施工 + 上下文感知提示词（~150 字），引导模型：
- 只读当前模块设计/代码/接口
- 不预读全部项目文件
- 上下文紧张时缩小范围

**核实**：提示词本身没有错误，但"只读当前模块"的措辞可能被 9B 模型理解为"只做当前模块就完事"。

### 2.2 blueprint-check.mjs module 参数

R4 添加了 `module` 参数支持分段检查。

**核实**：B 组 0 次调用 check_blueprint（32K 下不需要）。module 参数代码正确但未在实验中使用。

### 2.3 Context / Budget / Project Memory

- context.mjs：三层工作集（永久保护/当前工作/可退出）+ 价值分裁剪——**已实现**
- budget.mjs：computeBudget 提供 window/system/tools/goal/history/outputReserve/safety/available/fits——**已实现**
- project-memory.mjs：三级结构（INDEX + modules/<name>.md）——**已实现**

**核实**：这些能力存在但 R4 实验未充分利用。context.built 事件显示 step 16 时 available=16124 tokens（充足），fits=true。模型有充足上下文但未使用。

---

## 3. R4 声称的"动态上下文调整"——提示词引导 vs 真实 KV 监控

R4 报告称"动态上下文调整"。核实：
- **模型无法获得真实 KV Cache 使用量**（Ollama 不暴露此信息）
- budget.mjs 的 computeBudget 提供的是**上下文窗口预算估算**（system+tools+goal+history+outputReserve+safety），不是 GPU KV 实际占用
- 模型能看到 context.built 事件中的 budget 信息（available tokens），但这在 R4 实验中未被模型主动利用
- **结论：R4 的"动态上下文"是提示词引导模型自行判断，不是真实 KV 监控**

---

## 4. 能力状态汇总

| R5 能力 | 状态 | 证据 |
|---|---|---|
| 按复杂度选择规划深度 | ✅ R3 已实现 | loop.mjs R3 提示词 |
| 只读当前模块设计 | ✅ project-memory 三级 | INDEX + modules/ |
| 动态上下文裁剪 | ✅ context.mjs 工作集 + budget | context.built 事件 |
| 分段全局检查 | ✅ R4 module 参数 | blueprint-check.mjs |
| 任务恢复后重新定位 | ✅ recordTaskEnd + loadProjectMemory | 事件日志 |
| 按剩余上下文调整规模 | ⚠️ 有基础未利用 | budget 存在但模型未主动利用 |
| 大纲与模块设计分离 | ✅ AGENTS.md + INDEX + modules/ | 文件结构 |

---

## 5. P1 根因分类

| 根因 | 类别 | 影响 |
|---|---|---|
| `\\n` 转义 bug | 实验脚本问题 | 模型浪费 4 步验证 parser |
| 内联数组验证（age=number） | 模型验证方法论 | string 类型路径未测 |
| R4 提示词"每次只处理一个模块" | 开发流程引导问题 | 模型忘记整体目标，提前终止 |
| `includes('PASS')` 验收 | 实验脚本问题 | A 组 PASS 被判 FAIL |
| 空 assistant 消息 → COMPLETED | 模型行为（9B 限制） | 无明确完成声明就终止 |

**不是 9B 能力不足**——parser.mjs 和 transformer.mjs 代码正确，模型正确修复了 TS 语法错误并找到 split 转义问题。真实原因是实验脚本 + 提示词 + 验证方法论的叠加。
