#!/usr/bin/env bash
set -euo pipefail
# Uses the existing GPU-enabled C++ binary and model; no rebuild or model download.
LLAMA_SERVER="${LLAMA_SERVER:-$HOME/llama.cpp/build/bin/llama-server}"
MODEL_PATH="${MODEL_PATH:-$HOME/models/Qwen3.8-27B-Q4_K_M.gguf}"
test -x "$LLAMA_SERVER"
test -f "$MODEL_PATH"
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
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
  if [[ "$USE_MMPROJ_OFFLOAD" != "1" ]]; then
    MMPROJ_ARGS+=(--no-mmproj-offload)
  fi
fi
# Optional extra llama-server arguments (e.g. speculative decoding), split on spaces; unset keeps the old command.
read -r -a EXTRA_ARGS <<< "${PLANNER_EXTRA_ARGS:-}"
# QWEN_V100_SAFE_RUN=1: 起動を v100-safe-run（任意のラッパー、既定は使わない）経由にする。
export LLAMA_ARG_THREADS="${LLAMA_ARG_THREADS:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
CPU_SET="${QWEN_CPU_SET:-}" # CPU 固定は任意（例: 0-3）
PIN=(); if [[ -n "$CPU_SET" ]] && command -v taskset >/dev/null 2>&1 && taskset -c "$CPU_SET" true >/dev/null 2>&1; then PIN=(taskset -c "$CPU_SET"); fi
SAFE_RUN=()
if [[ "${QWEN_V100_SAFE_RUN:-0}" != 0 ]]; then SAFE_RUN=(/usr/local/bin/v100-safe-run); fi
exec "${PIN[@]}" "${SAFE_RUN[@]}" "$LLAMA_SERVER" -m "$MODEL_PATH" --host 127.0.0.1 --port "${MODEL_PORT:-8081}" \
  --alias qwen27 -ngl 99 -c "$MODEL_CONTEXT" -ctk q8_0 -ctv q8_0 -ub 512 --parallel 1 \
  --cache-ram "${MODEL_CACHE_RAM:-1024}" \
  --flash-attn on --jinja --reasoning off --metrics "${MMPROJ_ARGS[@]}" "${EXTRA_ARGS[@]}"
