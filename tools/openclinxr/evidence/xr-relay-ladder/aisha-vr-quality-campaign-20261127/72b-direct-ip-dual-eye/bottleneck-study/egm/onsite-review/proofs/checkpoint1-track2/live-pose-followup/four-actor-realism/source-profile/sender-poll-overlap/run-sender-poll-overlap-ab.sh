#!/bin/sh
# run-sender-poll-overlap-ab.sh — bounded actual A/B for sender-poll overlap.
# Writes ONLY under source-profile/sender-poll-overlap/ (+ per-job TMPDIR overlays).
# The offline worker MUST NOT run the device arms — use --cpu-preflight only
# (syntax + anchor audit on private temp copies, order/reject proofs, skeleton
# pin audit, no stage of shared lanes, no server, no device, no browser/GPU).
# Serial headset use when the coordinator runs it; one startup retry per arm.
# Device arms refuse unless the coordinator sets Q72_POLLOVER_ALLOW_DEVICE=1
# on the headset host (same guard pattern as receiver-pace). Shell has no eval.
#
# Arms (same fixture, one change at a time):
#   overlap-stock     baseline: shared-skeleton 4-actor source + timed
#                     instrument, stock poll loop (pollOverlap off; pollNext
#                     slot absent; counters zero).
#   overlap-treatment treatment: same + sender-poll-overlap overlay
#                     (sync pre-issue of next GET /pose?after=N before the
#                     synchronous encodeTick render; single-flight tuple;
#                     in-try join with stock recovery; exact args).
# Both arms: 1792x1792/eye, 4x, 12Mbps/eye, 90Hz, pose+long pacer/poll,
# exact30 (queue3 + rxMatch + age30 + fastSubmitIndex), depth2, full live
# shadows 2048 stride2, dense-motion, phase-offset actors, 32s dwell.
# Distinct from past depth3/shadow/resolve experiments: no encodeDepth,
# shadow, or resolve change in either arm (asserted byte-identical counts).
# Source fixture: ALWAYS the shared-skeleton share arm — stage.sh stages the
# exact four-actor lane but never shares Skeletons, so this script layers the
# skeleton-share overlay + route exactly as receiver-pace does (same applier,
# same ward-server route anchor, same pins).
#
# Usage:
#   sh run-sender-poll-overlap-ab.sh --cpu-preflight
#   Q72_POLLOVER_ALLOW_DEVICE=1 sh run-sender-poll-overlap-ab.sh [overlap-stock overlap-treatment]
#   Q72_POLLOVER_ALLOW_DEVICE=1 sh run-sender-poll-overlap-ab.sh overlap-treatment  # one-arm (serialize device)
set -eu
HARNESS=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC_PROFILE=$(CDPATH= cd -- "$HARNESS/.." && pwd)
SKEL_HARNESS=$SRC_PROFILE/skeleton/harness
SKEL=$SRC_PROFILE/skeleton
FOUR_ACTOR=$(CDPATH= cd -- "$SRC_PROFILE/.." && pwd)
HW=$FOUR_ACTOR/hardware
INSTR=$SRC_PROFILE/instrument
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
SEALED_CAMPAIGN=${SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}
SEALED_WARD=$SEALED_CAMPAIGN/72b-direct-ip-dual-eye/ward/ward.mjs
SEALED_QUEST=$SEALED_CAMPAIGN/71-quest3-max-reference/candidate/quest-direct.mjs
LIVE_DIR=$FOLLOWUP/ward-encoded/live
APPLIER=$HARNESS/apply-sender-poll-overlap.mjs
ORDER_PROOF=$HARNESS/prove-order.mjs
REJECT_PROOF=$HARNESS/prove-reject-stop.mjs
FOUR_APPLIER=$FOUR_ACTOR/apply-overlay.mjs
TIMING_APPLIER=$INSTR/apply-timing-overlay.mjs
SKEL_APPLIER=$SKEL_HARNESS/apply-skeleton-overlay.mjs
SHARE_MOD=$SKEL/skeleton-share.mjs

JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-polloverlap-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "sender-poll-overlap preflight: syntax + anchor audit + order/reject proofs + skeleton pins (no device, no shared lanes)"
  node --check "$APPLIER"
  node --check "$ORDER_PROOF"
  node --check "$REJECT_PROOF"
  sh -n "$HARNESS/run-sender-poll-overlap-ab.sh"
  node --check "$TIMING_APPLIER"
  node --check "$SKEL_APPLIER"
  node --check "$SHARE_MOD"
  node --check "$FOUR_APPLIER"
  [ -f "$LIVE_DIR/ward-encoded-driver.js" ] && [ -f "$LIVE_DIR/ward-encoded.mjs" ] || { echo "missing pinned live inputs" >&2; exit 2; }
  [ -f "$SEALED_WARD" ] && [ -f "$SEALED_QUEST" ] || { echo "missing sealed source inputs" >&2; exit 2; }
  node "$APPLIER" --check --in "$LIVE_DIR/ward-encoded-driver.js" >/dev/null
  node "$APPLIER" --check --mjs-in "$LIVE_DIR/ward-encoded.mjs" >/dev/null
  # Skeleton source pins (actual files): reconstruct ward.mjs.4 + share overlay in temp.
  cp "$SEALED_WARD" "$JOB_TMP/ward.mjs.4"
  cp "$SEALED_QUEST" "$JOB_TMP/quest-direct.mjs.4"
  node "$FOUR_APPLIER" --apply --ward "$JOB_TMP/ward.mjs.4" --quest "$JOB_TMP/quest-direct.mjs.4" >/dev/null
  node "$SKEL_APPLIER" --mode share --in "$JOB_TMP/ward.mjs.4" --out "$JOB_TMP/ward.mjs.share" >/dev/null
  cp "$JOB_TMP/ward.mjs.share" "$JOB_TMP/ward.mjs.share.check.mjs"
  node --check "$JOB_TMP/ward.mjs.share.check.mjs"
  grep -q "withIntraActorSkeletonShare" "$JOB_TMP/ward.mjs.share" || { echo "share wrapper lost" >&2; exit 1; }
  grep -q "antialias: true," "$JOB_TMP/ward.mjs.share" || { echo "AA pin drift" >&2; exit 1; }
  grep -q "configureShadows(2048, 2, false)" "$JOB_TMP/ward.mjs.share" || { echo "shadow pin drift" >&2; exit 1; }
  grep -q "scene.applySourceAA(4);" "$JOB_TMP/ward.mjs.share" || { echo "sourceAA pin drift" >&2; exit 1; }
  echo "PREFLIGHT_OK skeleton-share source pins exact"
  # Reconstruct private driver/mjs copies in JOB_TMP only; never patch shared lanes.
  cp "$LIVE_DIR/ward-encoded-driver.js" "$JOB_TMP/driver.stock.js"
  cp "$LIVE_DIR/ward-encoded.mjs" "$JOB_TMP/ward-encoded.stock.mjs"
  node "$APPLIER" --mode stock --in "$JOB_TMP/driver.stock.js" --out "$JOB_TMP/driver.arm-stock.js"
  node "$APPLIER" --mode overlap --in "$JOB_TMP/driver.stock.js" --out "$JOB_TMP/driver.arm-overlap.js"
  node "$APPLIER" --mjs-mode stock --mjs-in "$JOB_TMP/ward-encoded.stock.mjs" --mjs-out "$JOB_TMP/ward-encoded.arm-stock.mjs"
  node "$APPLIER" --mjs-mode overlap --mjs-in "$JOB_TMP/ward-encoded.stock.mjs" --mjs-out "$JOB_TMP/ward-encoded.arm-overlap.mjs"
  # Stock arm must be byte-identical to pinned input (default seam unchanged).
  cmp -s "$JOB_TMP/driver.stock.js" "$JOB_TMP/driver.arm-stock.js" || { echo "stock driver drift (must be byte-identical)" >&2; exit 1; }
  cmp -s "$JOB_TMP/ward-encoded.stock.mjs" "$JOB_TMP/ward-encoded.arm-stock.mjs" || { echo "stock mjs drift" >&2; exit 1; }
  cp "$JOB_TMP/driver.arm-stock.js" "$JOB_TMP/driver.arm-stock.check.mjs"
  cp "$JOB_TMP/driver.arm-overlap.js" "$JOB_TMP/driver.arm-overlap.check.mjs"
  cp "$JOB_TMP/ward-encoded.arm-stock.mjs" "$JOB_TMP/ward-encoded.arm-stock.check.mjs"
  cp "$JOB_TMP/ward-encoded.arm-overlap.mjs" "$JOB_TMP/ward-encoded.arm-overlap.check.mjs"
  node --check "$JOB_TMP/driver.arm-stock.check.mjs"
  node --check "$JOB_TMP/driver.arm-overlap.check.mjs"
  node --check "$JOB_TMP/ward-encoded.arm-stock.check.mjs"
  node --check "$JOB_TMP/ward-encoded.arm-overlap.check.mjs"
  # Overlap flag exactly 3x in driver + once in mjs; stock has none.
  [ "$(grep -c "SENDER-POLL-OVERLAP-V1" "$JOB_TMP/driver.arm-overlap.js")" = "3" ] || { echo "overlap driver flag drift" >&2; exit 1; }
  [ "$(grep -c "SENDER-POLL-OVERLAP-V1" "$JOB_TMP/ward-encoded.arm-overlap.mjs")" = "1" ] || { echo "overlap mjs flag drift" >&2; exit 1; }
  if grep -q "SENDER-POLL-OVERLAP-V1" "$JOB_TMP/driver.arm-stock.js"; then echo "stock contaminated" >&2; exit 1; fi
  # Simplified-tuple pins: no stray split quantities in the generated arm.
  if grep -q "pollNextT0\|pollNextCtl\|pollNextAfter\|pollNextSettled" "$JOB_TMP/driver.arm-overlap.js"; then echo "stray tuple vars" >&2; exit 1; fi
  if grep -q "await pollNext;" "$JOB_TMP/driver.arm-overlap.js"; then echo "outside-try await remains" >&2; exit 1; fi
  # Composition with the timed instrument overlay (timing first, overlap second).
  cp "$LIVE_DIR/ward-encoded-driver.js" "$JOB_TMP/timed-in.js"
  node "$TIMING_APPLIER" --in "$JOB_TMP/timed-in.js" --out "$JOB_TMP/timed-out.js"
  node "$APPLIER" --mode overlap --in "$JOB_TMP/timed-out.js" --out "$JOB_TMP/timed-overlap.js"
  cp "$JOB_TMP/timed-overlap.js" "$JOB_TMP/timed-overlap.check.mjs"
  node --check "$JOB_TMP/timed-overlap.check.mjs"
  [ "$(grep -c "SENDER-POLL-OVERLAP-V1" "$JOB_TMP/timed-overlap.js")" = "3" ] || { echo "composed flag drift" >&2; exit 1; }
  grep -q "srcTiming" "$JOB_TMP/timed-overlap.js" || { echo "timing overlay lost in composition" >&2; exit 1; }
  # No depth/shadow/resolve drift in either arm (one-factor rule).
  for f in "$JOB_TMP/driver.arm-stock.js" "$JOB_TMP/driver.arm-overlap.js"; do
    [ "$(grep -c "encodeDepth" "$f")" = "$(grep -c "encodeDepth" "$JOB_TMP/driver.stock.js")" ] || { echo "encodeDepth drift in $f" >&2; exit 1; }
  done
  # Executable proofs (CPU only, private temp).
  node "$ORDER_PROOF" > "$JOB_TMP/order-proof.json"
  grep -q "SENDER-POLL-OVERLAP-ORDER-PROOF-PASS" "$JOB_TMP/order-proof.json" || { echo "order proof failed" >&2; cat "$JOB_TMP/order-proof.json" >&2; exit 1; }
  node "$REJECT_PROOF" --driver-in "$LIVE_DIR/ward-encoded-driver.js" --applier "$APPLIER" > "$JOB_TMP/reject-proof.json"
  grep -q "SENDER-POLL-OVERLAP-REJECT-STOP-PROOF-PASS" "$JOB_TMP/reject-proof.json" || { echo "reject/stop proof failed" >&2; cat "$JOB_TMP/reject-proof.json" >&2; exit 1; }
  echo "SENDER-POLL-OVERLAP-CPU-PREFLIGHT-OK"
  exit 0
fi

guard_device() {
  if [ "${Q72_POLLOVER_ALLOW_DEVICE:-0}" != "1" ]; then
    echo "device arms forbidden here (set Q72_POLLOVER_ALLOW_DEVICE=1 on the headset host)." >&2
    echo "coordinator command (headset host, serializes device):" >&2
    echo "  Q72_POLLOVER_ALLOW_DEVICE=1 sh $HARNESS/run-sender-poll-overlap-ab.sh $1" >&2
    exit 2
  fi
}

ARMS="overlap-stock overlap-treatment"
if [ "$#" -gt 0 ]; then
  ARMS=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      overlap-stock|overlap-treatment) ARMS="$ARMS $1" ;;
      *) echo "unknown arm $1 (want overlap-stock|overlap-treatment)" >&2; exit 2 ;;
    esac
    shift
  done
  ARMS=$(echo "$ARMS" | sed 's/^ //')
fi
for a in $ARMS; do guard_device "$a"; done
echo "sender-poll-overlap=$HARNESS job_tmp=$JOB_TMP arms=$ARMS"

# Per-job stage (private lane under JOB_TMP, same pattern as receiver-pace).
TMPDIR="$JOB_TMP" sh "$HW/stage.sh"
# shellcheck disable=SC2155
PRIV="$JOB_TMP/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
[ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }

# Timed overlays (private, per-job) — same instrument pattern as receiver-pace.
mkdir -p "$JOB_TMP/timed"
cp "$LIVE/ward-encoded.mjs" "$JOB_TMP/timed/ward-encoded.mjs.stock"
cp "$LIVE/ward-encoded-driver.js" "$JOB_TMP/timed/ward-encoded-driver.js.stock"
node "$TIMING_APPLIER" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/timed/ward-encoded-driver.js"
node "$TIMING_APPLIER" --mjs-in "$LIVE/ward-encoded.mjs" --mjs-out "$JOB_TMP/timed/ward-encoded.mjs"
node --check "$JOB_TMP/timed/ward-encoded-driver.js"
node --check "$JOB_TMP/timed/ward-encoded.mjs"

# Overlap overlays (private, per-job). Timing first, overlap second
# (overlap anchors avoid timing-patched regions; preflight asserts composition).
cp "$JOB_TMP/timed/ward-encoded-driver.js" "$JOB_TMP/timed/driver.timed-overlap-base.js"
node "$APPLIER" --mode overlap --in "$JOB_TMP/timed/driver.timed-overlap-base.js" --out "$JOB_TMP/timed/driver.timed-overlap.js"
cp "$JOB_TMP/timed/driver.timed-overlap.js" "$JOB_TMP/timed/driver.timed-overlap.check.mjs"
node --check "$JOB_TMP/timed/driver.timed-overlap.check.mjs"
node "$APPLIER" --mjs-mode overlap --mjs-in "$JOB_TMP/timed/ward-encoded.mjs" --mjs-out "$JOB_TMP/timed/ward-encoded.mjs.overlap"
cp "$JOB_TMP/timed/ward-encoded.mjs.overlap" "$JOB_TMP/timed/ward-encoded.mjs.overlap.check.mjs"
node --check "$JOB_TMP/timed/ward-encoded.mjs.overlap.check.mjs"

# Source fixture: ALWAYS the shared-skeleton share arm (BASE pins, private per-job).
# stage.sh stages the exact four-actor lane but never shares Skeletons, so the
# skeleton-share overlay + route are staged here exactly as in
# receiver-pace/harness/run-receiver-pace.sh (same applier, same route anchor).
node "$SKEL_APPLIER" --mode share --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.share"
cp "$JOB_TMP/ward.mjs.share" "$JOB_TMP/ward.mjs.share.check.mjs"
node --check "$JOB_TMP/ward.mjs.share.check.mjs"
cp "$SHARE_MOD" "$MAC/ward/skeleton-share.mjs"
python3 - "$MAC/ward/ward-server.mjs" <<'PYEOF'
import sys
p = sys.argv[1]
src = open(p).read()
a = "'/four-actor-clone-hook.mjs': { file: path.join(HERE, 'four-actor-clone-hook.mjs'), contentType: 'text/javascript' },"
assert src.count(a) == 1, "skeleton route anchor drift"
src = src.replace(a, a + "\n    '/skeleton-share.mjs': { file: path.join(HERE, 'skeleton-share.mjs'), contentType: 'text/javascript' },")
open(p, "w").write(src)
PYEOF
node --check "$MAC/ward/ward-server.mjs"
grep -q "'/skeleton-share.mjs'" "$MAC/ward/ward-server.mjs" || { echo "route patch missing" >&2; exit 1; }
cp "$JOB_TMP/ward.mjs.share" "$MAC/ward/ward.mjs"
node --check "$MAC/ward/ward.mjs"
grep -q "withIntraActorSkeletonShare" "$MAC/ward/ward.mjs" || { echo "share treatment missing" >&2; exit 1; }
grep -q "fourActor" "$MAC/ward/ward.mjs" || { echo "four-actor base lost" >&2; exit 1; }
grep -q "skeletonWitness" "$MAC/ward/ward.mjs" || { echo "census witness missing" >&2; exit 1; }

# Both overlap arms run on the exact shared four-actor source staged above
# (skeleton share + timed instrument in both; overlap overlay only in treatment).
run_arm() {
  label=$1; overlap=$2
  case "$overlap" in
    off) cp "$JOB_TMP/timed/ward-encoded-driver.js" "$JOB_TMP/timed/driver.arm.js"
         cp "$JOB_TMP/timed/ward-encoded.mjs" "$JOB_TMP/timed/ward-encoded.mjs.arm"
         POVER= ;;
    on) cp "$JOB_TMP/timed/driver.timed-overlap.js" "$JOB_TMP/timed/driver.arm.js"
        cp "$JOB_TMP/timed/ward-encoded.mjs.overlap" "$JOB_TMP/timed/ward-encoded.mjs.arm"
        POVER=1 ;;
  esac
  cp "$JOB_TMP/timed/driver.arm.js" "$JOB_TMP/timed/driver.arm.check.mjs"
  node --check "$JOB_TMP/timed/driver.arm.check.mjs"
  cp "$JOB_TMP/timed/ward-encoded.mjs.arm" "$JOB_TMP/timed/ward-encoded.mjs.arm.check.mjs"
  node --check "$JOB_TMP/timed/ward-encoded.mjs.arm.check.mjs"
  # Per-arm MJSDIR (never clobber the shared timing bases; serialized device).
  ARM_DIR="$JOB_TMP/arms/$label"
  mkdir -p "$ARM_DIR"
  cp "$JOB_TMP/timed/driver.arm.js" "$ARM_DIR/ward-encoded-driver.js"
  cp "$JOB_TMP/timed/ward-encoded.mjs.arm" "$ARM_DIR/ward-encoded.mjs"
  node --check "$ARM_DIR/ward-encoded-driver.js"
  node --check "$ARM_DIR/ward-encoded.mjs"
  OUT=$EVIDENCE/runs/$label
  mkdir -p "$EVIDENCE/runs" "$EVIDENCE/logs"
  mkdir "$OUT"
  attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label attempt=$attempt overlap=$overlap ==="
    ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
      export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
      export Q72_FAULT_GWDIR="$FOLLOWUP/ward-encoded/transport"
      export Q72_FAULT_MJSDIR="$ARM_DIR"
      export Q72_WARD_DIAGNOSTIC_OUTPUT="$OUT"
      export Q72_WARD_DIAGNOSTIC_PATCH="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch"
      export Q72_WARD_TRACE_DECODE=1
      export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
      export Q72_WARD_POLL_OVERLAP="$POVER"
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
    overlap-stock) run_arm "$arm" off ;;
    overlap-treatment) run_arm "$arm" on ;;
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
                if k in ("pollOverlap", "srcTiming", "skeletonWitness", "fourActor"):
                    found[k] = v
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    for _, b in blobs:
        walk(b)
    row["files"] = len(blobs)
    for k in ("pollOverlap", "srcTiming", "skeletonWitness"):
        if k in found:
            row[k] = found[k]
    rows.append(row)
out.write_text(json.dumps({"scope": "sender-poll-overlap-actual-ab", "arms": rows}, indent=1) + "\n")
print(json.dumps({"scope": "sender-poll-overlap-actual-ab", "arms": rows}, indent=1))
EOF

echo "done arms=$ARMS"
echo "batches under $EVIDENCE/runs/ logs under $EVIDENCE/logs/ summary $SUMMARY"
echo "next: coordinator compares harness/runs/overlap-stock vs harness/runs/overlap-treatment pollOverlap{gaps,stale,immediate} + admitted/polls/pollErrors with EXPECTED-32S.txt gates before any promotion"
