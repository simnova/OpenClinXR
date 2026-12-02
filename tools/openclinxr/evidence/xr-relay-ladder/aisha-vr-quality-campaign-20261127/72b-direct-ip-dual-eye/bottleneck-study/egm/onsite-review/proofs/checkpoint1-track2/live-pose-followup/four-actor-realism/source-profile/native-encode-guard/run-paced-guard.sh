#!/bin/sh
# run-paced-guard.sh — single command for the q72gp guard paced depth2 arm (own scope).
# Default (worker-safe, CPU-only, no GPU/Electron run): preflight.
#   sh run-paced-guard.sh [preflight]
# Coordinator hardware only:
#   GO_GPU=<campaign-lock> Q72GP_OWNER=<campaign-lock> sh run-paced-guard.sh hardware [--electron PATH] [--duration-index=120] [--pacer=interval|deadline]
#      (real Electron 3584x1824 composed-guard atlas, 6 warmup pairs + 1
#      DOM-only control + 120 s paced depth2 window + bounded drain; Ward canvas
#      stays 3584x1792 natural, composed 2D draws at y=16 1:1, stamps on the
#      same canvas in guard rows; paced-guard adapter gates top-guard y=8,
#      crops Metal origins L(0,16) R(1792,16) into NV12, feeds the sealed
#      sibling dual-VT encoder 1792x1792/25Mbps; pair identity is full u32,
#      marker low12 only, masked-collision refused while live)
# Env overrides: Q72GP_DURATION_S (default 120), Q72GP_PACER (default interval),
# Q72GP_SEQ_BASE (default 5000), Q72GP_DRAIN_MS (default 8000).
# Electron resolution: --electron flag > $Q72GP_ELECTRON > $Q72B_ELECTRON >
# $Q72S_ELECTRON > runtime iosurface-stamp node_modules > repo roots (both
# worktrees) > PATH. No downloads. Never runs headed: offscreen shared-surface
# only. Diagnostic producer-qualification only; no worn release claim.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_STAMP=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp
RUNTIME_LANE=$(dirname -- "$RUNTIME_STAMP")
LOCK="$RUNTIME_LANE/GO_GPU"
MODE=${1:-preflight}
case "$MODE" in --electron|--duration-index*|--duration*|--pacer*) MODE=preflight ;; hardware|preflight) shift || true ;; *) echo "usage: run-paced-guard.sh [preflight|hardware] [--electron PATH] [--duration-index=N] [--pacer=interval|deadline]" >&2; exit 2 ;; esac
OVERRIDE=""
DUR=""
PACER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --electron) OVERRIDE=${2:-}; shift 2 ;;
    --duration-index=*|--duration-s=*|--duration=*) DUR=$(printf '%s' "$1" | sed 's/^[^=]*=//'); shift ;;
    --pacer=*) PACER=$(printf '%s' "$1" | sed 's/^[^=]*=//'); shift ;;
    *) echo "usage: run-paced-guard.sh [preflight|hardware] [--electron PATH] [--duration-index=N] [--pacer=interval|deadline]" >&2; exit 2 ;;
  esac
done
DUR=${DUR:-${Q72GP_DURATION_S:-120}}
PACER=${PACER:-${Q72GP_PACER:-interval}}
case "$PACER" in interval|deadline) ;; *) echo "pacer must be interval or deadline" >&2; exit 2 ;; esac
ELECTRON_CANDIDATE=${OVERRIDE:-${Q72GP_ELECTRON:-${Q72B_ELECTRON:-${Q72S_ELECTRON:-}}}}
if [ -z "$ELECTRON_CANDIDATE" ]; then
  for c in \
    "$RUNTIME_STAMP/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/node_modules/.bin/electron" \
    "/Users/patrick/.codex/worktrees/72b-onsite-benchmark/node_modules/.bin/electron"; do
    if [ -x "$c" ]; then ELECTRON_CANDIDATE=$c; break; fi
  done
fi
if [ -z "$ELECTRON_CANDIDATE" ] && command -v electron >/dev/null 2>&1; then ELECTRON_CANDIDATE=$(command -v electron); fi

echo "== q72gp paced-guard preflight (CPU-only, no GPU) =="
echo "scope: $HERE"
echo "runtime-stamp: $RUNTIME_STAMP"
echo "node: $(node --version 2>&1) clang: $(/Library/Developer/CommandLineTools/usr/bin/clang --version 2>/dev/null | head -1)"
node --check "$HERE/q72gp_apply.cjs" && echo "PASS syntax:q72gp_apply.cjs"
node --check "$HERE/q72gp_ward.cjs" && echo "PASS syntax:q72gp_ward.cjs"
node "$HERE/q72gp_apply.cjs" --check | tail -3
/bin/sh "$HERE/build.sh" paced
OUT=$(cat "$HERE/.q72gp_out")
[ -f "$OUT/.q72gp_bridge.o" ] && echo "PASS compile:paced-adapter (private out)" || { echo "FAIL compile:paced-adapter"; exit 1; }
[ -f "$HERE/q72gp_proof" ] && echo "PASS compile:paced-proof-cli" || { echo "FAIL compile:paced-proof-cli"; exit 1; }
[ -f "$HERE/q72gp_bridge.node" ] && echo "PASS compile:q72gp_bridge.node" || { echo "FAIL compile:q72gp_bridge.node"; exit 1; }
"$HERE/q72gp_proof" --allow-cpu-proof
node -e "const m=require('$HERE/q72gp_bridge.node');if(typeof m.submit!=='function'||typeof m.geometry!=='function'||typeof m.setDepth!=='function'||typeof m.depth!=='function')throw new Error('bad exports');if(m.geometry(3584,1824)!==1||m.geometry(3584,1792)!==0||m.geometry(1792,1792)!==0)throw new Error('geometry gate mismatch');if(m.depth()!==1)throw new Error('default depth must be 1');if(m.setDepth(2)!==2||m.depth()!==2)throw new Error('depth2 apply mismatch');if(m.setDepth(1)!==1)throw new Error('depth1 restore mismatch');let bad=false;try{m.setDepth(3)}catch{bad=true}if(!bad)throw new Error('depth3 must refuse');console.log(JSON.stringify({cpuGeometryOk:true,composed:[3584,1824],straightRejected:true,depthApiOk:true,wrapGuard:'applier-verified'}))"
echo "scope-summary: paced-guard arm executable; q72b depth2 book unchanged except guard geometry (3584x1824, eyes y=16), marker probe (top-guard y=8, same X), crop origins L(0,16) R(1792,16) 1792x1792 NV12; full-u32 pair identity, low12 marker, masked-collision refuse while live; screen genuine>=88/s, native p95<=12ms, gap<=50ms; diagnostic only, no worn release"
if [ "$MODE" = "preflight" ]; then
  echo "exact-hardware(depth2-interval): GO_GPU=<campaign-lock> Q72GP_OWNER=<campaign-lock> sh $HERE/run-paced-guard.sh hardware --duration-index=120 --pacer=interval [--electron PATH]"
  echo "exact-hardware(depth2-deadline): GO_GPU=<campaign-lock> Q72GP_OWNER=<campaign-lock> sh $HERE/run-paced-guard.sh hardware --duration-index=120 --pacer=deadline [--electron PATH]"
  echo "electron-resolution: ${ELECTRON_CANDIDATE:-NOT-FOUND (coordinator supplies --electron PATH or Q72GP_ELECTRON; no download attempted)}"
  exit 0
fi

echo "== q72gp paced-guard hardware (coordinator, time-bounded) =="
OWNER=${Q72GP_OWNER:-${Q72B_OWNER:-${Q72S_OWNER:-${Q72_STAMP_OWNER:-}}}}
if [ -z "$OWNER" ]; then echo "hardware REFUSED: set Q72GP_OWNER (fallback Q72B/Q72S) to the campaign lock owner" >&2; exit 3; fi
if [ ! -f "$LOCK" ]; then echo "hardware REFUSED: inherited lock missing: $LOCK" >&2; exit 3; fi
if [ "$(tr -s '[:space:]' ' ' <"$LOCK" | cut -d' ' -f1)" != "$OWNER" ]; then echo "hardware REFUSED: owner env does not match inherited $LOCK" >&2; exit 3; fi
if [ -z "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: no Electron found; pass --electron PATH or set Q72GP_ELECTRON (explicit override, no download)" >&2; exit 2; fi
if [ ! -x "$ELECTRON_CANDIDATE" ]; then echo "hardware REFUSED: Electron not executable: $ELECTRON_CANDIDATE" >&2; exit 2; fi
echo "hardware-owner: $OWNER (inherited $LOCK)"
echo "hardware-electron: $ELECTRON_CANDIDATE"
echo "hardware-duration-s: $DUR pacer: $PACER"
RUNT=$(date -u +%Y%m%dT%H%M%SZ)
RUNDIR="$HERE/runs/pace-guard-${RUNT}"
mkdir -p "$RUNDIR"
BUDGET=$((DUR + 150))
if command -v gtimeout >/dev/null 2>&1; then exec gtimeout "${BUDGET}s" "$ELECTRON_CANDIDATE" "$HERE/q72gp_ward.cjs" --duration-index="$DUR" --pacer="$PACER" | tee "$RUNDIR/result.json";
elif command -v timeout >/dev/null 2>&1; then exec timeout "${BUDGET}s" "$ELECTRON_CANDIDATE" "$HERE/q72gp_ward.cjs" --duration-index="$DUR" --pacer="$PACER" | tee "$RUNDIR/result.json";
else echo "note: no outer timeout(1) on this host; relying on internal bound"; exec "$ELECTRON_CANDIDATE" "$HERE/q72gp_ward.cjs" --duration-index="$DUR" --pacer="$PACER" | tee "$RUNDIR/result.json"; fi
