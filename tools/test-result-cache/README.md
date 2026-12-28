# Test-result cache (IS-89)

Opt-in per-test-file result cache for the spine unit check. It does not change
`pnpm spine`, the root Vitest config, CI workflows, or any test. Nothing calls
it automatically; run it explicitly:

```bash
node tools/test-result-cache/run.mjs [--cache-dir DIR] [--json OUT] [test files...]
node tools/test-result-cache/run.mjs --shadow [--no-store] [--cache-dir DIR] [--json OUT] [test files...]
node --test tools/test-result-cache/runner.node-test.mjs
```

With no file arguments it uses the same 751-file list as `tools/spine/checks/unit.ts`,
and runs misses with the same Vitest flags (`--maxWorkers min(8, cores)`,
`--fileParallelism`, `--testTimeout 30000`, `--hookTimeout 60000`).

## How inputs become trackable

Each test file runs in its own Vitest fork. A worker preload (`tracer.mjs`)
records the file reads, stats, directory listings, existence checks (including
absences), child processes and network hosts that the file actually used.
Vitest's `recordDependencies` supplies the loaded module graph. Environment
inputs are declared statically: every environment variable named in the test
file or its loaded modules, plus keys the test stubs with `vi.stubEnv`.
Const-string keys (`const STORE_ENV_VAR = "OPENCLINXR_ASSET_STORE"`) and
const-array loop keys (save/restore over a fixed key list) resolve to their
literal names. (Runtime env tracing via a `process.env` Proxy was dropped
because it breaks `vi.stubEnv`.) Spreads and enumerations that only build a
child-process env (`env: { ...process.env }`, env-named variables passed on
as spawn envs, `*Env*` helper results used as spawn envs) are not whole-env
reads by the test itself: uncacheable children rerun anyway, traced
children declare their own env reads, and probed git reads additionally
declare `GIT_*`/`PATH`/`HOME`. Genuinely dynamic access (unresolved computed
keys, in-process enumeration) still declares the whole environment except
known per-run CI variables.

A passing file's record stores the state of each declared input. On the next
run the runner probes those inputs: file content hashes, absence, directory
listings, env value hashes, `git show`/`git rev-parse` stdout hashes, tool
version probes, and globals (Node, platform, Vitest, root config, lockfile,
worker count, timeouts, harness files). If everything matches, the recorded
pass is reused and the file is not executed. Otherwise the file reruns and the
reason is printed (`fs-input-changed:...`, `env-changed:...`,
`module-changed:...`).

Only passes are stored. A failed, errored or missing file is reported, makes
the runner exit non-zero, and is rerun every time. Some child processes are
probeable or declarable: git reads (including `check-ignore` with captured
stdin replayed), pure `node -e` literals, batch `tsc -p` runs (compiler
version probed, workspace source trees declared), file ops whose every path
argument is under a test-created root, and synchronous Node-based children
(`node`, `tsx`, `pnpm exec tsx/node`) into which the tracer propagates
itself — their file reads merge into the parent test's inputs, and their
script import graphs are declared statically (module loading bypasses the
fs patches). Everything else (native servers such as `mongod`, the
`tsc --api` protocol, nested vitest runs, python/mise children, git writes,
external network) is marked uncacheable and always runs.

## Shadow mode

`--shadow` (or `IS89_SHADOW=1`) connects the cache to a normal run without
skipping anything, so reuse soundness can be measured. The runner probes
and classifies every candidate exactly as in normal mode (would-be hits vs
misses), then executes every candidate — would-be hits included — with the
same Vitest invocation normal mode uses for misses. A would-be hit whose
actual result is not `passed` (failed, errored, or missing from the report)
is a **soundness violation**: it is printed as `SOUNDNESS VIOLATION ...`,
listed in the JSON output, and makes the runner exit non-zero (any executed
failure or non-zero Vitest exit also exits non-zero, as in normal mode).

Shadow mode prints and, with `--json`, reports a `shadow` object:
`total`, `wouldReuse` (would-be hits), `wouldRerun` (misses), `executed`,
`failed`, `soundnessViolations` (count), `soundnessViolationFiles`
(`[{file, status}]`), and a `missReasonHistogram` keyed by miss-reason
prefix. Without `--shadow` the JSON and console output are unchanged.
Shadow mode still stores PASS records for passed files by default, exactly
like normal mode; `--no-store` probes, executes and compares without
writing any record.

## Known limitations

- An input read only on a code path that no recorded run took is not declared.
  Recorded absences and trigger inputs cover branch flips caused by declared
  inputs, but not every case.
- Wall-clock time, randomness and machine load are not traced. A timing
  assertion that passes once can be reused later.
- Loopback network calls are treated as in-process.
- Variables that launchers add (`heavy-slot` sets
  `CELLIX_VITEST_MAX_WORKERS`, `TURBO_CONCURRENCY`, npm variables) no longer
  invalidate files through a whole-environment hash; they only invalidate
  files that declare those names by reading them literally (for example the
  cellix config tests that read `CELLIX_VITEST_MAX_WORKERS`).
- Listing the shared tmpdir root is not a declared input (tests list it to
  clean up their own prefixed entries); a test that asserted exact tmpdir
  contents would be flaky under parallel runs by construction.
