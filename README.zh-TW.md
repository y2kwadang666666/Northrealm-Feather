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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.6.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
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

靈羽的設計目標是提高給定模型既有智慧的**實際利用效率**，而非要求更大的模型：

- **更少的浪費 Token**：去重折疊逐位元組相同的工具輸出；活躍工作集保留近期工作、只淘汰更早且可恢復的細節；只有當確定性裁剪無法滿足預算時，才呼叫語義摘要。
- **前綴穩定**：系統提示逐位元組穩定，使模型後端可跨請求重用 KV Cache 前綴。每次請求記錄前綴哈希，作為邏輯前綴穩定的觀測指標（而非物理快取命中率）。
- **有界工作**：每任務步數預算與無進展偵測會停住無進展迴圈，而非任其耗盡預算。


## 路線圖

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
