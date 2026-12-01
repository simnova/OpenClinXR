# 72B QoS placement harness — 5 s native Thread Activity (proof only)

Root: `tsk_dac12e378075d6f3`. Scope is placement proof only, no promotion.

## What this is

One actual 5 s native placement check for the default-off Darwin sender
scheduling bundle (`Q72_SCHED_BUNDLE=1`):

- actual 90 Hz release loop (fixture-replay pacer, `role=pacer`), and
- actual pinned quic-go@v0.66.0 `sendQueue.Run` worker
  (`role=send-queue`, including recreated workers),

each emitting one stderr marker with actual Mach TID + requested/effective QoS:

```text
q72-sched role=<pacer|send-queue> tid=<mach-tid> requested=<QoS> effective=<QoS>
```

The harness attaches once with `xctrace` Thread Activity for 5 s to the
treatment PID during steady loopback release, exports `toc.xml` +
`thread-state.xml`, and reports `Running` core-type/duration for the two
expected live TIDs using the existing nested-ref thread-state parser. It
records role specificity and makes no assumptions about priority or core
index, never calls priority 47, never claims P-core affinity.

## What this is not

- Not a receipt/budget passage claim. The 60 s loopback bench is terminated
  after the 5 s trace + export; incomplete bench is expected and recorded.
- Not a Quest/Wi-Fi claim. Loopback only: 127.0.0.1 + headed desktop Chrome,
  same confound as `local-wire.mjs`.
- Not a promotion gate. Output is `placement-result.json` with verdict
  `VERIFIED`/`UNVERIFIED` + explicit reason; `result.json` promotion is out
  of scope.
- Worker performs no renderer/device/native tracing. Coordinator runs the
  single bounded command under the existing campaign GPU mutex
  (`run-hardware.py`, `.gpu.lock` + `GO_GPU` gate). This directory only
  stages the harness; `node --check` / `py_compile` / `bash -n` are the only
  worker-side checks.

## Files (owned here; nothing else touched)

- Binary under test: the sibling `../fixture-replay-qos-bundle` — exactly the
  same artifact built by the root `proofs/qos-setup/build.sh` (single
  reproducible executable, off/on via env; hash recorded per run). This
  harness builds no alternate variant: no placement-local builder, no
  `placement/bin/` output.
- `run-placement-5s.sh` — the one bounded coordinator harness. Reuses the
  exact source loopback driver via a transient same-directory patched copy
  (exact-string `REPLAY_BIN` redirect + goChild stderr spool mirror + one
  controlled go-pid marker, each count-asserted, diff-verified, unique
  `.placement-transient-*` path, same module + npm resolution; launched via
  python3 setsid+exec node, no setsid binary), runs it under
  `Q72_SCHED_BUNDLE=1` + `Q72_DIAGNOSTIC_SEND_PATH=baseline`, waits for both
  effective role markers + bench-ready marker, resolves the exact child PID
  from the spool marker (no pgrep), attaches `xctrace` Thread Activity
  (instrument only, no template) 5 s to the treatment PID during steady
  release, spools logs, awaits export completion, parses markers +
  thread-state, saves binary hash + command + raw result. Stops/cleans only
  owned processes (owned driver group, xctrace, transient copy) with timeouts.
- `parse-markers.py` — explicit role-regex args (default pacer/send-queue
  patterns) plus generic JSON marker output. Enforces once-per-role,
  `requested == effective == USER_INTERACTIVE`, distinct TIDs.
- `placement-thread-state.py` — vendored minimal thread-state parser
  (nested `ref=` resolution, same as source `analyze_native.py`) reporting
  `Running` core-type/duration per expected TID with role specificity.
- `HARNESS-COMMAND.txt` — exact coordinator invocation (one bounded
  `run-hardware.py` command against the sibling root-built binary).

## Exact invocation (coordinator only)

See `HARNESS-COMMAND.txt`. Shape:

```bash
python3 <campaign>/run-hardware.py --seconds 180 72b-direct-ip-dual-eye <run-id> -- \
  /bin/bash <placement>/run-placement-5s.sh \
    --replay-bin <proofs-qos-setup>/fixture-replay-qos-bundle \
    --source-lane /Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye \
    --out <new-empty-dir> \
    --lock-owner <run-id>
```

`--lock-owner` must equal `<run-id>` (matches `GO_GPU` first token, same as
`local-wire.mjs`). `--source-lane` defaults to the brief's live-evidence path;
source fixture + viewer stay there (not copied). `--replay-bin` is the sibling
`proofs/qos-setup/fixture-replay-qos-bundle` built by the root `build.sh`
(same SHA as the root builder's `build.sha256`); no placement-local build.

## Control expectations

- Loopback route only (`127.0.0.1`, ephemeral ports, `--allow-origin` +
  `--allow-cidr 127.0.0.1/32`); headed Chrome required (headless refused by
  driver); no Wi-Fi/ADB/device.
- Env scrubbed like the driver: `Q72_DIAGNOSTIC_*`/`QLOGDIR` cleared, then
  `Q72_DIAGNOSTIC_SEND_PATH=baseline` + `Q72_SCHED_BUNDLE=1` set explicitly.
  Any other `Q72_SCHED_BUNDLE` value fails closed at arm time.
- `xctrace record --instrument 'Thread Activity' --attach <treatment-PID>
  --time-limit 5s` runs once (instrument only, no System Trace template);
  spool preserved; export awaited (`--toc` + thread-state `--xpath`); empty
  export fails closed (no forced match, no silent fallback).
- Thread-state parse resolves nested `ref=` chains (same as
  `analyze_native.py`); `Running` reported as observed `core` fmt
  (e.g. `CPU 2 (P Core)`) + duration ns per core-type per TID. Priority and
  core-index values are reported only as observed notes; no assertion.
- Verdict `VERIFIED` requires: both roles present once, both
  `requested == effective == USER_INTERACTIVE`, distinct TIDs, each TID has
  ≥1 `Running` segment, and EACH TID has `Running` time on at least one
  observed `P Core` fmt. Otherwise `UNVERIFIED` with explicit reason
  (default-QoS role or missing per-role P-core witness ⇒ unverified).
- Outputs in `--out`: `command.txt`, `binary.sha256`, `driver.spool.log`,
  `xctrace.spool.log`, `placement.trace/` (dir), `toc.xml`,
  `thread-state.xml`, `markers.json`, `placement-result.json`.
  Bench completion is not required; driver killed after export (proof only).
