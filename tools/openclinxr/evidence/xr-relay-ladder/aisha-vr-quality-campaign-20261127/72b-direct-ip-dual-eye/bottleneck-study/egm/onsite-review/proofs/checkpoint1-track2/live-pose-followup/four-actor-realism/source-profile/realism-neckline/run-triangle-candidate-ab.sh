#!/bin/sh
# run-triangle-candidate-ab.sh — CPU-only AND-selected triangle candidate build.
# Scope: writes ONLY under source-profile/realism-neckline/ (+ per-job TMPDIR).
# Never mutates the stock asset, the prior 18-tri candidate/rejection proofs in
# candidate/, or run-neckline-ab.sh (coordinator-owned headed flow).
#
# Pipeline (all CPU, no browser/GPU/device):
#   1. select-neckline-triangles.py: per-pixel AND (purple base + blue
#      mid-class + exact tri-id code) at fixed poses a/b/c, both eyes + c
#      clone, after fail-closed custody (single viewsSha256, matching
#      pose/time/frame, 3584x1792, 4x MSAA, stock actor sha). Emits the
#      explicit 19-code selection; no decode-shortlist reuse, no coordinates.
#   2. Frozen build-neckline-triangle-candidate.py (indices-only, BIN
#      conserved) + frozen diff-neckline-triangle-candidate.py.
#   3. Stage the private candidate GLB + selection + SHA pin under
#      candidate/ with triangle- names (existing files untouched).
#   4. Overlay swap dry-run in temp with the new sha/bytes (proves the
#      coordinator swap path; no staged lane touched here).
#   5. Emit coordinator custody + the exact headed command block.
#
# Usage:
#   sh run-triangle-candidate-ab.sh --cpu-build
set -eu
LAB=$(CDPATH=; cd -- "$(dirname -- "$0")" && pwd)
export LAB
[ "${1:-}" = "--cpu-build" ] || {
  echo "usage: sh run-triangle-candidate-ab.sh --cpu-build (CPU-only)" >&2
  exit 2
}
if [ "${COORDINATOR_RUN:-0}" = "1" ]; then
  echo "refusing headed run: this lane is CPU-only; coordinator headed capture stays in run-neckline-ab.sh" >&2
  exit 2
fi
echo "triangle-candidate: parse checks (no browser/GPU/device)"
node --check "$LAB/apply-neckline-candidate-overlay.mjs"
python3 -m py_compile "$LAB/triangle_id_map.py"
python3 -m py_compile "$LAB/decode-neckline-triangle-ids.py"
python3 -m py_compile "$LAB/build-neckline-triangle-candidate.py"
python3 -m py_compile "$LAB/diff-neckline-triangle-candidate.py"
python3 -m py_compile "$LAB/select-neckline-triangles.py"
sh -n "$LAB/run-triangle-candidate-ab.sh"

STOCK_GLB=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb
[ -f "$STOCK_GLB" ] || { echo "triangle-candidate: stock GLB absent: $STOCK_GLB" >&2; exit 1; }

BASE_RUN=$LAB/runs/neckline-20261202T072106Z-9940
TRI_RUN=$LAB/runs/neckline-20261202T074931Z-42066
for f in "$BASE_RUN/shots/base.a.png" "$BASE_RUN/shots/mid-class.a.png" "$TRI_RUN/shots/tri-id.a.png"; do
  [ -f "$f" ] || { echo "triangle-candidate: missing per-pixel source $f" >&2; exit 1; }
done

export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/T}/openclinxr-neckline-tri-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

SEL=$LAB/neckline_triangle_ids_selected_AND.json
python3 "$LAB/select-neckline-triangles.py" \
  --base-run "$BASE_RUN" --tri-run "$TRI_RUN" --out "$SEL"

python3 "$LAB/build-neckline-triangle-candidate.py" \
  --ids "$SEL" \
  --out "$JOB_TMP/aisha-coverage-cards-neckline-triangle-candidate.glb" \
  --selection-out "$JOB_TMP/neckline_triangle_candidate_AND_selection.json"
python3 "$LAB/diff-neckline-triangle-candidate.py" \
  "$STOCK_GLB" "$JOB_TMP/aisha-coverage-cards-neckline-triangle-candidate.glb" \
  --selection "$JOB_TMP/neckline_triangle_candidate_AND_selection.json"

CAND_SHA=$(shasum -a 256 "$JOB_TMP/aisha-coverage-cards-neckline-triangle-candidate.glb" | awk '{print $1}')
CAND_BYTES=$(stat -f%z "$JOB_TMP/aisha-coverage-cards-neckline-triangle-candidate.glb")
SEL_SHA_EXPECT=$(python3 -c "import json;print(json.load(open('$JOB_TMP/neckline_triangle_candidate_AND_selection.json'))['candidate_sha256'])")
[ "$CAND_SHA" = "$SEL_SHA_EXPECT" ] || { echo "triangle-candidate: sha drift vs selection file" >&2; exit 1; }
N_MOVED=$(python3 -c "import json;print(len(json.load(open('$SEL'))['selected_codes']))")

# Overlay swap dry-run in temp (synthetic fixture; proves the swap path).
python3 - <<'PY'
import os
d = os.environ['JOB_TMP']
ward = (
  "import * as THREE from 'three';\n"
  "  scene.applyDetailProfile('high');\n"
  "  scene.setWorkload('dense-motion');\n"
  "  scene.applySourceAA(4);\n"
  "  scene.configureShadows(2048, 2, false);\n"
  "void (sourceAA.actualSamples !== 4);\n"
  "void 'cloneActor keeper';\n"
  "void 'browLashLod keeper';\n"
  "void 'installDarkDirectional keeper';\n"
  "const ACTOR_ROUTE = '/aisha-coverage-cards.glb';\n"
  "const ACTOR_SHA256 = '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';\n"
  "const receiptFixture={\n"
  "    route: 'lane72b-ward-flat-sbs-v1',\n"
  "    raster: RASTER_NAME,\n"
  "    diagnostic: RASTERS[RASTER_NAME].diagnostic,\n"
  "    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },\n"
  "};\n"
)
open(d + '/ward.fixture.mjs', 'w').write('const y = 2;\n' + ward)
PY
node "$LAB/apply-neckline-candidate-overlay.mjs" --candidate \
  --glb-sha "$CAND_SHA" --glb-bytes "$CAND_BYTES" \
  --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.triangle-candidate.mjs"
node --check "$JOB_TMP/ward.triangle-candidate.mjs"
grep -q "NECKLINE-CANDIDATE-V1" "$JOB_TMP/ward.triangle-candidate.mjs" || {
  echo "triangle-candidate: swap marker lost" >&2; exit 1
}

# Stage private artifacts (new triangle- names; existing proofs untouched).
cp "$JOB_TMP/aisha-coverage-cards-neckline-triangle-candidate.glb" \
  "$LAB/candidate/aisha-coverage-cards-neckline-triangle-candidate.glb"
cp "$JOB_TMP/neckline_triangle_candidate_AND_selection.json" \
  "$LAB/candidate/neckline_triangle_candidate_AND_selection.json"
printf '%s  candidate/aisha-coverage-cards-neckline-triangle-candidate.glb\n' "$CAND_SHA" \
  > "$LAB/candidate/SHA256SUM.triangle"

# CPU-expected coverage per ROI (estimate from the AND mask, not a render claim).
python3 - "$SEL" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
boxes = {"tight": ("tight_L", "tight_R"), "right": ("right_L", "right_R"), "clone": ("clone_L", "clone_R")}
sel = set(d["selected_codes"])
cov = {}
for roi, members in boxes.items():
    tot = selc = 0
    for code, rec in d["per_code"].items():
        for cell, n in rec["cells"].items():
            pose, box = cell.split(":")
            if box in members:
                tot += n
                if int(code) in sel:
                    selc += n
    cov[roi] = {"and_px": tot, "selected_and_px": selc,
                "covered_frac": (selc / tot if tot else None)}
print(json.dumps({"scope": "neckline-triangle-AND-expected-coverage",
                  "note": "CPU mask estimate only; render proof needs coordinator headed capture",
                  "coverage": cov}, indent=1))
PY

VIEWS=$(python3 -c "import json;print(json.load(open('$SEL'))['custody']['viewsSha256'])")
cat > "$LAB/candidate/neckline_triangle_candidate_AND_custody.json" <<EOF
{
  "scope": "neckline-triangle-candidate-custody",
  "selection": "neckline_triangle_ids_selected_AND.json",
  "derive": "per-pixel AND purple(base)+blue(mid-class)+exact-code(tri-id), interior-unanimous, a/b/c both eyes; rule >=50 AND px across >=3 cells; contaminated 514 excluded with zero AND px",
  "base_run": "runs/neckline-20261202T072106Z-9940",
  "tri_run": "runs/neckline-20261202T074931Z-42066",
  "viewsSha256": "$VIEWS",
  "candidate_glb": "candidate/aisha-coverage-cards-neckline-triangle-candidate.glb",
  "candidate_sha256": "$CAND_SHA",
  "candidate_bytes": $CAND_BYTES,
  "triangles_moved": $N_MOVED,
  "frozen_tools": ["build-neckline-triangle-candidate.py", "diff-neckline-triangle-candidate.py", "triangle_id_map.py", "apply-neckline-candidate-overlay.mjs"],
  "diff_verdict": "TRIANGLE_CANDIDATE_INDICES_ONLY_OK",
  "guards": "BIN length conserved; UV/weights/morphs/animations untouched; below-shirt/seams/runtime skin math untouched; geometrically same asset",
  "known_witness_drift": "frozen apply-neckline-candidate-overlay.mjs receipt text states trianglesMoved:18 from the prior lane; authoritative moved count is $N_MOVED in neckline_triangle_candidate_AND_selection.json moves + diff report",
  "coordinator_swap": "node apply-neckline-candidate-overlay.mjs --candidate --glb-sha $CAND_SHA --glb-bytes $CAND_BYTES --in <staged-ward-copy> --out <staged-ward-copy>",
  "coordinator_gate": "fixed both angles + c clone: purple area candidate < base (tight+right), clone not up, pose-b heldout not up, cloth-floor ROI at floor; no leaked unlit/body effects (lit render, skin/shirt materials intact)"
}
EOF
echo "triangle-candidate staged: sha=$CAND_SHA bytes=$CAND_BYTES moved=$N_MOVED"
echo "NECKLINE_TRIANGLE_CPU_BUILD_OK"
echo "coordinator headed next (serial Chrome, ephemeral ports, run-neckline-ab.sh pattern with CAND_GLB=candidate/aisha-coverage-cards-neckline-triangle-candidate.glb):"
echo "  1. stage lane, serve candidate GLB on the private route via the swap above (sha $CAND_SHA)"
echo "  2. capture base + triangle-candidate at poses a/b/c (same views $VIEWS)"
echo "  3. sh run-neckline-ab.sh scoring pattern: score-neckline-areas.py <run> (tight/right down, clone not up, heldout b/c not up)"
