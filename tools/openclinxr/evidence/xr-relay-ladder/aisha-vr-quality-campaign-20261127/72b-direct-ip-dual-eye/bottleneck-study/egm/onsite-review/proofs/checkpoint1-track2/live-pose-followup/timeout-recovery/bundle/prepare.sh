#!/bin/sh
# prepare.sh — reconstruct the lab-only fault gateway from pinned stock transport.
# Stock source: ../ward-encoded/transport/gateway.go + gateway_offline_test.go
# Lab overlay: bundle/gateway.patch (132ms whole-pair rejection proxy, /frame only)
# plus bundle/fault_inject_test.go. Composes the existing build.sh; writes only
# the configurable scratch dir (default timeout-recovery/.fault-gwbuild).
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
BUNDLE="$ROOT/bundle"
STOCK="$ROOT/../ward-encoded/transport"
MEASURED_SHA256="801129118412ab89e74dc046160844e7d2b42d4a85fd7777494136a8b5524e03"
SCRATCH="${Q72_FAULT_BUILD_DIR:-$ROOT/.fault-gwbuild}"
mkdir -p "$SCRATCH"
cp -f "$STOCK/gateway.go" "$STOCK/gateway_offline_test.go" "$STOCK/build.sh" "$STOCK/launch.sh" "$SCRATCH/"
cp -f "$BUNDLE/fault_inject_test.go" "$SCRATCH/"
cd "$SCRATCH"
patch -p1 -s < "$BUNDLE/gateway.patch"
printf '%s  gateway.go\n' "$MEASURED_SHA256" | shasum -a 256 -c -
bash build.sh "$@"
echo "prepare.sh: OK scratch=$SCRATCH"
