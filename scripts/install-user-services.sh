#!/usr/bin/env bash
set -euo pipefail
# systemd の user サービスを入れる。ユニットは ~/qwen27-framework に置く前提（deploy/*.service の %h/qwen27-framework）。
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if test "$ROOT" != "$HOME/qwen27-framework"; then
  echo 'Place the framework at ~/qwen27-framework before installing services.' >&2
  exit 1
fi
cd "$ROOT"
mkdir -p runtime
nix build "$ROOT#node" --out-link "$ROOT/runtime/node"
cmake -S native -B build
cmake --build build
mkdir -p "$HOME/.config/systemd/user"
for unit in qwen27-model qwen27-framework qwen-ocr-model qwen-worker-model qwen-classifier-model; do
  existing="$HOME/.config/systemd/user/$unit.service"
  if test -e "$existing" && ! cmp -s "deploy/$unit.service" "$existing"; then
    echo "Service differs: $existing; review before replacing." >&2
    exit 1
  fi
  cp "deploy/$unit.service" "$existing"
done
systemctl --user daemon-reload
systemctl --user enable --now qwen27-framework.service
"$ROOT/runtime/node/bin/node" src/cli.mjs doctor
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:8090/health