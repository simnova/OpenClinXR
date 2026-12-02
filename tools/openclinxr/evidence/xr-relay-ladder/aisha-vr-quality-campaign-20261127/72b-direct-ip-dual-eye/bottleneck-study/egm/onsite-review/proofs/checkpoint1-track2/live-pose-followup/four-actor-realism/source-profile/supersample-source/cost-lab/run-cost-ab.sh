#!/bin/sh
# run-cost-ab.sh — bounded source-only 4x + supersample cost A/B staging.
# Writes ONLY under source-profile/supersample-source/cost-lab/ (+ per-job TMPDIR).
# This worker runs --cpu-preflight ONLY (parse checks, read-only anchor audits,
# stub-window driver load + quantile unit test, synthetic overlay checks; no
# browser/GPU/device/persistent servers). Headed runs are coordinator-owned:
# serial system Chrome (ANGLE Metal), one scale + one filter at a time,
# ephemeral ports, cleanup traps. No source->Quest pace claim, ever.
#
# Arms (same fixture, one change at a time; all 1792x1792/eye coded output,
# real 4x MSAA bind, full Ward, same independently-phased 4 rigs, fixed
# poses/times/frames, identical camera):
#   base          control: staged four-actor ward.mjs.4 served as ward.mjs
#                 + stock served /aisha-scene.mjs (base server directly).
#                 Supersample 1.0 behavior-equivalent (identical GL sequence).
#   ss            treatment: same 4x target at internal scale S with selected
#                 filter (bilinear = stock resolve path on larger source;
#                 mitchell = per-eye-clamped 4x4 downsample). Served through
#                 the verified ss-proxy-server (base pins + allowlist first).
# One scale + one filter per invocation: --scale 1.125|1.25 (default 1.125),
# --filter bilinear|mitchell (default mitchell, the upward-quality path).
#
# Timing method (cost-driver.js, page-local only): fixed warm draws (untimed)
# then N synchronous render() calls at identical views/frame; CPU render wall
# per draw via performance.now; dense (1/gpuEvery, default 2) completed-only
# non-disjoint EXT_disjoint_timer_query_webgl2 samples; async pacing-interval
# (16ms) drain AFTER the timed section lets already-issued queries complete
# without flush/waits or CPU blocking in the measured path; GPU work
# (completed samples) is distinguished from CPU-queued (pending leftovers);
# single draws slower than 60 ms counted as starved (reported, never
# retried). No screenshot readback while timing. No waits inside page
# callbacks. No coupled loops. Budget 8.5 requires real GPU samples: when
# the extension is supported each arm must yield >=20 non-disjoint samples
# or the run fails honest (CPU wall alone is not a cost verdict).
#
# Chain of custody per arm (stock driver forwards no custom fields, so the
# witness lives here, not in shot JSON): variant ward file shasum + served
# scene bytes shasum + per-arm /seam.json envelope in OUT/, record fields
# (canvas 3584x1792, actualSamples 4, shadow 2048/s2, detailProfile high).
#
# Usage:
#   sh run-cost-ab.sh --cpu-preflight
#   COORDINATOR_RUN=1 sh run-cost-ab.sh [--scale 1.125] [--filter mitchell]   # coordinator
set -eu
LAB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export LAB
SS=$LAB/..
VISUAL_LAB=$LAB/../../visual-lab
SCALE=1.125
FILTER=mitchell
DRAWS=40
WARM=6
GPU_EVERY=2
if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "cost-lab preflight: syntax + anchor audit + stub-window driver proof (no browser/GPU/device)"
  node --check "$LAB/cost-driver.js"
  node --check "$LAB/cost-shot.mjs"
  node --check "$SS/apply-supersample-overlay.mjs"
  node --check "$SS/ss-proxy-server.mjs"
  node --check "$VISUAL_LAB/quality-shot.mjs"
  node --check "$VISUAL_LAB/quality-driver.js"
  sh -n "$LAB/run-cost-ab.sh"
  node "$LAB/cost-shot.mjs" --help >/dev/null

  # Read-only anchor audits against pinned sealed sources (drift detectors).
  SEALED71=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/candidate/aisha-scene.mjs
  SEALED72W=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward.mjs
  SEALED72S=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-server.mjs
  for f in "$SEALED71" "$SEALED72W" "$SEALED72S"; do
    [ -f "$f" ] || { echo "preflight: pinned source absent: $f" >&2; exit 1; }
  done
  audit_once() { # file needle
    n=$(grep -c -F "$2" "$1" || true)
    [ "$n" = "1" ] || { echo "preflight: anchor drift in $(basename "$1"): [$n]x $2" >&2; exit 1; }
  }
  audit_once "$SEALED71" "let ssTarget=null,ssSize=null;let msaaTarget=null,msaaSamples=0,msaaSize=null,msaaObserved=null;/*__AA_MSAA_V1__*/"
  audit_once "$SEALED71" "msaaTarget=new THREE.WebGLRenderTarget(width,height,{depthBuffer:true,samples:n,"
  audit_once "$SEALED71" "if(ssOn&&msaaOn)throw Error('MSAA+SSAA mutually exclusive')"
  audit_once "$SEALED72W" "  scene.applySourceAA(4);"
  audit_once "$SEALED72W" "sourceAA.actualSamples !== 4"
  audit_once "$SEALED72W" "scene.configureShadows(2048, 2, false);"
  grep -q -F "if(!((width===3360&&height===1760)||(width===3584&&height===1792)||(width===4096&&height===2048)))throw Error('Source MSAA requires 3360x1760|3584x1792|4096x2048 eye-pair source [lane72b-ward-msaa-native-allowlist-v1]')" "$SEALED72S" \
    || { echo "preflight: ward-server allowlist seam drift" >&2; exit 1; }

  # cost-driver seam audit: required page-local timing tokens present;
  # capture/readback/flush tokens absent whole-file; pacing ticks allowed
  # only outside the timed section (async drain).
  for anchor in "__wardCost" "lane72bWard.ready" "lane72bWard.render" "setPreviewTime" \
      "EXT_disjoint_timer_query_webgl2" "QUERY_RESULT_AVAILABLE" "GPU_DISJOINT" "TIME_ELAPSED_EXT" \
      "performance.now" "starveBoundMs" "viewportLayout" "gpuIssued" "drainTicks" "eyeDims" "W.setTimeout" \
      "observedCanvas" "geometry.eye"; do
    grep -q -F "$anchor" "$LAB/cost-driver.js" || { echo "preflight: driver anchor lost: $anchor" >&2; exit 1; }
  done
  for banned in "toDataURL" "readPixels" "getImageData" "VideoEncoder" "encode(" "fetch(" \
      "gl.finish(" "gl.flush(" "fenceSync("; do
    if grep -q -F "$banned" "$LAB/cost-driver.js"; then echo "preflight: driver banned token present: $banned" >&2; exit 1; fi
  done
  # Proven frustum + filtering reuse (fail if negative): the supersample
  # applier must retain the stock frustum pin and the per-eye-clamped
  # Mitchell downsample path; the skeleton census must survive composition.
  for anchor in "quadMesh.frustumCulled=false" "uEye" "ssMitchell" "MAX_RENDERBUFFER_SIZE" \
      "SKELETON-SHARE-V1" "skeletonWitness" "setSupersampleSource"; do
    grep -q -F "$anchor" "$SS/apply-supersample-overlay.mjs" \
      || grep -q -F "$anchor" "$LAB/cost-driver.js" \
      || { echo "preflight: proven frustum/filtering anchor lost: $anchor" >&2; exit 1; }
  done
  grep -q -F "quadMesh.frustumCulled=false" "$SS/apply-supersample-overlay.mjs" || { echo "preflight: frustum pin lost" >&2; exit 1; }
  grep -q -F "uEye" "$SS/apply-supersample-overlay.mjs" || { echo "preflight: mitchell eye clamp lost" >&2; exit 1; }
  # Timed section must be wait-free: no await/timers/flush/readback inside.
  python3 - "$LAB/cost-driver.js" <<'PY'
import sys
src = open(sys.argv[1]).read()
i = src.find('// Timed section:')
assert i != -1, 'timed-section marker lost'
seg = src[i:src.find('pollGpu(); // one final', i)]
assert 'await ' not in seg, 'await inside timed section'
assert 'setTimeout' not in seg and 'setInterval' not in seg and 'requestAnimationFrame' not in seg, 'timer inside timed section'
assert 'toDataURL' not in seg and 'readPixels' not in seg, 'readback inside timed section'
assert 'gl.finish' not in seg and 'gl.flush' not in seg and 'fenceSync' not in seg, 'flush/wait inside timed section'
print('timed-section wait-free ok')
PY
  # cost-shot seam audit: serial headed runner discipline carried over.
  for anchor in "Refuses any --headless" "remote-debugging-port" "ward-cost-" \
      "lane72bWard?.render" "ward-source-cost" "cleanup()"; do
    grep -q -F "$anchor" "$LAB/cost-shot.mjs" || { echo "preflight: runner anchor lost: $anchor" >&2; exit 1; }
  done
  grep -q -F "1792x1792" "$LAB/cost-shot.mjs" || { echo "preflight: runner raster pin lost" >&2; exit 1; }

  # Offline dry proof: load the driver in a stub window (no DOM, no GL) and
  # unit-test the quantile/summary math the runner depends on.
  node --input-type=module -e "
import fs from 'node:fs';
const src = fs.readFileSync(process.env.LAB + '/cost-driver.js', 'utf8');
const stub = {};
new Function('window', src + '; return window.__wardCost;')(stub);
const cost = stub.__wardCost;
if (!cost || typeof cost.run !== 'function') throw new Error('driver did not expose run()');
if (typeof cost._quant !== 'function' || typeof cost._summarize !== 'function') throw new Error('driver test hooks missing');
const q = cost._quant;
if (q([], 0.5) !== null) throw new Error('quant empty must be null');
if (q([1,2,3,4], 0.5) !== 2) throw new Error('quant p50 drift: ' + q([1,2,3,4], 0.5));
if (q([1,2,3,4], 0.95) !== 3) throw new Error('quant p95 drift: ' + q([1,2,3,4], 0.95));
const s = cost._summarize([1,2,3,4], [10,20], 1);
if (s.draws !== 4 || s.starvedOver60ms !== 1) throw new Error('summary counts drift: ' + JSON.stringify(s));
if (s.renderMs.p50 !== 2 || s.renderMs.p95 !== 3 || s.renderMs.max !== 4) throw new Error('summary renderMs drift: ' + JSON.stringify(s.renderMs));
if (s.gpuMs.n !== 2 || s.gpuMs.p95 !== 10) throw new Error('summary gpuMs drift: ' + JSON.stringify(s.gpuMs));
if (cost._resyncFrame !== 4000000017 || cost._starveMs !== 60) throw new Error('driver constants drift');
if (typeof cost.run !== 'function') throw new Error('run missing');
console.log('driver stub-window load + quantile unit test ok');
" || { echo "preflight: driver offline proof failed" >&2; exit 1; }

  # Actual private staging proof (CPU only, no hardware start): stage via
  # four/hardware then skeleton/harness, then treatment-then-share both
  # final ward variants and parse them. Uses per-job temp only.
  PRE_FOUR_ACTOR=$(CDPATH= cd -- "$LAB/../../.." && pwd)
  PRE_HW=$PRE_FOUR_ACTOR/hardware
  PRE_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-cost-preflight-XXXXXX")
  PRE_STAGE_TMP=$PRE_TMP/stage-tmp
  mkdir -p "$PRE_STAGE_TMP"
  export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
  TMPDIR="$PRE_STAGE_TMP" sh "$PRE_HW/stage.sh" >/dev/null 2>&1 || { echo "preflight: private stage.sh failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  PRE_STAGED=$(echo "$PRE_STAGE_TMP"/openclinxr-four-actor-*/mac-lane)
  [ -d "$PRE_STAGED/ward" ] || { echo "preflight: private stage missing mac-lane" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node --check "$PRE_STAGED/ward/ward-server.mjs" || { echo "preflight: staged server parse failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  sh "$PRE_FOUR_ACTOR/source-profile/skeleton/harness/stage-shared-ward.sh" "$PRE_STAGED" >/dev/null 2>&1 || { echo "preflight: shared-skeleton stage failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  cp "$PRE_STAGED/ward/ward.mjs.4" "$PRE_TMP/ward-pristine.mjs.4"
  node "$SS/apply-supersample-overlay.mjs" --ward --check --in "$PRE_TMP/ward-pristine.mjs.4" --scale 1.125 >/dev/null || { echo "preflight: pristine ward anchor check failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node "$SS/apply-supersample-overlay.mjs" --ward --check --in "$PRE_STAGED/ward/ward.mjs" --scale 1.125 >/dev/null || { echo "preflight: shared ward anchor check failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node "$PRE_FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs" --check --in "$PRE_TMP/ward-pristine.mjs.4" >/dev/null || { echo "preflight: skeleton anchor check failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node "$SS/apply-supersample-overlay.mjs" --ward --in "$PRE_TMP/ward-pristine.mjs.4" --out "$PRE_TMP/ward.base-tmp.mjs" --scale 1.125 --filter mitchell >/dev/null || { echo "preflight: ss base tmp failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node "$PRE_FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs" --mode share --in "$PRE_TMP/ward-pristine.mjs.4" --out "$PRE_TMP/ward.base.mjs" >/dev/null || { echo "preflight: base treatment-then-share failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node "$PRE_FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs" --mode share --in "$PRE_TMP/ward.base-tmp.mjs" --out "$PRE_TMP/ward.ss.mjs" >/dev/null || { echo "preflight: ss treatment-then-share failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node --check "$PRE_TMP/ward.base.mjs" || { echo "preflight: base final parse failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  node --check "$PRE_TMP/ward.ss.mjs" || { echo "preflight: ss final parse failed" >&2; rm -rf "$PRE_TMP"; exit 1; }
  grep -q "SKELETON-SHARE-V1" "$PRE_TMP/ward.base.mjs" || { echo "preflight: base lost skeleton share" >&2; rm -rf "$PRE_TMP"; exit 1; }
  grep -q "SKELETON-SHARE-V1" "$PRE_TMP/ward.ss.mjs" || { echo "preflight: ss lost skeleton share" >&2; rm -rf "$PRE_TMP"; exit 1; }
  grep -q "SUPERSAMPLE-SOURCE-V1" "$PRE_TMP/ward.ss.mjs" || { echo "preflight: ss lost supersample" >&2; rm -rf "$PRE_TMP"; exit 1; }
  if grep -q "SUPERSAMPLE-SOURCE-V1" "$PRE_TMP/ward.base.mjs"; then echo "preflight: base contaminated" >&2; rm -rf "$PRE_TMP"; exit 1; fi
  grep -q "supersampleSource" "$PRE_TMP/ward.ss.mjs" || { echo "preflight: ss receipt lost" >&2; rm -rf "$PRE_TMP"; exit 1; }
  grep -q "skeletonWitness" "$PRE_TMP/ward.ss.mjs" || { echo "preflight: ss lost skeleton census (composability)" >&2; rm -rf "$PRE_TMP"; exit 1; }
  rm -rf "$PRE_TMP"
  echo "preflight: private staging + treatment-then-share compose ok (base + ss parse)"
  echo "launch: COORDINATOR_RUN=1 sh run-cost-ab.sh --scale 1.125 --filter mitchell --draws 40"
  echo "COST_CPU_PREFLIGHT_OK"
  exit 0
fi

# ---- headed path: coordinator only, one scale + one filter at a time ----
[ "${COORDINATOR_RUN:-}" = "1" ] || { echo "refusing headed run without COORDINATOR_RUN=1 (serial headed Chrome is coordinator-owned)" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --scale) SCALE="${2:?--scale needs a value}"; shift 2 ;;
    --scale=*) SCALE="${1#--scale=}"; shift ;;
    --filter) FILTER="${2:?--filter needs a value}"; shift 2 ;;
    --filter=*) FILTER="${1#--filter=}"; shift ;;
    --draws) DRAWS="${2:?--draws needs a value}"; shift 2 ;;
    --draws=*) DRAWS="${1#--draws=}"; shift ;;
    --views-json) VIEWS_JSON="${2:?--views-json needs a value}"; shift 2 ;;
    --views-json=*) VIEWS_JSON="${1#--views-json=}"; shift ;;
    *) echo "unknown arg $1 (want --scale 1.125|1.25 --filter bilinear|mitchell --draws N --views-json PATH)" >&2; exit 2 ;;
  esac
done
case "$SCALE" in 1.125|1.25) ;; *) echo "one scale at a time: --scale 1.125|1.25 (got $SCALE)" >&2; exit 2 ;; esac
case "$FILTER" in bilinear|mitchell) ;; *) echo "--filter bilinear|mitchell (got $FILTER)" >&2; exit 2 ;; esac
case "$DRAWS" in ''|*[!0-9]*) echo "--draws must be integer 1..120 (got $DRAWS)" >&2; exit 2 ;; esac
[ "$DRAWS" -ge 1 ] && [ "$DRAWS" -le 120 ] || { echo "--draws must be 1..120 (got $DRAWS)" >&2; exit 2; }
VIEWS_JSON="${VIEWS_JSON:-}"
[ -z "$VIEWS_JSON" ] || [ -f "$VIEWS_JSON" ] || { echo "--views-json not found: $VIEWS_JSON" >&2; exit 2; }

FOUR_ACTOR=$(CDPATH= cd -- "$LAB/../../.." && pwd)
HW=$FOUR_ACTOR/hardware
export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-source-cost-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
OUT=$LAB/runs/cost-$(echo "$SCALE" | tr . p)-$FILTER-$(date -u +%Y%m%dT%H%M%SZ)-$$
mkdir -p "$LAB/runs" "$LAB/logs" "$OUT/shots" "$OUT/custody"
LOG=$LAB/logs/cost-$(echo "$SCALE" | tr . p)-$FILTER-$(date -u +%Y%m%dT%H%M%SZ)-$$.log
echo "lab=$LAB out=$OUT scale=$SCALE filter=$FILTER draws=$DRAWS views=${VIEWS_JSON:-demoPose}" | tee "$LOG"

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
cp "$STAGED/ward/ward.mjs.4" "$JOB_TMP/ward-pristine.mjs.4"
node "$FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs" --check --in "$JOB_TMP/ward-pristine.mjs.4" >>"$LOG" 2>&1

pose_params() {
  case "$1" in
    a) echo "1.9 1.1 0 1001" ;;
    b) echo "2.7 2.4 -4 1002" ;;
    *) echo "unknown pose $1" >&2; exit 2 ;;
  esac
}

prepare_variant_ward() { # $1 = arm (base|ss); treatment-then-share order
  # Both arms carry the qualified shared skeleton (same fixture as the
  # skeleton A/B). The ss arm stages supersample treatment FIRST on the
  # pristine ward.mjs.4, then layers skeleton share on top: both appliers
  # compose and verify (shared receipt keeps the skeleton census intact).
  # Direct supersample-on-shared is also accepted by the applier (shared
  # tail anchor), but the canonical path here is treatment-then-share.
  variant="$JOB_TMP/ward-cost.mjs"
  shared_tmp="$JOB_TMP/ward-cost.shared-tmp.mjs"
  case "$1" in
    base)
      node "$FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs" --mode share \
        --in "$JOB_TMP/ward-pristine.mjs.4" --out "$variant" >>"$LOG" 2>&1 ;;
    ss)
      node "$SS/apply-supersample-overlay.mjs" --ward \
        --in "$JOB_TMP/ward-pristine.mjs.4" --out "$shared_tmp" \
        --scale "$SCALE" --filter "$FILTER" >>"$LOG" 2>&1
      node "$FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs" --mode share \
        --in "$shared_tmp" --out "$variant" >>"$LOG" 2>&1 ;;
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
  grep -q "SKELETON-SHARE-V1" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost shared skeleton (both arms share)" >&2; exit 1; }
  grep -q "skeletonWitness" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost skeleton census" >&2; exit 1; }
  if [ "$1" = "base" ]; then
    if grep -q "SUPERSAMPLE-SOURCE-V1" "$STAGED/ward/ward.mjs"; then
      echo "control contaminated with supersample" >&2
      exit 1
    fi
  else
    grep -q "SUPERSAMPLE-SOURCE-V1" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost treatment flag" >&2; exit 1; }
    grep -q "supersampleSource" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost supersample receipt" >&2; exit 1; }
  fi
}

# Fetch served /aisha-scene.mjs bytes from an ephemeral base server, verify
# the Lane72b seam is active, transform once per scale into JOB_TMP.
export BASE_MOD=$JOB_TMP/base-server-path.txt
echo "$STAGED/ward/ward-server.mjs" > "$BASE_MOD"
TRANSFORMED=$JOB_TMP/aisha-scene.ss.mjs
export TRANSFORMED
node --input-type=module -e "
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const { startWardServer } = await import(pathToFileURL(fs.readFileSync(process.env.BASE_MOD, 'utf8').trim()).href);
const base = await startWardServer({ raster: '1792x1792' });
try {
  const r = await fetch(base.url.replace('/ward.html', '/aisha-scene.mjs'));
  const t = await r.text();
  if (!t.includes('[lane72b-ward-msaa-native-allowlist-v1]')) throw new Error('served scene lacks active allowlist seam');
  fs.writeFileSync(process.env.JOB_TMP + '/aisha-scene.served.mjs', t);
} finally { await base.close(); }
" || { echo "served-bytes fetch failed" >&2; exit 1; }
node "$SS/apply-supersample-overlay.mjs" --scene \
  --in "$JOB_TMP/aisha-scene.served.mjs" --out "$TRANSFORMED" \
  --scale "$SCALE" --filter "$FILTER" >>"$LOG" 2>&1
node --check "$TRANSFORMED"
shasum -a 256 "$TRANSFORMED" | tee -a "$LOG" > "$OUT/custody/scene.$SCALE-$FILTER.sha256"

ARMS="base ss"
POSES="${POSES:-a b}"
for arm in $ARMS; do
  case "$arm" in
    base)
      SERVER_MOD="$STAGED/ward/ward-server.mjs"
      prepare_variant_ward base
      unset SS_BASE_SERVER SS_SCENE_FILE SS_SCALE SS_FILTER
      ;;
    ss)
      prepare_variant_ward ss
      SERVER_MOD="$SS/ss-proxy-server.mjs"
      export SS_BASE_SERVER="$STAGED/ward/ward-server.mjs" SS_SCENE_FILE="$TRANSFORMED" SS_SCALE="$SCALE" SS_FILTER="$FILTER"
      ;;
  esac
  for pose in $POSES base-repeat; do
    if [ "$pose" = "base-repeat" ]; then
      [ "$arm" = "base" ] || continue
      set -- $(pose_params a)
      label="base" shot_pose="a-repeat"
    else
      set -- $(pose_params "$pose")
      label="$arm" shot_pose="$pose"
    fi
    extra=""
    [ -z "$VIEWS_JSON" ] || extra="--views-json $VIEWS_JSON"
    # shellcheck disable=SC2086
    node "$LAB/cost-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws "$WARM" \
      --draws "$DRAWS" --gpu-every "$GPU_EVERY" \
      --frame "$4" --pose "$shot_pose" --label "$label" \
      --out-dir "$OUT/shots" --raster 1792x1792 $extra >>"$LOG" 2>&1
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

# Fixture-integrity assertions on every record (stock driver forwards no
# custom fields, so the ss witness lives in custody/, not in shot JSON).
# Budget 8.5: when the GPU extension is supported each record must carry
# real non-disjoint samples (>=20 per arm pooled is checked below); a
# supported run with 0 samples fails honest instead of standing on CPU wall.
export OUT SCALE FILTER DRAWS GPU_EVERY
python3 - <<'PY'
import json, os, sys
from pathlib import Path
out = Path(os.environ['OUT'])
scale, filt, draws = os.environ['SCALE'], os.environ['FILTER'], int(os.environ['DRAWS'])
for arm, poses in (('base', ('a', 'b', 'a-repeat')), ('ss', ('a', 'b'))):
    for pose in poses:
        doc = json.loads((out / 'shots' / f'{arm}.{pose}.json').read_text())
        meta = doc['meta']
        assert meta['canvas'] == [3584, 1792], (arm, pose, meta['canvas'])
        assert meta['eye'] == [1792, 1792], (arm, pose, meta['eye'])
        assert meta['viewport'] == [3584, 1792], (arm, pose, meta['viewport'])
        assert meta['raster'] == '1792x1792', (arm, pose)
        assert meta['actualSamples'] == 4, (arm, pose)
        assert meta['requestedSamples'] == 4, (arm, pose)
        assert meta['detailProfile'] == 'high', (arm, pose)
        sh = meta['shadow']
        assert sh and sh['shadowMap'] == [2048, 2048] and sh['stride'] == 2 and sh['frozen'] is False, (arm, pose, sh)
        assert meta['fourActor'] is not None, (arm, pose, 'fourActor witness lost')
        assert meta['fourActor'].get('skeletonWitness') is not None, (arm, pose, 'shared skeleton census lost')
        assert doc['summary']['draws'] == draws, (arm, pose, doc['summary'])
        assert doc['params']['frame'] in (1001, 1002), (arm, pose)
        assert '/aisha-scene.mjs' in meta['sceneUrl'], (arm, pose)
        assert '1792x1792' in meta['wardUrl'] or 'ward.html' in meta['wardUrl'], (arm, pose)
        g = meta.get('gpu') or {}
        assert 'issued' in g and 'samples' in g and 'pending' in g, (arm, pose, g)
        assert g.get('supported') is True, (arm, pose, 'GPU extension unsupported on cost hardware (honest fail: no cost verdict)', g)
print('fixture assertions ok (output raster + 4x bind + 2048/s2 shadows + high detail + fourActor intact on all arms)')
seam_ss = json.loads((out / 'custody' / 'seam.ss.json').read_text())
assert seam_ss.get('supersampleSource', {}).get('scale') == scale, seam_ss
assert seam_ss.get('supersampleSource', {}).get('filter') == filt, seam_ss
seam_base = json.loads((out / 'custody' / 'seam.base.json').read_text())
assert 'supersampleSource' not in seam_base, seam_base
print('custody assertions ok (ss envelope carries scale+filter; base clean)')
# Pooled GPU honesty gate: >=20 non-disjoint samples per arm when supported.
for arm, poses in (('base', ('a', 'b', 'a-repeat')), ('ss', ('a', 'b'))):
    n = sum(len(json.loads((out / 'shots' / f'{arm}.{pose}.json').read_text()).get('gpuMs', [])) for pose in poses)
    assert n >= 20, (arm, n, 'budget 8.5 requires >=20 real GPU samples per arm when supported (honest fail)')
print('gpu honesty gate ok (>=20 non-disjoint samples per arm)')
PY

# Source-local cost summary (pooled per arm; no relay/Quest inference).
python3 - "$OUT" <<'PY'
import json, sys
from pathlib import Path
out = Path(sys.argv[1])
def quant(a, q):
    s = sorted(a)
    return s[min(len(s) - 1, int(q * (len(s) - 1)))] if s else None
rows = []
for arm, poses in (('base', ('a', 'b', 'a-repeat')), ('ss', ('a', 'b'))):
    render, gpu, starved = [], [], 0
    for pose in poses:
        doc = json.loads((out / 'shots' / f'{arm}.{pose}.json').read_text())
        render += doc['renderMs']; gpu += doc.get('gpuMs', [])
        starved += doc['summary']['starvedOver60ms']
        rows.append({'arm': arm, 'pose': pose,
                     'renderMs': doc['summary']['renderMs'],
                     'gpuMs': doc['summary']['gpuMs'],
                     'starved': doc['summary']['starvedOver60ms'],
                     'gpuSupported': doc['meta']['gpu']['supported'],
                     'supersample': doc['meta'].get('supersample')})
    print(json.dumps({'arm': arm, 'pooled': {
        'draws': len(render), 'renderMs': {
            'p50': quant(render, 0.5), 'p95': quant(render, 0.95),
            'max': max(render) if render else None},
        'gpuMs': {'n': len(gpu), 'p50': quant(gpu, 0.5),
                  'p95': quant(gpu, 0.95), 'max': max(gpu) if gpu else None},
        'starvedOver60ms': starved}}))
(out / 'summary.json').write_text(json.dumps({'scope': 'ward-source-cost-summary', 'arms': rows}, indent=1) + '\n')
PY
echo "done: $OUT (source-local cost only; no source->Quest pace claim; promotion requires worn-headset gate)"
