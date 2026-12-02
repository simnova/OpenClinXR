#!/bin/sh
# run-mac.sh — coordinator-run Mac flat four-actor arm (1 or 4). MAC FIRST.
# Usage: run-mac.sh 1|4 [--cpu-preflight] [run-ward-ladder.py flags...]
# Exact30: 90 Hz, 1792x1792/eye 4x, 12 Mbps/eye, queue3 + rxMatch + age30 +
# fastSubmitIndex patch chain. Sender is timeout-recovery/launch-fault.sh with
# Q72_FAULT_GWDIR=stock ward-encoded/transport and Q72_FAULT_MJSDIR=private
# live witness copy; no fault env. Device launch is coordinator-owned;
# --cpu-preflight does localhost /health + hook route only (no device).
set -eu
HW=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
case "$FOLLOWUP" in
  */live-pose-followup) ;;
  *) echo "run-mac.sh: FOLLOWUP resolve drift: $FOLLOWUP" >&2; exit 2 ;;
esac
[ "$#" -ge 1 ] || { echo "usage: $0 1|4 [--cpu-preflight] [ladder flags...]" >&2; exit 2; }
ACTORS=$1; shift
case "$ACTORS" in 1|4) ;; *) echo "actors must be 1 or 4" >&2; exit 2 ;; esac

PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
[ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || {
  echo "private lane missing; running stage.sh" >&2
  sh "$HW/stage.sh" >&2
}
case "$ACTORS" in
  1) ln -sf ward.mjs.1 "$MAC/ward/ward.mjs" ;;
  4) ln -sf ward.mjs.4 "$MAC/ward/ward.mjs" ;;
esac
node --check "$MAC/ward/ward-server.mjs"
[ "$(realpath "$MAC/ward/ward.mjs")" = "$(realpath "$MAC/ward/ward.mjs.$ACTORS")" ] \
  || { echo "arm selection failed" >&2; exit 1; }

export WARD_SEALED_CAMPAIGN=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127

if [ "${1:-}" = "--cpu-preflight" ]; then
  shift || true
  PORT=${Q72_MAC_PREFLIGHT_PORT:-55091}
  node --check "$LIVE/ward-encoded-driver.js"
  node --check "$LIVE/ward-encoded.mjs"
  grep -q "state.fourActor" "$LIVE/ward-encoded-driver.js" || { echo "witness missing" >&2; exit 1; }
  WARD_SERVER_MJS=$MAC/ward/ward-server.mjs PORT=$PORT node --input-type=module -e '
import(process.env.WARD_SERVER_MJS).then(async ({ startWardServer }) => {
const { url } = await startWardServer({ raster: "1792x1792", port: Number(process.env.PORT) });
console.log(JSON.stringify({ ward: url }));
await new Promise(() => {});
});
' &
  SRV=$!
  trap 'kill "$SRV" 2>/dev/null || true' EXIT INT TERM
  ok=0
  for _ in $(seq 1 50); do
    if curl -sf -o /dev/null "http://127.0.0.1:$PORT/health" 2>/dev/null; then ok=1; break; fi
    kill -0 "$SRV" 2>/dev/null || { echo "ward-server exited" >&2; exit 1; }
    sleep 0.1
  done
  [ "$ok" = 1 ] || { echo "ward /health deadline" >&2; exit 1; }
  echo "--- /health ---"; curl -sf "http://127.0.0.1:$PORT/health"; echo
  echo "--- hook route ---"; curl -sfo /dev/null -w "%{http_code} %{size_download}\n" "http://127.0.0.1:$PORT/four-actor-clone-hook.mjs"
  echo "--- ward.mjs fourActor anchor ---"; curl -sf "http://127.0.0.1:$PORT/ward.mjs" | grep -c "fourActor"
  kill "$SRV" 2>/dev/null || true
  trap - EXIT INT TERM
  echo "MAC_CPU_PREFLIGHT_OK actors=$ACTORS"
  exit 0
fi

OUT=$HW/runs/mac/actors-$ACTORS
mkdir -p "$OUT"
export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
export Q72_FAULT_GWDIR="$FOLLOWUP/ward-encoded/transport"
export Q72_FAULT_MJSDIR="$LIVE"
export Q72_WARD_DIAGNOSTIC_OUTPUT="$OUT"
export Q72_WARD_DIAGNOSTIC_PATCH="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch"
export Q72_WARD_TRACE_DECODE=1
export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
unset Q72_WARD_ENCODE_DEPTH Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40
echo "launch=$Q72_WARD_DIAGNOSTIC_LAUNCH gwdir=$Q72_FAULT_GWDIR mjsdir=$Q72_FAULT_MJSDIR out=$OUT"
echo "exact30: 90Hz 1792x1792 4x 12Mbps/eye queue3+rxMatch+age30+fastSubmitIndex"
# ADB reverse / prox restore owned by run-ward-ladder.py (proven commands).
exec python3 "$FOLLOWUP/ward-live/integrated/run-ward-ladder.py" \
  "$FOLLOWUP" "$MAC" --rates 90 --bitrate 12 "$@"
