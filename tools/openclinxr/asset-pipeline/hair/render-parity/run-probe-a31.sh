#!/bin/zsh
# A31 S1 GPU OD probe captures (after the main batch): harness odview
# (uOdViewDebug) and runtime odmap (uDebugModeAdv=5) linear halfbins,
# same greyscale encoding 1-exp(-OD*0.35) along the view direction.
set -u
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r31
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
cd /Volumes/files/src/openclinxr/.claude/worktrees/hair-astra || exit 1
run_step() { echo "=== $* ==="; "$@"; echo "exit=$?"; }
for SLUG in nurse robert; do
  if [ "$SLUG" = nurse ]; then CAM=profile_p; else CAM=rear34; fi
  run_step env A27_EVIDENCE_DIR=$E A27_LABEL_SUFFIX=-a31 \
    A27_CANONICAL=$F/canonical-clinic-${SLUG}-a27.bin \
    A27_CAMJSON=$F/cameras-clinic-${SLUG}.json \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-harness-a27.sh $SLUG advanced-odprobe-env1024 $CAM
  run_step env A28_EVIDENCE_DIR=$E A28_LABEL_SUFFIX=-clinicreplay-a31 \
    zsh tools/openclinxr/asset-pipeline/hair/render-pararity/run-clinic-replay-a28.sh $SLUG appadvanced-cluster-odprobe-env1024 $CAM
done
echo "A31_PROBE_DONE"
