#!/bin/sh
# run-quality-ab.sh — bounded static A/B screenshot comparison (visual-lab/).
# Writes ONLY under source-profile/visual-lab/ (+ per-job TMPDIR overlays).
# The offline worker MUST run --cpu-preflight only (parse/checks/staging
# audit, no browser/GPU). The coordinator owns headed runs (serial, one
# Chrome at a time); each shot starts its own in-process Ward server on an
# ephemeral loopback port + ephemeral CDP port, with cleanup traps — no
# reserved-port conflicts, no persistent servers.
#
# Arms (same fixture, one change at a time; all 1792x1792/eye, 4x, full Ward,
# same independently-phased 4 rigs, fixed poses/times/frames):
#   base        control:   staged four-actor ward.mjs.4 served as ward.mjs
#   resolve-noaa treatment: + resolve/apply-resolve-overlay.mjs (default AA off)
#   skeleton-*  treatment: explicit variant file via SKELETON_MJS (skeleton
#               worker owns the staging helper; skipped with a note if absent)
# Poses (fixed, deterministic, 2+): POSES="a b" with per-pose body/speech/yaw/
# frame below; plus a repeat of pose a on base for the stability floor.
#
# Gating (applied by this script, reported not invented):
#   repeat base.a vs base.a-repeat BIT_EXACT -> variant must be BIT_EXACT.
#   repeat MEASURES noise -> variant deltas reported vs the floor, no promotion
#   recommendation from this script (coordinator decides with resolve/skeleton
#   lanes). No performance claims from screenshots, ever.
#
# Usage:
#   sh run-quality-ab.sh --cpu-preflight
#   SKELETON_MJS=/path/to/ward.mjs.sksh POSES="a b" sh run-quality-ab.sh [base [resolve-noaa [skeleton]]]
set -eu
LAB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$LAB/../.." && pwd)
HW=$FOUR_ACTOR/hardware
RESOLVE=$LAB/../resolve
SKELETON=$LAB/../skeleton
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
SEALED_CAMPAIGN=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127

PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-visual-lab-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

# Fixed pose table: body/speech seconds (sealed clip range; speech < 3.2 cue
# range), yaw from the live yaw-cycle family, fixed frame per pose (the sealed
# top-strip marker bits are frame-derived, so frames must match across arms).
pose_params() {
  case "$1" in
    a) echo "1.9 1.1 0 1001" ;;
    b) echo "2.7 2.4 -4 1002" ;;
    *) echo "run-quality-ab: unknown pose $1" >&2; exit 2 ;;
  esac
}

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "visual-lab preflight: syntax + anchor audit (no browser/GPU/device)"
  node --check "$LAB/quality-driver.js"
  node --check "$LAB/quality-shot.mjs"
  python3 -m py_compile "$LAB/compare-shots.py"
  sh -n "$LAB/run-quality-ab.sh"
  python3 "$LAB/compare-shots.py" --self-test
  sh "$HW/stage.sh" >&2
  [ -f "$MAC/ward/ward.mjs.4" ] && [ -f "$MAC/ward/ward-server.mjs" ] || { echo "stage failed" >&2; exit 1; }
  node --check "$MAC/ward/ward-server.mjs"
  grep -q "fourActor" "$MAC/ward/ward.mjs.4" || { echo "four-actor base lost" >&2; exit 1; }
  grep -q "applySourceAA(4)" "$MAC/ward/ward.mjs.4" || { echo "offscreen 4x call lost" >&2; exit 1; }
  grep -q "actualSamples !== 4" "$MAC/ward/ward.mjs.4" || { echo "4x fail-closed guard lost" >&2; exit 1; }
  grep -q "configureShadows(2048, 2, false)" "$MAC/ward/ward.mjs.4" || { echo "shadow call lost" >&2; exit 1; }
  node "$LAB/quality-shot.mjs" --help >/dev/null
  node "$LAB/quality-shot.mjs" --ward-server "$MAC/ward/ward-server.mjs" \
    --body-time 1.9 --speech-time 1.1 --frame 1001 --pose a --label pre \
    --out-dir "$JOB_TMP" --preflight
  if [ -f "$RESOLVE/apply-resolve-overlay.mjs" ]; then
    node "$RESOLVE/apply-resolve-overlay.mjs" --check --in "$MAC/ward/ward.mjs.4"
    node "$RESOLVE/apply-resolve-overlay.mjs" --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.noaa"
    cp "$JOB_TMP/ward.mjs.noaa" "$JOB_TMP/ward-noaa-check.mjs"
    node --check "$JOB_TMP/ward-noaa-check.mjs"
    ! grep -q "antialias: true," "$JOB_TMP/ward.mjs.noaa" || { echo "leftover antialias:true" >&2; exit 1; }
  else
    echo "note: resolve applier absent; resolve-noaa arm will skip"
  fi
  if [ -n "${SKELETON_MJS:-}" ]; then
    [ -f "$SKELETON_MJS" ] || { echo "SKELETON_MJS missing: $SKELETON_MJS" >&2; exit 1; }
    node --check "$SKELETON_MJS"
  else
    echo "note: SKELETON_MJS unset; skeleton arm will skip"
  fi
  echo "VISUAL_LAB_CPU_PREFLIGHT_OK"
  exit 0
fi

ARMS="${*:-base resolve-noaa skeleton}"
POSES="${POSES:-a b}"
OUT=$LAB/runs/ab-$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$LAB/runs" "$LAB/logs" "$OUT/shots"
LOG=$LAB/logs/ab-$(date -u +%Y%m%dT%H%M%SZ).log
echo "lab=$LAB out=$OUT arms=$ARMS poses=$POSES" | tee "$LOG"

sh "$HW/stage.sh" >&2
[ -d "$MAC/ward" ] || { echo "stage failed" >&2; exit 1; }

prepare_variant() {
  variant="$JOB_TMP/ward-shot.mjs"
  case "$1" in
    base) cp "$MAC/ward/ward.mjs.4" "$variant" ;;
    resolve-noaa)
      node "$RESOLVE/apply-resolve-overlay.mjs" --in "$MAC/ward/ward.mjs.4" --out "$variant" ;;
    skeleton)
      if [ -n "${SKELETON_MJS:-}" ]; then
        cp "$SKELETON_MJS" "$variant"
      else
        node "$SKELETON/harness/apply-skeleton-overlay.mjs" --mode share \
          --in "$MAC/ward/ward.mjs.4" --out "$variant"
      fi
      cp "$SKELETON/skeleton-share.mjs" "$MAC/ward/skeleton-share.mjs"
      python3 - "$MAC/ward/ward-server.mjs" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
source = path.read_text()
anchor = "    '/four-actor-clone-hook.mjs':"
if "'/skeleton-share.mjs':" not in source:
    assert source.count(anchor) == 1
    route = "    '/skeleton-share.mjs': { file: path.join(HERE, 'skeleton-share.mjs'), contentType: 'text/javascript' },\n"
    path.write_text(source.replace(anchor, route + anchor))
PY
      ;;
    *) echo "unknown arm $1" >&2; exit 2 ;;
  esac
  # Freeze before the Ward's own warm draw so clone mixers never inherit
  # a different amount of startup wall time between static capture arms.
  python3 - "$variant" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
source = path.read_text()
anchor = "  await prepareAishaAssets(ACTOR_ROUTE);"
assert source.count(anchor) == 1
source = "import {setPreviewTime as freezeAtStartup} from '/aisha-scene.mjs';\n" + source.replace(
    anchor, anchor + "\n  freezeAtStartup(0, 0);",
)
path.write_text(source)
PY
  node --check "$variant"
  if [ -L "$MAC/ward/ward.mjs" ]; then unlink "$MAC/ward/ward.mjs"; fi
  cp "$variant" "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward-server.mjs"
  grep -q "fourActor" "$MAC/ward/ward.mjs" || { echo "four-actor base lost in $1" >&2; exit 1; }
  case "$1" in
    resolve-noaa) grep -q "RESOLVE-NOAA-V1" "$MAC/ward/ward.mjs" || { echo "treatment flag missing in $1" >&2; exit 1; } ;;
    base|skeleton) if grep -q "RESOLVE-NOAA-V1" "$MAC/ward/ward.mjs"; then echo "control contaminated in $1" >&2; exit 1; fi ;;
  esac
}

for arm in $ARMS; do
  prepare_variant "$arm" >>"$LOG" 2>&1 || continue
  for pose in $POSES; do
    set -- $(pose_params "$pose")
    echo "=== shot arm=$arm pose=$pose body=$1 speech=$2 yaw=$3 frame=$4 ===" | tee -a "$LOG"
    ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
      node "$LAB/quality-shot.mjs" --ward-server "$MAC/ward/ward-server.mjs" \
        --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws 6 \
        --frame "$4" --pose "$pose" --label "$arm" --out-dir "$OUT/shots" \
        ${VIEWS_JSON:+--views-json "$VIEWS_JSON"} \
    ) >>"$LOG" 2>&1
  done
done

# Stability floor: repeat pose a on the control arm (fresh browser + server).
if prepare_variant base >>"$LOG" 2>&1; then
  set -- $(pose_params a)
  ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
    node "$LAB/quality-shot.mjs" --ward-server "$MAC/ward/ward-server.mjs" \
      --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws 6 \
      --frame "$4" --pose a --label base-repeat --out-dir "$OUT/shots" \
      ${VIEWS_JSON:+--views-json "$VIEWS_JSON"} \
  ) >>"$LOG" 2>&1
fi

# Compare: stability first, then each variant vs control per pose.
mkdir -p "$OUT/compare"
python3 "$LAB/compare-shots.py" --a "$OUT/shots/base.a.png" --b "$OUT/shots/base-repeat.a.png" \
  --out "$OUT/compare/stability-base-a-vs-repeat.json" | tee -a "$LOG"
for arm in $ARMS; do
  case "$arm" in base) continue ;; esac
  for pose in $POSES; do
    [ -f "$OUT/shots/$arm.$pose.png" ] || { echo "SKIP missing $arm.$pose" | tee -a "$LOG"; continue; }
    python3 "$LAB/compare-shots.py" --a "$OUT/shots/base.$pose.png" --b "$OUT/shots/$arm.$pose.png" \
      --out "$OUT/compare/base-vs-$arm.$pose.json" | tee -a "$LOG"
  done
done

# Gating summary (rule only, no invented thresholds): bit-exact required for a
# variant pose iff the repeat baseline itself is bit-exact.
python3 - "$OUT/compare" <<'EOF'
import json, sys, glob, os
d = sys.argv[1]
def load(p):
    with open(p) as f: return json.load(f)
stab = load(os.path.join(d, "stability-base-a-vs-repeat.json"))
floor = stab["full"]["pixelsDiffer"]
print(f'stability base.a vs base-repeat.a: verdict={stab["verdict"]} pixelsDiffer={floor}')
stable = (floor == 0)
for p in sorted(glob.glob(os.path.join(d, "base-vs-*.json"))):
    r = load(p)
    name = os.path.basename(p)
    f = r["full"]
    if stable:
        gate = "REQUIRE_BIT_EXACT: " + ("HOLD" if f["pixelsDiffer"] == 0 else "VIOLATED")
    else:
        gate = f"NOISE_FLOOR floor={floor}: variant pixelsDiffer={f['pixelsDiffer']} (report only, coordinator decides)"
    print(f'{name}: verdict={r["verdict"]} pixelsDiffer={f["pixelsDiffer"]} frac={f["fracDiffer"]:.3g} '
          f'Rmax={f["perChannel"]["R"]["maxAbs"]} Gmax={f["perChannel"]["G"]["maxAbs"]} Bmax={f["perChannel"]["B"]["maxAbs"]} :: {gate}')
print("note: no performance claims from screenshots; timing/pacing owned by other lanes")
EOF

echo "done out=$OUT (log $LOG)"
