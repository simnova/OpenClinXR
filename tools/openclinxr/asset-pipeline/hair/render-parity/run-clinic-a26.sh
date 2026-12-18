#!/bin/zsh
# A26 clinic capture: $1=SLUG $2=MODE $3=VIEWS_CSV
# MODE: legacy | advanced | advanced-pigment | advanced-hdri
# advanced-* also captures in-session controls (noshadow/notrans uniforms).
set -u
E="${A26_EVIDENCE_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r26}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
SLUG="${1:?}"; MODE="${2:?}"; VIEWS="${3:?}"
if [ "$SLUG" = nurse ]; then
  VAR=$P/r20/new-N; STEM=mpfb-clinical-nurse-adult; CAMJSON=$P/r20/clinic-camera-nurse.json; LM=$P/r20/landmarks-nurse.json
elif [ "$SLUG" = robert ]; then
  VAR=$P/r21/new-R; STEM=mpfb-gown-ed-robert-hayes; CAMJSON=$P/r21/clinic-camera-robert-adj3.json; LM=$P/r21/landmarks-robert.json
else echo bad slug; exit 1; fi
case "$MODE" in
  legacy) SHADING=legacy; EXTRA_QS=""; CONTROLS=0;;
  advanced) SHADING=advanced; EXTRA_QS=""; CONTROLS=1;;
  advanced-pigment) SHADING=advanced; EXTRA_QS=""; CONTROLS=1;;
  advanced-hdri) SHADING=advanced; EXTRA_QS="&hairEnv=studio"; CONTROLS="${A26_CONTROLS:-1}";;
  *) echo bad mode; exit 1;;
esac
OUT="$E/clinic-${SLUG}-${MODE}"
HDRI_REL="apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
CREATED_HDRI=0
restore_all() {
  mise exec -- python3 $P/r21/restore_shipped.py > "$E/restore-${SLUG}-${MODE}.txt" 2>&1 || true
  git checkout -- packages/openclinxr/scenario-fixtures/src/ed-chest-pain-mod.ts 2>/dev/null || true
  pnpm --filter @openclinxr/scenario-fixtures build >/dev/null 2>&1 || true
  if [ "$CREATED_HDRI" = "1" ]; then rm -f "$HDRI_REL"; rmdir "apps/ui-xr/public/cagematch/kevin-parity" 2>/dev/null || true; rmdir "apps/ui-xr/public/cagematch" 2>/dev/null || true; fi
}
trap restore_all EXIT
if [ "$MODE" = advanced-pigment ]; then
  mise exec -- python3 "$E/work/patch_pigment_fixture.py" || exit 1
  pnpm --filter @openclinxr/scenario-fixtures build >/dev/null 2>&1 || exit 1
  echo "pigment fixture patched + scenario-fixtures dist rebuilt (restored on exit)"
fi
if [ "$MODE" = advanced-hdri ]; then
  if [ ! -e "$HDRI_REL" ]; then
    mkdir -p "apps/ui-xr/public/cagematch/kevin-parity"
    cp /Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr "$HDRI_REL" || exit 1
    CREATED_HDRI=1; echo "created temporary HDRI copy (removed on exit)"
  fi
fi
mise exec -- python3 $P/r21/install_candidate.py "$VAR" || exit 1
A13_FLEX_DEG="${A26_FLEX_DEG:-0}" CLINIC_CAMJSON="$CAMJSON" LANDMARKS_JSON="$LM" A18_VIEWS="$VIEWS" \
  A26_SHADING="$SHADING" A26_EXTRA_QS="$EXTRA_QS" A26_CONTROLS="$CONTROLS" \
  A26_VIEWPORT_W="${A26_VIEWPORT_W:-1280}" A26_VIEWPORT_H="${A26_VIEWPORT_H:-1000}" A26_DSF="${A26_DSF:-1}" \
  A26_READPIXELS="${A26_READPIXELS:-0}" A26_SHOT_WAIT_MS="${A26_SHOT_WAIT_MS:-700}" \
  pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a26-clinic-${SLUG}-${MODE}" -- \
  pnpm exec tsx "$E/live-clinic-a26.mts" "$OUT" ed_chest_pain_priority_v1 "$STEM" \
  > "$E/clinic-${SLUG}-${MODE}.log" 2>&1
RC=$?
echo "clinic ${SLUG} ${MODE} exit=$RC out=$OUT"
tail -n 12 "$E/clinic-${SLUG}-${MODE}.log" | cut -c1-400
exit $RC
