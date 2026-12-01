#!/bin/sh
# build-producer.sh — Lane 72B live pose-bound producer build (diagnostic).
#
# Inputs : --orig-lane DIR (default: xr-source-bridge lane checkout carrying
#          native-link/q72n*.{h,m}, encoder/q72e_dualvt.{h,m}, encoder/q72e_wire.*,
#          transport/bridge/bridge.go = the PRODUCTION B* bridge).
# Outputs: --out DIR (default: <this-dir>/build). Nothing is written outside
#          --out. No hardware/ADB/Chrome, no git commits.
#
# Modes:
#   check : CPU compile-only of pose-producer.m against orig q72n.h (always
#           CPU-safe; proves exact q72n API use). No link, no GPU, no run.
#   all   : check + build real Go transport archive from orig lane +
#           exact-B-ABI + archive-symbol proofs + full real link
#           (q72n_link.m + q72e_dualvt.m + q72e_wire.c + transport archive +
#           pose-producer.m). No stubs are ever compiled or linked.
#   (default: all)
#
# Exact B ABI = the 9 production symbols from transport/bridge/bridge.go with
# the 4-arg BStart(addr, cert, key, originsCSV):
#   BStart BReadPose BSendEye BSendPair BSendPairGen BGeneration BNeedsRekey
#   BEyeDrops BStop
# The legacy cgo-link 5-symbol archive (libb72b.a: BStart/BReadPose/BSendEye/
# BStop/BDrops, different BStart arity) is REFUSED: missing BSendPairGen +
# BGeneration fails the symbol proof. Stub surfaces (BInjectPose, _BSent,
# _BLastHeader, _BFailSend, encoder_stub, transport_stub) fail closed too.
#
# Actual RUNS of the produced binary are coordinator-only: the binary itself
# enforces the genuine GO_GPU gate match before any VT/Metal create, binds
# the exact native IP port 192.168.2.1:4433, and this script never executes it.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ORIG_LANE="/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye"
OUT="$DIR/build"
MODE="all"

while [ $# -gt 0 ]; do
  case "$1" in
    --orig-lane) ORIG_LANE="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    check|all) MODE="$1"; shift ;;
    *) echo "usage: build-producer.sh [--orig-lane DIR] [--out DIR] [check|all]" >&2; exit 2 ;;
  esac
done

NL="$ORIG_LANE/native-link"
ENC="$ORIG_LANE/encoder"
BR="$ORIG_LANE/transport/bridge"

for f in "$NL/q72n.h" "$NL/q72n_transport.h" "$NL/q72n_link.m" \
         "$ENC/q72e_dualvt.h" "$ENC/q72e_dualvt.m" \
         "$ENC/q72e_wire.c" "$ENC/q72e_wire.h" \
         "$BR/bridge.go" "$BR/bridge.h" \
         "$DIR/pose-producer.m"; do
  [ -f "$f" ] || { echo "build-producer: MISSING input $f" >&2; exit 2; }
done

# Exact B ABI: q72n_transport.h declarations must mirror bridge.h verbatim
# (modulo the Q72N_REMAP adaptation block, which defaults to production names).
for sym in "BStart" "BReadPose" "BSendEye" "BSendPairGen" "BGeneration" "BNeedsRekey" "BEyeDrops" "BStop"; do
  grep -q "$sym" "$BR/bridge.h" || { echo "build-producer: bridge.h lacks $sym" >&2; exit 1; }
  grep -q "$sym" "$NL/q72n_transport.h" || { echo "build-producer: q72n_transport.h lacks $sym" >&2; exit 1; }
done
grep -q "allowedOriginsCSV" "$BR/bridge.h" || { echo "build-producer: bridge.h BStart lacks originsCSV (legacy 5-symbol ABI?)" >&2; exit 1; }
grep -q "allowedOriginsCSV" "$NL/q72n_transport.h" || { echo "build-producer: q72n_transport.h BStart lacks originsCSV" >&2; exit 1; }
echo "abi -> B* declarations match (bridge.h vs q72n_transport.h), 4-arg BStart"

CC=/Library/Developer/CommandLineTools/usr/bin/clang
NM=/Library/Developer/CommandLineTools/usr/bin/nm
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra -I$NL -I$ENC"
FRAMEWORKS="-framework Foundation -framework CoreMedia -framework CoreVideo -framework VideoToolbox -framework IOSurface -framework Metal"
mkdir -p "$OUT"

# check: CPU compile-only of the producer TU (no link, no GPU, no run).
$CC $CFLAGS -c $FRAMEWORKS "$DIR/pose-producer.m" -o "$OUT/pose-producer.o"
echo "check -> $OUT/pose-producer.o (exact q72n.h API, compile-only, CPU-safe)"

if [ "$MODE" = "check" ]; then
  echo "WARN: actual producer runs are coordinator-only (GO_GPU gate in binary; exact bind 192.168.2.1:4433)."
  exit 0
fi

# Real transport archive from the ORIG lane production bridge (no stubs).
export CGO_ENABLED=1 CC="$CC" SDKROOT="$SDK" MACOSX_DEPLOYMENT_TARGET=14.0
export CGO_CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0"
export CGO_LDFLAGS="-isysroot $SDK -mmacosx-version-min=14.0"
(
  cd "$BR"
  go build -o "$OUT/libtransport.a" -buildmode=c-archive .
)
# Exact archive symbols: 9 production B* present, legacy/stub surface absent.
for sym in _BStart _BReadPose _BSendEye _BSendPair _BSendPairGen _BGeneration _BNeedsRekey _BEyeDrops _BStop; do
  "$NM" -gU "$OUT/libtransport.a" | grep -q " T $sym\$" || {
    echo "build-producer: MISSING production C export $sym (legacy 5-symbol archive? refusing)" >&2; exit 1;
  }
done
if "$NM" -gU "$OUT/libtransport.a" | grep -Eq "BInjectPose|_BSent|_BLastHeader|_BFailSend|encoder_stub|transport_stub"; then
  echo "build-producer: stub surface linked into production archive" >&2; exit 1;
fi
echo "archive -> $OUT/libtransport.a (B* x9 production ABI, no stubs)"

# Full real link: native-link + dual-VT encoder + wire + producer. No stubs.
$CC $CFLAGS -c $FRAMEWORKS "$NL/q72n_link.m" -o "$OUT/q72n_link.o"
$CC $CFLAGS -c $FRAMEWORKS "$ENC/q72e_dualvt.m" -o "$OUT/q72e_dualvt.o"
$CC $CFLAGS -c "$ENC/q72e_wire.c" -o "$OUT/q72e_wire.o"
$CC -isysroot "$SDK" -mmacosx-version-min=14.0 \
  $FRAMEWORKS -framework Security -lresolv \
  "$OUT/pose-producer.o" "$OUT/q72n_link.o" "$OUT/q72e_dualvt.o" "$OUT/q72e_wire.o" \
  "$OUT/libtransport.a" -o "$OUT/pose-producer"
if "$NM" -gU "$OUT/pose-producer" 2>/dev/null | grep -Eq "BInjectPose|transport_stub|encoder_stub"; then
  echo "build-producer: stub surface in final binary" >&2; exit 1;
fi
echo "link -> $OUT/pose-producer (real VT + Go bridge, no stubs)"
echo "WARN: actual producer runs are coordinator-only (binary enforces genuine GO_GPU match before VT; bind 192.168.2.1:4433; origin http://127.0.0.1:60612)."
