#!/bin/sh
# run-hevc.sh — guard-crop -> persistent native HEVC proof (own scope).
# Default (worker-safe, CPU-only, no GPU/Electron run): preflight.
#   sh run-hevc.sh [preflight]
# Coordinator hardware only:
#   GO_GPU=<campaign-lock> Q72G_OWNER=<campaign-lock> sh run-hevc.sh hardware [--electron PATH]
#      (real Electron 3584x1824 composed-guard atlas, 6 exact stim seqs + 1
#      DOM-only control; Ward canvas stays 3584x1792 natural, composed 2D draws
#      at y=16 1:1, stamps on the same canvas in guard rows; hevc adapter gates
#      top-guard y=8, crops Metal origins L(0,16) R(1792,16) into NV12, feeds
#      the sealed sibling dual-VT encoder 1792x1792/25Mbps; every accepted row
#      must carry a fresh coded pair (pair_id==seq, monotonic PTS, nonzero
#      bytes both eyes) so this never redoes the guard-only proof alone)
# Electron resolution: --electron flag > $Q72G_ELECTRON > $Q72B_ELECTRON >
# $Q72S_ELECTRON > runtime iosurface-stamp node_modules > repo roots (both
# worktrees) > PATH. No downloads. Never runs headed: offscreen shared-surface
# only. No diagnostic-stamp frame is eligible for actual view.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_STAMP=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp
RUNTIME_LANE=$(dirname -- "$RUNTIME_STAMP")
LOCK="$RUNTIME_LANE/GO_GPU"
MODE=${1:-preflight}
case "$MODE" in --electron) MODE=preflight ;; hardware|preflight) shift || true ;; *) echo "usage: run-hevc.sh [preflight|hardware] [--electron PATH]" >&2; exit 2 ;; esac
OVERRIDE=""
while [ $# -gt 0 ]; do
  case "$1" in --electron) OVERRIDE=${2:-}; shift 2 ;; *) echo "usage: run-hevc.sh [preflight|hardware] [--electron PATH]" >&2; exit 2 ;; esac
done
ELECTRON_CANDIDATE=${OVERRIDE:-${Q72G_ELECTRON:-${Q72B_ELECTRON:-${Q72S_ELECTRON:-}}}}
if [ -z "$ELECTRON_CANDIDATE" ]; then
  for c in \
    "$RUNTIME_STAMP/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/72b-onsite-benchmark/node_modules/.bin/electron"; do
    if [ -x "$c" ]; then ELECTRON_CANDIDATE=$c; break; fi
  done
fi
if [ -z "$ELECTRON_CANDIDATE" ] && command -v electron >/dev/null 2>&1; then ELECTRON_CANDIDATE=$(command -v electron); fi

echo "== q72g hevc preflight (CPU-only, no GPU) =="
echo "scope: $HERE"
echo "runtime-stamp: $RUNTIME_STAMP"
echo "node: $(node --version 2>&1) clang: $(/Library/Developer/CommandLineTools/usr/bin/clang --version 2>/dev/null | head -1)"
node --check "$HERE/check.mjs" && echo "PASS syntax:check.mjs"
node --check "$HERE/q72g_ward.cjs" && echo "PASS syntax:q72g_ward.cjs"
node --check "$HERE/q72g_hevc_ward.cjs" && echo "PASS syntax:q72g_hevc_ward.cjs"
/bin/sh "$HERE/build.sh" all
[ -f "$HERE/.q72g_guard.o" ] && echo "PASS compile:guard-adapter" || { echo "FAIL compile:guard-adapter"; exit 1; }
[ -f "$HERE/q72g_proof" ] && echo "PASS compile:proof-cli" || { echo "FAIL compile:proof-cli"; exit 1; }
[ -f "$HERE/q72g_guard.node" ] && echo "PASS compile:q72g_guard.node" || { echo "FAIL compile:q72g_guard.node"; exit 1; }
[ -f "$HERE/.q72g_hevc.o" ] && echo "PASS compile:hevc-adapter" || { echo "FAIL compile:hevc-adapter"; exit 1; }
[ -f "$HERE/q72g_hevc_proof" ] && echo "PASS compile:hevc-proof-cli" || { echo "FAIL compile:hevc-proof-cli"; exit 1; }
[ -f "$HERE/q72g_hevc.node" ] && echo "PASS compile:q72g_hevc.node" || { echo "FAIL compile:q72g_hevc.node"; exit 1; }
if [ -f "$HERE/.q72g_crop_709.air" ]; then echo "PASS compile:metal-AIR";
elif [ -f "$HERE/.q72g_metal_pending" ]; then echo "PENDING compile:metal-AIR (Metal Toolchain absent per .q72g_metal_err.txt; no download; runtime uses runtime shader compile, offline AIR not required)";
else echo "FAIL compile:metal (no AIR, no pending marker)"; exit 1; fi
"$HERE/q72g_proof" --allow-cpu-proof
"$HERE/q72g_hevc_proof" --allow-cpu-proof
node -e "const m=require('$HERE/q72g_hevc.node');if(typeof m.submit!=='function'||typeof m.geometry!=='function')throw new Error('bad exports');if(m.geometry(3584,1824)!==1||m.geometry(3584,1792)!==0||m.geometry(1792,1792)!==0)throw new Error('geometry gate mismatch');console.log(JSON.stringify({cpuGeometryOk:true,composed:[3584,1824],straightRejected:true,hevcAdapter:true}))"
node "$HERE/check.mjs"
echo "scope-summary: hevc adapter executable; Ward 3584x1792 natural untouched, composed 3584x1824 (eye at y=16 1:1, stamps top 4..11 / bottom 1812..1819 same-canvas same-task), guard gate + private-queue guard crop origins L(0,16) R(1792,16) 1792x1792 into NV12 + sealed sibling dual VT 25Mbps (independent streams, pair-keyed callbacks); predeclared optical gate for cropped pixels (same-frame pair_id==seq both eyes + monotonic PTS + nonzero bytes both eyes at same pose; stale DOM NEG_SEQ never authenticates); exact eye-pixel parity REMAINS UNMEASURED on CPU-only proof; no diagnostic stamp eligible for actual view"
if [ "$MODE" = "preflight" ]; then
  echo "exact-hardware: GO_GPU=<campaign-lock> Q72G_OWNER=<campaign-lock> sh $HERE/run-hevc.sh hardware [--electron PATH]"
  echo "electron-resolution: ${ELECTRON_CANDIDATE:-NOT-FOUND (coordinator supplies --electron PATH or Q72G_ELECTRON; no download attempted)}"
  exit 0
fi

echo "== q72g hevc hardware (coordinator, time-bounded) =="
OWNER=${Q72G_OWNER:-${Q72B_OWNER:-${Q72S_OWNER:-${Q72_STAMP_OWNER:-}}}}
if [ -z "$OWNER" ]; then echo "hardware REFUSED: set Q72G_OWNER (fallback Q72B/Q72S) to the campaign lock owner" >&2; exit 3; fi
if [ ! -f "$LOCK" ]; then echo "hardware REFUSED: inherited lock missing: $LOCK" >&2; exit 3; fi
if [ "$(tr -s '[:space:]' ' ' <"$LOCK" | cut -d' ' -f1)" != "$OWNER" ]; then echo "hardware REFUSED: owner env does not match inherited $LOCK" >&2; exit 3; fi
if [ -z "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: no Electron found; pass --electron PATH or set Q72G_ELECTRON (explicit override, no download)" >&2; exit 2; fi
if [ ! -x "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: Electron not executable: $ELECTRON_CANDIDATE" >&2; exit 2; fi
echo "hardware-owner: $OWNER (inherited $LOCK)"
echo "hardware-electron: $ELECTRON_CANDIDATE"
if command -v gtimeout >/dev/null 2>&1; then exec gtimeout 120s "$ELECTRON_CANDIDATE" "$HERE/q72g_hevc_ward.cjs";
elif command -v timeout >/dev/null 2>&1; then exec timeout 120s "$ELECTRON_CANDIDATE" "$HERE/q72g_hevc_ward.cjs";
else echo "note: no outer timeout(1) on this host; relying on internal 60 s guard bound"; exec "$ELECTRON_CANDIDATE" "$HERE/q72g_hevc_ward.cjs"; fi
