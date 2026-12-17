<div align="center">

# 北境靈羽

### NORTHREALM FEATHER

**讓思想輕裝遠行。**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`開源` · `輕量` · `資源高效` · `本地模型優先`

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="下載" src="https://img.shields.io/badge/下載-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

## 為您手上的 GPU 打造的輕量本地 Agent 底座。

</div>


**北境靈羽是面向程序員的純淨本地 Agent 開發底座**——乾淨、快速、穩定，負責理解、規劃、
記憶、排程與執行。它不是功能堆疊的軟體，而是一個精簡底座，程序員透過統一的擴展介面
接入自己的工具，自主決定靈羽能做什麼。兩類使用者：

- **家庭使用者 / 玩家**：安裝即可用，指向本地模型，開箱即用。
- **程序員**：穩定、快速、最小的本地開發 Agent 底座。自己寫工具、自己接入、自己擴展，
  不碰核心程式碼。

**端到端針對低精度模型（Q4/Q5/Q8）、消費級顯示卡（6–8 GB 顯存）、小 KV Cache（4K–8K
工作上下文）優化。** 不需要機房、不需要 128K 視窗、不需要廠商鎖定。靈羽讓一台家用
桌上的 9B 量化模型在幾秒內完成真實工程任務——而不是幾分鐘。


## 截圖

| 乾淨的新對話 | 愉快的對話 |
|---|---|
| ![新對話](docs/screenshots/01-new-chat.png) | ![對話](docs/screenshots/02-conversation.png) |

| 設定中心 | 模型切換 |
|---|---|
| ![設定](docs/screenshots/03-settings.png) | ![模型切換](docs/screenshots/04-model-menu.png) |
| 巅峰 AI 对决 | 双 Agent 协作（开发者 + 审核员） |
|---|---|
| ![巅峰对决](docs/screenshots/05-champion.png) | ![双 Agent 协作](docs/screenshots/06-dual-agent.png) |

---

## 為什麼選靈羽

- **約 250 毫秒啟動。** 無需安裝依賴、無需建置——一個資料夾，雙擊即用。
- **家用顯示卡就能跑。** 針對 6–8 GB 顯存、量化模型與小工作上下文設計。
- **零依賴。** 一個內建 Node.js 執行環境加純 JavaScript，無框架、無資料庫。
- **跨工作階段記憶。** 依日期歸檔的歷史與專案筆記保存在磁碟上，與上下文大小無關。
- **相容任意模型。** 任何 OpenAI 相容端點，本機或雲端，無廠商鎖定。

- **保護你的模型服務。** 靈羽把模型後端視為絕不能弄掛的外部能力。它識別每個後端的畫像（Ollama / llama.cpp / vLLM / 雲端 / 未知）並據此調節請求強度；它拒絕啟動、停止、重新啟動、殺死或改配任何模型服務——這個決定權屬於使用者。指令策略在執行前攔截模型服務生命週期操作，而普通推理與模型查詢照常放行。
- **保護你的環境。** 負載按後端節流：Ollama 從保守檔起步，llama.cpp 跑中等檔，vLLM 走高吞吐量檔，未知後端從保守檔起步。降檔要快，升檔要慢且經觀察；每個後端的運行經驗持久化到一個小檔案，行程重新啟動後從謹慎姿態繼續，而不是忘記剛觀察到的異常。
- **不偏離你的專案目標。** 專案約束放在系統提示（永久保護層，絕不被淘汰）與磁碟上（被取代的要求標記失效而非刪除）。即使灌入一萬條歷史訊息，專案目標依然保留——約束靠架構保護，不靠模型「記住」

**為家庭消費級顯示卡而設計。** 北境靈羽是一個通用的 **Agent Harness**，目標機器不是機房，
而是你家裡那台普通桌上型電腦：**6–8 GB 顯存**、**低精度量化模型**（Q4/Q5/Q8）、
**低精度 KV Cache**、**小型 KV Cache**（真正在用的 4K–8K 上下文，而不是標稱 128K）。
一切都在這個前提下最佳化，只追求一件事：**快**。它依然完全模型無關——任何 OpenAI 相容
端點，本地或雲端都可以——但「小顯存跑本地模型」是首要設計目標，不是事後補丁。

**純淨是構造出來的。** 零應用相依、零 `npm install`、無 Web 框架、無 Electron、
無資料庫守護行程、無容器、無安裝程式、不寫登錄檔、不改 PATH。整個產品就是一個資料夾，
啟動即用：一個固定版本的內建 Node.js 執行時，加上純淨的 JavaScript 本體。包裡沒有別的
東西——沒有外掛、沒有遙測、沒有背景服務。


## 核心特性

- **獨立 Agent 核心**：完整的模型呼叫閉環——串流呼叫、工具執行、任務狀態管理，不依賴任何外部 Agent 框架。
- **模型無關**：對接任意 OpenAI 相容模型端點（本地或雲端）；本地模型是一等使用情境，而非事後補充。
- **任務分層**：將複雜工作拆成子任務，在相互隔離的上下文中執行，讓單一視窗不被無關細節占滿。子任務繼承父任務的權限、取消訊號與預算，並將結果回傳給父任務。
- **注意力控制**：每次模型請求都經過統一的上下文建構器，執行 Token 預算、保護使用者目標與約束、折疊重複的工具輸出；只有在確定性裁剪無法滿足預算時，才回退到語義摘要。
- **可靠執行**：七態任務模型、副作用安全恢復（未結算的工具呼叫絕不盲目重放）、取消時終止子行程樹、命令策略在運行前拒絕危險命令。
- **工作階段持久化**：工作階段以追加式事件日誌儲存；任務中斷後可恢復，已完成的任務成果得以保留。
- **可攜式部署**：單一資料夾，內建 Node.js 執行時。無安裝程式、無套件管理器、無需管理員權限。

## 快速開始

靈羽以可攜式程式形式發行。下載發行包、解壓，然後運行 `Start-GUI.cmd`（Windows）或 `node app/cli/main.mjs`（已安裝 Node.js 22+ 時）：

```
node app/cli/main.mjs doctor                       # 報告執行時、設定與可用模型
node app/cli/main.mjs run "讀一下 src 目錄，告訴我這個專案是幹什麼的"
node app/cli/main.mjs run "寫一個 fizzbuzz.mjs 並執行它，確認輸出前 15 項"
node app/cli/main.mjs chat                         # 互動式工作階段
node app/cli/main.mjs resume <任務號>              # 恢復被中斷的任務
node app/cli/main.mjs log <工作階段號>             # 檢視工作階段事件日誌
```

### 設定

編輯 `config/feather.json`。可定義多個模型端點並在執行時選擇：

```jsonc
{
  "activeModel": "local",              // "models" 中目前啟用的項目
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // 任意 OpenAI 相容端點
      "modelId": "qwen3-8b",       // 模型名稱，以你的模型服務報告為準
      "contextWindow": 32768,      // Harness 目標的邏輯上下文視窗
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                    // 每任務的步數預算
  "language": "auto"                 // "zh" | "en" | "auto"
}
```

`Doctor` 會列出你設定的端點所公開的模型，便於複製精確的模型名稱。模型服務是用戶提供的外部能力：即使它離線，靈羽仍會啟動並保持可用（工作階段、設定、日誌皆可存取）。

## 架構

靈羽是一個 Node.js 22+ 單行程 ESM 程式，零第三方相依。

```
cli/main.mjs                 入口：run / resume / chat / sessions / log / doctor
  core/loop.mjs              Agent 迴圈：建構上下文 → 呼叫模型 → 執行工具 → 繼續
    core/context.mjs         上下文建構器（預算、工作集、去重、壓縮回退）
    core/budget.mjs          Token 估算與預算規劃
    core/state.mjs           任務狀態機
    models/gateway.mjs       串流模型呼叫、錯誤分類、有限重試
    tools/registry.mjs       工具執行、逾時、取消、輸出預算
    tools/fs.mjs             檔案工具（列目錄 / 讀 / 寫 / 改 / 搜尋）
    tools/terminal.mjs       命令執行（可取消、終止行程樹）
    storage/session.mjs      工作階段持久化（事件日誌 + 產物）
  core/task.mjs              任務分層（隔離上下文的子任務）
  runtime/paths.mjs          工作區路徑護欄（Fail-Closed）
  runtime/policy.mjs         命令權限策略（deny-list，執行前攔截已知危險命令）
```

完整的模組契約——狀態、資料結構、錯誤語義與上下文分層規則——見 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)。

## 記憶

靈羽把記憶放在磁碟上，只載入目前任務需要的部分，因此記憶容量不受模型上下文視窗限制。長期經歷從只追加的工作階段事件日誌依日期歸檔；專案連續性保存在三層結構中（專案概覽、模組索引、逐模組筆記）。每次執行載入相關專案記憶到系統提示，完成後寫回結果。模型可透過 `search_memory` 工具按需搜尋歷史工作階段與專案筆記。

與常見做法的區別：

- **不依賴向量庫、嵌入或額外服務。** 記憶就是已有的事件日誌加純 Markdown 歸檔，搜尋在 CPU 上確定性完成，零第三方依賴。
- **不是固定長度的摘要緩衝。** 歷史不會被壓成一段滾動摘要，而是留在依日期命名的檔案裡按需取用，舊工作不佔用上下文預算。
- **專案狀態跨工作階段保留。** 專案約定、模組結構、已記錄的需求在新工作階段中重新載入，不必每次從對話重建。
- **記憶是資料，不是指令。** 載入的記憶作為參考資料呈現，不做為行為指令；使用者的明確要求始終優先。

## 效能與資源

在本機桌面環境與消費級顯示卡上實測；延遲為本機介面端點，耗時為同一個 8K 任務在兩種設定下的結果。數據來自本儲存庫自身的執行，可重現。

### 本機介面延遲（p50 / p95，毫秒）

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### 前綴穩定性：同一個 8K 任務，兩種佈局

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

把換出清單移到請求末尾後，前綴復用率從 44.1% 升到 54.7%，任務耗時從 27.2 秒降到 20.6 秒（−24%）。16K 下同一任務的會話內復用率達到 81.9%。

### 任務吞吐量

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| 執行 | 任務數 | 總耗時 | 平均 / 任務 | p50 | p95 | 失敗 |
|---|---|---|---|---|---|---|
| 能力基準（6 類） | 12 | 88.5 秒 | 7.4 秒 | 6.6 秒 | 12.6 秒 | 0 |
| 穩定性，10 任務 | 10 | 67.6 秒 | 6.8 秒 | — | — | 0 |
| 長會話，30 任務 | 30 | 106.1 秒 | 3.5 秒 | — | — | 0 |
| 資源審計，20 任務 | 20 | — | — | — | — | 0 |
| 8 任務評估（T01–T08） | 8 | 50.0 秒 | 6.2 秒 | 6.2 秒 | 14.3 秒 | 0 |

同一會話中 30 個連續任務在 **106 秒**（平均 3.5 秒）內完成，**0 上下文溢出、0 無進展停滯、0 失敗**，整體 RSS 增量 24.7 MiB。

### 小型模型能力（qwen3.5:4b、4B）

| 情境 | 結果 |
|---|---|
| 跨會話專案恢復 | PASS |
| 跨模組工作 | PASS |
| 任務中需求變更 | PASS |
| 單任務複雜長鏈（8 步） | PASS |
| 工具失敗 → 自我修復 | PASS |
| 目標達成：無多餘修改 | PASS |

4B 量化模型完成多步驟工程工作——讀取、編輯、執行、驗證——外部服務 0。

### 記憶召回（qwen3.5:4b）

| 情境 | 結果 |
|---|---|
| 跨會話專案恢復（R01） | PASS |
| 跨模組上下文（R02） | PASS |
| 需求變更（R03） | PASS |

### 資源佔用

| 指標 | 數值 |
|---|---|
| 20 任務的 RSS 增長 | 3.2 MiB 合計（~160 KB / 任務） |
| 20 任務的 Heap 增長 | 680 KB 合計（~34 KB / 任務） |
| GC 後的空閒恢復 | 12 KB RSS、22 KB Heap |
| 30 任務會話的 RSS | 53.7 → 79.6 MiB（增量 24.7 MiB） |

### 多後端驗收（v0.5.0）

測試框架對四種本地後端逐一跑過，各透過靈羽自身的 `chatStream` 路徑（非原始 HTTP）：模型發現、畫像偵測、實際提問、工具呼叫、串流與健康檢查。四者全部 0 異常通過。

| 後端類別 | 模型類別 | 偵測畫像 | Q&A | 工具呼叫 | 健康 |
|---|---|---|---|---|---|
| Ollama（單行程） | 9B、Q4 | ollama / 保守 | 1624 ms | 1121 ms | 207 ms |
| vLLM（批次伺服器） | 27B dense | vllm / 高吞吐量 | 317 ms | 527 ms | 22 ms |
| llama.cpp（MTP） | 27B dense、PQ2_0、240K ctx、推測 | llama-cpp / 中等 | 648 ms | 607 ms | 75 ms |
| Strata（MoE） | QWEN4 35B MoE、256K ctx、8070 專家 | llama-cpp / 中等 | 1768 ms | 4559 ms | 11 ms |

Q&A 為短事實提問（「只回數字」）；工具呼叫為 `get_weather` 請求；健康為模型清單往返。MoE 後端在冷首包時最慢（專家載入 VRAM），但快取後達 111–127 tok/s；vLLM 最穩定（三次連續請求 108 / 115 / 115 ms，約 7 ms 差距）。

### 端到端代理延遲（MoE 後端、v0.5.0）

五項代表性任務，各跑兩次（R1 = 冷、R2 = 暖快取），經完整 AgentLoop（上下文建構 → 模型呼叫 → 工具執行 → 驗證）：

| 任務 | R1 總 | R2 總 | R2 TTFT | R2 tok/s | 結果 |
|---|---|---|---|---|---|
| 簡單提問 | 163 ms | 46 ms | 30 ms | 43.5 | PASS |
| 推理 | 851 ms | 57 ms | 34 ms | 35.1 | PASS |
| 程式碼生成 | 1178 ms | 161 ms | 27 ms | 111.8 | PASS |
| 工具呼叫 | 1711 ms | 241 ms | 25 ms | 112.0 | PASS |
| 長輸出（107 tok） | 2729 ms | 846 ms | 24 ms | 126.5 | PASS |

10 / 10 成功；平均總 798 ms、平均 TTFT 338 ms、總計 40.5 tok/s。暖快取的 TTFT 維持在 35 ms 以下，因此 harness 的額外開銷（串流、負載控制、工具收斂）相對於模型時間可忽略。

### 記憶不漂移（v0.5.0）

專案目標保存在淘汰層絕不觸碰的兩個地方：系統提示（永久）與磁碟上的專案儲存庫（被取代的需求標記失效而非刪除）。上下文建構器的壓力測試證實此保證：

| 歷史中的舊任務訊息數 | 建構時間 | 最終請求 | 淘汰量 | 專案目標保留 |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | 是 |
| 1,000 | 59 ms | 485 tok | 127K tok | 是 |
| 5,000 | 182 ms | 505 tok | 675K tok | 是 |
| 10,000 | 354 ms | 507 tok | 1.36M tok | 是 |

一萬條歷史訊息之後，外發請求仍約 507 token，專案約束完整——因為目標存在於保護層而非訊息歷史中，模型從不被要求「記住」目標。需求變更使磁碟上的舊條目失效（下次讀取不會回來），而模型的對案建議絕不被提升為已記錄的使用者需求。31 個確定性測試覆蓋這些路徑；388 / 388 通過。

靈羽的設計目標是提高給定模型既有智慧的**實際利用效率**，而非要求更大的模型：

- **更少的浪費 Token**：去重折疊逐位元組相同的工具輸出；活躍工作集保留近期工作、只淘汰更早且可恢復的細節；只有當確定性裁剪無法滿足預算時，才呼叫語義摘要。
- **前綴穩定**：系統提示逐位元組穩定，使模型後端可跨請求重用 KV Cache 前綴。每次請求記錄前綴哈希，作為邏輯前綴穩定的觀測指標（而非物理快取命中率）。
- **有界工作**：每任務步數預算與無進展偵測會停住無進展迴圈，而非任其耗盡預算。

## 擴展 API（v0.8.0）

v0.8.0 定義**通用工具擴展介面**。程式員可將自訂工具註冊為獨立 ES Module 檔案——無需改動核心、無需重新建置、無需外掛框架。

### 模組契約

每個擴展是放在擴展目錄（預設 `~/.feather/data/extensions/`，可用 `FEATHER_EXTENSIONS_DIR` 覆蓋）中的 `.mjs` 檔案：

```javascript
export default {
  name: 'my_tool',           // 唯一識別碼（snake_case）
  description: 'What it does.',  // 模型讀此以決定何時呼叫
  parameters: {              // JSON Schema 子集
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = 可能修改外部狀態
  timeoutMs: 30000,         // 執行逾時（預設 30 秒）

  async handler(args, ctx) {
    // args: 模型傳入的已驗證參數
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### 靈羽提供什麼

| 關注點 | 由誰處理 |
|---|---|
| 發現 | 啟動時掃描 `.mjs` 檔案（已排序、確定性） |
| 註冊 | `registry.register()` — 與內建工具同一路徑 |
| 參數驗證 | JSON Schema 子集（type / required / enum） |
| 執行 | 統一執行器：逾時 / 取消 / 輸出預算 |
| 結果交付 | 結構化結果 → 工具訊息 → 模型在下一步看見 |
| 錯誤隔離 | 一個壞掉的模組不阻塞其他模組或啟動 |
| 名稱衝突 | 內建工具絕不被覆蓋（Fail-Closed） |

### 靈羽**不提供**什麼

- 外掛市場、相依管理器或版本解析器
- 多使用者權限或企業級存取控制
- 熱重載或背景監視器
- OS 層沙箱（擴展以行程自身權限執行——是你書寫或刻意安裝的受信任程式碼）

### 開發者工作流

```bash
# 1. 把你的工具放入擴展目錄
cp my-tool.mjs ~/.feather/data/extensions/

# 2. 重新啟動靈羽 — 工具自動註冊
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. 模型現在看見它並可呼叫
$ feather run "Use my_tool to process report.csv"
```

完整參考：[docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md)。
可執行範例：[examples/extensions/file-info.mjs](examples/extensions/file-info.mjs)。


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


## 路線圖
- **v0.95.0** — 工程工作流版本。新增代码智能：符号搜索、定义与引用查询、跨文件依赖分析、静态调用图影响分析。新增精确编辑：精确文本匹配、多处修改、多文件批量编辑（带检查点恢复）。新增任务级文件快照，支持变更审阅与单文件/任务级回退（GUI 与 CLI 均可）。新增项目 AGENTS.md 发现（工作区根目录及子目录），按每条约定适用的文件范围注入。改进浏览器渲染与截图捕获，新增基础多模态工具反馈。修复会话历史侧栏标题过大问题（侧栏标题恢复为 12.5px，聊天标题保持 15.5px）。重新打开或刷新会话时恢复工具调用折叠组与分段协作报告，成功/失败计数取自结构化工具结果。1223 项自动化测试通过。
- **v0.9.0** — 重大版本：双 Agent 协作（开发者 + 审核员）、AI 高手竞争与仲裁、自由模型角色分配、GUI 全国际化（10 语言）、模型配置中心、文件预览（SVG/HTML/PNG/TXT/JSON + 源码切换）、自适应负载控制、动态执行预算、项目记忆、1004 项自动化测试。

- **v0.8.2** — 原生文件創作底層正式發布：Word（建立/圖片/表格/章節）、Excel（建立/多工作表/公式/條件格式/**可真正編輯的原生圖表**——長條形/折線/圓餅圖）、PowerPoint（建立/版面配置/圖片/基礎視覺設計）、Markdown、HTML、多來源文件綜合、現有 Word 文件修改、文件讀取與附件處理、GUI/CLI/子工作統一工具入口。667/669 自動化測試，真實 Microsoft Excel 16 驗證通過（5/5 場景、無修復對話框）。
- **v0.8.0** — 文件產生強化：Markdown→Word/Excel/PPT 的 H1 標題保留、Excel 原生圖表引用正確工作表名、多源合併保留各來源 H1、Word 文件修改（modify_word_doc）、77/77 文件測試、MS Office COM 驗證通過。
- **v0.7.0** — 資料安全保護升級：回收站可靠性增強（EXDEV 容錯 + 恢復校驗 + 元資料保護 + 18 項故障注入測試）、Git 代理真實可用性驗收。
- **v0.6.2** — 專案回收站、Git 代理、刪除命令攔截 + Git 保護。
- **v0.6.1** — Git 原生開發、`http_get` 工具、代理支援（HTTP/HTTPS/SOCKS5）。
- **v0.6.0** — 擴展 API：通用工具介面、開發者文件、參考範例。
- Office 文件編輯作為第一個社群擴展案例（不放入核心）。
- 持續上下文壓力下的語意壓縮調優。
- 更豐富的 GUI：附件、拖放圖片、每模型推理選項。
- 相同模型與硬體條件下與其他 Agent harness 的比較基準測試。
- 多 GPU 與純 CPU 後端。


## 參與貢獻

歡迎提交 Issue 與 Pull Request。程式碼庫刻意保持精簡；優先接受保持核心輕量、零相依的貢獻。模組邊界與變更流程見 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)。

## 授權條款

Apache License 2.0，詳見 [LICENSE](LICENSE)。

內建 Node.js 執行時為第三方軟體，採用 MIT 授權；見發行包中的 `licenses/THIRD-PARTY-NOTICES.md`。

---

<div align="center">

**讓思想輕裝遠行。**

</div>
