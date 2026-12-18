#!/bin/zsh
# A25 one-config capture: $1=SLUG $2=MODE $3=CAMS_CSV [$4=canonical-src-override] [$5=fibre-record-path]
# Modes: advanced-env<N> | advanced-mask | advanced-noshadow-env<N> | advanced-notrans-env<N> | advanced-bundle-env<N> ...
# Env passthrough: A25_ENV_SEED, A25_BUNDLE_FIXTURE, A25_TAG, A25_CAMJSON
set -u
E="${A26_EVIDENCE_DIR:-/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r26}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
SLUG="${1:?}"; MODE="${2:?}"; CAMS="${3:?}"
CANON_OVERRIDE="${4:-}"; FIBRE_RECORD="${5:-}"
case "$SLUG" in
  nurse) GLB=mpfb-clinical-nurse-adult.glb; VAR=$P/r20/new-N; CAMJSON=$E/cameras-clinic-nurse.json; CANON_DEFAULT=$E/canonical-clinic-nurse.bin;;
  robert) GLB=mpfb-gown-ed-robert-hayes.glb; VAR=$P/r21/new-R; CAMJSON=$E/cameras-clinic-robert.json; CANON_DEFAULT=$E/canonical-clinic-robert.bin;;
  *) echo "bad slug $SLUG"; exit 1;;
esac
if [ -n "${A25_CAMJSON:-}" ]; then CAMJSON="$A25_CAMJSON"; fi
STEM="${GLB%.glb}"
CREATED_HDRI=0; CREATED_CANON=0
HDRI_REL="apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
CANON_REL="apps/ui-xr/public/generated-humanoids/a25-canonical-${SLUG}.bin"
restore_all() {
  mise exec -- python3 /Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r21/restore_shipped.py > "$E/restore-${SLUG}-${MODE}${A25_TAG:+-${A25_TAG}}.txt" 2>&1 || true
  if [ "$CREATED_HDRI" = "1" ]; then rm -f "$HDRI_REL"; rmdir "apps/ui-xr/public/cagematch/kevin-parity" 2>/dev/null || true; rmdir "apps/ui-xr/public/cagematch" 2>/dev/null || true; fi
  if [ "$CREATED_CANON" = "1" ]; then rm -f "$CANON_REL"; fi
}
trap restore_all EXIT
if [ ! -e "$HDRI_REL" ]; then
  mkdir -p "apps/ui-xr/public/cagematch/kevin-parity"
  cp /Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr "$HDRI_REL"
  CREATED_HDRI=1; echo "created temporary HDRI copy (removed on exit)"
fi
mise exec -- python3 /Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r21/install_candidate.py "$VAR" || exit 1
CANON_SRC="${CANON_OVERRIDE:-$CANON_DEFAULT}"
cp "$CANON_SRC" "$CANON_REL" || exit 1
CREATED_CANON=1; echo "installed canonical temp copy (removed on exit) src=$CANON_SRC"
{
  echo "slug=$SLUG mode=$MODE cams=$CAMS canonicalSrc=$CANON_SRC fibreRecord=$FIBRE_RECORD envSeed=${A25_ENV_SEED:-0} bundleFixture=${A25_BUNDLE_FIXTURE:-0} tag=${A25_TAG:-} camjson=$CAMJSON"
  git rev-parse HEAD 2>/dev/null || echo nogit
  git diff --stat 2>/dev/null | tail -n 5
  shasum -a 256 "$CANON_REL"
  shasum -a 256 "apps/ui-xr/public/generated-humanoids/strand-hair.json"
  shasum -a 256 "apps/ui-xr/public/generated-humanoids/${STEM}.cxrhair"
} > "$E/provenance-${SLUG}-${MODE}${A25_TAG:+-${A25_TAG}}.txt" 2>&1
cat "$E/provenance-${SLUG}-${MODE}${A25_TAG:+-${A25_TAG}}.txt"
LABEL="${MODE}-${SLUG}"
if [ -n "${A25_TAG:-}" ]; then LABEL="${LABEL}-${A25_TAG}"; fi
if [ -n "$FIBRE_RECORD" ]; then LABEL="${LABEL}-$(basename "$FIBRE_RECORD" .json)"; fi
if [ -n "$FIBRE_RECORD" ]; then export A25_FIBRE_RECORD="$FIBRE_RECORD"; else unset A25_FIBRE_RECORD; fi
ISO_CAMJSON="$CAMJSON" A24_MODE="$MODE" A24_CANONICAL_URL="/generated-humanoids/a25-canonical-${SLUG}.bin" \
  A25_ENV_SEED="${A25_ENV_SEED:-0}" A25_BUNDLE_FIXTURE="${A25_BUNDLE_FIXTURE:-0}" A25_LOBE_COUNT="${A25_LOBE_COUNT:-128}" \
  pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a26-harness-${SLUG}-${MODE}${A25_TAG:+-${A25_TAG}}" -- \
  pnpm exec tsx "/Volumes/files/src/openclinxr/.claude/worktrees/hair-astra/tools/openclinxr/asset-pipeline/hair/render-parity/parity-capture-a25.mts" "$GLB" "$E" "$LABEL" "$CAMS" \
  > "$E/cap-${LABEL}.log" 2>&1
RC=$?
echo "capture ${SLUG} ${MODE} exit=$RC"
tail -n 8 "$E/cap-${LABEL}.log" | cut -c1-300
exit $RC
