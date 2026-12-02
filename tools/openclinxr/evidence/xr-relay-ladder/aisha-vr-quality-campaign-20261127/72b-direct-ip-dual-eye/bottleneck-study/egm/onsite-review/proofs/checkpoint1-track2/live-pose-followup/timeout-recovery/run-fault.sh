#!/bin/sh
# run-fault.sh — timeout-recovery hardware runner (evidence-only overlay).
# Same receiver treatment as the quest-pairing exact-30 candidate
# (queue3 + rxMatch + age30 + fastSubmitIndex), same 90 Hz / 1792^2 / 4x MSAA /
# 12 Mb/s / full live Ward, same yaw coverage 0,1,-1,4,-4. Only the gateway
# binary and one-shot fault env differ; the Mac sender is the stock
# checked-in ward-encoded.mjs unless Q72_FAULT_MJSDIR points at a
# private instrumented copy. Outputs stay under timeout-recovery/.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$#" -ge 1 ] || { echo 'usage: run-fault.sh ABSOLUTE_SOURCE_LANE [rung flags]' >&2; exit 2; }
lane=$1
shift
ARM="${Q72_FAULT_ARM:-arm-fault}"
export Q72_WARD_DIAGNOSTIC_LAUNCH="$ROOT/launch-fault.sh"
export Q72_WARD_DIAGNOSTIC_OUTPUT="$ROOT/$ARM"
export Q72_WARD_DIAGNOSTIC_PATCH="$ROOT/../ward-encoded/receiver-queue.patch:$ROOT/../quest-pairing/receiver/receiver-match.patch:$ROOT/../quest-pairing/receiver-age.patch"
export Q72_WARD_TRACE_DECODE=1
export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
export Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1
exec python3 "$ROOT/../ward-live/integrated/run-ward-ladder.py" "$ROOT/.." "$lane" --rates 90 --bitrate 12 "$@"
