#!/bin/sh
# q72j2 build — depth-2 CPU compile + mock proof only. No GPU, no browser,
# no ADB, no services, no sealed edits, no network. Preserves all q72j_*
# files untouched; builds ONLY q72j2_* here.
# Usage: sh build-depth2.sh [adapter|proof|all]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -O2 -Wall -Wextra -I$task_dir"
mode=${1:-all}
build_adapter() {
  $CLANG $CFLAGS -c "$task_dir/q72j2_join.c" -o "$task_dir/.q72j2_join.o"
  echo "adapter: q72j2_join.c compiles (pure C, no frameworks, depth 2)"
}
build_proof() {
  $CLANG $CFLAGS "$task_dir/q72j2_join.c" "$task_dir/q72j2_proof.c" -o "$task_dir/q72j2_proof"
  echo "proof: q72j2_proof linked"
  "$task_dir/q72j2_proof"
}
case "$mode" in
  adapter) build_adapter ;;
  proof) build_proof ;;
  all) build_adapter; build_proof ;;
  *) echo "usage: build-depth2.sh [adapter|proof|all]" >&2; exit 2 ;;
esac
