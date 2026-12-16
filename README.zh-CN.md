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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="下载" src="https://img.shields.io/badge/下载-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

<div align="center">

### 轻量本地 AI Agent 底座，为你手上的显卡而生。

</div>

**北境灵羽是面向程序员的纯净本地 Agent 开发底座**——干净、快速、稳定，负责理解、规划、
记忆、调度和执行。它不是功能堆砌的软件，而是一个精简基座，程序员通过统一的扩展接口接入
自己的工具，自主决定灵羽能做什么。两类用户：

- **家庭用户 / 玩家**：安装即可用，指向本地模型，开箱即用。
- **程序员**：稳定、快速、最小的本地开发 Agent 底座。自己写工具、自己接入、自己扩展，
  不碰核心代码。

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
| 巅峰 AI 对决 | 双 Agent 协作（开发者 + 审核员） |
|---|---|
| ![巅峰对决](docs/screenshots/05-champion.png) | ![双 Agent 协作](docs/screenshots/06-dual-agent.png) |

---

## 为什么选灵羽

- **你能在家跑的最快 Agent。** 9B 量化模型在消费级显卡上完成一个真实工程任务约 5–12 秒。同一会话 30 个任务共 106 秒，0 失败。
- **为低精度模型和小 KV 而生。** 量化权重（Q4/Q5/Q8）和 4K–8K 工作上下文是首要设计目标，不是兜底。灵羽从量化小模型里榨出最大吞吐。
- **约 250 毫秒启动。** 无需安装依赖、无需构建——一个文件夹，双击即用。
- **家用显卡就是设计点。** 6–8 GB 显存是目标区间，不是"尽量能跑"。所有优化都围绕这个区间展开。
- **无需安装。** 一个内置 Node.js 运行时加纯 JavaScript，无框架、无数据库。文档生成所用的三个包（docx、exceljs、pptxgenjs）随发行包一起分发，不需要执行 `npm install`。
- **跨会话记忆。** 按日期归档的历史和项目笔记存在磁盘上，与上下文大小无关。
- **兼容任意模型。** 任何 OpenAI 兼容端点，本地或云端，无厂商锁定。
- **保护你的模型服务。** 灵羽把模型后端视为绝不能弄挂的外部能力。它识别每个后端的画像（Ollama / llama.cpp / vLLM / 云端 / 未知）并据此调节请求强度；它拒绝启动、停止、重启、杀死或改配任何模型服务——这个决定权属于用户。命令策略在执行前拦截模型服务生命周期操作，而普通推理和模型查询照常放行。
- **保护你的环境。** 负载按后端节流：Ollama 从保守档起步，llama.cpp 跑中等档，vLLM 走高吞吐档，未知后端从保守档起步。降档要快，升档要慢且经观察；每个后端的运行经验持久化到一个小文件，进程重启后从谨慎姿态继续，而不是忘记刚观察到的异常。
- **不偏离你的项目目标。** 项目约束放在系统提示（永久保护层，绝不被淘汰）和磁盘上（被取代的要求标记失效而非删除）。即使灌入 1 万条历史消息，项目目标依然保留——约束靠架构保护，不靠模型"记住"。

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

以下数据全部来自本仓库实测，不是估算。v0.5.0 数据来自四类不同量级的本地 OpenAI 兼容后端，
因此结果对应的是后端**画像**而非某台固定机器：一个保守的单进程服务（Ollama）、一个高吞吐
批处理服务（vLLM）、两个 llama.cpp 变体（一个带推测解码的 27B 稠密模型，一个 256K 上下文的
MoE）。每个后端都走同一条 `chatStream` 链路——发现、画像识别、真实问答、工具调用、流式与
健康检测——每个数字都可以用 `scripts/` 里对应的脚本对着你自己的端点复现。下表里的模型标识
是各服务在测试时报告的名称。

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

### 多后端验收（v0.5.0）

灵羽用自身 `chatStream` 链路（非裸 HTTP）实测了四个本地后端，每项都跑通：模型发现、画像识别、
真实问答、工具调用、流式输出与健康检测。四后端全部通过，0 异常。

| 后端类别 | 模型类别 | 识别画像 | 问答 | 工具调用 | 健康 |
|---|---|---|---|---|---|
| Ollama（单进程） | 9B，Q4 | ollama / 保守 | 1624 ms | 1121 ms | 207 ms |
| vLLM（批处理服务） | 27B 稠密 | vllm / 高吞吐 | 317 ms | 527 ms | 22 ms |
| llama.cpp（MTP） | 27B 稠密，PQ2_0，240K 上下文，推测解码 | llama-cpp / 中等 | 648 ms | 607 ms | 75 ms |
| Strata（MoE） | QWEN4 35B MoE，256K 上下文，8070 专家 | llama-cpp / 中等 | 1768 ms | 4559 ms | 11 ms |

问答为简短事实题（"只答数字"）；工具调用为 `get_weather` 请求；健康为模型列表往返。
MoE 后端冷启动首请求最慢（专家加载到显存），缓存后达到 111–127 tok/s；vLLM 最稳定
（连续三次 108 / 115 / 115 ms，波动约 7 ms）。

### 端到端 Agent 延迟（MoE 后端，v0.5.0）

五个代表性任务，每个跑两次（R1 = 冷启动，R2 = 热缓存），走完整 AgentLoop
（构建上下文 → 调用模型 → 执行工具 → 验证）：

| 任务 | R1 总耗时 | R2 总耗时 | R2 TTFT | R2 tok/s | 结果 |
|---|---|---|---|---|---|
| 简单问答 | 163 ms | 46 ms | 30 ms | 43.5 | PASS |
| 推理题 | 851 ms | 57 ms | 34 ms | 35.1 | PASS |
| 代码生成 | 1178 ms | 161 ms | 27 ms | 111.8 | PASS |
| 工具调用 | 1711 ms | 241 ms | 25 ms | 112.0 | PASS |
| 长文输出（107 tok） | 2729 ms | 846 ms | 24 ms | 126.5 | PASS |

10 / 10 全部成功；平均总耗时 798 ms，平均 TTFT 338 ms，聚合吞吐 40.5 tok/s。
热缓存 TTFT 全部低于 35 ms，说明灵羽自身链路开销（流式、负载控制、工具收敛）相对模型
推理时间可忽略。

### 记忆不偏移（v0.5.0）

项目目标放在两处淘汰层不会碰的地方：系统提示（永久保护层）和磁盘项目库（被取代的要求
标记失效而非删除）。上下文构建压力测试证实这一保证：

| 历史中的旧任务消息数 | 构建耗时 | 最终请求 | 淘汰量 | 项目目标保留 |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | 是 |
| 1,000 | 59 ms | 485 tok | 127K tok | 是 |
| 5,000 | 182 ms | 505 tok | 675K tok | 是 |
| 10,000 | 354 ms | 507 tok | 1.36M tok | 是 |

灌入 10,000 条历史消息后，发出的请求仍然只有约 507 token，项目约束完好无损——模型根本
不需要"记住"目标，因为目标住在受保护层，而不是消息历史里。需求变更会把旧条目在磁盘上
标记失效（下次读取不会复活），模型的反对建议也绝不会被升级为用户正式要求。31 项确定性
测试覆盖这些路径；388 / 388 全部通过。

### 模型服务自我保护（v0.5.0）

灵羽从后端名称、端口和上报元数据识别画像，再施加匹配的负载策略。推理请求和模型查询始终
放行；模型服务生命周期操作（启动 / 停止 / 重启 / 杀进程 / 改配，跨 shell、PowerShell 与
服务命令）在执行前被拒绝。这是一个有限的命令解析边界，不是 OS 沙箱——真正的保证是灵羽
没有任何会启动或停止模型服务的代码路径，因此它不会弄挂承载自己的那个模型。

灵羽的设计目标是提高给定模型已有智能的**实际利用效率**，而不是要求更大的模型：

- **更少的浪费 Token**：去重折叠逐字节相同的工具输出；活跃工作集保留近期工作、只淘汰更早且可恢复的细节；只有当确定性裁剪无法满足预算时，才调用语义摘要。
- **前缀稳定**：系统提示逐字节稳定，使模型后端可跨请求复用 KV Cache 前缀。每次请求记录前缀哈希，作为逻辑前缀稳定的观测指标（不是物理缓存命中率）。
- **有界工作**：每任务步数预算与无进展检测会停住无进展循环，而不是放任其耗尽预算。
- **确定性记忆**：召回基于关键词和结构，在 CPU 上运行，不需要嵌入模型或向量库——4B 模型可以搜索自己的历史而不占用显存。


### v0.9.0 — 四组自适应基准（qwen38-27b-vllm，12/15）

四组 × 三档（S=2 文件，M=6 文件，L=15 文件），全部走完整 AgentLoop（`--no-adaptive`，
确定性路径，不触发子任务委托）：

| 组 | 配置 | S（2 文件） | M（6 文件） | L（15 文件） |
|---|---|---|---|---|
| A | 分层关 + 注意力关 | 14054 tok, 2 请求, PASS | 15727 tok, 2 请求, PASS | 19619 tok, 2 请求, PASS |
| B | 分层开 + 注意力关 | 14630 tok, 2 请求, PASS | 16303 tok, 2 请求, PASS | 20110 tok, 2 请求, PASS |
| C | 分层关 + 注意力开 | 14054 tok, 2 请求, PASS | 15727 tok, 2 请求, PASS | 19619 tok, 2 请求, PASS |
| D | 全开 | 14630 tok, 2 请求, PASS ×3 | 16303 tok, 2 请求, PASS ×3 | 20110 tok, 2 请求, PASS ×3 |

D 组相对 A 组 Token 开销：**2–4%**（12/06 基线为 7–14%）。D 组每档跑 3 次，
18 次全部通过，0 失败、0 子任务、0 压缩。TTFT：97–258 ms（热），首请求 468–1620 ms（冷）。

### v0.9.0 — B-E 基准（qwen3.5:9b Ollama，12/15）

基线（分层关）vs 自适应（分层 auto），S（2 文件）和 L（8 文件），各 3 次：

| 运行 | 配置 | 档位 | 平均 Token | 平均请求 | 中位墙钟 | 中位缓存 | 成功 |
|---|---|---|---|---|---|---|---|
| AS | 基线 | S（2） | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | 基线 | L（8） | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | 自适应 | S（2） | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | 自适应 | L（8） | 251019 | 9 | 21399 ms | 234711 | 3/3 |

自适应模式 Token 开销约 **4%**（ES vs AS：29935 vs 28792；EL vs AL：251019 vs 242435），
来自分层开销。墙钟时间在基线与自适应之间差异 <2%。冷启动后 TTFT：112–215 ms（S）、
118–276 ms（L）。缓存 Token 占 prompt 的 85–93%。12 次全部通过，0 失败、0 压缩、0 子任务。


## 扩展接口（v0.6.0）

v0.6.0 定义了**通用工具扩展接口**。程序员可以把自定义工具注册为独立的 ES Module 文件——
不改核心、不重新构建、无插件框架。

### 模块契约

每个扩展是扩展目录（默认 `~/.feather/data/extensions/`，可用 `FEATHER_EXTENSIONS_DIR` 覆盖）
下的一个 `.mjs` 文件：

```javascript
export default {
  name: 'my_tool',           // 唯一标识（snake_case）
  description: '做什么。',     // 模型据此判断何时调用
  parameters: {              // JSON Schema 子集
    type: 'object',
    properties: {
      input: { type: 'string', description: '输入' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = 可能修改外部状态
  timeoutMs: 30000,         // 执行超时（默认 30 秒）

  async handler(args, ctx) {
    // args: 模型传入的已校验参数
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: '返回给模型的结果文本' };
  },
};
```

### 灵羽提供什么

| 关注点 | 由谁处理 |
|---|---|
| 发现 | 启动时扫描扩展目录的 `.mjs` 文件（排序、确定性） |
| 注册 | `registry.register()`——与内置工具同一链路 |
| 参数校验 | JSON Schema 子集（type / required / enum） |
| 执行 | 统一执行器：超时 / 取消 / 输出预算 |
| 结果投递 | 结构化结果 → 工具消息 → 模型下一步可见 |
| 错误隔离 | 单个模块损坏不阻断其他模块或启动 |
| 名称冲突 | 内置工具永不被覆盖（Fail-Closed） |

### 灵羽**不**提供什么

- 插件市场、依赖管理器或版本解析器
- 多用户权限或企业级访问控制
- 热重载或后台监控
- OS 级沙箱（扩展以进程自身权限运行——是你自己写的或刻意安装的受信代码）

### 开发者工作流

```bash
# 1. 把工具放进扩展目录
cp my-tool.mjs ~/.feather/data/extensions/

# 2. 重启灵羽——工具自动注册
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. 模型现在能看到并调用它
$ feather run "用 my_tool 处理 report.csv"
```

完整参考：[docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md)。
可用示例：[examples/extensions/file-info.mjs](examples/extensions/file-info.mjs)。

## Git 与联网能力（v0.6.1）

### Git 原生开发能力

灵羽通过系统 Git CLI 参与真实软件开发（不新建 Git 工具、不引入 Git SDK，所有操作走 `execute_command`）：

| 能力 | 方式 |
|---|---|
| 仓库 | `git init`、`git clone`、`git status`、`git log`、`git diff`、`git show` |
| 分支 | `git branch`、`git checkout`、合并、冲突识别与解决 |
| 修改 | `git add`、`git commit` |
| 同步 | `git fetch`、`git pull`、`git push` |
| 远程 | `git remote -v`、`git remote add/set-url/remove` |
| 标签 | `git tag`、`git tag -d` |

平台无关：支持任何符合 Git 协议的远程仓库（GitHub、GitLab、Gitea、Bitbucket、自建）。认证复用系统 Git Credential Manager 或 SSH Agent——灵羽不存储、不显示 Token。

工作区保护由 Git 自身保障：未提交修改阻止 checkout、未跟踪文件不自动清理、强制推送/reset 需要用户明确授权。

### 轻量 HTTP 访问

新增内置 `http_get` 工具，让模型直接获取已知 URL 的文本或 JSON 内容（Node.js 内置模块，零依赖）：

- **方法**：GET、HEAD
- **响应**：文本或 JSON（自动格式化），最大 1 MB（截断标记）
- **超时**：1 s – 120 s（默认 30 s）
- **重定向**：手动跟随，最多 5 次，每次检查安全边界
- **安全**：阻止云元数据地址、阻止非 http/https 重定向、URL 凭据脱敏
- **只读**：无 POST/PUT/DELETE、不执行脚本、不下载二进制

### 代理配置

`http_get` 工具支持三种代理类型，通过 `config/feather.json` 或 `FEATHER_PROXY` 环境变量配置：

```jsonc
// config/feather.json
{
  "proxy": "socks5://127.0.0.1:7890",
  // 或: "http://127.0.0.1:1080"
  // 或: "https://proxy.corp.com:3128"
  // 或: "socks5://user:pass@127.0.0.1:7890"
}
```

| 代理类型 | 适用场景 |
|---|---|
| `http://host:port` | HTTP 正向代理（HTTPS 目标走 CONNECT 隧道） |
| `https://host:port` | TLS 代理 |
| `socks5://host:port` | SOCKS5 代理（无认证或用户名密码） |

**模型调用不走代理。** 模型始终直连本地 `baseURL`（如 `http://127.0.0.1:11434/v1`）。只有 `http_get` 工具和 Git 命令读取代理配置。这是设计意图：模型本地运行，GitHub、API 文档或其他远程资源可通过代理访问。

### Git 代理集成

Git 命令（clone、fetch、pull、push）与 `http_get` 共享同一套代理配置。
配置代理时，灵羽向 Git 子进程注入标准 `http_proxy` / `HTTPS_PROXY` 环境变量。
SOCKS5 代理注入 `socks5h://host:port`（Git/libcurl 支持 `socks5h` 协议，代理端 DNS 解析）。

不修改用户全局 Git 配置、Credential Manager 或 SSH Agent。
只有 Git 命令接收代理注入 — 模型调用和其他命令不受影响。

| 代理类型 | Git 注入 |
|---|---|
| `http://host:port` | `http_proxy` + `HTTPS_PROXY` = 代理 URL |
| `https://host:port` | `http_proxy` + `HTTPS_PROXY` = 代理 URL |
| `socks5://host:port` | `http_proxy` + `HTTPS_PROXY` = `socks5h://host:port` |

> **注意**：`GIT_HTTP_PROXY` / `GIT_HTTPS_PROXY` **不被** Git 2.55 识别（实测验证）。
> 灵羽使用标准的 `http_proxy` / `HTTPS_PROXY` 变量。

### 删除命令拦截与 Git 覆盖操作保护（v0.6.2）

灵羽在执行**前**拦截常见文件删除和 Git 覆盖命令，引导模型使用安全的
`delete_file` 工具（移入回收站，可恢复）：

| 命令 | 处理 |
|---|---|
| `rm` / `rmdir` / `del` / `rd` / `Remove-Item`（工作区路径） | 拦截 → 使用 `delete_file` |
| `git clean -f` / `-fd` / `-x` | 拦截 → 逐文件使用 `delete_file` |
| `git rm`（删除工作区文件） | 拦截 → 使用 `delete_file` |
| `git reset --hard` | 拦截 — 会丢弃未提交修改 |
| `git restore <file>` | 拦截 — 覆盖工作区文件 |
| `git checkout -- <file>` | 拦截 — 覆盖工作区文件 |
| `git switch -f` / `git checkout -f` | 拦截 — 强制切换丢弃修改 |
| `git clean -n`（只读预览） | 允许 |
| `git rm --cached`（仅索引） | 允许（文件保留） |
| `git restore --staged`（仅索引） | 允许（文件保留） |
| `git checkout <branch>`（普通分支切换） | 允许 — Git 自行保护未提交修改 |

带空格和引号的路径（`rm -rf "my project"`）、工作区内绝对路径、相对路径
（`./temp`）都能正确识别。这是**字符串层最小拦截，不是 OS 沙箱** —
脚本内直接调用 `fs.unlink()` 不受此保护。系统级删除（盘根、系统目录）
已由策略引擎拦截。

## 项目回收站（v0.6.2）

灵羽**从不永久删除文件**。所有删除操作都是**移动到项目根目录的
`.feather-trash/`**：

- **安全删除**：`delete_file` 工具将文件/目录移入回收站，记录完整元数据
  （原始路径、删除时间、文件列表、大小）。
- **恢复**：`restore_file` 将文件恢复到原始位置。原始位置已被占用时
  拒绝恢复（不覆盖）。
- **浏览**：`list_trash` 按时间倒序显示所有已删除项。
- **Git 安全**：`.feather-trash/` 自动通过 `.git/info/exclude` 排除出
  Git 版本管理（本地排除，不提交，不影响其他开发者）。
- **不自动清理**：灵羽不清空回收站、不按时间删除、不因空间不足清理。
  文件何时永久消失，由用户决定。

回收站保留原始目录结构和文件元数据。每次删除生成唯一操作 ID，
同名文件不会互相覆盖。移动失败时保留源文件，不覆盖已有文件，
不跟随符号链接，防止路径穿越。

### 可靠性增强（v0.7.0）

- **跨卷移动容错**：跨磁盘（EXDEV）降级时，复制 → 校验 → 删除源 拆分为
  三个独立阶段。即使删除源失败，回收站副本不受影响——两份都保留。
- **恢复校验**：跨卷恢复时，复制完成后先校验文件大小，不一致则删除
  不完整目标、保留回收站文件。绝不在未校验的情况下删除回收站副本。
- **元数据写入保护**：`metadata.json` 写入失败不再抛出未捕获异常。
  文件已安全移入回收站，用户收到提示即可。
- **18 项故障注入测试**：覆盖 EXDEV 全场景、完整生命周期闭环、
  Windows Junction/符号链接、Git exclude 兼容性。

### 安全边界

灵羽的文件保护是有界设计：

- **已实现**：内置回收站工具、删除命令执行前拦截、Git 覆盖操作保护、
  回收站数据完整性（不覆盖/符号链接安全/路径穿越防护/失败保留源/
  跨卷容错/恢复校验/元数据保护）。
- **限制**：拦截是字符串层，脚本内删除（`fs.unlink()`、`shutil.rmtree()`、
  `os.remove()`）不受保护 — 那需要 OS 级权限隔离，灵羽不建设。
- **不宣称**：完整安全隔离、绝对不可删除、"文件永不丢失"。最终防线是
  工作空间路径守卫（`runtime/paths.mjs`，Fail-Closed）。

## 路线图

- **v0.9.0** — 重大版本：双 Agent 协作（开发者 + 审核员）、AI 高手竞争与仲裁、自由模型角色分配、GUI 全国际化（10 语言）、模型配置中心、文件预览（SVG/HTML/PNG/TXT/JSON + 源码切换）、自适应负载控制、动态执行预算、项目记忆、1004 项自动化测试。
- **v0.8.2** — 原生文档创作底座正式发布：Word（创建/图片/表格/章节）、Excel（创建/多工作表/公式/条件格式/**真可编辑的原生图表**——柱形/折线/饼图）、PowerPoint（创建/布局/图片/基础视觉设计）、Markdown、HTML、多来源文档综合、现有 Word 文档修改、文档读取与附件处理、GUI/CLI/子任务统一工具入口。667/669 自动化测试，真实 Microsoft Excel 16 验证通过（5/5 场景、无修复弹窗）。
- **v0.8.0** — 文档生成强化：Markdown→Word/Excel/PPT 的 H1 标题保留、Excel 原生图表引用正确工作表名、多源合并保留各来源 H1、Word 文档修改（modify_word_doc）、77/77 文档测试、MS Office COM 验证通过。
- **v0.7.0** — 数据安全保护升级：回收站可靠性增强（EXDEV 容错 + 恢复校验 +
  元数据保护 + 18 项故障注入测试）、Git 代理真实可用性验收（GitHub 六阶段全通过）。
- **v0.6.2** — 项目回收站（安全删除 + 恢复）、Git 代理（标准环境变量）、删除命令拦截 + Git 覆盖操作保护。
- **v0.6.1** — Git 原生开发、`http_get` 工具、代理支持（HTTP/HTTPS/SOCKS5）。
- **v0.6.0** — 扩展接口：通用工具扩展接口、开发者文档、参考示例。
- Office 文档编辑作为第一个社区扩展案例（不进核心）。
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
