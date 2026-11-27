#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/gpu-env.sh"
qwen_configure_gpu_runtime ocr
OCR_DIR="${OCR_MODEL_DIR:-$HOME/ocr-models/glm-ocr}"
MODEL_PATH="${OCR_MODEL_PATH:-$OCR_DIR/GLM-OCR-Q8_0.gguf}"
MMPROJ_PATH="${OCR_MMPROJ_PATH:-$OCR_DIR/mmproj-GLM-OCR-Q8_0.gguf}"
qwen_require_llama_server
if [[ "${QWEN_DRY_RUN:-0}" != "1" ]]; then test -f "$MODEL_PATH" && test -f "$MMPROJ_PATH"; fi
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-2}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-2}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
qwen_exec_or_dry_run "${QWEN_PIN[@]}" "${QWEN_SAFE_RUN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --mmproj "$MMPROJ_PATH" \
  --host "${OCR_HOST:-127.0.0.1}" --port "${OCR_PORT:-8084}" --alias "${OCR_ALIAS:-glm-ocr}" \
  "${QWEN_LLAMA_DEVICE_ARGS[@]}" -ngl "${OCR_GPU_LAYERS:-$QWEN_RESOLVED_NGL}" -c "${OCR_CONTEXT:-4096}" --parallel "${OCR_PARALLEL:-1}" \
  --cache-ram "${OCR_CACHE_RAM:-0}" \
  --flash-attn "${OCR_FLASH_ATTN:-$QWEN_RESOLVED_FLASH_ATTN}" --jinja --temp 0 --metrics
