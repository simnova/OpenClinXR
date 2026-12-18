#!/bin/zsh
# A31 recapture after the runtime GLSL declaration-order fix (runtime
# captures were black: transport uniforms declared after their uses).
# Runtime cluster replay (6) + clinic encounters (11) + GPU OD probe (4).
set -u
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r31
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
cd /Volumes/files/src/openclinxr/.claude/worktrees/hair-astra || exit 1
run_step() { echo "=== $* ==="; "$@"; echo "exit=$?"; }

for SLUG in nurse robert; do
  if [ "$SLUG" = nurse ]; then CAM=profile_p; else CAM=rear34; fi
  for MODE in appadvanced-cluster-a31geometric-env1024 appadvanced-cluster-a31secondary-env1024 appadvanced-cluster-a31combined-env1024; do
    run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a31 \
      zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $SLUG $MODE $CAM
  done
done

run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_CONTROLS=a30 A28_OUT=$E/clinic-nurse-resolved \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_CAMJSON=$F/clinic-camera-nurse-a27.json A28_CONTROLS=none A28_OUT=$E/clinic-nurse-resolved-rear \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced rear34
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_CONTROLS=none A28_OUT=$E/clinic-nurse-resolved-pigment \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced-pigment profile_p,rear34
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_HIDE_SCALP=1 A28_CONTROLS=none A28_OUT=$E/clinic-nurse-scalphidden \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-nurse-advanced/guides-clinic.bin \
  A28_SCALP_ONLY=1 A28_CONTROLS=none A28_OUT=$E/clinic-nurse-scalponly \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_CONTROLS=a30 A28_MOTION_FRAMES=5 A28_OUT=$E/clinic-robert-resolved \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34,crown
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_CONTROLS=none A28_OUT=$E/clinic-robert-resolved-pigment \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced-pigment rear34,crown
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_HIDE_SCALP=1 A28_CONTROLS=none A28_OUT=$E/clinic-robert-scalphidden \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34
run_step env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-robert-advanced/guides-clinic.bin \
  A28_SCALP_ONLY=1 A28_CONTROLS=none A28_OUT=$E/clinic-robert-scalponly \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34
run_step env A28_EVIDENCE_DIR=$E A28_FLEX_DEG=-12 A28_FREEZE_EXPORT=1 \
  A28_CONTROLS=none A28_OUT=$E/clinic-nurse-resolved-flex \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh nurse advanced profile_p
run_step env A28_EVIDENCE_DIR=$E A28_FLEX_DEG=-12 A28_FREEZE_EXPORT=1 \
  A28_CONTROLS=none A28_OUT=$E/clinic-robert-resolved-flex \
  zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh robert advanced rear34

# GPU OD probe (S1 shader evaluation check)
for SLUG in nurse robert; do
  if [ "$SLUG" = nurse ]; then CAM=profile_p; else CAM=rear34; fi
  run_step env A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a31 \
    A27_CANONICAL=$F/canonical-clinic-${SLUG}-a27.bin \
    A27_CAMJSON=$F/cameras-clinic-${SLUG}.json \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $SLUG advanced-odprobe-env1024 $CAM
  run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a31 \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-replay-a28.sh $SLUG appadvanced-cluster-odprobe-env1024 $CAM
done
echo "A31_RECAPTURE_DONE"
