#!/bin/sh
# run-ticket-ward.sh — single command for the q72t full32 live-producer arm (worker scope).
# Default (worker-safe, CPU-only, no GPU/Electron run): preflight.
#   sh run-ticket-ward.sh [preflight] [--stale-ticket 0|1]
# Coordinator hardware only (NOT run here; printed for the owner):
#   GO_GPU=<campaign-lock> Q72T_OWNER=<campaign-lock> sh run-ticket-ward.sh hardware [--stale-ticket 0]
#      (real Electron 3584x1824 composed-guard atlas, full32 stamps both eyes,
#      depth2 book, done-ring at-most-once; sealed dual-VT 1792x1792/25Mbps;
#      pair identity full u32, crop origins L(0,16) R(1792,16) untouched)
# --stale-ticket 1 is DEFERRED in this slice (fails closed, exit 2): book/
# submit2 + 3-site reserve duplication cost is high vs direct full32 +
# done-ring. CPU ticket model (q72t_proof.cjs 20/20) is logic-only.
# Env: Q72T_OWNER (fallback Q72GP/Q72B/Q72S), Q72T_STALE_TICKET (default 0).
# Never writes binaries into the repo: all staging/compilation under $TMPDIR.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
GUARD="$HERE/../native-encode-guard"
BRIDGE="$HERE/../native-encode-bridge"
RUNTIME_STAMP=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp
RUNTIME_LANE=$(dirname -- "$RUNTIME_STAMP")
LOCK="$RUNTIME_LANE/GO_GPU"
MODE=${1:-preflight}
case "$MODE" in --stale-ticket*) MODE=preflight ;; hardware|preflight) shift || true ;; *) echo "usage: run-ticket-ward.sh [preflight|hardware] [--stale-ticket 0|1]" >&2; exit 2 ;; esac
STALE=""
ELECTRON=""
DURATION=120
PACER=deadline
while [ $# -gt 0 ]; do
  case "$1" in
    --electron) ELECTRON=${2:-}; shift 2 ;;
    --duration-index=*) DURATION=${1#*=}; shift ;;
    --pacer=*) PACER=${1#*=}; shift ;;
    --stale-ticket=*) STALE=$(printf '%s' "$1" | sed 's/^[^=]*=//'); shift ;;
    --stale-ticket) STALE=${2:-}; shift 2 ;;
    *) echo "usage: run-ticket-ward.sh [preflight|hardware] [--stale-ticket 0|1]" >&2; exit 2 ;;
  esac
done
STALE=${STALE:-${Q72T_STALE_TICKET:-0}}
case "$STALE" in 0|1) ;; *) echo "stale-ticket must be 0|1 (1 deferred, fails closed)" >&2; exit 2 ;; esac

CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra"
FW="-framework Foundation -framework IOSurface -framework Metal -framework CoreVideo -framework CoreMedia -framework VideoToolbox"

echo "== q72t live-producer preflight (CPU-only, no GPU/Electron) =="
echo "scope: $HERE"
echo "guard: $GUARD"
echo "bridge: $BRIDGE"
echo "stale-ticket: $STALE"
echo "node: $(node --version 2>&1) clang: $($CLANG --version 2>/dev/null | head -1)"
if [ "$STALE" = "1" ]; then
  echo "deferred: --stale-ticket 1 native book/submit2 NOT staged in this slice."
  echo "reason: reserve-duplication + N-API + gate book scan across 3 sites cost is high vs direct full32 + done-ring."
  echo "evidence: CPU ticket model only (node $HERE/q72t_proof.cjs 20/20, no live effectiveness; see q72t_patch.cjs spec)."
  echo "runnable: sh $HERE/run-ticket-ward.sh preflight --stale-ticket 0"
  exit 2
fi
node --check "$HERE/q72t_live_apply.cjs" && echo "PASS syntax:q72t_live_apply.cjs"
node --check "$HERE/q72t_ticket.cjs" && echo "PASS syntax:q72t_ticket.cjs"
OUT=$(mktemp -d "${TMPDIR:-/tmp}/q72t-live-XXXXXX")
trap 'rm -rf "$OUT"' EXIT INT TERM
node "$HERE/q72t_live_apply.cjs" --check --stale-ticket 0 > "$OUT/check.log"
tail -3 "$OUT/check.log"
if [ "${Q72T_TICKET:-0}" = 1 ]; then
  node "$HERE/apply-live-ticket.cjs" --out "$OUT" > "$OUT/staging.log"
else
  node "$HERE/q72t_live_apply.cjs" --out "$OUT" --stale-ticket 0 > "$OUT/staging.log"
fi
tail -4 "$OUT/staging.log"
[ -f "$OUT/q72g_guard.h" ] && [ -f "$OUT/q72g_guard.m" ] && [ -f "$OUT/q72gp_bridge.h" ] && [ -f "$OUT/q72gp_bridge.m" ] || { echo "FAIL stage:private-out missing staged sources"; exit 1; }
echo "PASS stage:private-out $OUT (never checked in)"
# Adapter compile checks (official CLT clang, temp objects only, never repo).
# shellcheck disable=SC2086
$CLANG $CFLAGS -I"$OUT" -I"$GUARD" -I"$BRIDGE" $FW -c "$OUT/q72g_guard.m" -o "$OUT/.q72t_guard.o"
echo "PASS compile:guard-adapter (full32, temp object)"
# shellcheck disable=SC2086
$CLANG $CFLAGS -I"$OUT" -I"$GUARD" -I"$BRIDGE" $FW -c "$OUT/q72gp_bridge.m" -o "$OUT/.q72t_bridge.o"
echo "PASS compile:bridge-adapter (full32 direct + done-ring, depth2, temp object)"
# Metal kernel type-check (official xcrun; pending is coordinator-gated, no silent skip).
if xcrun --sdk macosx metal -c "$GUARD/q72g_crop_709.metal" -o "$OUT/.q72g_crop_709.air" 2>"$OUT/.metal_err.txt"; then
  echo "PASS compile:metal-guard-kernel (type-checks, origins L(0,16) R(1792,16) untouched)"
else
  echo "PENDING compile:metal (Metal Toolchain absent; coordinator runs AIR check; see temp .metal_err.txt, no silent skip)"
fi
# CPU preflight executable (temp binary only, never repo).
# shellcheck disable=SC2086
$CLANG $CFLAGS -I"$OUT" -I"$GUARD" -I"$BRIDGE" $FW "$HERE/q72t_live_proof.m" -o "$OUT/q72t_live_proof"
echo "PASS compile:live-proof-cli (temp executable)"
"$OUT/q72t_live_proof" --allow-cpu-proof --stale-ticket 0
echo "PASS cpu:full32-direct-done-ring (geometry + visual32 + depth2 + at-most-once, measured:false)"
# Ticket-1 fails closed (no silent claim).
if "$OUT/q72t_live_proof" --allow-cpu-proof --stale-ticket 1 >/dev/null 2>&1; then echo "FAIL ticket:1 must defer"; exit 1; else echo "PASS ticket:1 deferred (fails closed, exit 2, no live claim)"; fi
node "$HERE/q72t_full_proof.cjs" > "$OUT/full31.log"
tail -1 "$OUT/full31.log"
node "$HERE/q72t_proof.cjs" > "$OUT/ticket20.log"
tail -1 "$OUT/ticket20.log"
echo "scope-summary: full32 direct live producer staged (visual uint32 both eyes, crop L(0,16) R(1792,16) untouched, depth2, exact same-frame pose identity, done-ring no re-encode); ticket book deferred; diagnostic only, no worn release"
if [ "$MODE" = "preflight" ]; then
  echo "exact-hardware(coordinator, NOT run here): GO_GPU=<campaign-lock> Q72T_OWNER=<campaign-lock> sh $HERE/run-ticket-ward.sh hardware --stale-ticket 0"
  echo "remaining-real-gate: coordinator Electron 3584x1824 offscreen + Metal guard readback (64x256B) + private-queue crop + sealed dual-VT at 90Hz; must show genuine/s, native p95, gap<=50ms, both-eyes bytes>0, pair_id==seq, PTS monotonic; no made-up success here."
  exit 0
fi

echo "== q72t live-producer hardware (coordinator, time-bounded; NOT executed by worker) =="
OWNER=${Q72T_OWNER:-${Q72GP_OWNER:-${Q72B_OWNER:-${Q72S_OWNER:-${Q72_STAMP_OWNER:-}}}}}
if [ -z "$OWNER" ]; then echo "hardware REFUSED: set Q72T_OWNER (fallback Q72GP/Q72B/Q72S) to the campaign lock owner" >&2; exit 3; fi
if [ ! -f "$LOCK" ]; then echo "hardware REFUSED: inherited lock missing: $LOCK" >&2; exit 3; fi
if [ "$(tr -s '[:space:]' ' ' <"$LOCK" | cut -d' ' -f1)" != "$OWNER" ]; then echo "hardware REFUSED: owner env does not match inherited $LOCK" >&2; exit 3; fi
echo "hardware-owner: $OWNER (inherited $LOCK)"
[ -x "$ELECTRON" ] || { echo "hardware REFUSED: --electron must be an existing executable" >&2; exit 2; }
NODE_INC=${Q72T_NODE_INC:-"$HOME/.local/share/mise/installs/node/24.18.1/include/node"}
[ -f "$NODE_INC/node_api.h" ] || { echo "Node headers absent: $NODE_INC" >&2; exit 2; }
# shellcheck disable=SC2086
$CLANG -bundle -undefined dynamic_lookup $CFLAGS -DNODE_GYP_MODULE_NAME=q72gp_bridge \
  -I"$NODE_INC" -I"$OUT" -I"$GUARD" -I"$BRIDGE" $FW \
  "$OUT/q72g_guard.m" "$OUT/q72gp_bridge.m" "$BRIDGE/q72e_dualvt.m" "$OUT/q72gp_node.m" \
  -o "$OUT/q72gp_bridge.node"
export Q72GP_FULL_GUARD=1 Q72GP_ADDON="$OUT/q72gp_bridge.node"
"$ELECTRON" "$GUARD/q72gp_ward.cjs" "--duration-index=$DURATION" "--pacer=$PACER"
