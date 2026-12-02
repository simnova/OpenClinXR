#!/bin/sh
# run-ward-publication.sh — compile + pure-mock concurrency proof for the
# Q72 ward-publication trial overlay (full32 q72gp producer => q72j_wire
# depth-2 ordered publication => Go WebTransport). No hardware/service/GPU/
# browser/ADB on worker, no sealed edits, no downloads, no readback/CLI
# networking outside the authorized local process.
# Builds ONLY q72j2_join + q72j_wire + q72wp_trial here (pure C + pthreads);
# q72wp_coordinator_link.m is coordinator-only (Apple frameworks + Go
# libtransport.a + q72e_dualvt + guard producer) and is never compiled here.
# Binaries + objects go to a per-job temp dir.
# Usage: sh run-ward-publication.sh [adapter|proof|link-probe|all]
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CLANG=/Library/Developer/CommandLineTools/usr/bin/clang
SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
CFLAGS="-isysroot $SDK -mmacosx-version-min=14.0 -O2 -Wall -Wextra -pthread -I$task_dir"
JOB_TMP="${TMPDIR:-/tmp}/q72wp-pub-$$"
mkdir -p "$JOB_TMP"
mode=${1:-all}
SEALED_TRANSPORT="${Q72WP_SEALED_TRANSPORT:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/transport}"
build_adapter() {
  $CLANG $CFLAGS -c "$task_dir/q72j2_join.c" -o "$JOB_TMP/q72j2_join.o"
  $CLANG $CFLAGS -c "$task_dir/q72j_wire.c" -o "$JOB_TMP/q72j_wire.o"
  $CLANG $CFLAGS -c "$task_dir/q72wp_trial.c" -o "$JOB_TMP/q72wp_trial.o"
  echo "adapter: q72j2_join.c + q72j_wire.c + q72wp_trial.c compile (pure C, no frameworks)"
  echo "objects: $JOB_TMP"
}
build_proof() {
  $CLANG $CFLAGS "$task_dir/q72j2_join.c" "$task_dir/q72j_wire.c" \
    "$task_dir/q72wp_trial.c" -o "$JOB_TMP/q72wp_trial"
  echo "proof: q72wp_trial linked ($JOB_TMP/q72wp_trial)"
  "$JOB_TMP/q72wp_trial"
}
link_probe() {
  # Sealed Go archive probe ONLY if deps are locally cached: GOPROXY=off +
  # GOSUMDB=off + GOFLAGS=-mod=mod guarantee zero downloads. Output lands in
  # JOB_TMP; the sealed tree is never written. A cache miss is a reported
  # capability cut, never a failure of the mock proof above.
  echo "link-probe: sealed transport c-archive (cached-only, no downloads)"
  if ! command -v go >/dev/null 2>&1; then
    echo '{"linkProbe":"cut","reason":"go toolchain absent on worker"}'
    return 0
  fi
  if [ ! -f "$SEALED_TRANSPORT/bridge/bridge.go" ]; then
    echo '{"linkProbe":"cut","reason":"sealed transport bridge.go absent at PIN"}'
    return 0
  fi
  if (cd "$SEALED_TRANSPORT" && GOPROXY=off GOSUMDB=off GOFLAGS=-mod=mod \
      go build -buildmode=c-archive -o "$JOB_TMP/liblane72b.a" ./bridge) 2>"$JOB_TMP/link-probe.stderr"; then
    ls -l "$JOB_TMP/liblane72b.a"
    echo '{"linkProbe":"ok-cached","archive":"'$JOB_TMP'/liblane72b.a","note":"coordinator links OUT/q72j2_join.c OUT/q72j_wire.c OUT/q72wp_coordinator_link.m + sealed q72e_wire.c + guard producer + Apple frameworks against this archive"}'
  else
    echo '{"linkProbe":"cut","reason":"go build c-archive needs uncached modules (no downloads on worker)"}'
    head -c 600 "$JOB_TMP/link-probe.stderr" || true
    echo ""
  fi
  return 0
}
case "$mode" in
  adapter) build_adapter ;;
  proof) build_proof ;;
  link-probe) link_probe ;;
  all) build_adapter; build_proof; link_probe ;;
  *) echo "usage: run-ward-publication.sh [adapter|proof|link-probe|all]" >&2; exit 2 ;;
esac
# Coordinator physical-test route (NOT run here): node apply-ward-publication.cjs
# --check; node apply-ward-publication.cjs --out $PRIVATE_OUT; sh
# run-ward-publication.sh all; coordinator links $PRIVATE_OUT/*.c +
# $PRIVATE_OUT/q72wp_coordinator_link.m + sealed encoder/q72e_wire.c +
# q72gp guard producer + liblane72b.a + -framework Foundation -framework
# CoreMedia -framework CoreVideo -framework VideoToolbox -framework IOSurface
# -framework Metal; starts a local Go session, binds synthetic FIXTURE poses
# first (or BReadPose pull on a real viewer session), retains AU+hvcc+pose at
# VT completion, flips publish ON per run, runs a Quest viewer. No prod claim.
