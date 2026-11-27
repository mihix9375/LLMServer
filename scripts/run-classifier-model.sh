#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/gpu-env.sh"
qwen_configure_gpu_runtime classifier
MODEL_PATH="$ROOT/models/small/LFM2.5-1.2B-JP-202606-Q8_0.gguf"
qwen_require_llama_server
if [[ "${QWEN_DRY_RUN:-0}" != "1" ]]; then test -f "$MODEL_PATH"; fi
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
qwen_exec_or_dry_run "${QWEN_PIN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --host 127.0.0.1 --port 8082 --alias classifier1 \
  --device none -ngl 0 -c 8192 --parallel 1 --threads 4 --threads-batch 4 \
  --jinja --reasoning off --metrics
