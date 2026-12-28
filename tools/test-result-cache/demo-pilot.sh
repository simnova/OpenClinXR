#!/usr/bin/env bash
# IS-89 demo pilot: proves the per-test-file result cache on an 11-file subset.
#
#   (a) first run: all miss        (b) unchanged: all hit
#   (c) GLB byte append: only the GLB-reading file reruns
#   (d) docs file a test reads: that test reruns
#   (e) docs file only mentioned as data: no rerun
#   (f) env var set: tests that read it rerun
#   (g) ~/.openclinxr-cache/grok-voice create/remove (temp HOME): reruns
#   (h) source module change: dependents rerun
#   (i) dist presence change: dist-dependent test reruns
#
# Everything runs with HOME pointed at a temp dir (mise keeps working via
# MISE_DATA_DIR/MISE_STATE_DIR captured from the real HOME), the cache lives
# in the demo temp dir, and every modified repo file is restored from a
# saved copy (trap on EXIT). Restores flip hashes back, so the run after a
# restore legitimately re-misses the restored file once and re-stores the
# original hash; assertions below only pin the step's own file plus a few
# unrelated files that must stay hits.
set -u
cd "$(dirname "$0")/../.." || exit 1
export MISE_TRUSTED_CONFIG_PATHS="$PWD"
REAL_HOME="$HOME"
export MISE_DATA_DIR="${MISE_DATA_DIR:-$REAL_HOME/.local/share/mise}"
export MISE_STATE_DIR="${MISE_STATE_DIR:-$REAL_HOME/.local/state/mise}"

DEMO_TMP="$(mktemp -d "${TMPDIR:-/tmp}/is89-demo-XXXXXX")"
FAKE_HOME="$DEMO_TMP/home"
CACHE_DIR="$DEMO_TMP/cache"
mkdir -p "$FAKE_HOME" "$CACHE_DIR"
LIST="$DEMO_TMP/list.txt"
cat > "$LIST" <<'EOF'
packages/openclinxr/xr-pose/src/supine-support-contact.test.ts
packages/openclinxr/xr-dialogue/src/lip-sync-tier-select.test.ts
packages/openclinxr/xr-dialogue/src/pp-seal.test.ts
packages/openclinxr/arena/multi-actor-state-spike/src/multi-actor-state-spike.test.ts
packages/openclinxr/scenario-runtime/src/scenario-runtime.test.ts
packages/openclinxr/xr-sync-server/src/xr-sync-server.test.ts
packages/openclinxr/session-state/src/session-state.test.ts
packages/openclinxr/telemetry/src/telemetry.test.ts
packages/openclinxr/scenario-fixtures/src/actor-phenotype-export.test.ts
packages/openclinxr/xr-runtime-state/src/generated-drive-scalar.test.ts
packages/openclinxr/exam-assembly/src/the-plan-has-no-break-after-the-last-station.test.ts
EOF

SUPINE=packages/openclinxr/xr-pose/src/supine-support-contact.test.ts
LIP_SYNC=packages/openclinxr/xr-dialogue/src/lip-sync-tier-select.test.ts
PP_SEAL=packages/openclinxr/xr-dialogue/src/pp-seal.test.ts
MULTI=packages/openclinxr/arena/multi-actor-state-spike/src/multi-actor-state-spike.test.ts
SCENARIO=packages/openclinxr/scenario-runtime/src/scenario-runtime.test.ts
SYNC_SERVER=packages/openclinxr/xr-sync-server/src/xr-sync-server.test.ts
SESSION=packages/openclinxr/session-state/src/session-state.test.ts
TELEMETRY=packages/openclinxr/telemetry/src/telemetry.test.ts

GLB=apps/ui-xr/public/generated-humanoids/mpfb-gown-adult-patient.glb
METRICS=docs/openclinxr/mouth-dynamics/step3/metrics.json
MENTIONED_DOCS=docs/openclinxr/api-bun-python-proxy-runtime-smoke-2026-05-05.json
SOURCE_MOD=packages/openclinxr/xr-dialogue/src/package-viseme.ts
DIST_PROBE=packages/openclinxr/xr-sync-client/dist/is89-dist-probe.js

restore_all() {
  [ -f "$DEMO_TMP/glb.bak" ] && cp "$DEMO_TMP/glb.bak" "$GLB"
  [ -f "$DEMO_TMP/metrics.bak" ] && cp "$DEMO_TMP/metrics.bak" "$METRICS"
  [ -f "$DEMO_TMP/source.bak" ] && cp "$DEMO_TMP/source.bak" "$SOURCE_MOD"
  if [ -f "$DEMO_TMP/mentioned.bak" ]; then cp "$DEMO_TMP/mentioned.bak" "$MENTIONED_DOCS";
  elif [ -n "${MENTIONED_CREATED:-}" ]; then rm -f "$MENTIONED_DOCS"; fi
  rm -f "$DIST_PROBE"
  rm -rf "$FAKE_HOME/.openclinxr-cache"
}
trap restore_all EXIT

fail() { echo "DEMO FAIL: $*" >&2; exit 1; }

run_cache() { # step-name [env assignments...]
  local step="$1"; shift
  echo "--- step $step ---"
  env HOME="$FAKE_HOME" "$@" mise exec -- node tools/test-result-cache/run.mjs \
    --cache-dir "$CACHE_DIR" --files-from "$LIST" --json "$DEMO_TMP/$step.json" \
    > "$DEMO_TMP/$step.log" 2>&1
  local code=$?
  tail -n 3 "$DEMO_TMP/$step.log"
  [ "$code" -eq 0 ] || fail "step $step runner exited $code (see $DEMO_TMP/$step.log)"
  JSON_FILE="$DEMO_TMP/$step.json" mise exec -- node -e \
    "const j=JSON.parse(require('fs').readFileSync(process.env.JSON_FILE,'utf8'));console.log('summary',JSON.stringify({total:j.total,hits:j.hits.length,misses:j.misses.map(m=>m.file),failed:j.failed,elapsedMs:j.elapsedMs}))"
}

check() { # mode(has|not) file json-file
  MODE="$1" TARGET="$2" JSON_FILE="$3" mise exec -- node -e "
    const j=JSON.parse(require('fs').readFileSync(process.env.JSON_FILE,'utf8'));
    const inMisses=j.misses.some(m=>m.file===process.env.TARGET);
    const ok=process.env.MODE==='has'?inMisses:!inMisses;
    if(!ok){console.error(process.env.MODE, process.env.TARGET, 'misses=', j.misses.map(m=>m.file).join(',')); process.exit(1)}
  " || fail "check $1 $2 on $3"
}
check_all_hit() {
  JSON_FILE="$1" mise exec -- node -e "
    const j=JSON.parse(require('fs').readFileSync(process.env.JSON_FILE,'utf8'));
    if(j.misses.length!==0||j.hits.length!==j.total){console.error('misses=',j.misses);process.exit(1)}
  " || fail "expected all hits on $1"
}
check_all_miss() {
  JSON_FILE="$1" mise exec -- node -e "
    const j=JSON.parse(require('fs').readFileSync(process.env.JSON_FILE,'utf8'));
    if(j.misses.length!==j.total||j.hits.length!==0){console.error('hits=',j.hits,'misses=',j.misses.map(m=>m.file));process.exit(1)}
  " || fail "expected all misses on $1"
}

# xr-sync-server's T5 needs the client dist built (gitignored).
if [ ! -d packages/openclinxr/xr-sync-client/dist ]; then
  echo "--- building @openclinxr/xr-sync-client dist (needed by xr-sync-server T5) ---"
  mise exec -- pnpm --filter @openclinxr/xr-sync-client build || fail "client dist build"
fi

echo "demo temp: $DEMO_TMP (HOME=$FAKE_HOME, cache=$CACHE_DIR)"

# (a) first run: all miss and pass; records stored.
run_cache a-first
check_all_miss "$DEMO_TMP/a-first.json"

# (b) unchanged: all hit, vitest does not run.
run_cache b-unchanged
check_all_hit "$DEMO_TMP/b-unchanged.json"

# (c) append one byte to the shipped GLB the supine test reads by path.
# (Trailing byte sits outside the GLB chunks: content hash changes, the
# parser is unaffected, and the test itself still passes.)
cp "$GLB" "$DEMO_TMP/glb.bak"
printf '\000' >> "$GLB"
run_cache c-glb
check has "$SUPINE" "$DEMO_TMP/c-glb.json"
check not "$PP_SEAL" "$DEMO_TMP/c-glb.json"
check not "$MULTI" "$DEMO_TMP/c-glb.json"
check not "$SESSION" "$DEMO_TMP/c-glb.json"
cp "$DEMO_TMP/glb.bak" "$GLB"

# (d) whitespace-append to the docs metrics file pp-seal actually reads.
# Supine also re-misses here: restoring the GLB flipped its hash back.
cp "$METRICS" "$DEMO_TMP/metrics.bak"
printf '\n' >> "$METRICS"
run_cache d-docs-read
check has "$PP_SEAL" "$DEMO_TMP/d-docs-read.json"
check not "$MULTI" "$DEMO_TMP/d-docs-read.json"
check not "$TELEMETRY" "$DEMO_TMP/d-docs-read.json"
cp "$DEMO_TMP/metrics.bak" "$METRICS"

# (e) the docs path multi-actor-state-spike only mentions in provenance data
# is created. That run also re-misses pp-seal (metrics restore flip).
if [ -e "$MENTIONED_DOCS" ]; then cp "$MENTIONED_DOCS" "$DEMO_TMP/mentioned.bak";
else MENTIONED_CREATED=1; fi
printf '{"is89":"demo-probe"}\n' > "$MENTIONED_DOCS"
run_cache e-docs-mention
check not "$MULTI" "$DEMO_TMP/e-docs-mention.json"
check not "$SESSION" "$DEMO_TMP/e-docs-mention.json"
restore_all
# restore_all already put metrics/glb/source back (idempotent copies) and
# removed the mentioned docs file / dist probe / fake home cache.

# (f) set an env var scenario-runtime reads (OPENROUTER_API_KEY).
# (pp-seal re-missed at (e) from the metrics restore; stored hashes are
# original again after (e), so only the env file misses here.)
run_cache f-env OPENROUTER_API_KEY=is89-demo-value
check has "$SCENARIO" "$DEMO_TMP/f-env.json"
check not "$SUPINE" "$DEMO_TMP/f-env.json"
check not "$MULTI" "$DEMO_TMP/f-env.json"
check not "$LIP_SYNC" "$DEMO_TMP/f-env.json"

# (g) create then remove ~/.openclinxr-cache/grok-voice under the temp HOME.
# Scenario-runtime also re-misses at g-create: the env var is unset again.
mkdir -p "$FAKE_HOME/.openclinxr-cache/grok-voice"
run_cache g-home-create
check has "$LIP_SYNC" "$DEMO_TMP/g-home-create.json"
check not "$SUPINE" "$DEMO_TMP/g-home-create.json"
check not "$MULTI" "$DEMO_TMP/g-home-create.json"
rm -rf "$FAKE_HOME/.openclinxr-cache/grok-voice"
run_cache g-home-remove
check has "$LIP_SYNC" "$DEMO_TMP/g-home-remove.json"
check not "$SUPINE" "$DEMO_TMP/g-home-remove.json"
check not "$MULTI" "$DEMO_TMP/g-home-remove.json"

# (h) append a comment to a source module pp-seal loads; dependents rerun
# (generated-drive-scalar reads every source file as text, so it reruns too).
cp "$SOURCE_MOD" "$DEMO_TMP/source.bak"
printf '\n// is89 demo probe comment\n' >> "$SOURCE_MOD"
run_cache h-source
check has "$PP_SEAL" "$DEMO_TMP/h-source.json"
check not "$MULTI" "$DEMO_TMP/h-source.json"
check not "$SESSION" "$DEMO_TMP/h-source.json"
check not "$SCENARIO" "$DEMO_TMP/h-source.json"
cp "$DEMO_TMP/source.bak" "$SOURCE_MOD"

# (i) dist presence: a new .js file appears in xr-sync-client/dist, which
# xr-sync-server's T5 lists/stats/reads. (pp-seal + generated-drive-scalar
# also re-miss from the (h) restore flip.)
printf 'export {};\n' > "$DIST_PROBE"
run_cache i-dist
check has "$SYNC_SERVER" "$DEMO_TMP/i-dist.json"
check not "$MULTI" "$DEMO_TMP/i-dist.json"
check not "$LIP_SYNC" "$DEMO_TMP/i-dist.json"
check not "$SESSION" "$DEMO_TMP/i-dist.json"
rm -f "$DIST_PROBE"

restore_all
echo "--- git status (expect clean apart from tools/test-result-cache/) ---"
STATUS="$(git status --porcelain | grep -v 'tools/test-result-cache/' || true)"
if [ -n "$STATUS" ]; then
  echo "$STATUS" >&2
  fail "git status not clean after restore"
fi
echo "DEMO PASS: steps a-i behaved as asserted; tree restored clean."
echo "demo artifacts kept at $DEMO_TMP"
