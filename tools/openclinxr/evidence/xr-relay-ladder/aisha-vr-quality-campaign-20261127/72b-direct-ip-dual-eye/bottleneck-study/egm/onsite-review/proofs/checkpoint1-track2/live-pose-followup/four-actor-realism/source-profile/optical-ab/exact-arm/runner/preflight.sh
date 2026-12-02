#!/bin/sh
# preflight.sh -- CPU-only preflight for the paired exact-arm runner (runner/ only).
# Writes only under per-job temp; never touches sibling scopes or stock.
set -eu
RUNNER=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-exact-runner-XXXXXX")
cleanup() { rm -rf "$JOB_TMP"; }
trap cleanup EXIT INT TERM
echo "exact-arm runner preflight (CPU only)"
python3 "$RUNNER/run-exact-arm.py" --preflight
echo "PASS run-exact-arm.py --preflight (pins, patches, staged checks, digest, harness, mock, scorer)"
sh -n "$RUNNER/preflight.sh"
echo "PASS sh -n preflight.sh"
node --check "$RUNNER/run-exact-arm.py" 2>/dev/null || python3 -m py_compile "$RUNNER/run-exact-arm.py"
echo "PASS runner syntax (py_compile)"
node --check "$RUNNER/ward-60612-cdp-exact-arm.mjs"
echo "PASS node --check ward-60612-cdp-exact-arm.mjs"
node --check "$RUNNER/verify-exact-pair-mock.mjs"
echo "PASS node --check verify-exact-pair-mock.mjs"
rm -rf "$RUNNER/__pycache__"
echo "EXACT_ARM_RUNNER_PREFLIGHT_OK"
