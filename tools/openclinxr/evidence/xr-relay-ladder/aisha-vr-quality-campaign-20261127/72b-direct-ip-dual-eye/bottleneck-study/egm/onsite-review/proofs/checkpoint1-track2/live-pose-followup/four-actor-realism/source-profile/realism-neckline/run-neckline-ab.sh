#!/bin/sh
# run-neckline-ab.sh — bounded neckline collar-aperture source probe staging.
# Writes ONLY under source-profile/realism-neckline/ (+ per-job TMPDIR).
# This worker runs --cpu-preflight ONLY (parse checks, read-only anchor
# audits, GLB anatomy + selection audit, synthetic-fixture transform dry-runs,
# CPU material-ID proof, candidate build + converter diff + in-scope staging;
# no browser/GPU/device/persistent servers). Headed runs are coordinator-owned:
# serial system Chrome (ANGLE Metal), ephemeral ports, cleanup traps. No
# latency or performance claim is made from screenshots, ever.
#
# Arms (same fixture, one change at a time; all 1792x1792/eye coded output,
# real 4x MSAA bind, full Ward, same independently-phased 4 rigs, fixed
# poses/times/frames, identical camera):
#   base       control: staged four-actor ward.mjs.4 served as ward.mjs
#              + stock served /aisha-scene.mjs (base server directly)
#   mid-class  same fixture + NECKLINE-MID-V1:class unlit mesh-class solids
#              (shirt red / skin green / hidden blue-opaque; aperture shows
#              as background, distinct from all three class colors)
#   mid-iso    same fixture + NECKLINE-MID-V1:iso (4 shirt meshes hidden at
#              load; residual collar pixels must come from the body partition)
#   candidate  same fixture + private candidate GLB (18 hidden->skin
#              collar-dip side tris, indices only) on a private route
#   tri-id     same fixture + NECKLINE-TRI-ID-V1: hidden-upper subset as
#              per-triangle flat ID solids (opaque, depth-preserving;
#              skin/shirt keep actual materials). One-shot headed capture
#              at a/b/c + CPU decode to exact triangle IDs (TRI_ID=1 only;
#              coordinator-owned, same fixture/asserts as above).
#
# Poses (shared visual-lab timing harness, identical across arms):
#   a  body 1.9 / speech 1.1 / yaw 0   / frame 1001 (sealed demoPose verbatim)
#   b  body 2.7 / speech 2.4 / yaw -4  / frame 1002 (harness near-oblique)
# Each shot is full-canvas SBS, so it carries BOTH eyes per pose. Plus one
# base repeat (stability floor). Optional local stress (coordinator call, only
# if the seam exposes): STRESS=1 adds pose c body 1.9 / speech 1.1 / yaw +8 /
# frame 1003 (fixed front-adjacent stress, same warm draws + frame rule).
#
# Usage:
#   sh run-neckline-ab.sh --cpu-preflight
#   COORDINATOR_RUN=1 sh run-neckline-ab.sh   # coordinator
#   TRI_ONLY=1 COORDINATOR_RUN=1 sh run-neckline-ab.sh   # coordinator: tri-id
#     only at a/b/c + CPU decode (skips base/mid/candidate re-capture; use
#     after the tri-id SkinnedMesh fix to re-run the failed arm alone).
set -eu
LAB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export LAB
# allow override for testing; default is this lane dir
LAB_DIR="${LAB_OVERRIDE:-$LAB}"
VISUAL_LAB=$LAB_DIR/../visual-lab
if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "neckline preflight: syntax + anchor audit + GLB anatomy/selection + synthetic dry-run + CPU proof + candidate stage (no browser/GPU/device)"
  node --check "$LAB_DIR/apply-neckline-mid-overlay.mjs"
  node --check "$LAB_DIR/apply-neckline-candidate-overlay.mjs"
  node --check "$LAB_DIR/apply-neckline-triangle-id-overlay.mjs"
  node --check "$VISUAL_LAB/quality-shot.mjs"
  node --check "$VISUAL_LAB/quality-driver.js"
  python3 -m py_compile "$VISUAL_LAB/compare-shots.py"
  python3 -m py_compile "$LAB_DIR/neckline_materialid_proof.py"
  python3 -m py_compile "$LAB_DIR/build-neckline-candidate.py"
  python3 -m py_compile "$LAB_DIR/diff-neckline-candidate.py"
  python3 -m py_compile "$LAB_DIR/triangle_id_map.py"
  python3 -m py_compile "$LAB_DIR/decode-neckline-triangle-ids.py"
  python3 -m py_compile "$LAB_DIR/build-neckline-triangle-candidate.py"
  python3 -m py_compile "$LAB_DIR/diff-neckline-triangle-candidate.py"
  sh -n "$LAB_DIR/run-neckline-ab.sh"

  SEALED71=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/candidate/aisha-scene.mjs
  PINNED_GLB=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb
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
  audit_once "$SEALED72WM" "  scene.applyDetailProfile('high');"
  audit_once "$SEALED72WM" "  scene.setWorkload('dense-motion');"
  audit_once "$SEALED72WM" "scene.applySourceAA(4);"
  audit_once "$SEALED72WM" "sourceAA.actualSamples !== 4"
  audit_once "$SEALED72WM" "scene.configureShadows(2048, 2, false);"
  audit_once "$SEALED72WM" "const ACTOR_ROUTE = '/aisha-coverage-cards.glb';"
  audit_once "$SEALED72WM" "const ACTOR_SHA256 = '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';"
  audit_once "$SEALED72WM" "    const receipt = installDarkDirectional(material, rewrite.source);"
  grep -q -F "fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 }," "$SEALEDFOUR" \
    || { echo "preflight: four-actor receipt anchor drift" >&2; exit 1; }
  if grep -q -F "NECKLINE-MID-V1" "$SEALED72WM" || grep -q -F "neckline-mid-v1" "$SEALED72WM"; then
    echo "preflight: sealed page already carries a neckline-mid marker" >&2; exit 1;
  fi
  if grep -q -F "NECKLINE-CANDIDATE-V1" "$SEALED72WM" || grep -q -F "neckline-candidate-v1" "$SEALED72WM"; then
    echo "preflight: sealed page already carries a neckline-candidate marker" >&2; exit 1;
  fi
  python3 - "$SEALEDPINS" <<'PY'
import json, sys
pins = json.load(open(sys.argv[1]))
assert pins['actor']['sha256'] == '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0', 'actor pin drift'
assert pins['sealed']['aisha-scene.mjs'] == '9fd9649f9fa165e76b2f21420206ffcdbbff4f9917c9444d855968e3e5c159cb', 'scene pin drift'
assert pins['three']['version'] == '0.185.0', 'three pin drift'
print('pins ok: actor 772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0 / scene 9fd9649f / three 0.185.0')
PY

  # CPU GLB anatomy + collar-boundary selection audit (dataset parse only).
  python3 - <<'PY'
import struct, json
path = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb'
data = open(path,'rb').read()
clen, _ = struct.unpack('<II', data[12:20])
j = json.loads(data[20:20+clen])
mats = {m['name']: m for m in j['materials']}
hidden = [n for n in mats if n.startswith('openclinxr_hidden')]
assert len(hidden) == 7, f'hidden mat count {len(hidden)}'
assert all(mats[n].get('alphaMode') == 'MASK' and mats[n]['pbrMetallicRoughness'].get('baseColorFactor') == [0,0,0,0] for n in hidden), 'hidden must be full-discard'
assert mats['mat_makeclothes_library_toigo_t_shirt'].get('alphaMode', 'OPAQUE') in (None, 'OPAQUE'), 'shirt must be opaque'
assert mats['mpfb_skin_peds_anxious_parent'].get('alphaMode', 'OPAQUE') in (None, 'OPAQUE'), 'skin must be opaque'
prims = j['meshes'][4]['primitives']
assert prims[1]['attributes']['POSITION'] == prims[8]['attributes']['POSITION'] == 1575, 'shared pool drift'
assert j['accessors'][1647]['count'] == 5343 and j['accessors'][1648]['count'] == 576, 'index count drift'
assert len(prims[1].get('targets', [])) == len(prims[8].get('targets', [])) == 47, 'morph target drift'
print('anatomy ok: shirt OPAQUE / skin OPAQUE / 7x hidden MASK full-discard; shared pool 1575; 1781/192 tris; 47 morphs each')
PY

  # Synthetic-fixture transform dry-runs in external temp (no sealed bytes).
  export JOB_TMP
  JOB_TMP=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/T}/openclinxr-neckline-preflight-XXXXXX")
  cleanup_job() { rm -rf "$JOB_TMP"; }
  trap cleanup_job EXIT INT TERM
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
  node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode class --in "$JOB_TMP/ward.fixture.mjs" --check
  node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode iso --in "$JOB_TMP/ward.fixture.mjs" --check
  node "$LAB_DIR/apply-neckline-candidate-overlay.mjs" --candidate --in "$JOB_TMP/ward.fixture.mjs" --check
  node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode class --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.mid-class.mjs"
  node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode iso --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.mid-iso.mjs"
  node "$LAB_DIR/apply-neckline-candidate-overlay.mjs" --candidate --glb-sha 772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0 --glb-bytes 27255320 --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.candidate.mjs"
  node --check "$JOB_TMP/ward.mid-class.mjs"
  node --check "$JOB_TMP/ward.mid-iso.mjs"
  node --check "$JOB_TMP/ward.candidate.mjs"
  grep -q -F "NECKLINE-MID-V1:class" "$JOB_TMP/ward.mid-class.mjs" || { echo "preflight: mid-class marker lost" >&2; exit 1; }
  grep -q -F "NECKLINE-MID-V1:iso" "$JOB_TMP/ward.mid-iso.mjs" || { echo "preflight: mid-iso marker lost" >&2; exit 1; }
  grep -q -F "NECKLINE-CANDIDATE-V1" "$JOB_TMP/ward.candidate.mjs" || { echo "preflight: candidate marker lost" >&2; exit 1; }
  grep -q -F "scene.configureShadows(2048, 2, false);" "$JOB_TMP/ward.mid-class.mjs" || { echo "preflight: shadow preservation lost" >&2; exit 1; }
  grep -q -F "scene.applySourceAA(4);" "$JOB_TMP/ward.candidate.mjs" || { echo "preflight: MSAA preservation lost" >&2; exit 1; }
  for bad in "new THREE.MeshPhysicalMaterial" "MeshPhysicalMaterial(" "new THREE.MeshStandardMaterial" "clearcoat =" "clearcoat:" "RoomEnvironment(" "PMREMGenerator" ".envMap" "envMap:" "new THREE.DirectionalLight" "new THREE.HemisphereLight" "XMLHttpRequest"; do
    if grep -q -F "$bad" "$JOB_TMP/ward.mid-class.mjs"; then echo "preflight: forbidden construct in mid-class: $bad" >&2; exit 1; fi
  done
  if node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode class --in "$JOB_TMP/ward.mid-class.mjs" --out "$JOB_TMP/double.mjs" 2>/dev/null; then
    echo "preflight: mid double-apply guard failed" >&2; exit 1;
  fi
  if node "$LAB_DIR/apply-neckline-candidate-overlay.mjs" --candidate --glb-sha 772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0 --glb-bytes 27255320 --in "$JOB_TMP/ward.candidate.mjs" --out "$JOB_TMP/double2.mjs" 2>/dev/null; then
    echo "preflight: candidate double-apply guard failed" >&2; exit 1;
  fi
  python3 -c "open('$JOB_TMP/ward.sealed1.mjs','w').write(open('$JOB_TMP/ward.fixture.mjs').read().replace('    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },\n',''))"
  if node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode class --in "$JOB_TMP/ward.sealed1.mjs" --out "$JOB_TMP/sealed1.out.mjs" 2>/dev/null; then
    echo "preflight: sealed-1-actor guard failed" >&2; exit 1;
  fi
  echo "overlay dry-runs ok (class/iso/candidate; double-apply + sealed-1-actor refused)"

  # Triangle-ID lane: overlay dry-run + palette checksum + true-input
  # controls + synthetic selected-index build/diff (all CPU, temp only).
  node "$LAB_DIR/apply-neckline-triangle-id-overlay.mjs" --tri-id --in "$JOB_TMP/ward.fixture.mjs" --check
  node "$LAB_DIR/apply-neckline-triangle-id-overlay.mjs" --tri-id --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.tri-id.mjs"
  node --check "$JOB_TMP/ward.tri-id.mjs"
  grep -q "NECKLINE-TRI-ID-V1" "$JOB_TMP/ward.tri-id.mjs" || { echo "preflight: tri-id marker lost" >&2; exit 1; }
  grep -q "scene.configureShadows(2048, 2, false);" "$JOB_TMP/ward.tri-id.mjs" || { echo "preflight: shadow preservation lost (tri-id)" >&2; exit 1; }
  if node "$LAB_DIR/apply-neckline-triangle-id-overlay.mjs" --tri-id --in "$JOB_TMP/ward.tri-id.mjs" --out "$JOB_TMP/double3.mjs" 2>/dev/null; then
    echo "preflight: tri-id double-apply guard failed" >&2; exit 1;
  fi
  if node "$LAB_DIR/apply-neckline-triangle-id-overlay.mjs" --tri-id --in "$JOB_TMP/ward.sealed1.mjs" --out "$JOB_TMP/sealed1.triid.mjs" 2>/dev/null; then
    echo "preflight: tri-id sealed-1-actor guard failed" >&2; exit 1;
  fi
  python3 "$LAB_DIR/decode-neckline-triangle-ids.py" --check-mapping
  # Tri-id SkinnedMesh seam audit (CPU): the headed crash was
  # skeleton.bones[garbage] from stride-naive expansion of interleaved pools.
  # Assert the true static facts the fixed overlay relies on: strided pools,
  # index bounds, joint range vs the 137-bone rig, morph counts.
  python3 - <<'PY'
import struct, json
path = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb'
data = open(path,'rb').read()
clen, _ = struct.unpack('<II', data[12:20])
j = json.loads(data[20:20+clen])
bin_base = 20 + clen + 8  # BIN chunk header (8B); bufferView offsets are BIN-relative
nb = j['bufferViews'][18]['byteStride']
assert nb == 52, f'pool stride drift {nb}'
assert len(j['skins'][0]['joints']) == 137, 'bone count drift'
assert j['accessors'][1647]['count'] == 5343 and j['accessors'][1649]['count'] == 99, 'hidden index count drift'
assert j['accessors'][1575]['count'] == 1546 and j['accessors'][1590]['count'] == 199, 'shared pool count drift'
def u32(acc):
    a = j['accessors'][acc]; bv = j['bufferViews'][a['bufferView']]
    off = bin_base + bv.get('byteOffset',0) + a.get('byteOffset',0)
    import numpy as np
    return np.frombuffer(data, dtype='<u4', count=a['count'], offset=off)
def u8joints(count, bv_off, byte_off):
    import numpy as np
    arr = np.frombuffer(data, dtype='u1', count=count*52, offset=bin_base+bv_off)
    stride = arr.reshape(count,52)
    return stride[:, byte_off:byte_off+4].reshape(-1)
try:
    import numpy as np
    i1 = u32(1647); i2 = u32(1649)
    assert int(i1.max()) < 1546, f'prim1 index OOB {i1.max()}'
    assert int(i2.max()) < 199, f'prim4 index OOB {i2.max()}'
    bv18 = j['bufferViews'][18]['byteOffset']; bv21 = j['bufferViews'][21]['byteOffset']
    jm1 = int(u8joints(1546, bv18, 32).max()); jm2 = int(u8joints(199, bv21, 32).max())
    assert jm1 < 137, f'pool1575 joint OOB {jm1}'
    assert jm2 < 137, f'pool1590 joint OOB {jm2}'
    print(f'seam ok: stride=52 bones=137 idxmax={i1.max()}/{i2.max()} jointmax={jm1}/{jm2} (all in range)')
except ImportError:
    # numpy-free fallback: index bounds via struct, joints via raw bytes
    import struct as st
    for acc, pool in ((1647,1546),(1649,199)):
        a = j['accessors'][acc]; bv = j['bufferViews'][a['bufferView']]
        off = bin_base+bv.get('byteOffset',0)+a.get('byteOffset',0)
        vals = st.unpack('<%dI' % a['count'], data[off:off+4*a['count']])
        assert max(vals) < pool, (acc, max(vals))
    for count, bvi in ((1546,18),(199,21)):
        bv = j['bufferViews'][bvi]; base = bin_base+bv['byteOffset']
        jm = 0
        for v in range(count):
            for c in range(4):
                jm = max(jm, data[base+v*52+32+c])
        assert jm < 137, (bvi, jm)
    print('seam ok (struct fallback): stride=52 bones=137 indices+joints in range')
PY
  # Interleaved-expansion regression (CPU, no GPU): naive
  # attr.array[vi*itemSize+c] must disagree with stride-aware getComponent on
  # a strided fixture, and the overlay's expandAttr logic must round-trip.
  node --input-type=module - <<'JS'
import { createRequire } from 'node:module';
const require = createRequire('/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-server.mjs');
const path = require('path');
const threePkg = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/node_modules/three/build/three.module.js';
const THREE = await import(threePkg);
const stride = 13, count = 8; // 13-float stride mimics 52-byte pool (float view)
const raw = new Float32Array(count * stride);
for (let v = 0; v < count; v++) for (let c = 0; c < stride; c++) raw[v * stride + c] = v * 100 + c;
const inter = new THREE.InterleavedBuffer(raw, stride);
const pos = new THREE.InterleavedBufferAttribute(inter, 3, 0);
const idx = new Uint32Array([7, 0, 3, 1, 1, 2]);
const naive = [];
for (let k = 0; k < 3; k++) { const vi = idx[k]; for (let c = 0; c < 3; c++) naive.push(pos.array[vi * 3 + c]); }
const proper = [];
for (let k = 0; k < 3; k++) { const vi = idx[k]; for (let c = 0; c < 3; c++) proper.push(pos.getComponent(vi, c)); }
if (JSON.stringify(naive) === JSON.stringify(proper)) { console.error('regression fixture inert (naive==proper)'); process.exit(1); }
if (proper[0] !== 700 || proper[3] !== 0 || proper[6] !== 300) { console.error('getComponent mismatch ' + JSON.stringify(proper)); process.exit(1); }
console.log('interleave regression ok: naive corrupts, getComponent exact on strided fixture');
JS
  LATEST_RUN=$(ls -d "$LAB_DIR"/runs/neckline-* 2>/dev/null | sort | tail -n 1)
  [ -n "$LATEST_RUN" ] || { echo "preflight: no lane run for true-input controls" >&2; exit 1; }
  python3 "$LAB_DIR/decode-neckline-triangle-ids.py" --shots "$LATEST_RUN/shots" --label base --base-label "" --out "$JOB_TMP/triid-base-ctrl.json"
  python3 - "$JOB_TMP/triid-base-ctrl.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
for f, rec in d["files"].items():
    for b in ("tight_L", "right_L", "tight_R", "right_R"):
        assert rec["boxes"][b]["interior_px"] == 0, (f, b, "lit false positive")
print("true-input negative control ok: collar patches decode zero on lit base")
PY
  python3 "$LAB_DIR/decode-neckline-triangle-ids.py" --shots "$LATEST_RUN/shots" --label mid-class --out "$JOB_TMP/triid-midclass-ctrl.json"
  python3 - "$JOB_TMP/triid-midclass-ctrl.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
assert [c["code"] for c in d["contaminated_codes"]] == [514], d["contaminated_codes"]
short = {s["code"]: s["cell_count"] for s in d["selection_shortlist"]}
assert short.get(229, 0) >= 10, short
print("true-input mechanics ok: contaminated=[514], code-229 cells=%d" % short[229])
PY
  printf '{"selected_codes": [1, 2, 1782]}' > "$JOB_TMP/triid-sel.json"
  python3 "$LAB_DIR/build-neckline-triangle-candidate.py" --ids "$JOB_TMP/triid-sel.json" --out "$JOB_TMP/triangle-candidate.glb" --selection-out "$JOB_TMP/triangle_candidate_selection.json"
  python3 "$LAB_DIR/diff-neckline-triangle-candidate.py" "$PINNED_GLB" "$JOB_TMP/triangle-candidate.glb" --selection "$JOB_TMP/triangle_candidate_selection.json"
  echo "tri-id preflight ok (overlay/mapping/true-input controls/synthetic build+diff)"

  # CPU material-ID proof (writes neckline_materialid_proof.json/.jsonl in scope).
  python3 "$LAB_DIR/neckline_materialid_proof.py"

  # Candidate build to temp + converter diff, then stage in scope.
  python3 "$LAB_DIR/build-neckline-candidate.py" --out "$JOB_TMP/aisha-coverage-cards-neckline-candidate.glb" --selection-out "$JOB_TMP/neckline_candidate_selection.json"
  python3 "$LAB_DIR/diff-neckline-candidate.py" "$PINNED_GLB" "$JOB_TMP/aisha-coverage-cards-neckline-candidate.glb" --selection "$JOB_TMP/neckline_candidate_selection.json"
  mkdir -p "$LAB_DIR/candidate"
  cp "$JOB_TMP/aisha-coverage-cards-neckline-candidate.glb" "$LAB_DIR/candidate/aisha-coverage-cards-neckline-candidate.glb"
  cp "$JOB_TMP/neckline_candidate_selection.json" "$LAB_DIR/candidate/neckline_candidate_selection.json"
  CAND_SHA=$(shasum -a 256 "$LAB_DIR/candidate/aisha-coverage-cards-neckline-candidate.glb" | awk '{print $1}')
  CAND_BYTES=$(stat -f%z "$LAB_DIR/candidate/aisha-coverage-cards-neckline-candidate.glb")
  printf '%s  candidate/aisha-coverage-cards-neckline-candidate.glb\n' "$CAND_SHA" > "$LAB_DIR/candidate/SHA256SUM"
  echo "candidate staged: sha=$CAND_SHA bytes=$CAND_BYTES"
  echo "NECKLINE_CPU_PREFLIGHT_OK"
  echo "coordinator headed next (serial Chrome, ephemeral ports):"
  echo "  COORDINATOR_RUN=1 sh $LAB_DIR/run-neckline-ab.sh"
  echo "  TRI_ID=1 COORDINATOR_RUN=1 sh $LAB_DIR/run-neckline-ab.sh   # tri-id one-shot at a/b/c + CPU decode"
  echo "  TRI_ONLY=1 COORDINATOR_RUN=1 sh $LAB_DIR/run-neckline-ab.sh   # tri-id ONLY at a/b/c + decode (fast re-run, no other arms)"
  echo "  gates: mid-class collar pixels in {red,green,blue,background} with background>0 in collar opening;"
  echo "         mid-iso residual collar pixels prove body-partition source;"
  echo "         candidate purple area < base (tight+right, clone not up), pose-b held-out not up, cloth-floor ROI at floor."
  exit 0
fi

# ---- headed path: coordinator only ----
[ "${COORDINATOR_RUN:-}" = "1" ] || { echo "refusing headed run without COORDINATOR_RUN=1 (serial headed Chrome is coordinator-owned)" >&2; exit 2; }
if [ $# -gt 0 ]; then echo "unknown args (no scale flag): $*" >&2; exit 2; fi

FOUR_ACTOR=$(CDPATH= cd -- "$LAB_DIR/../.." && pwd)
HW=$FOUR_ACTOR/hardware
export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-neckline-ab-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
OUT=$LAB_DIR/runs/neckline-$(date -u +%Y%m%dT%H%M%SZ)-$$
mkdir -p "$LAB_DIR/runs" "$LAB_DIR/logs" "$OUT/shots" "$OUT/custody"
LOG=$LAB_DIR/logs/neckline-$(date -u +%Y%m%dT%H%M%SZ)-$$.log
echo "lab=$OUT treatment=neckline-mid-v1+neckline-candidate-v1" | tee "$LOG"

STAGE_TMP=$JOB_TMP/stage-tmp
mkdir -p "$STAGE_TMP"
TMPDIR="$STAGE_TMP" sh "$HW/stage.sh" >>"$LOG" 2>&1
STAGED=$(echo "$STAGE_TMP"/openclinxr-four-actor-*/mac-lane)
[ -d "$STAGED/ward" ] || { echo "stage failed (no mac-lane)" >&2; exit 1; }
node --check "$STAGED/ward/ward-server.mjs"
sh "$FOUR_ACTOR/source-profile/skeleton/harness/stage-shared-ward.sh" "$STAGED" >>"$LOG" 2>&1
cp "$STAGED/ward/ward.mjs" "$JOB_TMP/ward-shared.mjs"

CAND_GLB=${NECKLINE_CANDIDATE_GLB:-"$LAB_DIR/candidate/aisha-coverage-cards-neckline-candidate.glb"}
CAND_RECEIPT=${NECKLINE_CANDIDATE_RECEIPT:-"$LAB_DIR/candidate/neckline_candidate_selection.json"}
[ -f "$CAND_GLB" ] || { echo "candidate GLB not staged (run --cpu-preflight first)" >&2; exit 1; }
CAND_SHA=$(shasum -a 256 "$CAND_GLB" | awk '{print $1}')
CAND_BYTES=$(stat -f%z "$CAND_GLB")
SEL_SHA_EXPECT=$(jq -er '.candidate_sha256' "$CAND_RECEIPT")
CAND_TRI_COUNT=$(jq -er '.triangles_moved // 18' "$CAND_RECEIPT")
[ "$CAND_SHA" = "$SEL_SHA_EXPECT" ] || { echo "candidate sha drift vs selection file" >&2; exit 1; }
cp "$CAND_GLB" "$STAGED/ward/neckline-candidate.glb"
python3 - "$STAGED/ward/ward-server.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
anchor = "    '/four-actor-clone-hook.mjs':"
entry = "    '/neckline-candidate.glb': { file: path.join(HERE, 'neckline-candidate.glb'), contentType: 'model/gltf-binary' },\n"
assert s.count(anchor) == 1, 'private server route drift'
if entry not in s:
    p.write_text(s.replace(anchor, entry + anchor))
PY
node --check "$STAGED/ward/ward-server.mjs"

pose_params() {
  case "$1" in
    a) echo "1.9 1.1 0 1001" ;;
    b) echo "2.7 2.4 -4 1002" ;;
    c) echo "1.9 1.1 8 1003" ;;
    *) echo "unknown pose $1" >&2; exit 2 ;;
  esac
}

prepare_variant_ward() { # $1 = arm
  variant="$JOB_TMP/ward-shot.mjs"
  case "$1" in
    base) cp "$JOB_TMP/ward-shared.mjs" "$variant" ;;
    mid-class)
      node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode class \
        --in "$JOB_TMP/ward-shared.mjs" --out "$variant" >>"$LOG" 2>&1 ;;
    mid-iso)
      node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode iso \
        --in "$JOB_TMP/ward-shared.mjs" --out "$variant" >>"$LOG" 2>&1 ;;
    candidate)
      node "$LAB_DIR/apply-neckline-candidate-overlay.mjs" --candidate \
        --glb-sha "$CAND_SHA" --glb-bytes "$CAND_BYTES" --triangle-count "$CAND_TRI_COUNT" \
        --in "$JOB_TMP/ward-shared.mjs" --out "$variant" >>"$LOG" 2>&1 ;;
    tri-id)
      node "$LAB_DIR/apply-neckline-triangle-id-overlay.mjs" --tri-id \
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
  case "$1" in
    base)
      if grep -q "NECKLINE-MID-V1\|NECKLINE-CANDIDATE-V1\|NECKLINE-TRI-ID-V1" "$STAGED/ward/ward.mjs"; then
        echo "control contaminated with neckline marker" >&2
        exit 1
      fi ;;
    mid-class) grep -q "NECKLINE-MID-V1:class" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; } ;;
    mid-iso) grep -q "NECKLINE-MID-V1:iso" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; } ;;
    candidate) grep -q "NECKLINE-CANDIDATE-V1" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; } ;;
    tri-id) grep -q "NECKLINE-TRI-ID-V1" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; } ;;
  esac
}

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
  if (t.includes('NECKLINE-MID-V1') || t.includes('NECKLINE-CANDIDATE-V1')) throw new Error('served scene contaminated');
  fs.writeFileSync(process.env.JOB_TMP + '/aisha-scene.served.sha256', crypto.createHash('sha256').update(t).digest('hex') + '  served-aisha-scene.mjs\n');
} finally { await base.close(); }
" || { echo "served-bytes custody fetch failed" >&2; exit 1; }
cp "$JOB_TMP/aisha-scene.served.sha256" "$OUT/custody/scene.stock.sha256"
printf '%s  neckline-candidate.glb (private staged route)\n' "$CAND_SHA" > "$OUT/custody/candidate.glb.sha256"

VIEWS_JSON="$VISUAL_LAB/review-local/face-near-oblique.json"
# TRI_ONLY=1 (coordinator): re-run the failed tri-id arm alone at a/b/c +
# decode, without repeating base/mid/candidate captures. Staging + custody +
# seam + tri-id fixture asserts still run; base-relative compares are skipped
# (no base shots in this OUT; internal views consistency across a/b/c instead).
if [ "${TRI_ONLY:-0}" = "1" ]; then
  SERVER_MOD="$STAGED/ward/ward-server.mjs"
  prepare_variant_ward "tri-id"
  for pose in a b c; do
    set -- $(pose_params "$pose")
    node "$VISUAL_LAB/quality-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws 6 \
      --frame "$4" --pose "$pose" --label "tri-id" \
      --out-dir "$OUT/shots" --raster 1792x1792 --views-json "$VIEWS_JSON" >>"$LOG" 2>&1
  done
  export SERVER_MOD ARM="tri-id" OUT
  node --input-type=module -e "
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const mod = process.env.SERVER_MOD, out = process.env.OUT;
const { startWardServer } = await import(pathToFileURL(mod).href);
const w = await startWardServer({ raster: '1792x1792' });
try {
  const s = await (await fetch(w.url.replace('/ward.html', '/seam.json'))).json();
  fs.writeFileSync(out + '/custody/seam.tri-id.json', JSON.stringify(s, null, 1));
} finally { await w.close(); }
" || { echo "seam envelope fetch failed for tri-id" >&2; exit 1; }
  python3 - "$OUT" <<'PY'
import json, sys
from pathlib import Path
out = Path(sys.argv[1])
docs = {}
for pose in ('a', 'b', 'c'):
    doc = json.loads((out / 'shots' / f'tri-id.{pose}.json').read_text())
    assert doc['meta']['canvas'] == [3584, 1792], ('tri-id', pose)
    assert doc['meta']['actualSamples'] == 4, ('tri-id', pose)
    assert doc['meta']['requestedSamples'] == 4, ('tri-id', pose)
    assert doc['meta']['detailProfile'] == 'high', ('tri-id', pose)
    docs[pose] = doc
assert docs['b']['params']['viewsSha256'] == docs['a']['params']['viewsSha256'] == docs['c']['params']['viewsSha256'], 'tri-id views drift across poses'
print('tri-id-only fixture assertions ok (output raster + 4x bind + high detail + shared explicit views a/b/c; no base compare in TRI_ONLY)')
PY
  python3 "$LAB_DIR/decode-neckline-triangle-ids.py" --shots "$OUT/shots" --label tri-id --out "$OUT/neckline-triangle-ids.json"
  echo "tri-id-only captured + decoded: $OUT/neckline-triangle-ids.json (selection stays explicit; candidate provisional)"
  echo "done: $OUT (TRI_ONLY tri-id re-run; optical feasibility only; no latency claim)"
  exit 0
fi
ARMS="base mid-class mid-iso candidate"
POSES="${POSES:-a b}"
[ "${STRESS:-0}" = "1" ] && POSES="$POSES c"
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
      --out-dir "$OUT/shots" --raster 1792x1792 --views-json "$VIEWS_JSON" >>"$LOG" 2>&1
  done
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

python3 - "$OUT" <<'PY'
import json, sys
from pathlib import Path
out = Path(sys.argv[1])
for arm in ('base', 'mid-class', 'mid-iso', 'candidate'):
    for pose in ('a', 'b'):
        doc = json.loads((out / 'shots' / f'{arm}.{pose}.json').read_text())
        assert doc['meta']['canvas'] == [3584, 1792], (arm, pose, doc['meta']['canvas'])
        assert doc['meta']['actualSamples'] == 4, (arm, pose)
        assert doc['meta']['requestedSamples'] == 4, (arm, pose)
        assert doc['meta']['detailProfile'] == 'high', (arm, pose)
        assert doc['params']['viewsSha256'] == json.loads((out / 'shots' / 'base.a.json').read_text())['params']['viewsSha256'], (arm, pose, 'views drift')
print('fixture assertions ok (output raster + 4x bind + high detail + shared explicit views on all arms)')
PY

if [ "${TRI_ID:-0}" = "1" ]; then
  prepare_variant_ward "tri-id"
  for pose in a b c; do
    set -- $(pose_params "$pose")
    node "$VISUAL_LAB/quality-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws 6 \
      --frame "$4" --pose "$pose" --label "tri-id" \
      --out-dir "$OUT/shots" --raster 1792x1792 --views-json "$VIEWS_JSON" >>"$LOG" 2>&1
  done
  export SERVER_MOD ARM="tri-id" OUT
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
" || { echo "seam envelope fetch failed for tri-id" >&2; exit 1; }
  python3 - "$OUT" <<'PY'
import json, sys
from pathlib import Path
out = Path(sys.argv[1])
for pose in ('a', 'b', 'c'):
    doc = json.loads((out / 'shots' / f'tri-id.{pose}.json').read_text())
    assert doc['meta']['canvas'] == [3584, 1792], ('tri-id', pose)
    assert doc['meta']['actualSamples'] == 4, ('tri-id', pose)
    assert doc['meta']['requestedSamples'] == 4, ('tri-id', pose)
    assert doc['meta']['detailProfile'] == 'high', ('tri-id', pose)
    assert doc['params']['viewsSha256'] == json.loads((out / 'shots' / 'base.a.json').read_text())['params']['viewsSha256'], ('tri-id', pose, 'views drift')
print('tri-id fixture assertions ok (output raster + 4x bind + high detail + shared explicit views)')
PY
  python3 "$LAB_DIR/decode-neckline-triangle-ids.py" --shots "$OUT/shots" --label tri-id --out "$OUT/neckline-triangle-ids.json"
  echo "tri-id captured + decoded: $OUT/neckline-triangle-ids.json (selection stays explicit; candidate provisional)"
fi

python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/base.a.png" --b "$OUT/shots/base.a-repeat.png" --out "$OUT/compare-stability.json" | tee -a "$LOG"
for pair in "base.a mid-class.a" "base.a mid-iso.a" "base.a candidate.a" "base.b candidate.b"; do
  set -- $pair
  python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/$1.png" --b "$OUT/shots/$2.png" --out "$OUT/compare-$1-vs-$2.json" | tee -a "$LOG"
done
python3 "$LAB_DIR/score-neckline-areas.py" "$OUT"
echo "done: $OUT (optical feasibility only; no latency claim; promotion requires a separate GPU-budget grant + worn-headset gate)"
