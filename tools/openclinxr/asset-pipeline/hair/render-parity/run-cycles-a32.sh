#!/bin/zsh
# A32 S2: frozen-clinic Cycles references (clinic-isolation + clinic-reference)
# for both actors at the locked 5120x4000 border render, seed 0. Samples are
# the one documented deviation forced by the round budget (48 spp CPU; the
# A27 studio references at 128 spp x2 seeds remain the photometric studio
# control and are reused, never overwritten).
set -u
E="${A32_EVIDENCE_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r32}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
B="$HOME/Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
SAMPLES="${A32_CYCLES_SAMPLES:-48}"
cd "$(git rev-parse --show-toplevel)" || exit 1
echo "START $(date -u +%FT%TZ) samples=$SAMPLES"
for SLUG in nurse robert; do
  if [ "$SLUG" = nurse ]; then
    VIEW=profile_p; GLB=apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb
  else
    VIEW=rear34; GLB=apps/ui-xr/public/generated-humanoids/mpfb-gown-ed-robert-hayes.glb
  fi
  EXPORT_DIR="$E/clinic-${SLUG}-a32/a32-export-${VIEW}"
  for MODE in clinic-isolation clinic-reference; do
    OUT="$E/cycles-${MODE}-${SLUG}-a32"
    echo "=== $MODE $SLUG view=$VIEW export=$EXPORT_DIR ==="
    EXTRA=()
    if [ "$MODE" = clinic-reference ]; then EXTRA=(--opaque-dir "$EXPORT_DIR"); fi
    pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a32-cycles-${MODE}-${SLUG}" -- \
      "$B" -b --factory-startup --python tools/openclinxr/asset-pipeline/hair/render-parity/cycles_reference.py -- \
        --glb "$GLB" --cameras "$E/work/cameras-clinic-${SLUG}-a32-5120.json" \
        --canonical "$F/canonical-clinic-${SLUG}-a27.bin" --subject "$SLUG" \
        --fibre-material "$P/r30/fibre-${SLUG}.json" --out "$OUT" \
        --samples "$SAMPLES" --seeds 0 --cameras-list "$VIEW" \
        --clinic-mode "$MODE" --clinic-spec "$EXPORT_DIR/export-manifest.json" "${EXTRA[@]}" \
        --border --coverage-scale 0.25 \
        > "$E/cycles-${MODE}-${SLUG}-a32.log" 2>&1
    echo "$MODE $SLUG exit=$?"
    tail -n 4 "$E/cycles-${MODE}-${SLUG}-a32.log" | cut -c1-400
  done
done
echo "END $(date -u +%FT%TZ)"
