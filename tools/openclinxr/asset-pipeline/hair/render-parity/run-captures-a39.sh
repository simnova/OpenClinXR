#!/bin/zsh
# A39 diagnostic fragment captures: one page load per actor, successive
# uniform passes into the RGBA32F hires target. Usage:
#   zsh run-captures-a39.sh <nurse|robert> [passes-csv]
# Env: A39_EVIDENCE_DIR (default r39), A39_LABEL (default a39)
set -u
SCRIPT_DIR="${0:A:h}"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
E="${A39_EVIDENCE_DIR:-$P/r39}"
SLUG="${1:?}"; PASSES="${2:-id,pos,tan,od,near,far,u0,u1,u2,u3,direct,secondary}"
case "$SLUG" in
  nurse) GLB=mpfb-clinical-nurse-adult.glb; VAR=$P/r20/new-N; CAMJSON=$P/r27/cameras-clinic-nurse.json; CANON_SRC=$P/r27/canonical-clinic-nurse-a27.bin; GROOM_JSON=$P/r27/clinic-nurse-advanced/guides-clinic.json;;
  robert) GLB=mpfb-gown-ed-robert-hayes.glb; VAR=$P/r21/new-R; CAMJSON=$P/r27/cameras-clinic-robert.json; CANON_SRC=$P/r27/canonical-clinic-robert-a27.bin; GROOM_JSON=$P/r27/clinic-robert-advanced/guides-clinic.json;;
  *) echo "bad slug $SLUG"; exit 1;;
esac
STEM="${GLB%.glb}"
HDRI_REL="apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
HDRI_SRC="${A39_HDRI_SRC:-/Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr}"
CANON_REL="apps/ui-xr/public/generated-humanoids/a39-canonical-${SLUG}-$$.bin"
CREATED_HDRI=0
restore_all() {
  mise exec -- python3 $P/r21/restore_shipped.py > "$E/restore-a39-${SLUG}.txt" 2>&1 || true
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
cp "$CANON_SRC" "$CANON_REL" || exit 1
LABEL="${A39_LABEL:-a39}"
{
  echo "slug=$SLUG passes=$PASSES canonicalSrc=$CANON_SRC camjson=$CAMJSON groom=$GROOM_JSON"
  git rev-parse HEAD 2>/dev/null || echo nogit
  git diff --stat 2>/dev/null | tail -n 5
  shasum -a 256 "$CANON_REL"
  shasum -a 256 "apps/ui-xr/public/generated-humanoids/strand-hair.json"
} > "$E/provenance-a39-${SLUG}.txt" 2>&1
cat "$E/provenance-a39-${SLUG}.txt"
ISO_CAMJSON="$CAMJSON" A39_CANONICAL_URL="/generated-humanoids/a39-canonical-${SLUG}-$$.bin" \
  A39_GROOM_JSON="$GROOM_JSON" A39_PASSES="$PASSES" \
  pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a39-cap-${SLUG}" -- \
  pnpm exec tsx "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/a39-capture.mts" "$SLUG" "$E" "$LABEL" \
  > "$E/cap-a39-${SLUG}.log" 2>&1
RC=$?
echo "capture a39 ${SLUG} exit=$RC"
tail -n 20 "$E/cap-a39-${SLUG}.log" | cut -c1-400
exit $RC
