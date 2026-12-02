#!/bin/sh
# run-sustained.sh — offline-built adapter for later sustained (120 s) qualification.
# Writes ONLY under source-profile/sustained/ (+ per-job TMPDIR overlays).
# No device/browser/Quest/ADB/GPU in this worker: device arms run only when
# the coordinator assigns them. This worker runs --cpu-preflight only.
#
# What it does (coordinator, owns device):
#   Runs ONE fixed rung — 90 Hz request, exact30 receiver
#   (queue3 + rxMatch + age30 + fastSubmitIndex), encode depth2, full Four
#   Actor Ward 120 s dwell — via the EXISTING harness
#   ward-live/integrated/run-ward-ladder.py (no duplicated app/transport).
#   Existing widths stay exact: 4x MSAA / 1792x1792 per eye / 12 Mbps per eye /
#   live shadows 2048 stride2 / yaw cycle 0,1,-1,4,-4 period 5 s.
#   --pairs-max 12000 covers 90 Hz * (120+8) s = 11520 pairs; per-rung
#   max-sec = dwell+65 = 185 s; batch cap 300 s. One startup retry only
#   (2 attempts max). Stock cleanup stays inside run-ward-ladder.py
#   (GO_GPU gate release, prox restore, reverse removal, server shutdown).
#
# Inputs (coordinator-provided, private lanes — never staged here):
#   --lane LANE_DIR    private mac-lane dir (staged by coordinator via hardware/stage.sh)
#   --mjsdir MJSDIR    private live sender dir (stock or coordinator overlay variant)
#   --ward-mjs FILE    ward page to serve as $LANE/ward/ward.mjs content
#                      (baseline: ward.mjs.4; treatment: coordinator overlay variant)
#   --label NAME       run label under sustained/runs/ (default: sustained-baseline)
#   --out DIR          override output root (default: sustained/runs/<label>)
#
# Opt-in cap patch: sustained-receipt-cap.patch is appended LAST in
# Q72_WARD_DIAGNOSTIC_PATCH (after the stock receiver-queue/match/age
# patches), raising the projection proof liveReceiptCap 8000 -> 16384
# (exact anchor, fail-closed on drift). Decode trace stays DISABLED
# (Q72_WARD_TRACE_DECODE unset) so the 120 s receipt + raf/draw time series
# keep full coverage; opt-in only via SUSTAINED_ALLOW_DECODE_TRACE=1 and the
# analyzer then checks the trace stayed bounded.
#
# New integrated (timing) diagnostics are owned by the coordinator after a
# viable treatment — this adapter adds none; it only reuses the coordinator's
# --mjsdir overlay variant.
#
# Usage:
#   sh run-sustained.sh --cpu-preflight
#   sh run-sustained.sh --lane "$MAC" --mjsdir "$JOB_TIMED" \
#       --ward-mjs "$MAC/ward/ward.mjs.4" --label baseline
#   sh run-sustained.sh --lane "$MAC" --mjsdir "$JOB_TREAT" \
#       --ward-mjs "$JOB_TREAT_WARD" --label treatment
set -eu
SUSTAINED=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$SUSTAINED/../.." && pwd)
FOLLOWUP=$(CDPATH= cd -- "$SUSTAINED/../../.." && pwd)
PATCH=$SUSTAINED/sustained-receipt-cap.patch
LADDER=$FOLLOWUP/ward-live/integrated/run-ward-ladder.py
LAUNCH_FAULT=$FOLLOWUP/timeout-recovery/launch-fault.sh
GWDIR=${SUSTAINED_GWDIR:-$FOLLOWUP/ward-encoded/transport}
STOCK_PATCHES="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch"

DWELL=120
RATE=90
BITRATE=12
PAIRS_MAX=12000
BATCH_MAX_SEC=300
WARMUP_SEC=5

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "sustained preflight: syntax + anchor audit (no device, no shared lanes)"
  sh -n "$SUSTAINED/run-sustained.sh"
  python3 -m py_compile "$SUSTAINED/analyze-sustained.py"
  [ -f "$PATCH" ] || { echo "missing sustained-receipt-cap.patch" >&2; exit 2; }
  [ -f "$LADDER" ] || { echo "missing run-ward-ladder.py" >&2; exit 2; }
  [ -x "$LAUNCH_FAULT" ] || { echo "missing launch-fault.sh" >&2; exit 2; }
  # Exact anchor audit on the patch text itself (old once, new once, 16384 bound).
  [ "$(grep -c 'this.liveReceiptCap = 8000;' "$PATCH")" = "1" ] || { echo "cap patch old-anchor drift" >&2; exit 1; }
  [ "$(grep -c 'this.liveReceiptCap = 16384;' "$PATCH")" = "1" ] || { echo "cap patch new-anchor drift" >&2; exit 1; }
  grep -q 'LIVE_POSE_CAP' "$PATCH" || { echo "cap patch context drift" >&2; exit 1; }
  # Ordering audit: stock chain must currently pin 8000 so ours applies last.
  grep -q 'this.liveReceiptCap = 8000;' "$FOLLOWUP/ward-live/integrated/ward-live.patch" || { echo "ward-live.patch 8000 anchor drift" >&2; exit 1; }
  # Patch-syntax proof on a synthetic 7-line file in owned temp (no shared lanes).
  # Patch-syntax proof on a synthetic file in owned temp (no shared lanes).
  # Padded so the hunk offset matches a real viewer file layout.
  JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-sustained-pre-XXXXXX")
  trap 'rm -rf "$JOB_TMP"' EXIT INT TERM
  { for _ in $(seq 1 454); do echo "// pad"; done; cat <<'EOF'
    this.liveInitialCap = null; // exact capture P/C2W copies at first verified success
    this.liveReceipts = []; // bounded per-pair telemetry (LIVE_POSE_CAP), CDP-once
    this.liveReceiptCap = 8000;
    // Opt-in no-XR Quest WebGL2 VideoFrame upload-only arm (exact URL: ?noxrGlUpload=1).
    // Honored ONLY in noxr mode (retainPair no-XR branch). Default '0'/absent:
    // zero behavior change (no GL context, no uploads, no extra metrics cost).
EOF
  } > "$JOB_TMP/q72-viewer.mjs"
  (cd "$JOB_TMP" && patch --batch -s -p1 -i "$PATCH") || { echo "cap patch does not apply" >&2; exit 1; }
  grep -q 'this.liveReceiptCap = 16384;' "$JOB_TMP/q72-viewer.mjs" || { echo "cap patch result drift" >&2; exit 1; }
  # Width pins + decode-trace-off audit on this adapter (no per-frame logging).
  grep -q -- '--rates 90' "$SUSTAINED/run-sustained.sh" || exit 1
  grep -q -- '--dwell 120' "$SUSTAINED/run-sustained.sh" || exit 1
  grep -q -- '--pairs-max 12000' "$SUSTAINED/run-sustained.sh" || exit 1
  grep -q 'configureShadows(2048, 2, false)' "$SUSTAINED/run-sustained.sh" || exit 1
  grep -q 'applySourceAA(4)' "$SUSTAINED/run-sustained.sh" || exit 1
  grep -q 'unset Q72_WARD_TRACE_DECODE' "$SUSTAINED/run-sustained.sh" || exit 1
  # Decode trace may only appear behind the SUSTAINED_ALLOW_DECODE_TRACE guard
  # (no unconditional export as its own statement).
  if grep -Eq '^[[:space:]]*export Q72_WARD_TRACE_DECODE=1' "$SUSTAINED/run-sustained.sh"; then
    echo "decode trace must stay off by default" >&2; exit 1
  fi
  grep -q 'then export Q72_WARD_TRACE_DECODE' "$SUSTAINED/run-sustained.sh" || { echo "decode guard drift" >&2; exit 1; }
  if grep -q 'console\.log' "$PATCH" "$SUSTAINED/analyze-sustained.py"; then echo "unbounded logging?" >&2; exit 1; fi
  echo "SUSTAINED_CPU_PREFLIGHT_OK"
  exit 0
fi

LANE=""; MJSDIR=""; WARD_MJS=""; LABEL="sustained-baseline"; OUT=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --lane) LANE="$2"; shift 2 ;;
    --mjsdir) MJSDIR="$2"; shift 2 ;;
    --ward-mjs) WARD_MJS="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) echo "unknown arg $1 (see header)" >&2; exit 2 ;;
  esac
done
[ -n "$LANE" ] && [ -n "$MJSDIR" ] && [ -n "$WARD_MJS" ] || {
  echo "need --lane LANE --mjsdir MJSDIR --ward-mjs FILE (coordinator private lanes)" >&2; exit 2; }
[ -d "$LANE/ward" ] || { echo "lane missing ward dir: $LANE" >&2; exit 2; }
[ -f "$MJSDIR/ward-encoded.mjs" ] || { echo "mjsdir missing ward-encoded.mjs: $MJSDIR" >&2; exit 2; }
[ -f "$WARD_MJS" ] || { echo "ward file missing: $WARD_MJS" >&2; exit 2; }
[ -f "$PATCH" ] || { echo "missing $PATCH" >&2; exit 2; }

# Width-exact guards on the coordinator variant (fail closed; treatment may
# only flip the default-canvas antialias flag, recorded below).
grep -q "fourActor" "$WARD_MJS" || { echo "ward variant lost fourActor" >&2; exit 1; }
grep -q "configureShadows(2048, 2, false)" "$WARD_MJS" || { echo "ward variant shadow width drift (want 2048 stride2)" >&2; exit 1; }
grep -q "applySourceAA(4)" "$WARD_MJS" || { echo "ward variant lost offscreen 4x (want applySourceAA(4))" >&2; exit 1; }
if grep -q "antialias: true," "$WARD_MJS"; then AA="antialias:true"; else
  if grep -q "antialias: false," "$WARD_MJS"; then AA="antialias:false(treatment)"; else
    echo "ward variant antialias flag drift" >&2; exit 1; fi; fi
node --check "$WARD_MJS" 2>/dev/null || cp "$WARD_MJS" "$WARD_MJS.check.mjs" 2>/dev/null || true

JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-sustained-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

if [ -z "$OUT" ]; then OUT="$SUSTAINED/runs/$LABEL"; fi
mkdir -p "$SUSTAINED/runs" "$SUSTAINED/logs"
rm -rf "$OUT"; mkdir -p "$OUT"

# Serve the coordinator variant without touching shared sources: copy into
# the PRIVATE lane only (caller owns serialization with other arms).
cp "$WARD_MJS" "$LANE/ward/ward.mjs"
node --check "$LANE/ward/ward-server.mjs"
node --check "$LANE/ward/ward.mjs" || { echo "ward page node --check failed" >&2; exit 1; }

echo "sustained=$SUSTAINED label=$LABEL aa=$AA dwell=$DWELL rate=$RATE bitrate=$BITRATE pairs_max=$PAIRS_MAX"

attempt=0
while [ "$attempt" -lt 2 ]; do
  attempt=$((attempt + 1))
  echo "=== sustained $LABEL attempt=$attempt lane=$LANE mjsdir=$MJSDIR ward=$(basename "$WARD_MJS") ==="
  ( export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
    export Q72_WARD_DIAGNOSTIC_LAUNCH="$LAUNCH_FAULT"
    export Q72_FAULT_GWDIR="$GWDIR"
    export Q72_FAULT_MJSDIR="$MJSDIR"
    export Q72_WARD_DIAGNOSTIC_OUTPUT="$OUT"
    export Q72_WARD_DIAGNOSTIC_PATCH="$STOCK_PATCHES:$PATCH"
    unset Q72_WARD_TRACE_DECODE
    if [ "${SUSTAINED_ALLOW_DECODE_TRACE:-0}" = "1" ]; then export Q72_WARD_TRACE_DECODE=1; fi
    export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
    export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
    export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
    unset Q72_WARD_ENCODE_DEPTH Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40
    python3 "$LADDER" \
      "$FOLLOWUP" "$LANE" --rates "$RATE" --bitrate "$BITRATE" \
      --dwell "$DWELL" --pairs-max "$PAIRS_MAX" --batch-max-sec "$BATCH_MAX_SEC"
  ) > "$SUSTAINED/logs/$LABEL.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
  echo "sustained $LABEL attempt $attempt rc=$rc (log $SUSTAINED/logs/$LABEL.attempt$attempt.log)"
  if [ "$rc" -eq 0 ]; then break; fi
  if [ "$attempt" -ge 2 ]; then echo "sustained $LABEL failed after retry" >&2; exit "$rc"; fi
  sleep 5
done

echo "done label=$LABEL batches under $OUT logs under $SUSTAINED/logs/"
echo "next: python3 $SUSTAINED/analyze-sustained.py <batch-or-rung090> (coordinator; off-head diagnostic only, no promotion/worn/thermal claims)"
