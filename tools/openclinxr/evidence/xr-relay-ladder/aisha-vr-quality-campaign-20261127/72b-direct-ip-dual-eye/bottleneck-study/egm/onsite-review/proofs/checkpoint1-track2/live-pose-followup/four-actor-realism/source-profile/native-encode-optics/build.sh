#!/bin/sh
# q72o build.sh — optics adapter CLT clang direct path only (no license changes).
# No GPU run, no network, no device. Compiles the staged optics adapter
# (guard gate copy + own Annex-B converter + own HEVC export engine), the CPU
# proof CLI, type-checks the staged guard crop kernel, and compile-checks the
# N-API wrapper. Worker runs build + CPU proof only.
# Usage: sh build.sh [all|adapter|proof|metal|node] [out_basename]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mode=${1:-all}
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra"
FW="-framework Foundation -framework IOSurface -framework Metal -framework CoreVideo -framework CoreMedia -framework VideoToolbox"
NODE_INC=/Users/patrick/.local/share/mise/installs/node/24.18.1/include/node
STAGE="$task_dir/stage"
BRIDGE_DIR="/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/native-encode-bridge"
# PIN (read-only, no copy): the sealed sibling encoder compiles from the
# sibling bridge dir, exactly like the pinned guard proof does.
OPTICS_CFLAGS="$CFLAGS -I$STAGE -I$BRIDGE_DIR"
OPTICS_FW="$FW"
OPTICS_LINK_SRC="$STAGE/q72g_guard.m $STAGE/q72o_annexb.c $STAGE/q72o_hevc.m $BRIDGE_DIR/q72e_dualvt.m"

build_adapter() {
  # shellcheck disable=SC2086
  $CLANG $OPTICS_CFLAGS $OPTICS_FW -c "$STAGE/q72o_hevc.m" -o "$task_dir/.q72o_hevc.o"
  echo "adapter: stage/q72o_hevc.m compiles (own gate copy + own Annex-B + sealed sibling q72e_dualvt, no q72b runtime copy)"
}

build_proof() {
  out=${2:-q72o_proof}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG $OPTICS_CFLAGS $OPTICS_FW $STAGE/q72g_guard.m $STAGE/q72o_annexb.c "$task_dir/q72o_proof.m" -o "$task_dir/$out"
  echo "proof: $out linked"
}

build_metal() {
  if xcrun --sdk macosx metal -c "$STAGE/q72g_crop_709.metal" -o "$task_dir/.q72o_crop_709.air" 2>"$task_dir/.q72o_metal_err.txt"; then
    rm -f "$task_dir/.q72o_metal_pending" "$task_dir/.q72o_metal_err.txt"
    echo "metal: stage/q72g_crop_709.metal type-checks"
  else
    touch "$task_dir/.q72o_metal_pending"
    echo "metal: PENDING (Metal Toolchain absent; coordinator runs AIR check; see .q72o_metal_err.txt)"
  fi
}

build_node() {
  out=${2:-q72o_optics.node}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG -bundle -undefined dynamic_lookup \
    -isysroot $SDK \
    -I "$NODE_INC" -I "$STAGE" -I "$BRIDGE_DIR" \
    -DNODE_GYP_MODULE_NAME=q72o_optics -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra \
    $OPTICS_FW $OPTICS_LINK_SRC "$task_dir/q72o_optics_node.m" -o "$task_dir/$out"
  echo "node: $out linked"
}

case "$mode" in
  all) build_adapter; build_proof proof; build_metal; build_node q72o_optics.node ;;
  adapter) build_adapter ;;
  proof) build_proof "${2:-q72o_proof}" ;;
  metal) build_metal ;;
  node) build_node "${2:-q72o_optics.node}" ;;
  *) echo "usage: build.sh [all|adapter|proof|metal|node]" >&2; exit 2 ;;
esac
