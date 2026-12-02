#!/bin/sh
# run-matched-actor-ab.sh — matched A/B for a real second actor (Kevin).
# Writes ONLY under source-profile/realism-actor-tier/ (+ per-job TMPDIR).
# The offline worker MUST NOT run the device arms — use --cpu-preflight only
# (syntax + anchor audit + blob-pin + synthetic matched fixture on private
# temp copies; no shared-lane stage, no server, no device).
# Serial headset use when the coordinator runs it; stock cleanup via
# run-ward-ladder.py; one startup retry per arm. Shell has no eval.
#
# Arms (same fixture, one change at a time):
#   actors4-stock  baseline:  4x Aisha (A + B/C/D clones), ?edge=both.
#   actors4-kevin  treatment: 3x Aisha (A + B/C) + Kevin in slot D at the
#                  SAME D transform, ?edge=both, same hair/brows/lashes on
#                  Aisha, same live shadows/4x/raster/timing.
# Both arms: 1792x1792/eye, 4x requested, 12Mbps/eye, 90Hz request, exact30
# (queue3 + rxMatch + age30 + fastSubmitIndex), depth2, full live shadows
# 2048 stride2, dense-motion, 32s dwell, off-head proof.
#
# Reuse (no duplicate app/transport): hardware/stage.sh stages the private
# mac-lane + live witness copy; instrument/apply-timing-overlay.mjs provides
# the timed driver/mjs overlays; four-actor/apply-overlay.mjs provides the
# stock ward/quest page overlay this applier layers the Kevin seam onto.
#
# Usage:
#   sh run-matched-actor-ab.sh --cpu-preflight
#   sh run-matched-actor-ab.sh [actors4-stock actors4-kevin]   # coordinator, owns device
#   sh run-matched-actor-ab.sh actors4-kevin                   # one-arm (serialize device)
set -eu
HARNESS=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$HARNESS/../.." && pwd)
HW=$FOUR_ACTOR/hardware
INSTR=$HARNESS/../instrument
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
SEALED_CAMPAIGN=${SEALED_CAMPAIGN:-/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127}
SEALED_WARD=$SEALED_CAMPAIGN/72b-direct-ip-dual-eye/ward/ward.mjs
SEALED_QUEST=$SEALED_CAMPAIGN/71-quest3-max-reference/candidate/quest-direct.mjs
RUNTIME_MOD=$HARNESS/pinned-matched-runtime.mjs
CHECK_MOD=$HARNESS/matched-actor-cpu-check.mjs
APPLIER=$HARNESS/apply-matched-overlay.mjs
FOUR_APPLIER=$FOUR_ACTOR/apply-overlay.mjs
TIMING_APPLIER=$INSTR/apply-timing-overlay.mjs

JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-matched-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

if [ "${1:-}" = "--cpu-preflight" ]; then
  echo "matched preflight: syntax + anchor audit + pin + synthetic fixture (no device, no shared lanes)"
  node --check "$RUNTIME_MOD"
  node --check "$CHECK_MOD"
  node --check "$APPLIER"
  sh -n "$HARNESS/run-matched-actor-ab.sh"
  node --check "$TIMING_APPLIER"
  [ -f "$SEALED_WARD" ] && [ -f "$SEALED_QUEST" ] && [ -f "$FOUR_APPLIER" ] || { echo "missing sealed input" >&2; exit 2; }
  # Reconstruct ward.mjs.4 exactly as stage.sh would, in private temp only.
  cp "$SEALED_WARD" "$JOB_TMP/ward.mjs.4"
  cp "$SEALED_QUEST" "$JOB_TMP/quest-direct.mjs.4"
  node "$FOUR_APPLIER" --apply --ward "$JOB_TMP/ward.mjs.4" --quest "$JOB_TMP/quest-direct.mjs.4" >/dev/null
  node "$APPLIER" --check --in "$JOB_TMP/ward.mjs.4"
  node "$APPLIER" --mode stock --in "$JOB_TMP/ward.mjs.4" --out "$JOB_TMP/ward.mjs.stock"
  node "$APPLIER" --mode kevin --in "$JOB_TMP/ward.mjs.4" --out "$JOB_TMP/ward.mjs.kevin"
  cp "$JOB_TMP/ward.mjs.stock" "$JOB_TMP/ward.mjs.stock.check.mjs"
  cp "$JOB_TMP/ward.mjs.kevin" "$JOB_TMP/ward.mjs.kevin.check.mjs"
  node --check "$JOB_TMP/ward.mjs.stock.check.mjs"
  node --check "$JOB_TMP/ward.mjs.kevin.check.mjs"
  [ "$(grep -c "MATCHED-KEVIN-V1" "$JOB_TMP/ward.mjs.stock")" = "0" ] || { echo "stock flag drift" >&2; exit 1; }
  [ "$(grep -c "MATCHED-KEVIN-V1" "$JOB_TMP/ward.mjs.kevin")" = "3" ] || { echo "kevin flag drift" >&2; exit 1; }
  grep -q "await preloadKevin({ GLTFLoader, url: '/kevin-full.glb' })" "$JOB_TMP/ward.mjs.kevin" || { echo "kevin preload seam lost" >&2; exit 1; }
  grep -q "mode: 'kevin'" "$JOB_TMP/ward.mjs.kevin" || { echo "kevin hook mode lost" >&2; exit 1; }
  if grep -q "makeMatchedActorClone\|preloadKevin\|kevin-full" "$JOB_TMP/ward.mjs.stock"; then echo "stock contaminated" >&2; exit 1; fi
  for f in "$JOB_TMP/ward.mjs.stock" "$JOB_TMP/ward.mjs.kevin"; do
    grep -q "antialias: true," "$f" || { echo "AA setting drift in $f" >&2; exit 1; }
    grep -q "scene.applyDetailProfile('high');" "$f" || { echo "detail setting drift in $f" >&2; exit 1; }
    grep -q "scene.applySourceAA(4);" "$f" || { echo "sourceAA setting drift in $f" >&2; exit 1; }
    grep -q "configureShadows(2048, 2, false)" "$f" || { echo "shadow setting drift in $f" >&2; exit 1; }
    grep -q "cloneActor: (o) => fourActor(o)" "$f" || { echo "four-actor hook drift in $f" >&2; exit 1; }
    grep -q "fourActor: scene.actorStudy" "$f" || { echo "receipt drift in $f" >&2; exit 1; }
  done
  # Full CPU proof: pin hash (streamed git objects) + synthetic matched A/B.
  node "$CHECK_MOD" --json "$JOB_TMP/matched-receipt.json"
  echo "MATCHED_CPU_PREFLIGHT_OK"
  exit 0
fi

SOURCE_ONLY=0
if [ "${1:-}" = "--source-only" ]; then SOURCE_ONLY=1; shift; fi
ARMS="actors4-stock actors4-kevin"
if [ "$#" -gt 0 ]; then
  ARMS=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      actors4-stock|actors4-kevin) ARMS="$ARMS $1" ;;
      *) echo "unknown arm $1 (want actors4-stock|actors4-kevin)" >&2; exit 2 ;;
    esac
    shift
  done
  ARMS=$(echo "$ARMS" | sed 's/^ //')
fi
echo "matched=$HARNESS job_tmp=$JOB_TMP arms=$ARMS"

mkdir -p "$JOB_TMP/stage"
export TMPDIR="$JOB_TMP/stage"
sh "$HW/stage.sh"
PRIV="${TMPDIR:-/tmp}/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
LIVE=$PRIV/live
[ -d "$MAC/ward" ] && [ -f "$LIVE/ward-encoded-driver.js" ] || { echo "stage failed" >&2; exit 1; }

# Timed overlays (private, per-job) — same instrument pattern as run-source-profile.sh.
if [ "$SOURCE_ONLY" = 0 ]; then
mkdir -p "$JOB_TMP/timed"
cp "$LIVE/ward-encoded.mjs" "$JOB_TMP/timed/ward-encoded.mjs.stock"
cp "$LIVE/ward-encoded-driver.js" "$JOB_TMP/timed/ward-encoded-driver.js.stock"
node "$TIMING_APPLIER" --in "$LIVE/ward-encoded-driver.js" --out "$JOB_TMP/timed/ward-encoded-driver.js"
node "$TIMING_APPLIER" --mjs-in "$LIVE/ward-encoded.mjs" --mjs-out "$JOB_TMP/timed/ward-encoded.mjs"
node --check "$JOB_TMP/timed/ward-encoded-driver.js"
node --check "$JOB_TMP/timed/ward-encoded.mjs"
fi

# Matched ward pages (private, per-job): stock passthrough + kevin seam.
node "$APPLIER" --mode stock --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.stock"
node "$APPLIER" --mode kevin --in "$MAC/ward/ward.mjs.4" --out "$JOB_TMP/ward.mjs.kevin"
cp "$JOB_TMP/ward.mjs.stock" "$JOB_TMP/ward.mjs.stock.check.mjs"
cp "$JOB_TMP/ward.mjs.kevin" "$JOB_TMP/ward.mjs.kevin.check.mjs"
node --check "$JOB_TMP/ward.mjs.stock.check.mjs"
node --check "$JOB_TMP/ward.mjs.kevin.check.mjs"

# Kevin bytes: materialize from the pinned commit into the private lane only
# (per-job TMPDIR stage, hash-verified, never vendored into the repo).
KEVIN_COMMIT=$(node --input-type=module -e "import * as m from 'file://$HARNESS/pinned-matched-runtime.mjs'; console.log(m.KEVIN_PIN.commit)")
KEVIN_PATH=$(node --input-type=module -e "import * as m from 'file://$HARNESS/pinned-matched-runtime.mjs'; console.log(m.KEVIN_PIN.path)")
KEVIN_SHA=$(node --input-type=module -e "import * as m from 'file://$HARNESS/pinned-matched-runtime.mjs'; console.log(m.KEVIN_PIN.sha256)")
git -C "$HARNESS" show "$KEVIN_COMMIT:$KEVIN_PATH" > "$JOB_TMP/kevin-full.glb"
[ "$(shasum -a 256 "$JOB_TMP/kevin-full.glb" | cut -d' ' -f1)" = "$KEVIN_SHA" ] || { echo "kevin hash mismatch" >&2; exit 1; }
cp "$JOB_TMP/kevin-full.glb" "$MAC/ward/kevin-full.glb"
cp "$RUNTIME_MOD" "$MAC/ward/pinned-matched-runtime.mjs"
node --check "$MAC/ward/pinned-matched-runtime.mjs"
python3 - "$MAC/ward/ward-server.mjs" <<'EOF'
import sys
p = sys.argv[1]
src = open(p).read()
a = "'/four-actor-clone-hook.mjs': { file: path.join(HERE, 'four-actor-clone-hook.mjs'), contentType: 'text/javascript' },"
assert src.count(a) == 1, "matched route anchor drift"
src = src.replace(a, a + "\n    '/pinned-matched-runtime.mjs': { file: path.join(HERE, 'pinned-matched-runtime.mjs'), contentType: 'text/javascript' },")
open(p, "w").write(src)
EOF
node --check "$MAC/ward/ward-server.mjs"
grep -q "'/pinned-matched-runtime.mjs'" "$MAC/ward/ward-server.mjs" || { echo "route patch missing" >&2; exit 1; }
python3 - "$MAC/ward/ward-server.mjs" <<'EOF'
import sys
p = sys.argv[1]
src = open(p).read()
a = "'/aisha-coverage-cards.glb':"
assert src.count(a) == 1, "matched actor route anchor drift"
add = "    '/kevin-full.glb': { file: path.join(HERE, 'kevin-full.glb'), contentType: 'model/gltf-binary' },\n"
assert '/kevin-full.glb' not in src, "kevin route already present"
src = src.replace(a, add + a)
open(p, "w").write(src)
EOF
node --check "$MAC/ward/ward-server.mjs"
grep -q "'/kevin-full.glb'" "$MAC/ward/ward-server.mjs" || { echo "kevin route missing" >&2; exit 1; }

if [ "$SOURCE_ONLY" = 1 ]; then
  sh "$HARNESS/../skeleton/harness/stage-shared-ward.sh" "$MAC"
  python3 - "$JOB_TMP/ward.mjs.stock" "$JOB_TMP/ward.mjs.kevin" <<'PYWRAP'
from pathlib import Path
import os, re, sys
for f in sys.argv[1:]:
    p = Path(f)
    s = p.read_text()
    hook = r"^  const fourActor = (make(?:FourActorClone|MatchedActorClone)\([^;]+\));"
    s, n = re.subn(hook, lambda m: "  const fourActor = withIntraActorSkeletonShare(" + m.group(1) + ");", s, flags=re.M)
    assert n == 1, f"clone hook drift in {f}"
    witness = "    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },"
    assert s.count(witness) == 1, "matched census anchor drift"
    s = s.replace(witness, """    fourActor: (() => {
      const actors = scene.actorStudy();
      const roots = ['Aisha', ...actors.clones.map(clone => clone.name)];
      const all = new Set();
      const counts = {};
      for (const name of roots) {
        const root = scene.threeScene.getObjectByName(name);
        if (!root) throw Error('missing measured actor root ' + name);
        const skels = new Set();
        root.traverse(mesh => { if (mesh.isSkinnedMesh && mesh.skeleton) skels.add(mesh.skeleton); });
        counts[name] = skels.size;
        for (const skel of skels) all.add(skel);
      }
      return {...actors, skeletonWitness: {perActorSkeletonCounts: counts, totalUniqueSkeletons: all.size}};
    })(),""")
    imports = "withIntraActorSkeletonShare"
    if os.environ.get("ACTOR_SHARE_OWN") == "1" and "MATCHED-KEVIN-V1" in s:
        anchor = "kevinClip: kevinStore.kevinClip, mode: 'kevin'"
        assert s.count(anchor) == 1, "replacement dedupe anchor drift"
        s = s.replace(anchor, anchor + ", dedupeReplacement: dedupeIntraActorSkeletons")
        imports += ", dedupeIntraActorSkeletons"
    if os.environ.get("ACTOR_PIN_CLONES") == "1" and "MATCHED-KEVIN-V1" in s:
        anchor = "mode: 'kevin'"
        assert s.count(anchor) == 1, "fixed clone time anchor drift"
        s = s.replace(anchor, anchor + ", freezeAtPhase: true")
    p.write_text("import { " + imports + " } from '/skeleton-share.mjs';\n" + s)
PYWRAP
fi

run_arm() {
  label=$1; wardfile=$2
  cp "$wardfile" "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward.mjs"
  node --check "$MAC/ward/ward-server.mjs"
  grep -q "fourActor" "$MAC/ward/ward.mjs" || { echo "four-actor base lost in $label" >&2; exit 1; }
  case "$label" in
    *-kevin) grep -q "MATCHED-KEVIN-V1" "$MAC/ward/ward.mjs" || { echo "kevin seam missing in $label" >&2; exit 1; } ;;
    *-stock) if grep -q "MATCHED-KEVIN-V1"; then echo "control contaminated in $label" >&2; exit 1; fi < "$MAC/ward/ward.mjs" ;;
  esac
  OUT=$EVIDENCE/runs/$label
  mkdir -p "$EVIDENCE/runs" "$EVIDENCE/logs"
  mkdir "$OUT"
  if [ "$SOURCE_ONLY" = 1 ]; then
    export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
    CAMERA=${ACTOR_VIEWS_JSON:-"$HARNESS/../visual-lab/review-local/floor-live.json"}
    for pose in a b; do
      case "$pose" in a) yaw=0; body=1.9; speech=1.1; frame=1002 ;; b) yaw=4; body=2.5; speech=1.8; frame=1004 ;; esac
      node "$HARNESS/../visual-lab/quality-shot.mjs" --ward-server "$MAC/ward/ward-server.mjs" \
        --body-time "$body" --speech-time "$speech" --yaw-deg "$yaw" --warm-draws 6 \
        --frame "$frame" --pose "$pose" --label "$label" --out-dir "$OUT" \
        --raster 1792x1792 --views-json "$CAMERA"
      [ "${ACTOR_PIN_CLONES:-0}" != 1 ] || continue
      node "$HARNESS/../supersample-source/cost-lab/cost-shot.mjs" --ward-server "$MAC/ward/ward-server.mjs" \
        --body-time "$body" --speech-time "$speech" --yaw-deg "$yaw" --warm-draws 6 \
        --draws 40 --gpu-every 2 --frame "$frame" --pose "$pose" --label "$label" \
        --out-dir "$OUT/cost" --raster 1792x1792 --views-json "$CAMERA"
    done
    return
  fi
  attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label attempt=$attempt wardfile=$(basename "$wardfile") ==="
    ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
      export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
      export Q72_FAULT_GWDIR="$FOLLOWUP/ward-encoded/transport"
      export Q72_FAULT_MJSDIR="$JOB_TMP/timed"
      export Q72_WARD_DIAGNOSTIC_OUTPUT="$OUT"
      export Q72_WARD_DIAGNOSTIC_PATCH="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch"
      export Q72_WARD_TRACE_DECODE=1
      export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
      export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
      export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
      unset Q72_WARD_ENCODE_DEPTH Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40
      python3 "$FOLLOWUP/ward-live/integrated/run-ward-ladder.py" \
        "$FOLLOWUP" "$MAC" --rates 90 --bitrate 12 --dwell 32 --batch-max-sec 140
    ) > "$EVIDENCE/logs/$label.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
    echo "arm $label attempt $attempt rc=$rc (log $EVIDENCE/logs/$label.attempt$attempt.log)"
    if [ "$rc" -eq 0 ]; then break; fi
    if [ "$attempt" -ge 2 ]; then echo "arm $label failed after retry" >&2; return "$rc"; fi
    sleep 5
  done
}

EVIDENCE="$HARNESS/run-$(date -u +%Y%m%dT%H%M%SZ)-$$"
for arm in $ARMS; do
  case "$arm" in
    actors4-stock) run_arm "$arm" "$JOB_TMP/ward.mjs.stock" ;;
    actors4-kevin) run_arm "$arm" "$JOB_TMP/ward.mjs.kevin" ;;
  esac
done

if [ "$SOURCE_ONLY" = 1 ]; then
  echo "matched source-only result: $EVIDENCE"
  exit 0
fi

# Compact result: batch paths + matched evidence where the ladder schema carries it.
SUMMARY=$EVIDENCE/logs/ab-summary.json
python3 - "$EVIDENCE" "$ARMS" "$SUMMARY" <<'EOF' || echo "summary advisory only (see batch paths above)"
import json, pathlib, sys
harness, arms, out = pathlib.Path(sys.argv[1]), sys.argv[2].split(), pathlib.Path(sys.argv[3])
rows = []
for label in arms:
    d = harness / "runs" / label
    row = {"arm": label, "out": str(d)}
    blobs = []
    if d.is_dir():
        for p in sorted(d.rglob("*.json")):
            try:
                blobs.append((str(p), json.loads(p.read_text())))
            except Exception:
                pass
    found = {}
    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ("fourActor", "srcTiming"):
                    found[k] = v
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    for _, b in blobs:
        walk(b)
    row["files"] = len(blobs)
    for k in ("fourActor", "srcTiming"):
        if k in found:
            row[k] = found[k]
    rows.append(row)
out.write_text(json.dumps({"scope": "matched-actor-actual-ab", "arms": rows}, indent=1) + "\n")
print(json.dumps({"scope": "matched-actor-actual-ab", "arms": rows}, indent=1))
EOF

echo "done arms=$ARMS"
echo "batches under $EVIDENCE/runs/ logs under $EVIDENCE/logs/ summary $SUMMARY"
echo "near-optical capture (coordinator, after ladder): browser-own capture-eye on each arm batch at the same pose (?edge=both both arms); compare actorCount witness + distinct geometry/material census + shadow casters + fresh stereo rate before any promotion"
