#!/bin/zsh
# A27 clinic capture: run-clinic-a27.sh <nurse|robert> <legacy|advanced|advanced-pigment|advanced-hdri> <viewsCsv>
#   advanced-pigment-mode patches the ED fixture TEST pigment (exact-byte backup restored on exit, never git checkout)
#   advanced-hdri copies the studio HDRI into public/ only if absent (removed on exit only if this job created it)
# Env: A28_EVIDENCE_DIR, A28_OUT, A28_FREEZE_EXPORT=1, A28_GUIDES_BIN=<abs bin>, A28_MATCHED_RT=1,
#      A28_CONTROLS=none|basic|full, A28_FLEX_DEG, A28_HDRI_SRC, A28_VIEWPORT_W/H, A28_LANDMARKS
set -u
SCRIPT_DIR="${0:A:h}"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
E="${A28_EVIDENCE_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r28}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
mkdir -p "$E"

if [ "${1:-}" = "smoke" ]; then
  pnpm exec tsx "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/live-clinic-a28.mts" >/dev/null 2>&1
  rc=$?
  if [ "$rc" = "2" ]; then echo "SMOKE_OK live-clinic-a27 startup validation exit=2 (usage)"; exit 0; fi
  echo "SMOKE_FAIL exit=$rc"; exit 1
fi

SLUG="${1:?}"; MODE="${2:?}"; VIEWS="${3:?}"
if [ "$SLUG" = nurse ]; then
  VAR=$P/r20/new-N; STEM=mpfb-clinical-nurse-adult; CAMJSON="${A28_CAMJSON:-$P/r20/clinic-camera-nurse.json}"; LM=$P/r20/landmarks-nurse.json
elif [ "$SLUG" = robert ]; then
  VAR=$P/r21/new-R; STEM=mpfb-gown-ed-robert-hayes; CAMJSON="${A28_CAMJSON:-$P/r21/clinic-camera-robert-adj3.json}"; LM=$P/r21/landmarks-robert.json
else echo "bad slug $SLUG"; exit 1; fi
case "$MODE" in
  legacy) SHADING=legacy; EXTRA_QS="${A28_EXTRA_QS:-}"; CONTROLS="${A28_CONTROLS:-none}";;
  advanced) SHADING=advanced; EXTRA_QS="${A28_EXTRA_QS:-}"; CONTROLS="${A28_CONTROLS:-basic}";;
  advanced-pigment) SHADING=advanced; EXTRA_QS="${A28_EXTRA_QS:-}"; CONTROLS="${A28_CONTROLS:-basic}";;
  advanced-hdri) SHADING=advanced; EXTRA_QS="&hairEnv=studio${A28_EXTRA_QS:+&}${A28_EXTRA_QS:-}"; CONTROLS="${A28_CONTROLS:-none}";;
  *) echo "bad mode $MODE"; exit 1;;
esac
OUT="${A28_OUT:-$E/clinic-${SLUG}-${MODE}}"
HDRI_REL="apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
HDRI_SRC="${A28_HDRI_SRC:-/Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr}"
FIXTURE="packages/openclinxr/scenario-fixtures/src/ed-chest-pain-mod.ts"
FIXTURE_BAK=""
CREATED_HDRI=0
restore_all() {
  mise exec -- python3 $P/r21/restore_shipped.py > "$E/restore-${SLUG}-${MODE}.txt" 2>&1 || true
  if [ -n "$FIXTURE_BAK" ] && [ -f "$FIXTURE_BAK" ]; then
    cp "$FIXTURE_BAK" "$FIXTURE" && pnpm --filter @openclinxr/scenario-fixtures build >/dev/null 2>&1 || true
    echo "fixture restored from exact pre-run backup $FIXTURE_BAK" >> "$E/restore-${SLUG}-${MODE}.txt"
  fi
  if [ "$CREATED_HDRI" = "1" ]; then rm -f "$HDRI_REL"; rmdir "apps/ui-xr/public/cagematch/kevin-parity" 2>/dev/null || true; rmdir "apps/ui-xr/public/cagematch" 2>/dev/null || true; fi
}
trap restore_all EXIT

if [ "$MODE" = advanced-pigment ]; then
  FIXTURE_BAK="$E/backup-ed-chest-pain-mod.ts.pre-a28-${SLUG}-pigment"
  cp "$FIXTURE" "$FIXTURE_BAK" || exit 1
  echo "fixture backup: $FIXTURE_BAK sha256=$(shasum -a 256 "$FIXTURE_BAK" | cut -d' ' -f1)"
  mise exec -- python3 "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/a26-patch-pigment-fixture.py" || exit 1
  pnpm --filter @openclinxr/scenario-fixtures build >/dev/null 2>&1 || exit 1
  echo "pigment fixture patched + dist rebuilt (exact backup restored on exit)"
fi
if [ "$MODE" = advanced-hdri ]; then
  if [ ! -e "$HDRI_REL" ]; then
    mkdir -p "apps/ui-xr/public/cagematch/kevin-parity"
    cp "$HDRI_SRC" "$HDRI_REL" || exit 1
    CREATED_HDRI=1; echo "created temporary HDRI copy (removed on exit)"
  fi
fi
mise exec -- python3 $P/r21/install_candidate.py "$VAR" || exit 1
A28_FLEX_DEG="${A28_FLEX_DEG:-0}" A28_MOTION_FRAMES="${A28_MOTION_FRAMES:-0}" CLINIC_CAMJSON="$CAMJSON" LANDMARKS_JSON="$LM" A28_VIEWS="$VIEWS" \
  A28_SHADING="$SHADING" A28_EXTRA_QS="$EXTRA_QS" A28_CONTROLS="$CONTROLS" \
  A28_HIDE_SCALP="${A28_HIDE_SCALP:-${A29_HIDE_SCALP:-0}}" A28_SCALP_ONLY="${A28_SCALP_ONLY:-${A29_SCALP_ONLY:-0}}" \
  A28_FREEZE_EXPORT="${A28_FREEZE_EXPORT:-0}" A28_GUIDES_BIN="${A28_GUIDES_BIN:-}" \
  A32_EXPORT="${A32_EXPORT:-0}" A32_DEPTH_MASK="${A32_DEPTH_MASK:-0}" A33_DEPTH_DEMO="${A33_DEPTH_DEMO:-0}" \
  A28_MATCHED_RT="${A28_MATCHED_RT:-0}" A28_LANDMARKS="${A28_LANDMARKS:-1}" \
  A28_VIEWPORT_W="${A28_VIEWPORT_W:-1280}" A28_VIEWPORT_H="${A28_VIEWPORT_H:-1000}" \
  A28_SHOT_WAIT_MS="${A28_SHOT_WAIT_MS:-700}" \
  pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a28-clinic-${SLUG}-${MODE}" -- \
  pnpm exec tsx "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/live-clinic-a28.mts" "$OUT" ed_chest_pain_priority_v1 "$STEM" \
  > "$E/clinic-${SLUG}-${MODE}.log" 2>&1
RC=$?
echo "clinic ${SLUG} ${MODE} exit=$RC out=$OUT"
tail -n 12 "$E/clinic-${SLUG}-${MODE}.log" | cut -c1-400
exit $RC
