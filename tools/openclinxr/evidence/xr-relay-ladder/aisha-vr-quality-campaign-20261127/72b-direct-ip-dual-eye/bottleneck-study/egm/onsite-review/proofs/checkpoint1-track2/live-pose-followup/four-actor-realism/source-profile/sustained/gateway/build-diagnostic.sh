#!/bin/bash
# build-diagnostic.sh — reproducible private 12000-pair gateway variant.
# Reads pinned stock ONLY; writes ONLY to external temp (never repo, never
# shared source, never headset). Offline: GOPROXY=off throughout.
#
# Stock pins (override via env/flags for audit only, defaults are canonical):
#   STOCK_DEFAULT=/.../live-pose-followup/ward-encoded/transport
#   LANE_DEFAULT =/.../xr-source-bridge.../72b-direct-ip-dual-eye/transport
#
# Output: a GWDIR-style dir in external temp:
#   $OUTDIR/launch.sh ......................... stock CLI, BIN -> diagnostic binary
#   $OUTDIR/build/ward-encoded-gateway-12000 .. patched binary (pairs 1..12000)
#   $OUTDIR/build-info.txt ................... pins + sha + vet/test log tail
# Prints scoped build output path on stdout (OUTDIR=... and BIN=...).
#
# Usage:
#   bash build-diagnostic.sh [--stock DIR] [--lane-transport DIR] [--outdir DIR]
#   SUSTAINED_GWDIR=<printed OUTDIR> sh ../run-sustained.sh --lane ... (coordinator)
set -euo pipefail

GWSELF=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
STOCK_DEFAULT="/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/ward-encoded/transport"
LANE_DEFAULT="/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/transport"
PATCH="$GWSELF/sustained-pairs-12000.patch"

STOCK="${STOCK:-$STOCK_DEFAULT}"
LANE="${LANE:-$LANE_DEFAULT}"
OUTDIR=""

while [ $# -gt 0 ]; do
  case "$1" in
    --stock) STOCK="$2"; shift 2 ;;
    --lane-transport) LANE="$2"; shift 2 ;;
    --outdir) OUTDIR="$2"; shift 2 ;;
    -h|--help) sed -n '1,30p' "$0"; exit 0 ;;
    *) echo "build-diagnostic.sh: unknown arg $1" >&2; exit 2 ;;
  esac
done

[ -f "$STOCK/gateway.go" ] || { echo "missing stock gateway.go in $STOCK" >&2; exit 1; }
[ -f "$STOCK/gateway_offline_test.go" ] || { echo "missing stock offline test in $STOCK" >&2; exit 1; }
[ -f "$STOCK/launch.sh" ] || { echo "missing stock launch.sh in $STOCK" >&2; exit 1; }
[ -f "$STOCK/build.sh" ] || { echo "missing stock build.sh in $STOCK" >&2; exit 1; }
[ -f "$LANE/wire.go" ] || { echo "missing lane wire.go in $LANE" >&2; exit 1; }
[ -f "$LANE/server.go" ] || { echo "missing lane server.go in $LANE" >&2; exit 1; }
[ -f "$LANE/go.mod" ] || { echo "missing lane go.mod in $LANE" >&2; exit 1; }
[ -f "$PATCH" ] || { echo "missing $PATCH" >&2; exit 1; }

# Fail-closed anchor audit on STOCK (old bound exactly once each, no 12000 yet).
[ "$(grep -c 'admitted pairs before clean exit (1..4200)' "$STOCK/gateway.go")" = "1" ] \
  || { echo "stock pairs-help anchor drift" >&2; exit 1; }
[ "$(grep -c '\*pairs > 4200' "$STOCK/gateway.go")" = "1" ] \
  || { echo "stock pairs-bound anchor drift" >&2; exit 1; }
[ "$(grep -c 'bad args (pairs 1..4200,' "$STOCK/gateway.go")" = "1" ] \
  || { echo "stock pairs-err anchor drift" >&2; exit 1; }
if grep -q '1..12000' "$STOCK/gateway.go"; then echo "stock already patched?" >&2; exit 1; fi
# Patch-text audit (new bound exactly once each, old exactly once each).
[ "$(grep -c '1..4200' "$PATCH")" = "2" ] || { echo "patch old-anchor drift" >&2; exit 1; }
[ "$(grep -c '1..12000' "$PATCH")" = "2" ] || { echo "patch new-anchor drift (want 2: help+err)" >&2; exit 1; }
[ "$(grep -c '> 12000' "$PATCH")" = "1" ] || { echo "patch bound-anchor drift" >&2; exit 1; }
# Stock launch BIN anchor (exactly one, so diagnostic sed is fail-closed).
[ "$(grep -c 'BIN="\$DIR/build/ward-encoded-gateway"' "$STOCK/launch.sh")" = "1" ] \
  || { echo "stock launch BIN anchor drift" >&2; exit 1; }

if [ -z "$OUTDIR" ]; then
  OUTDIR=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-gw12000-XXXXXX")
fi
mkdir -p "$OUTDIR/build"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-gw12000-work-XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

cp "$STOCK/gateway.go" "$WORK/gateway.go"
cp "$STOCK/gateway_offline_test.go" "$WORK/gateway_offline_test.go"
chmod 644 "$WORK/gateway.go" "$WORK/gateway_offline_test.go"
(cd "$WORK" && patch --batch -s -p1 -i "$PATCH") || { echo "pairs patch does not apply" >&2; exit 1; }

# Post-patch audit: new bound present, old gone, all else preserved.
[ "$(grep -c '1..12000' "$WORK/gateway.go")" = "2" ] || { echo "patched help/err drift" >&2; exit 1; }
[ "$(grep -c '> 12000' "$WORK/gateway.go")" = "1" ] || { echo "patched bound drift" >&2; exit 1; }
if grep -q '1..4200' "$WORK/gateway.go"; then echo "old bound remains" >&2; exit 1; fi
# Validation-all-else anchors (must survive patch verbatim).
grep -q 'raster 0|1, bitrate 8..30, frustum 0|1|2, rate 1..90, max-sec 0..600' "$WORK/gateway.go" || exit 1
grep -q 'seqHistCap' "$WORK/gateway.go" || exit 1
grep -q 'maxPairBody' "$WORK/gateway.go" || exit 1
grep -q 'srv.Stop()' "$WORK/gateway.go" || exit 1

qv() { grep -E "^[[:space:]]*$1 v" "$LANE/go.mod" | head -1 | awk '{print $2}'; }
QV="${QV:-$(qv github.com/quic-go/quic-go)}"
WV="${WV:-$(qv github.com/quic-go/webtransport-go)}"
[ -n "$QV" ] && [ -n "$WV" ] || { echo "cannot read dep versions from $LANE/go.mod" >&2; exit 1; }

cat > "$WORK/go.mod" <<EOF
module wardencodedgateway

go 1.26.4

require lane72b v0.0.0

require (
	github.com/quic-go/quic-go $QV // indirect
	github.com/quic-go/webtransport-go $WV // indirect
)

replace lane72b => $LANE
EOF
cp -f "$LANE/go.sum" "$WORK/go.sum"

export GOPROXY=off
export GOFLAGS=-mod=mod
(
  cd "$WORK"
  go vet ./... 2>&1
  go test -count=1 ./... 2>&1
) | tee "$OUTDIR/build-info-vet-test.log"
( cd "$WORK" && GOPROXY=off GOFLAGS=-mod=mod go build -o "$OUTDIR/build/ward-encoded-gateway-12000" . ) || exit 1

# Diagnostic launch.sh: stock CLI verbatim except BIN -> diagnostic binary.
cp "$STOCK/launch.sh" "$OUTDIR/launch.sh"
chmod +x "$OUTDIR/launch.sh"
sed -i.bak 's|BIN="$DIR/build/ward-encoded-gateway"|BIN="$DIR/build/ward-encoded-gateway-12000"|' "$OUTDIR/launch.sh"
rm -f "$OUTDIR/launch.sh.bak"
[ "$(grep -c 'ward-encoded-gateway-12000' "$OUTDIR/launch.sh")" = "1" ] || { echo "diagnostic BIN patch drift" >&2; exit 1; }
# Launch CLI parity audit (same flags as stock).
for f in --cert --key --gpu-gate --lane-dir --bind --origin --pairs --raster --bitrate-mbps --yaw-cycle --yaw-period-sec --frustum --rate --max-sec --jsonl; do
  grep -q -- "$f" "$OUTDIR/launch.sh" || { echo "launch flag $f lost" >&2; exit 1; }
done

STOCK_SHA=$(shasum -a 256 "$STOCK/gateway.go" | cut -c1-16)
PATCH_SHA=$(shasum -a 256 "$PATCH" | cut -c1-16)
BIN_SHA=$(shasum -a 256 "$OUTDIR/build/ward-encoded-gateway-12000" | cut -c1-16)
{
  echo "stock_gateway_go=$STOCK_SHA"
  echo "stock_dir=$STOCK"
  echo "lane_dir=$LANE"
  echo "patch=$PATCH_SHA"
  echo "bin_sha256=$BIN_SHA"
  echo "pairs_bound=1..12000"
  echo "built=$(date -u +%Y%m%dT%H%M%SZ)"
} > "$OUTDIR/build-info.txt"

# Scoped build output path (coordinator consumes via SUSTAINED_GWDIR).
echo "OUTDIR=$OUTDIR"
echo "BIN=$OUTDIR/build/ward-encoded-gateway-12000"
echo "SUSTAINED_GWDIR=$OUTDIR"
echo "build-diagnostic.sh: OK BIN=$OUTDIR/build/ward-encoded-gateway-12000"
