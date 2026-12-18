#!/bin/zsh
# A27 harness capture over the corrected canonical (browser matrix, clinic guides):
# run-harness-a27.sh <nurse|robert> <mode> <camsCsv>
#   mode: advanced-env1024 | advanced-mask | advanced-noshadow-env1024 | advanced-notrans-env1024 (+lobe via A27_LOBE_COUNT, default 128)
# Hair-only controlled fixture by default: hideBody + black background (A27_HIDE_BODY_ONLY/A27_BLACK_BG, set 0 to disable).
# Env: A27_EVIDENCE_DIR, A27_CANONICAL=<abs bin>, A27_CAMJSON=<abs json>, A27_FIBRE_RECORD=<abs json>
set -u
SCRIPT_DIR="${0:A:h}"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
E="${A27_EVIDENCE_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r27}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
SLUG="${1:?}"; MODE="${2:?}"; CAMS="${3:?}"
case "$SLUG" in
  nurse) GLB=mpfb-clinical-nurse-adult.glb; VAR=$P/r20/new-N; CAMJSON="${A27_CAMJSON:-$E/cameras-clinic-nurse.json}"; CANON_DEFAULT=$E/canonical-clinic-nurse-a27.bin;;
  robert) GLB=mpfb-gown-ed-robert-hayes.glb; VAR=$P/r21/new-R; CAMJSON="${A27_CAMJSON:-$E/cameras-clinic-robert.json}"; CANON_DEFAULT=$E/canonical-clinic-robert-a27.bin;;
  *) echo "bad slug $SLUG"; exit 1;;
esac
STEM="${GLB%.glb}"
HDRI_REL="apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
HDRI_SRC="${A27_HDRI_SRC:-/Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr}"
CANON_REL="apps/ui-xr/public/generated-humanoids/a27-canonical-${SLUG}-$$.bin"
CREATED_HDRI=0
restore_all() {
  mise exec -- python3 $P/r21/restore_shipped.py > "$E/restore-harness-${SLUG}-${MODE}.txt" 2>&1 || true
  if [ "$CREATED_HDRI" = "1" ]; then rm -f "$HDRI_REL"; rmdir "apps/ui-xr/public/cagematch/kevin-parity" 2>/dev/null || true; rmdir "apps/ui-xr/public/cagematch" 2>/dev/null || true; fi
  rm -f "$CANON_REL"
}
trap restore_all EXIT
if [ ! -e "$HDRI_REL" ]; then
  mkdir -p "apps/ui-xr/public/cagematch/kevin-parity"
  cp "$HDRI_SRC" "$HDRI_REL" || exit 1
  CREATED_HDRI=1; echo "created temporary HDRI copy (removed on exit)"
fi
mise exec -- python3 $P/r21/install_candidate.py "$VAR" || exit 1
CANON_SRC="${A27_CANONICAL:-$CANON_DEFAULT}"
cp "$CANON_SRC" "$CANON_REL" || exit 1
echo "installed canonical temp copy src=$CANON_SRC"
{
  echo "slug=$SLUG mode=$MODE cams=$CAMS canonicalSrc=$CANON_SRC camjson=$CAMJSON lobe=${A27_LOBE_COUNT:-128}"
  git rev-parse HEAD 2>/dev/null || echo nogit
  git diff --stat 2>/dev/null | tail -n 5
  shasum -a 256 "$CANON_REL"
  shasum -a 256 "apps/ui-xr/public/generated-humanoids/strand-hair.json"
  shasum -a 256 "apps/ui-xr/public/generated-humanoids/${STEM}.cxrhair"
} > "$E/provenance-harness-${SLUG}-${MODE}.txt" 2>&1
cat "$E/provenance-harness-${SLUG}-${MODE}.txt"
LABEL="${MODE}-${SLUG}-a27${A27_LABEL_SUFFIX:-}"
if [ -n "${A27_FIBRE_RECORD:-}" ]; then export A25_FIBRE_RECORD="$A27_FIBRE_RECORD"; LABEL="${LABEL}-$(basename "$A27_FIBRE_RECORD" .json)"; fi
ISO_CAMJSON="$CAMJSON" A24_MODE="$MODE" A24_CANONICAL_URL="/generated-humanoids/a27-canonical-${SLUG}-$$.bin" \
  A34_GROOM_JSON="${A34_GROOM_JSON:-}" A34_REQUIRE_GROOM="${A34_REQUIRE_GROOM:-}" \
  A25_ENV_SEED="${A25_ENV_SEED:-0}" A25_LOBE_COUNT="${A27_LOBE_COUNT:-128}" \
  A27_HIDE_BODY_ONLY="${A27_HIDE_BODY_ONLY:-1}" A27_BLACK_BG="${A27_BLACK_BG:-1}" A27_RELATIVE_JSON="${A27_RELATIVE_JSON:-}" \
  pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a27-harness-${SLUG}-${MODE}" -- \
  pnpm exec tsx "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/parity-capture-a25.mts" "$GLB" "$E" "$LABEL" "$CAMS" \
  > "$E/cap-${LABEL}.log" 2>&1
RC=$?
echo "capture ${SLUG} ${MODE} exit=$RC"
tail -n 8 "$E/cap-${LABEL}.log" | cut -c1-300
exit $RC
