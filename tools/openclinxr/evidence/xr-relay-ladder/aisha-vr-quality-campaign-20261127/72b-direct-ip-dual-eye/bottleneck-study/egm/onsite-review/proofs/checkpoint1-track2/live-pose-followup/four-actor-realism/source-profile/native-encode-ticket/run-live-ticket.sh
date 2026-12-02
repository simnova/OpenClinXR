#!/bin/sh
# run-live-ticket.sh — exact compile/run wrapper for the full32 K=2 ticket slice.
# Worker scope: CPU-only, no browser/GPU/ADB/services. Never writes into the repo.
#   sh run-live-ticket.sh preflight
# Coordinator hardware (NOT run here, printed only):
#   GO_GPU=<lock> Q72T_TICKET=1 sh run-live-ticket.sh hardware --electron <path>
set -eu
HERE=$(CDPATH=; cd -- "$(dirname -- "$0")" && pwd)
GUARD="$HERE/../native-encode-guard"
BRIDGE="$HERE/../native-encode-bridge"
MODE=${1:-preflight}
case "$MODE" in preflight|hardware) shift || true ;; *) echo "usage: run-live-ticket.sh [preflight|hardware]" >&2; exit 2 ;; esac

CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra"
FW="-framework Foundation -framework IOSurface -framework Metal -framework CoreVideo -framework CoreMedia -framework VideoToolbox"

echo "== live-ticket K2 preflight (CPU-only, no GPU/Electron) =="
echo "scope: $HERE"
echo "node: $(node --version 2>&1) clang: $($CLANG --version 2>/dev/null | head -1)"
node --check "$HERE/apply-live-ticket.cjs" && echo "PASS syntax:apply-live-ticket.cjs"
node --check "$HERE/live-ticket-cpu.cjs" && echo "PASS syntax:live-ticket-cpu.cjs"
node "$HERE/apply-live-ticket.cjs" --check | tail -4
OUT=$(mktemp -d "${TMPDIR:-/tmp}/q72t-ticket-live-XXXXXX")
trap 'rm -rf "$OUT"' EXIT INT TERM
node "$HERE/apply-live-ticket.cjs" --out "$OUT" | tail -3
[ -f "$OUT/q72gp_bridge.h" ] && [ -f "$OUT/q72gp_bridge.m" ] || { echo "FAIL stage:private-out missing staged sources"; exit 1; }
echo "PASS stage:private-out $OUT (never checked in)"
# Actual native object compile (temp objects only, never repo).
# shellcheck disable=SC2086
$CLANG $CFLAGS -I"$OUT" -I"$GUARD" -I"$BRIDGE" $FW -c "$OUT/q72g_guard.m" -o "$OUT/.q72t_guard.o"
echo "PASS compile:guard-object (full32, temp object)"
# shellcheck disable=SC2086
$CLANG $CFLAGS -I"$OUT" -I"$GUARD" -I"$BRIDGE" $FW -c "$OUT/q72gp_bridge.m" -o "$OUT/.q72t_bridge_ticket.o"
echo "PASS compile:bridge-ticket-object (full32 direct + opt-in K2, temp object)"
ls -l "$OUT"/.q72t_*.o
# CPU scenario validation with trace (mirrors witnessed 27-event lag + 2076 tail).
node "$HERE/live-ticket-cpu.cjs" | tee "$OUT/cpu-trace.txt" | tail -5
echo "--- scenario stats (CPU model, no live claim) ---"
node -e '
const T=require(process.argv[1]);
const b=T.makeBridge(2); b.ticket=1;
let seq=5000; const issued=new Set(); let rekey=0,acc=0,stale=0;
const t0=process.hrtime.bigint();
for(let e=0;e<27;e++){const k1=++seq,k2=++seq;issued.add(k1);issued.add(k2);
T.reserve(b,k2,"surfA",k2);
const ra=T.gateTicketed(b,k2,T.expL(k1),T.expR(k1));
if(ra.encodeSeq===k1)rekey++;
const rc=T.reserve(b,k2,"surfB",k2+0.5);
if(rc.rc===0){const rb=T.gateTicketed(b,k2,T.expL(k2),T.expR(k2)); if(rb.encodeSeq===k2)acc++; else stale++;}}
for(let k=0;k<2076;k++){const s=++seq;issued.add(s);T.reserve(b,s,"s"+s,s);
const r=T.gateTicketed(b,s,T.expL(s),T.expR(s)); if(r.encodeSeq===s)acc++; else stale++;}
const t1=process.hrtime.bigint();
const ms=Number(t1-t0)/1e6;
console.log(JSON.stringify({events:27,rekey,bTailAccepted:acc,stale,widened:0,lastAccepted:b.lastAccepted,cpuMs:Number(ms.toFixed(2)),trace:"cpu model only; hardware gate remains"}));
' "$HERE/live-ticket-cpu.cjs" | tee -a "$OUT/cpu-trace.txt"
echo "exact-hardware(coordinator, NOT run here): GO_GPU=<campaign-lock> Q72T_TICKET=1 sh $HERE/run-live-ticket.sh hardware"
echo "remaining-real-gate: coordinator Electron 3584x1824 + Metal guard readback (64x256B) + private-queue crop + sealed dual-VT at 90Hz with ticket=1 after warm-up; must show genuine/s, native p95, gap<=50ms, both-eyes bytes>0, pair_id==corrected seq, claim release, PTS monotonic; no worn release"
[ "$MODE" = "preflight" ] && exit 0
echo "== hardware (coordinator only; worker refuses without lock) =="
exit 3
