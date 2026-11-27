#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
LLAMA_SERVER="${LLAMA_SERVER:-$HOME/llama.cpp/build/bin/llama-server}"
OCR_DIR="${OCR_MODEL_DIR:-$HOME/ocr-models/glm-ocr}"
MODEL_PATH="${OCR_MODEL_PATH:-$OCR_DIR/GLM-OCR-Q8_0.gguf}"
MMPROJ_PATH="${OCR_MMPROJ_PATH:-$OCR_DIR/mmproj-GLM-OCR-Q8_0.gguf}"
test -f "$MODEL_PATH"
test -f "$MMPROJ_PATH"
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-2}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-2}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
CPU_SET="${QWEN_CPU_SET:-}" # CPU 固定は任意（例: 0-3）
PIN=(); if [[ -n "$CPU_SET" ]] && command -v taskset >/dev/null 2>&1 && taskset -c "$CPU_SET" true >/dev/null 2>&1; then PIN=(taskset -c "$CPU_SET"); fi
SAFE_RUN=()
if [[ "${QWEN_V100_SAFE_RUN:-0}" != 0 ]]; then SAFE_RUN=(/usr/local/bin/v100-safe-run); fi
exec "${PIN[@]}" "${SAFE_RUN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --mmproj "$MMPROJ_PATH" \
  --host "${OCR_HOST:-127.0.0.1}" --port "${OCR_PORT:-8084}" --alias "${OCR_ALIAS:-glm-ocr}" \
  -ngl 99 -c "${OCR_CONTEXT:-4096}" --parallel "${OCR_PARALLEL:-1}" \
  --cache-ram "${OCR_CACHE_RAM:-0}" \
  --flash-attn "${OCR_FLASH_ATTN:-on}" --jinja --temp 0 --metrics
