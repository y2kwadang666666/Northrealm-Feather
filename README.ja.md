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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.3.0--dev%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

### 軽量で依存関係がなく、高速に起動するポータブル Agent Harness です。

</div>

## スクリーンショット

| 新しいチャット | 会話 |
|---|---|
| ![新しいチャット](docs/screenshots/en/01-new-chat.png) | ![会話](docs/screenshots/en/02-conversation.png) |

| 設定 | モデル切り替え |
|---|---|
| ![設定](docs/screenshots/en/03-settings.png) | ![モデル切り替え](docs/screenshots/en/04-model-menu.png) |

---

## Feather を選ぶ理由

- **約 250 毫秒で起動。** 依存関係のインストールもビルドも不要——フォルダーをダブルクリックするだけ。
- **家庭用 GPU で動作。** 6–8 GB VRAM、量子化モデル、小さな作業コンテキスト向けに設計。
- **依存関係ゼロ。** 内蔵 Node.js ランタイムと素の JavaScript のみ、フレームワークやデータベースは不要。
- **セッションをまたぐ記憶。** 日付付きの履歴とプロジェクトノートはディスクに保存され、コンテキストサイズに依存しません。
- **どのモデルでも動作。** OpenAI 互換エンドポイントならローカルでもクラウドでも利用可能、ベンダーロックインなし。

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

霊羽の設計目標は、より大きなモデルを要求するのではなく、与えられたモデルが既に持っている知能の**実際の利用率**を上げることです：

- **無駄なトークンの削減**：重複排除はバイト単位で同一のツール出力を折りたたみ、作業セットは最近の作業を保持し、古くかつ復旧可能な細部のみを淘汰します。決定論的なトリムが予算を満たせない場合にのみ意味的サマリーを呼び出します。
- **プレフィックスの安定性**：システムプロンプトはバイト単位で安定しており、モデルバックエンドがリクエスト間で KV キャッシュのプレフィックスを再利用できます。各リクエストでプレフィックスハッシュを記録し、これを論理的プレフィックス安定性の指標として扱います（物理キャッシュヒット率ではありません）。
- **有界な作業**：タスクあたりのステップ予算と進捗停止検出器は、生産性のないループを上限まで走らせるのではなく、そこで停止させます。

環境ごとの具体的な数値は使用モデルとハードウェアに依存します。本プロジェクトは内部監査資料に計測ベースラインを記録しています。

## ロードマップ

- 持続的なコンテキスト圧力下での意味的圧縮のチューニング。
- デスクトップ UI（現在は CLI のみ）。
- 長時間連続稼働とリーク検出ハーネス。
- 同一条件での比較ベンチマーク。

## 貢献

Issue と Pull Request を歓迎します。コードベースは意図的に小さく保たれています。コアの軽量さと依存ゼロを維持する貢献を優先します。モジュール境界と変更プロセスは [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) を参照してください。

## ライセンス

**Apache License 2.0。詳細は [LICENSE](LICENSE) を参照。**

同梱の Node.js ランタイムは MIT ライセンスの下にあるサードパーティソフトウェアです。リリースパッケージ内の `licenses/THIRD-PARTY-NOTICES.md` を参照してください。

---

<div align="center">

**Let your ideas take flight.**

</div>
