#!/bin/sh
# run-resolve-ab.sh — bounded opt-in A/B for the RESOLVE-NOAA treatment.
# Writes ONLY under source-profile/resolve/ (+ per-job TMPDIR overlays).
# No device launch here beyond what the coordinator owns; this script is
# hardware-capable but the offline worker MUST NOT run the device arms —
# use --cpu-preflight only (node --check + anchor audit, no device, no server).
# Serial headset use when the coordinator runs it; stock cleanup via
# run-ward-ladder.py; one startup retry per arm.
#
# Arms (same fixture, one change at a time):
#   actors4-aa    control:   four-actor + timed instrument, antialias:true
#   actors4-noaa  treatment: four-actor + timed instrument + RESOLVE-NOAA
#     (default canvas antialias:false; offscreen applySourceAA(4) kept)
# Both arms: 1792x1792/eye, 4x requested, 12Mbps/eye, 90Hz request, exact30
# (queue3 + rxMatch + age30 + fastSubmitIndex), depth2, full live shadows
# 2048 stride2, dense-motion, phase-offset actors, 32s dwell, off-head proof.
#
# Reuse (no duplicate app/transport): hardware/stage.sh stages the private
# mac-lane + live witness copy; instrument/apply-timing-overlay.mjs provides
# the timed driver/mjs overlays; stock launch-fault + transport + ladder run
# the arms. This script only layers the resolve ward-page overlay on top.
#
# Usage:
#   sh run-resolve-ab.sh --cpu-preflight
#   sh run-resolve-ab.sh [actors4-aa actors4-noaa]   # coordinator, owns device
set -eu
RESOLVE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$RESOLVE/../.." && pwd)
HW=$FOUR_ACTOR/hardware
INSTR=$RESOLVE/../instrument
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
SEALED_CAMPAIGN=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127

PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-resolve-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "resolve preflight: syntax + anchor audit (no device)"
  node --check "$RESOLVE/apply-resolve-overlay.mjs"
  sh -n "$RESOLVE/run-resolve-ab.sh"
  sh "$HW/stage.sh" >&2
  [ -f "$MAC/ward/ward.mjs.4" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }
  node "$RESOLVE/apply-resolve-overlay.mjs" --check --in "$MAC/ward/ward.mjs.4"
  node "$RESOLVE/apply-resolve-overlay.mjs" --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.noaa"
  cp "$JOB_TMP/ward.mjs.noaa" "$JOB_TMP/ward.mjs.noaa.check.mjs"
  node --check "$JOB_TMP/ward.mjs.noaa.check.mjs"
  grep -c "RESOLVE-NOAA-V1" "$JOB_TMP/ward.mjs.noaa"
  grep -c "antialias: false," "$JOB_TMP/ward.mjs.noaa"
  ! grep -q "antialias: true," "$JOB_TMP/ward.mjs.noaa" || { echo "leftover antialias:true" >&2; exit 1; }
  grep -q "applySourceAA(4)" "$JOB_TMP/ward.mjs.noaa" || { echo "offscreen 4x call lost" >&2; exit 1; }
  grep -q "actualSamples !== 4" "$JOB_TMP/ward.mjs.noaa" || { echo "4x fail-closed guard lost" >&2; exit 1; }
  grep -q "configureShadows(2048, 2, false)" "$JOB_TMP/ward.mjs.noaa" || { echo "shadow call lost" >&2; exit 1; }
  node "$INSTR/apply-timing-overlay.mjs" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/ward-encoded-driver.js" >/dev/null
  node --check "$JOB_TMP/ward-encoded-driver.js"
  echo "RESOLVE_CPU_PREFLIGHT_OK"
  exit 0
fi

ARMS="${*:-actors4-aa actors4-noaa}"
echo "resolve=$RESOLVE job_tmp=$JOB_TMP arms=$ARMS"

sh "$HW/stage.sh"
[ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }

# Timed overlays (private, per-job) — same instrument pattern as run-source-profile.sh.
mkdir -p "$JOB_TMP/timed"
cp "$LIVE/ward-encoded.mjs" "$JOB_TMP/timed/ward-encoded.mjs.stock"
cp "$LIVE/ward-encoded-driver.js" "$JOB_TMP/timed/ward-encoded-driver.js.stock"
node "$INSTR/apply-timing-overlay.mjs" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/timed/ward-encoded-driver.js"
node "$INSTR/apply-timing-overlay.mjs" --mjs-in "$LIVE/ward-encoded.mjs" --mjs-out "$JOB_TMP/timed/ward-encoded.mjs"
node --check "$JOB_TMP/timed/ward-encoded-driver.js"
node --check "$JOB_TMP/timed/ward-encoded.mjs"

# Resolve treatment ward page (private, per-job): four-actor base + NOAA.
node "$RESOLVE/apply-resolve-overlay.mjs" --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.noaa"
cp "$JOB_TMP/ward.mjs.noaa" "$JOB_TMP/ward.mjs.noaa.check.mjs"
node --check "$JOB_TMP/ward.mjs.noaa.check.mjs"

run_arm() {
  label=$1; mjsdir=$2; wardfile=$3
  cp "$wardfile" "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward-server.mjs"
  grep -q "fourActor" "$MAC/ward/ward.mjs" || { echo "four-actor base lost in $label" >&2; exit 1; }
  case "$label" in
    *-noaa) grep -q "RESOLVE-NOAA-V1" "$MAC/ward/ward.mjs" || { echo "treatment flag missing in $label" >&2; exit 1; } ;;
    *-aa) ! grep -q "RESOLVE-NOAA-V1" "$MAC/ward/ward.mjs" || { echo "control contaminated in $label" >&2; exit 1; } ;;
  esac
  OUT=$RESOLVE/runs/$label
  mkdir -p "$RESOLVE/runs" "$RESOLVE/logs"
  rm -rf "$OUT"
  mkdir -p "$OUT"
  attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label attempt=$attempt mjsdir=$mjsdir ward=$(basename "$wardfile") ==="
    ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
      export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
      export Q72_FAULT_GWDIR="$FOLLOWUP/ward-encoded/transport"
      export Q72_FAULT_MJSDIR="$mjsdir"
      export Q72_WARD_DIAGNOSTIC_OUTPUT="$OUT"
      export Q72_WARD_DIAGNOSTIC_PATCH="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch"
      export Q72_WARD_TRACE_DECODE=1
      export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
      export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
      export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
      unset Q72_WARD_ENCODE_DEPTH Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40
      python3 "$FOLLOWUP/ward-live/integrated/run-ward-ladder.py" \
        "$FOLLOWUP" "$MAC" --rates 90 --bitrate 12 --dwell 32 --batch-max-sec 140
    ) > "$RESOLVE/logs/$label.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
    echo "arm $label attempt $attempt rc=$rc (log $RESOLVE/logs/$label.attempt$attempt.log)"
    if [ "$rc" -eq 0 ]; then break; fi
    if [ "$attempt" -ge 2 ]; then echo "arm $label failed after retry" >&2; return "$rc"; fi
    sleep 5
  done
}

for arm in $ARMS; do
  case "$arm" in
    actors4-aa) run_arm "$arm" "$JOB_TMP/timed" "$MAC/ward/ward.mjs.4" ;;
    actors4-noaa) run_arm "$arm" "$JOB_TMP/timed" "$JOB_TMP/ward.mjs.noaa" ;;
    *) echo "unknown arm $arm" >&2; exit 2 ;;
  esac
done

echo "done arms=$ARMS"
echo "next: coordinator compares resolve/runs/actors4-aa vs actors4-noaa with instrument/analyze-timing.py patterns + compare-plan.md pixel gates before any promotion"
