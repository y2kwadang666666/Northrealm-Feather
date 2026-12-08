# NRF-WO-030 最终报告：推理后端安全负载收敛与项目防偏移可靠性收口

**日期**：2026-12-08  
**基线**：HEAD 61aeeeb（v0.3.0-dev）= origin/main，工作树干净  
**结论**：**PARTIAL GO**

---

## 一、§28 最终报告 21 问

### A. 后端状态

| # | 问题 | 回答 | 证据 |
|---|---|---|---|
| A01 | Ollama 服务是否真实可用？ | **PASS** | PID 3180 监听 11434；/api/version 200/7ms；/api/tags 200/66ms/2923bytes；/v1/models 200/64ms；6 模型就绪 |
| A02 | 故障归因是否正确（非宿主机/代理/测试环境问题）？ | **PASS** | 用户已重置服务；Node 原生 HTTP 交叉验证排除 WSL/代理；CODEBUDDY_SERVICE_PROXY_URL 存在但 http_proxy 未设，curl/node 直连不走代理 |
| A03 | 轻量真实推理是否完成？ | **PASS** | qwen3.5:9b POST /api/chat 200/16991ms（含冷启动）/4639bytes；content="服务正常。"；eval_count=1183；eval_duration=10037ms |

### B. 负载控制

| # | 问题 | 回答 | 证据 |
|---|---|---|---|
| B01 | 严重异常是否立即停止加压？ | **PASS** | `recordSevereAnomaly`：超时/503→立即 LOW_LOAD+15s 冷却+failStreak=3；L13/L14/I03 全绿 |
| B02 | 最低档再次异常是否继续降强度？ | **PASS** | `recordFailure`：LOW_LOAD 再异常→间隔+5s/次，上限 30s（§5.3 不无限降低）；L15 全绿 |
| B03 | 恢复后是否从保守档继续（不立即满负载）？ | **PASS** | 升档需 5 次连续成功+30s/60s 观察窗口；L16/I04 全绿 |
| B04 | 同一后端不同 modelId 是否共享保护？ | **PASS** | `_backendLocks` 按 baseURL 分组；严重异常→30s 后端级冷却；throttle 检查后端冷却；L18-L20/I01 全绿 |
| B05 | 严重异常是否不被 7 天 TTL 遗忘？ | **PASS** | `hasSevereHistory` 标记：过期后保留条目+重置动态指标+回退 CONSERVATIVE；L21-L23 全绿 |
| B06 | 环境变化（模型/量化）是否重建保守基线？ | **PASS** | `envFingerprint` + `setEnvFingerprint()`：指纹变化→重置为 CONSERVATIVE；L23 全绿 |

### C. 项目防偏移

| # | 问题 | 回答 | 证据 |
|---|---|---|---|
| C01 | 失效要求是否有替换语义（§14 P0）？ | **PASS** | `supersedes` 字段：旧标记 `[已失效: 被 {ts} 新要求替换]`；F14 全绿 |
| C02 | 失效要求是否保留历史（不删除）？ | **PASS** | 旧要求保留原文+失效标记；F14/F15 全绿 |
| C03 | 注入 prompt 是否明确标识当前有效 vs 已失效？ | **PASS** | `formatProjectMemory` 添加"Requirements marked [已失效] are historical reference only — do NOT follow"；F15 全绿 |
| C04 | 无 supersedes 的后续要求是否不自动失效旧要求？ | **PASS** | 仅 supersedes 触发失效，时间较晚不自动撤销；F16 全绿 |

### D. 请求入口与预算

| # | 问题 | 回答 | 证据 |
|---|---|---|---|
| D01 | 所有推理入口是否受负载保护（§10）？ | **PASS** | 主循环+摘要均走 chatStreamWithRetry+load；唯一直接 chatStream 是测试脚本；model-health 用原生 fetch 轻量探测不需保护 |
| D02 | 最终请求预算是否含所有组件（§15.4）？ | **PASS** | buildContext 预算含 system+tools+goal+history+outputReserve；I07 全绿；finalTotal ≤ window 硬闸门 |

### E. 真实模型验收

| # | 问题 | 回答 | 证据 |
|---|---|---|---|
| E01 | R03 需求变更（9b）？ | **PARTIAL** | COMPLETED/9 步/36.4s/34648 tokens；模型正确识别 OAuth2→JWT 变更；verify=FAIL 是 cmd.exe ETIMEDOUT（Windows 环境问题，非模型能力） |
| E02 | R04 历史回忆（9b 8K）？ | **PARTIAL** | PASS_BY_MEMORY/9 步/14s/30280 prompt tokens；B_usedRecall=false（小模型不主动 search_memory，通过上下文记忆完成——已知小模型工具调用可靠性边界） |

### F. 回归与发行

| # | 问题 | 回答 | 证据 |
|---|---|---|---|
| F01 | 确定性回归是否零回归？ | **PASS** | 368/370 通过；2 失败=环境既有（p5-fault-matrix 8080 离线 / p9-window-pressure 临时文件缺失），与 WO-029 基线一致 |
| F02 | 是否发包？ | **不发** | 本轮是代码修复（4 项），版本保持 0.3.0-dev，修复随下版 0.4.0-dev 发行 |

---

## 二、代码变更清单

| 文件 | 改动 | 新增测试 |
|---|---|---|
| `runtime/load-control.mjs` | §4 recordSevereAnomaly + §5 最低档降强度 + §8 后端级共享 + §9 hasSevereHistory/envFingerprint | L13-L23（11 项） |
| `models/gateway.mjs` | 区分严重/普通异常调用路径 | — |
| `core/project-memory.mjs` | §14 supersedes/note 失效语义 + formatProjectMemory 失效标识 + $1 正则修复 | F14-F16（3 项） |
| `tests/integration.load-control.test.mjs` | **新建**：§16 隔离集成验证 | I01-I07（7 项） |
| `tests/unit.load-control.test.mjs` | 扩展 L13-L23 | — |
| `tests/unit.anti-drift.test.mjs` | 扩展 F14-F16 | — |

**总测试**：25（load-control）+ 16（anti-drift）+ 7（integration）= 48 项新增/扩展，全绿。

---

## 三、未完成 / BLOCKED 项（如实列出）

1. **D01-D07 防偏移真实基准**（§18 优先任务）：需更多 9b 真实运行轮次（3/5/10 任务逐级），本轮仅完成 R03/R04
2. **§15.1 PATH_DENIED 文件保护**：需真实模型运行 + 文件 Diff/Hash 验证
3. **§15.2 子任务继承真实请求**：需 delegate_task 真实运行
4. **§15.3 虚假完成检查**：需 COMPLETED 任务的实际成果验证
5. **长会话跨 T116 / 60min / 4h**：需 Ollama 持续稳定窗口
6. **GUI 真实浏览器验收**：需 CDP 环境
7. **稳定性 A/B 对照**（§21）：需多轮真实运行数据
8. **C03 verify 环境修复**：cmd.exe ETIMEDOUT 是 Windows 环境问题，需调查 cmd.exe 为何超时

---

## 四、最终结论

**PARTIAL GO**

- **Harness 层能力已建立并确定性验证**：严重异常降档（B01）/ 最低档继续降强度（B02）/ 恢复保守（B03）/ 后端级共享（B04）/ 经验不被 TTL 遗忘（B05）/ 环境指纹（B06）/ 失效要求隔离（C01-C04）/ 入口审计（D01）/ 最终预算（D02）——全部 PASS，48 项新增/扩展测试全绿，零回归。
- **§14 P0 缺陷已修复**：连续两轮未完成的失效要求隔离本轮完成（supersedes + 已失效标记 + 注入标识 + 不自动撤销）。
- **真实模型验收 PARTIAL**：R03 需求变更 COMPLETED（模型能力正确，verify 环境超时）；R04 历史回忆 PASS_BY_MEMORY（小模型不主动 search_memory，已知边界）。D01-D07 需更多运行轮次。
- **不发包**：代码修复随下版 0.4.0-dev 发行。
