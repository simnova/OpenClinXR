#!/bin/sh
# Capture driver (fail-closed): studio or clinic hair captures.
#   capture.sh studio <nurse|robert|kevin|physician|obaisha> <viewsCsv> <outDir> [mode]
#     mode: legacy (default, shipped groom + shipped shading) | legacy-mask |
#           advanced[-mask] | appadvanced[-env<N>] | appmask[-env<N>]
#     env: CAPTURE_CAMJSON (required), CAPTURE_CANONICAL_BIN (advanced modes:
#          copied to a temp served file, removed on exit), CAPTURE_HDRI_SRC,
#          CAPTURE_HIDE_BODY, CAPTURE_BLACK_BG, CAPTURE_LOBE_COUNT,
#          CAPTURE_CLINIC_REPLAY_JSON, CAPTURE_RELATIVE_JSON
#   capture.sh clinic <nurse|robert|kevin|physician|obaisha> <viewsCsv> <outDir> [distanceM]
#     env: LANDMARKS_JSON or CAPTURE_LANDMARKS_JSON (required),
#          CLINIC_CAMJSON/CAPTURE_CAMJSON (frozen cameras file, optional;
#          generated cameras are written there when the file is new),
#          CAPTURE_SHADING (default legacy), CAPTURE_FREEZE_EXPORT,
#          CAPTURE_GUIDES_BIN
# Heavy work runs through heavy-slot, one capture at a time. Temporary
# files staged under apps/ui-xr/public are removed on exit.
set -u

fail() { echo "FAIL_CLOSED $1" >&2; exit 1; }

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(git -C "$DIR" rev-parse --show-toplevel 2>/dev/null) || fail "not in a git checkout: $DIR"
cd "$ROOT" || fail "cannot cd to repo root $ROOT"

usage() {
  echo "usage: capture.sh studio <nurse|robert|kevin|physician|obaisha> <viewsCsv> <outDir> [mode]" >&2
  echo "       capture.sh clinic <nurse|robert|kevin|physician|obaisha> <viewsCsv> <outDir> [distanceM]" >&2
  exit 2
}

[ $# -ge 4 ] || usage
KIND=$1; SLUG=$2; VIEWS=$3; OUT=$4
case "$SLUG" in
  nurse) GLB=mpfb-clinical-nurse-adult.glb; STEM=mpfb-clinical-nurse-adult; SCEN=ed_chest_pain_priority_v1 ;;
  robert) GLB=mpfb-gown-ed-robert-hayes.glb; STEM=mpfb-gown-ed-robert-hayes; SCEN=ed_chest_pain_priority_v1 ;;
  kevin) GLB=mpfb-peds-nurse-kevin.glb; STEM=mpfb-peds-nurse-kevin; SCEN=peds_asthma_parent_anxiety_v1 ;;
  physician) GLB=mpfb-clinical-physician-adult.glb; STEM=mpfb-clinical-physician-adult; SCEN=ward_delirium_med_rec_v1 ;;
  obaisha) GLB=mpfb-ob-patient-aisha.glb; STEM=mpfb-ob-patient-aisha; SCEN=ob_headache_preeclampsia_triage_v1 ;;
  *) echo "bad slug $SLUG (want nurse|robert|kevin|physician|obaisha)" >&2; exit 2 ;;
esac
[ -n "$VIEWS" ] && [ -n "$OUT" ] || usage
mkdir -p "$OUT" || fail "cannot create out dir $OUT"

CREATED_HDRI=0
HDRI_REL="apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr"
CANON_REL=""
cleanup() {
  if [ "$CREATED_HDRI" = "1" ]; then
    rm -f "$HDRI_REL"
    rmdir "apps/ui-xr/public/cagematch/kevin-parity" 2>/dev/null || true
    rmdir "apps/ui-xr/public/cagematch" 2>/dev/null || true
  fi
  if [ -n "$CANON_REL" ]; then rm -f "$CANON_REL"; fi
}
trap cleanup EXIT INT TERM

ensure_hdri() {
  if [ -e "$HDRI_REL" ]; then return 0; fi
  SRC=${CAPTURE_HDRI_SRC:-}
  [ -s "$SRC" ] || fail "studio HDRI missing: set CAPTURE_HDRI_SRC to studio_small_09_2k.hdr (Poly Haven, CC0)"
  mkdir -p "apps/ui-xr/public/cagematch/kevin-parity" || fail "cannot create HDRI dir"
  cp "$SRC" "$HDRI_REL" || fail "cannot stage HDRI from $SRC"
  CREATED_HDRI=1
  echo "staged temporary HDRI copy (removed on exit)"
}

run_heavy() {
  label=$1; shift
  pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "$label" -- "$@"
}

case "$KIND" in
  studio)
    MODE=${5:-legacy}
    case "$MODE" in
      legacy|legacy-mask|advanced|advanced-**|appadvanced|appadvanced-**|appmask|appmask-**) ;;
      *) echo "bad studio mode $MODE" >&2; exit 2 ;;
    esac
    CAMJSON=${CAPTURE_CAMJSON:-${ISO_CAMJSON:-}}
    [ -n "$CAMJSON" ] && [ -s "$CAMJSON" ] || fail "CAPTURE_CAMJSON required and must exist"
    ensure_hdri
    CANON_URL=""
    case "$MODE" in
      advanced*)
        [ -n "${CAPTURE_CANONICAL_BIN:-}" ] && [ -s "$CAPTURE_CANONICAL_BIN" ] || fail "CAPTURE_CANONICAL_BIN required for advanced modes"
        CANON_REL="apps/ui-xr/public/generated-humanoids/studio-canonical-${SLUG}-$$.bin"
        cp "$CAPTURE_CANONICAL_BIN" "$CANON_REL" || fail "cannot stage canonical bin"
        CANON_URL="/generated-humanoids/studio-canonical-${SLUG}-$$.bin"
        ;;
    esac
    LABEL="${MODE}-${SLUG}"
    export CAPTURE_CAMJSON="$CAMJSON" CAPTURE_MODE="$MODE" CAPTURE_CANONICAL_URL="$CANON_URL"
    run_heavy "studio-capture-${SLUG}-${MODE}" \
      pnpm exec tsx "$DIR/studio-capture.mts" "$GLB" "$OUT" "$LABEL" "$VIEWS"
    rc=$?
    ;;
  clinic)
    DIST=${5:-0.75}
    case "$DIST" in
      ''|*[!0-9.]*|.*) echo "bad distanceM $DIST" >&2; exit 2 ;;
    esac
    LM=${LANDMARKS_JSON:-${CAPTURE_LANDMARKS_JSON:-}}
    [ -n "$LM" ] && [ -s "$LM" ] || fail "LANDMARKS_JSON (or CAPTURE_LANDMARKS_JSON) required and must exist"
    export LANDMARKS_JSON="$LM" CAPTURE_VIEWS="$VIEWS" CAPTURE_DISTANCE_M="$DIST"
    run_heavy "clinic-capture-${SLUG}-${DIST}" \
      pnpm exec tsx "$DIR/clinic-capture.mts" "$OUT" "$SCEN" "$STEM"
    rc=$?
    ;;
  *) usage ;;
esac
echo "capture ${KIND} ${SLUG} exit=$rc"
if [ "$rc" -ne 0 ]; then echo "FAIL_CLOSED step exit=$rc" >&2; exit "$rc"; fi
exit 0
