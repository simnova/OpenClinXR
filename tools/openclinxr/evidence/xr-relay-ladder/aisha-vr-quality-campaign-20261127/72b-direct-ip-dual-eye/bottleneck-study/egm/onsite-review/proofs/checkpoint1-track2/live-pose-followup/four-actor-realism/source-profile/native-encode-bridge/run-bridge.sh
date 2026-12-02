#!/bin/sh
# run-bridge.sh — single command for the q72b source->encoder bridge (own scope).
# Default (worker-safe, CPU-only, no GPU/Electron run): preflight.
#   sh run-bridge.sh [preflight]
# Coordinator hardware only, two steps:
#   A) GO_GPU=q72b-72b ./q72b_proof --lock-owner q72b-72b   (one synthetic
#      fresh pair stamp->crop->dual-VT; bounded 20 s; proves HW path bytes)
#   B) GO_GPU=<campaign-lock> Q72B_OWNER=<campaign-lock> sh run-bridge.sh hardware [--electron PATH]
#      (real Electron 3584x1792 atlas, 6 warmup pairs + 1 DOM-only control, compose2D
#      required; Q72B_EXTENDED=1 runs the real paced 90Hz proof: warmup excluded,
#      10 s window, bounded drain, p50/p95/callbackHz; Q72B_DEPTH=1 sealed default
#      vs 2 paced candidate — coordinator runs both for the matched comparison)
# Electron resolution: --electron flag > $Q72B_ELECTRON > $Q72S_ELECTRON >
# runtime iosurface-stamp node_modules > repo roots (both worktrees) > PATH.
# No downloads. Never runs headed: offscreen shared-surface only.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_STAMP=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp
RUNTIME_LANE=$(dirname -- "$RUNTIME_STAMP")
LOCK="$RUNTIME_LANE/GO_GPU"
MODE=${1:-preflight}
case "$MODE" in --electron) MODE=preflight ;; hardware|preflight) shift || true ;; *) echo "usage: run-bridge.sh [preflight|hardware] [--electron PATH]" >&2; exit 2 ;; esac
OVERRIDE=""
while [ $# -gt 0 ]; do
  case "$1" in --electron) OVERRIDE=${2:-}; shift 2 ;; *) echo "usage: run-bridge.sh [preflight|hardware] [--electron PATH]" >&2; exit 2 ;; esac
done
ELECTRON_CANDIDATE=${OVERRIDE:-${Q72B_ELECTRON:-${Q72S_ELECTRON:-}}}
if [ -z "$ELECTRON_CANDIDATE" ]; then
  for c in \
    "$RUNTIME_STAMP/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/72b-onsite-benchmark/node_modules/.bin/electron"; do
    if [ -x "$c" ]; then ELECTRON_CANDIDATE=$c; break; fi
  done
fi
if [ -z "$ELECTRON_CANDIDATE" ] && command -v electron >/dev/null 2>&1; then ELECTRON_CANDIDATE=$(command -v electron); fi

echo "== q72b bridge preflight (CPU-only, no GPU) =="
echo "scope: $HERE"
echo "runtime-stamp: $RUNTIME_STAMP"
echo "node: $(node --version 2>&1) clang: $(/Library/Developer/CommandLineTools/usr/bin/clang --version 2>/dev/null | head -1)"
node --check "$HERE/q72b_ward.cjs" && echo "PASS syntax:q72b_ward.cjs"
/bin/sh "$HERE/build.sh" all
[ -f "$HERE/.q72b_bridge.o" ] && echo "PASS compile:bridge-adapter" || { echo "FAIL compile:bridge-adapter"; exit 1; }
[ -f "$HERE/q72b_proof" ] && echo "PASS compile:proof-cli" || { echo "FAIL compile:proof-cli"; exit 1; }
[ -f "$HERE/q72b_bridge.node" ] && echo "PASS compile:q72b_bridge.node" || { echo "FAIL compile:q72b_bridge.node"; exit 1; }
if [ -f "$HERE/.q72s_crop_709.air" ]; then echo "PASS compile:metal-AIR";
elif [ -f "$HERE/.q72b_metal_pending" ]; then echo "PENDING compile:metal-AIR (Metal Toolchain absent per .q72b_metal_err.txt; no download; runtime uses runtime shader compile, offline AIR not required)";
else echo "FAIL compile:metal (no AIR, no pending marker)"; exit 1; fi
"$HERE/q72b_proof" --allow-cpu-proof
node -e "const m=require('$HERE/q72b_bridge.node');if(typeof m.submit!=='function'||typeof m.geometry!=='function')throw new Error('bad exports');if(m.geometry(3584,1792)!==1||m.geometry(1792,1792)!==0)throw new Error('geometry gate mismatch');if(typeof m.setDepth!=='function'||typeof m.depth!=='function')throw new Error('depth API missing');if(m.depth()!==1)throw new Error('default depth must be 1');if(m.setDepth(2)!==2||m.depth()!==2)throw new Error('depth2 apply mismatch');if(m.setDepth(1)!==1)throw new Error('depth1 restore mismatch');let bad=false;try{m.setDepth(3)}catch{bad=true}if(!bad)throw new Error('depth3 must refuse');console.log(JSON.stringify({cpuGeometryOk:true,atlas:[3584,1792],depthApiOk:true}))"
if grep -n -E "readPixels|toDataURL|toBlob|capturePage|getImageData|waitUntilCompleted" "$HERE/q72b_ward.cjs" >/dev/null; then echo "FAIL ward has frame-submit fetch/wait tokens"; exit 1; else echo "PASS ward:no-fetch-no-wait-tokens in frame submit"; fi
if grep -n -E "IOSurfaceLock|CVPixelBufferLock" "$HERE/q72b_bridge.m" "$HERE/q72b_node.m" >/dev/null; then echo "FAIL bridge maps atlas on CPU"; exit 1; else echo "PASS bridge:no-atlas-cpu-map (synthetic fixture lock lives in proof only)"; fi
if grep -n -E "SHA256|CC_SHA|poll\(|usleep|socket\(|NSURLSession|gettimeofday|CFAbsoluteTimeGetCurrent" "$HERE/q72b_bridge.m" "$HERE/q72b_node.m" >/dev/null; then echo "FAIL bridge has hash/poll/network/wall-clock tokens"; exit 1; else echo "PASS bridge:no-hash-no-poll-no-network-no-wall-pts"; fi
nwait=$(grep -c "waitUntilCompleted" "$HERE/q72b_bridge.m" || true)
if [ "$nwait" = "1" ] && grep -n "CONFINED to q72b.crop serial queue only" "$HERE/q72b_bridge.m" >/dev/null; then echo "PASS bridge:confined-crop-wait x1 (private serial queue; never submitter/VT thread)";
else echo "FAIL bridge GPU-wait discipline (count=$nwait)"; exit 1; fi
if grep -n -E "atlas_to_nv12_72s" "$HERE/q72b_bridge.m" >/dev/null && grep -n "srcOrigin" "$HERE/q72s_crop_709.metal" >/dev/null; then echo "PASS bridge:nv12-via-source-facility (atlas_to_nv12_72s L=(0,0) R=(1792,0))"; else echo "FAIL bridge crop facility"; exit 1; fi
if grep -n "Q72B_BITRATE_MBPS 25" "$HERE/q72b_bridge.h" >/dev/null && grep -n "25 ||" "$HERE/q72e_dualvt.m" >/dev/null; then echo "PASS bridge:sealed-25Mbps-floor (12Mbps refused by encoder contract)"; else echo "FAIL bridge bitrate pin"; exit 1; fi
if grep -n "q72b_set_max_inflight" "$HERE/q72b_bridge.h" >/dev/null && grep -n "q72b_exp_left" "$HERE/q72b_bridge.m" >/dev/null && grep -n "pair by pair_id" "$HERE/q72b_bridge.m" >/dev/null; then echo "PASS bridge:depth-book (1 sealed default, 2 candidate; both-eyes gate; pair-by-pair_id)"; else echo "FAIL bridge depth book"; exit 1; fi
if grep -n "q72e_set_max_inflight" "$HERE/q72b_bridge.m" >/dev/null && grep -n "setDepth" "$HERE/q72b_node.m" >/dev/null && grep -n "setDepth" "$HERE/q72b_ward.cjs" >/dev/null; then echo "PASS bridge:depth-propagation (bridge->encoder->ward Q72B_DEPTH)"; else echo "FAIL bridge depth propagation"; exit 1; fi
if grep -n "paced sweep counts only" "$HERE/q72b_ward.cjs" >/dev/null || grep -n "setTimeout(r, 11)" "$HERE/q72b_ward.cjs" >/dev/null; then echo "FAIL ward still has fake timer-admit sweep (must count real submit rc + callbacks)"; exit 1; else echo "PASS ward:no-fake-admit-sweep (real submit rc + bridge callbacks only)"; fi
if grep -n "diagnostic source draw" "$HERE/q72b_ward.cjs" >/dev/null && grep -n "pacedStat" "$HERE/q72b_ward.cjs" >/dev/null; then echo "PASS ward:paced-stat (p50/p95/callbackHz/missed-reason/both-eyes)"; else echo "FAIL ward paced stat"; exit 1; fi
if grep -n "Q72B_PACER" "$HERE/q72b_ward.cjs" >/dev/null && grep -n "latencyDispatchTo" "$HERE/q72b_ward.cjs" >/dev/null && grep -n "missedSlots" "$HERE/q72b_ward.cjs" >/dev/null; then echo "PASS ward:deadline-pacer (interval default + deadline opt-in; dispatch->admit/complete joined by seq; scheduled/timer/draw/offer/callback distinct)"; else echo "FAIL ward deadline pacer"; exit 1; fi
echo "scope-summary: bridge executable; stamp auth (q72s) admits exact 3584x1792 ATLAS only, bounded book depth 1 sealed default / 2 paced candidate (drop-busy offer-next, never queue), private-queue straight crop (markers included, diagnostic), sealed dual HW HEVC 1792x1792/25Mbps/fps90; one monotonic span stampSubmit->gateReady->pixelsReady->vtSubmit->cbL/cbR + bytes + host PTS + pair validity; paired by pair_id never arrival order; warmup excluded from paced window; a single completed fresh pair establishes path, not a 90Hz claim; 16-row production guard is a separate arm"
if [ "$MODE" = "preflight" ]; then
  echo "exact-hardware-A: GO_GPU=q72b-72b $HERE/q72b_proof --lock-owner q72b-72b"
  echo "exact-hardware-B(depth1-interval): GO_GPU=<campaign-lock> Q72B_OWNER=<campaign-lock> Q72S_COMPOSE2D=1 Q72B_DEPTH=1 Q72B_EXTENDED=1 Q72B_PACER=interval sh $HERE/run-bridge.sh hardware [--electron PATH]"
  echo "exact-hardware-B(depth2-interval): GO_GPU=<campaign-lock> Q72B_OWNER=<campaign-lock> Q72S_COMPOSE2D=1 Q72B_DEPTH=2 Q72B_EXTENDED=1 Q72B_PACER=interval sh $HERE/run-bridge.sh hardware [--electron PATH]"
  echo "exact-hardware-C(depth2-deadline): GO_GPU=<campaign-lock> Q72B_OWNER=<campaign-lock> Q72S_COMPOSE2D=1 Q72B_DEPTH=2 Q72B_EXTENDED=1 Q72B_PACER=deadline sh $HERE/run-bridge.sh hardware [--electron PATH]"
  echo "paired-compare: run depth2-interval then depth2-deadline with identical args except Q72B_PACER; same Ward draw, ANGLE-Metal/4x/2048-shadow/1792^2/25Mbps/seeded-order/VT-depth2 voice"
  echo "electron-resolution: ${ELECTRON_CANDIDATE:-NOT-FOUND (coordinator supplies --electron PATH or Q72B_ELECTRON; no download attempted)}"
  exit 0
fi

echo "== q72b bridge hardware (coordinator, time-bounded) =="
OWNER=${Q72B_OWNER:-${Q72S_OWNER:-${Q72_STAMP_OWNER:-}}}
if [ -z "$OWNER" ]; then echo "hardware REFUSED: set Q72B_OWNER (fallback Q72S_OWNER) to the campaign lock owner" >&2; exit 3; fi
if [ ! -f "$LOCK" ]; then echo "hardware REFUSED: inherited lock missing: $LOCK" >&2; exit 3; fi
if [ "$(tr -s '[:space:]' ' ' <"$LOCK" | cut -d' ' -f1)" != "$OWNER" ]; then echo "hardware REFUSED: owner env does not match inherited $LOCK" >&2; exit 3; fi
if [ "${Q72S_COMPOSE2D:-}" != "1" ]; then echo "hardware REFUSED: Q72S_COMPOSE2D=1 required (no-compose path fails the observed-frame gate)" >&2; exit 2; fi
if [ -z "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: no Electron found; pass --electron PATH or set Q72B_ELECTRON (explicit override, no download)" >&2; exit 2; fi
if [ ! -x "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: Electron not executable: $ELECTRON_CANDIDATE" >&2; exit 2; fi
echo "hardware-owner: $OWNER (inherited $LOCK)"
echo "hardware-electron: $ELECTRON_CANDIDATE"
echo "hardware-step-A: single synthetic pair (run separately): GO_GPU=q72b-72b $HERE/q72b_proof --lock-owner q72b-72b"
if command -v gtimeout >/dev/null 2>&1; then exec gtimeout 150s "$ELECTRON_CANDIDATE" "$HERE/q72b_ward.cjs";
elif command -v timeout >/dev/null 2>&1; then exec timeout 150s "$ELECTRON_CANDIDATE" "$HERE/q72b_ward.cjs";
else echo "note: no outer timeout(1) on this host; relying on internal 90 s proof bound"; exec "$ELECTRON_CANDIDATE" "$HERE/q72b_ward.cjs"; fi
