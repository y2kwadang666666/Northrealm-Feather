# NRF-WO-050-PROJECT-PLAN-R4 P0：R3 实现审计

**日期**：2026-12-11
**基线**：HEAD=47a86e0（R3 完成态）
**性质**：只读审计。逐项核实 R4 工作令 7 个审计问题。

---

## 一、逐项审计

### 1. R3 是否真正实现了按复杂度选择规划深度？

**是，已实现且有效。**
- loop.mjs line 137-142：自适应提示词明确三档（≤3 直接 / 4-7 一个文件 / ≥8 一到两个文件）
- R3 实验证明：T1（3 文件）C 组 0 计划文件，T3（6 文件）C 组 1 个 PROJECT_BLUEPRINT.md
- 模型确实根据任务复杂度选择了不同规划深度

### 2. 是否存在每次任务重复读取整个项目大纲的情况？

**否（32K 下无重复读取），但 8K 下可能。**
- R3 实验 fileReadsTotal = 0（两组都不需要读回自己刚写的文件）
- 原因：32K 上下文下规划文件内容保留在对话历史中，不需要重新 read_file
- 但 8K 上下文下，对话历史会被工作集淘汰，模型可能需要重新读取
- **R4 机会**：project-memory 的三级结构（INDEX + modules/<name>.md）允许只读当前模块，不读全部

### 3. 是否已经支持只读取当前模块的设计信息？

**是，已有能力但未充分引导。**
- project-memory.mjs 三级结构：
  - 一级：AGENTS.md（总体规范，由 project-doc.mjs 加载）
  - 二级：`.feather/project/INDEX.md`（模块索引：模块名/功能/位置/状态）
  - 三级：`.feather/project/modules/<name>.md`（模块细节：目标/要求/设计/契约/决策/完成）
- `loadProjectMemory({ relevantModules })` 只加载指定模块的细节（line 87-95）
- `search_memory(query, kind="project")` 可按需检索特定模块
- **缺口**：R3 提示词未引导模型使用 search_memory 按模块检索，模型倾向读整个 PROJECT_BLUEPRINT.md

### 4. 上下文管理是否会把其他模块的无关信息带入当前任务？

**有裁剪但非模块级。**
- context.mjs 三层工作集：
  - 永久保护：system + 第一条 user（原始目标）
  - 当前工作：最近 3 个消息单元
  - 可退出：更早的已完成信息，按价值分裁剪
- 价值分（§P6）：含"未决/错误/正在处理"→高价值保留；重复/已替代/已完成→低价值淘汰
- **缺口**：裁剪是消息级的，不是模块级的。如果模型读了 5 个模块的代码，淘汰时按消息价值而非模块相关性
- **R4 机会**：提示词引导模型"一次只读当前模块"，从源头减少无关信息进入上下文

### 5. 是否能够在任务恢复后重新定位当前模块及其设计？

**是，已实现。**
- `recordTaskEnd` 更新模块细节文档（状态/完成步骤/失败位置/决策）
- `loadProjectMemory` 下次启动时重读 INDEX + relevantModules
- loop.mjs 蓝图检测（line 724-732）：每次 drive 检测规划文件存在性，注入"读取并更新"提示
- **局限**：恢复依赖规划文件存在。如果模型没创建规划文件（T1 轻量模式），恢复能力弱

### 6. 最终全局联通检查是否有分段执行机制？

**否，当前是一次性全量检查。**
- blueprint-check.mjs：一次性读取所有 .mjs/.js 文件，检查占位符/文件/接口/孤立模块
- 无 module 参数，无法指定"只检查 parser 模块及其关联"
- 对 6+ 文件项目，一次性读全部代码可能超出上下文预算
- **R4 需要**：给 blueprint-check 加 `module` 参数，支持分段检查

### 7. 是否能够依据实际剩余上下文调整每次读取和检查的规模？

**有基础能力但未利用。**
- budget.mjs `computeBudget` 可计算剩余上下文预算
- context.mjs 工作集裁剪基于 token 估算
- **缺口**：提示词未引导模型"根据剩余上下文决定读多少"
- 模型不知道当前上下文用了多少、还剩多少
- **R4 机会**：提示词加入"上下文感知"引导，让模型在 KV 紧张时缩小处理范围

---

## 二、能力存在性分类

| R4 需求 | 状态 | 位置 |
|---|---|---|
| 按复杂度选择规划深度 | ✅ 已实现且有效 | loop.mjs 137-142 |
| 只读当前模块设计 | ✅ 已有能力，需引导 | project-memory.mjs 87-95, search_memory |
| 动态上下文裁剪 | ✅ 已实现 | context.mjs 工作集 + budget.mjs |
| 分段全局检查 | ⚠️ 需扩展 | blueprint-check.mjs 加 module 参数 |
| 任务恢复后重新定位 | ✅ 已实现 | recordTaskEnd + loadProjectMemory |
| 按剩余上下文调整规模 | ⚠️ 有基础，需引导 | budget.mjs + 提示词 |
| 项目大纲与模块设计分离 | ✅ 已有结构 | AGENTS.md + INDEX.md + modules/<name>.md |

**结论**：R4 的核心能力**已存在**（project-memory 三级 + context 工作集 + budget 裁剪）。R4 的主要工作是：
1. 提示词引导模型利用局部施工（读当前模块，不读全部）
2. blueprint-check.mjs 加 module 参数（分段全局检查）
3. 提示词加入上下文感知引导（KV 紧张时缩小范围）

**不重复建设**：不新建模块、不建状态机、不新建 KV 管理模块。

---

## 三、编码前置断言

本次 R4 修改将影响 FEATURES.md 中的以下模块：
- **§3.16 WO-050-PROJECT-PLAN**：R4 局部施工 + 动态上下文 + 分段联通
- **§3.10 项目记忆**：loadProjectMemory 按模块加载（已有，R4 增强引导）
- **§3.7 上下文管理**：工作集裁剪（已有，R4 提示词引导利用）

现有依赖检索：
- loop.mjs 自适应提示词（R3）：保留，R4 在其后追加局部施工引导
- loop.mjs 蓝图检测（R3）：保留不变
- project-memory.mjs：不改代码，R4 通过提示词引导模型利用
- context.mjs：不改代码，R4 通过提示词引导模型感知上下文
- blueprint-check.mjs：加 module 参数（最小修改）
- budget.mjs：不改

**R4 预期修改**：
1. loop.mjs 系统提示词：新增局部施工 + 上下文感知引导（~200 字）
2. tools/blueprint-check.mjs：加 module 参数（分段检查）
3. 不新增模块、不建状态机
