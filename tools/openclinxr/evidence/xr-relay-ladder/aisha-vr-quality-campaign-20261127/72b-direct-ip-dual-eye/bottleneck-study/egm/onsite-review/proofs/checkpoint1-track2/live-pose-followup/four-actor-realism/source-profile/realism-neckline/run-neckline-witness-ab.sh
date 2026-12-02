#!/bin/sh
# run-neckline-witness-ab.sh — depth-preserving witness AB staging.
# Scope: writes ONLY under source-profile/realism-neckline/ (+ per-job TMPDIR).
# Worker runs --cpu-preflight ONLY (parse checks, anchor audits, synthetic
# dry-runs, CPU diagnosis; no browser/GPU/device). Headed runs are
# coordinator-owned: serial system Chrome (ANGLE Metal), ephemeral ports,
# cleanup traps. No latency or performance claim is made from screenshots.
#
# Context: the exact 19-triangle index patch measured a no-op (tight 3578 /
# right 11512 px exactly unchanged; full-frame delta 1076 px vs the 920 px A/A
# floor) because the prior class/tri-id debug arms substituted OPAQUE
# MeshBasicMaterial solids for native full-discard (MASK alpha-0 cutoff 0.5)
# hidden materials: debug color renders color+depth where the true surface
# renders neither. Static blue/purple overlap is therefore not causal
# evidence, and no further geometry substitution is supported.
#
# Arms (same fixture, one change at a time; 1792x1792/eye, real 4x MSAA bind,
# full Ward, same rigs/pose/lighting/gaze):
#   base        control: staged four-actor ward.mjs.4 served as ward.mjs
#   hidden-off  same fixture + NECKLINE-WITNESS-V1:hidden-off (visible=false
#               on the 7 native full-discard hidden materials only; shadow/
#               depth semantics preserved because discarded fragments already
#               contribute nothing to color, depth, or shadow-depth).
#               Expectation: pixel-identical to base within the A/A floor,
#               with purple persisting (decisive aperture proof).
#   tint-class  same fixture + NECKLINE-WITNESS-V1:tint-class (color-only
#               onBeforeCompile tint of native shirt->red / skin->green;
#               alpha/depth/side/blending/alphaTest untouched, hidden never
#               touched). Aperture renders as background/wall, distinct.
#   iso         reuse of frozen NECKLINE-MID-V1:iso (4 shirt meshes hidden at
#               load; residual collar pixels must come from the body partition).
#
# Usage:
#   sh run-neckline-witness-ab.sh --cpu-preflight
#   COORDINATOR_RUN=1 sh run-neckline-witness-ab.sh   # coordinator
set -eu
LAB=$(CDPATH=; cd -- "$(dirname -- "$0")" && pwd)
export LAB
LAB_DIR="${LAB_OVERRIDE:-$LAB}"
export LAB_DIR
VISUAL_LAB=$LAB_DIR/../visual-lab
if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "witness preflight: syntax + anchor audit + synthetic dry-run + CPU diagnosis (no browser/GPU/device)"
  node --check "$LAB_DIR/apply-neckline-witness-overlay.mjs"
  node --check "$LAB_DIR/apply-neckline-mid-overlay.mjs"
  node --check "$VISUAL_LAB/quality-shot.mjs"
  node --check "$VISUAL_LAB/quality-driver.js"
  python3 -m py_compile "$VISUAL_LAB/compare-shots.py"
  python3 -m py_compile "$LAB_DIR/neckline-witness-diagnose.py"
  sh -n "$LAB_DIR/run-neckline-witness-ab.sh"

  SEALED72WM=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward.mjs
  SEALEDPINS=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-pins.json
  for f in "$SEALED72WM" "$SEALEDPINS"; do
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
  if grep -q -F "NECKLINE-WITNESS-V1" "$SEALED72WM" || grep -q -F "neckline-witness-v1" "$SEALED72WM"; then
    echo "preflight: sealed page already carries a neckline-witness marker" >&2; exit 1;
  fi

  export JOB_TMP
  JOB_TMP=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/T}/openclinxr-neckline-witness-XXXXXX")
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
  for mode in hidden-off tint-class; do
    node "$LAB_DIR/apply-neckline-witness-overlay.mjs" --witness --mode "$mode" --in "$JOB_TMP/ward.fixture.mjs" --check
    node "$LAB_DIR/apply-neckline-witness-overlay.mjs" --witness --mode "$mode" --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.$mode.mjs"
    node --check "$JOB_TMP/ward.$mode.mjs"
    grep -q "NECKLINE-WITNESS-V1:$mode" "$JOB_TMP/ward.$mode.mjs" || { echo "preflight: $mode marker lost" >&2; exit 1; }
    grep -q -F "scene.configureShadows(2048, 2, false);" "$JOB_TMP/ward.$mode.mjs" || { echo "preflight: shadow preservation lost ($mode)" >&2; exit 1; }
    grep -q -F "scene.applySourceAA(4);" "$JOB_TMP/ward.$mode.mjs" || { echo "preflight: MSAA preservation lost ($mode)" >&2; exit 1; }
    for bad in "new THREE.MeshBasicMaterial" "new THREE.MeshPhysicalMaterial" "MeshPhysicalMaterial(" "new THREE.MeshStandardMaterial" "new THREE.BufferGeometry" "setAttribute" "clearGroups" "o.geometry =" "clearcoat =" "clearcoat:" "RoomEnvironment(" "PMREMGenerator" ".envMap" "envMap:" "new THREE.DirectionalLight" "new THREE.HemisphereLight" "new THREE.AmbientLight" "XMLHttpRequest"; do
      if grep -q -F "$bad" "$JOB_TMP/ward.$mode.mjs"; then echo "preflight: forbidden construct in $mode: $bad" >&2; exit 1; fi
    done
    if node "$LAB_DIR/apply-neckline-witness-overlay.mjs" --witness --mode "$mode" --in "$JOB_TMP/ward.$mode.mjs" --out "$JOB_TMP/double.$mode.mjs" 2>/dev/null; then
      echo "preflight: $mode double-apply guard failed" >&2; exit 1;
    fi
  done
  # hidden-off must not rewrite materials at all; tint-class must keep alpha/depth lines intact.
  if grep -q "onBeforeCompile" "$JOB_TMP/ward.hidden-off.mjs"; then echo "preflight: hidden-off touches materials (must only toggle visible)" >&2; exit 1; fi
  grep -q "onBeforeCompile" "$JOB_TMP/ward.tint-class.mjs" || { echo "preflight: tint-class missing color-only hook" >&2; exit 1; }
  python3 -c "open('$JOB_TMP/ward.sealed1.mjs','w').write(open('$JOB_TMP/ward.fixture.mjs').read().replace('    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },\n',''))"
  if node "$LAB_DIR/apply-neckline-witness-overlay.mjs" --witness --mode hidden-off --in "$JOB_TMP/ward.sealed1.mjs" --out "$JOB_TMP/sealed1.out.mjs" 2>/dev/null; then
    echo "preflight: sealed-1-actor guard failed" >&2; exit 1;
  fi
  echo "overlay dry-runs ok (hidden-off/tint-class; no material swap, no geometry surgery; double-apply + sealed-1-actor refused)"

  python3 "$LAB_DIR/neckline-witness-diagnose.py"
  echo "NECKLINE_WITNESS_CPU_PREFLIGHT_OK"
  echo "coordinator headed next (serial Chrome, ephemeral ports):"
  echo "  COORDINATOR_RUN=1 sh $LAB_DIR/run-neckline-witness-ab.sh"
  echo "  gates: base vs hidden-off pixel-identity within A/A floor + purple persists (decisive aperture proof);"
  echo "         tint-class collar pixels in {red-tint, green-tint, background} with aperture distinct;"
  echo "         iso residual collar pixels prove body-partition source."
  exit 0
fi

# ---- headed path: coordinator only ----
[ "${COORDINATOR_RUN:-}" = "1" ] || { echo "refusing headed run without COORDINATOR_RUN=1 (serial headed Chrome is coordinator-owned)" >&2; exit 2; }
if [ $# -gt 0 ]; then echo "unknown args (no scale flag): $*" >&2; exit 2; fi

FOUR_ACTOR=$(CDPATH= cd -- "$LAB_DIR/../.." && pwd)
HW=$FOUR_ACTOR/hardware
export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-neckline-witness-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
OUT=$LAB_DIR/runs/neckline-witness-$(date -u +%Y%m%dT%H%M%SZ)-$$
mkdir -p "$LAB_DIR/runs" "$LAB_DIR/logs" "$OUT/shots" "$OUT/custody"
LOG=$LAB_DIR/logs/neckline-witness-$(date -u +%Y%m%dT%H%M%SZ)-$$.log
echo "lab=$OUT treatment=neckline-witness-v1" | tee "$LOG"

STAGE_TMP=$JOB_TMP/stage-tmp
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
    c) echo "1.9 1.1 8 1003" ;;
    *) echo "unknown pose $1" >&2; exit 2 ;;
  esac
}

prepare_variant_ward() { # $1 = arm
  variant="$JOB_TMP/ward-shot.mjs"
  case "$1" in
    base) cp "$JOB_TMP/ward-shared.mjs" "$variant" ;;
    hidden-off)
      node "$LAB_DIR/apply-neckline-witness-overlay.mjs" --witness --mode hidden-off \
        --in "$JOB_TMP/ward-shared.mjs" --out "$variant" >>"$LOG" 2>&1 ;;
    tint-class)
      node "$LAB_DIR/apply-neckline-witness-overlay.mjs" --witness --mode tint-class \
        --in "$JOB_TMP/ward-shared.mjs" --out "$variant" >>"$LOG" 2>&1 ;;
    iso)
      node "$LAB_DIR/apply-neckline-mid-overlay.mjs" --mid --mode iso \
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
      if grep -q "NECKLINE-WITNESS-V1\|NECKLINE-MID-V1" "$STAGED/ward/ward.mjs"; then
        echo "control contaminated with witness marker" >&2
        exit 1
      fi ;;
    hidden-off) grep -q "NECKLINE-WITNESS-V1:hidden-off" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; } ;;
    tint-class) grep -q "NECKLINE-WITNESS-V1:tint-class" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; } ;;
    iso) grep -q "NECKLINE-MID-V1:iso" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; } ;;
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
  if (t.includes('NECKLINE-WITNESS-V1') || t.includes('NECKLINE-MID-V1')) throw new Error('served scene contaminated');
  fs.writeFileSync(process.env.JOB_TMP + '/aisha-scene.served.sha256', crypto.createHash('sha256').update(t).digest('hex') + '  served-aisha-scene.mjs\n');
} finally { await base.close(); }
" || { echo "served-bytes custody fetch failed" >&2; exit 1; }
cp "$JOB_TMP/aisha-scene.served.sha256" "$OUT/custody/scene.stock.sha256"

VIEWS_JSON="$VISUAL_LAB/review-local/face-near-oblique.json"
ARMS="base hidden-off tint-class iso"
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
for arm in ('base', 'hidden-off', 'tint-class', 'iso'):
    for pose in ('a', 'b'):
        doc = json.loads((out / 'shots' / f'{arm}.{pose}.json').read_text())
        assert doc['meta']['canvas'] == [3584, 1792], (arm, pose)
        assert doc['meta']['actualSamples'] == 4, (arm, pose)
        assert doc['meta']['detailProfile'] == 'high', (arm, pose)
        assert doc['params']['viewsSha256'] == json.loads((out / 'shots' / 'base.a.json').read_text())['params']['viewsSha256'], (arm, pose, 'views drift')
print('fixture assertions ok (output raster + 4x bind + high detail + shared explicit views on all arms)')
PY

python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/base.a.png" --b "$OUT/shots/base.a-repeat.png" --out "$OUT/compare-stability.json" | tee -a "$LOG"
for pair in "base.a hidden-off.a" "base.a tint-class.a" "base.a iso.a" "base.b hidden-off.b"; do
  set -- $pair
  python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/$1.png" --b "$OUT/shots/$2.png" --out "$OUT/compare-$1-vs-$2.json" | tee -a "$LOG"
done
python3 - "$OUT" <<'PY'
import json, os, sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
out = Path(sys.argv[1])
lab = Path(os.environ["LAB_DIR"])
spec = spec_from_file_location("q72_png", lab.parent / "visual-lab" / "compare-shots.py")
png = module_from_spec(spec); spec.loader.exec_module(png)
boxes = {"tight": (450, 1050, 900, 1300), "right": (900, 1050, 1300, 1350), "clone": (1000, 650, 1500, 950)}
def purple_count(path):
    w, h, ch, px = png.decode_png(str(path))
    assert (w, h) == (3584, 1792)
    res = {}
    for name, (x0, y0, x1, y1) in boxes.items():
        c = 0
        for y in range(y0, y1):
            for o in range((y * w + x0) * ch, (y * w + x1) * ch, ch):
                r, g, b = px[o], px[o + 1], px[o + 2]
                if 95 < r < 185 and 55 < g < 130 and 85 < b < 165 and r - g > 15 and r - b < 55:
                    c += 1
        res[name] = c
    return res
areas = {}
for tag in ("base", "hidden-off", "tint-class", "iso"):
    for pose in ("a", "b"):
        areas[f"{tag}.{pose}"] = purple_count(out / "shots" / f"{tag}.{pose}.png")
stab = json.loads((out / "compare-stability.json").read_text())["full"]["pixelsDiffer"]
hoff = json.loads((out / "compare-base.a-vs-hidden-off.a.json").read_text())["full"]["pixelsDiffer"]
doc = {"scope": "neckline-witness gate, left eye + full-frame identity",
       "areas": areas, "stability_floor_px": stab,
       "hidden_off_full_px_differ": hoff,
       "gates": {
           "hidden_off_near_identical": hoff <= stab * 2,
           "purple_persists_hidden_off": areas["hidden-off.a"]["tight"] == areas["base.a"]["tight"] and areas["hidden-off.a"]["right"] == areas["base.a"]["right"],
           "iso_residual": areas["iso.a"]["tight"] + areas["iso.a"]["right"] > 0,
       }}
doc["pass"] = all(doc["gates"].values())
(out / "witness-gates.json").write_text(json.dumps(doc, indent=2) + "\n")
print(json.dumps(doc))
raise SystemExit(0 if doc["pass"] else 1)
PY
echo "done: $OUT (optical feasibility only; no latency claim; promotion requires a separate GPU-budget grant + worn-headset gate)"
