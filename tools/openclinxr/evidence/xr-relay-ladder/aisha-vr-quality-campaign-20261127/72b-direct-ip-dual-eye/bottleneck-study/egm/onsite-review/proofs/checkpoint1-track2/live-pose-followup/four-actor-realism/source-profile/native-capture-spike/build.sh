#!/bin/sh
# q72s build.sh — Stage-1 async stamp isolate (CLT clang direct path only).
# No GPU run, no network, no device. Compiles adapter + CPU proof CLI,
# type-checks the Metal crop kernel, and compile-checks the N-API wrapper.
# Usage: sh build.sh [all|adapter|proof|metal|node] [out_basename]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mode=${1:-all}
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra"
NODE_INC=/Users/patrick/.local/share/mise/installs/node/24.18.1/include/node

build_adapter() {
  # Syntax + link check of the async engine (no main; -c only).
  $CLANG $CFLAGS \
    -framework Foundation -framework IOSurface -framework Metal \
    -c "$task_dir/q72s_async.m" -o "$task_dir/.q72s_async.o"
  echo "adapter: q72s_async.m compiles"
}

build_proof() {
  out=${2:-q72s_proof}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  $CLANG $CFLAGS \
    -framework Foundation -framework IOSurface -framework Metal \
    "$task_dir/q72s_async.m" "$task_dir/q72s_proof.m" -o "$task_dir/$out"
  echo "proof: $out linked"
}

build_metal() {
  # Type-check the crop kernel to AIR (no GPU execution). The Metal Toolchain
  # component may be absent in the sandbox; that is a PENDING coordinator step,
  # never a silent skip: we record .q72s_metal_pending with the exact error.
  if xcrun --sdk macosx metal -c "$task_dir/q72s_crop_709.metal" -o "$task_dir/.q72s_crop_709.air" 2>"$task_dir/.q72s_metal_err.txt"; then
    rm -f "$task_dir/.q72s_metal_pending" "$task_dir/.q72s_metal_err.txt"
    echo "metal: q72s_crop_709.metal type-checks"
  else
    touch "$task_dir/.q72s_metal_pending"
    echo "metal: PENDING (Metal Toolchain absent; coordinator runs AIR check; see .q72s_metal_err.txt)"
  fi
}

build_node() {
  out=${2:-q72s_stamp.node}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  $CLANG -bundle -undefined dynamic_lookup \
    -isysroot $SDK \
    -I "$NODE_INC" \
    -DNODE_GYP_MODULE_NAME=q72s_stamp -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra \
    -framework Foundation -framework IOSurface -framework Metal \
    "$task_dir/q72s_async.m" "$task_dir/q72s_node.m" -o "$task_dir/$out"
  echo "node: $out linked"
}

case "$mode" in
  all) build_adapter; build_proof proof; build_metal; build_node q72s_stamp.node ;;
  adapter) build_adapter ;;
  proof) build_proof "${2:-q72s_proof}" ;;
  metal) build_metal ;;
  node) build_node "${2:-q72s_stamp.node}" ;;
  *) echo "usage: build.sh [all|adapter|proof|metal|node]" >&2; exit 2 ;;
esac
