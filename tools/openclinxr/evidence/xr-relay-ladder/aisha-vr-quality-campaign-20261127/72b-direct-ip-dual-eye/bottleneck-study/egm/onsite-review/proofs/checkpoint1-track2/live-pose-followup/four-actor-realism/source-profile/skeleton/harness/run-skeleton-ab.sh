#!/bin/sh
# run-skeleton-ab.sh — bounded actual A/B for intra-actor skeleton sharing.
# Writes ONLY under source-profile/skeleton/harness/ (+ per-job TMPDIR overlays).
# No device launch here beyond what the coordinator owns; the offline worker
# MUST NOT run the device arms — use --cpu-preflight only (syntax + anchor
# audit on private temp copies, no stage of shared lanes, no server, no device).
# Serial headset use when the coordinator runs it; stock cleanup via
# run-ward-ladder.py; one startup retry per arm. Shell has no eval.
#
# Arms (same fixture, one change at a time):
#   actors4-stock  baseline:  four-actor + timed instrument + witness-only
#                  receipt (stock cloneFn bytes; counts unique Skeletons).
#   actors4-share  treatment: four-actor + timed instrument + skeleton-share
#                  import/wrapper staged in route (intra-actor Skeleton dedupe
#                  + skeletonShare[] binding evidence + same census witness).
# Both arms: 1792x1792/eye, 4x requested, 12Mbps/eye, 90Hz request, exact30
# (queue3 + rxMatch + age30 + fastSubmitIndex), depth2, full live shadows
# 2048 stride2, dense-motion, phase-offset actors, 32s dwell, off-head proof.
#
# Reuse (no duplicate app/transport): hardware/stage.sh stages the private
# mac-lane + live witness copy; instrument/apply-timing-overlay.mjs provides
# the timed driver/mjs overlays; stock launch-fault + transport + ladder run
# the arms. This script only layers the skeleton ward-page overlay on top and
# stages the actual skeleton-share.mjs route file into the private lane.
#
# Usage:
#   sh run-skeleton-ab.sh --cpu-preflight
#   sh run-skeleton-ab.sh [actors4-stock actors4-share]   # coordinator, owns device
#   sh run-skeleton-ab.sh actors4-share                   # one-arm (serialize device)
set -eu
HARNESS=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SKEL=$(CDPATH= cd -- "$HARNESS/.." && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$SKEL/../.." && pwd)
HW=$FOUR_ACTOR/hardware
INSTR=$SKEL/../instrument
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
SEALED_CAMPAIGN=${SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}
SEALED_WARD=$SEALED_CAMPAIGN/72b-direct-ip-dual-eye/ward/ward.mjs
SEALED_QUEST=$SEALED_CAMPAIGN/71-quest3-max-reference/candidate/quest-direct.mjs
SHARE_MOD=$SKEL/skeleton-share.mjs
APPLIER=$HARNESS/apply-skeleton-overlay.mjs
FOUR_APPLIER=$FOUR_ACTOR/apply-overlay.mjs
TIMING_APPLIER=$INSTR/apply-timing-overlay.mjs

JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-skeleton-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "skeleton preflight: syntax + anchor audit (no device, no shared lanes)"
  node --check "$APPLIER"
  node --check "$SHARE_MOD"
  sh -n "$HARNESS/run-skeleton-ab.sh"
  node --check "$TIMING_APPLIER"
  [ -f "$SEALED_WARD" ] && [ -f "$SEALED_QUEST" ] && [ -f "$FOUR_APPLIER" ] || { echo "missing sealed input" >&2; exit 2; }
  # Reconstruct ward.mjs.4 exactly as stage.sh would, in private temp only.
  cp "$SEALED_WARD" "$JOB_TMP/ward.mjs.4"
  cp "$SEALED_QUEST" "$JOB_TMP/quest-direct.mjs.4"
  node "$FOUR_APPLIER" --apply --ward "$JOB_TMP/ward.mjs.4" --quest "$JOB_TMP/quest-direct.mjs.4" >/dev/null
  node "$APPLIER" --check --in "$JOB_TMP/ward.mjs.4"
  node "$APPLIER" --mode baseline --in "$JOB_TMP/ward.mjs.4" --out "$JOB_TMP/ward.mjs.stock"
  node "$APPLIER" --mode share --in "$JOB_TMP/ward.mjs.4" --out "$JOB_TMP/ward.mjs.share"
  cp "$JOB_TMP/ward.mjs.stock" "$JOB_TMP/ward.mjs.stock.check.mjs"
  cp "$JOB_TMP/ward.mjs.share" "$JOB_TMP/ward.mjs.share.check.mjs"
  node --check "$JOB_TMP/ward.mjs.stock.check.mjs"
  node --check "$JOB_TMP/ward.mjs.share.check.mjs"
  [ "$(grep -c "SKELETON-SHARE-V1" "$JOB_TMP/ward.mjs.stock")" = "1" ] || { echo "baseline flag drift" >&2; exit 1; }
  [ "$(grep -c "SKELETON-SHARE-V1" "$JOB_TMP/ward.mjs.share")" = "3" ] || { echo "share flag drift" >&2; exit 1; }
  grep -q "withIntraActorSkeletonShare" "$JOB_TMP/ward.mjs.share" || { echo "share wrapper lost" >&2; exit 1; }
  if grep -q "withIntraActorSkeletonShare" "$JOB_TMP/ward.mjs.stock"; then echo "baseline contaminated" >&2; exit 1; fi
  grep -q "skeletonWitness" "$JOB_TMP/ward.mjs.stock" || { echo "baseline witness lost" >&2; exit 1; }
  grep -q "skeletonWitness" "$JOB_TMP/ward.mjs.share" || { echo "share witness lost" >&2; exit 1; }
  for f in "$JOB_TMP/ward.mjs.stock" "$JOB_TMP/ward.mjs.share"; do
    grep -q "antialias: true," "$f" || { echo "AA setting drift in $f" >&2; exit 1; }
    grep -q "configureShadows(2048, 2, false)" "$f" || { echo "shadow setting drift in $f" >&2; exit 1; }
    grep -q "scene.applySourceAA(4);" "$f" || { echo "sourceAA setting drift in $f" >&2; exit 1; }
    grep -q "cloneActor: (o) => fourActor(o)" "$f" || { echo "four-actor hook drift in $f" >&2; exit 1; }
  done
  echo "SKELETON_CPU_PREFLIGHT_OK"
  exit 0
fi

ARMS="actors4-stock actors4-share"
if [ "$#" -gt 0 ]; then
  ARMS=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      actors4-stock|actors4-share) ARMS="$ARMS $1" ;;
      *) echo "unknown arm $1 (want actors4-stock|actors4-share)" >&2; exit 2 ;;
    esac
    shift
  done
  ARMS=$(echo "$ARMS" | sed 's/^ //')
fi
echo "skeleton=$SKEL job_tmp=$JOB_TMP arms=$ARMS"

sh "$HW/stage.sh"
PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
[ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }

# Timed overlays (private, per-job) — same instrument pattern as run-source-profile.sh.
mkdir -p "$JOB_TMP/timed"
cp "$LIVE/ward-encoded.mjs" "$JOB_TMP/timed/ward-encoded.mjs.stock"
cp "$LIVE/ward-encoded-driver.js" "$JOB_TMP/timed/ward-encoded-driver.js.stock"
node "$TIMING_APPLIER" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/timed/ward-encoded-driver.js"
node "$TIMING_APPLIER" --mjs-in "$LIVE/ward-encoded.mjs" --mjs-out "$JOB_TMP/timed/ward-encoded.mjs"
node --check "$JOB_TMP/timed/ward-encoded-driver.js"
node --check "$JOB_TMP/timed/ward-encoded.mjs"

# Skeleton ward pages (private, per-job): baseline witness-only + share treatment.
node "$APPLIER" --mode baseline --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.stock"
node "$APPLIER" --mode share --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.share"
cp "$JOB_TMP/ward.mjs.stock" "$JOB_TMP/ward.mjs.stock.check.mjs"
cp "$JOB_TMP/ward.mjs.share" "$JOB_TMP/ward.mjs.share.check.mjs"
node --check "$JOB_TMP/ward.mjs.stock.check.mjs"
node --check "$JOB_TMP/ward.mjs.share.check.mjs"

# Route the actual skeleton-share.mjs into the private lane server (both arms
# serve the file; only the share page imports it — one change at a time).
cp "$SHARE_MOD" "$MAC/ward/skeleton-share.mjs"
python3 - "$MAC/ward/ward-server.mjs" <<'EOF'
import sys
p = sys.argv[1]
src = open(p).read()
a = "'/four-actor-clone-hook.mjs': { file: path.join(HERE, 'four-actor-clone-hook.mjs'), contentType: 'text/javascript' },"
assert src.count(a) == 1, "skeleton route anchor drift"
src = src.replace(a, a + "\n    '/skeleton-share.mjs': { file: path.join(HERE, 'skeleton-share.mjs'), contentType: 'text/javascript' },")
open(p, "w").write(src)
EOF
node --check "$MAC/ward/ward-server.mjs"
grep -q "'/skeleton-share.mjs'" "$MAC/ward/ward-server.mjs" || { echo "route patch missing" >&2; exit 1; }

run_arm() {
  label=$1; wardfile=$2
  cp "$wardfile" "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward-server.mjs"
  grep -q "fourActor" "$MAC/ward/ward.mjs" || { echo "four-actor base lost in $label" >&2; exit 1; }
  grep -q "skeletonWitness" "$MAC/ward/ward.mjs" || { echo "census witness missing in $label" >&2; exit 1; }
  case "$label" in
    *-share) grep -q "withIntraActorSkeletonShare" "$MAC/ward/ward.mjs" || { echo "treatment wrapper missing in $label" >&2; exit 1; } ;;
    *-stock) if grep -q "withIntraActorSkeletonShare" "$MAC/ward/ward.mjs"; then echo "control contaminated in $label" >&2; exit 1; fi ;;
  esac
  OUT=$EVIDENCE/runs/$label
  mkdir -p "$EVIDENCE/runs" "$EVIDENCE/logs"
  mkdir "$OUT"
  attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label attempt=$attempt wardfile=$(basename "$wardfile") ==="
    ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
      export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
      export Q72_FAULT_GWDIR="$FOLLOWUP/ward-encoded/transport"
      export Q72_FAULT_MJSDIR="$JOB_TMP/timed"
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
    actors4-stock) run_arm "$arm" "$JOB_TMP/ward.mjs.stock" ;;
    actors4-share) run_arm "$arm" "$JOB_TMP/ward.mjs.share" ;;
  esac
done

# Compact result: batch paths + skeleton evidence where the ladder schema carries it.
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
                if k in ("skeletonWitness", "skeletonShare", "fourActor", "srcTiming"):
                    found[k] = v
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    for _, b in blobs:
        walk(b)
    row["files"] = len(blobs)
    for k in ("skeletonWitness", "skeletonShare", "srcTiming"):
        if k in found:
            row[k] = found[k]
    rows.append(row)
out.write_text(json.dumps({"scope": "skeleton-actual-ab", "arms": rows}, indent=1) + "\n")
print(json.dumps({"scope": "skeleton-actual-ab", "arms": rows}, indent=1))
EOF

echo "done arms=$ARMS"
echo "batches under $EVIDENCE/runs/ logs under $EVIDENCE/logs/ summary $SUMMARY"
echo "next: coordinator compares harness/runs/actors4-stock vs harness/runs/actors4-share skeletonWitness perActorSkeletonCounts + skeletonShare binding receipts with instrument/analyze-timing.py patterns (kickToSubmit/renderMs p95 + GL GPU p95) before any promotion"
