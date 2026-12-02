#!/bin/sh
# run-native.sh — coordinator-run Quest native four-actor arm (1 or 4). NATIVE SECOND.
# Usage: run-native.sh 1|4 [--cpu-preflight]
# Overlay dir holds ONLY quest-direct.mjs (applier output) + hook; every other
# dependency stays pinned to the sealed candidate via HERE=sealed in the
# overlay server. Batch runs the STOCK sealed run-batch.py run_arm (imported by
# run-native-batch.py) with a hardware-local output root and the original
# sealed browser-own.mjs adapter, directProfiling=true, locked query keys,
# seconds=32, task-local diag aa71-wall-four-actor-*, actors=1|4.
# ADB reverse ownership + GO_GPU gate + server lifecycle mirror the proven
# harness trap pattern; device launch is coordinator-owned.
set -eu
HW=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$#" -ge 1 ] || { echo "usage: $0 1|4 [--cpu-preflight]" >&2; exit 2; }
ACTORS=$1; shift
case "$ACTORS" in 1|4) ;; *) echo "actors must be 1 or 4" >&2; exit 2 ;; esac

PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
NAT=$PRIV/native
[ -f "$NAT/quest-direct.mjs.4" ] || {
  echo "private lane missing; running stage.sh" >&2
  sh "$HW/stage.sh" >&2
}
case "$ACTORS" in
  1) ln -sf quest-direct.mjs.1 "$NAT/quest-direct.mjs" ;;
  4) ln -sf quest-direct.mjs.4 "$NAT/quest-direct.mjs" ;;
esac
node --check "$NAT/quest-direct-server.mjs"
[ "$(realpath "$NAT/quest-direct.mjs")" = "$(realpath "$NAT/quest-direct.mjs.$ACTORS")" ] \
  || { echo "arm selection failed" >&2; exit 1; }

if [ "${1:-}" = "--cpu-preflight" ]; then
  PORT=${Q71_PORT:-55017}
  node "$NAT/quest-direct-server.mjs" --port "$PORT" > "$HW/native-preflight.stdout.log" 2> "$HW/native-preflight.stderr.log" &
  SRV=$!
  trap 'kill "$SRV" 2>/dev/null || true' EXIT INT TERM
  ok=0
  for _ in $(seq 1 100); do
    if curl -sf -o /dev/null "http://127.0.0.1:$PORT/health" 2>/dev/null; then ok=1; break; fi
    kill -0 "$SRV" 2>/dev/null || { echo "overlay server exited:" >&2; sed -n '1,20p' "$HW/native-preflight.stderr.log" >&2 || true; exit 1; }
    sleep 0.15
  done
  [ "$ok" = 1 ] || { echo "overlay server deadline" >&2; exit 1; }
  echo "--- /health ---"; curl -sf "http://127.0.0.1:$PORT/health"; echo
  echo "--- page actors gate ---"; curl -sf "http://127.0.0.1:$PORT/quest-direct.mjs" | grep -c "actorCount === 4"
  echo "--- hook route ---"; curl -sfo /dev/null -w "%{http_code} %{size_download}\n" "http://127.0.0.1:$PORT/four-actor-clone-hook.mjs"
  kill "$SRV" 2>/dev/null || true
  wait "$SRV" 2>/dev/null || true
  trap - EXIT INT TERM
  rm -f "$HW/native-preflight.stdout.log" "$HW/native-preflight.stderr.log"
  echo "NATIVE_CPU_PREFLIGHT_OK actors=$ACTORS"
  exit 0
fi

OUT=$HW/runs/native/actors-$ACTORS/run-$(date +%s)-$$
mkdir -p "$OUT"
echo "page=http://127.0.0.1:60612/quest-direct.html actors=$ACTORS out=$OUT"

[ -f "$NAT/GO_GPU" ] && { echo "GO_GPU present: repeated arm refused" >&2; exit 3; }
ROUTE=$(adb reverse --list | awk 'NF>=2 && $(NF-1)=="tcp:60612"{print $NF}')
case "$ROUTE" in ""|"tcp:55015") ;; *) echo "Quest origin owned by another trial: $ROUTE" >&2; exit 3 ;; esac

MARKER="hardware-native-a${ACTORS}-$$"
printf '%s %s\n' "$MARKER" "$(date +%s)" > "$NAT/GO_GPU"
node "$NAT/quest-direct-server.mjs" --port "${Q71_PORT:-55017}" > "$OUT/server.stdout.log" 2> "$OUT/server.stderr.log" &
SERVER_PID=$!
BOUND=""
PROX=""
cleanup() {
  if [ -n "$BOUND" ]; then
    if adb reverse --list 2>/dev/null | grep -q "tcp:60612 tcp:55017"; then
      if [ -n "$ROUTE" ]; then adb reverse tcp:60612 "$ROUTE" >/dev/null 2>&1 || true
      else adb reverse --remove tcp:60612 >/dev/null 2>&1 || true; fi
    fi
  fi
  if [ -n "$PROX" ]; then
    adb shell am broadcast -a com.oculus.vrpowermanager.automation_disable > "$OUT/proximity-restored.log" 2>&1 || true
  fi
  kill "$SERVER_PID" >/dev/null 2>&1 || true
  wait "$SERVER_PID" >/dev/null 2>&1 || true
  if [ -f "$NAT/GO_GPU" ] && grep -q "^$MARKER " "$NAT/GO_GPU" 2>/dev/null; then rm -f "$NAT/GO_GPU"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
for _ in $(seq 1 200); do
  if curl -sf -o /dev/null "http://127.0.0.1:${Q71_PORT:-55017}/health" 2>/dev/null; then break; fi
  kill -0 "$SERVER_PID" 2>/dev/null || { echo "overlay server exited" >&2; sed -n '1,20p' "$OUT/server.stderr.log" >&2 || true; exit 1; }
  sleep 0.15
done
curl -sf -o /dev/null "http://127.0.0.1:${Q71_PORT:-55017}/health" || { echo "overlay server deadline" >&2; exit 1; }
adb reverse tcp:60612 "tcp:${Q71_PORT:-55017}" >/dev/null || { echo "reverse bind failed" >&2; exit 1; }
BOUND=1
PROX=1
adb shell am broadcast -a com.oculus.vrpowermanager.prox_close > "$OUT/proximity-enabled.log"
adb shell input keyevent KEYCODE_WAKEUP >/dev/null
python3 "$HW/run-native-batch.py" "$ACTORS" "$OUT"
