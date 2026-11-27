#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
LLAMA_SERVER="${LLAMA_SERVER:-$HOME/llama.cpp/build/bin/llama-server}"
MODEL_PATH="${WORKER_MODEL_PATH:-$ROOT/models/small/Ministral-3-8B-Instruct-2512-Q4_K_M.gguf}"
test -f "$MODEL_PATH"
LORA_ARGS=()
SAMPLING_ARGS=()
if [[ "$MODEL_PATH" == */Qwen3-8B-* ]]; then SAMPLING_ARGS=(--top-p 0.8 --top-k 20 --min-p 0); fi
if [[ -n "${WORKER_LORA_FILES:-}" ]]; then
  IFS=',' read -r -a ADAPTERS <<< "$WORKER_LORA_FILES"
  SCALED=()
  for adapter in "${ADAPTERS[@]}"; do
    test -f "$adapter"
    SCALED+=("${adapter}:0")
  done
  # One comma-separated list: repeating --lora-scaled is deprecated and keeps only the last value.
  LORA_ARGS+=(--lora-scaled "$(IFS=','; echo "${SCALED[*]}")" --lora-init-without-apply)
fi
# Prompt reuse stays inside the slot (-cram 0): the host-RAM prompt cache matches tokens only,
# so it could restore KV computed under another LoRA selection.
# QWEN_V100_SAFE_RUN=1: 起動を v100-safe-run（任意のラッパー、既定は使わない）経由にする。
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
CPU_SET="${QWEN_CPU_SET:-}" # CPU 固定は任意（例: 0-3）
PIN=(); if [[ -n "$CPU_SET" ]] && command -v taskset >/dev/null 2>&1 && taskset -c "$CPU_SET" true >/dev/null 2>&1; then PIN=(taskset -c "$CPU_SET"); fi
SAFE_RUN=()
if [[ "${QWEN_V100_SAFE_RUN:-0}" != 0 ]]; then SAFE_RUN=(/usr/local/bin/v100-safe-run); fi
exec "${PIN[@]}" "${SAFE_RUN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --host 127.0.0.1 --port 8083 --alias worker8 \
  -ngl 99 -c "${WORKER_CONTEXT:-16384}" --parallel 1 --flash-attn "${WORKER_FLASH_ATTN:-on}" --cache-ram "${WORKER_CACHE_RAM:-0}" --jinja --reasoning off --metrics "${SAMPLING_ARGS[@]}" "${LORA_ARGS[@]}"
