#!/bin/zsh
# A38 V1 studio captures: projected4 direct + single10 secondary (unchanged),
# combined + direct-only + secondary-only + mask, both consumers, both actors,
# via A38_DIRECT_EXTINCTION=projected4 (parity-capture-a25 env plumbing).
# Serial; resumable on existing artifacts. V0 controls reused by hash from r35.
# A35/A36 controls are reused by hash in measurement, not recaptured.
set -u
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r38
export A38_DIRECT_EXTINCTION=projected4
unset A37_TRANSPORT_GRID
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
mkdir -p "$E" "$E/work"
cd /Volumes/files/src/openclinxr/.claude/worktrees/hair-astra || exit 1

fail() { echo "FAIL_CLOSED $1" >&2; exit 1; }
check_file() { [ -s "$1" ] || fail "missing/empty artifact $2 : $1"; }
VIEW_OF() { [ "$1" = nurse ] && echo profile_p || echo rear34; }

harness_cap() {
  local slug=$1 mode=$2 rel=$3
  local cam; cam=$(VIEW_OF $slug)
  local dir="$E/cap-${mode}-${slug}-a27-a38proj4-${cam}"
  if [ -s "$dir/$rel" ]; then echo "SKIP harness $slug $mode (exists)"; return 0; fi
  echo "=== harness $slug $mode ==="
  A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a38proj4 \
    A27_CANONICAL=$F/canonical-clinic-${slug}-a27.bin \
    A27_CAMJSON=$F/cameras-clinic-${slug}.json \
    A34_GROOM_JSON=$F/clinic-${slug}-advanced/guides-clinic.json A34_REQUIRE_GROOM=1 \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $slug $mode $cam \
    || fail "harness $slug $mode"
  check_file "$dir/$rel" "harness-$slug-$mode"
}
runtime_cap() {
  local slug=$1 mode=$2 rel=$3
  local cam; cam=$(VIEW_OF $slug)
  local dir="$E/cap-${mode}-${slug}-a28-clinicreplay-a38proj4-${cam}"
  if [ -s "$dir/$rel" ]; then echo "SKIP runtime $slug $mode (exists)"; return 0; fi
  echo "=== runtime $slug $mode ==="
  A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a38proj4 \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $slug $mode $cam \
    || fail "runtime $slug $mode"
  check_file "$dir/$rel" "runtime-$slug-$mode"
}

for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  harness_cap $SLUG advanced-a31combined-env1024 "linear-advanced-a31combined-env1024-${SLUG}-a27-a38proj4-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31combined-env1024 "linear-appadvanced-cluster-a31combined-env1024-${SLUG}-a28-clinicreplay-a38proj4-${CAM}.halfbin"
  harness_cap $SLUG advanced-a31geometric-env1024 "linear-advanced-a31geometric-env1024-${SLUG}-a27-a38proj4-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31geometric-env1024 "linear-appadvanced-cluster-a31geometric-env1024-${SLUG}-a28-clinicreplay-a38proj4-${CAM}.halfbin"
  harness_cap $SLUG advanced-a31secondary-env1024 "linear-advanced-a31secondary-env1024-${SLUG}-a27-a38proj4-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31secondary-env1024 "linear-appadvanced-cluster-a31secondary-env1024-${SLUG}-a28-clinicreplay-a38proj4-${CAM}.halfbin"
  harness_cap $SLUG advanced-mask "linear-advanced-mask-${SLUG}-a27-a38proj4-${CAM}.halfbin"
  runtime_cap $SLUG appmask-env1024 "linear-appmask-env1024-${SLUG}-a28-clinicreplay-a38proj4-${CAM}.halfbin"
done
echo "A38_V1_STUDIO_CAPTURES_DONE"
