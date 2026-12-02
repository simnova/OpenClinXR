#!/bin/sh
# run-split-live.sh — REAL compose-and-run for render-split live arms.
# Replaces run-render-split.sh --with-device (which only printed commands).
#
# Arms (exactly two, short): actors1-split, actors4-split.
# Exact profile: 90 Hz, 1792x1792/eye 4x, 12 Mbps/eye, queue3 + rxMatch +
#   age30 + fastSubmitIndex, shadow 2048 stride2 (sealed, unchanged),
#   --dwell 32. Uses run-ward-ladder.py controlled paths.
# Writes ONLY under source-profile/render-split/live/ (+ per-job temp).
# Sealed trees read-only; shared instrument runner/source never patched.
#
# Device gate: requires live/device-granted.txt (coordinator-created).
#   Optical worker owns hardware until that file exists.
# Retry: one bounded retry per arm, ONLY after acute setup repair
#   (missing staged lane, overlay anchor drift, ward-not-ready with zero
#   useful data). Pacing/coverage failures never retry.
# Stop: after the two short arms, release controls and document.
set -eu
SPLIT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
FOUR_ACTOR=$(CDPATH= cd -- "$SPLIT/../.." && pwd)
HW=$FOUR_ACTOR/hardware
FOLLOWUP=$(CDPATH= cd -- "$HW/../.." && pwd)
INSTR=$SPLIT/../instrument
LIVE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "$FOLLOWUP" in
  */live-pose-followup) ;;
  *) echo "run-split-live.sh: FOLLOWUP resolve drift: $FOLLOWUP" >&2; exit 2 ;;
esac
[ -f "$LIVE_DIR/device-granted.txt" ] || {
  echo "run-split-live.sh: REFUSED — no device grant ($LIVE_DIR/device-granted.txt missing)." >&2
  echo "Optical worker owns hardware until coordinator creates the grant file." >&2
  exit 3
}

SEALED_CAMPAIGN=/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127
SEALED72=$SEALED_CAMPAIGN/72b-direct-ip-dual-eye

# Private per-run temp. stage.sh derives PRIV from TMPDIR; export first so the
# staged lane never lands in shared space.
RUN_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-split-live-XXXXXX")
export TMPDIR="$RUN_TMP"
PRIV="$RUN_TMP/openclinxr-four-actor-$(printf '%s' "$HW" | shasum -a 256 | cut -c1-16)"
MAC=$PRIV/mac-lane
NAT=$PRIV/native
JOB_TMP=$(mktemp -d "$RUN_TMP/split-job-XXXXXX")
SPLIT_MJS=$JOB_TMP/split-live
LOGS=$LIVE_DIR/logs
RUNS=$LIVE_DIR/runs
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM

echo "split_live job_tmp=$JOB_TMP priv=$PRIV"

for f in "$HW/stage.sh" "$INSTR/apply-timing-overlay.mjs" \
    "$SPLIT/apply-render-split-overlay.mjs" "$SPLIT/analyze-render-split.py" \
    "$FOLLOWUP/ward-live/integrated/run-ward-ladder.py" \
    "$FOLLOWUP/timeout-recovery/launch-fault.sh"; do
  [ -f "$f" ] || { echo "run-split-live.sh: missing input: $f" >&2; exit 2; }
done
command -v node >/dev/null 2>&1 || { echo "node required" >&2; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo "python3 required" >&2; exit 2; }

check_mjs() {
  # node --check keys module type off the file extension; the staged ward
  # copies are named ward.mjs.1/.4, so check via a .mjs-suffixed temp copy.
  # Reads only; never writes through symlinks (callers pass real files).
  c=$(mktemp "$RUN_TMP/hw-check-XXXXXX.mjs")
  cp "$1" "$c"
  node --check "$c"
  rm -f "$c"
}

stage_and_compose() {
  sh "$HW/stage.sh" >&2
  [ -d "$MAC/ward" ] && [ -f "$PRIV/live/ward-encoded-driver.js" ] || {
    echo "run-split-live.sh: stage failed" >&2; return 1
  }
  # ward.mjs.1 is a SYMLINK to sealed bytes — never write through it.
  # Materialize a private real file, then apply the split probe only
  # (1-actor arm stays stock scene + split probe; no four-actor overlay).
  if [ -L "$MAC/ward/ward.mjs.1" ]; then
    rm "$MAC/ward/ward.mjs.1"
    cp "$SEALED72/ward/ward.mjs" "$MAC/ward/ward.mjs.1"
  fi
  for f in "$MAC/ward/ward.mjs.1" "$MAC/ward/ward.mjs.4"; do
    [ -L "$f" ] && { echo "run-split-live.sh: refusing symlink write: $f" >&2; return 1; }
  done
  node "$SPLIT/apply-render-split-overlay.mjs" \
    --ward-in "$MAC/ward/ward.mjs.1" --ward-out "$MAC/ward/ward.mjs.1" >&2
  node "$SPLIT/apply-render-split-overlay.mjs" \
    --ward-in "$MAC/ward/ward.mjs.4" --ward-out "$MAC/ward/ward.mjs.4" >&2
  node --check "$MAC/ward/ward-server.mjs"
  check_mjs "$MAC/ward/ward.mjs.1"
  check_mjs "$MAC/ward/ward.mjs.4"
  grep -q "WARD_SPLIT" "$MAC/ward/ward.mjs.1" || return 1
  grep -q "WARD_SPLIT" "$MAC/ward/ward.mjs.4" || return 1
  grep -q "fourActor" "$MAC/ward/ward.mjs.4" || {
    echo "run-split-live.sh: four-actor overlay lost on .4" >&2; return 1
  }

  # Live sender modules: timed overlay first, then split overlay, in the
  # per-job controlled dir (correct names: Q72_FAULT_MJSDIR contract).
  mkdir -p "$SPLIT_MJS"
  cp "$PRIV/live/ward-encoded-driver.js" "$SPLIT_MJS/ward-encoded-driver.js.stock"
  cp "$PRIV/live/ward-encoded.mjs" "$SPLIT_MJS/ward-encoded.mjs.stock"
  node "$INSTR/apply-timing-overlay.mjs" \
    --in "$SPLIT_MJS/ward-encoded-driver.js.stock" \
    --out "$SPLIT_MJS/ward-encoded-driver.js.timed"
  node "$INSTR/apply-timing-overlay.mjs" \
    --mjs-in "$SPLIT_MJS/ward-encoded.mjs.stock" \
    --mjs-out "$SPLIT_MJS/ward-encoded.mjs.timed"
  node "$SPLIT/apply-render-split-overlay.mjs" \
    --driver-in "$SPLIT_MJS/ward-encoded-driver.js.timed" \
    --driver-out "$SPLIT_MJS/ward-encoded-driver.js" \
    --mjs-in "$SPLIT_MJS/ward-encoded.mjs.timed" \
    --mjs-out "$SPLIT_MJS/ward-encoded.mjs"
  node --check "$SPLIT_MJS/ward-encoded-driver.js"
  node --check "$SPLIT_MJS/ward-encoded.mjs"
  grep -q "__WARD_RENDER_SPLIT" "$SPLIT_MJS/ward-encoded-driver.js" || return 1
  grep -q "splitRecs: finalStatus.splitRecs" "$SPLIT_MJS/ward-encoded.mjs" || return 1
  echo "compose-ok driver=$(shasum -a 256 "$SPLIT_MJS/ward-encoded-driver.js" | cut -c1-12)"
}

run_arm() {
  label=$1; actors=$2
  case "$actors" in 1) ln -sf ward.mjs.1 "$MAC/ward/ward.mjs" ;;
    4) ln -sf ward.mjs.4 "$MAC/ward/ward.mjs" ;; *) echo "bad actors" >&2; exit 2 ;; esac
  node --check "$MAC/ward/ward-server.mjs"
  check_mjs "$MAC/ward/ward.mjs"
  [ "$(realpath "$MAC/ward/ward.mjs")" = "$(realpath "$MAC/ward/ward.mjs.$actors")" ] || {
    echo "run-split-live.sh: arm selection failed ($label)" >&2; return 1
  }
  OUT=$RUNS/$label
  mkdir -p "$RUNS" "$LOGS"
  rm -rf "$OUT"; mkdir -p "$OUT"
  attempt=0
  while [ "$attempt" -lt 2 ]; do
    attempt=$((attempt + 1))
    echo "=== arm $label actors=$actors attempt=$attempt mjsdir=$SPLIT_MJS ==="
    ( export WARD_SEALED_CAMPAIGN="$SEALED_CAMPAIGN"
      export Q72_WARD_DIAGNOSTIC_LAUNCH="$FOLLOWUP/timeout-recovery/launch-fault.sh"
      export Q72_FAULT_GWDIR="$FOLLOWUP/ward-encoded/transport"
      export Q72_FAULT_MJSDIR="$SPLIT_MJS"
      export Q72_WARD_DIAGNOSTIC_OUTPUT="$OUT"
      export Q72_WARD_DIAGNOSTIC_PATCH="$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch"
      export Q72_WARD_TRACE_DECODE=1
      export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
      export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
      export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
      unset Q72_WARD_ENCODE_DEPTH Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40
      python3 "$FOLLOWUP/ward-live/integrated/run-ward-ladder.py" \
        "$FOLLOWUP" "$MAC" --rates 90 --bitrate 12 --dwell 32 --batch-max-sec 140
    ) > "$LOGS/$label.attempt$attempt.log" 2>&1 && rc=0 || rc=$?
    echo "arm $label attempt $attempt rc=$rc (log $LOGS/$label.attempt$attempt.log)"
    [ "$rc" -eq 0 ] && return 0
    # Single bounded retry ONLY after acute setup repair: no useful data yet
    # AND the failure smells like setup (stage/overlay/ward-not-ready).
    if [ "$attempt" -ge 2 ]; then
      echo "arm $label failed after retry" >&2; return "$rc"
    fi
    if grep -Eq "stage failed|arm selection failed|anchor drift|ward-not-ready|no ward-encoded.mjs|missing input" \
        "$LOGS/$label.attempt$attempt.log" 2>/dev/null; then
      echo "arm $label: acute setup failure — repairing once (re-stage + re-compose)"
      sleep 5
      stage_and_compose || { echo "arm $label: setup repair failed" >&2; return 1; }
    else
      echo "arm $label: non-setup failure — NO retry (record and continue)" >&2
      return "$rc"
    fi
  done
}

stage_and_compose

FAILED=""
for spec in "actors1-split 1" "actors4-split 4"; do
  set -- $spec
  run_arm "$1" "$2" || FAILED="$FAILED $1"
done

echo "--- validate + summarize (renderSplit summaries / shadow-vs-warm / actor+GL proof) ---"
echo "NOTE: per-frame splitRecs never transport (driver attaches them on"
echo "!running status only; the ladder emits browser ticks while running)."
echo "Measurement therefore comes from the in-page renderSplit summary"
echo "(same performance.now clock, ward-computed dists). No per-frame"
echo "reconstruction is claimed."
python3 - "$RUNS" "$LIVE_DIR" <<'EOF'
import json, sys
from pathlib import Path
runs, live = Path(sys.argv[1]), Path(sys.argv[2])
STAGES = ("totalMs","mixerSetMs","mixerUpdMs","matPreMs","matInMs","eyeLMs",
          "eyeRMs","resolveMs","resetMs","prepResidualMs")
def get(d,k):
    v=(d.get(k) or {})
    return (v.get("p50"),v.get("p95"),v.get("max"),v.get("n"))
trials = []
summ = {}
for label in ("actors1-split","actors4-split"):
    d = runs/label
    rec = {"label":label,"valid":False,"note":""}
    rung = None
    if d.is_dir():
        bs = sorted(d.glob("ward-ladder-*/rung-090")) or sorted(d.glob("ward-ladder-*"))
        if bs:
            b = bs[-1]
            if b.name.startswith("rung-"):
                rung = b
            else:
                subs = sorted(b.glob("rung-*"))
                rung = subs[-1] if subs else None
    if rung is None:
        rec["note"]="no batch output"; trials.append(rec); continue
    bsrc, rj = rung/"browser-source.jsonl", rung/"result.json"
    if not bsrc.is_file():
        rec["note"]="browser-source.jsonl missing"; trials.append(rec); continue
    ticks = []
    for line in bsrc.read_text().splitlines():
        line=line.strip()
        if not line or "ownerToken" in line or "BOTHY_BOARD_PAT" in line: continue
        try: o=json.loads(line)
        except Exception: continue
        if o.get("ev")=="tick": ticks.append(o)
    if not ticks:
        rec["note"]="no tick lines"; trials.append(rec); continue
    last = ticks[-1]
    rs = last.get("renderSplit") or {}
    rec["splitEnabled"]=bool(rs.get("enabled"))
    rec["splitN"]=rs.get("n") or 0
    rec["dropped"]=rs.get("dropped")
    rec["shadowN"]=rs.get("shadowFrames") or 0
    rec["warmN"]=rs.get("warmFrames") or 0
    rec["stages"]={k:{"n":get(rs,k)[3],"p50":get(rs,k)[0],
                       "p95":get(rs,k)[1],"max":get(rs,k)[2]} for k in STAGES}
    rec["shadowTotalP95"]=(rs.get("shadowTotalMs") or {}).get("p95")
    rec["warmTotalP95"]=(rs.get("warmTotalMs") or {}).get("p95")
    rec["shadowEyeSumP95"]=(rs.get("shadowEyeSumMs") or {}).get("p95")
    rec["warmEyeSumP95"]=(rs.get("warmEyeSumMs") or {}).get("p95")
    rec["actorProof"]={"fourActor":last.get("fourActor"),"raster":last.get("raster"),
      "rate":last.get("rate"),"codec":last.get("codec"),
      "bitrateMbps":last.get("bitrateMbps"),"pairPath":last.get("pairPath")}
    rec["srcTimingN"]=((last.get("srcTiming") or {}).get("n"))
    if rj.is_file():
        try:
            r=json.loads(rj.read_text())
            rec["usefulData"]=r.get("usefulData"); rec["failStage"]=r.get("failStage")
            rec["error"]=r.get("error")
            rec["rungHz"]=r.get("rungHz"); rec["dwellSec"]=r.get("dwellSec")
            ld=r.get("liveDetails") or {}
            rec["glProof"]={"livePoseProof":ld.get("proof"),
              "xrMode":ld.get("xrMode"),"pairedDraws":ld.get("pairedDraws"),
              "rejects":ld.get("rejects")}
        except Exception as e:
            rec["note"]=f"result.json unreadable: {e}"; trials.append(rec); continue
    else:
        rec["note"]="result.json missing"; trials.append(rec); continue
    rec["valid"]=bool(rec.get("usefulData")) and not rec.get("error") \
        and bool(rec.get("splitEnabled")) and (rec.get("splitN") or 0) >= 30
    if not rec["valid"] and not rec["note"]:
        rec["note"]="probe inert on this arm (no enabled split summary)"
    trials.append(rec)
    summ[label]=rec
(live/"trials-split.jsonl").write_text(
  "".join(json.dumps({k:t.get(k) for k in
    ("label","valid","failStage","error","rungHz","dwellSec","splitEnabled",
     "splitN","dropped","shadowN","warmN","shadowTotalP95","warmTotalP95",
     "shadowEyeSumP95","warmEyeSumP95","stages","actorProof","srcTimingN",
     "glProof","note")})+"\n" for t in trials))
def delta(f):
    try: return summ["actors4-split"]["stages"][f]["p95"]-summ["actors1-split"]["stages"][f]["p95"]
    except Exception: return None
(live/"stages-split.json").write_text(json.dumps({
  "scope":"four-actor-realism/source-profile/render-split/live",
  "profile":{"rates":[90],"rasterPerEye":"1792x1792","msaa":4,
             "shadows":"live 2048 stride2","bitrateMbpsPerEye":12,
             "rx":"queue3+rxMatch+age30+fastSubmitIndex","dwell":32,
             "sampling":"sparse every 8th frame, bounded ring cap 512"},
  "clock":"single performance.now clock in ward page; shadow flag from JS shadowMap.needsUpdate at first-eye entry; no cross-clock, no GPU readbacks",
  "transport":"per-frame splitRecs do not transport (driver !running gate; ladder ticks while running). Summaries below are ward-computed dists from the same clock; no per-frame reconstruction claimed.",
  "caveats":[
    "matPreMs/matInMs accumulate per-call performance.now stamps over hundreds of updateMatrixWorld calls and OVERLAP the eye render times (prepResidualMs goes negative). Matrix stages are NOT additive with eye times; ordering/dominance signal only.",
    "warm group is empty (shadowUpdate true on 100% of sampled frames under this exact30 path), so no shadow-vs-warm comparison is possible. First-call vs second-call (eyeL vs eyeR) asymmetry is a within-frame proxy: the first renderer.render call carries the shadow pass, but the probe cannot separate shadow-pass work from left-eye scene work.",
  ],
  "trials":trials,
  "oneVsFourP95Delta":{f:delta(f) for f in STAGES},
}, indent=2)+"\n")
print(json.dumps({"arms":len(trials),
  "valid":[t["label"] for t in trials if t.get("valid")],
  "notes":{t["label"]:t.get("note") for t in trials}}))
sys.exit(0 if any(t.get("valid") for t in trials) else 2)
EOF
rc=$?
echo "arms done rc=$rc failed='$FAILED'"
echo "release: per-job temp removed by trap; staged lane PRIV=$PRIV removed below"
rm -rf "$PRIV"
trap - EXIT INT TERM
cleanup_job
echo "RELEASED: job temp + staged lane removed; device grant file untouched (coordinator-owned)"
exit "$rc"
