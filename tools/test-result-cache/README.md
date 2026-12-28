# Test-result cache (IS-89)

Opt-in per-test-file result cache for the spine unit check. It does not change
`pnpm spine`, the root Vitest config, CI workflows, or any test. Nothing calls
it automatically; run it explicitly:

```bash
node tools/test-result-cache/run.mjs [--cache-dir DIR] [--json OUT] [test files...]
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
(Runtime env tracing via a `process.env` Proxy was dropped because it breaks
`vi.stubEnv`.) Dynamic `process.env` access (computed keys, spreads,
enumeration) declares the whole environment except known per-run CI variables.

A passing file's record stores the state of each declared input. On the next
run the runner probes those inputs: file content hashes, absence, directory
listings, env value hashes, `git show`/`git rev-parse` stdout hashes, tool
version probes, and globals (Node, platform, Vitest, root config, lockfile,
worker count, timeouts, harness files). If everything matches, the recorded
pass is reused and the file is not executed. Otherwise the file reruns and the
reason is printed (`fs-input-changed:...`, `env-changed:...`,
`module-changed:...`).

Only passes are stored. A failed, errored or missing file is reported, makes
the runner exit non-zero, and is rerun every time. Files that do something the
tracer cannot probe later (non-git child processes such as `tsc`, `pnpm` or
`mongod`, git writes, external network) are marked uncacheable and always run.

## Known limitations

- An input read only on a code path that no recorded run took is not declared.
  Recorded absences and trigger inputs cover branch flips caused by declared
  inputs, but not every case.
- Wall-clock time, randomness and machine load are not traced. A timing
  assertion that passes once can be reused later.
- Loopback network calls are treated as in-process.
- The dynamic-environment hash includes variables that launchers add
  (`heavy-slot` sets `CELLIX_VITEST_MAX_WORKERS`, `TURBO_CONCURRENCY`, npm
  variables), so switching how the runner is invoked reruns about 60 files once.
- `config-rolldown` records the shared temp directory listing, which changes
  often, so that file usually reruns.
