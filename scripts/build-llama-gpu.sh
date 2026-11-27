#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/gpu-env.sh"

BACKEND="vulkan"
SOURCE_DIR="$ROOT/runtime/llama.cpp-src"
BUILD_DIR=""
REPO_URL="https://github.com/ggml-org/llama.cpp.git"
GIT_REF=""
ROCM_GFX=""
JOBS="${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
DO_CHECK=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: bash scripts/build-llama-gpu.sh [options]
  --backend vulkan|rocm|sycl|opencl|metal|cuda|cpu   (default: vulkan)
  --source <dir>      llama.cpp source directory (default: runtime/llama.cpp-src)
  --build-dir <dir>   CMake build directory (default: runtime/llama-<backend>)
  --repo <url>        llama.cpp git repository URL
  --ref <git-ref>     Optional git tag/commit/branch
  --gfx <targets>     Optional AMDGPU_TARGETS for ROCm
  --jobs <n>          Build jobs (default: 4)
  --check             Check local toolchains/GPU drivers only and exit 0
  --dry-run           Print commands without modifying disk
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backend) BACKEND="$(qwen_normalize_backend "${2:-}")"; shift 2 ;;
    --source) SOURCE_DIR="${2:-}"; shift 2 ;;
    --build-dir) BUILD_DIR="${2:-}"; shift 2 ;;
    --repo) REPO_URL="${2:-}"; shift 2 ;;
    --ref) GIT_REF="${2:-}"; shift 2 ;;
    --gfx) ROCM_GFX="${2:-}"; shift 2 ;;
    --jobs) JOBS="${2:-4}"; shift 2 ;;
    --check) DO_CHECK=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

[[ "$BACKEND" == "auto" ]] && BACKEND="vulkan"
[[ -z "$BUILD_DIR" ]] && BUILD_DIR="$ROOT/runtime/llama-$BACKEND"

run_check() {
  local vk_devs="none"
  if command -v vulkaninfo >/dev/null 2>&1; then
    vk_devs="$(vulkaninfo --summary 2>/dev/null | grep -E 'deviceName|deviceType' | tr '\n' ';' | sed 's/;$/\n/' || true)"
    [[ -z "$vk_devs" ]] && vk_devs="no_physical_gpu"
  fi
  echo "=== Non-CUDA GPU Preflight Check (target=$BACKEND) ==="
  for bin in git cmake ninja g++ clang++ vulkaninfo glslc rocm-smi hipcc sycl-ls clinfo nvidia-smi; do
    printf 'tool %-10s: %s\n' "$bin" "$(command -v "$bin" 2>/dev/null || echo missing)"
  done
  printf 'vulkan devices : %s\n' "$vk_devs"
  printf 'amd kfd node   : %s\n' "$([[ -e /dev/kfd ]] && echo present || echo absent)"
  printf 'auto backend   : %s\n' "$(QWEN_GPU_BACKEND=auto qwen_detect_gpu_backend)"
  cat <<'HINTS'
--- Install hints (Vulkan recommended for AMD/Intel/NVIDIA without CUDA) ---
  Ubuntu/Debian : sudo apt install build-essential cmake ninja-build libvulkan-dev glslc vulkan-tools
  Arch Linux    : sudo pacman -S base-devel cmake ninja vulkan-headers vulkan-icd-loader shaderc vulkan-tools
  Fedora        : sudo dnf install gcc-c++ cmake ninja-build vulkan-loader-devel glslc vulkan-tools
  ROCm (AMD)    : install rocm-hip-sdk + hipcc, then --backend rocm
  macOS (Apple) : xcode-select --install && brew install cmake ninja, then --backend metal
HINTS
}

if (( DO_CHECK )); then run_check; exit 0; fi

PIN=()
CPU_SET="${QWEN_CPU_SET:-}"
if [[ -n "$CPU_SET" ]] && command -v taskset >/dev/null 2>&1 && taskset -c "$CPU_SET" true >/dev/null 2>&1; then
  PIN=(taskset -c "$CPU_SET")
fi

run_cmd() {
  if (( DRY_RUN )); then printf 'DRY_RUN: %s\n' "$(printf '%q ' "$@")"; else "$@"; fi
}

CMAKE_ARGS=(-S "$SOURCE_DIR" -B "$BUILD_DIR" -DCMAKE_BUILD_TYPE=Release -DLLAMA_CURL=OFF -DLLAMA_BUILD_TESTS=OFF -DGGML_NATIVE=OFF)
command -v ninja >/dev/null 2>&1 && CMAKE_ARGS+=(-G Ninja)
case "$BACKEND" in
  vulkan) CMAKE_ARGS+=(-DGGML_CUDA=OFF -DGGML_VULKAN=ON) ;;
  rocm)
    CMAKE_ARGS+=(-DGGML_CUDA=OFF -DGGML_HIP=ON)
    [[ -n "$ROCM_GFX" ]] && CMAKE_ARGS+=("-DAMDGPU_TARGETS=$ROCM_GFX")
    ;;
  sycl) CMAKE_ARGS+=(-DGGML_CUDA=OFF -DGGML_SYCL=ON) ;;
  opencl) CMAKE_ARGS+=(-DGGML_CUDA=OFF -DGGML_OPENCL=ON) ;;
  metal) CMAKE_ARGS+=(-DGGML_CUDA=OFF -DGGML_METAL=ON) ;;
  cuda) CMAKE_ARGS+=(-DGGML_CUDA=ON) ;;
  cpu) CMAKE_ARGS+=(-DGGML_CUDA=OFF) ;;
  *) echo "Unsupported backend: $BACKEND" >&2; exit 2 ;;
esac

if [[ ! -d "$SOURCE_DIR/.git" ]]; then
  run_cmd mkdir -p "$(dirname "$SOURCE_DIR")"
  if [[ -n "$GIT_REF" ]]; then
    run_cmd git clone --depth 1 --branch "$GIT_REF" "$REPO_URL" "$SOURCE_DIR"
  else
    run_cmd git clone --depth 1 "$REPO_URL" "$SOURCE_DIR"
  fi
fi

run_cmd "${PIN[@]}" cmake "${CMAKE_ARGS[@]}"
run_cmd "${PIN[@]}" cmake --build "$BUILD_DIR" --target llama-server llama-cli -j "$JOBS"

if (( ! DRY_RUN )) && [[ -x "$BUILD_DIR/bin/llama-server" ]]; then
  echo "Built $BUILD_DIR/bin/llama-server ($BACKEND)"
  "$BUILD_DIR/bin/llama-server" --list-devices || true
fi
