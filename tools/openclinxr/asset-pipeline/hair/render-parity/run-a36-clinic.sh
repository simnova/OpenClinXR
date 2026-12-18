#!/bin/zsh
# A36 clinic experiment wrapper: run-a36-clinic.sh <nurse|robert> <outDir>
# Installs the LOCKed groom (install_candidate.py), traps restore_shipped on
# exit, and runs a36-live-clinic.mts under the managed heavy pool.
# Env passes through: A36_VARIANTS, A36_PNG, A36_RT, A36_RT_W/H, A36_STEPS_SMOKE.
set -u
SCRIPT_DIR="${0:A:h}"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
SLUG="${1:?}"; OUT="${2:?}"
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
E="$(dirname "$OUT")"
mkdir -p "$E" "$OUT"
if [ "$SLUG" = nurse ]; then VAR=$P/r20/new-N; else VAR=$P/r21/new-R; fi
restore_all() {
  mise exec -- python3 $P/r21/restore_shipped.py > "$E/restore-a36-${SLUG}.txt" 2>&1 || true
}
trap restore_all EXIT
mise exec -- python3 $P/r21/install_candidate.py "$VAR" || exit 1
pnpm exec tsx tools/openclinxr/openclaw/heavy-slot.ts "a36-clinic-${SLUG}" -- \
  pnpm exec tsx "$ROOT/tools/openclinxr/asset-pipeline/hair/render-parity/a36-live-clinic.mts" "$OUT" "$SLUG" \
  > "$E/a36-clinic-${SLUG}.log" 2>&1
RC=$?
echo "a36 clinic ${SLUG} exit=$RC out=$OUT"
tail -n 20 "$E/a36-clinic-${SLUG}.log" | cut -c1-400
exit $RC
