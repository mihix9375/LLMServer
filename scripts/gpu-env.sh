#!/usr/bin/env bash
# Common GPU backend detection and runner helpers (CUDA-free & portable).

qwen_root_dir() {
  if [[ -n "${QWEN_ROOT:-}" ]]; then echo "$QWEN_ROOT"; return; fi
  if [[ -n "${ROOT:-}" ]]; then echo "$ROOT"; return; fi
  cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd
}

qwen_load_gpu_env() {
  local root env_file line key val
  root="$(qwen_root_dir)"
  env_file="${QWEN_GPU_ENV_FILE:-$root/models/gpu.env}"
  [[ -f "$env_file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
    key="${line%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    val="${line#*=}"
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    if [[ "$val" =~ ^\".*\"$ || "$val" =~ ^\'.*\'$ ]]; then val="${val:1:${#val}-2}"; fi
    if [[ -z "${!key+x}" ]]; then export "$key=$val"; fi
  done < "$env_file"
}

qwen_normalize_backend() {
  local raw="${1:-auto}"
  raw="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  case "$raw" in
    ""|auto) echo "auto" ;;
    vk|vulkan) echo "vulkan" ;;
    hip|rocm) echo "rocm" ;;
    oneapi|xpu|sycl) echo "sycl" ;;
    opencl) echo "opencl" ;;
    metal) echo "metal" ;;
    cuda) echo "cuda" ;;
    cpu|none) echo "cpu" ;;
    *) echo "auto" ;;
  esac
}

qwen_detect_gpu_backend() {
  local req root
  req="$(qwen_normalize_backend "${QWEN_GPU_BACKEND:-auto}")"
  if [[ "$req" != "auto" ]]; then echo "$req"; return 0; fi
  root="$(qwen_root_dir)"
  if [[ -x "$root/runtime/llama-vulkan/bin/llama-server" ]] || [[ -x "$HOME/llama.cpp/build-vulkan/bin/llama-server" ]]; then
    echo "vulkan"; return 0
  fi
  if command -v vulkaninfo >/dev/null 2>&1 && vulkaninfo --summary 2>/dev/null | grep -Eq 'PHYSICAL_DEVICE_TYPE_(DISCRETE|INTEGRATED|VIRTUAL)_GPU'; then
    echo "vulkan"; return 0
  fi
  if [[ -e /dev/kfd ]] || command -v rocm-smi >/dev/null 2>&1; then
    echo "rocm"; return 0
  fi
  if command -v sycl-ls >/dev/null 2>&1; then
    echo "sycl"; return 0
  fi
  if [[ "$(uname -s 2>/dev/null || true)" == "Darwin" && "$(uname -m 2>/dev/null || true)" == "arm64" ]]; then
    echo "metal"; return 0
  fi
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
    echo "cuda"; return 0
  fi
  echo "cpu"
}

qwen_resolve_llama_server() {
  local backend="${1:-vulkan}" root spec_var cand path_bin
  root="$(qwen_root_dir)"
  if [[ -n "${LLAMA_SERVER:-}" ]]; then echo "$LLAMA_SERVER"; return 0; fi
  spec_var="LLAMA_SERVER_$(printf '%s' "$backend" | tr '[:lower:]' '[:upper:]')"
  if [[ -n "${!spec_var:-}" ]]; then echo "${!spec_var}"; return 0; fi
  for cand in \
    "$root/runtime/llama-$backend/bin/llama-server" \
    "$HOME/llama.cpp/build-$backend/bin/llama-server" \
    "$root/runtime/llama/bin/llama-server" \
    "$HOME/llama.cpp/build/bin/llama-server"; do
    if [[ -x "$cand" ]]; then echo "$cand"; return 0; fi
  done
  path_bin="$(command -v llama-server 2>/dev/null || true)"
  if [[ -n "$path_bin" ]]; then echo "$path_bin"; return 0; fi
  echo "$root/runtime/llama-$backend/bin/llama-server"
}

qwen_configure_gpu_runtime() {
  local role="${1:-llm}" cpu_set safe_bin def_fa
  qwen_load_gpu_env
  QWEN_RESOLVED_BACKEND="$(qwen_detect_gpu_backend)"
  export QWEN_RESOLVED_BACKEND
  LLAMA_SERVER="$(qwen_resolve_llama_server "$QWEN_RESOLVED_BACKEND")"
  export LLAMA_SERVER
  if [[ "$QWEN_RESOLVED_BACKEND" == "cpu" ]]; then
    QWEN_RESOLVED_NGL="0"
    def_fa="off"
  else
    QWEN_RESOLVED_NGL="${QWEN_GPU_LAYERS:-99}"
    if [[ "$QWEN_RESOLVED_BACKEND" == "cuda" || "$QWEN_RESOLVED_BACKEND" == "metal" ]]; then def_fa="on"; else def_fa="auto"; fi
  fi
  QWEN_RESOLVED_FLASH_ATTN="${QWEN_FLASH_ATTN:-$def_fa}"
  export QWEN_RESOLVED_NGL QWEN_RESOLVED_FLASH_ATTN

  QWEN_LLAMA_DEVICE_ARGS=()
  if [[ -n "${QWEN_LLAMA_DEVICE:-}" ]]; then QWEN_LLAMA_DEVICE_ARGS=(--device "$QWEN_LLAMA_DEVICE"); fi

  cpu_set="${QWEN_CPU_SET:-}"
  QWEN_PIN=()
  if [[ -n "$cpu_set" ]] && command -v taskset >/dev/null 2>&1 && taskset -c "$cpu_set" true >/dev/null 2>&1; then
    QWEN_PIN=(taskset -c "$cpu_set")
  fi

  safe_bin="${QWEN_V100_SAFE_RUN_BIN:-/usr/local/bin/v100-safe-run}"
  QWEN_SAFE_RUN=()
  if [[ "$QWEN_RESOLVED_BACKEND" == "cuda" && "${QWEN_V100_SAFE_RUN:-0}" != "0" && -x "$safe_bin" ]]; then
    QWEN_SAFE_RUN=("$safe_bin")
  fi

  if [[ -n "${QWEN_VK_VISIBLE_DEVICES:-}" && -z "${GGML_VK_VISIBLE_DEVICES:-}" ]]; then export GGML_VK_VISIBLE_DEVICES="$QWEN_VK_VISIBLE_DEVICES"; fi
  if [[ -n "${QWEN_ROCM_VISIBLE_DEVICES:-}" && -z "${ROCR_VISIBLE_DEVICES:-}" ]]; then export ROCR_VISIBLE_DEVICES="$QWEN_ROCM_VISIBLE_DEVICES" HIP_VISIBLE_DEVICES="$QWEN_ROCM_VISIBLE_DEVICES"; fi
  if [[ -n "${QWEN_ONEAPI_DEVICE_SELECTOR:-}" && -z "${ONEAPI_DEVICE_SELECTOR:-}" ]]; then export ONEAPI_DEVICE_SELECTOR="$QWEN_ONEAPI_DEVICE_SELECTOR"; fi
}

qwen_require_llama_server() {
  if [[ "${QWEN_DRY_RUN:-0}" == "1" ]]; then return 0; fi
  if [[ ! -x "$LLAMA_SERVER" ]]; then
    echo "Error: llama-server not found or not executable at $LLAMA_SERVER (backend=$QWEN_RESOLVED_BACKEND). Run: bash scripts/build-llama-gpu.sh --backend $QWEN_RESOLVED_BACKEND" >&2
    exit 1
  fi
}

qwen_exec_or_dry_run() {
  if [[ "${QWEN_DRY_RUN:-0}" == "1" ]]; then
    printf 'DRY_RUN backend=%s safe_run=%s cmd=%s\n' "$QWEN_RESOLVED_BACKEND" "${QWEN_SAFE_RUN[*]:-none}" "$(printf '%q ' "$@")"
    return 0
  fi
  exec "$@"
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  set -euo pipefail
  qwen_configure_gpu_runtime "${2:-llm}"
  if [[ "${1:-}" == "--print" ]]; then
    printf 'QWEN_RESOLVED_BACKEND=%s\nLLAMA_SERVER=%s\nQWEN_RESOLVED_NGL=%s\nQWEN_RESOLVED_FLASH_ATTN=%s\nQWEN_SAFE_RUN=%s\n' \
      "$QWEN_RESOLVED_BACKEND" "$LLAMA_SERVER" "$QWEN_RESOLVED_NGL" "$QWEN_RESOLVED_FLASH_ATTN" "${QWEN_SAFE_RUN[*]:-none}"
  fi
fi
