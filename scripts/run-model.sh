#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/gpu-env.sh"
qwen_configure_gpu_runtime planner
MODEL_PATH="${MODEL_PATH:-$HOME/models/Qwen3.8-27B-Q4_K_M.gguf}"
qwen_require_llama_server
if [[ "${QWEN_DRY_RUN:-0}" != "1" ]]; then test -f "$MODEL_PATH"; fi
if test -f "$ROOT/model-context.txt"; then
  read -r MODEL_CONTEXT < "$ROOT/model-context.txt"
fi
MODEL_CONTEXT="${MODEL_CONTEXT:-8192}"
[[ "$MODEL_CONTEXT" =~ ^[0-9]+$ ]] && (( MODEL_CONTEXT >= 2048 && MODEL_CONTEXT <= 32768 ))
# Optional multimodal vision projector
MMPROJ_PATH="${MMPROJ_PATH:-$HOME/models/Qwen3.8-27B-mmproj.gguf}"
USE_MMPROJ_OFFLOAD="${USE_MMPROJ_OFFLOAD:-1}" # 0: CPU (safe on VRAM), 1: GPU
MMPROJ_ARGS=()
if test -f "$MMPROJ_PATH"; then
  MMPROJ_ARGS+=(--mmproj "$MMPROJ_PATH")
  if [[ "$USE_MMPROJ_OFFLOAD" != "1" || "$QWEN_RESOLVED_BACKEND" == "cpu" ]]; then
    MMPROJ_ARGS+=(--no-mmproj-offload)
  fi
fi
# Optional extra llama-server arguments (e.g. speculative decoding), split on spaces; unset keeps the old command.
read -r -a EXTRA_ARGS <<< "${PLANNER_EXTRA_ARGS:-}"
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
qwen_exec_or_dry_run "${QWEN_PIN[@]}" "${QWEN_SAFE_RUN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --host 127.0.0.1 --port "${MODEL_PORT:-8081}" \
  --alias qwen27 "${QWEN_LLAMA_DEVICE_ARGS[@]}" -ngl "${MODEL_GPU_LAYERS:-$QWEN_RESOLVED_NGL}" -c "$MODEL_CONTEXT" \
  -ctk "${MODEL_CACHE_TYPE_K:-q8_0}" -ctv "${MODEL_CACHE_TYPE_V:-q8_0}" -ub 512 --parallel 1 \
  --cache-ram "${MODEL_CACHE_RAM:-1024}" \
  --flash-attn "${MODEL_FLASH_ATTN:-$QWEN_RESOLVED_FLASH_ATTN}" --jinja --reasoning off --metrics "${MMPROJ_ARGS[@]}" "${EXTRA_ARGS[@]}"
