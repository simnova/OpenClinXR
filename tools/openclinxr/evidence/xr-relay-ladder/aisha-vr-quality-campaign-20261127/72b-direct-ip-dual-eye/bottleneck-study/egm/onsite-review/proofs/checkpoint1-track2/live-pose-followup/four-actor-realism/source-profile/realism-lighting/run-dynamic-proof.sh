#!/bin/sh
# run-dynamic-proof.sh — bounded Mac-only motion shadow-lag proof: 2048 stride-2 vs stride-1.
# Writes ONLY under source-profile/realism-lighting/ (runs-dynamic/, logs/).
# This worker runs --cpu-preflight ONLY (syntax, read-only anchor audits,
# synthetic-fixture transform dry-run, parity-ledger unit check, pinned + dynamic
# comparator self-tests, synthetic ROI end-to-end incl. gate; no browser/GPU/
# device/persistent servers/ADB/board/git). Headed runs are coordinator-owned:
# serial system Chrome (ANGLE Metal), one shadow size at a time, ephemeral ports,
# cleanup traps. No source->Quest pace claim, ever. No performance claim, ever.
#
# Why motion (measured context): static converged captures are BIT_EXACT across
# arms (compare-base.a-vs-s1.a.json verdict BIT_EXACT, 0 differing pixels; static
# GPU p95 ~6.8-6.95ms both arms), so stride-1 has no static pixel value to show.
# The sealed path refreshes shadows only when `frames % shadowStride === 0`, so
# under a one-step motion onset stride-2 renders new geometry with a stale shadow
# while stride-1 renders it fresh. This rung captures that onset with controlled
# parity and reads the difference in floor ROIs where the actor silhouette is
# excluded.
#
# Legs (same fixture, ONE change: shadow stride; all 1792x1792/eye coded
# output, real 4x MSAA bind, full Ward, same independently-phased 4 rigs,
# same T0/T1/views/frames across arms, identical camera, all materials untouched):
#   base control: staged four-actor ward.mjs.4 served as ward.mjs (2048 live stride-2).
#   s1   treatment: same file with ONLY the configureShadows call changed to
#        (SIZE, 1, false) + top-level lightingSource receipt witness (SIZE=2048).
#
# Capture (new dynamic-shadow-shot.mjs + dynamic-shadow-driver.js, one-shot
# two-phase per page load): resync draw at (0,0), W=7 (odd) warm draws at the
# initial onset T0=(1.9,1.1), capture PNG_initial (convergence control: both arms
# fresh at T0), then EXACTLY ONE motion draw at the final onset T1=(2.3,1.1)
# (body-only step, speech pinned to the same viseme anchor) and capture
# PNG_motion in the same task. Sealed frames ledger: startup consumed 0, resync
# consumes 1 (odd), warms consume 2..8 (last even -> stride-2 converged at T0),
# motion consumes 9 (odd -> stride-2 STALE T0 shadow under T1 geometry, stride-1
# FRESH T1 shadow under T1 geometry). The ledger is DERIVED (fixed counts +
# audited sealed modulo), not a GL counter; runtime proof is the sealed per-arm
# shadow receipt echoed in every record.
#
# Views: explicit per-eye matrices from visual-lab/review-local/floor-live.json
# by default (coordinator-stamped live view; sha recorded per record). Empty
# VIEWS_JSON falls back to sealed demoPose (actor-visible in visual-lab runs).
#
# Comparisons (compare-dynamic.py reuses the pinned visual-lab decode/metrics):
#   motion base vs s1      (positive: floor-ROI lag delta expected)
#   motion base vs repeat  (negative A/A: same arm, fresh load, same T0/T1/views)
#   initial base vs s1     (convergence control: both fresh at T0, expect ~floor)
# Gate (gate-dynamic.py): fixture/receipt/geometry fail-closed + ROI rule
#   F_AB >= absFloor and F_AB >= ratio * max(F_AA, F_INIT). INSUFFICIENT is a
#   measurement outcome, never a caption claim.
#
# Usage:
#   sh run-dynamic-proof.sh --cpu-preflight
#   COORDINATOR_RUN=1 sh run-dynamic-proof.sh [--size 2048] [--ratio N] [--abs-floor F] [--views-json PATH]
set -eu
LAB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export LAB
VISUAL_LAB=$LAB/../visual-lab
SIZE=2048
RATIO=10
ABS_FLOOR=0.0001
VIEWS_JSON=$VISUAL_LAB/review-local/floor-live.json
export VIEWS_JSON
if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "dynamic proof preflight: syntax + anchor audit + synthetic dry-run + parity + ROI end-to-end (no browser/GPU/device)"
  node --check "$LAB/dynamic-shadow-driver.js"
  node --check "$LAB/dynamic-shadow-shot.mjs"
  node --check "$VISUAL_LAB/quality-shot.mjs"
  node --check "$VISUAL_LAB/quality-driver.js"
  python3 -m py_compile "$LAB/compare-dynamic.py"
  python3 -m py_compile "$LAB/gate-dynamic.py"
  sh -n "$LAB/run-dynamic-proof.sh"
  node "$LAB/dynamic-shadow-shot.mjs" --help >/dev/null
  python3 "$VISUAL_LAB/compare-shots.py" --self-test >/dev/null || { echo "preflight: pinned comparator self-test failed" >&2; exit 1; }
  python3 "$LAB/compare-dynamic.py" --self-test || { echo "preflight: dynamic comparator self-test failed" >&2; exit 1; }

  # Read-only anchor audits (drift detectors; runners/drivers stay unmodified).
  SEALED71=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/candidate/aisha-scene.mjs
  SEALED72W=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward.mjs
  for f in "$SEALED71" "$SEALED72W"; do
    [ -f "$f" ] || { echo "preflight: pinned source absent: $f" >&2; exit 1; }
  done
  audit_once() { # file needle
    n=$(grep -c -F "$2" "$1" || true)
    [ "$n" = "1" ] || { echo "preflight: anchor drift in $(basename "$1"): [$n]x $2" >&2; exit 1; }
  }
  audit_once "$SEALED71" "function configureShadows(size, stride=1, freeze=false)"
  audit_once "$SEALED71" "frames % shadowStride === 0"
  audit_once "$SEALED72W" "const shadow = scene.configureShadows(2048, 2, false);"
  audit_once "$VISUAL_LAB/quality-driver.js" "window.__wardQuality"
  audit_once "$LAB/dynamic-shadow-driver.js" "window.__wardDynamic"
  for anchor in "bodyTime0" "bodyTime1" "warmDraws % 2" "motion sealed frames" "toDataURL"; do
    grep -q -F -- "$anchor" "$LAB/dynamic-shadow-driver.js" || { echo "preflight: dynamic driver anchor lost: $anchor" >&2; exit 1; }
  done
  for anchor in "__wardDynamic" "frame-0" "frame-1" "body-time-0" "body-time-1" "--headless"; do
    grep -q -F -- "$anchor" "$LAB/dynamic-shadow-shot.mjs" || { echo "preflight: dynamic shot anchor lost: $anchor" >&2; exit 1; }
  done
  if [ -n "$VIEWS_JSON" ]; then
    [ -f "$VIEWS_JSON" ] || { echo "preflight: views file absent: $VIEWS_JSON" >&2; exit 1; }
    node -e "
      const fs=require('node:fs'),crypto=require('node:crypto');
      const doc=JSON.parse(fs.readFileSync(process.env.VIEWS_JSON,'utf8'));
      const vs=Array.isArray(doc)?doc:doc.views;
      if(!Array.isArray(vs)||vs.length!==2)throw new Error('views must be [left,right]');
      for(const v of vs){
        if(v.eye!=='left'&&v.eye!=='right')throw new Error('eyes must be left/right');
        for(const k of ['viewMatrix','projectionMatrix']){
          const a=Array.from(v[k]??[]);
          if(a.length!==16||!a.every(Number.isFinite))throw new Error(v.eye+'.'+k+' must be 16 finite numbers');
        }
      }
      console.log(JSON.stringify({viewsSha256:crypto.createHash('sha256').update(JSON.stringify(vs)).digest('hex')}));
    " || { echo "preflight: views file shape drift" >&2; exit 1; }
  fi

  # Synthetic-fixture transform dry-run in external temp (no sealed bytes).
  export JOB_TMP
  JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-dynamic-preflight-XXXXXX")
  cleanup_job() { rm -rf "$JOB_TMP"; }
  trap cleanup_job EXIT INT TERM
  python3 - <<'PY'
import os
d = os.environ["JOB_TMP"]
ward = (
  "void 'fourActor clone hook keeper';\n"
  "  scene.applySourceAA(4);\n"
  "const wardReceiptFixture={\n"
  "    route: 'lane72b-ward-flat-sbs-v1',\n"
  "    raster: RASTER_NAME,\n"
  "    diagnostic: RASTERS[RASTER_NAME].diagnostic,\n"
  "    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },\n"
  "};\n"
  "void (sourceAA.actualSamples !== 4);\n"
  "  const shadow = scene.configureShadows(2048, 2, false);\n"
  "  if (shadow.shadowMap[0] !== 2048 || shadow.shadowMap[1] !== 2048 || shadow.stride !== 2 || shadow.frozen !== false) throw Error('live 2048 stride-2 shadow map not set');\n"
  "  scene.applyDetailProfile('high');\n"
  "void 'applySourceAA(4) keeper';\n"
  "void 'knownA2cPreserved keeper';\n"
)
open(d + "/ward.fixture.mjs", "w").write("const y = 2;\n" + ward)
PY
  node "$LAB/apply-lighting-overlay.mjs" --shadow --check --in "$JOB_TMP/ward.fixture.mjs" --size 2048 --stride 1
  node "$LAB/apply-lighting-overlay.mjs" --shadow --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.s1-2048.mjs" --size 2048 --stride 1
  node --check "$JOB_TMP/ward.s1-2048.mjs"
  grep -q -F "scene.configureShadows(2048, 1, false);" "$JOB_TMP/ward.s1-2048.mjs" || { echo "preflight: 2048s1 call wrong" >&2; exit 1; }

  # Parity-ledger unit check (pure arithmetic on the fixed draw counts).
  python3 - <<'PY'
startup, resync, warm, motion = 1, 1, 7, 1
used = []
nxt = 0
for k in ("startup", "resync") + ("warm",) * warm + ("motion",):
    used.append(nxt); nxt += 1
assert used[0] == 0 and used[1] == 1, used
warms = used[2:2 + warm]
assert warms == list(range(2, 2 + warm)) and warms[-1] % 2 == 0, warms
assert used[-1] == startup + resync + warm and used[-1] % 2 == 1, used
print(f"parity ok: warmLast={warms[-1]} (even, s2 converged at T0) motion={used[-1]} (odd, s2 stale at T1)")
PY

  # Synthetic ROI end-to-end: fabricated SBS pair (body-identical, floor-shifted)
  # through compare-dynamic + fabricated records through gate-dynamic.
  python3 - <<'PY'
import importlib.util, json, os, subprocess, sys
d = os.environ["JOB_TMP"]
lab = os.environ["LAB"]
spec = importlib.util.spec_from_file_location("cs", lab + "/../visual-lab/compare-shots.py")
cs = importlib.util.module_from_spec(spec); spec.loader.exec_module(cs)
w, h = 160, 96
wall = bytes([164, 163, 161, 255]) * (w * h)
def floor_shifted():
    px = bytearray(wall)
    for y in range(int(h * 0.82), int(h * 0.97)):
        for x in range(int(w * 0.55), int(w * 0.95)):
            o = (y * w + x) * 4
            px[o:o + 3] = bytes([110, 108, 106])
    return bytes(px)
A, B = wall, floor_shifted()
open(d + "/a.png", "wb").write(cs.encode_png_rgba(w, h, A))
open(d + "/b.png", "wb").write(cs.encode_png_rgba(w, h, B))
open(d + "/r.png", "wb").write(cs.encode_png_rgba(w, h, A))
for a, b, o in ((d + "/a.png", d + "/b.png", d + "/ab.json"),
                (d + "/a.png", d + "/r.png", d + "/aa.json"),
                (d + "/a.png", d + "/r.png", d + "/init.json")):
    subprocess.run([sys.executable, lab + "/compare-dynamic.py", "--a", a, "--b", b, "--out", o], check=True, capture_output=True)
ab = json.load(open(d + "/ab.json"))
assert ab["verdict"] == "MEASURED_DELTA", ab["verdict"]
fb = max(ab["roi"][k]["fracDiffer"] for k in ("floor-strip", "floor-west-L", "floor-east-L", "floor-west-R", "floor-east-R"))
bb = max(ab["roi"][k]["fracDiffer"] for k in ("body-center-L", "body-center-R"))
assert fb > 0 and bb == 0, (fb, bb)
def rec(label, stride):
    return {"scope": "ward-dynamic-shadow-shot",
            "params": {"bodyTime0": 1.9, "speechTime0": 1.1, "bodyTime1": 2.3, "speechTime1": 1.1,
                       "yawDeg": 0, "warmDraws": 7, "frame0": 1001, "frame1": 1002,
                       "explicitViews": True, "viewsSha256": "synthetic"},
            "meta": {"canvas": [3584, 1792], "actualSamples": 4, "requestedSamples": 4,
                     "detailProfile": "high", "fourActor": {"count": 4},
                     "shadow": {"shadowMap": [2048, 2048], "stride": stride, "frozen": False, "setter": "configureShadows-v1"}},
            "ledger": {"sealedFramesUsed": {"warmLast": 8, "motion": 9}}}
os.makedirs(d + "/shots", exist_ok=True)
json.dump(rec("base", 2), open(d + "/shots/base.m.json", "w"))
json.dump(rec("s1", 1), open(d + "/shots/s1.m.json", "w"))
json.dump(rec("base", 2), open(d + "/shots/base.m-repeat.json", "w"))
import shutil
shutil.copy(d + "/ab.json", d + "/compare-motion-ab.json")
shutil.copy(d + "/aa.json", d + "/compare-motion-aa.json")
shutil.copy(d + "/init.json", d + "/compare-initial-ab.json")
r = subprocess.run([sys.executable, lab + "/gate-dynamic.py", "--out-dir", d, "--size", "2048"],
                   capture_output=True, text=True)
print(r.stdout.strip() or r.stderr.strip())
assert r.returncode == 0, r.stderr
assert json.loads(r.stdout)["verdict"] == "MOTION_VALUE_DEMONSTRATED", r.stdout
print("roi end-to-end ok: synthetic floor lag demonstrates, A/A + initial at floor")
PY
  echo "DYNAMIC_CPU_PREFLIGHT_OK"
  exit 0
fi

# ---- headed path: coordinator only, one shadow size at a time ----
[ "${COORDINATOR_RUN:-}" = "1" ] || { echo "refusing headed run without COORDINATOR_RUN=1 (serial headed Chrome is coordinator-owned)" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --size) SIZE="${2:?--size needs a value}"; shift 2 ;;
    --size=*) SIZE="${1#--size=}"; shift ;;
    --ratio) RATIO="${2:?--ratio needs a value}"; shift 2 ;;
    --ratio=*) RATIO="${1#--ratio=}"; shift ;;
    --abs-floor) ABS_FLOOR="${2:?--abs-floor needs a value}"; shift 2 ;;
    --abs-floor=*) ABS_FLOOR="${1#--abs-floor=}"; shift ;;
    --views-json) VIEWS_JSON="${2:?--views-json needs a value}"; shift 2 ;;
    --views-json=*) VIEWS_JSON="${1#--views-json=}"; shift ;;
    *) echo "unknown arg $1 (want --size 2048 --ratio N --abs-floor F --views-json PATH)" >&2; exit 2 ;;
  esac
done
case "$SIZE" in 2048) ;; *) echo "dynamic proof is bound to 2048 for this rung (got $SIZE)" >&2; exit 2 ;; esac
[ -z "$VIEWS_JSON" ] || [ -f "$VIEWS_JSON" ] || { echo "--views-json not found: $VIEWS_JSON" >&2; exit 2; }

FOUR_ACTOR=$(CDPATH= cd -- "$LAB/../.." && pwd)
HW=$FOUR_ACTOR/hardware
export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-dynamic-proof-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
OUT=$LAB/runs-dynamic/dynamic-s1-$SIZE-$(date -u +%Y%m%dT%H%M%SZ)-$$
mkdir -p "$LAB/runs-dynamic" "$LAB/logs" "$OUT/shots" "$OUT/custody"
LOG=$LAB/logs/dynamic-s1-$SIZE-$(date -u +%Y%m%dT%H%M%SZ)-$$.log
echo "lab=$OUT size=$SIZE views=${VIEWS_JSON:-demoPose} ratio=$RATIO absFloor=$ABS_FLOOR" | tee "$LOG"

# Private staging lane: redirect TMPDIR so stage.sh never touches the shared
# lane other active trials may be using.
export STAGE_TMP=$JOB_TMP/stage-tmp
mkdir -p "$STAGE_TMP"
TMPDIR="$STAGE_TMP" sh "$HW/stage.sh" >>"$LOG" 2>&1
STAGED=$(echo "$STAGE_TMP"/openclinxr-four-actor-*/mac-lane)
[ -d "$STAGED/ward" ] || { echo "stage failed (no mac-lane)" >&2; exit 1; }
node --check "$STAGED/ward/ward-server.mjs"
sh "$FOUR_ACTOR/source-profile/skeleton/harness/stage-shared-ward.sh" "$STAGED" >>"$LOG" 2>&1
cp "$STAGED/ward/ward.mjs" "$JOB_TMP/ward-shared.mjs"

prepare_variant_ward() { # $1 = arm (base|s1)
  variant="$JOB_TMP/ward-lighting.mjs"
  case "$1" in
    base) cp "$JOB_TMP/ward-shared.mjs" "$variant" ;;
    s1)
      node "$LAB/apply-lighting-overlay.mjs" --shadow \
        --in "$JOB_TMP/ward-shared.mjs" --out "$variant" \
        --size "$SIZE" --stride 1 >>"$LOG" 2>&1 ;;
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
  grep -q "scene.applySourceAA(4);" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost 4x" >&2; exit 1; }
  if grep -q -F "matteRoom" "$STAGED/ward/ward.mjs"; then echo "variant $1 carries dim token" >&2; exit 1; fi
  if [ "$1" = "base" ]; then
    if grep -q "REALISM-LIGHTING-V1" "$STAGED/ward/ward.mjs"; then
      echo "control contaminated with lighting treatment" >&2
      exit 1
    fi
    grep -q -F "scene.configureShadows(2048, 2, false);" "$STAGED/ward/ward.mjs" || { echo "control lost stock 2048/s2" >&2; exit 1; }
  else
    grep -q "REALISM-LIGHTING-V1" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; }
    grep -q -F "scene.configureShadows($SIZE, 1, false);" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost s1 shadow call" >&2; exit 1; }
  fi
}

# Stock served scene proof (no scene transform on this rung; sealed bytes
# served verbatim through the staged server). One fetch, sha in custody.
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

# One-shot two-phase captures. T0 = pose-a times (1.9,1.1); T1 = body-only step
# (2.3,1.1) holding the speech/viseme anchor fixed. W=7 (odd) for parity control.
T0_BODY=1.9; T0_SPEECH=1.1; T1_BODY=2.3; T1_SPEECH=1.1; YAW=0; WARM=7; F0=1001; F1=1002
extra=""
[ -z "$VIEWS_JSON" ] || extra="--views-json $VIEWS_JSON"
for arm in s1 base; do
  prepare_variant_ward "$arm"
  # shellcheck disable=SC2086
  node "$LAB/dynamic-shadow-shot.mjs" --ward-server "$SERVER_MOD" \
    --body-time-0 "$T0_BODY" --speech-time-0 "$T0_SPEECH" \
    --body-time-1 "$T1_BODY" --speech-time-1 "$T1_SPEECH" \
    --yaw-deg "$YAW" --warm-draws "$WARM" --frame-0 "$F0" --frame-1 "$F1" \
    --pose m --label "$arm" --out-dir "$OUT/shots" --raster 1792x1792 $extra >>"$LOG" 2>&1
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
# Motion A/A negative: same arm (base), fresh page load, identical T0/T1/views/frames.
prepare_variant_ward base
# shellcheck disable=SC2086
node "$LAB/dynamic-shadow-shot.mjs" --ward-server "$SERVER_MOD" \
  --body-time-0 "$T0_BODY" --speech-time-0 "$T0_SPEECH" \
  --body-time-1 "$T1_BODY" --speech-time-1 "$T1_SPEECH" \
  --yaw-deg "$YAW" --warm-draws "$WARM" --frame-0 "$F0" --frame-1 "$F1" \
  --pose m-repeat --label base --out-dir "$OUT/shots" --raster 1792x1792 $extra >>"$LOG" 2>&1

# Fixture-integrity assertions on every record (drivers forward the sealed
# shadow receipt, so the s1 stride/size witness lives in the JSON).
export OUT SIZE
python3 - <<'PY'
import json, os
from pathlib import Path
out = Path(os.environ['OUT'])
size = int(os.environ['SIZE'])
want = {'base.m': 2, 's1.m': 1, 'base.m-repeat': 2}
for key, stride in want.items():
    doc = json.loads((out / 'shots' / f'{key}.json').read_text())
    m = doc['meta']
    assert doc['scope'] == 'ward-dynamic-shadow-shot', key
    assert m['canvas'] == [3584, 1792], (key, m['canvas'])
    assert m['actualSamples'] == 4 and m['requestedSamples'] == 4, key
    assert m['detailProfile'] == 'high', key
    assert m['fourActor'] is not None and m['fourActor'].get('count') == 4, key
    sh = m['shadow']
    assert sh and sh['shadowMap'] == [size, size] and sh['stride'] == stride and sh['frozen'] is False, (key, sh)
    lg = doc['ledger']['sealedFramesUsed']
    assert lg['warmLast'] % 2 == 0 and lg['motion'] % 2 == 1, (key, lg)
    assert doc['params']['frame0'] == 1001 and doc['params']['frame1'] == 1002, key
print('fixture assertions ok (output raster + 4x bind + shadow SIZE/stride + high detail + fourActor + parity ledger)')
PY

# Pixel comparisons: motion A/B (positive), motion A/A (negative floor),
# initial A/B (convergence control: both arms T0-fresh, expect ~floor).
python3 "$LAB/compare-dynamic.py" --a "$OUT/shots/base.m.motion.png" --b "$OUT/shots/s1.m.motion.png" --out "$OUT/compare-motion-ab.json" | tee -a "$LOG"
python3 "$LAB/compare-dynamic.py" --a "$OUT/shots/base.m.motion.png" --b "$OUT/shots/base.m-repeat.motion.png" --out "$OUT/compare-motion-aa.json" | tee -a "$LOG"
python3 "$LAB/compare-dynamic.py" --a "$OUT/shots/base.m.initial.png" --b "$OUT/shots/s1.m.initial.png" --out "$OUT/compare-initial-ab.json" | tee -a "$LOG"
python3 "$LAB/gate-dynamic.py" --out-dir "$OUT" --size "$SIZE" --ratio "$RATIO" --abs-floor "$ABS_FLOOR" | tee -a "$LOG"
echo "done: $OUT (source-local motion-lag proof only; no source->Quest pace claim; promotion requires worn-headset gate)"
