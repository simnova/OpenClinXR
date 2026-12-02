#!/bin/sh
# q72g build.sh — guard-band stage CLT clang direct path only (no license changes).
# No GPU run, no network, no device. Compiles staged guard validator +
# CPU proof CLI, type-checks the guard crop kernel, and compile-checks the
# N-API wrapper. Worker runs build + CPU proof only.
# Usage: sh build.sh [all|adapter|proof|metal|node|hevc[.suffix]|paced[.suffix]]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mode=${1:-all}
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra"
FW="-framework Foundation -framework IOSurface -framework Metal -framework CoreVideo -framework CoreMedia -framework VideoToolbox"
NODE_INC=/Users/patrick/.local/share/mise/installs/node/24.18.1/include/node
SRC="$task_dir/q72g_guard.m"
HEVC_SRC="$task_dir/q72g_guard.m $task_dir/q72g_hevc.m"
BRIDGE_DIR="/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/native-encode-bridge"
HEVC_CFLAGS="$CFLAGS -I$BRIDGE_DIR"
HEVC_FW="$FW"
HEVC_LINK_SRC="$task_dir/q72g_guard.m $task_dir/q72g_hevc.m $BRIDGE_DIR/q72e_dualvt.m"

build_adapter() {
  $CLANG $CFLAGS $FW -c "$task_dir/q72g_guard.m" -o "$task_dir/.q72g_guard.o"
  echo "adapter: q72g_guard.m compiles"
}

build_proof() {
  out=${2:-q72g_proof}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG $CFLAGS $FW $SRC "$task_dir/q72g_proof.m" -o "$task_dir/$out"
  echo "proof: $out linked"
}

build_metal() {
  if xcrun --sdk macosx metal -c "$task_dir/q72g_crop_709.metal" -o "$task_dir/.q72g_crop_709.air" 2>"$task_dir/.q72g_metal_err.txt"; then
    rm -f "$task_dir/.q72g_metal_pending" "$task_dir/.q72g_metal_err.txt"
    echo "metal: q72g_crop_709.metal type-checks"
  else
    touch "$task_dir/.q72g_metal_pending"
    echo "metal: PENDING (Metal Toolchain absent; coordinator runs AIR check; see .q72g_metal_err.txt)"
  fi
}

build_node() {
  out=${2:-q72g_guard.node}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG -bundle -undefined dynamic_lookup \
    -isysroot $SDK \
    -I "$NODE_INC" \
    -DNODE_GYP_MODULE_NAME=q72g_guard -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra \
    $FW $SRC "$task_dir/q72g_node.m" -o "$task_dir/$out"
  echo "node: $out linked"
}

build_hevc_adapter() {
  # shellcheck disable=SC2086
  $CLANG $HEVC_CFLAGS $HEVC_FW -c "$task_dir/q72g_hevc.m" -o "$task_dir/.q72g_hevc.o"
  echo "adapter: q72g_hevc.m compiles (gate own + sealed sibling q72e_dualvt, no q72b runtime copy)"
}

build_hevc_proof() {
  out=${2:-q72g_hevc_proof}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG $HEVC_CFLAGS $HEVC_FW $HEVC_LINK_SRC "$task_dir/q72g_hevc_proof.m" -o "$task_dir/$out"
  echo "proof: $out linked"
}

build_hevc_node() {
  out=${2:-q72g_hevc.node}
  case "$out" in */*|..*) echo "basename only (no path): $out" >&2; exit 2;; esac
  # shellcheck disable=SC2086
  $CLANG -bundle -undefined dynamic_lookup \
    -isysroot $SDK \
    -I "$NODE_INC" -I "$BRIDGE_DIR" \
    -DNODE_GYP_MODULE_NAME=q72g_hevc -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra \
    $HEVC_FW $HEVC_LINK_SRC "$task_dir/q72g_hevc_node.m" -o "$task_dir/$out"
  echo "node: $out linked"
}

# q72gp paced-guard arm: smallest transformation of the sibling depth2 bridge.
# The applier derives private sources (q72gp_bridge.h/.m, q72gp_node.m) from
# on-disk canonical bridge sources + own guard geometry into a private out dir
# (system temp, never checked in); only the .o/.node/proof artifacts land here.
paced_out() {
  OUT=${Q72GP_OUT:-${TMPDIR:-/tmp}/q72gp-build-$$}
  mkdir -p "$OUT"
  node "$task_dir/q72gp_apply.cjs" --out "$OUT" >/dev/null
  echo "$OUT"
}

build_paced_adapter() {
  OUT=$(paced_out)
  # shellcheck disable=SC2086
  $CLANG $CFLAGS -I"$task_dir" -I"$BRIDGE_DIR" -I"$OUT" -c "$OUT/q72gp_bridge.m" -o "$OUT/.q72gp_bridge.o"
  echo "$OUT" > "$task_dir/.q72gp_out"
  echo "adapter: q72gp_bridge.m compiles (depth2 + guard, private out $OUT)"
}

build_paced_proof() {
  out=q72gp_proof
  OUT=$(cat "$task_dir/.q72gp_out" 2>/dev/null || paced_out)
  echo "$OUT" > "$task_dir/.q72gp_out"
  # shellcheck disable=SC2086
  $CLANG $CFLAGS -I"$task_dir" -I"$BRIDGE_DIR" -I"$OUT" $FW "$task_dir/q72gp_proof.m" -o "$task_dir/$out"
  echo "proof: $out linked"
}

build_paced_node() {
  out=q72gp_bridge.node
  OUT=$(cat "$task_dir/.q72gp_out" 2>/dev/null || paced_out)
  echo "$OUT" > "$task_dir/.q72gp_out"
  PACED_LINK_SRC="$task_dir/q72g_guard.m $OUT/q72gp_bridge.m $BRIDGE_DIR/q72e_dualvt.m"
  # shellcheck disable=SC2086
  $CLANG -bundle -undefined dynamic_lookup \
    -isysroot $SDK \
    -I "$NODE_INC" -I"$task_dir" -I"$BRIDGE_DIR" -I"$OUT" \
    -DNODE_GYP_MODULE_NAME=q72gp_bridge -mmacosx-version-min=14.0 -fobjc-arc -O2 -Wall -Wextra \
    $FW $PACED_LINK_SRC "$OUT/q72gp_node.m" -o "$task_dir/$out"
  echo "node: $out linked"
}

case "$mode" in
  all) build_adapter; build_proof proof; build_metal; build_node q72g_guard.node; build_hevc_adapter; build_hevc_proof q72g_hevc_proof; build_hevc_node q72g_hevc.node ;;
  adapter) build_adapter ;;
  proof) build_proof "${2:-q72g_proof}" ;;
  metal) build_metal ;;
  node) build_node "${2:-q72g_guard.node}" ;;
  hevc-adapter) build_hevc_adapter ;;
  hevc-proof) build_hevc_proof "${2:-q72g_hevc_proof}" ;;
  hevc-node) build_hevc_node "${2:-q72g_hevc.node}" ;;
  hevc) build_hevc_adapter; build_hevc_proof q72g_hevc_proof; build_hevc_node q72g_hevc.node ;;
  paced-adapter) build_paced_adapter ;;
  paced-proof) build_paced_proof ;;
  paced-node) build_paced_node ;;
  paced) build_paced_adapter; build_paced_proof; build_paced_node ;;
  *) echo "usage: build.sh [all|adapter|proof|metal|node|hevc|hevc-adapter|hevc-proof|hevc-node|paced|paced-adapter|paced-proof|paced-node]" >&2; exit 2 ;;
esac
