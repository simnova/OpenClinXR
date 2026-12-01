#!/bin/sh
# build.sh — Lane 72B live Ward producer build (diagnostic, scoped to S).
# Inputs : --orig-lane DIR (default: xr-source-bridge lane carrying
#          native-link/q72n*.{h,m}, encoder/q72e_dualvt.{h,m}, encoder/q72e_wire.*,
#          transport/bridge/bridge.go = the PRODUCTION B* bridge).
# Outputs: --out DIR (default: <this-dir>/build). Nothing is written outside
#          --out. No hardware/ADB/Chrome, no git commits.
# Modes: check (CPU compile-only of ward-producer.m; no link/GPU/run) | all
#        (check + real Go transport archive + exact-B-ABI + archive-symbol
#        proofs + full real link). No stubs are ever compiled or linked.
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
    *) echo "usage: build.sh [--orig-lane DIR] [--out DIR] [check|all]" >&2; exit 2 ;;
  esac
done

NL="$ORIG_LANE/native-link"
ENC="$ORIG_LANE/encoder"
BR="$ORIG_LANE/transport/bridge"

for f in "$NL/q72n.h" "$NL/q72n_transport.h" "$NL/q72n_link.m" \
         "$ENC/q72e_dualvt.h" "$ENC/q72e_dualvt.m" \
         "$ENC/q72e_wire.c" "$ENC/q72e_wire.h" \
         "$BR/bridge.go" "$BR/bridge.h" \
         "$DIR/ward-producer.m"; do
  [ -f "$f" ] || { echo "build.sh: MISSING input $f" >&2; exit 2; }
done

for sym in "BStart" "BReadPose" "BSendEye" "BSendPairGen" "BGeneration" "BNeedsRekey" "BEyeDrops" "BStop"; do
  grep -q "$sym" "$BR/bridge.h" || { echo "build.sh: bridge.h lacks $sym" >&2; exit 1; }
  grep -q "$sym" "$NL/q72n_transport.h" || { echo "build.sh: q72n_transport.h lacks $sym" >&2; exit 1; }
done
grep -q "allowedOriginsCSV" "$BR/bridge.h" || { echo "build.sh: bridge.h BStart lacks originsCSV (legacy 5-symbol ABI?)" >&2; exit 1; }
grep -q "allowedOriginsCSV" "$NL/q72n_transport.h" || { echo "build.sh: q72n_transport.h BStart lacks originsCSV" >&2; exit 1; }
echo "abi -> B* declarations match (bridge.h vs q72n_transport.h), 4-arg BStart"

CC=/Library/Developer/CommandLineTools/usr/bin/clang
NM=/Library/Developer/CommandLineTools/usr/bin/nm
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra -I$NL -I$ENC"
FRAMEWORKS="-framework Foundation -framework CoreMedia -framework CoreVideo -framework VideoToolbox -framework IOSurface -framework Metal"
mkdir -p "$OUT"

$CC $CFLAGS -c $FRAMEWORKS "$DIR/ward-producer.m" -o "$OUT/ward-producer.o"
echo "check -> $OUT/ward-producer.o (exact q72n API, compile-only, CPU-safe)"

if [ "$MODE" = "check" ]; then
  echo "WARN: actual producer runs are coordinator-only (GO_GPU gate in binary; exact bind 192.168.2.1:4433)."
  exit 0
fi

export CGO_ENABLED=1 CC="$CC" SDKROOT="$SDK" MACOSX_DEPLOYMENT_TARGET=14.0
export CGO_CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0"
export CGO_LDFLAGS="-isysroot $SDK -mmacosx-version-min=14.0"
python3 "$DIR/prepare-transport.py" "$BR/bridge.go" "$OUT"
(
  cd "$BR"
  go build -overlay "$OUT/bridge-ward-overlay.json" -o "$OUT/libtransport.a" -buildmode=c-archive .
)
for sym in _BStart _BReadPose _BSendEye _BSendPair _BSendPairGen _BGeneration _BNeedsRekey _BEyeDrops _BStop; do
  "$NM" -gU "$OUT/libtransport.a" | grep -q " T $sym\$" || {
    echo "build.sh: MISSING production C export $sym (legacy 5-symbol archive? refusing)" >&2; exit 1;
  }
done
if "$NM" -gU "$OUT/libtransport.a" | grep -Eq "BInjectPose|_BSent|_BLastHeader|_BFailSend|encoder_stub|transport_stub"; then
  echo "build.sh: stub surface linked into production archive" >&2; exit 1;
fi
echo "archive -> $OUT/libtransport.a (B* x9 production ABI, no stubs)"

python3 "$DIR/prepare-encoder.py" "$NL/q72n_link.m" "$ENC/q72e_dualvt.m" "$OUT"
cp "$ENC/metal_bgra_nv12_72b.metal" "$OUT/"

$CC $CFLAGS -c $FRAMEWORKS "$OUT/q72n_link.m" -o "$OUT/q72n_link.o"
$CC $CFLAGS -c $FRAMEWORKS "$OUT/q72e_dualvt.m" -o "$OUT/q72e_dualvt.o"
$CC $CFLAGS -c "$ENC/q72e_wire.c" -o "$OUT/q72e_wire.o"
$CC -isysroot "$SDK" -mmacosx-version-min=14.0 \
  $FRAMEWORKS -framework Security -lresolv \
  "$OUT/ward-producer.o" "$OUT/q72n_link.o" "$OUT/q72e_dualvt.o" "$OUT/q72e_wire.o" \
  "$OUT/libtransport.a" -o "$OUT/ward-producer"
if "$NM" -gU "$OUT/ward-producer" 2>/dev/null | grep -Eq "BInjectPose|transport_stub|encoder_stub"; then
  echo "build.sh: stub surface in final binary" >&2; exit 1;
fi
echo "link -> $OUT/ward-producer (real VT + Go bridge, no stubs)"
echo "WARN: actual producer runs are coordinator-only (binary enforces genuine GO_GPU match before VT; bind 192.168.2.1:4433)."
