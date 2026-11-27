#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-1}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-1}"
CPU_SET="${QWEN_CPU_SET:-}" # CPU 固定は任意（例: 0-3）
PIN=(); if [[ -n "$CPU_SET" ]] && command -v taskset >/dev/null 2>&1 && taskset -c "$CPU_SET" true >/dev/null 2>&1; then PIN=(taskset -c "$CPU_SET"); fi
if test -x "$ROOT/runtime/node/bin/node"; then
  exec "${PIN[@]}" "$ROOT/runtime/node/bin/node" src/cli.mjs "${@:-serve}"
fi
# Always use Nix; do not fall back to a system-installed Node.js.
exec "${PIN[@]}" nix shell "$ROOT#node" --command node src/cli.mjs "${@:-serve}"
