#!/bin/sh
# q72j build — CPU compile + mock proof only. No GPU, no browser, no ADB,
# no services, no sealed edits, no network.
# Usage: sh build.sh [adapter|proof|all]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -O2 -Wall -Wextra -I$task_dir"
mode=${1:-all}
build_adapter() {
  $CLANG $CFLAGS -c "$task_dir/q72j_join.c" -o "$task_dir/.q72j_join.o"
  echo "adapter: q72j_join.c compiles (pure C, no frameworks)"
}
build_proof() {
  $CLANG $CFLAGS "$task_dir/q72j_join.c" "$task_dir/q72j_proof.c" -o "$task_dir/q72j_proof"
  echo "proof: q72j_proof linked"
  "$task_dir/q72j_proof"
}
case "$mode" in
  adapter) build_adapter ;;
  proof) build_proof ;;
  all) build_adapter; build_proof ;;
  *) echo "usage: build.sh [adapter|proof|all]" >&2; exit 2 ;;
esac
