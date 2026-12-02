#!/bin/sh
# run-optics.sh — optics EXAK proof (own scope).
# Default (worker-safe, CPU-only, no GPU/Electron run): preflight.
#   sh run-optics.sh [preflight]
# Coordinator hardware only:
#   GO_GPU=<campaign-lock> Q72O_OWNER=<campaign-lock> sh run-optics.sh hardware [--electron PATH]
#      (real Electron 3584x1824 composed-guard atlas, 3 warm draws + 1 armed
#      EXAK key pair + 1 DOM-only control; Ward canvas stays 3584x1792
#      natural, composed 2D draws at y=16 1:1, stamps on the same canvas in
#      guard rows; optics adapter gates top-guard y=8, crops Metal origins
#      L(0,16) R(1792,16) into NV12, feeds the sealed sibling dual-VT encoder
#      1792x1792/25Mbps; the armed EXAK pair is IDR on both eyes via
#      requestKey and persists per-eye Annex-B .h265 with parameter sets;
#      the EXAK source eyes are read back from the exact same seq/pose
#      composite before the submit of that same held surface; exported
#      artifacts carry identity only, no raw metadata tokens)
# Electron resolution: --electron flag > $Q72O_ELECTRON > $Q72G_ELECTRON >
# $Q72B_ELECTRON > $Q72S_ELECTRON > runtime iosurface-stamp node_modules >
# repo roots (both worktrees) > PATH. No downloads. Never headed: offscreen
# shared-surface only. No diagnostic-stamp frame is eligible for actual view.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_STAMP=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp
RUNTIME_LANE=$(dirname -- "$RUNTIME_STAMP")
LOCK="$RUNTIME_LANE/GO_GPU"
MODE=${1:-preflight}
case "$MODE" in --electron) MODE=preflight ;; hardware|preflight) shift || true ;; *) echo "usage: run-optics.sh [preflight|hardware] [--electron PATH]" >&2; exit 2 ;; esac
OVERRIDE=""
while [ $# -gt 0 ]; do
  case "$1" in --electron) OVERRIDE=${2:-}; shift 2 ;; *) echo "usage: run-optics.sh [preflight|hardware] [--electron PATH]" >&2; exit 2 ;; esac
done
ELECTRON_CANDIDATE=${OVERRIDE:-${Q72O_ELECTRON:-${Q72G_ELECTRON:-${Q72B_ELECTRON:-${Q72S_ELECTRON:-}}}}}
if [ -z "$ELECTRON_CANDIDATE" ]; then
  for c in \
    "$RUNTIME_STAMP/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/72b-onsite-benchmark/node_modules/.bin/electron"; do
    if [ -x "$c" ]; then ELECTRON_CANDIDATE=$c; break; fi
  done
fi
if [ -z "$ELECTRON_CANDIDATE" ] && command -v electron >/dev/null 2>&1; then ELECTRON_CANDIDATE=$(command -v electron); fi

echo "== q72o optics preflight (CPU-only, no GPU) =="
echo "scope: $HERE"
echo "runtime-stamp: $RUNTIME_STAMP"
echo "node: $(node --version 2>&1) clang: $(/Library/Developer/CommandLineTools/usr/bin/clang --version 2>/dev/null | head -1)"
node --check "$HERE/check.mjs" && echo "PASS syntax:check.mjs"
node --check "$HERE/q72o_optics_ward.cjs" && echo "PASS syntax:q72o_optics_ward.cjs"
/bin/sh "$HERE/build.sh" all
[ -f "$HERE/.q72o_hevc.o" ] && echo "PASS compile:optics-adapter" || { echo "FAIL compile:optics-adapter"; exit 1; }
[ -f "$HERE/q72o_proof" ] && echo "PASS compile:proof-cli" || { echo "FAIL compile:proof-cli"; exit 1; }
[ -f "$HERE/q72o_optics.node" ] && echo "PASS compile:q72o_optics.node" || { echo "FAIL compile:q72o_optics.node"; exit 1; }
if [ -f "$HERE/.q72o_crop_709.air" ]; then echo "PASS compile:metal-AIR";
elif [ -f "$HERE/.q72o_metal_pending" ]; then echo "PENDING compile:metal-AIR (Metal Toolchain absent per .q72o_metal_err.txt; no download; runtime uses runtime shader compile, offline AIR not required)";
else echo "FAIL compile:metal (no AIR, no pending marker)"; exit 1; fi
"$HERE/q72o_proof" --allow-cpu-proof
node -e "const m=require('$HERE/q72o_optics.node');if(typeof m.submit!=='function'||typeof m.geometry!=='function'||typeof m.armExak!=='function'||typeof m.requestKey!=='function')throw new Error('bad exports');if(m.geometry(3584,1824)!==1||m.geometry(3584,1792)!==0||m.geometry(1792,1792)!==0)throw new Error('geometry gate mismatch');console.log(JSON.stringify({cpuGeometryOk:true,composed:[3584,1824],straightRejected:true,opticsAdapter:true}))"
python3 "$HERE/q72o_compare.py" --self-test
node "$HERE/check.mjs"
echo "scope-summary: optics adapter executable; Ward 3584x1792 natural untouched, composed 3584x1824 (eye at y=16 1:1, stamps top 4..11 / bottom 1812..1819 same-canvas same-task), guard gate + private-queue guard crop origins L(0,16) R(1792,16) 1792x1792 into NV12 + sealed sibling dual VT 25Mbps (independent streams, pair-keyed callbacks); one armed EXAK key pair after warm draws only (IDR both eyes via requestKey, per-eye Annex-B .h265 with parameter sets, high-water caps 64KiB/8MiB/16MiB); EXAK source eyes read back from the exact same seq/pose composite (x0,y16, paced, pre-submit, no new render); identity-only artifacts (no raw metadata tokens); exact eye-pixel parity vs the source crop REMAINS UNMEASURED until the coordinator HW run + decode-compare; no diagnostic stamp eligible for actual view"
if [ "$MODE" = "preflight" ]; then
  echo "exact-hardware: GO_GPU=<campaign-lock> Q72O_OWNER=<campaign-lock> sh $HERE/run-optics.sh hardware [--electron PATH]"
  echo "electron-resolution: ${ELECTRON_CANDIDATE:-NOT-FOUND (coordinator supplies --electron PATH or Q72O_ELECTRON; no download attempted)}"
  echo "post-hardware: sh $HERE/decode-compare.sh [run-dir]"
  exit 0
fi

echo "== q72o optics hardware (coordinator, time-bounded) =="
OWNER=${Q72O_OWNER:-${Q72G_OWNER:-${Q72B_OWNER:-${Q72S_OWNER:-${Q72_STAMP_OWNER:-}}}}}
if [ -z "$OWNER" ]; then echo "hardware REFUSED: set Q72O_OWNER (fallback Q72G/Q72B/Q72S) to the campaign lock owner" >&2; exit 3; fi
if [ ! -f "$LOCK" ]; then echo "hardware REFUSED: inherited lock missing: $LOCK" >&2; exit 3; fi
if [ "$(tr -s '[:space:]' ' ' <"$LOCK" | cut -d' ' -f1)" != "$OWNER" ]; then echo "hardware REFUSED: owner env does not match inherited $LOCK" >&2; exit 3; fi
if [ -z "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: no Electron found; pass --electron PATH or set Q72O_ELECTRON (explicit override, no download)" >&2; exit 2; fi
if [ ! -x "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: Electron not executable: $ELECTRON_CANDIDATE" >&2; exit 2; fi
echo "hardware-owner: $OWNER (inherited $LOCK)"
echo "hardware-electron: $ELECTRON_CANDIDATE"
if command -v gtimeout >/dev/null 2>&1; then exec gtimeout 180s "$ELECTRON_CANDIDATE" "$HERE/q72o_optics_ward.cjs";
elif command -v timeout >/dev/null 2>&1; then exec timeout 180s "$ELECTRON_CANDIDATE" "$HERE/q72o_optics_ward.cjs";
else echo "note: no outer timeout(1) on this host; relying on internal 120 s guard bound"; exec "$ELECTRON_CANDIDATE" "$HERE/q72o_optics_ward.cjs"; fi
