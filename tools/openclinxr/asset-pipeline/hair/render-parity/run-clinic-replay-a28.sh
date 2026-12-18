#!/bin/zsh
# A27 harness capture over the corrected canonical (browser matrix, clinic guides):
# run-harness-a27.sh <nurse|robert> <mode> <camsCsv>
#   mode: advanced-env1024 | advanced-mask | advanced-noshadow-env1024 | advanced-notrans-env1024 (+lobe via A28_LOBE_COUNT, default 128)
# Hair-only controlled fixture by default: hideBody + black background (A28_HIDE_BODY_ONLY/A28_BLACK_BG, set 0 to disable).
# Env: A28_EVIDENCE_DIR, A28_CANONICAL=<abs bin>, A28_CAMJSON=<abs json>, A28_FIBRE_RECORD=<abs json>
set -u
SCRIPT_DIR="${0:A:h}"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
E="${A28_EVIDENCE_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r28}"
A="${A28_A27_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r27}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
SLUG="${1:?}"; MODE="${2:?}"; CAMS="${3:?}"
case "$SLUG" in
  nurse) GLB=mpfb-clinical-nurse-adult.glb; VAR=$P/r20/new-N; CAMJSON="${A28_CAMJSON:-$A/cameras-clinic-nurse.json}"; CANON_DEFAULT=$A/canonical-clinic-nurse-a27.bin;;
  robert) GLB=mpfb-gown-ed-robert-hayes.glb; VAR=$P/r21/new-R; CAMJSON="${A28_CAMJSON:-$A/cameras-clinic-robert.json}"; CANON_DEFAULT=$A/canonical-clinic-robert-a27.bin;;
  *) echo "bad slug $SLUG"; exit 1;;
esac
STEM="${GLB%.glb}"
HDRI_REL="apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
HDRI_SRC="${A28_HDRI_SRC:-/Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr}"
CANON_REL="apps/ui-xr/public/generated-humanoids/a28-canonical-${SLUG}-$$.bin"
GUIDES_REL="apps/ui-xr/public/generated-humanoids/a28-guides-${SLUG}-$$.bin"
REPLAY_JSON="$E/clinic-replay-${SLUG}.json"
CREATED_HDRI=0
restore_all() {
  mise exec -- python3 $P/r21/restore_shipped.py > "$E/restore-harness-${SLUG}-${MODE}.txt" 2>&1 || true
  if [ "$CREATED_HDRI" = "1" ]; then rm -f "$HDRI_REL"; rmdir "apps/ui-xr/public/cagematch/kevin-parity" 2>/dev/null || true; rmdir "apps/ui-xr/public/cagematch" 2>/dev/null || true; fi
  rm -f "$CANON_REL" "$GUIDES_REL"
}
trap restore_all EXIT
if [ ! -e "$HDRI_REL" ]; then
  mkdir -p "apps/ui-xr/public/cagematch/kevin-parity"
  cp "$HDRI_SRC" "$HDRI_REL" || exit 1
  CREATED_HDRI=1; echo "created temporary HDRI copy (removed on exit)"
fi
mise exec -- python3 $P/r21/install_candidate.py "$VAR" || exit 1
CANON_SRC="${A28_CANONICAL:-$CANON_DEFAULT}"
cp "$CANON_SRC" "$CANON_REL" || exit 1
PROJ=1; [ "$SLUG" = robert ] && PROJ=0
cp "$A/clinic-${SLUG}-advanced/guides-clinic.bin" "$GUIDES_REL" || exit 1
mise exec -- python3 "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/a28-prep-clinic-replay.py" "$A/clinic-${SLUG}-advanced/guides-clinic.json" "$A/clinic-${SLUG}-advanced/guides-clinic.bin" "/generated-humanoids/a28-guides-${SLUG}-$$.bin" "$REPLAY_JSON" --expect-projection $PROJ || exit 1
echo "installed canonical temp copy src=$CANON_SRC"
{
  echo "slug=$SLUG mode=$MODE cams=$CAMS canonicalSrc=$CANON_SRC camjson=$CAMJSON lobe=${A28_LOBE_COUNT:-128}"
  git rev-parse HEAD 2>/dev/null || echo nogit
  git diff --stat 2>/dev/null | tail -n 5
  shasum -a 256 "$CANON_REL"
  shasum -a 256 "apps/ui-xr/public/generated-humanoids/strand-hair.json"
  shasum -a 256 "apps/ui-xr/public/generated-humanoids/${STEM}.cxrhair"
} > "$E/provenance-harness-${SLUG}-${MODE}.txt" 2>&1
cat "$E/provenance-harness-${SLUG}-${MODE}.txt"
LABEL="${MODE}-${SLUG}-a28${A28_LABEL_SUFFIX:-}"
if [ -n "${A28_FIBRE_RECORD:-}" ]; then export A25_FIBRE_RECORD="$A28_FIBRE_RECORD"; LABEL="${LABEL}-$(basename "$A28_FIBRE_RECORD" .json)"; fi
ISO_CAMJSON="$CAMJSON" A24_MODE="$MODE" A24_CANONICAL_URL="/generated-humanoids/a28-canonical-${SLUG}-$$.bin" \
  A25_ENV_SEED="${A25_ENV_SEED:-0}" A25_LOBE_COUNT="${A28_LOBE_COUNT:-128}" \
  A27_HIDE_BODY_ONLY="${A28_HIDE_BODY_ONLY:-1}" A27_BLACK_BG="${A28_BLACK_BG:-1}" A27_RELATIVE_JSON="${A28_RELATIVE_JSON:-}" A28_CLINIC_REPLAY_JSON="$REPLAY_JSON" \
  pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a28-harness-${SLUG}-${MODE}" -- \
  pnpm exec tsx "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/parity-capture-a25.mts" "$GLB" "$E" "$LABEL" "$CAMS" \
  > "$E/cap-${LABEL}.log" 2>&1
RC=$?
echo "capture ${SLUG} ${MODE} exit=$RC"
tail -n 8 "$E/cap-${LABEL}.log" | cut -c1-300
exit $RC
