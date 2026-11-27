#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
LLAMA_SERVER="${LLAMA_SERVER:-$HOME/llama.cpp/build/bin/llama-server}"
MODEL_PATH="$ROOT/models/small/LFM2.5-1.2B-JP-202606-Q8_0.gguf"
test -f "$MODEL_PATH"
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
CPU_SET="${QWEN_CPU_SET:-}" # CPU 固定は任意（例: 0-3）
PIN=(); if [[ -n "$CPU_SET" ]] && command -v taskset >/dev/null 2>&1 && taskset -c "$CPU_SET" true >/dev/null 2>&1; then PIN=(taskset -c "$CPU_SET"); fi
exec "${PIN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --host 127.0.0.1 --port 8082 --alias classifier1 \
  --device none -ngl 0 -c 8192 --parallel 1 --threads 4 --threads-batch 4 \
  --jinja --reasoning off --metrics
