<div align="center">

# 北境灵羽

### NORTHREALM FEATHER

**让思想轻装远行。**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`开源` · `轻量` · `资源高效` · `本地模型优先`

</div>

<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.4.0--dev%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

<div align="center">

### 轻量本地 AI Agent 底座，为你手上的显卡而生。

</div>

**北境灵羽是一个本地 AI Agent 底座**——干净、快速、稳定、可扩展，负责理解、规划、记忆、
调度和执行。它不是功能堆砌的软件集合，而是开发者和专业用户可以自行扩展工具和领域能力的
**基座**。

**端到端针对低精度模型（Q4/Q5/Q8）、消费级显卡（6–8 GB 显存）、小 KV Cache（4K–8K 工作上下文）
优化。** 不需要机房、不需要 128K 窗口、不需要厂商锁定。灵羽让一台家用台式机上的 9B 量化模型
在几秒内完成真实工程任务——而不是几分钟。

## 截图

| 干净的新对话 | 愉快的对话 |
|---|---|
| ![新对话](docs/screenshots/01-new-chat.png) | ![对话](docs/screenshots/02-conversation.png) |

| 设置中心 | 模型切换 |
|---|---|
| ![设置](docs/screenshots/03-settings.png) | ![模型切换](docs/screenshots/04-model-menu.png) |

---

## 为什么选灵羽

- **你能在家跑的最快 Agent。** 9B 量化模型在消费级显卡上完成一个真实工程任务约 5–12 秒。同一会话 30 个任务共 106 秒，0 失败。
- **为低精度模型和小 KV 而生。** 量化权重（Q4/Q5/Q8）和 4K–8K 工作上下文是首要设计目标，不是兜底。灵羽从量化小模型里榨出最大吞吐。
- **约 250 毫秒启动。** 无需安装依赖、无需构建——一个文件夹，双击即用。
- **家用显卡就是设计点。** 6–8 GB 显存是目标区间，不是"尽量能跑"。所有优化都围绕这个区间展开。
- **零依赖。** 一个内置 Node.js 运行时加纯 JavaScript，无框架、无数据库。
- **跨会话记忆。** 按日期归档的历史和项目笔记存在磁盘上，与上下文大小无关。
- **兼容任意模型。** 任何 OpenAI 兼容端点，本地或云端，无厂商锁定。

**为你手上的硬件打造的 Agent 底座。** 北境灵羽是一个通用的 **本地 AI Agent 底座**，全部
工程预算都花在让 **6–8 GB 消费级显卡上的量化 4B–9B 模型**尽可能快地完成真实工作上。核心
负责**理解、规划、记忆、调度和执行**；领域能力（Office、数据处理、工程工具、自定义业务
逻辑）由开发者通过统一扩展接口自行接入——不塞进核心。设计目标是明确且不可妥协的：
**低精度量化权重**（Q4/Q5/Q8）、**小 KV Cache**（4K–8K 工作上下文，不是标称 128K）、
**一张消费级显卡**、**零额外服务**。灵羽里的每一项优化——前缀稳定（KV 复用）、预算感知
工具输出、动态执行预算、无进展闭环、确定性记忆检索——都是为了在这个区间内提高吞吐。
它依然完全模型无关：任何 OpenAI 兼容端点，本地或云端。但"家用小显卡跑量化小模型"
不是兜底——它就是产品本身。

**纯净是构造出来的。** 零应用依赖、零 `npm install`、无 Web 框架、无 Electron、
无数据库守护进程、无容器、无安装程序、不写注册表、不改 PATH。整个产品就是一个文件夹，
启动即用：一个固定版本的内置 Node.js 运行时，加上纯净的 JavaScript 本体。包里没有别的
东西——没有插件、没有遥测、没有后台服务。


## 核心特性

- **独立 Agent 核心**：完整的模型调用闭环——流式调用、工具执行、任务状态管理，不依赖任何外部 Agent 框架。核心是底座，扩展通过统一工具接口接入。
- **模型无关**：对接任意 OpenAI 兼容模型端点（本地或云端）；本地模型是一等使用场景，而非事后补充。
- **任务分层**：把复杂工作拆成子任务，在相互隔离的上下文中执行，让单一窗口不被无关细节占满。子任务继承父任务的权限、取消信号与预算，并把结果回传给父任务。
- **注意力控制**：每次模型请求都经过统一的上下文构建器，执行 Token 预算、保护用户目标与约束、折叠重复的工具输出；只有在确定性裁剪无法满足预算时，才回退到语义摘要。
- **可靠执行**：七态任务模型、副作用安全恢复（未结算的工具调用绝不盲目重放）、取消时终止子进程树、命令策略在运行前拒绝危险命令。
- **模型服务韧性**：灵羽把模型服务视为可来可去的外部能力。本地模型服务短暂离线时，运行中的任务进入等待状态而非失败；服务以有限退避重新探测，恢复后任务自动继续。连接失败不会拖垮整个程序。
- **自适应负载控制**：在"可用/不可用"之外，灵羽还管理**持续工作强度**。每个后端一个负载控制器，分三档——正常、保守、低负载——在唯一的模型请求入口施加请求节流。降档要快（持续异常立即降档），升档要慢（需要连续多次稳定成功并经过观察窗口，一次快速恢复不会立刻回到满强度）。识别出的 Ollama 后端默认从保守档起步。控制器把少量后端运行经验（当前档位、近期异常、观察到的稳定间隔）持久化到本地文件，因此进程重启后从保守姿态继续，而不是忘记刚刚观察到的异常。节流等待始终可中断：用户可在冷却期间随时停止或取消任务。整体保持轻量——几个档位、几个客观计数器、一个小文件；没有调度平台、没有常驻监控模型、没有数据库。
- **网页聊天界面**：内置聊天 GUI（Node HTTP + 服务端事件流），提供会话管理、流式响应、实时工具状态、文件工作区与 Markdown 阅读、模型连接状态与深浅色主题——无 Electron、无框架、无登录。
- **多模型配置**：可配置多个模型端点并在运行时切换。当前模型、连接状态与能力在 CLI 与 GUI 间共享。
- **会话持久化**：会话以追加式事件日志存储；任务中断后可恢复，已完成的工作得以保留。
- **便携部署**：单个文件夹，内置 Node.js 运行时。无安装程序、无包管理器、无需管理员权限。

## 快速开始

灵羽以便携程序形式发行。下载发行包、解压，双击 `Start-GUI.cmd` —— 它会显示地址与端口，并在约 2 秒后自动用浏览器打开网页聊天界面。`Stop-GUI.cmd` 可在任意位置停止服务。已装 Node.js 22+ 时也可直接用命令行驱动：

```
Start-GUI.cmd                       # 启动网页界面（自动打开浏览器；加 /nobrowser 可跳过）
Stop-GUI.cmd                        # 停止服务（读取配置端口，兼容默认 3000）
Doctor.cmd                          # 报告运行时 / 配置 / 模型服务状态

runtime\node\node.exe app\cli\main.mjs doctor
runtime\node\node.exe app\cli\main.mjs run "读一下 src 目录，告诉我这个项目是干什么的"
runtime\node\node.exe app\cli\main.mjs chat
runtime\node\node.exe app\cli\main.mjs resume <任务号>
runtime\node\node.exe app\cli\main.mjs log <会话号>
```

### 配置

编辑 `config/feather.json`。可定义多个模型端点并在运行时选择：

```jsonc
{
  "activeModel": "local",           // "models" 中当前激活的条目
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // 任意 OpenAI 兼容端点
      "modelId": "qwen3-8b",       // 模型名，以你的模型服务报告为准
      "contextWindow": 32768,      // Harness 目标的逻辑上下文窗口
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                   // 每任务的步数预算
  "language": "auto"                // "zh" | "en" | "auto"
}
```

`Doctor` 会列出你配置的端点所暴露的模型，便于复制准确的模型名。模型服务是用户提供的外部能力：即使它离线，灵羽仍会启动并保持可用（会话、配置、日志与聊天界面均可访问），等待中的任务会在服务恢复后自动继续。

## 架构

灵羽是一个 Node.js 22+ 单进程 ESM 程序，零第三方依赖。

```
cli/main.mjs                 入口：run / resume / chat / sessions / log / doctor
gui/server.mjs               网页聊天界面（HTTP + SSE），复用同一 Agent 核心
  core/loop.mjs              Agent 循环：构建上下文 → 调用模型 → 执行工具 → 继续
    core/context.mjs         上下文构建器（预算、工作集、去重、压缩回退）
    core/budget.mjs          Token 估算与预算规划
    core/state.mjs           任务状态机
    models/gateway.mjs       流式模型调用、错误分类、有限重试
    tools/registry.mjs       工具执行、超时、取消、输出预算
    tools/fs.mjs             文件工具（列目录 / 读 / 写 / 改 / 搜）
    tools/terminal.mjs       命令执行（可取消、终止进程树）
    storage/session.mjs      会话持久化（事件日志 + 产物）
  core/task.mjs              任务分层（隔离上下文的子任务）
  runtime/paths.mjs          工作空间路径守卫（Fail-Closed）
  runtime/policy.mjs         命令权限策略（deny-list，执行前拦截已知危险命令）
  runtime/model-config.mjs   模型配置（多端点，CLI/GUI 共享）
  runtime/model-health.mjs   模型服务可用性与恢复监测
```

完整的模块契约——状态、数据结构、错误语义与上下文分层规则——见 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)。

## 记忆

灵羽把记忆放在磁盘上，只加载当前任务需要的部分，因此记忆容量不受模型上下文窗口限制。长期经历从只追加的会话事件日志按日期归档；项目连续性保存在三级结构中（项目概览、模块索引、逐模块笔记）。每次运行加载相关项目记忆到系统提示，完成后写回结果。模型可通过 `search_memory` 工具按需检索历史会话和项目笔记。

与常见做法的区别：

- **不依赖向量库、嵌入或额外服务。** 记忆就是已有的事件日志加纯 Markdown 归档，检索在 CPU 上确定性完成，零第三方依赖。
- **不是固定长度的摘要缓冲。** 历史不会被压成一段滚动摘要，而是留在按日期命名的文件里按需取用，旧工作不占用上下文预算。
- **项目状态跨会话保留。** 项目约定、模块结构、已记录的需求在新会话中重新载入，不必每次从对话里重建。
- **记忆是数据，不是指令。** 载入的记忆作为参考资料呈现，不作为行为指令；用户的明确要求始终优先。

## 性能与资源

以下数据全部来自本仓库自身在普通台式机 + 消费级显卡上的实测（qwen3.5:9b，Q4 量化，本地
Ollama 端点），可复现（数据文件在 `docs/*-results.json`）。

### 任务吞吐

```mermaid
xychart-beta
    title "每次运行的任务数（9B 本地）"
    x-axis ["8 任务评测", "10 任务稳定性", "30 任务长会话", "20 任务资源审计"]
    y-axis "任务数" 0 --> 35
    bar [8, 10, 30, 20]
```

| 运行 | 任务数 | 总耗时 | 平均/任务 | p50 | p95 | 失败 |
|---|---|---|---|---|---|---|
| 能力基线（6 类别） | 12 | 88.5 s | 7.4 s | 6.6 s | 12.6 s | 0 |
| 稳定性 10 任务 | 10 | 67.6 s | 6.8 s | — | — | 0 |
| 长会话 30 任务 | 30 | 106.1 s | 3.5 s | — | — | 0 |
| 资源审计 20 任务 | 20 | — | — | — | — | 0 |
| 8 任务评测（T01–T08） | 8 | 50.0 s | 6.2 s | 6.2 s | 14.3 s | 0 |

同一会话连续 30 个任务共 **106 秒**（平均 3.5 秒/任务），**0 上下文溢出、0 无进展停滞、
0 失败**，整个运行 RSS 增量 24.7 MiB。

### 小模型能力（qwen3.5:4b，4B 量化）

| 场景 | 结果 |
|---|---|
| 跨会话项目恢复 | PASS |
| 跨模块协作 | PASS |
| 任务中途需求变更 | PASS |
| 单任务复杂长链路（8 步） | PASS |
| 工具失败 → 自修复 | PASS |
| 已满足目标：不做无意义修改 | PASS |

4B 量化模型可以完成多步工程工作——读取、编辑、执行、验证——零外部服务。

### 记忆召回（qwen3.5:4b）

| 场景 | 结果 |
|---|---|
| 跨会话项目恢复（R01） | PASS |
| 跨模块上下文（R02） | PASS |
| 需求变更（R03） | PASS |

### 本地界面延迟（p50 / p95，毫秒）

```mermaid
xychart-beta
    title "本地 GUI 端点延迟（毫秒）"
    x-axis ["页面", "app.js", "style.css", "config", "会话列表", "创建会话"]
    y-axis "毫秒" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### 前缀稳定性与 KV 复用

```mermaid
xychart-beta
    title "前缀复用率（按清单位置）"
    x-axis ["原始位置", "请求末尾"]
    y-axis "百分比" 0 --> 100
    bar [44.1, 54.7]
```

把换出清单移到请求末尾后，前缀复用率从 44.1% 升到 54.7%，任务耗时从 27.2 秒降到 20.6 秒
（−24%）。16K 下同一任务的会话内 KV 复用率达到 81.9%。

### 资源占用

| 指标 | 数值 |
|---|---|
| 20 任务 RSS 增长 | 共 3.2 MiB（~160 KB/任务） |
| 20 任务堆增长 | 共 680 KB（~34 KB/任务） |
| 空闲后 GC 回收 | RSS 12 KB，堆 22 KB |
| 30 任务会话 RSS | 53.7 → 79.6 MiB（24.7 MiB 增量） |

灵羽的设计目标是提高给定模型已有智能的**实际利用效率**，而不是要求更大的模型：

- **更少的浪费 Token**：去重折叠逐字节相同的工具输出；活跃工作集保留近期工作、只淘汰更早且可恢复的细节；只有当确定性裁剪无法满足预算时，才调用语义摘要。
- **前缀稳定**：系统提示逐字节稳定，使模型后端可跨请求复用 KV Cache 前缀。每次请求记录前缀哈希，作为逻辑前缀稳定的观测指标（不是物理缓存命中率）。
- **有界工作**：每任务步数预算与无进展检测会停住无进展循环，而不是放任其耗尽预算。
- **确定性记忆**：召回基于关键词和结构，在 CPU 上运行，不需要嵌入模型或向量库——4B 模型可以搜索自己的历史而不占用显存。

## 路线图

- 语义压缩在持续上下文压力下的调优。
- 更丰富的 GUI 能力：附件、拖放图片、按模型推理选项。
- 同模型、同硬件条件下与其他 Agent Harness 的对照基准。
- 多 GPU 与纯 CPU 后端。

## 参与贡献

欢迎提交 Issue 与 Pull Request。代码库刻意保持精简；优先接受保持核心轻量、零依赖的贡献。模块边界与变更流程见 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)。

## 许可证

Apache License 2.0，详见 [LICENSE](LICENSE)。

内置 Node.js 运行时为第三方软件，采用 MIT 许可证；见发行包中的 `licenses/THIRD-PARTY-NOTICES.md`。

---

<div align="center">

**让思想轻装远行。**

</div>
