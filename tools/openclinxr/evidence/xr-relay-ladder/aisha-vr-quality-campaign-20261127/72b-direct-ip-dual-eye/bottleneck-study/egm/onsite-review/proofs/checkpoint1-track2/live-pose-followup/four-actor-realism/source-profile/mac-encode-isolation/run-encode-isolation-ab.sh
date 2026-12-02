#!/bin/sh
# run-encode-isolation-ab.sh — bounded Mac-only matched A/B for encode residence.
# Writes ONLY under source-profile/mac-encode-isolation/ (+ per-job TMPDIR).
# Offline worker MUST NOT run device arms — use --cpu-preflight only (syntax +
# anchor audit on private temp copies + prove script, no server, no browser).
# Coordinator owns serial headed-Chrome runs; one retry per arm; stock cleanup
# traps. Shell has no eval.
#
# Arms (same dual HEVC profile, same crops, same 90Hz local-clock pacing):
#   live    real sealed Ward render per tick (shared four-actor 4x, 2048/s2,
#           dense-motion live wall-clock) + atlas VideoFrame + dual crops.
#   cached  K retained ImageBitmaps from the same scene at the same fixed camera
#           (matched sequential poses), then ZERO render() in the window + same
#           fresh-timestamp crops/encoders.
# Both: HVC1 1792^2/eye 12Mbps, prefer-hardware, realtime, depth2, probe once,
# first --warmup-pairs admitted pairs excluded from stats.
#
# Usage:
#   sh run-encode-isolation-ab.sh --cpu-preflight
#   Q72_ENCISO_ALLOW_DEVICE=1 sh run-encode-isolation-ab.sh \
#     --ward-server /path/to/staged/ward-server.mjs --out-dir DIR \
#     [--max-sec 20] [--cache-frames 4] [--warmup-pairs 90] [--yaw-deg 0] \
#     [--matched-sequence] [--seq-frames 16|32] [--park-slot N] [--reverse] \
#     [live] [cached]
# --matched-sequence: deterministic variant (default off, default path above
#   byte-identical when off): both arms encode the SAME 16|32-entry schedule
#   cycling 4 fixed poses, K=4 retained bitmaps (VRAM-bounded). --reverse runs
#   the arms in reverse order (cached first); explicit arm args also reverse.
#   --mac-lane DIR stages via skeleton/harness/stage-shared-ward.sh first
#   (INPUT-listed), then uses DIR/ward/ward-server.mjs.
set -eu
ISO=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SKEL_HARNESS=$(CDPATH= cd -- "$ISO/../skeleton/harness" && pwd)

JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-enciso-XXXXXX")
cleanup_job() { rm -f "$JOB_TMP"/*.check.mjs; rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "encode-isolation preflight: syntax + anchor audit (no device, no shared lanes)"
  node --check "$ISO/encode-isolation-driver.js"
  node --check "$ISO/encode-isolation.mjs"
  node --check "$ISO/prove-isolation-config.mjs"
  sh -n "$ISO/run-encode-isolation-ab.sh"
  cp "$ISO/encode-isolation-driver.js" "$JOB_TMP/driver.check.mjs"
  cp "$ISO/encode-isolation.mjs" "$JOB_TMP/runner.check.mjs"
  node --check "$JOB_TMP/driver.check.mjs"
  node --check "$JOB_TMP/runner.check.mjs"
  node "$ISO/prove-isolation-config.mjs" > "$JOB_TMP/proof.json"
  echo "ENC_ISO_CPU_PREFLIGHT_OK"
  exit 0
fi

WARD_SERVER=""; OUT_DIR=""; MAX_SEC=20; CACHE_FRAMES=4; WARMUP_PAIRS=90; YAW_DEG=0
MAC_LANE=""; ARMS=""; MATCHED=0; SEQ_FRAMES=16; PARK_SLOT=0; REVERSE=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --ward-server) WARD_SERVER="$2"; shift 2 ;;
    --mac-lane) MAC_LANE="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --max-sec) MAX_SEC="$2"; shift 2 ;;
    --cache-frames) CACHE_FRAMES="$2"; shift 2 ;;
    --warmup-pairs) WARMUP_PAIRS="$2"; shift 2 ;;
    --yaw-deg) YAW_DEG="$2"; shift 2 ;;
    --matched-sequence) MATCHED=1; shift ;;
    --seq-frames) SEQ_FRAMES="$2"; shift 2 ;;
    --park-slot) PARK_SLOT="$2"; shift 2 ;;
    --reverse) REVERSE=1; shift ;;
    live|cached) ARMS="$ARMS $1"; shift ;;
    *) echo "unknown arg $1" >&2; exit 2 ;;
  esac
done
[ -z "$ARMS" ] && ARMS=" live cached"
ARMS=$(echo "$ARMS" | sed 's/^ //')
if [ "$REVERSE" = "1" ]; then
  REV=""
  for a in $ARMS; do REV="$a $REV"; done
  ARMS=$(echo "$REV" | sed 's/ *$//')
fi
if [ "$MATCHED" = "1" ]; then
  [ "$SEQ_FRAMES" = "16" ] || [ "$SEQ_FRAMES" = "32" ] || { echo "--seq-frames must be 16|32" >&2; exit 2; }
  [ "$CACHE_FRAMES" = "4" ] || { echo "--matched-sequence pins --cache-frames 4" >&2; exit 2; }
fi

if [ "${Q72_ENCISO_ALLOW_DEVICE:-}" != "1" ]; then
  echo "BLOCKER: device runs need Q72_ENCISO_ALLOW_DEVICE=1 (worker CPU-only)" >&2
  exit 2
fi
if [ -n "$MAC_LANE" ]; then
  WARD_SEALED_CAMPAIGN=${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}
  export WARD_SEALED_CAMPAIGN
  sh "$SKEL_HARNESS/stage-shared-ward.sh" "$MAC_LANE"
  WARD_SERVER="$MAC_LANE/ward/ward-server.mjs"
fi
[ -n "$WARD_SERVER" ] && [ -f "$WARD_SERVER" ] || { echo "missing --ward-server (or --mac-lane) staged ward-server.mjs" >&2; exit 2; }
[ -n "$OUT_DIR" ] || { echo "missing --out-dir DIR" >&2; exit 2; }
mkdir -p "$OUT_DIR/logs"

run_arm() {
  label=$1; attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label attempt=$attempt ==="
    if [ "$MATCHED" = "1" ]; then
      ( node "$ISO/encode-isolation.mjs" \
          --ward-server "$WARD_SERVER" --arm "$label" --rate 90 \
          --bitrate-mbps 12 --yaw-deg "$YAW_DEG" --max-sec "$MAX_SEC" \
          --cache-frames "$CACHE_FRAMES" --warmup-pairs "$WARMUP_PAIRS" \
          --matched-sequence --seq-frames "$SEQ_FRAMES" --park-slot "$PARK_SLOT" \
          --png-out "$OUT_DIR/$label/parked.png" --out-dir "$OUT_DIR/$label" \
          --jsonl "$OUT_DIR/logs/$label.jsonl" \
      ) > "$OUT_DIR/logs/$label.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
    else
      ( node "$ISO/encode-isolation.mjs" \
          --ward-server "$WARD_SERVER" --arm "$label" --rate 90 \
          --bitrate-mbps 12 --yaw-deg "$YAW_DEG" --max-sec "$MAX_SEC" \
          --cache-frames "$CACHE_FRAMES" --warmup-pairs "$WARMUP_PAIRS" \
          --out-dir "$OUT_DIR/$label" \
          --jsonl "$OUT_DIR/logs/$label.jsonl" \
      ) > "$OUT_DIR/logs/$label.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
    fi
    echo "arm $label attempt $attempt rc=$rc (log $OUT_DIR/logs/$label.attempt$attempt.log)"
    if [ "$rc" -eq 0 ]; then break; fi
    if [ "$attempt" -ge 2 ]; then echo "arm $label failed after retry" >&2; return "$rc"; fi
    sleep 5
  done
}

for arm in $ARMS; do run_arm "$arm"; done

python3 - "$OUT_DIR" "$ARMS" <<'EOF' || echo "summary advisory only (see per-arm summary-*.json)"
import json, pathlib, sys
out, arms = pathlib.Path(sys.argv[1]), sys.argv[2].split()
rows = []
for label in arms:
    p = out / label / ("summary-%s.json" % label)
    try:
        rows.append({"arm": label, "summary": json.loads(p.read_text())})
    except Exception as e:
        rows.append({"arm": label, "error": str(e)})
def get(r, *ks):
    v = r.get("summary") or {}
    for k in ks: v = (v or {}).get(k) if isinstance(v, dict) else None
    return v
print(json.dumps({"scope": "mac-encode-isolation-ab", "order": arms, "arms": [
    {"arm": r["arm"],
     "valid": get(r, "valid"),
     "matchedSequence": get(r, "config", "matchedSequence"),
     "admittedPostWarmup": get(r, "counts", "admittedPostWarmup"),
     "bytesL": get(r, "counts", "bytesL"),
     "bytesR": get(r, "counts", "bytesR"),
     "backpressureSkips": get(r, "counts", "backpressureSkips"),
     "spanMs": get(r, "elapsedMs"),
     "admittedPerSec": get(r, "rates", "admittedPerSec"),
     "laterEyeP95": get(r, "statsPostWarmup", "laterEyeMs", "p95"),
     } for r in rows]}, indent=1))
EOF

echo "done arms=$ARMS out=$OUT_DIR"
echo "compare $OUT_DIR/live/summary-live.json vs $OUT_DIR/cached/summary-cached.json statsPostWarmup.laterEyeMs/callbackLMs/callbackRMs (post-warmup only) + limits[] before any causal claim"
