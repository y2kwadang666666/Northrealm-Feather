<div align="center">

# 北境霊羽

### NORTHREALM FEATHER

**アイデアを、軽やかに遠くへ。**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`オープンソース` · `軽量` · `リソース効率` · `ローカルモデル優先`

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="ダウンロード" src="https://img.shields.io/badge/ダウンロード-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

## 既存の GPU のために作られた、軽量ローカル Agent 基盤。

</div>


**北境霊羽は開発者のための純粋なローカル Agent 基盤です**——クリーンで、高速で、安定した
ランタイムが理解・計画・記憶・スケジューリング・実行を担当します。それは組み込み機能の
集積ではなく、プログラマーが統一拡張インターフェースを通じて独自のツールで拡張するスリムな
基盤です。二つの対象ユーザー：

- **家庭ユーザー / ローカル AI 愛好家**：インストールしてローカルモデルを指すだけ。モデル
  サービス以外の設定は不要。
- **プログラマー**：安定・高速・最小のローカル開発 Agent 基盤。自分でツールを書いて、
  自分で接続し、自分で拡張する——コアには触れない。

**低精度モデル（Q4/Q5/Q8）、コンシューマ GPU（6–8 GB VRAM）、小型 KV キャッシュ（4K–8K
作業コンテキスト）に向けてエンドツーエンド最適化。** データセンター不要、128K ウィンドウ
不要、ベンダーロックインなし。家庭用デスクトップの 9B 量子化モデルが数秒で実際のエンジニア
リング作業を完了——数分ではありません。


## スクリーンショット

| 新しいチャット | 会話 |
|---|---|
| ![新しいチャット](docs/screenshots/en/01-new-chat.png) | ![会話](docs/screenshots/en/02-conversation.png) |

| 設定 | モデル切り替え |
|---|---|
| ![設定](docs/screenshots/en/03-settings.png) | ![モデル切り替え](docs/screenshots/en/04-model-menu.png) |
| Champion mode | Dual-Agent (Developer + Reviewer) |
|---|---|
| ![Champion mode](docs/screenshots/en/05-champion.png) | ![Dual-Agent](docs/screenshots/en/06-dual-agent.png) |

---

## Feather を選ぶ理由

- **約 250 毫秒で起動。** 依存関係のインストールもビルドも不要——フォルダーをダブルクリックするだけ。
- **家庭用 GPU で動作。** 6–8 GB VRAM、量子化モデル、小さな作業コンテキスト向けに設計。
- **インストール不要。** 内蔵 Node.js ランタイムと素の JavaScript のみ、フレームワークやデータベースは不要。文書生成に使う3つのパッケージ（docx、exceljs、pptxgenjs）はリリースに同梱されます。
- **セッションをまたぐ記憶。** 日付付きの履歴とプロジェクトノートはディスクに保存され、コンテキストサイズに依存しません。
- **どのモデルでも動作。** OpenAI 互換エンドポイントならローカルでもクラウドでも利用可能、ベンダーロックインなし。

- **モデルサービスを守る。** 霊羽はモデルバックエンドを絶対に停止させてはならない外部機能として扱います。各バックエンドのプロファイル（Ollama / llama.cpp / vLLM / クラウド / 不明）を識別し、リクエスト強度を適応させます；モデルサービスの起動・停止・再起動・kill・再設定を拒否します——この決定権はユーザーにあります。
- **環境を守る。** ロードはバックエンド別に調整：Ollama は保守的、llama.cpp は中程度、vLLM は高スループット、不明なバックエンドは保守的。降格は速く、昇格は遅くかつ観察付き；バックエンド別の運用経験を小さなローカルファイルに永続化し、再起動後は慎重な姿勢で再開します。
- **プロジェクト目標から決して逸れない。** プロジェクト制約はシステムプロンプト（恒久的な保護レイヤー、絶対に除外されない）とディスク上（取代された要件は無効化され削除されない）にあります。10,000 件の履歴メッセージ後もプロジェクト目標は保持されます——制約はアーキテクチャで守られ、モデルの記憶に頼りません。

**家庭用コンシューマ GPU のために設計。** 北境霊羽はデータセンターではなく、家庭にある
普通のデスクトップ PC を対象とした汎用 **Agent Harness** です：**6–8 GB の VRAM**、
**低精度の量子化モデル**（Q4/Q5/Q8）、**低精度 KV キャッシュ**、**小型 KV キャッシュ**
（公称 128K ではなく、実際に使う 4K〜8K のコンテキスト）。すべてをこの制約の中で
一つの目標に合わせて調整します：**速さ**。モデル非依存は保たれており、ローカルでも
クラウドでも任意の OpenAI 互換エンドポイントに接続できますが、非力なハードでローカル
モデルを動かすことが主要な設計目標であり、後付けではありません。

**純粋さは設計から。** アプリ依存ゼロ、`npm install` 不要、Web フレームワークなし、
Electron なし、データベース常駐プロセスなし、コンテナなし、インストーラなし、
レジストリ書き込みなし、PATH 変更なし。製品全体が一つのフォルダで、すぐ起動します：
固定バージョンの同梱 Node.js ランタイムと、純粋な JavaScript 本体だけ。それ以外は
何も入っていません——プラグインなし、テレメトリなし、バックグラウンドサービスなし。


## 主な機能

- **独立した Agent コア**：ストリーミング呼び出し、ツール実行、タスク状態管理を備えた完全なモデル呼び出しループ。外部の Agent フレームワークに依存しません。
- **モデル非依存**：任意の OpenAI 互換モデルエンドポイント（ローカルまたはクラウド）と動作します。ローカルモデルは二次的な選択肢ではなく、第一のシナリオです。
- **タスク分割（delegate_task）**：複雑な作業を相互に分離されたコンテキストで実行するサブタスクに分解し、単一のウィンドウが無関係な細部で占有されることを防ぎます。サブタスクは親タスクの権限・キャンセルシグナル・予算を継承し、結果を親タスクへ返却します。
- **アテンション制御**：すべてのモデルリクエストは統一コンテキストビルダーを経由します。トークン予算を強制し、ユーザーの目標と制約を保護し、重複するツール出力を折りたたみ、決定論的なトリムだけでは予算を満たせない場合にのみ意味的サマリーへフォールバックします。
- **確実な実行**：7 状態のタスクモデル、副作用安全な復旧（未確定のツール呼び出しを盲目的にリプレイしない）、キャンセル時の子プロセスツリー終了、実行前に危険なコマンドを拒否するコマンドポリシー。
- **セッション永続化**：セッションは追記専用のイベントログとして保存されます。中断後のタスクは再開でき、すでに完了した作業は保持されます。
- **ポータブル展開**：単一のフォルダで同梱 Node.js ランタイム。インストーラー不要、パッケージマネージャ不要、管理者権限不要。

## クイックスタート

霊羽はポータブルプログラムとして配布されます。リリースアーカイブをダウンロードして解凍し、`Start-GUI.cmd`（Windows）または `node app/cli/main.mjs`（Node.js 22+ がインストール済みであれば）を実行します：

```
node app/cli/main.mjs doctor                       # ランタイム、設定、利用可能なモデルを報告
node app/cli/main.mjs run "src/ ディレクトリを読み取り、このプロジェクトが何をするものかを要約して"
node app/cli/main.mjs run "fizzbuzz.mjs を作成して実行し、最初の 15 件の出力を確認して"
node app/cli/main.mjs chat                         # 対話型セッション
node app/cli/main.mjs resume <タスクID>            # 中断されたタスクを再開
node app/cli/main.mjs log <セッションID>           # セッションのイベントログを確認
```

### 設定

`config/feather.json` を編集します。複数のモデルエンドポイントを定義して実行時に選択できます：

```jsonc
{
  "activeModel": "local",              // "models" の現在アクティブな項目
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // 任意の OpenAI 互換エンドポイント
      "modelId": "qwen3-8b",       // モデル名。モデルサービスが報告する値に従います
      "contextWindow": 32768,      // Harness が対象とする論理コンテキストウィンドウ
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                    // タスクあたりのステップ予算
  "language": "auto"                 // "zh" | "en" | "auto"
}
```

`Doctor` は設定済みエンドポイントが公開するモデルの一覧を表示するため、正確なモデル名をそのままコピーできます。モデルサービスはユーザーが提供する外部機能であり、オフラインであっても霊羽は起動して利用可能状態（セッション、設定、ログへのアクセス）を維持します。

## アーキテクチャ

霊羽は Node.js 22+ の単一プロセス ESM プログラムで、サードパーティの依存はゼロです。

```
cli/main.mjs                 エントリポイント：run / resume / chat / sessions / log / doctor
  core/loop.mjs              Agent ループ：コンテキスト構築 → モデル呼び出し → ツール実行 → 継続
    core/context.mjs         コンテキストビルダー（予算、作業セット、重複排除、圧縮フォールバック）
    core/budget.mjs          トークン推定と予算計画
    core/state.mjs           タスク状態マシン
    models/gateway.mjs       ストリーミングモデル呼び出し、エラー分類、有界リトライ
    tools/registry.mjs       ツール実行、タイムアウト、キャンセル、出力予算
    tools/fs.mjs             ファイルツール（一覧 / 読み取り / 書き込み / 編集 / 検索）
    tools/terminal.mjs       コマンド実行（キャンセル可能、プロセスツリー終了）
    storage/session.mjs      セッション永続化（イベントログ + 成果物）
  core/task.mjs              タスク分割（分離コンテキストのサブタスク）
  runtime/paths.mjs          ワークスペースパスガード（Fail-Closed）
  runtime/policy.mjs         コマンド許可ポリシー（deny-list、実行前ガード）
```

完全なモジュール契約——状態、データ形状、エラーセマンティクス、コンテキスト階層ルール——は [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) を参照してください。

## メモリ

Feather はメモリをディスクに保存し、現在のタスクに必要な部分だけを読み込むため、メモリ容量はモデルのコンテキストウィンドウに左右されません。長期の経験は追記専用のセッションイベントログから日付ごとにアーカイブされ、プロジェクトの継続性は三層構造（プロジェクト概要、モジュール索引、モジュール別ノート）で管理されます。実行ごとに関連するプロジェクトメモリをシステムプロンプトに読み込み、完了時に結果を書き戻します。モデルは `search_memory` ツールで過去のセッションやプロジェクトノートを必要に応じて検索できます。

一般的な方式との違い：

- **ベクターDB・埋め込み・追加サービスは不要。** メモリは既存のイベントログとプレーンな Markdown のアーカイブだけで、検索は CPU 上で決定的に行われ、サードパーティ依存がありません。
- **固定長の要約バッファではありません。** 履歴を単一の要約に圧縮せず、日付付きファイルに残して必要なときに取り出すため、古い作業がコンテキスト予算を消費しません。
- **プロジェクト状態がセッションをまたいで保持されます。** プロジェクトの約束、モジュール構成、記録された要件が新しいセッションで再読み込みされ、毎回会話から再構築する必要がありません。
- **メモリはデータであり命令ではありません。** 読み込んだメモリは参考資料として扱われ、行動指示としては扱われません。ユーザーの明示的な指示が常に優先されます。

## パフォーマンスとリソース

汎用デスクトップとコンシューマーGPUで実測。レイテンシはローカルUIエンドポイント、実行時間は同一の8Kタスクを2つの設定で比較したものです。数値は本リポジトリ自身の実行によるもので、再現可能です。

### ローカルUIレイテンシ（p50 / p95、ミリ秒）

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### プレフィックス安定性：同一の8Kタスク、2つの配置

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

退避リストをリクエスト末尾に移すと、プレフィックス再利用率为 44.1% から 54.7% に上がり、タスク時間が 27.2 秒から 20.6 秒（−24%）に短縮されました。16K では同一タスクのセッション内再利用率が 81.9% に達しました。

### タスクスループット

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| ラン | タスク数 | 総時間 | 平均 / タスク | p50 | p95 | 失敗 |
|---|---|---|---|---|---|---|
| 能力ベースライン（6 カテゴリ） | 12 | 88.5 秒 | 7.4 秒 | 6.6 秒 | 12.6 秒 | 0 |
| 安定性、10 タスク | 10 | 67.6 秒 | 6.8 秒 | — | — | 0 |
| 長時間セッション、30 タスク | 30 | 106.1 秒 | 3.5 秒 | — | — | 0 |
| リソース監査、20 タスク | 20 | — | — | — | — | 0 |
| 8 タスク評価（T01–T08） | 8 | 50.0 秒 | 6.2 秒 | 6.2 秒 | 14.3 秒 | 0 |

1 セッションで 30 タスク連続が **106 秒**（平均 3.5 秒）で完了し、**コンテキストオーバーフロー 0、無進捗停止 0、失敗 0**、全ランで RSS 増分 24.7 MiB。

### 小型モデルの能力（qwen3.5:4b、4B）

| シナリオ | 結果 |
|---|---|
| クロスセッションのプロジェクト復旧 | PASS |
| クロスモジュール作業 | PASS |
| タスク中の要件変更 | PASS |
| 単一タスクの複雑な長チェーン（8 ステップ） | PASS |
| ツール失敗 → 自己修復 | PASS |
| 目標達成：誤った編集なし | PASS |

4B 量子化モデルが、外部サービス 0 でマルチステップのエンジニアリング作業——読み取り・編集・実行・検証——を完了します。

### メモリ想起（qwen3.5:4b）

| シナリオ | 結果 |
|---|---|
| クロスセッションのプロジェクト復旧（R01） | PASS |
| クロスモジュールコンテキスト（R02） | PASS |
| 要件変更（R03） | PASS |

### リソースフットプリント

| 指標 | 値 |
|---|---|
| 20 タスクでの RSS 増加 | 3.2 MiB 合計（~160 KB / タスク） |
| 20 タスクでの Heap 増加 | 680 KB 合計（~34 KB / タスク） |
| GC 後のアイドル回復 | 12 KB RSS、22 KB Heap |
| 30 タスクセッションの RSS | 53.7 → 79.6 MiB（24.7 MiB 増分） |

### マルチバックエンド検収（v0.5.0）

ハーネスは 4 つのローカルバックエンドに対して実行され、それぞれ Feather 自身の `chatStream` 経路（生 HTTP ではなく）を通しました：モデル発見、プロファイル検出、実際の質問、ツール呼び出し、ストリーミング、ヘルスチェック。4 つすべてが異常 0 で合格しました。

| バックエンド種別 | モデル種別 | 検出プロファイル | Q&A | ツール呼び出し | ヘルス |
|---|---|---|---|---|---|
| Ollama（単一プロセス） | 9B、Q4 | ollama / 保守的 | 1624 ms | 1121 ms | 207 ms |
| vLLM（バッチサーバー） | 27B dense | vllm / 高スループット | 317 ms | 527 ms | 22 ms |
| llama.cpp（MTP） | 27B dense、PQ2_0、240K ctx、推測 | llama-cpp / 中程度 | 648 ms | 607 ms | 75 ms |
| Strata（MoE） | QWEN4 35B MoE、256K ctx、8070 エキスパート | llama-cpp / 中程度 | 1768 ms | 4559 ms | 11 ms |

Q&A は短い事実質問（「数字だけで答えよ」）、ツール呼び出しは `get_weather` リクエスト、ヘルスはモデル一覧の往復です。MoE バックエンドは初回コールドリクエストが最も遅い（エキスパートが VRAM にロードされる）が、キャッシュ後は 111–127 tok/s に達します。vLLM は最も安定（3 連続リクエストで 108 / 115 / 115 ms、~7 ms のばらつき）。

### エンドツーエンドエージェントレイテンシ（MoE バックエンド、v0.5.0）

5 つの代表的タスクをそれぞれ 2 回実行（R1 = コールド、R2 = ウォームキャッシュ）、完全な AgentLoop（コンテキスト構築 → モデル呼び出し → ツール実行 → 検証）を経由：

| タスク | R1 総時間 | R2 総時間 | R2 TTFT | R2 tok/s | 結果 |
|---|---|---|---|---|---|
| 単純な質問 | 163 ms | 46 ms | 30 ms | 43.5 | PASS |
| 推論 | 851 ms | 57 ms | 34 ms | 35.1 | PASS |
| コード生成 | 1178 ms | 161 ms | 27 ms | 111.8 | PASS |
| ツール呼び出し | 1711 ms | 241 ms | 25 ms | 112.0 | PASS |
| 長い出力（107 tok） | 2729 ms | 846 ms | 24 ms | 126.5 | PASS |

10 / 10 成功；平均総時間 798 ms、平均 TTFT 338 ms、総合 40.5 tok/s。ウォームキャッシュの TTFT は 35 ms 以下を維持し、ハーネスのオーバーヘッド（ストリーミング、ロード制御、ツール収束）はモデル時間に対して無視できるほどです。

### メモリは逸れない（v0.5.0）

プロジェクト目標は、退避レイヤーが決して触れない 2 つの場所に保管されます：システムプロンプト（恒久的）とディスク上のプロジェクト保存所（取代された要件は削除ではなく無効化される）。コンテキストビルダーのストレステストがこの保証を確認します：

| 履歴にある旧タスクのメッセージ数 | 構築時間 | 最終リクエスト | 退避量 | プロジェクト目標保持 |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | はい |
| 1,000 | 59 ms | 485 tok | 127K tok | はい |
| 5,000 | 182 ms | 505 tok | 675K tok | はい |
| 10,000 | 354 ms | 507 tok | 1.36M tok | はい |

10,000 件の履歴メッセージ後も、送信リクエストは ~507 トークンのままでプロジェクト制約はそのままです——目標はメッセージ履歴ではなく保護レイヤーに存在するため、モデルに目標を「覚えておく」ようは決して求められません。要件変更はディスク上の旧エントリを無効化し（次の読み取りで復活しない）、モデルの逆提案は記録されたユーザー要件に昇格されることはありません。31 個の決定論テストがこれらの経路をカバー；388 / 388 合格。

霊羽の設計目標は、より大きなモデルを要求するのではなく、与えられたモデルが既に持っている知能の**実際の利用率**を上げることです：

- **無駄なトークンの削減**：重複排除はバイト単位で同一のツール出力を折りたたみ、作業セットは最近の作業を保持し、古くかつ復旧可能な細部のみを淘汰します。決定論的なトリムが予算を満たせない場合にのみ意味的サマリーを呼び出します。
- **プレフィックスの安定性**：システムプロンプトはバイト単位で安定しており、モデルバックエンドがリクエスト間で KV キャッシュのプレフィックスを再利用できます。各リクエストでプレフィックスハッシュを記録し、これを論理的プレフィックス安定性の指標として扱います（物理キャッシュヒット率ではありません）。
- **有界な作業**：タスクあたりのステップ予算と進捗停止検出器は、生産性のないループを上限まで走らせるのではなく、そこで停止させます。

環境ごとの具体的な数値は使用モデルとハードウェアに依存します。本プロジェクトは内部監査資料に計測ベースラインを記録しています。


### v0.9.0 - 4-Group Adaptive Benchmark (qwen38-27b-vllm, 12/15)

Four groups x three file tiers (S=2 files, M=6 files, L=15 files), each run through
the full AgentLoop with `--no-adaptive` (deterministic path, no subtask delegation):

| Group | Config | S (2 files) | M (6 files) | L (15 files) |
|---|---|---|---|---|
| A | layering off, attention off | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| B | layering on, attention off | 14630 tok, 2 req, PASS | 16303 tok, 2 req, PASS | 20110 tok, 2 req, PASS |
| C | layering off, attention on | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| D | all on | 14630 tok, 2 req, PASS x3 | 16303 tok, 2 req, PASS x3 | 20110 tok, 2 req, PASS x3 |

D vs A token overhead: **2-4%** (was 7-14% on 12/06 baseline). D group ran 3x per tier
for stability; all 18 runs passed with 0 failures, 0 subtasks, 0 compactions.
TTFT: 97-258 ms (warm), first request 468-1620 ms (cold).

### v0.9.0 - B-E Benchmark (qwen3.5:9b Ollama, 12/15)

Baseline (layering off) vs adaptive (layering auto), S (2 files) and L (8 files), 3 runs each:

| Run | Config | Tier | Avg Token | Avg Requests | Median Wall | Median Cached | Success |
|---|---|---|---|---|---|---|---|
| AS | baseline | S (2) | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | baseline | L (8) | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | adaptive | S (2) | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | adaptive | L (8) | 251019 | 9 | 21399 ms | 234711 | 3/3 |

Adaptive mode adds **~4% tokens** (ES vs AS: 29935 vs 28792; EL vs AL: 251019 vs 242435)
for the layering overhead. Wall time is within 2% between baseline and adaptive.
TTFT after cold start: 112-215 ms (S), 118-276 ms (L). Cached tokens: 85-93% of prompt.
All 12 runs passed, 0 failures, 0 compactions, 0 subtasks.

## 拡張 API（v0.8.0）

v0.8.0 は**汎用ツール拡張インターフェース**を定義します。プログラマーはカスタムツールを独立した ES Module ファイルとして登録でき——コアの改変も再ビルドもプラグインフレームワークも不要です。

### モジュール契約

各拡張機能は拡張ディレクトリ（デフォルト `~/.feather/data/extensions/`、`FEATHER_EXTENSIONS_DIR` で上書き可能）に置かれる `.mjs` ファイルです：

```javascript
export default {
  name: 'my_tool',           // 一意な識別子（snake_case）
  description: 'What it does.',  // モデルがいつ呼び出すかを決めるためにこれを読む
  parameters: {              // JSON Schema の部分集合
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = 外部状態を変更する可能性がある
  timeoutMs: 30000,         // 実行タイムアウト（デフォルト 30 秒）

  async handler(args, ctx) {
    // args: モデルからの検証済みパラメータ
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### Feather が提供するもの

| 関心事 | 担当 |
|---|---|
| 発見 | 起動時の `.mjs` ファイル走査（ソート済み、決定論的） |
| 登録 | `registry.register()` — 内蔵ツールと同一経路 |
| パラメータ検証 | JSON Schema 部分集合（type / required / enum） |
| 実行 | 統一実行器：タイムアウト / キャンセル / 出力予算 |
| 結果配信 | 構造化結果 → ツールメッセージ → 次のステップでモデルが見る |
| エラー分離 | 壊れた 1 つのモジュールは他や起動をブロックしない |
| 名前衝突 | 内蔵ツールは決して上書きされない（Fail-Closed） |

### Feather が**提供しない**もの

- プラグインマーケットプレイス、依存マネージャー、バージョンリゾルバー
- マルチユーザー権限やエンタープライズアクセス制御
- ホットリロードやバックグラウンドウォッチャー
- OS レベルのサンドボックス（拡張はプロセス自身の権限で実行——あなたが書いたり意図的にインストールした信頼コード） |

### 開発者ワークフロー

```bash
# 1. ツールを拡張ディレクトリに配置
cp my-tool.mjs ~/.feather/data/extensions/

# 2. Feather を再起動 — ツールは自動登録される
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. モデルはそれを認識し、呼び出せる
$ feather run "Use my_tool to process report.csv"
```

完全な参照：[docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md)。
動作例：[examples/extensions/file-info.mjs](examples/extensions/file-info.mjs)。

## ロードマップ
- **v0.95.0** — エンジニアリングワークフローリリース。コードインテリジェンスを追加：シンボル検索、定義・参照の照会、ファイル横断依存関係分析、静的コールグラフ影響分析。精密編集を追加：テキストの正確な一致、複数箇所の編集、チェックポイント復元付きの複数ファイル一括編集。タスク単位のファイルスナップショットを追加：変更レビューと単一ファイル／タスク単位の復元（GUI と CLI 両対応）。ワークスペースルートおよびサブディレクトリのプロジェクト AGENTS.md 発見を追加（各規約が適用されるファイル範囲にスコープ）。ブラウザ描画とスクリーンショット撮影を改善し、基本的なマルチモーダルツールフィードバックを追加。会話履歴サイドバーのタイトルが大きすぎた問題を修正（サイドバータイトルは 12.5px に、チャットヘッダータイトルは 15.5px を維持）。会話を再オープンまたはリフレッシュしたとき、ツール呼び出しの折りたたみグループとセグメント化されたコラボレーションレポートを復元し、成功／失敗の件数は構造化ツール結果から算出。1223 件の自動化テストが合格。
- **v0.9.0** — Major release: dual-Agent collaboration (Developer + Reviewer), AI Champion competition with arbitration, free model role assignment, full GUI internationalization (10 languages), model configuration center, file preview (SVG/HTML/PNG/TXT/JSON with source toggle), adaptive load control, dynamic execution budget, project memory, 1004 automated tests.

- **v0.8.2** — ネイティブドキュメント作成基盤の正式リリース：Word（作成/画像/表/章）、Excel（作成/複数シート/数式/条件付き書式/**真に編集可能なネイティブチャート**——棒/折れ線/円）、PowerPoint（作成/レイアウト/画像/基礎ビジュアルデザイン）、Markdown、HTML、複数ソースのドキュメント統合、既存 Word の修正、ドキュメント読み取りと添付ファイル処理、GUI/CLI/サブタスク統一ツール入口。667/669 自動テスト、実 Microsoft Excel 16 で検証済み（5/5 シーン、修復ダイアログなし）。
- **v0.8.0** — ドキュメント生成強化：Markdown→Word/Excel/PPT の H1 見出し保持、Excel ネイティブチャートの正しいシート名参照、複数ソースマージ（各ソースの H1 保持）、Word ドキュメント修正（modify_word_doc）、77/77 テスト、MS Office COM 検証済み。
- **v0.7.0** — データ保護強化：ゴミ箱の信頼性向上（EXDEV 耐障害性 + 復元検証 + メタデータ保護 + 18 件の故障注入テスト）、Git プロキシ接続性検証。
- **v0.6.2** — プロジェクトゴミ箱、Git プロキシ、削除コマンドのインターセプト + Git 保護。
- **v0.6.1** — Git ネイティブ開発、`http_get` ツール、プロキシ対応（HTTP/HTTPS/SOCKS5）。
- **v0.6.0** — 拡張 API：汎用ツールインターフェース、開発者ドキュメント、参照例。
- Office ドキュメント編集を最初のコミュニティ拡張ケースとして（コアには含めない）。
- 持続的なコンテキスト圧力下でのセマンティック圧縮チューニング。
- より豊富な GUI：添付ファイル、ドラッグアンドドロップ画像、モデル別推論オプション。
- 同一モデル・同一ハードウェア条件下での他 Agent ハーネスとの比較ベンチマーク。
- マルチ GPU および CPU のみバックエンド。


## 貢献

Issue と Pull Request を歓迎します。コードベースは意図的に小さく保たれています。コアの軽量さと依存ゼロを維持する貢献を優先します。モジュール境界と変更プロセスは [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) を参照してください。

## ライセンス

**Apache License 2.0。詳細は [LICENSE](LICENSE) を参照。**

同梱の Node.js ランタイムは MIT ライセンスの下にあるサードパーティソフトウェアです。リリースパッケージ内の `licenses/THIRD-PARTY-NOTICES.md` を参照してください。

---

<div align="center">

**Let your ideas take flight.**

</div>
