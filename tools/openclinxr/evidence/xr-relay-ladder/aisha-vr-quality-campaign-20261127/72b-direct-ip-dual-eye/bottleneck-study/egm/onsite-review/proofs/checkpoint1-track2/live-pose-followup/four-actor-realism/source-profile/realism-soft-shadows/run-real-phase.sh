#!/bin/sh
# run-real-phase.sh — REAL Ward Mac fixed-five vs stock shadow PHASE evaluator.
# CPU worker owns this file + score-real-phase.py only; coordinator owns all
# GPU process runs (serial system Chrome, ephemeral ports, cleanup traps).
# This worker runs --phase-proof ONLY (syntax, anchor audits, synthetic
# self-tests, views-matrix math; no browser/GPU/device/persistent servers).
#
# Arms (same staged fixture, ONE change: shadow filter; 1792x1792/eye coded
# output, real 4x MSAA bind, full Ward, same independently-phased 4 rigs,
# fixed actor time/frame, identical lighting, TRUE interior floor-live views):
#   base   control: staged four-actor ward.mjs.4 served as ward.mjs
#          (2048 live stride-2 stock 5-tap rotating PCF).
#   s      treatment: SAME file with ONLY the ward-scoped stable-PCF installer
#          spliced in (fixed 5-tap circular cross, receiver-plane derivatives,
#          pinned stable-pcf.ts @ 89c34be9c) + fourActor-forwarded softShadow
#          receipt. ConfigureShadows call byte-untouched (2048/s2).
#
# Phase sweep (ordered micro-yaw around center, signed subpixels via the eye
# view matrices the driver applies as local-Y column-major rotors):
#   y0..y4 = -0.04 -0.02 0 +0.02 +0.04 deg at body 1.9 / speech 1.1 / frame
#   1001, warm 6, --views-json floor-live.json. Expected center shift
#   dx = 896 * 1.0723 * radians(yaw): 0.02deg ~= +0.33px (subpixel, signed).
# Plus base.y2-repeat: same center yaw re-capture (A/A nominal floor).
# Total: 11 static captures, image-only (no cost/pacing arm on this rung).
#
# No existing browser-session reuse: quality-shot.mjs owns its ephemeral
# headed-Chrome+CDP session per capture by design (sibling runner unmodified);
# planting a shared session would touch sibling code outside this lane.
#
# Usage:
#   sh run-real-phase.sh --phase-proof
#   COORDINATOR_RUN=1 sh run-real-phase.sh [--views-json PATH]  # coordinator
set -eu
LAB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export LAB
VISUAL_LAB=$LAB/../visual-lab
YAWS="-0.04 -0.02 0 0.02 0.04"
BODY=1.9
SPEECH=1.1
FRAME=1001
WARM=6
VIEWS_JSON="$VISUAL_LAB/review-local/floor-live.json"

if [ "${1:-}" = "--phase-proof" ]; then
  echo "real-phase proof: syntax + anchor audit + synthetic self-test (no browser/GPU/device)"
  [ "$#" -eq 1 ] || { echo "proof: --phase-proof takes no further args" >&2; exit 2; }
  sh -n "$LAB/run-real-phase.sh"
  python3 -m py_compile "$LAB/score-real-phase.py"
  node --check "$LAB/apply-softshadow-overlay.mjs"
  node --check "$VISUAL_LAB/quality-shot.mjs"
  node --check "$VISUAL_LAB/quality-driver.js"
  python3 -m py_compile "$VISUAL_LAB/compare-shots.py"
  node "$VISUAL_LAB/quality-shot.mjs" --help >/dev/null

  SEALED71=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/candidate/aisha-scene.mjs
  SEALED72W=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward.mjs
  SEALED72S=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-server.mjs
  for f in "$SEALED71" "$SEALED72W" "$SEALED72S"; do
    [ -f "$f" ] || { echo "proof: pinned source absent: $f" >&2; exit 1; }
  done
  audit_once() { # file needle
    n=$(grep -c -F "$2" "$1" || true)
    [ "$n" = "1" ] || { echo "proof: anchor drift in $(basename "$1"): [$n]x $2" >&2; exit 1; }
  }
  audit_once "$SEALED71" "function configureShadows(size, stride=1, freeze=false)"
  audit_once "$SEALED71" "frames % shadowStride === 0"
  audit_once "$SEALED72W" "const shadow = scene.configureShadows(2048, 2, false);"
  audit_once "$SEALED72W" "  scene.applySourceAA(4);"
  audit_once "$SEALED72W" "sourceAA.actualSamples !== 4"
  audit_once "$SEALED72W" "  scene.applyDetailProfile('high');"
  audit_once "$SEALED72W" "import { rewriteDarkDirectional, installDarkDirectional } from '/aa-dark-directional.mjs';"
  grep -q -F "if(!((width===3360&&height===1760)||(width===3584&&height===1792)||(width===4096&&height===2048)))throw Error('Source MSAA requires 3360x1760|3584x1792|4096x2048 eye-pair source [lane72b-ward-msaa-native-allowlist-v1]')" "$SEALED72S" \
    || { echo "proof: ward-server allowlist seam drift" >&2; exit 1; }
  if grep -q -F "matteRoom" "$SEALED72W"; then echo "proof: sealed ward carries matteRoom" >&2; exit 1; fi
  if grep -q -F "REALISM-SOFTSHADOW-V1" "$SEALED72W"; then echo "proof: sealed ward carries softshadow" >&2; exit 1; fi
  THREEMOD=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/apps/arena/xr-relay-reference-variants/node_modules/three/build/three.module.js
  [ -f "$THREEMOD" ] || { echo "proof: pinned three.module.js absent" >&2; exit 1; }
  for anchor in "float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {" "vogelDiskSample( 4, 5, phi )" "#elif defined( SHADOWMAP_TYPE_VSM )"; do
    grep -q -F "$anchor" "$THREEMOD" || { echo "proof: pinned three chunk drift: $anchor" >&2; exit 1; }
  done
  git -C /Users/patrick/.codex/worktrees/72b-onsite-benchmark show 89c34be9c:tools/openclinxr/evidence/makehuman-meshopt-study/realism-light/stable-pcf.ts > "$LAB/.preflight-pinned-pcf.tmp" 2>/dev/null \
    || { echo "proof: pinned stable-pcf.ts not resolvable at 89c34be9c" >&2; exit 1; }
  grep -q -F "x * x + y * y <= 9" "$LAB/.preflight-pinned-pcf.tmp" || { echo "proof: pinned kernel drift" >&2; rm -f "$LAB/.preflight-pinned-pcf.tmp"; exit 1; }
  grep -q -F "visibility / 29.0" "$LAB/.preflight-pinned-pcf.tmp" || { echo "proof: pinned divisor drift" >&2; rm -f "$LAB/.preflight-pinned-pcf.tmp"; exit 1; }
  rm -f "$LAB/.preflight-pinned-pcf.tmp"
  # Derived 5-tap divisor lives in the owned overlay (same algorithm, 5.0 for 5 taps).
  grep -q -F "return mix( 1.0, visibility / ' + divisor + '" "$LAB/apply-softshadow-overlay.mjs" \
    || { echo "proof: overlay divisor seam drift" >&2; exit 1; }
  grep -q -F "const divisor = taps === 29 ? '29.0' : taps === 13 ? '13.0' : '5.0';" "$LAB/apply-softshadow-overlay.mjs" \
    || { echo "proof: overlay 5-tap divisor drift" >&2; exit 1; }
  for anchor in "__wardQuality" "setPreviewTime" "toDataURL" "warmDraws" "RESYNC_FRAME"; do
    grep -q -F "$anchor" "$VISUAL_LAB/quality-driver.js" || { echo "proof: quality-driver reuse anchor lost: $anchor" >&2; exit 1; }
  done
  for anchor in "fourActor" "shadow" "actualSamples" "detailProfile"; do
    grep -q -F "$anchor" "$VISUAL_LAB/quality-driver.js" || { echo "proof: quality-driver forward anchor lost: $anchor" >&2; exit 1; }
  done

  # True-camera views file: exact eyes, finite 16-arrays, subpixel derivation.
  [ -f "$VIEWS_JSON" ] || { echo "proof: views file absent: $VIEWS_JSON" >&2; exit 1; }
  python3 - "$VIEWS_JSON" <<'PY'
import json, math, sys
doc = json.load(open(sys.argv[1]))
vs = doc["views"] if isinstance(doc, dict) else doc
assert len(vs) == 2 and {v["eye"] for v in vs} == {"left", "right"}, "want [left,right]"
for v in vs:
    for k in ("viewMatrix", "projectionMatrix"):
        a = v[k]
        assert len(a) == 16 and all(math.isfinite(x) for x in a), (v["eye"], k)
p0 = float([v for v in vs if v["eye"] == "left"][0]["projectionMatrix"][0])
shifts = {y: 896.0 * p0 * math.radians(y) for y in (-0.04, -0.02, 0.0, 0.02, 0.04)}
assert shifts[-0.04] < shifts[-0.02] < shifts[0.0] == 0.0 < shifts[0.02] < shifts[0.04]
assert abs(shifts[0.02]) < 1.0 and abs(shifts[0.04]) < 1.0, shifts
print("views-matrix subpixel proof ok (p0=%.6f dx002=%+.3fpx dx004=%+.3fpx)" % (p0, shifts[0.02], shifts[0.04]))
PY

  # Overlay seam dry-run on a synthetic fixture (no sealed bytes) + scorer self-test.
  export JOB_TMP
  JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-realphases-XXXXXX")
  cleanup_job() { rm -rf "$JOB_TMP"; }
  trap cleanup_job EXIT INT TERM
  python3 - <<'PY'
import os
d = os.environ["JOB_TMP"]
ward = (
  "import { rewriteDarkDirectional, installDarkDirectional } from '/aa-dark-directional.mjs';\n"
  "void 'fourActor clone hook keeper';\n"
  "  scene.applySourceAA(4);\n"
  "const wardReceiptFixture={\n"
  "    route: 'lane72b-ward-flat-sbs-v1',\n"
  "    raster: RASTER_NAME,\n"
  "    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },\n"
  "};\n"
  "void (sourceAA.actualSamples !== 4);\n"
  "  const shadow = scene.configureShadows(2048, 2, false);\n"
  "  scene.applyDetailProfile('high');\n"
  "void 'applySourceAA(4) keeper';\n"
  "void 'knownA2cPreserved keeper';\n"
)
open(d + "/ward.fixture.mjs", "w").write("const y = 2;\n" + ward)
PY
  node "$LAB/apply-softshadow-overlay.mjs" --softshadow --check --in "$JOB_TMP/ward.fixture.mjs" --taps 5
  node "$LAB/apply-softshadow-overlay.mjs" --softshadow --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.s5.mjs" --taps 5
  node --check "$JOB_TMP/ward.s5.mjs"
  grep -q -F "installWardStablePcf(THREE, 5);" "$JOB_TMP/ward.s5.mjs" || { echo "proof: taps=5 install call lost" >&2; exit 1; }
  python3 "$VISUAL_LAB/compare-shots.py" --self-test >/dev/null || { echo "proof: comparator self-test failed" >&2; exit 1; }
  python3 "$LAB/score-real-phase.py" --self-test || { echo "proof: scorer self-test failed" >&2; exit 1; }
  echo "REAL_PHASE_PROOF_OK"
  echo "coordinator: COORDINATOR_RUN=1 sh run-real-phase.sh [--views-json $VIEWS_JSON]"
  exit 0
fi

# ---- headed path: coordinator only ----
[ "${COORDINATOR_RUN:-}" = "1" ] || { echo "refusing headed run without COORDINATOR_RUN=1 (serial headed Chrome is coordinator-owned)" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --views-json) VIEWS_JSON="${2:?--views-json needs a value}"; shift 2 ;;
    --views-json=*) VIEWS_JSON="${1#--views-json=}"; shift ;;
    *) echo "unknown arg $1 (want [--views-json PATH])" >&2; exit 2 ;;
  esac
done
[ -f "$VIEWS_JSON" ] || { echo "--views-json not found: $VIEWS_JSON" >&2; exit 2; }
echo "lab=$LAB views=$VIEWS_JSON"

FOUR_ACTOR=$(CDPATH= cd -- "$LAB/../.." && pwd)
HW=$FOUR_ACTOR/hardware
export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-real-phase-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
OUT=$LAB/runs/real-phase-$(date -u +%Y%m%dT%H%M%SZ)-$$
mkdir -p "$LAB/runs" "$LAB/logs" "$OUT/shots/quality" "$OUT/custody"
LOG=$LAB/logs/real-phase-$(date -u +%Y%m%dT%H%M%SZ)-$$.log
echo "lab=$LAB out=$OUT views=$VIEWS_JSON body=$BODY speech=$SPEECH frame=$FRAME warm=$WARM" | tee "$LOG"

export STAGE_TMP=$JOB_TMP/stage-tmp
mkdir -p "$STAGE_TMP"
TMPDIR="$STAGE_TMP" sh "$HW/stage.sh" >>"$LOG" 2>&1
STAGED=$(echo "$STAGE_TMP"/openclinxr-four-actor-*/mac-lane)
[ -d "$STAGED/ward" ] || { echo "stage failed (no mac-lane)" >&2; exit 1; }
node --check "$STAGED/ward/ward-server.mjs"
sh "$FOUR_ACTOR/source-profile/skeleton/harness/stage-shared-ward.sh" "$STAGED" >>"$LOG" 2>&1

prepare_variant_ward() { # $1 = arm (base|s)
  variant="$JOB_TMP/ward-realphases.mjs"
  case "$1" in
    base) cp "$STAGED/ward/ward.mjs.4" "$variant" ;;
    s)
      node "$LAB/apply-softshadow-overlay.mjs" --softshadow \
        --in "$STAGED/ward/ward.mjs.4" --out "$variant" \
        --taps 5 >>"$LOG" 2>&1 ;;
    *) echo "unknown arm $1" >&2; exit 1 ;;
  esac
  node "$FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs" --mode share --in "$variant" --out "$JOB_TMP/share-variant.mjs" >>"$LOG" 2>&1
  mv "$JOB_TMP/share-variant.mjs" "$variant"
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
  grep -q "scene.applySourceAA(4);" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost 4x" >&2; exit 1; }
  grep -q "scene.applyDetailProfile('high');" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost high detail" >&2; exit 1; }
  grep -q -F "scene.configureShadows(2048, 2, false);" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost stock 2048/s2" >&2; exit 1; }
  if grep -q -F "matteRoom" "$STAGED/ward/ward.mjs"; then echo "variant $1 carries dim token" >&2; exit 1; fi
  if [ "$1" = "base" ]; then
    if grep -q "REALISM-SOFTSHADOW-V1" "$STAGED/ward/ward.mjs"; then
      echo "control contaminated with softshadow treatment" >&2
      exit 1
    fi
  else
    [ "$(grep -c -F "REALISM-SOFTSHADOW-V1" "$STAGED/ward/ward.mjs")" = "3" ] || { echo "variant $1 marker count drift" >&2; exit 1; }
    grep -q -F "installWardStablePcf(THREE, 5);" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost filter install" >&2; exit 1; }
  fi
}

SERVER_MOD="$STAGED/ward/ward-server.mjs"
node --input-type=module -e "
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const mod = '$SERVER_MOD';
const { startWardServer } = await import(pathToFileURL(mod).href);
const base = await startWardServer({ raster: '1792x1792' });
try {
  const t = await (await fetch(base.url.replace('/ward.html', '/aisha-scene.mjs'))).text();
  if (!t.includes('[lane72b-ward-msaa-native-allowlist-v1]')) throw new Error('served scene lacks active allowlist seam');
  const sha = crypto.createHash('sha256').update(t).digest('hex');
  fs.writeFileSync('$OUT/custody/scene.stock.sha256', sha + '  served-/aisha-scene.mjs (stock, untransformed)\n');
  const seam = await (await fetch(base.url.replace('/ward.html', '/seam.json'))).json();
  if (!seam || !seam.id) throw new Error('seam envelope missing');
  fs.writeFileSync('$OUT/custody/seam.stock.json', JSON.stringify(seam, null, 1));
} finally { await base.close(); }
" >>"$LOG" 2>&1 || { echo "served-bytes stock proof failed" >&2; exit 1; }

i=0
for arm in s base; do
  prepare_variant_ward "$arm"
  i=0
  for yaw in $YAWS; do
    # shellcheck disable=SC2086
    node "$VISUAL_LAB/quality-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$BODY" --speech-time "$SPEECH" --yaw-deg "$yaw" --warm-draws "$WARM" \
      --frame "$FRAME" --pose "y$i" --label "$arm" \
      --out-dir "$OUT/shots/quality" --raster 1792x1792 --views-json "$VIEWS_JSON" >>"$LOG" 2>&1
    i=$((i + 1))
  done
  if [ "$arm" = "base" ]; then
    # shellcheck disable=SC2086
    node "$VISUAL_LAB/quality-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$BODY" --speech-time "$SPEECH" --yaw-deg 0 --warm-draws "$WARM" \
      --frame "$FRAME" --pose "y2-repeat" --label base \
      --out-dir "$OUT/shots/quality" --raster 1792x1792 --views-json "$VIEWS_JSON" >>"$LOG" 2>&1
  fi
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
" >>"$LOG" 2>&1 || { echo "seam envelope fetch failed for $arm" >&2; exit 1; }
done

# Fixture assertions on every record (stock drivers forward the fourActor
# object, so the filter witness lives in meta.fourActor.softShadow on the
# s-arm and must be ABSENT on the base control).
export OUT
python3 - <<'PY'
import json, os
from pathlib import Path
out = Path(os.environ['OUT'])
for arm in ('base', 's'):
    poses = ('y0', 'y1', 'y2', 'y3', 'y4', 'y2-repeat') if arm == 'base' else ('y0', 'y1', 'y2', 'y3', 'y4')
    for pose in poses:
        q = json.loads((out / 'shots' / 'quality' / f'{arm}.{pose}.json').read_text())
        m = q['meta']
        assert m['canvas'] == [3584, 1792], (arm, pose, m['canvas'])
        assert m['actualSamples'] == 4 and m['requestedSamples'] == 4, (arm, pose)
        assert m['detailProfile'] == 'high', (arm, pose)
        assert m['fourActor'] is not None and m['fourActor'].get('count') == 4, (arm, pose)
        sh = m['shadow']
        assert sh and sh['shadowMap'] == [2048, 2048] and sh['stride'] == 2 and sh['frozen'] is False, (arm, pose, sh)
        assert m.get('explicitViews') is True, (arm, pose, 'views must be explicit floor-live')
        if arm == 'base':
            assert 'softShadow' not in m['fourActor'], (arm, pose, 'control carries filter witness')
        else:
            ss = m['fourActor'].get('softShadow')
            assert ss and ss['arm'] == 'softshadow-s5-v1' and ss['taps'] == 5, (arm, pose, ss)
            assert ss['size'] == 2048 and ss['stride'] == 2 and ss['shadowPin'] == '89c34be9c', (arm, pose, ss)
        assert q['params']['frame'] == 1001, (arm, pose)
        assert abs(q['params']['bodyTime'] - 1.9) < 1e-12 and abs(q['params']['speechTime'] - 1.1) < 1e-12, (arm, pose)
print('fixture assertions ok (output raster + 4x bind + 2048/s2/live + high + fourActor4 + filter witness s-only + explicit views)')
PY

# Per-step pinned-comparator deltas (read-only reuse; report-only here).
i=0
for yaw in $YAWS; do
  python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/quality/base.y$i.png" --b "$OUT/shots/quality/s.y$i.png" --out "$OUT/compare-step-y$i.json" | tee -a "$LOG"
  i=$((i + 1))
done
python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/quality/base.y2.png" --b "$OUT/shots/quality/base.y2-repeat.png" --out "$OUT/compare-aa.json" | tee -a "$LOG"

# Fail-closed phase score (exit nonzero on FAIL; report always written).
python3 "$LAB/score-real-phase.py" --out "$OUT" --views-json "$VIEWS_JSON" | tee -a "$LOG"
echo "done: $OUT (source-local phase only; no source->Quest pace claim; promotion requires worn-headset gate)"
