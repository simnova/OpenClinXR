#!/bin/sh
# Install the already-qualified shared skeleton overlay in a private Ward stage.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$#" -eq 1 ] || { echo 'usage: stage-shared-ward.sh PRIVATE_MAC_LANE' >&2; exit 2; }
WARD=$1/ward
[ -f "$WARD/ward.mjs.4" ] && [ -f "$WARD/ward-server.mjs" ] ||
  { echo 'private four-actor Ward stage missing' >&2; exit 2; }
[ ! -L "$WARD/ward-server.mjs" ] || { echo 'private Ward server must not be a symlink' >&2; exit 2; }
node "$HERE/apply-skeleton-overlay.mjs" --mode share \
  --in "$WARD/ward.mjs.4" --out "$WARD/ward-shared.private.mjs"
cp "$HERE/../skeleton-share.mjs" "$WARD/skeleton-share.mjs"
python3 - "$WARD/ward-server.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
anchor = "    '/four-actor-clone-hook.mjs':"
entry = "    '/skeleton-share.mjs': { file: path.join(HERE, 'skeleton-share.mjs'), contentType: 'text/javascript' },\n"
assert s.count(anchor) == 1, "private server route drift"
if entry not in s:
    p.write_text(s.replace(anchor, entry + anchor))
PY
node --check "$WARD/ward-server.mjs"
node --check "$WARD/ward-shared.private.mjs"
if [ -L "$WARD/ward.mjs" ]; then unlink "$WARD/ward.mjs"; fi
mv "$WARD/ward-shared.private.mjs" "$WARD/ward.mjs"
