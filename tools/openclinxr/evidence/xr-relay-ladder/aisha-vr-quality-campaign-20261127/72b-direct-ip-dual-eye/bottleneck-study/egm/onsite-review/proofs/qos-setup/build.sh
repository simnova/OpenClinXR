#!/bin/bash
# Bench-specific builder for the default-off Darwin sender scheduling bundle.
# Materializes the bench in a job-private scratch copy; the Go module cache
# is never patched. Single reproducible executable serves off/on via
# Q72_SCHED_BUNDLE=0|1 (default 0). Baseline two-stream path and 30 ms cutoff
# unchanged; no queue/runtime observers.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
lane=$(cd "$here/../../../../.." && pwd)
binary="$here/fixture-replay-qos-bundle"
sched_patch="$here/q72-sched-sendqueue.patch"
q72_bundle="$here/q72_sched_bundle.go"
q72_darwin="$here/q72_sched_darwin.go"
q72_other="$here/q72_sched_other.go"

[[ -s "$sched_patch" && -s "$q72_bundle" && -s "$q72_darwin" && -s "$q72_other" ]]
[[ ! -e "$binary" ]]
[[ -s "$lane/transport/go.mod" && -s "$lane/fixture-replay/go.mod" ]]

# Pinned dependency sandbox: exact quic-go@v0.66.0, copied job-private.
pinned=$(go env GOPATH)/pkg/mod/github.com/quic-go/quic-go@v0.66.0
[[ -s "$pinned/send_queue.go" ]]
[[ -s "$pinned/connection.go" ]]

scratch=$(mktemp -d "${TMPDIR:-/tmp}/q72-qos-bundle.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT

for module in transport fixture-replay; do
  mkdir -p "$scratch/$module"
  find "$lane/$module" -maxdepth 1 -type f \( -name '*.go' -o -name go.mod -o -name go.sum \) -exec cp {} "$scratch/$module/" \;
done

cp -R "$pinned" "$scratch/dependency"
chmod -R u+w "$scratch/dependency"
cp "$q72_bundle" "$q72_darwin" "$q72_other" "$scratch/dependency/"
(cd "$scratch/dependency" && patch -s -p1 <"$sched_patch")

export GOWORK=off
gofmt -l "$scratch/transport/"*.go "$scratch/fixture-replay/"*.go "$scratch/dependency/q72_sched_"*.go
(
  cd "$scratch/transport"
  go vet ./...
  go test -count=1 ./...
)
(
  cd "$scratch/fixture-replay"
  go mod edit -replace github.com/quic-go/quic-go=../dependency
  go vet ./...
  go test -count=1 ./...
  go build -o "$scratch/fixture-replay-qos-bundle.tmp" .
)
mv "$scratch/fixture-replay-qos-bundle.tmp" "$binary"
(cd "$here" && shasum -a 256 "${binary##*/}" "${sched_patch##*/}" q72_sched_bundle.go q72_sched_darwin.go q72_sched_other.go build.sh) >"$here/build.sha256"
echo "built $binary" >&2
cat "$here/build.sha256" >&2
