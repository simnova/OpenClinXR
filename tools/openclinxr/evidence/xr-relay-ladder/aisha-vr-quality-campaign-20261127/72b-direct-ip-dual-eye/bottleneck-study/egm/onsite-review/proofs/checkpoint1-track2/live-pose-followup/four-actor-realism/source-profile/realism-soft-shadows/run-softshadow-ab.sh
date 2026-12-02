#!/bin/sh
# run-softshadow-ab.sh — bounded Mac-only soft-shadow rung: stable-PCF filter
# alone at the ORIGINAL 2048 stride-2 (Plan R2: filter first, raster untouched).
# Writes ONLY under source-profile/realism-soft-shadows/ (+ per-job TMPDIR).
# This worker runs --cpu-preflight ONLY (syntax, read-only anchor audits,
# synthetic-fixture transform dry-run, sibling-runner seam audits, pinned
# three-chunk signature audit, pinned comparator self-test; no browser/GPU/
# device/persistent servers). Headed runs are coordinator-owned: serial system
# Chrome (ANGLE Metal), one taps setting at a time, ephemeral ports, cleanup
# traps. No source->Quest pace claim, ever. No performance claim from
# screenshots, ever.
#
# Arms (same fixture, ONE change: shadow filter only; all 1792x1792/eye coded
# output, real 4x MSAA bind, full Ward, same independently-phased 4 rigs,
# fixed poses/times/frames, identical camera, all materials untouched):
#   base   control: staged four-actor ward.mjs.4 served as ward.mjs
#          (2048 live stride-2 stock 5-tap rotating PCF).
#   s29    treatment: same file with ONLY the ward-scoped stable-PCF installer
#          spliced in (29-tap circular receiver-plane kernel, exact reuse of
#          pinned stable-pcf.ts @ 89c34be9c) + fourActor-forwarded softShadow
#          receipt witness. ConfigureShadows call byte-untouched (2048/s2).
#   s13    contingency (separate invocation, --taps 13): compact 13-tap kernel
#          from the EXACT same algorithm, separately staged and predeclaredly
#          measured (never an unqualified promotion). Only run if s29 breaches
#          the headroom gate.
#   s5     bounded low-cost (separate invocation, --taps 5): 5-tap fixed
#          circular cross (x^2+y^2<=1, offset scale radius/1) with the SAME
#          receiver-plane derivatives, clamp, frustum guard and footprint as
#          the pinned kernel. Same sample count as the stock 5-tap rotating
#          PCF (5 vs 5) so the cost class matches; positions are fixed and
#          plane-corrected, so NO claim of equal optical quality is made.
#          s29 measured 8.11->13.87ms p95 (reject); s13 also risks >8.5ms,
#          hence this default-compare arm.
#
# Timing method (reused sibling cost-lab/ runner+driver, unmodified): fixed
# warm draws (untimed) then N synchronous render() calls at identical
# views/frame; CPU render wall per draw via performance.now; sparse (1/16)
# completed-only non-disjoint EXT_disjoint_timer_query_webgl2 samples; draws
# slower than 60 ms counted as starved (reported, never retried). No
# screenshot readback while timing. No waits inside page callbacks.
#
# Image method (reused sibling visual-lab/ runner+driver, unmodified): fixed
# resync + warm draws at identical views/frame, one toDataURL capture.
# Compared with the pinned visual-lab comparator (read-only reuse).
#
# Filter proof (runtime): the per-arm softShadow receipt (arm/taps/pin) rides
# inside fourActor (actorStudy wrap) so stock drivers forward it into every
# shot JSON; base control must carry NO softShadow field (control clean).
# Shadow-update witness (derived, stated as derived): the sealed path refreshes
# only when `frames % shadowStride === 0`, so over D timed draws BOTH arms
# issue ~D/2 shadow updates (filter-only rung keeps stride-2 cadence; the
# visual delta is filter-only, read against the no-filter stability floor).
#
# Chain of custody per arm: variant ward shasum + stock served scene shasum
# + per-arm /seam.json envelope in OUT/, record fields (canvas 3584x1792,
# actualSamples 4, shadow 2048/s2, detailProfile high, fourActor count 4,
# softShadow arm on s-arm only).
#
# Usage:
#   sh run-softshadow-ab.sh --cpu-preflight
#   COORDINATOR_RUN=1 sh run-softshadow-ab.sh [--taps 29|13|5] [--draws N] [--views-json PATH]  # coordinator
set -eu
LAB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export LAB
VISUAL_LAB=$LAB/../visual-lab
COST_LAB=$LAB/../supersample-source/cost-lab
TAPS=29
DRAWS=40
WARM=6
GPU_EVERY=2
if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "softshadow preflight: syntax + anchor audit + synthetic dry-run (no browser/GPU/device)"
  node --check "$LAB/apply-softshadow-overlay.mjs"
  node "$LAB/apply-softshadow-overlay.mjs" --softshadow --check --in /dev/null --taps 29 2>/dev/null && { echo "preflight: --check on empty file should fail" >&2; exit 1; } || true
  node --check "$VISUAL_LAB/quality-shot.mjs"
  node --check "$VISUAL_LAB/quality-driver.js"
  node --check "$COST_LAB/cost-shot.mjs"
  node --check "$COST_LAB/cost-driver.js"
  python3 -m py_compile "$VISUAL_LAB/compare-shots.py"
  sh -n "$LAB/run-softshadow-ab.sh"
  node "$VISUAL_LAB/quality-shot.mjs" --help >/dev/null
  node "$COST_LAB/cost-shot.mjs" --help >/dev/null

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
  # Sealed shadow setter supports the rung (live stride-2 modulo path).
  audit_once "$SEALED71" "function configureShadows(size, stride=1, freeze=false)"
  audit_once "$SEALED71" "frames % shadowStride === 0"
  # Sealed ward page carries the stock stride-2 call + 4x/high receipt shape.
  audit_once "$SEALED72W" "const shadow = scene.configureShadows(2048, 2, false);"
  audit_once "$SEALED72W" "  scene.applySourceAA(4);"
  audit_once "$SEALED72W" "sourceAA.actualSamples !== 4"
  audit_once "$SEALED72W" "  scene.applyDetailProfile('high');"
  audit_once "$SEALED72W" "import { rewriteDarkDirectional, installDarkDirectional } from '/aa-dark-directional.mjs';"
  grep -q -F "if(!((width===3360&&height===1760)||(width===3584&&height===1792)||(width===4096&&height===2048)))throw Error('Source MSAA requires 3360x1760|3584x1792|4096x2048 eye-pair source [lane72b-ward-msaa-native-allowlist-v1]')" "$SEALED72S" \
    || { echo "preflight: ward-server allowlist seam drift" >&2; exit 1; }
  # No heuristic dim/flattening token in the sealed ward baseline.
  if grep -q -F "matteRoom" "$SEALED72W"; then echo "preflight: sealed ward carries matteRoom (baseline drift)" >&2; exit 1; fi
  # Sealed ward carries no softshadow treatment yet.
  if grep -q -F "REALISM-SOFTSHADOW-V1" "$SEALED72W"; then echo "preflight: sealed ward carries softshadow (baseline drift)" >&2; exit 1; fi

  # Pinned three-chunk compatibility audit: stable-pcf.ts fail-closed guards
  # require this exact PCF branch in the pinned super-three 0.185.0.
  THREEMOD=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/apps/arena/xr-relay-reference-variants/node_modules/three/build/three.module.js
  [ -f "$THREEMOD" ] || { echo "preflight: pinned three.module.js absent" >&2; exit 1; }
  for anchor in "float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {" "vogelDiskSample( 4, 5, phi )" "#elif defined( SHADOWMAP_TYPE_VSM )"; do
    grep -q -F "$anchor" "$THREEMOD" || { echo "preflight: pinned three chunk drift: $anchor" >&2; exit 1; }
  done
  # Pinned stable-pcf.ts source present at the cited pin (scoped, read-only).
  git -C /Users/patrick/.codex/worktrees/72b-onsite-benchmark show 89c34be9c:tools/openclinxr/evidence/makehuman-meshopt-study/realism-light/stable-pcf.ts > "$LAB/.preflight-pinned-pcf.tmp" 2>/dev/null \
    || { echo "preflight: pinned stable-pcf.ts not resolvable at 89c34be9c" >&2; exit 1; }
  grep -q -F "x * x + y * y <= 9" "$LAB/.preflight-pinned-pcf.tmp" || { echo "preflight: pinned kernel drift" >&2; rm -f "$LAB/.preflight-pinned-pcf.tmp"; exit 1; }
  grep -q -F "visibility / 29.0" "$LAB/.preflight-pinned-pcf.tmp" || { echo "preflight: pinned divisor drift" >&2; rm -f "$LAB/.preflight-pinned-pcf.tmp"; exit 1; }
  rm -f "$LAB/.preflight-pinned-pcf.tmp"

  # Sibling-runner reuse seams (read-only; runners stay unmodified).
  for anchor in "__wardCost" "lane72bWard.ready" "lane72bWard.render" "setPreviewTime" \
      "EXT_disjoint_timer_query_webgl2" "QUERY_RESULT_AVAILABLE" "GPU_DISJOINT" "TIME_ELAPSED_EXT" \
      "performance.now" "starveBoundMs"; do
    grep -q -F "$anchor" "$COST_LAB/cost-driver.js" || { echo "preflight: cost-driver reuse anchor lost: $anchor" >&2; exit 1; }
  done
  for anchor in "__wardQuality" "setPreviewTime" "toDataURL" "warmDraws" "RESYNC_FRAME"; do
    grep -q -F "$anchor" "$VISUAL_LAB/quality-driver.js" || { echo "preflight: quality-driver reuse anchor lost: $anchor" >&2; exit 1; }
  done
  for anchor in "fourActor" "shadow" "actualSamples" "detailProfile"; do
    grep -q -F "$anchor" "$COST_LAB/cost-driver.js" || { echo "preflight: cost-driver forward anchor lost: $anchor" >&2; exit 1; }
    grep -q -F "$anchor" "$VISUAL_LAB/quality-driver.js" || { echo "preflight: quality-driver forward anchor lost: $anchor" >&2; exit 1; }
  done
  for banned in "VideoEncoder" "requestAnimationFrame"; do
    if grep -q -F "$banned" "$COST_LAB/cost-driver.js"; then echo "preflight: cost-driver banned token present: $banned" >&2; exit 1; fi
  done

  # Synthetic-fixture transform dry-run in external temp (no sealed bytes).
  # Kernel tap-count proof: enumerate the baked circular kernels in pure CPU.
  # 5-tap cross (x^2+y^2<=1) matches the stock rotating-PCF sample count.
  python3 - <<'PY'
r29 = [(x, y) for y in range(-3, 4) for x in range(-3, 4) if x * x + y * y <= 9]
r13 = [(x, y) for y in range(-2, 3) for x in range(-2, 3) if x * x + y * y <= 4]
r5 = [(x, y) for y in range(-1, 2) for x in range(-1, 2) if x * x + y * y <= 1]
assert len(r29) == 29, len(r29)
assert len(r13) == 13, len(r13)
assert len(r5) == 5, len(r5)
assert r5 == [(0, -1), (-1, 0), (0, 0), (1, 0), (0, 1)], r5
print("kernel tap-count proof ok (29/13/5)")
PY
  export JOB_TMP
  JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-softshadow-preflight-XXXXXX")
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
  for T in 29 13 5; do
    node "$LAB/apply-softshadow-overlay.mjs" --softshadow --check --in "$JOB_TMP/ward.fixture.mjs" --taps "$T"
    node "$LAB/apply-softshadow-overlay.mjs" --softshadow --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/ward.s$T.mjs" --taps "$T"
    node --check "$JOB_TMP/ward.s$T.mjs"
    grep -q -F "scene.configureShadows(2048, 2, false);" "$JOB_TMP/ward.s$T.mjs" || { echo "preflight: taps=$T shadow call moved" >&2; exit 1; }
    grep -q -F "installWardStablePcf(THREE, $T);" "$JOB_TMP/ward.s$T.mjs" || { echo "preflight: taps=$T install call wrong" >&2; exit 1; }
    grep -q -F "arm: 'softshadow-s$T-v1'" "$JOB_TMP/ward.s$T.mjs" || { echo "preflight: taps=$T arm id wrong" >&2; exit 1; }
    grep -q -F "scene.applySourceAA(4);" "$JOB_TMP/ward.s$T.mjs" || { echo "preflight: taps=$T 4x call lost" >&2; exit 1; }
    grep -q -F "scene.applyDetailProfile('high');" "$JOB_TMP/ward.s$T.mjs" || { echo "preflight: taps=$T high detail lost" >&2; exit 1; }
    [ "$(grep -c -F "REALISM-SOFTSHADOW-V1" "$JOB_TMP/ward.s$T.mjs")" = "3" ] || { echo "preflight: taps=$T marker count drift" >&2; exit 1; }
    for banned in "matteRoom" "setSupersampleSource" "REALISM-LIGHTING-V1" "outputColorSpace" "toneMapping" "shadowMap.type"; do
      if grep -q -F "$banned" "$JOB_TMP/ward.s$T.mjs"; then echo "preflight: taps=$T banned token leaked: $banned" >&2; exit 1; fi
    done
  done
  # Base must stay byte-clean of the treatment; double-apply and bad taps refuse.
  if grep -q -F "REALISM-SOFTSHADOW-V1" "$JOB_TMP/ward.fixture.mjs"; then echo "preflight: fixture contaminated" >&2; exit 1; fi
  if node "$LAB/apply-softshadow-overlay.mjs" --softshadow --in "$JOB_TMP/ward.s29.mjs" --out "$JOB_TMP/double.mjs" --taps 29 2>/dev/null; then
    echo "preflight: double-apply guard failed" >&2; exit 1;
  fi
  if node "$LAB/apply-softshadow-overlay.mjs" --softshadow --in "$JOB_TMP/ward.fixture.mjs" --out "$JOB_TMP/bad.mjs" --taps 7 2>/dev/null; then
    echo "preflight: taps!=29|13|5 guard failed" >&2; exit 1;
  fi
  # Pinned comparator self-test (stdlib only, CPU).
  python3 "$VISUAL_LAB/compare-shots.py" --self-test >/dev/null || { echo "preflight: comparator self-test failed" >&2; exit 1; }
  echo "SOFTSHADOW_CPU_PREFLIGHT_OK"
  exit 0
fi

# ---- headed path: coordinator only, one taps setting at a time ----
[ "${COORDINATOR_RUN:-}" = "1" ] || { echo "refusing headed run without COORDINATOR_RUN=1 (serial headed Chrome is coordinator-owned)" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --taps) TAPS="${2:?--taps needs a value}"; shift 2 ;;
    --taps=*) TAPS="${1#--taps=}"; shift ;;
    --draws) DRAWS="${2:?--draws needs a value}"; shift 2 ;;
    --draws=*) DRAWS="${1#--draws=}"; shift ;;
    --views-json) VIEWS_JSON="${2:?--views-json needs a value}"; shift 2 ;;
    --views-json=*) VIEWS_JSON="${1#--views-json=}"; shift ;;
    *) echo "unknown arg $1 (want --taps 29|13|5 --draws N --views-json PATH)" >&2; exit 2 ;;
  esac
done
case "$TAPS" in 29|13|5) ;; *) echo "one taps setting at a time: --taps 29|13|5 (got $TAPS)" >&2; exit 2 ;; esac
case "$DRAWS" in ''|*[!0-9]*) echo "--draws must be integer 1..120 (got $DRAWS)" >&2; exit 2 ;; esac
[ "$DRAWS" -ge 1 ] && [ "$DRAWS" -le 120 ] || { echo "--draws must be 1..120 (got $DRAWS)" >&2; exit 2; }
VIEWS_JSON="${VIEWS_JSON:-}"
[ -z "$VIEWS_JSON" ] || [ -f "$VIEWS_JSON" ] || { echo "--views-json not found: $VIEWS_JSON" >&2; exit 2; }

FOUR_ACTOR=$(CDPATH= cd -- "$LAB/../.." && pwd)
HW=$FOUR_ACTOR/hardware
export WARD_SEALED_CAMPAIGN="${WARD_SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}"
export JOB_TMP
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-softshadow-ab-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
SARM="s$TAPS"
OUT=$LAB/runs/softshadow-$SARM-$(date -u +%Y%m%dT%H%M%SZ)-$$
mkdir -p "$LAB/runs" "$LAB/logs" "$OUT/shots/quality" "$OUT/shots/cost" "$OUT/custody"
LOG=$LAB/logs/softshadow-$SARM-$(date -u +%Y%m%dT%H%M%SZ)-$$.log
echo "lab=$LAB out=$OUT taps=$TAPS draws=$DRAWS views=${VIEWS_JSON:-demoPose}" | tee "$LOG"

# Private staging lane: redirect TMPDIR so stage.sh never touches the shared
# lane other active trials may be using.
export STAGE_TMP=$JOB_TMP/stage-tmp
mkdir -p "$STAGE_TMP"
TMPDIR="$STAGE_TMP" sh "$HW/stage.sh" >>"$LOG" 2>&1
STAGED=$(echo "$STAGE_TMP"/openclinxr-four-actor-*/mac-lane)
[ -d "$STAGED/ward" ] || { echo "stage failed (no mac-lane)" >&2; exit 1; }
node --check "$STAGED/ward/ward-server.mjs"
sh "$FOUR_ACTOR/source-profile/skeleton/harness/stage-shared-ward.sh" "$STAGED" >>"$LOG" 2>&1

pose_params() {
  case "$1" in
    a) echo "1.9 1.1 0 1001" ;;
    b) echo "2.7 2.4 -4 1002" ;;
    *) echo "unknown pose $1" >&2; exit 2 ;;
  esac
}

prepare_variant_ward() { # $1 = arm (base|s)
  variant="$JOB_TMP/ward-softshadow.mjs"
  case "$1" in
    base) cp "$STAGED/ward/ward.mjs.4" "$variant" ;;
    s)
      node "$LAB/apply-softshadow-overlay.mjs" --softshadow \
        --in "$STAGED/ward/ward.mjs.4" --out "$variant" \
        --taps "$TAPS" >>"$LOG" 2>&1 ;;
    *) echo "unknown arm $1" >&2; exit 2 ;;
  esac
  node "$FOUR_ACTOR/source-profile/skeleton/harness/apply-skeleton-overlay.mjs"     --mode share --in "$variant" --out "$JOB_TMP/share-variant.mjs" >>"$LOG" 2>&1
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
    grep -q -F "installWardStablePcf(THREE, $TAPS);" "$STAGED/ward/ward.mjs" || { echo "variant $1 lost filter install" >&2; exit 1; }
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

ARMS="s base"
POSES="a b"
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
    extra=""
    [ -z "$VIEWS_JSON" ] || extra="--views-json $VIEWS_JSON"
    # shellcheck disable=SC2086
    node "$VISUAL_LAB/quality-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws 6 \
      --frame "$4" --pose "$shot_pose" --label "$label" \
      --out-dir "$OUT/shots/quality" --raster 1792x1792 $extra >>"$LOG" 2>&1
    # shellcheck disable=SC2086
    node "$COST_LAB/cost-shot.mjs" --ward-server "$SERVER_MOD" \
      --body-time "$1" --speech-time "$2" --yaw-deg "$3" --warm-draws "$WARM" \
      --draws "$DRAWS" --gpu-every "$GPU_EVERY" \
      --frame "$4" --pose "$shot_pose" --label "$label" \
      --out-dir "$OUT/shots/cost" --raster 1792x1792 $extra >>"$LOG" 2>&1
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
" >>"$LOG" 2>&1 || { echo "seam envelope fetch failed for $arm" >&2; exit 1; }
done

# Fixture-integrity assertions on every record (stock drivers forward the
# fourActor object, so the filter witness lives in meta.fourActor.softShadow
# on the s-arm and must be ABSENT on the base control; sealed shadow receipt
# stays 2048/s2/live on all arms — filter-only rung).
export OUT TAPS DRAWS
python3 - <<'PY'
import json, os
from pathlib import Path
out = Path(os.environ['OUT'])
taps, draws = int(os.environ['TAPS']), int(os.environ['DRAWS'])
arm_id = f'softshadow-s{taps}-v1'
for arm in ('base', 's'):
    poses = ('a', 'b', 'a-repeat') if arm == 'base' else ('a', 'b')
    for pose in poses:
        q = json.loads((out / 'shots' / 'quality' / f'{arm if arm == "base" else "s"}.{pose}.json').read_text())
        m = q['meta']
        assert m['canvas'] == [3584, 1792], (arm, pose, m['canvas'])
        assert m['actualSamples'] == 4 and m['requestedSamples'] == 4, (arm, pose)
        assert m['detailProfile'] == 'high', (arm, pose)
        assert m['fourActor'] is not None and m['fourActor'].get('count') == 4, (arm, pose, 'fourActor count!=4')
        sh = m['shadow']
        assert sh and sh['shadowMap'] == [2048, 2048] and sh['stride'] == 2 and sh['frozen'] is False, (arm, pose, sh)
        if arm == 'base':
            assert 'softShadow' not in m['fourActor'], (arm, pose, 'control carries filter witness')
        else:
            ss = m['fourActor'].get('softShadow')
            assert ss and ss['arm'] == arm_id and ss['taps'] == taps, (arm, pose, ss)
            assert ss['size'] == 2048 and ss['stride'] == 2 and ss['shadowPin'] == '89c34be9c', (arm, pose, ss)
            assert ss['setter'] == 'installWardStablePcf-v1', (arm, pose, ss)
        assert q['params']['frame'] in (1001, 1002), (arm, pose)
        c = json.loads((out / 'shots' / 'cost' / f'{arm if arm == "base" else "s"}.{pose}.json').read_text())
        mc = c['meta']
        assert mc['canvas'] == [3584, 1792] and mc['eye'] == [1792, 1792] and mc['viewport'] == [3584, 1792], (arm, pose)
        assert mc['raster'] == '1792x1792' and mc['actualSamples'] == 4 and mc['requestedSamples'] == 4, (arm, pose)
        assert mc['detailProfile'] == 'high' and mc['fourActor'] is not None and mc['fourActor'].get('count') == 4, (arm, pose)
        shc = mc['shadow']
        assert shc and shc['shadowMap'] == [2048, 2048] and shc['stride'] == 2 and shc['frozen'] is False, (arm, pose, shc)
        if arm == 'base':
            assert 'softShadow' not in mc['fourActor'], (arm, pose, 'control carries filter witness')
        else:
            ssc = mc['fourActor'].get('softShadow')
            assert ssc and ssc['arm'] == arm_id and ssc['taps'] == taps and ssc['shadowPin'] == '89c34be9c', (arm, pose, ssc)
        assert c['summary']['draws'] == draws, (arm, pose, c['summary'])
        assert c['params']['frame'] in (1001, 1002), (arm, pose)
print('fixture assertions ok (output raster + 4x bind + 2048/s2/live + high + fourActor4 + filter witness s-only)')
PY

# Pixel comparison via the pinned visual-lab comparator (read-only reuse).
# Positive: base vs s at same fixed time (filter-only delta). Negative: the
# same-time repeat floor (base.a vs base.a-repeat); variant deltas read
# against that floor (bit-exact NOT required — the filter is supposed to move
# floor/trim pixels; selection criterion is delta clearly above the floor).
SLBL="s"
for pair in "base.a $SLBL.a" "base.b $SLBL.b"; do
  set -- $pair
  python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/quality/$1.png" --b "$OUT/shots/quality/$2.png" --out "$OUT/compare-$1-vs-$2.json" | tee -a "$LOG"
done
python3 "$VISUAL_LAB/compare-shots.py" --a "$OUT/shots/quality/base.a.png" --b "$OUT/shots/quality/base.a-repeat.png" --out "$OUT/compare-stability.json" | tee -a "$LOG"

# Source-local cost summary (pooled per arm; no relay/Quest inference) +
# headroom gate renderMs p95 <= 8.5ms + derived shadow-update counts.
python3 - "$OUT" <<'PY'
import json, os, sys
from pathlib import Path
out = Path(sys.argv[1])
taps, draws = int(os.environ['TAPS']), int(os.environ['DRAWS'])
def quant(a, q):
    s = sorted(a)
    return s[min(len(a) - 1, int(q * (len(a) - 1)))] if s else None
rows = []
for arm in ('base', 's'):
    poses = ('a', 'b', 'a-repeat') if arm == 'base' else ('a', 'b')
    render, gpu, starved = [], [], 0
    for pose in poses:
        doc = json.loads((out / 'shots' / 'cost' / f'{arm}.{pose}.json').read_text())
        render += doc['renderMs']; gpu += doc.get('gpuMs', [])
        starved += doc['summary']['starvedOver60ms']
        rows.append({'arm': arm if arm == 'base' else f's{taps}', 'pose': pose,
                     'renderMs': doc['summary']['renderMs'],
                     'gpuMs': doc['summary']['gpuMs'],
                     'starved': doc['summary']['starvedOver60ms'],
                     'gpuSupported': doc['meta']['gpu']['supported'],
                     'shadow': doc['meta']['shadow'],
                     'softShadow': doc['meta']['fourActor'].get('softShadow')})
    pooled = {'draws': len(render),
              'renderMs': {'p50': quant(render, 0.5), 'p95': quant(render, 0.95), 'max': max(render) if render else None},
              'gpuMs': {'n': len(gpu), 'p50': quant(gpu, 0.5), 'p95': quant(gpu, 0.95), 'max': max(gpu) if gpu else None},
              'starvedOver60ms': starved}
    gate = pooled['gpuMs']['n'] >= 20 and pooled['gpuMs']['p95'] <= 8.5
    rows.append({'arm': arm if arm == 'base' else f's{taps}', 'pooled': pooled, 'headroomGateP95le8p5ms': gate})
# Derived (not measured) per-arm shadow-update counts over the timed draws:
# sealed `frames % shadowStride === 0` with stride-2 on BOTH arms (filter-only
# rung keeps the stock cadence) => ~D/2 updates per D draws each. Runtime proof
# is the sealed shadow receipt echoed in each cost record above.
derived = {'scope': 'derived-shadow-updates-per-timed-draws',
           'note': 'derived from sealed frames%stride modulo + per-arm stride receipt, not a GL counter; filter-only rung: cadence identical on both arms',
           'timedDraws': draws,
           'baseStride2UpdatesPerDraws': draws // 2,
           f's{taps}Stride2UpdatesPerDraws': draws // 2}
(out / 'summary.json').write_text(json.dumps(
    {'scope': 'ward-source-softshadow-summary', 'taps': taps, 'arms': rows, 'derivedShadowUpdates': derived}, indent=1) + '\n')
for r in rows:
    if 'pooled' in r:
        print(json.dumps({'arm': r['arm'], 'pooled': r['pooled'], 'headroomGateP95le8p5ms': r['headroomGateP95le8p5ms']}))
print(json.dumps(derived))
PY
echo "done: $OUT (source-local cost+image only; no source->Quest pace claim; promotion requires worn-headset gate)"
