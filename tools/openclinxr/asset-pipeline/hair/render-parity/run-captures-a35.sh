#!/bin/zsh
# A35 capture driver (serial; FAIL-CLOSED; resumable: steps whose expected
# artifacts already exist are skipped).
#   C0 control = A34 final (broken runtime cluster OD) captures in r33 (world/local frames).
#   C1 isolation = direct-only (geometric) captures under the frame OD.
#   C2/final = combined captures (frame OD + frame secondary), both consumers.
set -u
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r35
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
mkdir -p "$E" "$E/work"
cd /Volumes/files/src/openclinxr/.claude/worktrees/hair-astra || exit 1

fail() { echo "FAIL_CLOSED $1" >&2; exit 1; }
check_file() { [ -s "$1" ] || fail "missing/empty artifact $2 : $1"; }

VIEW_OF() { [ "$1" = nurse ] && echo profile_p || echo rear34; }

harness_cap() {
  # harness_cap <slug> <mode> <expectedRelFile>
  local slug=$1 mode=$2 rel=$3
  local cam; cam=$(VIEW_OF $slug)
  local dir="$E/cap-${mode}-${slug}-a27-a35final-${cam}"
  if [ -s "$dir/$rel" ]; then echo "SKIP harness $slug $mode (exists)"; return 0; fi
  echo "=== harness $slug $mode ==="
  A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a35final \
    A27_CANONICAL=$F/canonical-clinic-${slug}-a27.bin \
    A27_CAMJSON=$F/cameras-clinic-${slug}.json \
    A34_GROOM_JSON=$F/clinic-${slug}-advanced/guides-clinic.json A34_REQUIRE_GROOM=1 \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $slug $mode $cam \
    || fail "harness $slug $mode"
  check_file "$dir/$rel" "harness-$slug-$mode"
  echo "step exit=0 harness $slug $mode"
}

runtime_cap() {
  # runtime_cap <slug> <mode> <expectedRelFile>
  local slug=$1 mode=$2 rel=$3
  local cam; cam=$(VIEW_OF $slug)
  local dir="$E/cap-${mode}-${slug}-a28-clinicreplay-a35final-${cam}"
  if [ -s "$dir/$rel" ]; then echo "SKIP runtime $slug $mode (exists)"; return 0; fi
  echo "=== runtime $slug $mode ==="
  A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a35final \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $slug $mode $cam \
    || fail "runtime $slug $mode"
  check_file "$dir/$rel" "runtime-$slug-$mode"
  echo "step exit=0 runtime $slug $mode"
}

clinic_cap() {
  # clinic_cap <slug> <modeParam> <outDirName> <expectedRelFile> [env assignments...]
  local slug=$1 mode=$2 outname=$3 rel=$4; shift 4
  local cam; cam=$(VIEW_OF $slug)
  local dir="$E/$outname"
  if [ -s "$dir/$rel" ]; then echo "SKIP clinic $slug $mode $outname (exists)"; return 0; fi
  echo "=== clinic $slug $mode $outname ==="
  env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-${slug}-advanced/guides-clinic.bin \
    A28_CAMJSON=$([ "$slug" = nurse ] && echo $F/clinic-camera-nurse-a27.json || echo $P/r21/clinic-camera-robert-adj3.json) \
    A28_CONTROLS=none A28_OUT=$dir "$@" \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh $slug $mode $cam \
    || fail "clinic $slug $mode $outname"
  check_file "$dir/$rel" "clinic-$slug-$mode-$outname"
  echo "step exit=0 clinic $slug $mode $outname"
}

# --- studio combined (final C2) both consumers ---
for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  harness_cap $SLUG advanced-a31combined-env1024 "linear-advanced-a31combined-env1024-${SLUG}-a27-a35final-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31combined-env1024 "linear-appadvanced-cluster-a31combined-env1024-${SLUG}-a28-clinicreplay-a35final-${CAM}.halfbin"
done

# --- studio direct-only (C1 isolation: frame OD, no secondary) ---
for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  harness_cap $SLUG advanced-a31geometric-env1024 "linear-advanced-a31geometric-env1024-${SLUG}-a27-a35final-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31geometric-env1024 "linear-appadvanced-cluster-a31geometric-env1024-${SLUG}-a28-clinicreplay-a35final-${CAM}.halfbin"
done

# --- studio secondary-only ---
for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  harness_cap $SLUG advanced-a31secondary-env1024 "linear-advanced-a31secondary-env1024-${SLUG}-a27-a35final-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31secondary-env1024 "linear-appadvanced-cluster-a31secondary-env1024-${SLUG}-a28-clinicreplay-a35final-${CAM}.halfbin"
done

# --- fresh masks (registration) ---
for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  harness_cap $SLUG advanced-mask "linear-advanced-mask-${SLUG}-a27-a35final-${CAM}.halfbin"
  runtime_cap $SLUG appmask-env1024 "linear-appmask-env1024-${SLUG}-a28-clinicreplay-a35final-${CAM}.halfbin"
done

# --- raw OD probes (resolved diagnostic, retained from A33) ---
for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  harness_cap $SLUG advanced-odrawprobe-env1024 "linear-advanced-odrawprobe-env1024-${SLUG}-a27-a35final-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-odrawprobe-env1024 "linear-appadvanced-cluster-odrawprobe-env1024-${SLUG}-a28-clinicreplay-a35final-${CAM}.halfbin"
  harness_cap $SLUG advanced-odraw3probe-env1024 "linear-advanced-odraw3probe-env1024-${SLUG}-a27-a35final-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-odraw3probe-env1024 "linear-appadvanced-cluster-odraw3probe-env1024-${SLUG}-a28-clinicreplay-a35final-${CAM}.halfbin"
done

# --- clinic original + exact dark, both actors (runtime) ---
for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  clinic_cap $SLUG advanced clinic-${SLUG}-a35final "d0.75-${CAM}-strand.png" A32_EXPORT=$([ "$SLUG" = nurse ] && echo 1 || echo 0)
  clinic_cap $SLUG advanced-pigment clinic-${SLUG}-a35final-dark "d0.75-${CAM}-strand.png"
done

# --- corrected depth masks + robert scalp-hidden + nurse transport isolation ---
clinic_cap nurse advanced clinic-nurse-a35final-depthmask "matched-profile_p-5120.halfbin" A28_MATCHED_RT=1 A32_DEPTH_MASK=1
clinic_cap robert advanced clinic-robert-a35final-depthmask "matched-rear34-5120.halfbin" A28_MATCHED_RT=1 A32_DEPTH_MASK=1
clinic_cap robert advanced clinic-robert-a35final-scalphidden "d0.75-rear34-strand.png" A28_HIDE_SCALP=1
clinic_cap nurse advanced clinic-nurse-a35final-transportiso "d0.75-profile_p-strand-transportgeo.png" A28_CONTROLS=a33transport

echo "A35_CAPTURES_DONE"
