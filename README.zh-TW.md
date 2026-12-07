<div align="center">

# 北境靈羽

### NORTHREALM FEATHER

**讓思想輕裝遠行。**

`開源` · `輕量` · `資源高效` · `本地模型優先`

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

北境靈羽是一個獨立研發、輕量、資源高效的通用 **Agent Harness**，針對本地模型與受限計算環境最佳化——有限顯存、量化權重、小 KV Cache、8K–32K 上下文視窗。同時它完全模型無關：對接任何 OpenAI 相容端點，無論是本地推論服務還是雲端 API。

靈羽自帶固定版本的 Node.js 執行時，零第三方應用相依，以單一可攜式資料夾形式運行。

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

## 效能與資源

靈羽的設計目標是提高給定模型既有智慧的**實際利用效率**，而非要求更大的模型：

- **更少的浪費 Token**：去重折疊逐位元組相同的工具輸出；活躍工作集保留近期工作、只淘汰更早且可恢復的細節；只有當確定性裁剪無法滿足預算時，才呼叫語義摘要。
- **前綴穩定**：系統提示逐位元組穩定，使模型後端可跨請求重用 KV Cache 前綴。每次請求記錄前綴哈希，作為邏輯前綴穩定的觀測指標（而非物理快取命中率）。
- **有界工作**：每任務步數預算與無進展偵測會停住無進展迴圈，而非任其耗盡預算。

具體到環境的數字取決於所用模型與硬體；專案在內部稽核資料中記錄實測基線。

## 路線圖

- 語義壓縮在持續上下文壓力下的調優。
- 桌面介面（目前為 CLI 形態）。
- 長時間連續運行與洩漏偵測。
- 同條件下的對照基準。

## 參與貢獻

歡迎提交 Issue 與 Pull Request。程式碼庫刻意保持精簡；優先接受保持核心輕量、零相依的貢獻。模組邊界與變更流程見 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)。

## 授權條款

Apache License 2.0，詳見 [LICENSE](LICENSE)。

內建 Node.js 執行時為第三方軟體，採用 MIT 授權；見發行包中的 `licenses/THIRD-PARTY-NOTICES.md`。

---

<div align="center">

**讓思想輕裝遠行。**

</div>
