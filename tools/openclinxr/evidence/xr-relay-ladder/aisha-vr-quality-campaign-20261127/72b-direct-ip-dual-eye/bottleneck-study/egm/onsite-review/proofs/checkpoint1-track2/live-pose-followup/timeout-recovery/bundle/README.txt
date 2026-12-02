# timeout-recovery instrument pack (lab-only, offline)

Stated instrument: 132ms whole-pair rejection proxy on the /frame
(experiment) route only — the offer arriving with exactly
Q72_FAULT_AFTER_ADMITTED prior admissions is held Q72_FAULT_HOLD_MS
(default 132ms), then forced through the REAL SendPairGen admission gate
with a stale generation (409 + recover, server rekey, dependency
invalidation intact). Default-off: env unset = byte-identical stock path.

## Reconstruct (offline, no hardware)

```sh
bash bundle/prepare.sh [--lane-transport PATH]
```

Uses pinned stock `../ward-encoded/transport/{gateway.go,gateway_offline_test.go,build.sh,launch.sh}`
+ `bundle/gateway.patch` + `bundle/fault_inject_test.go`. Writes only the
configurable scratch dir (`${Q72_FAULT_BUILD_DIR:-timeout-recovery/.fault-gwbuild}`).
Composes the existing `build.sh` (vet + test + build, `GOPROXY=off`) and
verifies the patched `gateway.go` using the SHA-256 of the gateway
source measured in this experiment. No copied full gateway, stock tests, binary, or
`go.mod` replace path is checked in here.

## Hardware run (existing runner, unchanged)

```sh
Q72_FAULT_AFTER_ADMITTED=1800 Q72_FAULT_HOLD_MS=132 Q72_FAULT_GWDIR=<timeout-recovery>/.fault-gwbuild sh run-fault.sh <ABSOLUTE_SOURCE_LANE> --dwell 45 --batch-max-sec 300
```

`Q72_FAULT_GWDIR` must point at the prepared scratch dir (contains
`launch.sh` + `build/ward-encoded-gateway`); `run-fault.sh` and
`launch-fault.sh` are unchanged. Control: unset fault env +
`Q72_FAULT_ARM=arm-control`.

## Contents

- `gateway.patch` — stock `gateway.go` -> measured `gw-fault/gateway.go`
- `fault_inject_test.go` — focused offline fault test (one-shot 409+recover, disabled-path inert)
- `prepare.sh` — scratch reconstruct + digest check + existing `build.sh`
- `receipt.txt` — shas + offline build/test proof
