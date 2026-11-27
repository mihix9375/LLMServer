#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/gpu-env.sh"
qwen_configure_gpu_runtime worker
MODEL_PATH="${WORKER_MODEL_PATH:-$ROOT/models/small/Ministral-3-8B-Instruct-2512-Q4_K_M.gguf}"
qwen_require_llama_server
if [[ "${QWEN_DRY_RUN:-0}" != "1" ]]; then test -f "$MODEL_PATH"; fi
LORA_ARGS=()
SAMPLING_ARGS=()
if [[ "$MODEL_PATH" == */Qwen3-8B-* ]]; then SAMPLING_ARGS=(--top-p 0.8 --top-k 20 --min-p 0); fi
if [[ -n "${WORKER_LORA_FILES:-}" ]]; then
  IFS=',' read -r -a ADAPTERS <<< "$WORKER_LORA_FILES"
  SCALED=()
  for adapter in "${ADAPTERS[@]}"; do
    if [[ "${QWEN_DRY_RUN:-0}" != "1" ]]; then test -f "$adapter"; fi
    SCALED+=("${adapter}:0")
  done
  # One comma-separated list: repeating --lora-scaled is deprecated and keeps only the last value.
  LORA_ARGS+=(--lora-scaled "$(IFS=','; echo "${SCALED[*]}")" --lora-init-without-apply)
fi
# Prompt reuse stays inside the slot (-cram 0): the host-RAM prompt cache matches tokens only,
# so it could restore KV computed under another LoRA selection.
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
qwen_exec_or_dry_run "${QWEN_PIN[@]}" "${QWEN_SAFE_RUN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --host 127.0.0.1 --port 8083 --alias worker8 \
  "${QWEN_LLAMA_DEVICE_ARGS[@]}" -ngl "${WORKER_GPU_LAYERS:-$QWEN_RESOLVED_NGL}" -c "${WORKER_CONTEXT:-16384}" --parallel 1 \
  --flash-attn "${WORKER_FLASH_ATTN:-$QWEN_RESOLVED_FLASH_ATTN}" --cache-ram "${WORKER_CACHE_RAM:-0}" --jinja --reasoning off --metrics "${SAMPLING_ARGS[@]}" "${LORA_ARGS[@]}"
