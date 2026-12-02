#!/bin/sh
# run-encoder-latency-mode-ab.sh — bounded actual A/B for WebCodecs HEVC latencyMode.
# Writes ONLY under source-profile/encoder-latency-mode/ (+ per-job TMPDIR overlays).
# The offline worker MUST NOT run the device arms — use --cpu-preflight only
# (syntax + anchor audit on private temp copies, config/reset proof, no stage
# of shared lanes, no server, no device, no browser/GPU). Serial headset use
# when the coordinator runs it; one startup retry per arm. Shell has no eval.
#
# Arms (same fixture, one change at a time):
#   latency-realtime  control:   driver+mjs pinned latencyMode realtime
#                     (stock-effective value, now explicit + probe/status).
#   latency-quality   treatment: driver+mjs pinned latencyMode quality
#                     (explicit hardware quality-mode candidate).
# Both arms: 1792x1792/eye, 4x (sealed receipt gate), 12Mbps/eye, 90Hz,
# pose+long pacer/poll, exact30 receiver (queue3 + match + age30 +
# fastSubmitIndex, intentional live receiver set), stock encoder depth2
# (Q72_WARD_ENCODE_DEPTH unset -> MAX_QUEUE=2), full live shadows 2048
# stride2, dense-motion, phase-offset actors, 32s dwell, off-head proof.
# Distinct from sibling experiments: no poll overlap (pollNext absent),
# no skeleton-share overlay, no depth/shadow/resolve change (counts asserted).
#
# Reuse (no duplicate app/transport): hardware/stage.sh stages the private
# mac-lane; the existing ward-live/integrated/run-ward-ladder.py + receiver
# patches + score-latency.py run the arms. This script only layers the
# latencyMode driver/mjs overlays on top in per-arm MJSDIR copies.
#
# Usage:
#   sh run-encoder-latency-mode-ab.sh --cpu-preflight
#   Q72_LATMODE_ALLOW_DEVICE=1 sh run-encoder-latency-mode-ab.sh [latency-realtime latency-quality]
#   Q72_LATMODE_ALLOW_DEVICE=1 sh run-encoder-latency-mode-ab.sh latency-quality  # one-arm (serialize device)
set -eu
HARNESS=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC_PROFILE=$(CDPATH= cd -- "$HARNESS/.." && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$SRC_PROFILE/.." && pwd)
HW=$FOUR_ACTOR/hardware
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
LIVE_DIR=$FOLLOWUP/ward-encoded/live
APPLIER=$HARNESS/apply-encoder-latency-mode.mjs
PROOF=$HARNESS/prove-latency-config.mjs
SCORE=$SRC_PROFILE/receiver-pace/latency-score/score-latency.py

JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-latmode-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "encoder-latency-mode preflight: syntax + anchor audit + config/reset proof (no device, no shared lanes)"
  node --check "$APPLIER"
  node --check "$PROOF"
  sh -n "$HARNESS/run-encoder-latency-mode-ab.sh"
  node --check "$LIVE_DIR/ward-encoded-driver.js"
  node --check "$LIVE_DIR/ward-encoded.mjs"
  [ -f "$SCORE" ] || { echo "missing exact reader latency $SCORE" >&2; exit 2; }
  node "$APPLIER" --check --in "$LIVE_DIR/ward-encoded-driver.js" >/dev/null
  node "$APPLIER" --check --mjs-in "$LIVE_DIR/ward-encoded.mjs" >/dev/null
  cp "$LIVE_DIR/ward-encoded-driver.js" "$JOB_TMP/driver.stock.js"
  cp "$LIVE_DIR/ward-encoded.mjs" "$JOB_TMP/ward-encoded.stock.mjs"
  node "$APPLIER" --mode realtime --in "$JOB_TMP/driver.stock.js" --out "$JOB_TMP/driver.arm-realtime.js"
  node "$APPLIER" --mode quality --in "$JOB_TMP/driver.stock.js" --out "$JOB_TMP/driver.arm-quality.js"
  node "$APPLIER" --mjs-mode realtime --mjs-in "$JOB_TMP/ward-encoded.stock.mjs" --mjs-out "$JOB_TMP/ward-encoded.arm-realtime.mjs"
  node "$APPLIER" --mjs-mode quality --mjs-in "$JOB_TMP/ward-encoded.stock.mjs" --mjs-out "$JOB_TMP/ward-encoded.arm-quality.mjs"
  cp "$JOB_TMP/driver.arm-realtime.js" "$JOB_TMP/driver.arm-realtime.check.mjs"
  cp "$JOB_TMP/driver.arm-quality.js" "$JOB_TMP/driver.arm-quality.check.mjs"
  cp "$JOB_TMP/ward-encoded.arm-realtime.mjs" "$JOB_TMP/ward-encoded.arm-realtime.check.mjs"
  cp "$JOB_TMP/ward-encoded.arm-quality.mjs" "$JOB_TMP/ward-encoded.arm-quality.check.mjs"
  node --check "$JOB_TMP/driver.arm-realtime.check.mjs"
  node --check "$JOB_TMP/driver.arm-quality.check.mjs"
  node --check "$JOB_TMP/ward-encoded.arm-realtime.check.mjs"
  node --check "$JOB_TMP/ward-encoded.arm-quality.check.mjs"
  [ "$(grep -c "ENCODER-LATENCY-MODE-V1" "$JOB_TMP/driver.arm-realtime.js")" = "5" ] || { echo "realtime driver flag drift" >&2; exit 1; }
  [ "$(grep -c "ENCODER-LATENCY-MODE-V1" "$JOB_TMP/driver.arm-quality.js")" = "5" ] || { echo "quality driver flag drift" >&2; exit 1; }
  [ "$(grep -c "ENCODER-LATENCY-MODE-V1" "$JOB_TMP/ward-encoded.arm-realtime.mjs")" = "2" ] || { echo "realtime mjs flag drift" >&2; exit 1; }
  [ "$(grep -c "ENCODER-LATENCY-MODE-V1" "$JOB_TMP/ward-encoded.arm-quality.mjs")" = "2" ] || { echo "quality mjs flag drift" >&2; exit 1; }
  grep -q "state.latencyMode = 'realtime'" "$JOB_TMP/driver.arm-realtime.js" || { echo "realtime pin lost" >&2; exit 1; }
  grep -q "state.latencyMode = 'quality'" "$JOB_TMP/driver.arm-quality.js" || { echo "quality pin lost" >&2; exit 1; }
  if grep -q "'quality'" "$JOB_TMP/driver.arm-realtime.js"; then echo "realtime cross-literal leak" >&2; exit 1; fi
  if grep -q "'realtime'" "$JOB_TMP/driver.arm-quality.js"; then echo "quality cross-literal leak" >&2; exit 1; fi
  if grep -q "pollNext\|SENDER-POLL" "$JOB_TMP/driver.arm-realtime.js" "$JOB_TMP/driver.arm-quality.js"; then echo "poll-overlap reuse leak" >&2; exit 1; fi
  if grep -q "pollOverlap\|SENDER-POLL" "$JOB_TMP/ward-encoded.arm-realtime.mjs" "$JOB_TMP/ward-encoded.arm-quality.mjs"; then echo "mjs poll-overlap leak" >&2; exit 1; fi
  for f in "$JOB_TMP/driver.arm-realtime.js" "$JOB_TMP/driver.arm-quality.js"; do
    [ "$(grep -c "latencyMode: state.latencyMode" "$f")" = "2" ] || { echo "config wiring drift in $f" >&2; exit 1; }
    [ "$(grep -c "hardwareAcceleration" "$f")" = "$(grep -c "hardwareAcceleration" "$JOB_TMP/driver.stock.js")" ] || { echo "hardwareAcceleration drift in $f" >&2; exit 1; }
    [ "$(grep -c "encodeDepth" "$f")" = "$(grep -c "encodeDepth" "$JOB_TMP/driver.stock.js")" ] || { echo "encodeDepth drift in $f" >&2; exit 1; }
    [ "$(grep -c "keyFrame" "$f")" = "$(grep -c "keyFrame" "$JOB_TMP/driver.stock.js")" ] || { echo "key/dependency flag drift in $f" >&2; exit 1; }
    [ "$(grep -c "needKey" "$f")" = "$(grep -c "needKey" "$JOB_TMP/driver.stock.js")" ] || { echo "needKey drift in $f" >&2; exit 1; }
    grep -q "hevc-latency-' + state.latencyMode + '-unsupported" "$f" || { echo "fail-closed probe lost in $f" >&2; exit 1; }
    grep -q "c.latencyMode = { selected: state.latencyMode" "$f" || { echo "explicit status lost in $f" >&2; exit 1; }
  done
  node "$PROOF" --driver-realtime "$JOB_TMP/driver.arm-realtime.js" --driver-quality "$JOB_TMP/driver.arm-quality.js" \
    --mjs-realtime "$JOB_TMP/ward-encoded.arm-realtime.mjs" --mjs-quality "$JOB_TMP/ward-encoded.arm-quality.mjs" \
    --driver-stock "$JOB_TMP/driver.stock.js" --mjs-stock "$JOB_TMP/ward-encoded.stock.mjs" > "$JOB_TMP/config-proof.json"
  grep -q "ENCODER-LATENCY-MODE-CONFIG-PROOF-PASS" "$JOB_TMP/config-proof.json" || { echo "config/reset proof failed" >&2; cat "$JOB_TMP/config-proof.json" >&2; exit 1; }
  echo "ENCODER-LATENCY-MODE-CPU-PREFLIGHT-OK"
  exit 0
fi

guard_device() {
  if [ "${Q72_LATMODE_ALLOW_DEVICE:-0}" != "1" ]; then
    echo "device arms forbidden here (set Q72_LATMODE_ALLOW_DEVICE=1 on the headset host)." >&2
    echo "coordinator command (headset host, serializes device):" >&2
    echo "  Q72_LATMODE_ALLOW_DEVICE=1 sh $HARNESS/run-encoder-latency-mode-ab.sh $1" >&2
    exit 2
  fi
}

ARMS="latency-realtime latency-quality"
if [ "$#" -gt 0 ]; then
  ARMS=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      latency-realtime|latency-quality) ARMS="$ARMS $1" ;;
      *) echo "unknown arm $1 (want latency-realtime|latency-quality)" >&2; exit 2 ;;
    esac
    shift
  done
  ARMS=$(echo "$ARMS" | sed 's/^ //')
fi
for a in $ARMS; do guard_device "$a"; done
echo "encoder-latency-mode=$HARNESS job_tmp=$JOB_TMP arms=$ARMS"

# Per-job stage (private lane under JOB_TMP; never writes shared lanes).
TMPDIR="$JOB_TMP" sh "$HW/stage.sh"
# shellcheck disable=SC2155
PRIV="$JOB_TMP/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
[ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }
PROFILE=$(CDPATH= cd -- "$HARNESS/.." && pwd)
SEALED_CAMPAIGN=${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}
sh "$PROFILE/skeleton/harness/stage-shared-ward.sh" "$MAC"
TIMING="$PROFILE/instrument/apply-timing-overlay.mjs"
node "$TIMING" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/ward-encoded-driver.timed.js"
node "$TIMING" --mjs-in "$LIVE/ward-encoded.mjs" --mjs-out "$JOB_TMP/ward-encoded.timed.mjs"


run_arm() {
  label=$1; mode=$2
  case "$mode" in
    realtime|quality) ;;
    *) echo "bad mode $mode" >&2; return 2 ;;
  esac
  ARM_DIR="$JOB_TMP/arms/$label"
  mkdir -p "$ARM_DIR"
  node "$APPLIER" --mode "$mode" --in "$JOB_TMP/ward-encoded-driver.timed.js" --out "$ARM_DIR/ward-encoded-driver.js"
  node "$APPLIER" --mjs-mode "$mode" --mjs-in "$JOB_TMP/ward-encoded.timed.mjs" --mjs-out "$ARM_DIR/ward-encoded.mjs"
  cp "$ARM_DIR/ward-encoded-driver.js" "$ARM_DIR/ward-encoded-driver.check.mjs"
  cp "$ARM_DIR/ward-encoded.mjs" "$ARM_DIR/ward-encoded.mjs.check.mjs"
  node --check "$ARM_DIR/ward-encoded-driver.check.mjs"
  node --check "$ARM_DIR/ward-encoded.mjs.check.mjs"
  grep -q "state.latencyMode = '$mode'" "$ARM_DIR/ward-encoded-driver.js" || { echo "driver pin lost in $label" >&2; return 1; }
  grep -q "latencyMode: '$mode'" "$ARM_DIR/ward-encoded.mjs" || { echo "mjs pin lost in $label" >&2; return 1; }
  grep -q "c.latencyMode" "$ARM_DIR/ward-encoded-driver.js" || { echo "status lost in $label" >&2; return 1; }
  OUT=$EVIDENCE/runs/$label
  mkdir -p "$EVIDENCE/runs" "$EVIDENCE/logs"
  mkdir "$OUT"
  attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label attempt=$attempt mode=$mode ==="
    ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
      export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
      export Q72_FAULT_GWDIR="$FOLLOWUP/ward-encoded/transport"
      export Q72_FAULT_MJSDIR="$ARM_DIR"
      export Q72_WARD_DIAGNOSTIC_OUTPUT="$OUT"
      export Q72_WARD_DIAGNOSTIC_PATCH="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch"
      export Q72_WARD_TRACE_DECODE=1
      export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
      export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
      export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
      unset Q72_WARD_ENCODE_DEPTH Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40
      python3 "$FOLLOWUP/ward-live/integrated/run-ward-ladder.py" \
        "$FOLLOWUP" "$MAC" --rates 90 --bitrate 12 --dwell 32 --batch-max-sec 140
    ) > "$EVIDENCE/logs/$label.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
    echo "arm $label attempt $attempt rc=$rc (log $EVIDENCE/logs/$label.attempt$attempt.log)"
    if [ "$rc" -eq 0 ]; then break; fi
    if [ "$attempt" -ge 2 ]; then echo "arm $label failed after retry" >&2; return "$rc"; fi
    sleep 5
  done
}

EVIDENCE="$HARNESS/run-$(date -u +%Y%m%dT%H%M%SZ)-$$"
for arm in $ARMS; do
  case "$arm" in
    latency-realtime) run_arm "$arm" realtime ;;
    latency-quality) run_arm "$arm" quality ;;
  esac
done

SUMMARY=$EVIDENCE/logs/ab-summary.json
python3 - "$EVIDENCE" "$ARMS" "$SUMMARY" <<'EOF' || echo "summary advisory only (see batch paths above)"
import json, pathlib, sys
harness, arms, out = pathlib.Path(sys.argv[1]), sys.argv[2].split(), pathlib.Path(sys.argv[3])
rows = []
for label in arms:
    d = harness / "runs" / label
    row = {"arm": label, "out": str(d)}
    blobs = []
    if d.is_dir():
        for p in sorted(d.rglob("*.json")):
            try:
                blobs.append((str(p), json.loads(p.read_text())))
            except Exception:
                pass
    found = {}
    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ("latencyMode", "laterEyeMs", "fourActor", "srcTiming"):
                    found[k] = v
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    for _, b in blobs:
        walk(b)
    row["files"] = len(blobs)
    for k in ("latencyMode",):
        if k in found:
            row[k] = found[k]
    rows.append(row)
out.write_text(json.dumps({"scope": "encoder-latency-mode-actual-ab", "arms": rows}, indent=1) + "\n")
print(json.dumps({"scope": "encoder-latency-mode-actual-ab", "arms": rows}, indent=1))
EOF

echo "done arms=$ARMS"
echo "batches under $EVIDENCE/runs/ logs under $EVIDENCE/logs/ summary $SUMMARY"
echo "next: coordinator scores each rung with score-latency.py --rung (same-clock receipt/decode/pairs) and joins source later-eye p95 + key/length deviations + pose continuity before any promotion"
