#!/bin/sh
# q72b build.sh — bridge CLT clang direct path only (no Xcode license changes).
# No GPU run, no network, no device. Compiles staged source facility +
# sealed encoder + bridge + CPU proof CLI, type-checks the crop kernel, and
# compile-checks the N-API wrapper. Worker runs build + CPU proof only.
# Usage: sh build.sh [all|adapter|proof|metal|node] [out_basename]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mode=${1:-all}
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra"
FW="-framework Foundation -framework IOSurface -framework Metal -framework CoreVideo -framework CoreMedia -framework VideoToolbox"
NODE_INC=/Users/patrick/.local/share/mise/installs/node/24.18.1/include/node
SRC="$task_dir/q72b_bridge.m $task_dir/q72s_async.m $task_dir/q72e_dualvt.m"

build_adapter() {
  $CLANG $CFLAGS $FW -c "$task_dir/q72b_bridge.m" -o "$task_dir/.q72b_bridge.o"
  echo "adapter: q72b_bridge.m compiles"
}

build_proof() {
  out=${2:-q72b_proof}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG $CFLAGS $FW $SRC "$task_dir/q72b_proof.m" -o "$task_dir/$out"
  echo "proof: $out linked"
}

build_metal() {
  if xcrun --sdk macosx metal -c "$task_dir/q72s_crop_709.metal" -o "$task_dir/.q72s_crop_709.air" 2>"$task_dir/.q72b_metal_err.txt"; then
    rm -f "$task_dir/.q72b_metal_pending" "$task_dir/.q72b_metal_err.txt"
    echo "metal: q72s_crop_709.metal type-checks"
  else
    touch "$task_dir/.q72b_metal_pending"
    echo "metal: PENDING (Metal Toolchain absent; coordinator runs AIR check; see .q72b_metal_err.txt)"
  fi
}

build_node() {
  out=${2:-q72b_bridge.node}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG -bundle -undefined dynamic_lookup \
    -isysroot $SDK \
    -I "$NODE_INC" \
    -DNODE_GYP_MODULE_NAME=q72b_bridge -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra \
    $FW $SRC "$task_dir/q72b_node.m" -o "$task_dir/$out"
  echo "node: $out linked"
}

case "$mode" in
  all) build_adapter; build_proof proof; build_metal; build_node q72b_bridge.node ;;
  adapter) build_adapter ;;
  proof) build_proof "${2:-q72b_proof}" ;;
  metal) build_metal ;;
  node) build_node "${2:-q72b_bridge.node}" ;;
  *) echo "usage: build.sh [all|adapter|proof|metal|node]" >&2; exit 2 ;;
esac
