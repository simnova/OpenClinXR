#!/bin/bash
# run-placement-5s.sh — one bounded coordinator placement harness (5 s native).
#
# Coordinator runs this UNDER run-hardware.py (existing campaign GPU mutex).
# Worker never runs it (no renderer/device/native tracing worker-side).
#
# What it does (all timeouts bounded, cleanup owns only its processes):
#  1. Validates explicit new binary + source lane (exact loopback driver,
#     viewer, sealed fixtures stay in source lane; nothing replaced).
#  2. Transient same-directory patched driver copy (exact-string replacements,
#     each asserted count==1, fail-closed: REPLAY_BIN redirect to explicit
#     binary, goChild stderr spool mirror, one controlled go-pid marker),
#     diff-verified (added/removed counts, no pipefail-masked grep),
#     unique .placement-transient-* path; same module + npm resolution.
#  3. Starts exact loopback driver via python3 setsid+exec node (setsid binary
#     missing on macOS; group owned by $! PID) under the inherited GO_GPU gate;
#     spools driver log.
#  4. Waits for serving + BOTH q72-sched effective role markers (spool-mirrored
#     Go stderr) + real bench-ready marker (stage-trace armed = live session +
#     actual pose, timed window running), resolves the exact Go child PID from
#     the controlled spool marker (no pgrep), small 0.3 s settle, attaches ONCE
#     with xctrace Thread Activity (instrument only, no template) 5 s, spools
#     xctrace log, awaits exit.
#  5. Exports toc.xml + thread-state.xml, awaits completion, verifies
#     non-empty.
#  6. Parses once-per-role markers via explicit role regex args (or generic
#     JSON), then reports Running core-type/duration per expected TID with
#     role specificity (no priority/core-index assumptions).
#  7. Saves binary hash, command, raw result. Proof only, no promotion.
#     Bench is terminated after export (incomplete bench expected).
#
# Usage (inside run-hardware.py; see HARNESS-COMMAND.txt):
#   run-placement-5s.sh --replay-bin BIN --source-lane DIR --out NEWDIR \
#     --lock-owner ID [--campaign-dir DIR] [--trace-seconds 5] \
#     [--pacer-regex RX] [--send-queue-regex RX] [--generic-json]
set -euo pipefail

PLACEMENT_HERE=$(cd "$(dirname "$0")" && pwd)
REPLAY_BIN=""; SOURCE_LANE=""; OUT=""; LOCK_OWNER=""
CAMPAIGN_DIR=""; TRACE_SECONDS="5"; GENERIC_JSON=0
PACER_RX=""; SENDQ_RX=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --replay-bin) REPLAY_BIN="$2"; shift 2;;
    --source-lane) SOURCE_LANE="$2"; shift 2;;
    --out) OUT="$2"; shift 2;;
    --lock-owner) LOCK_OWNER="$2"; shift 2;;
    --campaign-dir) CAMPAIGN_DIR="$2"; shift 2;;
    --trace-seconds) TRACE_SECONDS="$2"; shift 2;;
    --pacer-regex) PACER_RX="$2"; shift 2;;
    --send-queue-regex) SENDQ_RX="$2"; shift 2;;
    --generic-json) GENERIC_JSON=1; shift;;
    --help|-h) sed -n '1,40p' "$0"; exit 0;;
    *) echo "run-placement-5s: unknown arg $1" >&2; exit 2;;
  esac
done
[[ -n "$REPLAY_BIN" && -n "$SOURCE_LANE" && -n "$OUT" && -n "$LOCK_OWNER" ]] \
  || { echo "run-placement-5s: requires --replay-bin --source-lane --out --lock-owner" >&2; exit 2; }
[[ "$TRACE_SECONDS" == "5" ]] || { echo "run-placement-5s: --trace-seconds must be 5 (placement scope)" >&2; exit 2; }
[[ -x "$REPLAY_BIN" ]] || { echo "run-placement-5s: not executable: $REPLAY_BIN" >&2; exit 2; }
[[ -f "$SOURCE_LANE/bottleneck-study/egm/local-wire.mjs" ]] || { echo "run-placement-5s: missing source driver in $SOURCE_LANE" >&2; exit 2; }
[[ -d "$SOURCE_LANE/viewer" ]] || { echo "run-placement-5s: missing source viewer in $SOURCE_LANE" >&2; exit 2; }
if [[ -e "$OUT" ]]; then
  echo "run-placement-5s: refusing to overwrite existing --out $OUT" >&2; exit 2
fi
mkdir -p "$OUT"
GATE="$SOURCE_LANE/GO_GPU"
if [[ ! -f "$GATE" ]]; then
  # Also accept lane cwd gate (run-hardware cwd=lane): ./GO_GPU
  [[ -f "./GO_GPU" ]] && GATE="./GO_GPU"
fi
if [[ ! -f "$GATE" ]] || ! head -n 1 "$GATE" | grep -q "^${LOCK_OWNER} "; then
  echo "run-placement-5s: BLOCKER requires owning run-hardware.py lock and matching --lock-owner (GO_GPU first token)" >&2
  exit 2
fi

# Save exact command + binary hash first (raw result provenance).
printf '%s\n' "$0 $*" >"$OUT/command.txt"
echo "--- run-placement-5s provenance ---" >>"$OUT/command.txt"
echo "placement_dir=$PLACEMENT_HERE" >>"$OUT/command.txt"
echo "source_lane=$SOURCE_LANE" >>"$OUT/command.txt"
echo "trace_seconds=$TRACE_SECONDS" >>"$OUT/command.txt"
pwd >>"$OUT/command.txt" 2>&1 || true
(cd "$(dirname "$REPLAY_BIN")" && shasum -a 256 "$(basename "$REPLAY_BIN")") >"$OUT/binary.sha256"
echo "Q72_SCHED_BUNDLE=1 (runtime; binary serves off/on via env)" >>"$OUT/binary.sha256"

TRANSIENT="$SOURCE_LANE/bottleneck-study/egm/.placement-transient-${LOCK_OWNER}-$$.mjs"
cleanup_transient() { rm -f "$TRANSIENT"; }
DRIVER_PID=""; XTRACE_PID=""
cleanup_owned() {
  if [[ -n "${XTRACE_PID:-}" ]] && kill -0 "$XTRACE_PID" 2>/dev/null; then kill -INT "$XTRACE_PID" 2>/dev/null || true; sleep 2; kill -KILL "$XTRACE_PID" 2>/dev/null || true; fi
  # Owned group only: DRIVER_PID is the setsid group leader (python execs node
  # in place, same PID). Negative-PID signals hit this group and nothing else.
  if [[ -n "${DRIVER_PID:-}" ]] && kill -0 "$DRIVER_PID" 2>/dev/null; then kill -TERM "-$DRIVER_PID" 2>/dev/null || true; sleep 3; kill -KILL "-$DRIVER_PID" 2>/dev/null || true; fi
  cleanup_transient
}
trap cleanup_owned EXIT INT TERM

# Transient patched driver: same directory (identical LANE/VIEWER resolution +
# playwright npm resolution), unique path. Three exact-string replacements,
# each asserted count==1 inside python (fail-closed, no pipefail-masked diff):
#  1. REPLAY_BIN redirect to the explicit binary (one line);
#  2. goChild stderr spool mirror (original buffers Go stderr in goStderr only,
#     so markers would never reach the spool; mirror preserves buffering and
#     also writes each chunk to process.stderr);
#  3. one controlled go-pid marker at spawn (exact Go child PID; no pgrep -f,
#     whose argv matches both helper and caller).
cp "$SOURCE_LANE/bottleneck-study/egm/local-wire.mjs" "$TRANSIENT"
python3 - "$TRANSIENT" "$REPLAY_BIN" <<'PY'
import re, sys
p, newbin = sys.argv[1], sys.argv[2]
s = open(p).read()
pat = re.compile(r"^const REPLAY_BIN = .*$", re.M)
assert len(pat.findall(s)) == 1, "expected exactly one REPLAY_BIN line"
s = pat.sub(f"const REPLAY_BIN = {newbin!r}; // placement-transient explicit binary (redirect only)", s, count=1)
old_spawn = "goChild = spawn(goArgs[0], goArgs.slice(1), { env: scrubEnv, stdio: ['ignore', 'pipe', 'pipe'] });"
assert s.count(old_spawn) == 1, "expected exactly one goChild spawn line"
s = s.replace(old_spawn, old_spawn + "\n    console.error('placement go-pid pid=' + goChild.pid); // placement-transient exact child PID (no pgrep)", 1)
old_err = "goChild.stderr.on('data', (d) => { goStderr += d; });"
assert s.count(old_err) == 1, "expected exactly one goChild stderr handler"
s = s.replace(old_err, "goChild.stderr.on('data', (d) => { goStderr += d; try { process.stderr.write(d); } catch {} }); // placement-transient spool mirror (buffering preserved)", 1)
open(p, "w").write(s)
PY
# Fail-closed diff verification WITHOUT pipefail-masked grep: diff exits 1 on
# expected edits, so capture output first (|| true), then count added/removed
# content lines and require every added line to carry the placement-transient
# marker. Python already asserted exact counts above; this is the second gate.
DIFF_OUT=$(diff -u "$SOURCE_LANE/bottleneck-study/egm/local-wire.mjs" "$TRANSIENT" || true)
printf '%s\n' "$DIFF_OUT" >"$OUT/transient.diff"
ADDED_N=$(printf '%s\n' "$DIFF_OUT" | grep -c "^+[^+]" || true)
REMOVED_N=$(printf '%s\n' "$DIFF_OUT" | grep -c "^-[^-]" || true)
ADDED_MARKED_N=$(printf '%s\n' "$DIFF_OUT" | grep "^+[^+]" | grep -c "placement-transient" || true)
[[ "$ADDED_N" == "3" ]] || { echo "run-placement-5s: transient added-line count != 3 (got $ADDED_N)" >&2; exit 2; }
[[ "$REMOVED_N" == "2" ]] || { echo "run-placement-5s: transient removed-line count != 2 (got $REMOVED_N)" >&2; exit 2; }
[[ "$ADDED_MARKED_N" == "3" ]] || { echo "run-placement-5s: transient added lines missing placement-transient marker" >&2; exit 2; }
printf '%s\n' "$DIFF_OUT" | grep "^-[^-]" | grep -q "REPLAY_BIN" || { echo "run-placement-5s: transient diff missing REPLAY_BIN redirect" >&2; exit 2; }
node --check "$TRANSIENT" || { echo "run-placement-5s: transient node --check failed" >&2; exit 2; }

# Scrubbed env: baseline send path + sched bundle on; no queue/runtime observers.
for k in $(env | cut -d= -f1 | grep -E '^Q72_DIAGNOSTIC_|^QLOGDIR$' || true); do unset "$k"; done
unset Q72_QUEUE_TRACE_FILE Q72_RUNTIME_TRACE_FILE Q72_NATIVE_TRACE_FILE 2>/dev/null || true
export Q72_DIAGNOSTIC_SEND_PATH=baseline
export Q72_SCHED_BUNDLE=1

LOOPBACK_OUT="$OUT/loopback"
# No setsid binary on macOS: launch via python3 which calls os.setsid() (new
# process group owned by this PID) then os.execvp node, so $! is both the Node
# PID and its group ID and the trap below kills only this owned group.
python3 - "$TRANSIENT" "$LOOPBACK_OUT" "$LOCK_OWNER" >"$OUT/driver.spool.log" 2>&1 <<'PY' &
import os, sys
transient, out, lock = sys.argv[1], sys.argv[2], sys.argv[3]
os.setsid()
os.execvp("node", ["node", transient, "--out", out, "--lock-owner", lock, "--bench", "--diagnostic-handoff-trace"])
PY
DRIVER_PID=$!
echo "driver_pid=$DRIVER_PID transient=$(basename "$TRANSIENT")" | tee -a "$OUT/command.txt"

# Wait for serving line (loopback bind confirmed).
SERVING=""; deadline=$((SECONDS + 25))
while [[ $SECONDS -lt $deadline ]]; do
  if grep -q "diagnostic: serving" "$OUT/driver.spool.log" 2>/dev/null; then
    SERVING=$(grep -m1 "diagnostic: serving" "$OUT/driver.spool.log"); break
  fi
  if ! kill -0 "$DRIVER_PID" 2>/dev/null; then echo "run-placement-5s: driver exited before serving" >&2; tail -n 30 "$OUT/driver.spool.log" >&2; exit 2; fi
  sleep 0.2
done
[[ -n "$SERVING" ]] || { echo "run-placement-5s: serving line timeout (25 s)" >&2; tail -n 30 "$OUT/driver.spool.log" >&2; exit 2; }
echo "serving: $SERVING" | tee -a "$OUT/command.txt"

# Wait for steady release: BOTH q72-sched effective role markers (Go stderr,
# spool-mirrored by the transient copy) with effective=USER_INTERACTIVE, the
# real bench-ready marker (stage-trace armed = live session + actual latest
# viewer pose, timed 90 Hz window running), and the controlled go-pid marker.
# No fixed 3 s settle after serving; small 0.3 s after markers observed.
READY_DEADLINE=$((SECONDS + 90))
while true; do
  SPOOL_OK=0
  if grep -Eq "q72-sched[[:space:]]+role=pacer[[:space:]]+tid=[0-9]+[[:space:]]+requested=USER_INTERACTIVE[[:space:]]+effective=USER_INTERACTIVE" "$OUT/driver.spool.log" 2>/dev/null \
    && grep -Eq "q72-sched[[:space:]]+role=send-queue[[:space:]]+tid=[0-9]+[[:space:]]+requested=USER_INTERACTIVE[[:space:]]+effective=USER_INTERACTIVE" "$OUT/driver.spool.log" 2>/dev/null \
    && grep -q "stage-trace armed" "$OUT/driver.spool.log" 2>/dev/null \
    && grep -Eq "placement go-pid pid=[0-9]+" "$OUT/driver.spool.log" 2>/dev/null; then
    SPOOL_OK=1; break
  fi
  if [[ $SECONDS -ge $READY_DEADLINE ]]; then break; fi
  if ! kill -0 "$DRIVER_PID" 2>/dev/null; then echo "run-placement-5s: driver exited before ready markers" >&2; tail -n 30 "$OUT/driver.spool.log" >&2; exit 2; fi
  sleep 0.5
done
[[ "$SPOOL_OK" == "1" ]] || { echo "run-placement-5s: ready-marker timeout (90 s): want pacer + send-queue USER_INTERACTIVE markers, stage-trace armed, go-pid" >&2; tail -n 30 "$OUT/driver.spool.log" >&2; exit 2; }
sleep 0.3
if ! kill -0 "$DRIVER_PID" 2>/dev/null; then echo "run-placement-5s: driver exited during settle" >&2; tail -n 30 "$OUT/driver.spool.log" >&2; exit 2; fi

# Resolve the exact treatment PID from the single controlled spool marker.
# No pgrep -f (its argv pattern matches both this helper and its caller).
TREAT_PID=$(grep -Eo "placement go-pid pid=[0-9]+" "$OUT/driver.spool.log" | head -n 1 | grep -Eo "[0-9]+" || true)
[[ -n "$TREAT_PID" ]] || { echo "run-placement-5s: go-pid marker missing in spool" >&2; exit 2; }
if [[ "$(grep -Eo "placement go-pid pid=[0-9]+" "$OUT/driver.spool.log" | sort -u | wc -l | tr -d ' ')" != "1" ]]; then
  echo "run-placement-5s: ambiguous go-pid markers (expected exactly one)" >&2; exit 2
fi
if ! kill -0 "$TREAT_PID" 2>/dev/null; then echo "run-placement-5s: treatment PID $TREAT_PID not alive" >&2; exit 2; fi
echo "treatment_pid=$TREAT_PID" | tee -a "$OUT/command.txt"

# Single 5 s Thread Activity attach (instrument only; no System Trace template);
# spool log; await export completion.
ATTACH_TS=$(date -u +%FT%TZ)
echo "xctrace_attach_utc=$ATTACH_TS" >>"$OUT/command.txt"
xcrun xctrace record --instrument 'Thread Activity' \
  --attach "$TREAT_PID" --time-limit 5s --output "$OUT/placement.trace" --no-prompt \
  >"$OUT/xctrace.spool.log" 2>&1 &
XTRACE_PID=$!
if ! wait "$XTRACE_PID"; then
  echo "run-placement-5s: xctrace record failed" >&2; tail -n 20 "$OUT/xctrace.spool.log" >&2; exit 2
fi
XTRACE_PID=""
[[ -d "$OUT/placement.trace" ]] || { echo "run-placement-5s: missing placement.trace bundle" >&2; exit 2; }

# Export toc + thread-state (await completion, verify non-empty).
xcrun xctrace export --input "$OUT/placement.trace" --toc --output "$OUT/toc.xml" >>"$OUT/xctrace.spool.log" 2>&1
[[ -s "$OUT/toc.xml" ]] || { echo "run-placement-5s: empty toc.xml export" >&2; exit 2; }
xcrun xctrace export --input "$OUT/placement.trace" \
  --xpath '//trace-toc/run[1]/data/table[@schema="thread-state"]' \
  --output "$OUT/thread-state.xml" >>"$OUT/xctrace.spool.log" 2>&1
[[ -s "$OUT/thread-state.xml" ]] || { echo "run-placement-5s: empty thread-state.xml export" >&2; exit 2; }

# Markers (explicit role regex args; generic JSON optional).
MARKER_ARGS=(--spool "$OUT/driver.spool.log" --out "$OUT/markers.json")
[[ -n "$PACER_RX" ]] && MARKER_ARGS+=(--pacer-regex "$PACER_RX")
[[ -n "$SENDQ_RX" ]] && MARKER_ARGS+=(--send-queue-regex "$SENDQ_RX")
[[ "$GENERIC_JSON" == "1" ]] && MARKER_ARGS+=(--generic-json)
python3 "$PLACEMENT_HERE/parse-markers.py" "${MARKER_ARGS[@]}" | tee "$OUT/markers.stdout.json"
python3 "$PLACEMENT_HERE/placement-thread-state.py" --toc "$OUT/toc.xml" \
  --thread-state "$OUT/thread-state.xml" --markers "$OUT/markers.json" \
  --out "$OUT/placement-result.json" | tee "$OUT/placement.stdout.json"
echo "run-placement-5s: done (proof only; bench terminated after export, incomplete bench expected)"
