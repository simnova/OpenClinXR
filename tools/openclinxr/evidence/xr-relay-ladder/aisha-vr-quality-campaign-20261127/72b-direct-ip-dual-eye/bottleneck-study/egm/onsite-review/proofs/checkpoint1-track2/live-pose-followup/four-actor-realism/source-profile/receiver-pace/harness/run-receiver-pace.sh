#!/bin/sh
# run-receiver-pace.sh — safe receiver-only hardware runner (prepared offline).
# Writes ONLY under receiver-pace/harness/ (+ per-job private temp).
# CPU-only here: RUN_DEVICE is forbidden in this session; device arms refuse
# unless the coordinator sets Q72_RECEIVER_ALLOW_DEVICE=1 on the headset host.
# No board/git operations. Sibling scopes are read-only inputs.
#
# Arms (same source fixture, one receiver change at a time):
#   pace-baseline    shared-skeleton 4-actor source + stock viewer (no pace/tex flags).
#   pace-instrument  shared-skeleton 4-actor source + pace-attr applier, URL ?paceAttr=1.
#   texture-reuse    shared-skeleton 4-actor source + tex-reuse applier, URL ?texReuse=1.
#   suite            all three in order (coordinator serializes the headset).
# All arms: 1792x1792/eye, 4x, 12Mbps/eye, 90Hz, exact30 (queue3+match+age30+
# fastSubmitIndex), pose-long poll, 32s dwell, unique per-run output dirs.
#
# Viewer chain: run-ward-ladder.py stock patches first, with the staged probe
# applier(s) interleaved ONCE at the verified point (after
# projection-integrated.patch, before live-viewer.patch) via the owned
# receiver-chain.patch (allowlisted env only; default absent = byte-identical
# URL and stock viewer). Proven: appending after the FULL stock chain fails
# (pace fresh-wall anchor drift; tex .patch fails 2/6 hunks on the live
# chain); appliers in the interleave order verify clean. The device runner
# uses appliers, never the tex .patch file.
#
# Usage:
#   sh run-receiver-pace.sh --cpu-preflight
#   sh run-receiver-pace.sh pace-baseline|pace-instrument|texture-reuse|texture-instrument|upload-census|upload-census-tex|draw-census|frozen-control|frozen-upload|early-raf-control|early-raf|fbo-validation-control|fbo-validation|tex-bank-control|tex-bank-early|tex-bank-optical|wgpu-xr-control|wgpu-xr|wgpu-xr-parity|suite
set -eu
HARNESS=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RECEIVER=$(CDPATH= cd -- "$HARNESS/.." && pwd)
SKEL_HARNESS=$RECEIVER/../skeleton/harness
SKEL=$RECEIVER/../skeleton
FOUR_ACTOR=$(CDPATH= cd -- "$RECEIVER/../.." && pwd)
FOLLOWUP=$(CDPATH= cd -- "$FOUR_ACTOR/.." && pwd)
INTEGRATED=$FOLLOWUP/ward-live/integrated
RUN_WARD=$INTEGRATED/run-ward-ladder.py
CHAIN_PATCH=$HARNESS/receiver-chain.patch
SCORER=$HARNESS/score-receiver-pace.py
PACE_APPLIER=$RECEIVER/instrument/apply-pace-attr.mjs
TEX_APPLIER=$RECEIVER/texture-reuse/apply-tex-reuse.mjs
CENSUS_APPLIER=$RECEIVER/upload-scheduling/apply-upload-census.mjs
SEALED_CAMPAIGN=${SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}
SEALED_WARD=$SEALED_CAMPAIGN/72b-direct-ip-dual-eye/ward/ward.mjs
SEALED_QUEST=$SEALED_CAMPAIGN/71-quest3-max-reference/candidate/quest-direct.mjs
VIEWER_SRC=${VIEWER_SRC:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/viewer}
CKPT=$(CDPATH= cd -- "$FOLLOWUP/.." && pwd)
VIEWER_PATCH=$CKPT/viewer.patch
PROJ_PATCH=$CKPT/projection-followup/projection-integrated.patch
LIVE_PATCH=$FOLLOWUP/live-viewer.patch
WARD_PATCH=$INTEGRATED/ward-live.patch

JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-receiver-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

usage() {
  echo "usage: sh run-receiver-pace.sh --cpu-preflight" >&2
  echo "       sh run-receiver-pace.sh pace-baseline|pace-instrument|texture-reuse|texture-instrument|upload-census|upload-census-tex|draw-census|frozen-control|frozen-upload|early-raf-control|early-raf|fbo-validation-control|fbo-validation|tex-bank-control|tex-bank-early|tex-bank-optical|wgpu-xr-control|wgpu-xr|wgpu-xr-parity|suite" >&2
  exit 2
}

stage_runner() {
  # The stock runner resolves these two dependencies beside its own file.
  cp "$RUN_WARD" "$JOB_TMP/run-ward-ladder.py"
  cp "$WARD_PATCH" "$INTEGRATED/ward-60612-cdp.mjs" "$JOB_TMP/"
  (cd "$JOB_TMP" && patch -s -p1 -i "$CHAIN_PATCH")
  python3 -m py_compile "$JOB_TMP/run-ward-ladder.py"
  node --check "$JOB_TMP/ward-60612-cdp.mjs"
}

cpu_preflight() {
  echo "receiver preflight: syntax + anchor audit (no device, no shared lanes)"
  node --check "$PACE_APPLIER"
  node --check "$TEX_APPLIER"
  node --check "$RECEIVER/instrument/preflight-pace-attr.mjs"
  node --check "$RECEIVER/texture-reuse/tex-reuse.mock.mjs"
  node --check "$SKEL_HARNESS/apply-skeleton-overlay.mjs"
  # Bytecode-free syntax checks (no __pycache__ writes anywhere, incl. protected trees).
  python3 -c "import sys; compile(open(sys.argv[1]).read(), sys.argv[1], 'exec')" "$SCORER"
  python3 -c "import sys; compile(open(sys.argv[1]).read(), sys.argv[1], 'exec')" "$RUN_WARD"
  sh -n "$HARNESS/run-receiver-pace.sh"
  [ -f "$SEALED_WARD" ] && [ -f "$SEALED_QUEST" ] || { echo "missing sealed input" >&2; exit 1; }
  [ -f "$VIEWER_SRC/q72-viewer.mjs" ] || { echo "missing viewer src" >&2; exit 1; }
  for p in "$VIEWER_PATCH" "$PROJ_PATCH" "$LIVE_PATCH" "$WARD_PATCH" "$CHAIN_PATCH"; do
    [ -f "$p" ] || { echo "missing patch $p" >&2; exit 1; }
  done
  # Skeleton source pins (actual files): reconstruct ward.mjs.4 + share overlay in temp.
  FOUR_APPLIER=$FOUR_ACTOR/apply-overlay.mjs
  SHARE_MOD=$SKEL/skeleton-share.mjs
  SKEL_APPLIER=$SKEL_HARNESS/apply-skeleton-overlay.mjs
  node --check "$FOUR_APPLIER"
  node --check "$SHARE_MOD"
  cp "$SEALED_WARD" "$JOB_TMP/ward.mjs.4"
  cp "$SEALED_QUEST" "$JOB_TMP/quest-direct.mjs.4"
  node "$FOUR_APPLIER" --apply --ward "$JOB_TMP/ward.mjs.4" --quest "$JOB_TMP/quest-direct.mjs.4" >/dev/null
  node "$SKEL_APPLIER" --mode share --in "$JOB_TMP/ward.mjs.4" --out "$JOB_TMP/ward.mjs.share" >/dev/null
  cp "$JOB_TMP/ward.mjs.share" "$JOB_TMP/ward.mjs.share.check.mjs"
  node --check "$JOB_TMP/ward.mjs.share.check.mjs"
  grep -q "withIntraActorSkeletonShare" "$JOB_TMP/ward.mjs.share" || { echo "share wrapper lost" >&2; exit 1; }
  grep -q "antialias: true," "$JOB_TMP/ward.mjs.share" || { echo "AA pin drift" >&2; exit 1; }
  grep -q "configureShadows(2048, 2, false)" "$JOB_TMP/ward.mjs.share" || { echo "shadow pin drift" >&2; exit 1; }
  grep -q "scene.applySourceAA(4);" "$JOB_TMP/ward.mjs.share" || { echo "sourceAA pin drift" >&2; exit 1; }
  echo "PREFLIGHT_OK skeleton-share source pins exact"
  # Viewer chain in temp: VERIFIED interleave order (viewer, proj, pace, tex,
  # live, ward). Appending pace/tex AFTER the full stock chain fails closed
  # (fresh-wall anchor drift: live-viewer.patch inserts recordLivePoseReceipt
  # between the draw loop and submittedPairs; tex .patch fails 2/6 hunks on
  # the full live chain). The patched runner interleaves at live-viewer.patch.
  mkdir -p "$JOB_TMP/viewer"
  for f in q72-viewer.mjs q72-wire.mjs q72-reproject.mjs q72-wgpu-live-probe.mjs q72-webgpu.mjs index.html; do
    cp "$VIEWER_SRC/$f" "$JOB_TMP/viewer/$f"
  done
  (cd "$JOB_TMP/viewer" && patch -s -p1 -i "$VIEWER_PATCH")
  (cd "$JOB_TMP/viewer" && patch -s -p1 -i "$PROJ_PATCH")
  node --check "$JOB_TMP/viewer/q72-viewer.mjs"
  node "$PACE_APPLIER" "$JOB_TMP/viewer" >/dev/null
  node --check "$JOB_TMP/viewer/q72-viewer.mjs"
  node "$TEX_APPLIER" "$JOB_TMP/viewer" >/dev/null
  node --check "$JOB_TMP/viewer/q72-viewer.mjs"
  (cd "$JOB_TMP/viewer" && patch -s -p1 -i "$LIVE_PATCH")
  (cd "$JOB_TMP/viewer" && patch -s -p1 -i "$WARD_PATCH")
  node --check "$JOB_TMP/viewer/q72-viewer.mjs"
  echo "PREFLIGHT_OK pace+tex appliers interleave once with syntax checks"
  # Idempotency: second run changes nothing.
  _before=$(shasum -a 256 "$JOB_TMP/viewer/q72-viewer.mjs" | cut -c1-16)
  node "$PACE_APPLIER" "$JOB_TMP/viewer" >/dev/null
  node "$TEX_APPLIER" "$JOB_TMP/viewer" >/dev/null
  _after=$(shasum -a 256 "$JOB_TMP/viewer/q72-viewer.mjs" | cut -c1-16)
  [ "$_before" = "$_after" ] || { echo "applier not idempotent" >&2; exit 1; }
  echo "PREFLIGHT_OK appliers idempotent"
  node "$CENSUS_APPLIER" "$JOB_TMP/viewer" >/dev/null
  node --check "$JOB_TMP/viewer/q72-viewer.mjs"
  node "$RECEIVER/upload-scheduling/upload-census.mock.mjs" "$JOB_TMP/viewer" >/dev/null
  echo "PREFLIGHT_OK upload census on the full live chain"
  # Default-inert flags on the FULLY patched viewer (import with empty query).
  node --input-type=module -e "
import('$JOB_TMP/viewer/q72-viewer.mjs').then((M) => {
  globalThis.location = { search: '' };
  const v = new M.Q72Viewer({ url: 'https://x/', certHashHex: '0'.repeat(64), mode: 'xr' });
  if (v.paceAttr !== false) { console.error('pace default not inert'); process.exit(1); }
  if (v.texReuse !== false) { console.error('tex default not inert'); process.exit(1); }
  if (M.hasPaceAttrFlag('?paceAttr=1') !== true) { console.error('pace flag broken'); process.exit(1); }
  if (M.hasTexReuseFlag('?texReuse=1') !== true) { console.error('tex flag broken'); process.exit(1); }
  console.log('PREFLIGHT_OK default inert, flags exact');
}).catch((e) => { console.error('import failed: ' + (e && e.message)); process.exit(1); });"
  # Existing probe preflights (actual pinned files, private temp inside).
  node "$RECEIVER/instrument/preflight-pace-attr.mjs" >/dev/null
  echo "PREFLIGHT_OK pace-attr CPU preflight passed"
  # Tex mock on both bases: stock-base and stacked-base (pace first).
  _m1=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/T/opencode}/texmock1-XXXXXX")
  _m2=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/T/opencode}/texmock2-XXXXXX")
  for f in q72-viewer.mjs q72-wire.mjs q72-reproject.mjs q72-wgpu-live-probe.mjs q72-webgpu.mjs index.html; do
    cp "$VIEWER_SRC/$f" "$_m1/$f" 2>/dev/null || true
    cp "$VIEWER_SRC/$f" "$_m2/$f" 2>/dev/null || true
  done
  (cd "$_m1" && patch -s -p1 -i "$VIEWER_PATCH" >/dev/null)
  (cd "$_m2" && patch -s -p1 -i "$VIEWER_PATCH" >/dev/null && node "$PACE_APPLIER" "$_m2" >/dev/null)
  node "$TEX_APPLIER" "$_m1" >/dev/null
  node "$TEX_APPLIER" "$_m2" >/dev/null
  node "$RECEIVER/texture-reuse/tex-reuse.mock.mjs" "$_m1" >/dev/null
  node "$RECEIVER/texture-reuse/tex-reuse.mock.mjs" "$_m2" >/dev/null
  rm -rf "$_m1" "$_m2"
  echo "PREFLIGHT_OK tex mock 20/20 on stock-base and stacked-base"
  stage_runner
  cmp "$WARD_PATCH" "$JOB_TMP/ward-live.patch"
  echo "PREFLIGHT_OK receiver-chain.patch applies with py_compile"
  python3 - "$JOB_TMP/run-ward-ladder.py" "$RUN_WARD" <<'EOF'
import sys
patched, stock = sys.argv[1], sys.argv[2]
p, s = open(patched).read(), open(stock).read()
base = 'url = ORIGIN + "/index.html?diag=" + marker + "&outputBt709=1&livePoseProof=1"'
assert s.count(base) == 1 and p.count(base) == 1, "base URL anchor drift"
assert 'Q72_RECEIVER_PACE") == "1"' in p and 'Q72_RECEIVER_TEXREUSE") == "1"' in p, "scoped switch missing"
assert 'apply-pace-attr.mjs' in p and 'apply-tex-reuse.mjs' in p, "applier chain missing"
# Default pin exact: no env -> none of the opt-in suffixes are added (guarded by == "1").
for line in p.splitlines():
    if 'url += "&paceAttr=1"' in line or 'url += "&texReuse=1"' in line or 'url += "&paceGpu=1"' in line:
        assert 'Q72_RECEIVER' in p[max(0, p.index(line) - 400):p.index(line) + len(line)], "unconditional URL mutation"
print("PREFLIGHT_OK default pin exact (opt-in URL guarded, base unchanged)")
EOF
  # Scorer on actual pinned stock payload: must report STOCK_NO_PACE, not crash.
  _stock="$SKEL_HARNESS/runs/actors4-share/ward-ladder-1796186792/rung-090"
  if [ -f "$_stock/result.json" ]; then
    python3 "$SCORER" --rung "$_stock" > "$JOB_TMP/score-stock.json"
    grep -q "STOCK_NO_PACE" "$JOB_TMP/score-stock.json" || { echo "scorer stock pace handling lost" >&2; exit 1; }
    grep -q "outOfRangeFinalHook" "$JOB_TMP/score-stock.json" || { echo "scorer outOfRange missing" >&2; exit 1; }
    grep -q '"0.0"' "$JOB_TMP/score-stock.json" || { echo "scorer signed phases missing" >&2; exit 1; }
    echo "PREFLIGHT_OK scorer handles stock export (STOCK_NO_PACE + signed phases)"
  else
    echo "PREFLIGHT_SKIP stock payload absent (sibling scope may have moved)"
  fi
  echo "RECEIVER_CPU_PREFLIGHT_OK"
}

guard_device() {
  if [ "${Q72_RECEIVER_ALLOW_DEVICE:-0}" != "1" ]; then
    echo "device arms forbidden here (RUN_DEVICE not allowed in this session)." >&2
    echo "coordinator command (headset host, serializes device):" >&2
    echo "  Q72_RECEIVER_ALLOW_DEVICE=1 sh $HARNESS/run-receiver-pace.sh $1" >&2
    exit 2
  fi
}

run_arm() {
  # $1 = pace-baseline | pace-instrument | texture-reuse
  label=$1
  if [ "${Q72_RECEIVER_STAGE_ONLY:-0}" != 1 ]; then guard_device "$label"; fi
  HW=$FOUR_ACTOR/hardware
  INSTR=$SKEL/../instrument
  SEALED=$SEALED_CAMPAIGN
  [ -r "$HW/stage.sh" ] || { echo "stage.sh missing" >&2; exit 1; }
  stage_runner
  dwell=${Q72_RECEIVER_DWELL_SEC:-32}
  gwdir=$FOLLOWUP/ward-encoded/transport
  pairs_max=4200
  batch_cap=140
  trace=1
  dwell_patch=''
  case "$dwell" in
    32) ;;
    120)
      gwdir=${SUSTAINED_GWDIR:?120 second runs require the 12000-pair private gateway}
      [ -x "$gwdir/launch.sh" ] || { echo "12000-pair private gateway launcher missing" >&2; exit 2; }
      pairs_max=12000
      batch_cap=300
      trace=${Q72_RECEIVER_SUSTAINED_TRACE:-0}
      dwell_patch=":$RECEIVER/../sustained/sustained-receipt-cap.patch"
      (cd "$JOB_TMP" && patch --batch -s -p1 -i "$RECEIVER/sustained-adapter/receiver-sustained-cdp.patch")
      node --check "$JOB_TMP/ward-60612-cdp.mjs" ;;
    *) echo "receiver dwell must be 32 or 120 seconds" >&2; exit 2 ;;
  esac
  # Per-arm receiver env (allowlisted only). Baseline: neither flag.
  Q72_RECEIVER_PACE=0
  Q72_RECEIVER_TEXREUSE=0
  Q72_RECEIVER_CENSUS=0
  Q72_RECEIVER_EXTENSION=''
  Q72_RECEIVER_EXTENSION_APPLIER=''
  Q72_RECEIVER_ENABLE_EXTENSION=0
  Q72_RECEIVER_PACE_APPLIER=$PACE_APPLIER
  Q72_RECEIVER_TEX_APPLIER=$TEX_APPLIER
  case "$label" in
    pace-baseline) ;;
    pace-instrument) Q72_RECEIVER_PACE=1 ;;
    texture-reuse) Q72_RECEIVER_TEXREUSE=1 ;;
    texture-instrument) Q72_RECEIVER_PACE=1; Q72_RECEIVER_TEXREUSE=1 ;;
    upload-census) Q72_RECEIVER_PACE=1; Q72_RECEIVER_CENSUS=1 ;;
    upload-census-tex) Q72_RECEIVER_PACE=1; Q72_RECEIVER_CENSUS=1; Q72_RECEIVER_TEXREUSE=1 ;;
    draw-census)
      Q72_RECEIVER_PACE=1; Q72_RECEIVER_CENSUS=1
      Q72_RECEIVER_EXTENSION=draw-census
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/draw-census/apply-draw-census.mjs
      Q72_RECEIVER_ENABLE_EXTENSION=1 ;;
    frozen-control|frozen-upload)
      Q72_RECEIVER_PACE=1; Q72_RECEIVER_CENSUS=1
      Q72_RECEIVER_EXTENSION=freeze-upload
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/frozen-upload/apply-frozen-upload.mjs
      if [ "$label" = "frozen-upload" ]; then Q72_RECEIVER_ENABLE_EXTENSION=1; fi ;;
    wgpu-xr-parity)
      [ "$dwell" = 32 ] || { echo "WebGPU parity witness requires the short optical run" >&2; exit 2; }
      Q72_RECEIVER_EXTENSION=wgpu-xr-parity
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/webgpu-xr-optical/apply-parity-tap.mjs
      Q72_RECEIVER_ENABLE_EXTENSION=1
      node "$RECEIVER/webgpu-xr-optical/stage-parity-cdp.mjs" "$JOB_TMP/ward-60612-cdp.mjs" ;;
    wgpu-xr-control|wgpu-xr)
      Q72_RECEIVER_EXTENSION=wgpu-xr
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/webgpu-xr/apply-wgpu-xr-overlay.mjs
      if [ "$label" = "wgpu-xr" ]; then Q72_RECEIVER_ENABLE_EXTENSION=1; fi ;;
    tex-bank-optical)
      [ "$dwell" = 32 ] || { echo "bank witness requires the short optical run" >&2; exit 2; }
      Q72_RECEIVER_PACE=1; Q72_RECEIVER_CENSUS=1
      Q72_RECEIVER_EXTENSION=tex-bank-optical
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/texture-bank-optical/apply-tex-bank-optical.mjs
      Q72_RECEIVER_ENABLE_EXTENSION=1
      node "$RECEIVER/texture-bank-optical/stage-optical-cdp.mjs" "$JOB_TMP/ward-60612-cdp.mjs" ;;
    tex-bank-control|tex-bank-early)
      Q72_RECEIVER_PACE=1; Q72_RECEIVER_CENSUS=1
      Q72_RECEIVER_EXTENSION=tex-bank-early
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/texture-bank-early/apply-tex-bank-early.mjs
      if [ "$label" = "tex-bank-early" ]; then Q72_RECEIVER_ENABLE_EXTENSION=1; fi ;;
    fbo-validation-control|fbo-validation)
      Q72_RECEIVER_PACE=1; Q72_RECEIVER_CENSUS=1
      Q72_RECEIVER_EXTENSION=fbo-validation
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/fbo-validation/apply-fbo-draw-validation.mjs
      if [ "$label" = "fbo-validation" ]; then Q72_RECEIVER_ENABLE_EXTENSION=1; fi ;;
    early-raf-control|early-raf)
      Q72_RECEIVER_PACE=1
      Q72_RECEIVER_EXTENSION=early-raf
      Q72_RECEIVER_EXTENSION_APPLIER=$RECEIVER/early-raf/apply-early-raf.mjs
      if [ "$label" = "early-raf" ]; then Q72_RECEIVER_ENABLE_EXTENSION=1; fi ;;
    *) echo "unknown arm $label" >&2; exit 2 ;;
  esac
  echo "receiver arm=$label pace=$Q72_RECEIVER_PACE tex=$Q72_RECEIVER_TEXREUSE job_tmp=$JOB_TMP"
  TMPDIR="$JOB_TMP" sh "$HW/stage.sh"
  # shellcheck disable=SC2155
  PRIV="$JOB_TMP/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
  MAC=$PRIV/mac-lane
  LIVE=$PRIV/live
  [ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }
  # Source fixture: ALWAYS shared-skeleton share arm (BASE pins). Private per-job.
  mkdir -p "$JOB_TMP/timed"
  cp "$LIVE/ward-encoded.mjs" "$JOB_TMP/timed/ward-encoded.mjs.stock"
  cp "$LIVE/ward-encoded-driver.js" "$JOB_TMP/timed/ward-encoded-driver.js.stock"
  node "$INSTR/apply-timing-overlay.mjs" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/timed/ward-encoded-driver.js"
  node "$INSTR/apply-timing-overlay.mjs" --mjs-in "$LIVE/ward-encoded.mjs" --mjs-out "$JOB_TMP/timed/ward-encoded.mjs"
  if [ "${Q72_RECEIVER_SENDER_QUEUE_GUARD:-0}" = 1 ]; then
    node "$INSTR/../sender-overflow/apply-sender-overflow.mjs" --mode overflow       --in "$JOB_TMP/timed/ward-encoded-driver.js" --out "$JOB_TMP/timed/guarded-driver.js"
    mv "$JOB_TMP/timed/guarded-driver.js" "$JOB_TMP/timed/ward-encoded-driver.js"
  fi
  node --check "$JOB_TMP/timed/ward-encoded-driver.js"
  node --check "$JOB_TMP/timed/ward-encoded.mjs"
  node "$SKEL_HARNESS/apply-skeleton-overlay.mjs" --mode share --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.share"
  cp "$JOB_TMP/ward.mjs.share" "$JOB_TMP/ward.mjs.share.check.mjs"
  node --check "$JOB_TMP/ward.mjs.share.check.mjs"
  cp "$SKEL/skeleton-share.mjs" "$MAC/ward/skeleton-share.mjs"
  python3 - "$MAC/ward/ward-server.mjs" <<'PYEOF'
import sys
p = sys.argv[1]
src = open(p).read()
a = "'/four-actor-clone-hook.mjs': { file: path.join(HERE, 'four-actor-clone-hook.mjs'), contentType: 'text/javascript' },"
assert src.count(a) == 1, "skeleton route anchor drift"
src = src.replace(a, a + "\n    '/skeleton-share.mjs': { file: path.join(HERE, 'skeleton-share.mjs'), contentType: 'text/javascript' },")
open(p, "w").write(src)
PYEOF
  node --check "$MAC/ward/ward-server.mjs"
  cp "$JOB_TMP/ward.mjs.share" "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward.mjs"
  grep -q "withIntraActorSkeletonShare" "$MAC/ward/ward.mjs" || { echo "share treatment missing" >&2; exit 1; }
  case "${Q72_RECEIVER_SOURCE_TREATMENT:-stock}" in
    stock) ;;
    shadow-2048-stride1|shadow-4096-stride1)
      case "$Q72_RECEIVER_SOURCE_TREATMENT" in
        shadow-2048-stride1) shadow_size=2048 ;;
        shadow-4096-stride1) shadow_size=4096 ;;
      esac
      node "$INSTR/../realism-lighting/apply-lighting-overlay.mjs" --shadow --stride 1 \
        --size "$shadow_size" --in "$MAC/ward/ward.mjs" --out "$JOB_TMP/ward.source-treatment.mjs"
      mv "$JOB_TMP/ward.source-treatment.mjs" "$MAC/ward/ward.mjs" ;;
    *) echo "unknown source treatment" >&2; exit 2 ;;
  esac

  node --check "$MAC/ward/ward.mjs"
  if [ "${Q72_RECEIVER_STAGE_ONLY:-0}" = 1 ]; then
    echo "RECEIVER_SOURCE_STAGE_OK arm=$label source=${Q72_RECEIVER_SOURCE_TREATMENT:-stock}"
    return
  fi
  EVIDENCE="$HARNESS/runs/$label-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  mkdir -p "$EVIDENCE/runs" "$EVIDENCE/logs"
  echo "=== arm $label evidence=$EVIDENCE ==="
  ( export WARD_SEALED_CAMPAIGN="$SEALED"
    export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
    export Q72_FAULT_GWDIR="$gwdir"
    export Q72_FAULT_MJSDIR="$JOB_TMP/timed"
    export Q72_WARD_DIAGNOSTIC_OUTPUT="$EVIDENCE/runs"
    export Q72_WARD_DIAGNOSTIC_PATCH="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch$dwell_patch"
    export Q72_WARD_TRACE_DECODE="$trace"
    export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
    export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
    export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
    unset Q72_WARD_ENCODE_DEPTH Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40
    export Q72_RECEIVER_PACE Q72_RECEIVER_TEXREUSE
    export Q72_RECEIVER_PACE_APPLIER Q72_RECEIVER_TEX_APPLIER
    export Q72_RECEIVER_CENSUS Q72_RECEIVER_CENSUS_APPLIER="$CENSUS_APPLIER"
    export Q72_RECEIVER_EXTENSION Q72_RECEIVER_EXTENSION_APPLIER Q72_RECEIVER_ENABLE_EXTENSION
    python3 "$JOB_TMP/run-ward-ladder.py" \
      "$FOLLOWUP" "$MAC" --rates 90 --bitrate 12 --dwell "$dwell" --pairs-max "$pairs_max" --batch-max-sec "$batch_cap"
  ) > "$EVIDENCE/logs/$label.log" 2>&1 && rc=0 || rc=$?
  echo "arm $label rc=$rc (log $EVIDENCE/logs/$label.log)"
  batch=$(ls -dt "$EVIDENCE"/runs/ward-ladder-* 2>/dev/null | head -n 1)
  if [ -n "$batch" ]; then
    python3 "$SCORER" --batch "$batch" > "$EVIDENCE/logs/score.json" 2>&1 || echo "scorer advisory only" >&2
    cat "$EVIDENCE/logs/score.json"
  fi
  echo "done arm=$label evidence=$EVIDENCE"
}

case "${1:-}" in
  --cpu-preflight) cpu_preflight ;;
  pace-baseline|pace-instrument|texture-reuse|texture-instrument|upload-census|upload-census-tex|draw-census|frozen-control|frozen-upload|early-raf-control|early-raf|fbo-validation-control|fbo-validation|tex-bank-control|tex-bank-early|tex-bank-optical|wgpu-xr-control|wgpu-xr|wgpu-xr-parity) run_arm "$1" ;;
  suite)
    guard_device "suite"
    for a in pace-baseline pace-instrument texture-reuse; do run_arm "$a"; done
    echo "suite done under $HARNESS/runs/"
    ;;
  *) usage ;;
esac
