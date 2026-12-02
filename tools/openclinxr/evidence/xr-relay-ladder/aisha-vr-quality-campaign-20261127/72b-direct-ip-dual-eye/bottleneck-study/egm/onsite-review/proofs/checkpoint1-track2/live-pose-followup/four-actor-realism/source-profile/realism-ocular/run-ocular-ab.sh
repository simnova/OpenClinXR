#!/bin/sh
# run-ocular-ab.sh — bounded source-only ocular quality probe staging.
# Writes ONLY under source-profile/realism-ocular/ (+ per-job TMPDIR).
# This worker runs --cpu-preflight ONLY (parse checks, read-only anchor
# audits, GLB anatomy audit, synthetic-fixture transform dry-run; no
# browser/GPU/device/persistent servers). Headed runs are coordinator-owned:
# serial system Chrome (ANGLE Metal), ephemeral ports, cleanup traps. No
# latency or performance claim is made from screenshots, ever.
#
# Arms (same fixture, one change at a time; all 1792x1792/eye coded output,
# real 4x MSAA bind, full Ward, same independently-phased 4 rigs, fixed
# poses/times/frames, identical camera):
#   base    control: staged four-actor ward.mjs.4 served as ward.mjs
#           + stock served /aisha-scene.mjs (base server directly)
#   ocular  same fixture + OCULAR-V1 eye-roughness 0.1 (one scalar on the
#           single shared eye globe; iris map/color/emissive/alpha, lashes,
#           lights, shadows, MSAA untouched)
#
# Poses (shared visual-lab timing harness, identical across arms):
#   a  body 1.9 / speech 1.1 / yaw 0   / frame 1001 (sealed demoPose verbatim)
#   b  body 2.7 / speech 2.4 / yaw -4  / frame 1002 (harness near-oblique)
# Each shot is full-canvas SBS, so it carries BOTH eyes (left+right) per pose,
# including the near-oblique arm. Plus one base repeat (stability floor).
#
# Chain of custody per arm (stock driver forwards no custom fields, so the
# witness lives here, not in shot JSON): variant ward file shasum + served
# scene bytes shasum + per-arm /seam.json envelope in OUT/custody/, plus
# stock shot fields (canvas 3584x1792, actualSamples 4, detailProfile high).
#
# Usage:
#   sh run-ocular-ab.sh --cpu-preflight
#   COORDINATOR_RUN=1 sh run-ocular-ab.sh   # coordinator
set -eu
LAB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export LAB
VISUAL_LAB=$LAB/../visual-lab
if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "ocular preflight: syntax + anchor audit + GLB anatomy + synthetic dry-run (no browser/GPU/device)"
  node --check "$LAB/apply-ocular-overlay.mjs"
  node --check "$VISUAL_LAB/quality-shot.mjs"
  node --check "$VISUAL_LAB/quality-driver.js"
  python3 -m py_compile "$VISUAL_LAB/compare-shots.py"
  sh -n "$LAB/run-ocular-ab.sh"
  node "$VISUAL_LAB/quality-shot.mjs" --help >/dev/null

  # Read-only anchor audits against pinned sealed sources (drift detectors).
  SEALED71=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/candidate/aisha-scene.mjs
  SEALED72W=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-server.mjs
  SEALED72WM=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward.mjs
  SEALEDFOUR=/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/apply-overlay.mjs
  SEALEDPINS=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-pins.json
  for f in "$SEALED71" "$SEALED72W" "$SEALED72WM" "$SEALEDFOUR" "$SEALEDPINS"; do
    [ -f "$f" ] || { echo "preflight: pinned source absent: $f" >&2; exit 1; }
  done
  audit_once() { # file needle
    n=$(grep -c -F "$2" "$1" || true)
    [ "$n" = "1" ] || { echo "preflight: anchor drift in $(basename "$1"): [$n]x $2" >&2; exit 1; }
  }
  # Our ward-call anchor pair must exist exactly once in the sealed page.
  audit_once "$SEALED72WM" "  scene.applyDetailProfile('high');"
  audit_once "$SEALED72WM" "  scene.setWorkload('dense-motion');"
  audit_once "$SEALED72WM" "scene.applySourceAA(4);"
  audit_once "$SEALED72WM" "sourceAA.actualSamples !== 4"
  audit_once "$SEALED72WM" "scene.configureShadows(2048, 2, false);"
  audit_once "$SEALED72WM" "    const receipt = installDarkDirectional(material, rewrite.source);"
  # Four-actor staging must produce our receipt anchor (sealed page gains it
  # via the overlay; verify the overlay still carries it).
  grep -q -F "fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 }," "$SEALEDFOUR" \
    || { echo "preflight: four-actor receipt anchor drift" >&2; exit 1; }
  # Sealed page must be ocular-free (no collision, no prior treatment).
  if grep -q -F "OCULAR-V1" "$SEALED72WM" || grep -q -F "ocular-v1" "$SEALED72WM"; then
    echo "preflight: sealed page already carries an ocular marker" >&2; exit 1;
  fi
  python3 - "$SEALEDPINS" <<'PY'
import json, sys
pins = json.load(open(sys.argv[1]))
assert pins['actor']['sha256'] == '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0', 'actor pin drift'
assert pins['sealed']['aisha-scene.mjs'] == '9fd9649f9fa165e76b2f21420206ffcdbbff4f9917c9444d855968e3e5c159cb', 'scene pin drift'
assert pins['three']['version'] == '0.185.0', 'three pin drift'
print('pins ok: actor 772f6fcf / scene 9fd9649f / three 0.185.0')
PY

  # CPU GLB anatomy audit (dataset parse only, no GPU): proves the L2 verdict
  # — one eye mesh / one opaque eye material at roughness 0.5 with an iris
  # map (so roughness 0.1 is the valid smallest option), MASK A2C lash/brow
  # cards at 0.9 (must stay untouched), and no separate cornea mesh.
  python3 - <<'PY'
import struct, json
path = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb'
with open(path, 'rb') as f:
    data = f.read()
assert data[:4] == b'glTF', 'not a glb'
clen, _ = struct.unpack('<II', data[12:20])
j = json.loads(data[20:20 + clen])
mats = {m['name']: (i, m) for i, m in enumerate(j['materials'])}
eye = mats['mat_makeclothes_library_eyes_peds_anxious_parent'][1]
assert eye.get('alphaMode') in (None, 'OPAQUE'), 'eye must be opaque'
assert abs(eye['pbrMetallicRoughness']['roughnessFactor'] - 0.5) < 1e-6, 'eye roughness must be shipped 0.5'
assert 'baseColorTexture' in eye['pbrMetallicRoughness'], 'eye iris map must exist'
assert eye.get('emissiveFactor') in (None, [0, 0, 0]), 'eye emissive must be black/absent'
lash = mats['aisha_sourcebake_lash_mat'][1]
brow = mats['aisha_sourcebake_brow_mat'][1]
for m in (lash, brow):
    assert m.get('alphaMode') == 'MASK' and abs(m.get('alphaCutoff', 0) - 0.5) < 1e-6, 'lash/brow must be MASK 0.5'
    assert abs(m['pbrMetallicRoughness']['roughnessFactor'] - 0.9) < 1e-3, 'lash/brow roughness must be 0.9'
names = [n.get('name', '') for n in j['nodes']]
assert not any('cornea' in n.lower() for n in names), 'no separate cornea node expected'
assert not any('Human.low-poly W2 portable' in str(m.get('name')) for m in j['materials']), 'W2 globe absent (treatment.ts incompatible)'
print('anatomy ok: 1 eye mat (opaque, rough 0.5, iris map), MASK lash/brow (0.9), no cornea, no W2 globe')
PY

  # Synthetic-fixture transform dry-run in external temp (no sealed bytes).
  export JOB_TMP
  JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-ocular-preflight-XXXXXX")
  cleanup_job() { rm -rf "$JOB_TMP"; }
  trap cleanup_job EXIT INT TERM
  python3 - <<'PY'
import os
d = os.environ['JOB_TMP']
ward = (
  "  scene.applyDetailProfile('high');\n"
  "  scene.setWorkload('dense-motion');\n"
  "  scene.applySourceAA(4);\n"
  "  scene.configureShadows(2048, 2, false);\n"
  "void (sourceAA.actualSamples !== 4);\n"
  "void 'cloneActor keeper';\n"
  "void 'browLashLod keeper';\n"
  "void 'installDarkDirectional keeper';\n"
  "const wardReceiptFixture={\n"
  "    route: 'lane72b-ward-flat-sbs-v1',\n"
  "    raster: RASTER_NAME,\n"
  "    diagnostic: RASTERS[RASTER_NAME].diagnostic,\n"
  "    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },\n"
  "};\n"
)
open(d + '/ward.fixture.mjs', 'w').write('const y = 2;\n' + ward)
PY
  node "$LAB/apply-ocular-overlay.mjs" --ward --in "$JOB_TMP/ward.fixture.mjs" --check
  node "$LAB/apply-ocular-overlay.mjs" --ward --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.ocular.mjs"
  node --check "$JOB_TMP/ward.ocular.mjs"
  grep -q -F "OCULAR-V1" "$JOB_TMP/ward.ocular.mjs" || { echo "preflight: ocular marker lost" >&2; exit 1; }
  grep -q -F "EYE_ROUGHNESS = 0.1" "$JOB_TMP/ward.ocular.mjs" || { echo "preflight: roughness pin lost" >&2; exit 1; }
  grep -q -F "no brighter pupil from washing it white" "$JOB_TMP/ward.ocular.mjs" || { echo "preflight: optical guard lost" >&2; exit 1; }
  grep -q -F "scene.configureShadows(2048, 2, false);" "$JOB_TMP/ward.ocular.mjs" || { echo "preflight: shadow preservation lost" >&2; exit 1; }
  grep -q -F "scene.applySourceAA(4);" "$JOB_TMP/ward.ocular.mjs" || { echo "preflight: MSAA preservation lost" >&2; exit 1; }
  for bad in "new THREE.MeshPhysicalMaterial" "MeshPhysicalMaterial(" "clearcoat =" "clearcoat:" "RoomEnvironment(" "PMREMGenerator" ".envMap" "envMap:" "new THREE.DirectionalLight" "new THREE.HemisphereLight" "fetch("; do
    if grep -q -F "$bad" "$JOB_TMP/ward.ocular.mjs"; then echo "preflight: forbidden construct introduced: $bad" >&2; exit 1; fi
  done
  # Double-apply must refuse.
  if node "$LAB/apply-ocular-overlay.mjs" --ward --in "$JOB_TMP/ward.ocular.mjs" --out "$JOB_TMP/double.mjs" 2>/dev/null; then
    echo "preflight: double-apply guard failed" >&2; exit 1;
  fi
  # Sealed 1-actor input (no fourActor) must refuse.
  python3 -c "open('$JOB_TMP/ward.sealed1.mjs','w').write(open('$JOB_TMP/ward.fixture.mjs').read().replace('    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },\n',''))"
  if node "$LAB/apply-ocular-overlay.mjs" --ward --in "$JOB_TMP/ward.sealed1.mjs" --out "$JOB_TMP/sealed1.out.mjs" 2>/dev/null; then
    echo "preflight: sealed-1-actor guard failed" >&2; exit 1;
  fi
  echo "OCULAR_CPU_PREFLIGHT_OK"
  exit 0
fi

# ---- headed path: coordinator only ----
[ "${COORDINATOR_RUN:-}" = "1" ] || { echo "refusing headed run without COORDINATOR_RUN=1 (serial headed Chrome is coordinator-owned)" >&2; exit 2; }
if [ $# -gt 0 ]; then echo "unknown args (single treatment, no scale flag): $*" >&2; exit 2; fi

FOUR_ACTOR=$(CDPATH= cd -- "$LAB/../.." && pwd)
HW=$FOUR_ACTOR/hardware
export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-ocular-ab-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
OUT=$LAB/runs/ocular-$(date -u +%Y%m%dT%H%M%SZ)-$$
mkdir -p "$LAB/runs" "$LAB/logs" "$OUT/shots" "$OUT/custody"
LOG=$LAB/logs/ocular-$(date -u +%Y%m%dT%H%M%SZ)-$$.log
echo "lab=$OUT treatment=ocular-v1" | tee "$LOG"

# Private staging lane: redirect TMPDIR so the shared staging lane
# is never touched while other trials are active.
export STAGE_TMP=$JOB_TMP/stage-tmp
mkdir -p "$STAGE_TMP"
TMPDIR="$STAGE_TMP" sh "$HW/stage.sh" >>"$LOG" 2>&1
STAGED=$(echo "$STAGE_TMP"/openclinxr-four-actor-*/mac-lane)
[ -d "$STAGED/ward" ] || { echo "stage failed (no mac-lane)" >&2; exit 1; }
node --check "$STAGED/ward/ward-server.mjs"
sh "$FOUR_ACTOR/source-profile/skeleton/harness/stage-shared-ward.sh" "$STAGED" >>"$LOG" 2>&1
cp "$STAGED/ward/ward.mjs" "$JOB_TMP/ward-shared.mjs"

pose_params() {
  case "$1" in
    a) echo "1.9 1.1 0 1001" ;;
    b) echo "2.7 2.4 -4 1002" ;;
    *) echo "unknown pose $1" >&2; exit 2 ;;
  esac
}

prepare_variant_ward() { # $1 = arm (base|ocular)
  variant="$JOB_TMP/ward-shot.mjs"
  case "$1" in
    base) cp "$JOB_TMP/ward-shared.mjs" "$variant" ;;
    ocular)
      node "$LAB/apply-ocular-overlay.mjs" --ward \
        --in "$JOB_TMP/ward-shared.mjs" --out "$variant" >>"$LOG" 2>&1 ;;
    *) echo "unknown arm $1" >&2; exit 2 ;;
  esac
  python3 - "$variant" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
source = path.read_text()
anchor = "  await prepareAishaAssets(ACTOR_ROUTE);"
assert source.count(anchor) == 1
source = "import {setPreviewTime as freezeAtStartup} from '/aisha-scene.mjs';\n" + source.replace(
    anchor, anchor + "\n  freezeAtStartup(0, 0);",
)
path.write_text(source)
PY
  node --check "$variant"
  shasum -a 256 "$variant" | tee -a "$LOG" > "$OUT/custody/ward.$1.sha256"
  if [ -L "$STAGED/ward/ward.mjs" ]; then unlink "$STAGED/ward/ward.mjs"; fi
  cp "$variant" "$STAGED/ward/ward.mjs"
  grep -q "fourActor" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost four-actor" >&2; exit 1; }
  if [ "$1" = "base" ]; then
    if grep -q "OCULAR-V1" "$STAGED/ward/ward.mjs"; then
      echo "control contaminated with ocular" >&2
      exit 1
    fi
  else
    grep -q "OCULAR-V1" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; }
  fi
}

# Record the stock served scene bytes (untransformed control plane: this lane
# patches the ward page only, so the scene stays byte-identical to the
# seam-patched sealed bytes; custody proves it).
export BASE_MOD=$JOB_TMP/base-server-path.txt
echo "$STAGED/ward/ward-server.mjs" > "$BASE_MOD"
node --input-type=module -e "
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
const { startWardServer } = await import(pathToFileURL(fs.readFileSync(process.env.BASE_MOD, 'utf8').trim()).href);
const base = await startWardServer({ raster: '1792x1792' });
try {
  const r = await fetch(base.url.replace('/ward.html', '/aisha-scene.mjs'));
  const t = Buffer.from(await r.arrayBuffer());
  if (!t.includes('[lane72b-ward-msaa-native-allowlist-v1]')) throw new Error('served scene lacks active allowlist seam');
  if (t.includes('OCULAR-V1')) throw new Error('served scene contaminated (this lane is ward-page only)');
  fs.writeFileSync(process.env.JOB_TMP + '/aisha-scene.served.sha256', crypto.createHash('sha256').update(t).digest('hex') + '  served-aisha-scene.mjs\n');
} finally { await base.close(); }
" || { echo "served-bytes custody fetch failed" >&2; exit 1; }
cp "$JOB_TMP/aisha-scene.served.sha256" "$OUT/custody/scene.stock.sha256"

ARMS="base ocular"
POSES="${POSES:-a b}"
SERVER_MOD="$STAGED/ward/ward-server.mjs"
for arm in $ARMS; do
  prepare_variant_ward "$arm"
  for pose in $POSES base-repeat; do
    if [ "$pose" = "base-repeat" ]; then
      [ "$arm" = "base" ] || continue
      set -- $(pose_params a)
      label="base" shot_pose="a-repeat"
    else
      set -- $(pose_params "$pose")
      label="$arm" shot_pose="$pose"
    fi
    node "$VISUAL_LAB/quality-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws 6 \
      --frame "$4" --pose "$shot_pose" --label "$label" \
      --out-dir "$OUT/shots" --raster 1792x1792       ${OCULAR_VIEWS:+--views-json "$OCULAR_VIEWS"} >>"$LOG" 2>&1
  done
  # Per-arm seam envelope (proves which bytes served this arm).
  export SERVER_MOD ARM="$arm" OUT
  node --input-type=module -e "
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const mod = process.env.SERVER_MOD, arm = process.env.ARM, out = process.env.OUT;
const { startWardServer } = await import(pathToFileURL(mod).href);
const w = await startWardServer({ raster: '1792x1792' });
try {
  const s = await (await fetch(w.url.replace('/ward.html', '/seam.json'))).json();
  fs.writeFileSync(out + '/custody/seam.' + arm + '.json', JSON.stringify(s, null, 1));
} finally { await w.close(); }
" || { echo "seam envelope fetch failed for $arm" >&2; exit 1; }
done

# Fixture-integrity assertions on every shot JSON (stock driver fields only:
# the driver forwards no custom fields, so the ocular witness lives in custody/).
python3 - "$OUT" <<'PY'
import json, sys
from pathlib import Path
out = Path(sys.argv[1])
for arm in ('base', 'ocular'):
    for pose in ('a', 'b'):
        doc = json.loads((out / 'shots' / f'{arm}.{pose}.json').read_text())
        assert doc['meta']['canvas'] == [3584, 1792], (arm, pose, doc['meta']['canvas'])
        assert doc['meta']['actualSamples'] == 4, (arm, pose)
        assert doc['meta']['requestedSamples'] == 4, (arm, pose)
        assert doc['meta']['detailProfile'] == 'high', (arm, pose)
print('fixture assertions ok (output raster + 4x bind + high detail intact on all arms)')
PY

# Pixel comparison via the pinned visual-lab comparator (read-only reuse).
# Stability floor first (bit-exact iff the harness itself repeats bit-exact),
# then treatment arms; face-band ROI is the localized-change triage, cloth-floor
# is the one-factor control (must sit at the floor: nothing else moved).
python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/base.a.png" --b "$OUT/shots/base.a-repeat.png" --out "$OUT/compare-stability.json" | tee -a "$LOG"
for pair in "base.a ocular.a" "base.b ocular.b"; do
  set -- $pair
  python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/$1.png" --b "$OUT/shots/$2.png" --out "$OUT/compare-$1-vs-$2.json" | tee -a "$LOG"
done
echo "done: $OUT (optical feasibility only; no latency claim; promotion requires a separate GPU-budget grant + worn-headset gate)"
