#!/bin/zsh
# A37 phase8 studio captures: combined + direct-only + secondary-only +
# mask, both consumers, both actors, via A37_TRANSPORT_GRID=phase8
# (parity-capture-a25 env plumbing). Serial; resumable on existing artifacts.
# A35/A36 controls are reused by hash in measurement, not recaptured.
set -u
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r37
export A37_TRANSPORT_GRID=phase8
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
  local dir="$E/cap-${mode}-${slug}-a27-a37phase8-${cam}"
  if [ -s "$dir/$rel" ]; then echo "SKIP harness $slug $mode (exists)"; return 0; fi
  echo "=== harness $slug $mode ==="
  A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a37phase8 \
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
  local dir="$E/cap-${mode}-${slug}-a28-clinicreplay-a37phase8-${cam}"
  if [ -s "$dir/$rel" ]; then echo "SKIP runtime $slug $mode (exists)"; return 0; fi
  echo "=== runtime $slug $mode ==="
  A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a37phase8 \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $slug $mode $cam \
    || fail "runtime $slug $mode"
  check_file "$dir/$rel" "runtime-$slug-$mode"
}

for SLUG in nurse robert; do
  CAM=$(VIEW_OF $SLUG)
  harness_cap $SLUG advanced-a31combined-env1024 "linear-advanced-a31combined-env1024-${SLUG}-a27-a37phase8-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31combined-env1024 "linear-appadvanced-cluster-a31combined-env1024-${SLUG}-a28-clinicreplay-a37phase8-${CAM}.halfbin"
  harness_cap $SLUG advanced-a31geometric-env1024 "linear-advanced-a31geometric-env1024-${SLUG}-a27-a37phase8-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31geometric-env1024 "linear-appadvanced-cluster-a31geometric-env1024-${SLUG}-a28-clinicreplay-a37phase8-${CAM}.halfbin"
  harness_cap $SLUG advanced-a31secondary-env1024 "linear-advanced-a31secondary-env1024-${SLUG}-a27-a37phase8-${CAM}.halfbin"
  runtime_cap $SLUG appadvanced-cluster-a31secondary-env1024 "linear-appadvanced-cluster-a31secondary-env1024-${SLUG}-a28-clinicreplay-a37phase8-${CAM}.halfbin"
  harness_cap $SLUG advanced-mask "linear-advanced-mask-${SLUG}-a27-a37phase8-${CAM}.halfbin"
  runtime_cap $SLUG appmask-env1024 "linear-appmask-env1024-${SLUG}-a28-clinicreplay-a37phase8-${CAM}.halfbin"
done
echo "A37_STUDIO_CAPTURES_DONE"
