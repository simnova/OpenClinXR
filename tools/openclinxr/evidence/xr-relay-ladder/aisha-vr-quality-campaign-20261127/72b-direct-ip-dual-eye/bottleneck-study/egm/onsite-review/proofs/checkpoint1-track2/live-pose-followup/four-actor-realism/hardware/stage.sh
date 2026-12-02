#!/bin/sh
# stage.sh — CPU-only staging for the hardware launch fix (hardware/ only).
# Fixes the harness wrong-path bug: FOLLOWUP is hardware/../.. (= live-pose-followup).
# Uses the parent exact-anchor applier (four-actor-realism/apply-overlay.mjs),
# no patch(1) retry. Sealed trees are read-only inputs; sealed untouched verified.
# Layout (under the per-checkout temporary directory):
#   mac-lane/ward/{ward-server.mjs,ward.mjs.4,ward.mjs(+1 symlinks),hook}
#   mac-lane/viewer -> sealed 72b viewer (source viewer symlink)
#   live/{ward-encoded.mjs,ward-encoded-driver.js} (private witness copy)
#   native/{quest-direct-server.mjs,quest-direct.mjs.4,hook}
set -eu
HW=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
case "$FOLLOWUP" in
  */live-pose-followup) ;;
  *) echo "stage.sh: FOLLOWUP resolve drift: $FOLLOWUP (want */live-pose-followup)" >&2; exit 2 ;;
esac
FOUR_ACTOR=$(CDPATH= cd -- "$HW/.." && pwd)
SEALED_SRC=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127
SEALED_REPO=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr
SEALED72=$SEALED_SRC/72b-direct-ip-dual-eye
SEALED71=$SEALED_SRC/71-quest3-max-reference
HOOK=$FOUR_ACTOR/four-actor-clone-hook.mjs
APPLIER=$FOUR_ACTOR/apply-overlay.mjs
STOCK_LIVE=$FOLLOWUP/ward-encoded/live
STOCK_TRANSPORT=$FOLLOWUP/ward-encoded/transport
STOCK_FAULT=$FOLLOWUP/timeout-recovery/launch-fault.sh
STOCK_LADDER=$FOLLOWUP/ward-live/integrated/run-ward-ladder.py
STOCK_LAUNCH=$FOLLOWUP/ward-encoded/launch-encoded.sh
PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
NAT=$PRIV/native

for f in "$HOOK" "$APPLIER" \
    "$SEALED72/ward/ward-server.mjs" "$SEALED72/ward/ward.mjs" \
    "$SEALED72/ward/ward.html" "$SEALED72/ward/ward-pins.json" \
    "$SEALED72/viewer/q72-viewer.mjs" \
    "$SEALED71/candidate/quest-direct-server.mjs" \
    "$SEALED71/candidate/quest-direct.mjs" \
    "$STOCK_LIVE/ward-encoded.mjs" "$STOCK_LIVE/ward-encoded-driver.js" \
    "$STOCK_TRANSPORT/launch.sh" "$STOCK_FAULT" "$STOCK_LADDER" "$STOCK_LAUNCH"; do
  [ -f "$f" ] || { echo "stage.sh: missing input: $f" >&2; exit 2; }
done
command -v realpath >/dev/null 2>&1 || { echo "realpath required" >&2; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo "python3 required" >&2; exit 2; }
command -v node >/dev/null 2>&1 || { echo "node required" >&2; exit 2; }

SEAL_LIST=$(mktemp); SEAL_SUM_BEFORE=$(mktemp)
find "$SEALED72/ward" "$SEALED71/candidate" -type f | sort > "$SEAL_LIST"
xargs shasum -a 256 < "$SEAL_LIST" > "$SEAL_SUM_BEFORE"

rm -rf "$PRIV"
mkdir -p "$MAC/ward" "$LIVE" "$NAT"

# ---- Mac lane: ward overlay and the viewer files consumed by the runner ----
mkdir -p "$MAC/viewer"
for viewer in index.html q72-viewer.mjs q72-wire.mjs q72-reproject.mjs q72-wgpu-live-probe.mjs; do
  ln -s "$SEALED72/viewer/$viewer" "$MAC/viewer/$viewer"
done
ln -s "$SEALED72/ward/ward.html" "$MAC/ward/ward.html"
ln -s "$SEALED72/ward/ward-pins.json" "$MAC/ward/ward-pins.json"
ln -s "$HOOK" "$MAC/ward/four-actor-clone-hook.mjs"
ln -s "$SEALED72/ward/ward.mjs" "$MAC/ward/ward.mjs.1"
cp "$SEALED72/ward/ward.mjs" "$MAC/ward/ward.mjs.4"
cp "$SEALED71/candidate/quest-direct.mjs" "$NAT/quest-direct.mjs.4"
ln -s "$SEALED71/candidate/quest-direct.mjs" "$NAT/quest-direct.mjs.1"
node "$APPLIER" --apply --ward "$MAC/ward/ward.mjs.4" --quest "$NAT/quest-direct.mjs.4" >/dev/null
for f in "$MAC/ward/ward.mjs.4" "$NAT/quest-direct.mjs.4"; do
  C=$(mktemp /tmp/hw-check-XXXXXX.mjs); cp "$f" "$C"; node --check "$C"; rm -f "$C"
done
cmp -s "$MAC/ward/ward.mjs.4" "$SEALED72/ward/ward.mjs" \
  && { echo "stage.sh: ward.mjs.4 has no delta" >&2; exit 1; }
cmp -s "$NAT/quest-direct.mjs.4" "$SEALED71/candidate/quest-direct.mjs" \
  && { echo "stage.sh: quest-direct.mjs.4 has no delta" >&2; exit 1; }

# Overlay ward-server: sealed bytes + CAMPAIGN env override (campaign PARENT
# of lane72b) + hook route only.
python3 - "$SEALED72/ward/ward-server.mjs" "$MAC/ward/ward-server.mjs" "$SEALED_REPO" <<'EOF'
import json
import sys
src = open(sys.argv[1]).read()
a1 = "const CAMPAIGN = path.dirname(JOB);"
assert src.count(a1) == 1, "ward CAMPAIGN anchor drift"
src = src.replace(a1, "const CAMPAIGN = process.env.WARD_SEALED_CAMPAIGN ?? path.dirname(JOB);")
a0 = "  let dir = HERE;"
assert src.count(a0) == 1, "ward repo lookup anchor drift"
src = src.replace(a0, "  let dir = " + json.dumps(sys.argv[3]) + ";")
a2 = "'/ward-pins.json': { file: path.join(HERE, 'ward-pins.json'), contentType: 'application/json' },"
assert src.count(a2) == 1, "ward MAP anchor drift"
src = src.replace(a2, a2 + "\n    '/four-actor-clone-hook.mjs': { file: path.join(HERE, 'four-actor-clone-hook.mjs'), contentType: 'text/javascript' },")
open(sys.argv[2], "w").write(src)
EOF
node --check "$MAC/ward/ward-server.mjs"

# ---- Private live copy: stock sender + witness (fourActor sampled at start) ----
cp "$STOCK_LIVE/ward-encoded.mjs" "$LIVE/ward-encoded.mjs"
cp "$STOCK_LIVE/ward-encoded-driver.js" "$LIVE/ward-encoded-driver.js"
python3 - "$LIVE/ward-encoded-driver.js" <<'EOF'
import sys
p = sys.argv[1]
src = open(p).read()
a1 = "    const stage = await window.lane72bWard.ready;"
assert src.count(a1) == 1, "driver ready anchor drift"
src = src.replace(a1, a1 + "\n    state.fourActor = stage.fourActor ?? null;")
a2 = """    const receipt = { t: 'ready', raster: stage.raster, eye: [eyeW, eyeH],
      canvas: [canvasEl.width | 0, canvasEl.height | 0], actorSha256: actorSha,
      actualSamples: 4, route: stage.route || null, codec: chosen,
      bitrateMbpsPerEye: state.bitrateMbps, pairPath: state.pairPath };"""
assert src.count(a2) == 1, "driver receipt anchor drift"
src = src.replace(a2, a2.replace("pairPath: state.pairPath };",
      "pairPath: state.pairPath, fourActor: state.fourActor };"))
open(p, "w").write(src)
EOF
node --check "$LIVE/ward-encoded-driver.js"
node --check "$LIVE/ward-encoded.mjs"
grep -q "state.fourActor" "$LIVE/ward-encoded-driver.js" || { echo "witness patch missing" >&2; exit 1; }

# ---- Native overlay server: HERE stays pinned to the sealed candidate;
# only the page + hook resolve to this overlay dir. ----
ln -s "$HOOK" "$NAT/four-actor-clone-hook.mjs"
python3 - "$SEALED71/candidate/quest-direct-server.mjs" "$NAT/quest-direct-server.mjs" "$SEALED71/candidate" "$NAT" <<'EOF'
import sys
src = open(sys.argv[1]).read()
sealed, over, dest = sys.argv[3], sys.argv[4], sys.argv[2]
h = "const HERE = path.dirname(fileURLToPath(import.meta.url));"
assert src.count(h) == 1, "quest HERE anchor drift"
src = src.replace(h, "const HERE = %r;\nconst OVERLAY = %r;" % (sealed, over))
a1 = "'/quest-direct.mjs': path.join(HERE, 'quest-direct.mjs'),"
assert src.count(a1) == 1, "quest page anchor drift"
src = src.replace(a1, "'/quest-direct.mjs': path.join(OVERLAY, 'quest-direct.mjs'),")
a2 = "'/aa-second-actor.mjs': path.join(HERE, 'aa-second-actor.mjs'),"
assert src.count(a2) == 1, "quest aa-second-actor anchor drift"
src = src.replace(a2, a2 + "\n  '/four-actor-clone-hook.mjs': path.join(OVERLAY, 'four-actor-clone-hook.mjs'),")
open(dest, "w").write(src)
EOF
node --check "$NAT/quest-direct-server.mjs"
grep -q "const OVERLAY" "$NAT/quest-direct-server.mjs" || { echo "native overlay anchor missing" >&2; exit 1; }
grep -q "OVERLAY, 'quest-direct.mjs'" "$NAT/quest-direct-server.mjs" || { echo "native page pin drift" >&2; exit 1; }
[ -x "$STOCK_TRANSPORT/build/ward-encoded-gateway" ] || echo "note: gateway binary absent; coordinator builds via transport/build.sh"

# ---- Containment + sealed-untouched ----
for l in "$MAC/viewer/"* "$MAC/ward/ward.html" "$MAC/ward/ward-pins.json" \
    "$MAC/ward/ward.mjs.1" "$MAC/ward/four-actor-clone-hook.mjs" \
    "$NAT/quest-direct.mjs.1" "$NAT/four-actor-clone-hook.mjs"; do
  t=$(realpath "$l")
  case "$t" in
    "$SEALED_SRC"/*|"$SEALED_REPO"/*|"$FOUR_ACTOR"/*) ;;
    *) echo "symlink escapes sealed/four-actor roots: $l -> $t" >&2; exit 1 ;;
  esac
done
SEAL_SUM_AFTER=$(mktemp)
xargs shasum -a 256 < "$SEAL_LIST" > "$SEAL_SUM_AFTER"
cmp -s "$SEAL_SUM_BEFORE" "$SEAL_SUM_AFTER" || { echo "sealed tree mutated" >&2; exit 1; }
echo "staged: $PRIV (mac + live-witness + native), sealed untouched"
echo "FOLLOWUP=$FOLLOWUP"
