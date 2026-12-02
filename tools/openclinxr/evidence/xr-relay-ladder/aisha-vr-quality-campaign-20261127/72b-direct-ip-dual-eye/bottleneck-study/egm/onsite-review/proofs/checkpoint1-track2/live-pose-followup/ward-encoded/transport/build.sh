#!/bin/bash
# build.sh — offline build for ward-encoded-gateway.
# Generates go.mod with an absolute replace to the existing lane transport,
# copies go.sum, then vets, tests, and builds. No network use (GOPROXY=off).
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC_DEFAULT="/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/transport"
SRC="${WARD_ENCODED_LANE_TRANSPORT:-$SRC_DEFAULT}"

while [ $# -gt 0 ]; do
  case "$1" in
    --lane-transport) SRC="$2"; shift 2 ;;
    -h|--help) echo "usage: bash build.sh [--lane-transport PATH]"; exit 0 ;;
    *) echo "build.sh: unknown arg $1" >&2; exit 2 ;;
  esac
done

[ -f "$SRC/wire.go" ] || { echo "build.sh: no wire.go in $SRC" >&2; exit 1; }
[ -f "$SRC/server.go" ] || { echo "build.sh: no server.go in $SRC" >&2; exit 1; }
[ -f "$SRC/go.mod" ] || { echo "build.sh: no go.mod in $SRC" >&2; exit 1; }

qv() { grep -E "^[[:space:]]*$1 v" "$SRC/go.mod" | head -1 | awk '{print $2}'; }
QV="${QV:-$(qv github.com/quic-go/quic-go)}"
WV="${WV:-$(qv github.com/quic-go/webtransport-go)}"
[ -n "$QV" ] && [ -n "$WV" ] || { echo "build.sh: cannot read dep versions from $SRC/go.mod" >&2; exit 1; }

cat > "$DIR/go.mod" <<EOF
module wardencodedgateway

go 1.26.4

require lane72b v0.0.0

require (
	github.com/quic-go/quic-go $QV // indirect
	github.com/quic-go/webtransport-go $WV // indirect
)

replace lane72b => $SRC
EOF
cp -f "$SRC/go.sum" "$DIR/go.sum"

export GOPROXY=off
export GOFLAGS=-mod=mod
cd "$DIR"
go vet ./...
go test -count=1 ./...
mkdir -p build
go build -o build/ward-encoded-gateway .
echo "build.sh: OK build/ward-encoded-gateway ($(./build/ward-encoded-gateway --help 2>&1 | head -1 || true))"
