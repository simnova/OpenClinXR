#!/bin/sh
# exact30 sender-depth A/B: depth2 (default) vs depth3, exact30 receiver frozen.
# Offline-prepared runner. HARDWARE OWNER executes. No live device use here.
#
# Frozen per arm (exact30 + Ward source, no fault):
#   90 Hz / 1792x1792 per eye / 4x MSAA / 12 Mbps per eye / canvas2d capture,
#   pose-driven long-poll, pairTimeout 60ms, receiver queue3 + rxMatch +
#   ageLimit 30ms + fastSubmitIndex, yaw coverage 0,1,-1,4,-4, dwell 32s.
# Varied ONLY: Q72_WARD_ENCODE_DEPTH unset (=2, arm A) vs =3 (arm B).
#
# Usage (run from THIS directory; QP resolves to the live-pose-followup
# quest-pairing sibling, NOT to a quest-pairing dir under scout/):
#   sh run-depth-ab.sh ABSOLUTE_SOURCE_LANE screen [AB|BA]   # 32s A + 32s B, score, gate
#   sh run-depth-ab.sh ABSOLUTE_SOURCE_LANE confirm          # reverse-order pair, only if screen PROMOTEs
# Concrete example (hardware owner substitutes their lane path):
#   sh run-depth-ab.sh /path/to/72b-direct-ip-dual-eye screen AB
#   sh run-depth-ab.sh /path/to/72b-direct-ip-dual-eye confirm
# Outputs (this directory): depth-ab-screen.jsonl, screen-decision.json,
#   depth-ab-confirm.jsonl, confirm-decision.json, per-arm run/score logs.
#   Batch archives stay under the resolved QP dir per pipeline convention
#   (ward-ladder-<ts>/ + pacing.jsonl + runs/<id>/*.gz).
#
# Batch discovery rule: the batch path comes ONLY from successful run.sh
# stdout (last non-empty line, validated as a directory containing
# batch.json). No `ls` newest-batch discovery. A failed run.sh preserves its
# exit code and log and aborts the screen/confirm (no scoring of a failed arm).
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
QP=$(CDPATH= cd -- "$HERE/../../../quest-pairing" && pwd)
[ -d "$QP" ] || { echo "missing quest-pairing dir: $QP (expected live-pose-followup/quest-pairing)" >&2; exit 2; }
[ -x "$QP/run.sh" ] || { echo "missing run.sh: $QP/run.sh" >&2; exit 2; }
[ -f "$QP/score.py" ] || { echo "missing score.py: $QP/score.py" >&2; exit 2; }
lane=${1:-}; phase=${2:-screen}; order=${3:-AB}
[ -n "$lane" ] || { echo "usage: run-depth-ab.sh ABSOLUTE_SOURCE_LANE screen|confirm [AB|BA]" >&2; exit 2; }
[ -d "$lane" ] || { echo "lane dir not found: $lane" >&2; exit 2; }
case "$phase" in screen|confirm) ;; *) echo "phase must be screen|confirm" >&2; exit 2;; esac
case "$order" in AB|BA) ;; *) echo "order must be AB|BA" >&2; exit 2;; esac

# No-fault requirement: this screen must not run with timeout/fault injection.
if env | grep -q '^Q72_FAULT_'; then
  echo "refusing: Q72_FAULT_* is set; this is a no-fault screen" >&2; exit 2
fi

# Frozen exact30 receiver opt-ins (run.sh itself pins queue3 + timeout 60 + pose/long-poll).
export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
unset Q72_WARD_RX_AGE20 Q72_WARD_RX_AGE24 Q72_WARD_RX_AGE40 Q72_WARD_RX_QUEUE2

run_arm() {
  # $1 = A|B, $2 = treatment label. Prints the validated batch dir on stdout.
  # Logs (combined run.sh stdout+stderr) stay in $HERE for failure triage.
  arm=$1; label=$2
  log="$HERE/.run-$phase-$arm.log"
  err="$HERE/.run-$phase-$arm.stderr.log"
  if [ "$arm" = B ]; then export Q72_WARD_ENCODE_DEPTH=3; else unset Q72_WARD_ENCODE_DEPTH; fi
  printf '%s\n' "Arm $arm ($label), encodeDepth=${Q72_WARD_ENCODE_DEPTH:-2}" >&2
  printf '%s\n' "$log" >&2
  set +e
  out=$(sh "$QP/run.sh" "$lane" --dwell 32 --batch-max-sec 140 2>"$err")
  rc=$?
  set -e
  unset Q72_WARD_ENCODE_DEPTH
  # Preserve the full transcript: stdout + stderr interleaved view.
  { printf '%s\n' "$out"; echo "--- stderr ---"; cat "$err"; } > "$log"
  if [ $rc -ne 0 ]; then
    echo "arm $arm FAILED: run.sh exited $rc; log: $log" >&2
    tail -30 "$log" >&2 || true
    return $rc
  fi
  batch=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)
  if [ -z "${batch:-}" ]; then
    echo "arm $arm FAILED: empty run.sh stdout; log: $log" >&2; return 1
  fi
  case "$batch" in /*) ;; *) echo "arm $arm FAILED: batch path not absolute: $batch; log: $log" >&2; return 1;; esac
  if [ ! -d "$batch" ]; then
    echo "arm $arm FAILED: batch dir missing: $batch; log: $log" >&2; return 1
  fi
  if [ ! -f "$batch/batch.json" ]; then
    echo "arm $arm FAILED: batch.json missing in $batch; log: $log" >&2; return 1
  fi
  printf '%s\n' "$batch"
}

score_arm() {
  # $1 = batch dir, $2 = treatment label. Appends exactly one score row.
  batch=$1; treatment=$2
  slog="$HERE/.score-$phase-$treatment.log"
  set +e
  python3 "$QP/score.py" "$batch=$treatment" > "$HERE/.score-$phase-$treatment.out" 2>"$slog"
  rc=$?
  set -e
  if [ $rc -ne 0 ]; then
    echo "score FAILED for $treatment (rc=$rc); log: $slog" >&2
    tail -30 "$slog" >&2 || true
    return $rc
  fi
  if [ ! -s "$HERE/.score-$phase-$treatment.out" ]; then
    echo "score FAILED for $treatment: empty output; log: $slog" >&2; return 1
  fi
  cat "$HERE/.score-$phase-$treatment.out"
}

if [ "$phase" = screen ]; then
  if [ "$order" = AB ]; then first=A; second=B; else first=B; second=A; fi
  : > "$HERE/depth-ab-screen.jsonl"
  if [ "$first" = A ]; then t1="exact30-depth-2-screen-$first"; else t1="exact30-depth-3-screen-$first"; fi
  if [ "$second" = A ]; then t2="exact30-depth-2-screen-$second"; else t2="exact30-depth-3-screen-$second"; fi
  b1=$(run_arm "$first" "$t1") || exit $?
  score_arm "$b1" "$t1" >> "$HERE/depth-ab-screen.jsonl" || exit $?
  b2=$(run_arm "$second" "$t2") || exit $?
  score_arm "$b2" "$t2" >> "$HERE/depth-ab-screen.jsonl" || exit $?
  python3 "$HERE/gate.py" --screen "$HERE/depth-ab-screen.jsonl" --out "$HERE/screen-decision.json"
  cat "$HERE/screen-decision.json"
else
  dec="$HERE/screen-decision.json"
  [ -f "$dec" ] || { echo "refusing: no screen decision; run screen first" >&2; exit 2; }
  python3 -c "import json,sys; d=json.load(open('$dec')); sys.exit(0 if d.get('decision')=='PROMOTE' else 1)" \
    || { echo "refusing: screen did not PROMOTE; see $dec" >&2; exit 2; }
  # Confirmation runs the reverse order of the screen for ABBA balance.
  # Deterministic: derived from the screen decision file, not from CLI.
  sorder=$(python3 -c "import json; print(json.load(open('$dec')).get('screenOrder','AB'))")
  if [ "$sorder" = AB ]; then first=B; second=A; else first=A; second=B; fi
  cp "$HERE/depth-ab-screen.jsonl" "$HERE/depth-ab-confirm.jsonl"
  if [ "$first" = A ]; then t1="exact30-depth-2-confirm-$first"; else t1="exact30-depth-3-confirm-$first"; fi
  if [ "$second" = A ]; then t2="exact30-depth-2-confirm-$second"; else t2="exact30-depth-3-confirm-$second"; fi
  b1=$(run_arm "$first" "$t1") || exit $?
  score_arm "$b1" "$t1" >> "$HERE/depth-ab-confirm.jsonl" || exit $?
  b2=$(run_arm "$second" "$t2") || exit $?
  score_arm "$b2" "$t2" >> "$HERE/depth-ab-confirm.jsonl" || exit $?
  python3 "$HERE/gate.py" --abba "$HERE/depth-ab-confirm.jsonl" --out "$HERE/confirm-decision.json"
  cat "$HERE/confirm-decision.json"
fi
