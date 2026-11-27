#!/usr/bin/env bash
set -euo pipefail
DRY_RUN=0
for arg in "$@"; do [[ "$arg" == "--dry-run" ]] && DRY_RUN=1; done
TMP_DIR="${QWEN_TMP_DIR:-/tmp}"
TMP_OWNER="${QWEN_TMP_OWNER:-$(id -un)}"
MAX_AGE_MIN="${QWEN_TMP_MAX_AGE_MIN:-60}"
RSS_MAX_OCR_MB="${QWEN_RSS_MAX_OCR_MB:-2048}"
RSS_MAX_VISION_MB="${QWEN_RSS_MAX_VISION_MB:-3840}"
RSS_MAX_MODEL_MB="${QWEN_RSS_MAX_MODEL_MB:-4096}"
HEALTH_URL="${QWEN_HEALTH_URL:-http://127.0.0.1:8090/health}"
SLOTS_MODEL_URL="${QWEN_MODEL_SLOTS_URL:-http://127.0.0.1:8081/slots}"
SLOTS_OCR_URL="${QWEN_OCR_SLOTS_URL:-http://127.0.0.1:8084/slots}"

collect_active_tmp() {
  python3 - "$TMP_DIR" <<'PY'
import glob, os, sys
raw_root = sys.argv[1].rstrip('/')
prefixes = sorted({raw_root + '/', os.path.realpath(raw_root).rstrip('/') + '/'})
seen = set()
def add_path(val):
    for pfx in prefixes:
        if val and val.startswith(pfx):
            top = val[len(pfx):].split('/', 1)[0]
            if top:
                seen.add(raw_root + '/' + top)
            return
for ep in glob.glob('/proc/[0-9]*/environ'):
    try:
        raw = open(ep, 'rb').read().decode('utf-8', 'ignore')
    except Exception:
        continue
    for kv in raw.split('\0'):
        if '=' in kv:
            k, v = kv.split('=', 1)
            if k in ('MPLCONFIGDIR', 'TMPDIR', 'TMP', 'TEMP') or any(v.startswith(p) for p in prefixes):
                add_path(v)
for pid_dir in glob.glob('/proc/[0-9]*'):
    for lp in [pid_dir + '/cwd'] + glob.glob(pid_dir + '/fd/*'):
        try:
            add_path(os.readlink(lp))
        except Exception:
            pass
for item in sorted(seen):
    print(item)
PY
}

is_stack_idle() {
  python3 - "$HEALTH_URL" "$SLOTS_MODEL_URL" "$SLOTS_OCR_URL" <<'PY'
import json, sys, urllib.request
get_j = lambda u: json.loads(urllib.request.urlopen(u, timeout=3).read().decode('utf-8'))
try:
    h = get_j(sys.argv[1])
    if h.get('active') is not None or int(h.get('queued', 1)) != 0:
        sys.exit(1)
    for u in (sys.argv[2], sys.argv[3]):
        slots = get_j(u)
        if not isinstance(slots, list) or any(bool(s.get('is_processing', True)) for s in slots):
            sys.exit(1)
except Exception:
    sys.exit(1)
PY
}

service_rss_mb() {
  local pid rss_kb
  pid="$(systemctl --user show -p MainPID --value "$1" 2>/dev/null || echo 0)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && (( pid > 0 )) && [[ -r "/proc/$pid/status" ]]; then
    rss_kb="$(awk '/^VmRSS:/{print $2; exit}' "/proc/$pid/status" 2>/dev/null || echo 0)"
    echo $(( ${rss_kb:-0} / 1024 ))
  else
    echo 0
  fi
}

declare -A ACTIVE_TMP=()
if [[ -n "$TMP_DIR" && "$TMP_DIR" != "/" && -d "$TMP_DIR" ]]; then
  while IFS= read -r p; do [[ -n "$p" ]] && ACTIVE_TMP["$p"]=1; done < <(collect_active_tmp)
fi
HAS_FUSER=0; command -v fuser >/dev/null 2>&1 && HAS_FUSER=1
HAS_LSOF=0; command -v lsof >/dev/null 2>&1 && HAS_LSOF=1
REMOVED=0; SKIPPED_ACTIVE=0; FREED_KB=0
if [[ -n "$TMP_DIR" && "$TMP_DIR" != "/" && -d "$TMP_DIR" ]]; then
  while IFS= read -r -d '' entry; do
    if [[ -n "${ACTIVE_TMP[$entry]:-}" ]]; then ((SKIPPED_ACTIVE+=1)); continue; fi
    if [[ -d "$entry" ]] && [[ -n "$(find "$entry" -mmin "-$MAX_AGE_MIN" -print -quit 2>/dev/null || true)" ]]; then ((SKIPPED_ACTIVE+=1)); continue; fi
    if (( HAS_FUSER )) && fuser -s "$entry" >/dev/null 2>&1; then ((SKIPPED_ACTIVE+=1)); continue; fi
    if (( HAS_LSOF )) && lsof -- "$entry" >/dev/null 2>&1; then ((SKIPPED_ACTIVE+=1)); continue; fi
    kb="$(du -sk "$entry" 2>/dev/null | awk '{print $1}' || echo 0)"
    FREED_KB=$((FREED_KB + ${kb:-0})); ((REMOVED+=1))
    if (( DRY_RUN == 0 )); then rm -rf -- "$entry" 2>/dev/null || true; fi
  done < <(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -user "$TMP_OWNER" -mmin "+$MAX_AGE_MIN" \
    \( -name 'qwen-*' -o -name 'qwen27-test*' -o -name 'v57-*' -o -name 'v57p1-*' \
       -o -name "pytest-of-$TMP_OWNER" -o -name 'mplconfig_*' \) -print0 2>/dev/null)
fi

RSS_REPORT=(); RESTARTED=0
if [[ "${QWEN_HYGIENE_SKIP_RSS:-0}" != "1" ]] && command -v systemctl >/dev/null 2>&1; then
  for spec in "qwen-ocr-model.service:$RSS_MAX_OCR_MB" "qwen-vision-model.service:$RSS_MAX_VISION_MB" "qwen27-model.service:$RSS_MAX_MODEL_MB"; do
    svc="${spec%%:*}"; lim="${spec##*:}"; rss="$(service_rss_mb "$svc")"
    RSS_REPORT+=("${svc%.service}=${rss}/${lim}MiB")
    if (( rss > lim )); then
      if ! is_stack_idle; then echo "hygiene rss_skip svc=$svc rss=${rss}MiB limit=${lim}MiB reason=busy"; continue; fi
      if (( DRY_RUN )); then echo "hygiene dry_run_restart svc=$svc rss=${rss}MiB limit=${lim}MiB"; continue; fi
      systemctl --user restart "$svc"
      for _ in $(seq 1 30); do systemctl --user is-active -q "$svc" && break; sleep 2; done
      after="$(service_rss_mb "$svc")"; ((RESTARTED+=1))
      echo "hygiene restarted svc=$svc rss_before=${rss}MiB rss_after=${after}MiB"
    fi
  done
fi
echo "hygiene dry_run=$DRY_RUN tmp_dir=$TMP_DIR removed=$REMOVED skipped_active=$SKIPPED_ACTIVE freed_mb=$((FREED_KB / 1024)) restarted=$RESTARTED rss=\"${RSS_REPORT[*]:-skipped}\""
exit 0
