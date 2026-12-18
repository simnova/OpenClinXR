#!/bin/zsh
# A32 Stage A capture driver (serial; skip-ahead safe). Fresh captures only:
# clinic beauty+frozen export first (validates S1 early), then studio
# harness/runtime combined+mask pairs, native depth masks, scalp-hidden.
# Every capture internally serializes through heavy-slot (a28-*/a27-* labels).
set -u
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r32
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
mkdir -p "$E" "$E/work"
cd /Volumes/files/src/openclinxr/.claude/worktrees/hair-astra || exit 1
run_step() { echo "=== $* ==="; "$@"; echo "exit=$?"; }

# --- S1 clinic beauty + frozen export (original pigment, frozen cameras) ---
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=none A32_EXPORT=1 \
  A28_OUT=$E/clinic-nurse-a32 \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p

run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_CONTROLS=none A32_EXPORT=1 A28_OUT=$E/clinic-robert-a32 \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34

# --- S4 scalp-hidden control (Robert groove) ---
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_HIDE_SCALP=1 A28_CONTROLS=none A28_OUT=$E/clinic-robert-a32-scalphidden \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34

# --- S3 studio pairs: harness combined + mask, runtime combined + mask ---
for SLUG in nurse robert; do
  if [ "$SLUG" = nurse ]; then CAM=profile_p; else CAM=rear34; fi
  run_step env A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a32 \
    A27_CANONICAL=$F/canonical-clinic-${SLUG}-a27.bin \
    A27_CAMJSON=$F/cameras-clinic-${SLUG}.json \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $SLUG advanced-a31combined-env1024 $CAM
  run_step env A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a32 \
    A27_CANONICAL=$F/canonical-clinic-${SLUG}-a27.bin \
    A27_CAMJSON=$F/cameras-clinic-${SLUG}.json \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $SLUG advanced-mask $CAM
  run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a32 \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $SLUG appadvanced-cluster-a31combined-env1024 $CAM
  run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a32 \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $SLUG appmask-env1024 $CAM
done

# --- S3 native encounter depth masks (white fibres + black opaque blockers) ---
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=none \
  A28_MATCHED_RT=1 A32_DEPTH_MASK=1 A28_OUT=$E/clinic-nurse-a32-depthmask \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p

run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_CONTROLS=none A28_MATCHED_RT=1 A32_DEPTH_MASK=1 \
  A28_OUT=$E/clinic-robert-a32-depthmask \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34

echo "A32_CAPTURES_DONE"
