#!/bin/sh
# run-sender-overflow.sh — toggle the sender-overflow source applier + proof.
# Writes ONLY under this sender-overflow/ directory (+ per-job TMPDIR).
# No device/browser/GPU/board/git. Stock live files are read-only inputs.
# Reuses the shared instrument timing applier (no duplicate boilerplate):
# validates --check on BOTH the stock driver and the timing-overlay copy.
#
# Usage:
#   sh run-sender-overflow.sh [--cpu-preflight] [--trace] [--integrated-120s]
#   --cpu-preflight: syntax + anchor audit + generated-code mocked proof (default).
#   --trace: set -x trace.
#   --integrated-120s: opt into the planned 120s integrated cap (records intent
#     for the coordinator-owned hardware run; this worker still runs CPU only).
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
STOCK=/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/ward-encoded/live/ward-encoded-driver.js
APPLIER=$HERE/apply-sender-overflow.mjs
PROOF=$HERE/prove-sender-overflow.mjs
TIMING_APPLIER=/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/instrument/apply-timing-overlay.mjs
CAP_S=0
TRACE=0
for a in "$@"; do
  case "$a" in
    --cpu-preflight) ;;
    --trace) TRACE=1 ;;
    --integrated-120s) CAP_S=120 ;;
    *) echo "unknown arg $a (want --cpu-preflight|--trace|--integrated-120s)" >&2; exit 2 ;;
  esac
done
[ "$TRACE" -eq 1 ] && set -x
JOB_TMP=$(mktemp -d "${TMPDIR:-/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn}/openclinxr-sender-overflow-XXXXXX")
cleanup_job() { rm -rf "$JOB_TMP"; }
trap cleanup_job EXIT INT TERM
node --check "$APPLIER"
node --check "$PROOF"
sh -n "$HERE/run-sender-overflow.sh"
[ -f "$STOCK" ] || { echo "stock driver missing" >&2; exit 2; }
[ -f "$TIMING_APPLIER" ] || { echo "timing applier missing" >&2; exit 2; }
node "$APPLIER" --check --in "$STOCK"
cp "$STOCK" "$JOB_TMP/driver.stock.js"
node "$TIMING_APPLIER" --in "$STOCK" --out "$JOB_TMP/driver.timed.js"
node --check "$JOB_TMP/driver.timed.js"
node "$APPLIER" --check --in "$JOB_TMP/driver.timed.js"
node "$APPLIER" --mode baseline --in "$STOCK" --out "$JOB_TMP/driver.baseline.js"
node "$APPLIER" --mode overflow --in "$STOCK" --out "$JOB_TMP/driver.overflow.js"
cp "$JOB_TMP/driver.baseline.js" "$JOB_TMP/driver.baseline.check.mjs"
cp "$JOB_TMP/driver.overflow.js" "$JOB_TMP/driver.overflow.check.mjs"
node --check "$JOB_TMP/driver.baseline.check.mjs"
node --check "$JOB_TMP/driver.overflow.check.mjs"
if [ "$(grep -c "SENDER-OVERFLOW-V1" "$JOB_TMP/driver.baseline.js")" != "0" ]; then echo "baseline contaminated" >&2; exit 1; fi
[ "$(grep -c "SENDER-OVERFLOW-V1" "$JOB_TMP/driver.overflow.js")" = "6" ] || { echo "overflow flag drift" >&2; exit 1; }
[ "$(grep -c "SENDER-OVERFLOW-AGE50" "$JOB_TMP/driver.overflow.js")" = "2" ] || { echo "overflow age-tag drift" >&2; exit 1; }
if grep -q "withIntraActorSkeletonShare" "$JOB_TMP/driver.overflow.js"; then echo "cross-scope contamination" >&2; exit 1; fi
node "$PROOF" --stock "$STOCK" --baseline "$JOB_TMP/driver.baseline.js" --overflow "$JOB_TMP/driver.overflow.js" --timed "$JOB_TMP/driver.timed.js" --out "$HERE/proof-outcome.txt" --cap-s "$CAP_S"
echo "SENDER_OVERFLOW_CPU_OK cap_s=$CAP_S"
