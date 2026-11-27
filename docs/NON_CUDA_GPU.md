# 非 CUDA GPU 実行ガイド（LLMServer）

`LLMServer` は、CUDA Toolkit を使わずに各種 GPU バックエンドで `llama-server` 推論と GPU 状態取得を行えます。

## 1. 対応バックエンド一覧

| バックエンド | 主な対象 GPU | `llama-server` ビルド | 備考 |
|---|---|---|---|
| `vulkan`（推奨） | AMD / Intel / NVIDIA（CUDA 不要） | `-DGGML_VULKAN=ON -DGGML_CUDA=OFF` | Linux / Windows 共通で最有力 |
| `rocm` (`hip`) | AMD Radeon / Instinct (Linux) | `-DGGML_HIP=ON -DGGML_CUDA=OFF` | `/dev/kfd` と `rocm-hip-sdk` が必要 |
| `sycl` (`xpu`) | Intel Arc / Data Center GPU | `-DGGML_SYCL=ON -DGGML_CUDA=OFF` | oneAPI + `sycl-ls` が必要 |
| `opencl` | Adreno / OpenCL 対応 GPU | `-DGGML_OPENCL=ON -DGGML_CUDA=OFF` | 環境に応じた ICD が必要 |
| `metal` | Apple Silicon (macOS arm64) | `-DGGML_METAL=ON -DGGML_CUDA=OFF` | Xcode Command Line Tools |
| `cuda` | NVIDIA CUDA GPU | `-DGGML_CUDA=ON` | 従来構成向け |
| `cpu` | GPU なしフォールバック | `-DGGML_CUDA=OFF` | `-ngl 0 --flash-attn off` |

## 2. クイックスタート（Vulkan の例）

```bash
# 1. 事前診断（ツールチェーン・Vulkan / ROCm / DRM 検出）
bash scripts/build-llama-gpu.sh --check
node src/cli.mjs gpu

# 2. CUDA 無効・Vulkan 有効で llama-server をビルド（runtime/llama-vulkan/bin/llama-server）
bash scripts/build-llama-gpu.sh --backend vulkan --jobs 4

# 3. 設定雛形をコピーして有効化（呼び出し元の環境変数が優先）
cp models/gpu.env.example models/gpu.env

# 4. 起動コマンドのドライラン確認（モデル・バイナリ無しでも確認可能）
QWEN_DRY_RUN=1 QWEN_GPU_BACKEND=vulkan bash scripts/run-model.sh
QWEN_DRY_RUN=1 QWEN_GPU_BACKEND=vulkan bash scripts/run-worker-model.sh
QWEN_DRY_RUN=1 QWEN_GPU_BACKEND=vulkan bash scripts/run-ocr-model.sh
```

## 3. 主要な環境変数と `config.local.json`

- `models/gpu.env`（`deploy/*.service` が自動読込）:
  - `QWEN_GPU_BACKEND`: `auto | vulkan | rocm | sycl | opencl | metal | cuda | cpu`
  - `LLAMA_SERVER` / `LLAMA_SERVER_VULKAN` など: 使用する `llama-server` 実行ファイル
  - `QWEN_GPU_LAYERS`: GPU オフロード層数（既定 `99`、`cpu` 時は `0`）
  - `QWEN_LLAMA_DEVICE`: `llama-server --device` へ渡す明示デバイス名（例: `Vulkan0`）
  - `QWEN_FLASH_ATTN`: `auto | on | off`（Vulkan 等では既定 `auto`、CUDA/Metal では `on`）
  - `GGML_VK_VISIBLE_DEVICES` / `ROCR_VISIBLE_DEVICES` / `ONEAPI_DEVICE_SELECTOR`: 使用 GPU 制限
- `config.local.json` の任意 `gpu` ブロック:
  ```json
  "gpu": { "backend": "vulkan", "device": "Vulkan0", "layers": 99, "flashAttn": "auto" }
  ```
- API 確認:
  - `GET /health` の `capabilities.gpu`（`cudaRequired: false`、`supportedBackends`）
  - `GET /models/perf` の `vram`（`drm-sysfs` → `rocm-smi` → `nvidia-smi` → `vulkaninfo` 順）と `gpu` 要約
