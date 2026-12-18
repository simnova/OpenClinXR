#!/bin/zsh
# A30 S2: Cycles secondary-scattering ablation (fixture validation + region crops).
# Full-transport region crops are NOT rerendered: they are cropped from the
# verified A27 cached full frames in the measurement step.
set -u
E="${A30_EVIDENCE_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r30}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
B="$HOME/Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
HDRI="/Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
GLB_NURSE="apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb"
GLB_ROBERT="apps/ui-xr/public/generated-humanoids/mpfb-gown-ed-robert-hayes.glb"
cd "$(git rev-parse --show-toplevel)" || exit 1
echo "START $(date -u +%FT%TZ)"
for CASE in sparse dense; do
  for MODE in full first-event; do
    OUT="$E/cycles-fixture/$CASE-$MODE"
    echo "=== fixture $CASE $MODE ==="
    pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a30-cycles-fixture-$CASE-$MODE" -- \
      "$B" -b --factory-startup --python tools/openclinxr/asset-pipeline/hair/render-parity/cycles_reference.py -- \
        --glb "$GLB_NURSE" --hdri "$HDRI" --cameras "$E/cycles-fixture/cameras.json" \
        --canonical "$E/cycles-fixture/$CASE.bin" --subject nurse \
        --fibre-material "$E/fibre-nurse.json" --out "$OUT" \
        --samples 128 --seeds 0,1 --cameras-list fixture \
        --hide-body --black-background --transport-mode "$MODE" --skip-masks \
        > "$OUT.log" 2>&1
    echo "fixture $CASE $MODE exit=$?"
    tail -n 3 "$OUT.log" | cut -c1-300
  done
done

echo "=== nurse first-event regions ==="
pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a30-cycles-nurse-first" -- \
  "$B" -b --factory-startup --python tools/openclinxr/asset-pipeline/hair/render-parity/cycles_reference.py -- \
    --glb "$GLB_NURSE" --hdri "$HDRI" --cameras "$F/cameras-clinic-nurse-5120.json" \
    --canonical "$F/canonical-clinic-nurse-a27.bin" --subject nurse \
    --fibre-material "$E/fibre-nurse.json" --out "$E/cycles-ablation/nurse-first-event" \
    --samples 128 --seeds 0,1 --cameras-list profile_p \
    --hide-body --black-background --transport-mode first-event --skip-masks \
    --explicit-borders "nurse-upper:2184,1384,2856,1896;nurse-hanging:2384,2784,3056,3296" \
    > "$E/cycles-ablation-nurse-first.log" 2>&1
echo "nurse first-event exit=$?"
tail -n 5 "$E/cycles-ablation-nurse-first.log" | cut -c1-300

echo "=== robert first-event regions ==="
pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a30-cycles-robert-first" -- \
  "$B" -b --factory-startup --python tools/openclinxr/asset-pipeline/hair/render-parity/cycles_reference.py -- \
    --glb "$GLB_ROBERT" --hdri "$HDRI" --cameras "$F/cameras-clinic-robert-5120.json" \
    --canonical "$F/canonical-clinic-robert-a27.bin" --subject robert \
    --fibre-material "$E/fibre-robert.json" --out "$E/cycles-ablation/robert-first-event" \
    --samples 128 --seeds 0,1 --cameras-list rear34 \
    --hide-body --black-background --transport-mode first-event --skip-masks \
    --explicit-borders "robert-whorl:2464,1504,3056,2016;robert-lower:2304,2224,2896,2736" \
    > "$E/cycles-ablation-robert-first.log" 2>&1
echo "robert first-event exit=$?"
tail -n 5 "$E/cycles-ablation-robert-first.log" | cut -c1-300
echo "END $(date -u +%FT%TZ)"
