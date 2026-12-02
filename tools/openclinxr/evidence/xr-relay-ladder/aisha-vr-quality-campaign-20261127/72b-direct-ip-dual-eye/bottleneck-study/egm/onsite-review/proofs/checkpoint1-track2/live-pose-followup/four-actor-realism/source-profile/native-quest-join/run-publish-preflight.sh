#!/bin/sh
# run-publish-preflight.sh — CPU compile + mock proof for the q72j_wire staged
# SOURCE seam (guarded producer VT AU callbacks => q72j2 ordered publication).
# No GPU, no browser, no ADB, no services, no sealed edits, no network.
# Preserves all q72j_*/q72j2_* files untouched; builds ONLY q72j_wire_* +
# run-publish-preflight here. Binaries + objects go to a per-job temp dir.
# Usage: sh run-publish-preflight.sh [adapter|proof|all]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -O2 -Wall -Wextra -I$task_dir"
JOB_TMP="${TMPDIR:-/tmp}/q72j-wire-$$"
mkdir -p "$JOB_TMP"
mode=${1:-all}
build_adapter() {
  $CLANG $CFLAGS -c "$task_dir/q72j_wire.c" -o "$JOB_TMP/q72j_wire.o"
  $CLANG $CFLAGS -c "$task_dir/q72j2_join.c" -o "$JOB_TMP/q72j2_join.o"
  echo "adapter: q72j_wire.c + q72j2_join.c compile (pure C, no frameworks)"
  echo "objects: $JOB_TMP"
}
build_proof() {
  $CLANG $CFLAGS "$task_dir/q72j2_join.c" "$task_dir/q72j_wire.c" \
    "$task_dir/run-publish-preflight.c" -o "$JOB_TMP/run-publish-preflight"
  echo "proof: run-publish-preflight linked ($JOB_TMP/run-publish-preflight)"
  "$JOB_TMP/run-publish-preflight"
}
case "$mode" in
  adapter) build_adapter ;;
  proof) build_proof ;;
  all) build_adapter; build_proof ;;
  *) echo "usage: run-publish-preflight.sh [adapter|proof|all]" >&2; exit 2 ;;
esac
# Live-link note (coordinator release only, NOT run here): the staged wire
# needs the real Go libtransport.a (BSendPairGen/BGeneration/BNeedsRekey/
# BReadPose/BStart/BStop), q72e_dualvt.m (VT sessions + q72e_request_keyframe
# for the rekey hook), the guarded producer (q72gp gate/crop submit), and:
#   -framework Foundation -framework CoreMedia -framework CoreVideo
#   -framework VideoToolbox -framework IOSurface -framework Metal
# Unresolved at staged-proof link by design: B* are stubbed in-process here;
# q72e_* / guard / IOSurface symbols stay unresolved until the coordinator's
# real host link. Remaining integration: retain AU+hvcC+pose at VT completion,
# call submit_guarded pre-VT, feed on_vt once per eye, flip publish per run.
