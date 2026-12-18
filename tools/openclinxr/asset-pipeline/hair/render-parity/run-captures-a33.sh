#!/bin/zsh
# A33 capture driver (serial; FAIL-CLOSED: first nonzero subprocess or
# missing/empty expected artifact aborts the driver with that exit code).
# Usage: run-captures-a33.sh <variant:b1|final> [beauty|full]
#   b1    = traversal-only beauty (studio harness+runtime combined, clinic
#           original both actors, clinic dark nurse). Geometry/masks are
#           unchanged from A32 (B0), so no mask captures.
#   final = full set: beauty + fresh masks + corrected depth masks (+demo)
#           + raw cluster-OD probes (RGBA = OD0..3, one capture per consumer).
set -u
VARIANT="${1:?variant b1|final required}"
MODESET="${2:-beauty}"
case "$VARIANT" in b1|final) ;; *) echo "bad variant $VARIANT" >&2; exit 2;; esac
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r33
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
mkdir -p "$E" "$E/work"
cd /Volumes/files/src/openclinxr/.claude/worktrees/hair-astra || exit 1
run_step() {
  echo "=== $* ==="
  "$@"
  local rc=$?
  if [ $rc -ne 0 ]; then echo "FAIL_CLOSED step exit=$rc : $*" >&2; exit $rc; fi
  echo "step exit=0"
}
check_file() {
  if [ ! -s "$1" ]; then echo "FAIL_CLOSED missing/empty artifact $2 : $1" >&2; exit 1; fi
}

# --- clinic beauty (original pigment, frozen cameras/guides) ---
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=none \
  A28_OUT=$E/clinic-nurse-a33${VARIANT} \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
check_file "$E/clinic-nurse-a33${VARIANT}/d0.75-profile_p-strand.png" nurse-clinic-beauty

run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_CAMJSON=$P/r21/clinic-camera-robert-adj3.json A28_CONTROLS=none \
  A28_OUT=$E/clinic-robert-a33${VARIANT} \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34
check_file "$E/clinic-robert-a33${VARIANT}/d0.75-rear34-strand.png" robert-clinic-beauty

# --- clinic dark pigment (nurse crown gate needs original AND dark) ---
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=none \
  A28_OUT=$E/clinic-nurse-a33${VARIANT}-dark \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced-pigment profile_p
check_file "$E/clinic-nurse-a33${VARIANT}-dark/d0.75-profile_p-strand.png" nurse-clinic-dark

# --- studio harness + runtime combined, both actors ---
for SLUG in nurse robert; do
  if [ "$SLUG" = nurse ]; then CAM=profile_p; else CAM=rear34; fi
  run_step env A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a33${VARIANT} \
    A27_CANONICAL=$F/canonical-clinic-${SLUG}-a27.bin \
    A27_CAMJSON=$F/cameras-clinic-${SLUG}.json \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $SLUG advanced-a31combined-env1024 $CAM
  check_file "$E/cap-advanced-a31combined-env1024-${SLUG}-a27-a33${VARIANT}-${CAM}/linear-advanced-a31combined-env1024-${SLUG}-a27-a33${VARIANT}-${CAM}.halfbin" ${SLUG}-harness-beauty
  run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a33${VARIANT} \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $SLUG appadvanced-cluster-a31combined-env1024 $CAM
  check_file "$E/cap-appadvanced-cluster-a31combined-env1024-${SLUG}-a28-clinicreplay-a33${VARIANT}-${CAM}/linear-appadvanced-cluster-a31combined-env1024-${SLUG}-a28-clinicreplay-a33${VARIANT}-${CAM}.halfbin" ${SLUG}-runtime-beauty
done

if [ "$MODESET" = full ]; then
  # --- fresh masks (final registration) ---
  for SLUG in nurse robert; do
    if [ "$SLUG" = nurse ]; then CAM=profile_p; else CAM=rear34; fi
    run_step env A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a33${VARIANT} \
      A27_CANONICAL=$F/canonical-clinic-${SLUG}-a27.bin \
      A27_CAMJSON=$F/cameras-clinic-${SLUG}.json \
      zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $SLUG advanced-mask $CAM
    check_file "$E/cap-advanced-mask-${SLUG}-a27-a33${VARIANT}-${CAM}/linear-advanced-mask-${SLUG}-a27-a33${VARIANT}-${CAM}.halfbin" ${SLUG}-harness-mask
    run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a33${VARIANT} \
      zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $SLUG appmask-env1024 $CAM
    check_file "$E/cap-appmask-env1024-${SLUG}-a28-clinicreplay-a33${VARIANT}-${CAM}/linear-appmask-env1024-${SLUG}-a28-clinicreplay-a33${VARIANT}-${CAM}.halfbin" ${SLUG}-runtime-mask
  done

  # --- robert scalp-hidden control (groove after-change profile) ---
  run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
    A28_CAMJSON=$P/r21/clinic-camera-robert-adj3.json A28_HIDE_SCALP=1 A28_CONTROLS=none \
    A28_OUT=$E/clinic-robert-a33${VARIANT}-scalphidden \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34
  check_file "$E/clinic-robert-a33${VARIANT}-scalphidden/d0.75-rear34-strand.png" robert-scalphidden

  # --- corrected native depth masks (faithful per-slot, A33 S0) ---
  run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
    A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=none \
    A28_MATCHED_RT=1 A32_DEPTH_MASK=1 A28_OUT=$E/clinic-nurse-a33${VARIANT}-depthmask \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
  check_file "$E/clinic-nurse-a33${VARIANT}-depthmask/matched-profile_p-5120.halfbin" nurse-depthmask

  run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
    A28_CAMJSON=$P/r21/clinic-camera-robert-adj3.json A28_CONTROLS=none \
    A28_MATCHED_RT=1 A32_DEPTH_MASK=1 A28_OUT=$E/clinic-robert-a33${VARIANT}-depthmask \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34
  check_file "$E/clinic-robert-a33${VARIANT}-depthmask/matched-rear34-5120.halfbin" robert-depthmask

  # --- depth-mask synthetic demonstration (nurse; quads pollute the mask,
  #     so this is a separate capture, never used as a coverage mask) ---
  run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
    A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=none \
    A28_MATCHED_RT=1 A32_DEPTH_MASK=1 A33_DEPTH_DEMO=1 A28_OUT=$E/clinic-nurse-a33${VARIANT}-depthdemo \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
  check_file "$E/clinic-nurse-a33${VARIANT}-depthdemo/matched-profile_p-5120.halfbin" nurse-depthdemo

  # --- direct / secondary isolation on nurse clinic (crown attribution):
  #     one session, CONTROLS=a33transport sets uTransportMode 1 then 2 ---
  run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
    A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=a33transport \
    A28_OUT=$E/clinic-nurse-a33${VARIANT}-transportiso \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
  check_file "$E/clinic-nurse-a33${VARIANT}-transportiso/d0.75-profile_p-strand-transportgeo.png" nurse-transportgeo
  check_file "$E/clinic-nurse-a33${VARIANT}-transportiso/d0.75-profile_p-strand-transportsec.png" nurse-transportsec

  # --- raw cluster-OD probes (RGBA=OD0..3), both consumers, both actors ---
  for SLUG in nurse robert; do
    if [ "$SLUG" = nurse ]; then CAM=profile_p; else CAM=rear34; fi
    run_step env A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a33${VARIANT} \
      A27_CANONICAL=$F/canonical-clinic-${SLUG}-a27.bin \
      A27_CAMJSON=$F/cameras-clinic-${SLUG}.json \
      zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $SLUG advanced-odrawprobe-env1024 $CAM
    check_file "$E/cap-advanced-odrawprobe-env1024-${SLUG}-a27-a33${VARIANT}-${CAM}/linear-advanced-odrawprobe-env1024-${SLUG}-a27-a33${VARIANT}-${CAM}.halfbin" ${SLUG}-harness-odraw
    run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a33${VARIANT} \
      zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $SLUG appadvanced-cluster-odrawprobe-env1024 $CAM
    check_file "$E/cap-appadvanced-cluster-odrawprobe-env1024-${SLUG}-a28-clinicreplay-a33${VARIANT}-${CAM}/linear-appadvanced-cluster-odrawprobe-env1024-${SLUG}-a28-clinicreplay-a33${VARIANT}-${CAM}.halfbin" ${SLUG}-runtime-odraw
  done
fi

echo "A33_CAPTURES_${VARIANT}_DONE"
