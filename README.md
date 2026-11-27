# LLMServer

ローカルで動かす LLM のための API サーバーです（Node.js 22 以上）。`llama.cpp` の `llama-server` で動くモデルを裏に置き、「計画役の大きなモデル（27B）」と「実作業役の小さなモデル（8B）」に仕事を分けて進め、結果を HTTP の API として返します。画面側は別リポジトリの **LLMClient**（Windows GUI と CLI）から使います。

```
LLMClient (GUI / CLI) ──HTTPS/HTTP──> LLMServer (src/cli.mjs serve) ──127.0.0.1──> llama-server (計画役 / 実作業役 / OCR)
```

## できること

- 作業（ジョブ）の受付・計画・実行・結果確認。ジョブの状態の取得、中断、質問への回答
- 会話の保存、作業フォルダー（workspace）での読み書き・コマンド実行
- ツールの利用（ファイル、検索、画像・OCR、PC の画面操作の中継など）
- モデルの起動・停止・状態の確認、設定の変更（API 経由）
- MCP サーバー（`mcp.mjs`）

## 構成

| 場所 | 内容 |
|---|---|
| `src/` | API サーバー本体。入口は `src/cli.mjs`（`serve` / `doctor` / `run` / `status` / `cancel`） |
| `mcp.mjs`, `src/mcp-*.mjs` | MCP サーバー |
| `native/` | 成果物の入出力を行う小さな C++ 補助（CMake、C++17） |
| `scripts/` | モデルとサーバーの起動スクリプト、OCR の補助（Python）、systemd 用の導入スクリプト |
| `deploy/` | systemd（user）ユニットの雛形 |
| `flake.nix`, `flake.lock` | Nix で Node.js を固定する場合の定義（任意） |
| `config.example.json` | サーバー設定の例 |
| `model-profiles.example.json` | 実作業役・分類器モデルの設定の例 |

## 必要な物

- Linux（systemd を使う場合）。Node.js 22 以上
- GPU 対応でビルドした `llama.cpp` の `llama-server` と、使うモデルの gguf ファイル（このリポジトリには含みません）
- `native/` をビルする場合は CMake と C++17 のコンパイラ
- OCR を使う場合のみ Python 環境（Pillow、NumPy、RapidOCR、OpenCV など。任意）

## ビルドと起動

```bash
# 1. 設定を作る
cp config.example.json config.local.json
cp model-profiles.example.json model-profiles.json   # 実作業役などを使う場合

# 2. 補助バイナリ（任意）
cmake -S native -B build && cmake --build build

# 3. 推論サーバー（計画役）。Vulkan なら CUDA なしで GPU 推論可能
bash scripts/build-llama-gpu.sh --check
bash scripts/build-llama-gpu.sh --backend vulkan --jobs 4
cp models/gpu.env.example models/gpu.env
export MODEL_PATH=$HOME/models/<計画役モデル>.gguf
bash scripts/run-model.sh            # 実作業役は scripts/run-worker-model.sh

# 4. API サーバー
node src/cli.mjs gpu                 # 非 CUDA GPU バックエンド / VRAM 診断
node src/cli.mjs doctor              # 設定と接続の確認
node src/cli.mjs serve               # 既定は 127.0.0.1:8090
curl http://127.0.0.1:8090/health
```

`npm run start` / `npm run doctor` でも同じです。常駐させる場合は `deploy/*.service` を `~/.config/systemd/user/` に置きます（`scripts/install-user-services.sh` が行います。リポジトリを `~/qwen27-framework` に置く前提です）。

## 非 CUDA GPU（Vulkan / ROCm / SYCL / Metal）

CUDA Toolkit を使わずに GPU 推論する場合は `scripts/build-llama-gpu.sh` と `models/gpu.env` を使用します。詳細は `docs/NON_CUDA_GPU.md` を参照してください。

## 設定

- `config.local.json`（`config.example.json` を写して編集。コミットしない）: モデルの URL、ポート、最大トークン、タスク数、作業方針など
- `model-profiles.json`（`model-profiles.example.json` を写す）: 実作業役・分類器モデルの URL と上限。URL は 127.0.0.1 のみ
- 環境変数: `QWEN_CONFIG`（設定ファイルの場所）、`QWEN_API_KEY` など（`apiKeyEnv` で名前を変更可）、`QWEN_OCR_PYTHON`
- 起動スクリプトの環境変数: `LLAMA_SERVER`、`MODEL_PATH`、`MMPROJ_PATH`、`QWEN_CPU_SET`（CPU の固定、任意）など
- 外のマシンから使う場合は、既定の 127.0.0.1 のままにせず、`config.local.json` の `https`（`enabled`、`host`、`port`、`cert`、`key`）と `historyAccess` を設定して HTTPS にします（`src/config.mjs` の検証を参照）。証明書と鍵はコミットしないでください。

## 使い方の最低限

```bash
node src/cli.mjs run "やりたいことを書く"   # ジョブを作って実行
node src/cli.mjs status                       # ジョブの一覧
node src/cli.mjs status <ジョブID>
node src/cli.mjs cancel <ジョブID>
```

通常は LLMClient の GUI または `node client.mjs` から API（`/jobs`、`/conversations`、`/models/*`、`/settings` など）を使います。

## ライセンス

このリポジトリの自作部分は MIT ライセンスです（`LICENSE`）。第三者の表示は `THIRD_PARTY_NOTICES/` にあります。llama.cpp やモデルなど、別に入れる物は同梱しておらず、それぞれのライセンスに従ってください。