#!/bin/sh
# run-sender-ab.sh — run-ready physical captured-fault A/B for bounded sender protection.
# Owns ONLY this sender-overflow/ directory (+ per-job TMPDIR). No hardware/ADB/
# headed/GPU/board/git in worker CPU preflight; device arms refuse unless the
# coordinator sets Q72_SENDER_AB_ALLOW_DEVICE=1 on the headset host.
# Reuses the staged source path + exact texture-bank receiver branch of
# receiver-pace/harness/run-receiver-pace.sh via a precise small private runner
# patch (sender-runner.patch: hooks only near --dwell, timing applier, GWDIR
# switch). No wholesale duplication. Original timeout-recovery/gw-fault dir and
# Q72_FAULT_AFTER_ADMITTED / Q72_FAULT_HOLD_MS for the gateway fault; bounded
# producer envelope (apply-sender-fault.mjs) only if the gateway stall does not
# reproduce the pending overflow. Same onset (~in-run seq 1000, epoch~1) and
# hold (138ms) for both, measured the same way. Keeps 4x/shadows/raster, signed
# coverage, single pair-quality unchanged. Validates real anchors.
#
# Usage:
#   sh run-sender-ab.sh --cpu-preflight
#   Q72_SENDER_AB_ALLOW_DEVICE=1 sh run-sender-ab.sh nofault-stock|fault-gw-stock|fault-gw-overflow|fault-prod-stock|fault-prod-overflow|suite
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROFILE=$(CDPATH= cd -- "$HERE/.." && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$PROFILE/.." && pwd)
FOLLOWUP=$(CDPATH= cd -- "$FOUR_ACTOR/.." && pwd)
RECEIVER_PACE=$PROFILE/receiver-pace/harness/run-receiver-pace.sh
PATCH=$HERE/sender-runner.patch
OVERFLOW_APPLIER=$HERE/apply-sender-overflow.mjs
FAULT_APPLIER=$HERE/apply-sender-fault.mjs
PROVE_OVERFLOW=$HERE/prove-sender-overflow.mjs
PROVE_FAULT=$HERE/prove-sender-fault.mjs
SCORER=$HERE/score-sender-ab.mjs
STOCK_DRIVER=$FOLLOWUP/ward-encoded/live/ward-encoded-driver.js
TIMING_APPLIER=$PROFILE/instrument/apply-timing-overlay.mjs
GWFAULT_DIR=$FOLLOWUP/timeout-recovery/gw-fault
GWFAULT_GO=$GWFAULT_DIR/gateway.go
RUN_WARD=$FOLLOWUP/ward-live/integrated/run-ward-ladder.py
RUNS_DIR=$HERE/runs

cpu_preflight() {
  echo "sender-ab preflight: syntax + anchors + staged proofs (no device, no shared lanes)"
  node --check "$OVERFLOW_APPLIER"
  node --check "$FAULT_APPLIER"
  node --check "$PROVE_OVERFLOW"
  node --check "$PROVE_FAULT"
  node --check "$SCORER"
  sh -n "$HERE/run-sender-ab.sh"
  [ -f "$STOCK_DRIVER" ] || { echo "stock driver missing" >&2; exit 1; }
  [ -f "$TIMING_APPLIER" ] || { echo "timing applier missing" >&2; exit 1; }
  [ -f "$RECEIVER_PACE" ] || { echo "receiver runner missing" >&2; exit 1; }
  [ -f "$GWFAULT_GO" ] || { echo "gw-fault gateway missing" >&2; exit 1; }
  [ -x "$GWFAULT_DIR/launch.sh" ] || { echo "gw-fault launch.sh missing" >&2; exit 1; }
  node "$OVERFLOW_APPLIER" --check --in "$STOCK_DRIVER" >/dev/null
  node "$FAULT_APPLIER" --check --in "$STOCK_DRIVER" >/dev/null
  # gw-fault original anchors (scheduled offer + hold + witness rows).
  for a in Q72_FAULT_AFTER_ADMITTED Q72_FAULT_HOLD_MS claimFaultHold fault-offer fault-return; do
    grep -q "$a" "$GWFAULT_GO" || { echo "gw-fault anchor lost: $a" >&2; exit 1; }
  done
  echo "PREFLIGHT_OK gw-fault original anchors present"
  # 4x/shadows/raster + signed coverage + single pair-quality pins on the reused chain.
  grep -q 'YAW_CYCLE = "0,1,-1,4,-4"' "$RUN_WARD" || { echo "signed coverage drift" >&2; exit 1; }
  grep -q '^RASTER = 1' "$RUN_WARD" || { echo "raster pin drift" >&2; exit 1; }
  grep -q '^FRUSTUM = 2' "$RUN_WARD" || { echo "frustum pin drift" >&2; exit 1; }
  grep -q '"\$FOLLOWUP" "\$MAC" --rates 90 --bitrate 12 --dwell "\$dwell"' "$RECEIVER_PACE" || { echo "receiver rate/bitrate pin drift" >&2; exit 1; }
  grep -q 'actualSamples' "$STOCK_DRIVER" || { echo "4x receipt pin drift" >&2; exit 1; }
  grep -q 'Q72_RECEIVER_TEXREUSE=0' "$RECEIVER_PACE" || { echo "pair-quality default drift" >&2; exit 1; }
  grep -q 'tex-bank-early' "$RECEIVER_PACE" || { echo "texture bank branch drift" >&2; exit 1; }
  echo "PREFLIGHT_OK pins 4x/shadows/raster + signed coverage + single pair-quality"
  # Private runner patch: small (3 hunks) + applies + syntax.
  grep -c '^@@' "$PATCH" | grep -q '^3$' || { echo "runner patch hunk drift (want 3)" >&2; exit 1; }
  JOB_TMP=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/opencode}/sender-ab-pre-XXXXXX")
  trap 'rm -rf "$JOB_TMP"' EXIT INT TERM
  cp "$RECEIVER_PACE" "$JOB_TMP/run-receiver-pace.sh"
  (cd "$JOB_TMP" && patch --batch -s -p1 -i "$PATCH") || { echo "runner patch does not apply" >&2; exit 1; }
  sh -n "$JOB_TMP/run-receiver-pace.sh"
  grep -q "SENDER-AB-V1" "$JOB_TMP/run-receiver-pace.sh" || { echo "runner patch marker lost" >&2; exit 1; }
  echo "PREFLIGHT_OK runner patch small + applies + syntax"
  (cd "$PROFILE" && Q72_RECEIVER_STAGE_ONLY=1 Q72_SENDER_MODE=overflow     Q72_SENDER_FAULT=prod SENDER_OV="$HERE" bash -c 'P="$1"; shift; . "$P"'     "receiver-pace/harness/run-receiver-pace.sh" "$JOB_TMP/run-receiver-pace.sh" tex-bank-early)

  # Actual stock+timing stage: timing overlay then both appliers, both orders.
  node "$TIMING_APPLIER" --in "$STOCK_DRIVER" --out "$JOB_TMP/driver.timed.js"
  node --check "$JOB_TMP/driver.timed.js"
  node "$OVERFLOW_APPLIER" --check --in "$JOB_TMP/driver.timed.js" >/dev/null
  node "$FAULT_APPLIER" --check --in "$JOB_TMP/driver.timed.js" >/dev/null
  node "$OVERFLOW_APPLIER" --mode baseline --in "$STOCK_DRIVER" --out "$JOB_TMP/driver.base.js"
  node "$OVERFLOW_APPLIER" --mode overflow --in "$JOB_TMP/driver.timed.js" --out "$JOB_TMP/driver.timed.over.js"
  node "$FAULT_APPLIER" --mode fault --in "$JOB_TMP/driver.timed.over.js" --out "$JOB_TMP/driver.timed.both.js"
  node --check "$JOB_TMP/driver.timed.both.js"
  [ "$(grep -c "SENDER-OVERFLOW-V1" "$JOB_TMP/driver.timed.both.js")" = "6" ] || { echo "timed overflow flag drift" >&2; exit 1; }
  [ "$(grep -c "SENDER-FAULT-V1" "$JOB_TMP/driver.timed.both.js")" = "6" ] || { echo "timed fault flag drift" >&2; exit 1; }
  echo "PREFLIGHT_OK actual stock+timing stage with both overlays"
  # Staged CPU proofs (generated-code, mocked contention).
  node "$PROVE_OVERFLOW" --stock "$STOCK_DRIVER" --baseline "$JOB_TMP/driver.base.js" --overflow "$JOB_TMP/driver.timed.over.js" --timed "$JOB_TMP/driver.timed.js" --out "$JOB_TMP/proof-overflow.txt" --cap-s 0 >/dev/null
  echo "PREFLIGHT_OK prove-sender-overflow passed"
  node "$PROVE_FAULT" --stock "$STOCK_DRIVER" --timed "$JOB_TMP/driver.timed.js" --out "$JOB_TMP/proof-fault.txt" >/dev/null
  echo "PREFLIGHT_OK prove-sender-fault passed (gateway-stall-only blocks admits; joint release reproduces)"
  trap - EXIT INT TERM
  rm -rf "$JOB_TMP"
  echo "SENDER_AB_CPU_PREFLIGHT_OK"
}

guard_device() {
  if [ "${Q72_SENDER_AB_ALLOW_DEVICE:-0}" != "1" ]; then
    echo "device arms forbidden here (no hardware in this session)." >&2
    echo "coordinator command (headset host, serializes the headset):" >&2
    echo "  Q72_SENDER_AB_ALLOW_DEVICE=1 sh $HERE/run-sender-ab.sh $1" >&2
    exit 2
  fi
}

run_one() {
  # $1 = arm name; env Q72_SENDER_MODE / Q72_SENDER_FAULT (+OFF/SPAN/HOLD, AFTER/HOLD) already set by caller.
  arm=$1
  receiver=${Q72_SENDER_AB_RECEIVER:-tex-bank-early}
  case "$receiver" in
    tex-bank-early|tex-bank-control) ;;
    *) echo "receiver must be tex-bank-early|tex-bank-control (got $receiver)" >&2; exit 2 ;;
  esac
  WJOB=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/opencode}/sender-ab-run-XXXXXX")
  cp "$RECEIVER_PACE" "$WJOB/run-receiver-pace.sh"
  (cd "$WJOB" && patch --batch -s -p1 -i "$PATCH") || { echo "runner patch failed" >&2; exit 1; }
  SENDER_OV=$HERE
  export SENDER_OV Q72_SENDER_MODE Q72_SENDER_FAULT
  export Q72_SENDER_FAULT_OFF Q72_SENDER_FAULT_SPAN Q72_SENDER_FAULT_HOLD_MS
  export Q72_SENDER_FAULT_GWDIR Q72_FAULT_AFTER_ADMITTED Q72_FAULT_HOLD_MS
  export Q72_RECEIVER_ALLOW_DEVICE=1
  LOG="$RUNS_DIR/$arm-$(date -u +%Y%m%dT%H%M%SZ)-$$.log"
  mkdir -p "$RUNS_DIR"
  echo "=== sender-ab arm=$arm sender=$Q72_SENDER_MODE fault=$Q72_SENDER_FAULT receiver=$receiver log=$LOG ==="
  # Source the private patched copy with $0 pinned to the sibling runner path
  # (HARNESS derives the sibling tree; evidence lands in the sibling harness
  # runs dir, then the paired narrow outputs are copied here for scoring).
  (cd "$PROFILE" && bash -c 'P="$1"; shift; . "$P"' "receiver-pace/harness/run-receiver-pace.sh" "$WJOB/run-receiver-pace.sh" "$receiver") >"$LOG" 2>&1 && rc=0 || rc=$?
  echo "arm $arm runner rc=$rc (log $LOG)"
  rm -rf "$WJOB"
  [ "$rc" = "0" ] || { echo "arm $arm runner failed; see $LOG" >&2; exit 1; }
  # Resolve only the evidence directory printed by THIS owned runner.
  evidence=$(sed -n 's/^done arm=[^ ]* evidence=//p' "$LOG")
  [ -n "$evidence" ] && [ -d "$evidence/runs" ] ||
    { echo "arm $arm: no owned receiver evidence" >&2; exit 1; }
  rung=$(find "$evidence/runs" -maxdepth 3 -type d -name rung-090 -print)

  [ -n "$rung" ] && [ -f "$rung/browser-source.jsonl" ] && [ -f "$rung/producer.jsonl" ] && [ -f "$rung/result.json" ] || { echo "arm $arm: narrow outputs missing in $batch" >&2; exit 1; }
  dest="$RUNS_DIR/$arm-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  mkdir -p "$dest"
  cp "$rung/browser-source.jsonl" "$rung/producer.jsonl" "$rung/result.json" "$dest/"
  cp "$LOG" "$dest/arm.log"
  if [ -f "$rung/sender.stdout.log" ]; then cp "$rung"/sender.*.log "$dest/" 2>/dev/null || true; fi
  node "$SCORER" --rung "$dest" --out "$dest/score.json" --expected-callbacks "$Q72_SENDER_FAULT_SPAN" && sc=0 || sc=$?
  cat "$dest/score.json"
  if [ "$sc" != "0" ]; then
    echo "arm $arm FAIL-CLOSED: fault injection did not hit (scorer rc=$sc); see $dest/score.json" >&2
    exit 3
  fi
  echo "done arm=$arm evidence=$dest"
}

case "${1:-}" in
  --cpu-preflight) cpu_preflight ;;
  nofault-stock)
    guard_device "$1"
    Q72_SENDER_MODE=baseline Q72_SENDER_FAULT=none
    Q72_SENDER_FAULT_OFF=1000 Q72_SENDER_FAULT_SPAN=${Q72_SENDER_AB_SPAN:-6} Q72_SENDER_FAULT_HOLD_MS=138
    Q72_SENDER_FAULT_GWDIR=$GWFAULT_DIR Q72_FAULT_AFTER_ADMITTED=1000 Q72_FAULT_HOLD_MS=138
    export Q72_SENDER_MODE Q72_SENDER_FAULT Q72_SENDER_FAULT_OFF Q72_SENDER_FAULT_SPAN Q72_SENDER_FAULT_HOLD_MS Q72_SENDER_FAULT_GWDIR Q72_FAULT_AFTER_ADMITTED Q72_FAULT_HOLD_MS
    run_one "$1" ;;
  fault-gw-stock)
    guard_device "$1"
    Q72_SENDER_MODE=baseline Q72_SENDER_FAULT=gw
    Q72_SENDER_FAULT_OFF=1000 Q72_SENDER_FAULT_SPAN=${Q72_SENDER_AB_SPAN:-6} Q72_SENDER_FAULT_HOLD_MS=138
    Q72_SENDER_FAULT_GWDIR=$GWFAULT_DIR Q72_FAULT_AFTER_ADMITTED=1000 Q72_FAULT_HOLD_MS=138
    export Q72_SENDER_MODE Q72_SENDER_FAULT Q72_SENDER_FAULT_OFF Q72_SENDER_FAULT_SPAN Q72_SENDER_FAULT_HOLD_MS Q72_SENDER_FAULT_GWDIR Q72_FAULT_AFTER_ADMITTED Q72_FAULT_HOLD_MS
    run_one "$1" ;;
  fault-gw-overflow)
    guard_device "$1"
    Q72_SENDER_MODE=overflow Q72_SENDER_FAULT=gw
    Q72_SENDER_FAULT_OFF=1000 Q72_SENDER_FAULT_SPAN=${Q72_SENDER_AB_SPAN:-6} Q72_SENDER_FAULT_HOLD_MS=138
    Q72_SENDER_FAULT_GWDIR=$GWFAULT_DIR Q72_FAULT_AFTER_ADMITTED=1000 Q72_FAULT_HOLD_MS=138
    export Q72_SENDER_MODE Q72_SENDER_FAULT Q72_SENDER_FAULT_OFF Q72_SENDER_FAULT_SPAN Q72_SENDER_FAULT_HOLD_MS Q72_SENDER_FAULT_GWDIR Q72_FAULT_AFTER_ADMITTED Q72_FAULT_HOLD_MS
    run_one "$1" ;;
  fault-prod-stock)
    guard_device "$1"
    Q72_SENDER_MODE=baseline Q72_SENDER_FAULT=prod
    Q72_SENDER_FAULT_OFF=1000 Q72_SENDER_FAULT_SPAN=${Q72_SENDER_AB_SPAN:-6} Q72_SENDER_FAULT_HOLD_MS=138
    Q72_SENDER_FAULT_GWDIR=$GWFAULT_DIR Q72_FAULT_AFTER_ADMITTED=1000 Q72_FAULT_HOLD_MS=138
    export Q72_SENDER_MODE Q72_SENDER_FAULT Q72_SENDER_FAULT_OFF Q72_SENDER_FAULT_SPAN Q72_SENDER_FAULT_HOLD_MS Q72_SENDER_FAULT_GWDIR Q72_FAULT_AFTER_ADMITTED Q72_FAULT_HOLD_MS
    run_one "$1" ;;
  fault-prod-overflow)
    guard_device "$1"
    Q72_SENDER_MODE=overflow Q72_SENDER_FAULT=prod
    Q72_SENDER_FAULT_OFF=1000 Q72_SENDER_FAULT_SPAN=${Q72_SENDER_AB_SPAN:-6} Q72_SENDER_FAULT_HOLD_MS=138
    Q72_SENDER_FAULT_GWDIR=$GWFAULT_DIR Q72_FAULT_AFTER_ADMITTED=1000 Q72_FAULT_HOLD_MS=138
    export Q72_SENDER_MODE Q72_SENDER_FAULT Q72_SENDER_FAULT_OFF Q72_SENDER_FAULT_SPAN Q72_SENDER_FAULT_HOLD_MS Q72_SENDER_FAULT_GWDIR Q72_FAULT_AFTER_ADMITTED Q72_FAULT_HOLD_MS
    run_one "$1" ;;
  suite)
    guard_device "$1"
    for a in fault-gw-stock fault-gw-overflow fault-prod-stock fault-prod-overflow; do
      sh "$HERE/run-sender-ab.sh" "$a" || { echo "suite stopped at $a" >&2; exit 1; }
    done
    echo "suite done under $RUNS_DIR/" ;;
  *) echo "usage: sh run-sender-ab.sh --cpu-preflight" >&2
    echo "       Q72_SENDER_AB_ALLOW_DEVICE=1 sh run-sender-ab.sh nofault-stock|fault-gw-stock|fault-gw-overflow|fault-prod-stock|fault-prod-overflow|suite" >&2
    exit 2 ;;
esac
