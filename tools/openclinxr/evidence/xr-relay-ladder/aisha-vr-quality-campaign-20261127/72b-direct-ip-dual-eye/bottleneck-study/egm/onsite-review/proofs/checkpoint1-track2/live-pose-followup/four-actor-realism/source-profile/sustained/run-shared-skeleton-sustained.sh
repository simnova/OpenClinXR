#!/bin/sh
# Stage the experimentally verified shared-skeleton Ward for one 120 s arm.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROFILE=$(CDPATH= cd -- "$HERE/.." && pwd)
HW=$(CDPATH= cd -- "$PROFILE/../hardware" && pwd)
JOB=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-shared-sustained-XXXXXX")
trap 'rm -rf "$JOB"' EXIT
trap 'exit 130' INT TERM
export TMPDIR="$JOB"
sh "$HW/stage.sh"
private="$JOB/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
mac="$private/mac-lane"
variant="$JOB/shared-ward.mjs"
node "$PROFILE/skeleton/harness/apply-skeleton-overlay.mjs" --mode share \
  --in "$mac/ward/ward.mjs.4" --out "$variant"
cp "$PROFILE/skeleton/skeleton-share.mjs" "$mac/ward/skeleton-share.mjs"
python3 - "$mac/ward/ward-server.mjs" <<'PY'
from pathlib import Path
import sys
path=Path(sys.argv[1])
source=path.read_text()
anchor="    '/four-actor-clone-hook.mjs':"
assert source.count(anchor)==1
route="    '/skeleton-share.mjs': { file: path.join(HERE, 'skeleton-share.mjs'), contentType: 'text/javascript' },\n"
path.write_text(source.replace(anchor,route+anchor))
PY
node --check "$variant"
node --check "$mac/ward/ward-server.mjs"
sh "$HERE/run-sustained.sh" --lane "$mac" --mjsdir "$private/live" \
  --ward-mjs "$variant" --label "skeleton-share-$(date -u +%Y%m%dT%H%M%SZ)"
