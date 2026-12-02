#!/bin/sh
# run-source-profile.sh — instrument-only Mac source-timing first measurement.
# Writes ONLY under source-profile/instrument/ (+ per-job TMPDIR overlays).
# Serial headset use; restores via run-ward-ladder.py stock cleanup; releases
# the GO_GPU gate per rung. One startup retry per arm.
# Usage: sh run-source-profile.sh [actors1-timed actors4-timed actors4-stock]
set -eu
INSTR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$INSTR/../.." && pwd)
HW=$FOUR_ACTOR/hardware
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
SEALED_CAMPAIGN=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127

PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-srcprof-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

ARMS="${*:-actors1-timed actors4-timed actors4-stock}"
echo "instrument=$INSTR job_tmp=$JOB_TMP arms=$ARMS"

sh "$HW/stage.sh"
[ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }

# Timed overlay copies (private, per-job).
mkdir -p "$JOB_TMP/timed"
cp "$LIVE/ward-encoded.mjs" "$JOB_TMP/timed/ward-encoded.mjs.stock"
cp "$LIVE/ward-encoded-driver.js" "$JOB_TMP/timed/ward-encoded-driver.js.stock"
node "$INSTR/apply-timing-overlay.mjs" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/timed/ward-encoded-driver.js"
node "$INSTR/apply-timing-overlay.mjs" --mjs-in "$LIVE/ward-encoded.mjs" --mjs-out "$JOB_TMP/timed/ward-encoded.mjs"
node --check "$JOB_TMP/timed/ward-encoded-driver.js"
node --check "$JOB_TMP/timed/ward-encoded.mjs"
grep -q "SRC_T" "$JOB_TMP/timed/ward-encoded-driver.js"
grep -q "srcRecs" "$JOB_TMP/timed/ward-encoded.mjs"
echo "overlay-ok timed_driver=$(shasum -a 256 "$JOB_TMP/timed/ward-encoded-driver.js" | cut -c1-16)"

run_arm() {
  label=$1; actors=$2; mjsdir=$3
  case "$actors" in 1) ln -sf ward.mjs.1 "$MAC/ward/ward.mjs" ;;
    4) ln -sf ward.mjs.4 "$MAC/ward/ward.mjs" ;; *) echo "bad actors" >&2; exit 2 ;; esac
  node --check "$MAC/ward/ward-server.mjs"
  [ "$(realpath "$MAC/ward/ward.mjs")" = "$(realpath "$MAC/ward/ward.mjs.$actors")" ] || { echo "arm selection failed" >&2; exit 1; }
  OUT=$INSTR/runs/$label
  mkdir -p "$INSTR/runs" "$INSTR/logs"
  rm -rf "$OUT"
  mkdir -p "$OUT"
  attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label actors=$actors attempt=$attempt mjsdir=$mjsdir ==="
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
    ) > "$INSTR/logs/$label.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
    echo "arm $label attempt $attempt rc=$rc (log $INSTR/logs/$label.attempt$attempt.log)"
    # Retry only on harness startup failure with no useful data yet.
    if [ "$rc" -eq 0 ]; then break; fi
    if [ "$attempt" -ge 2 ]; then echo "arm $label failed after retry" >&2; return "$rc"; fi
    sleep 5
  done
}

for arm in $ARMS; do
  case "$arm" in
    actors1-timed) run_arm "$arm" 1 "$JOB_TMP/timed" ;;
    actors4-timed) run_arm "$arm" 4 "$JOB_TMP/timed" ;;
    actors4-stock) run_arm "$arm" 4 "$LIVE" ;;
    *) echo "unknown arm $arm" >&2; exit 2 ;;
  esac
done

python3 "$INSTR/analyze-timing.py" $ARMS
echo "done arms=$ARMS"
