#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$#" -ge 1 ] || { echo 'usage: run.sh ABSOLUTE_SOURCE_LANE [rung flags]' >&2; exit 2; }
lane=$1
shift
export Q72_WARD_DIAGNOSTIC_LAUNCH="$ROOT/../ward-encoded/launch-encoded.sh"
export Q72_WARD_DIAGNOSTIC_OUTPUT="$ROOT"
export Q72_WARD_DIAGNOSTIC_PATCH="$ROOT/../ward-encoded/receiver-queue.patch"
if [ "${Q72_WARD_RX_MATCH:-0}" = 1 ]; then
  export Q72_WARD_DIAGNOSTIC_PATCH="$Q72_WARD_DIAGNOSTIC_PATCH:$ROOT/receiver/receiver-match.patch"
fi
if [ "${Q72_WARD_RX_AGE40:-0}" = 1 ] || [ "${Q72_WARD_RX_AGE30:-0}" = 1 ]; then
  export Q72_WARD_DIAGNOSTIC_PATCH="$Q72_WARD_DIAGNOSTIC_PATCH:$ROOT/receiver-age.patch"
fi
export Q72_WARD_TRACE_DECODE=1
export Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long
export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1
exec python3 "$ROOT/../ward-live/integrated/run-ward-ladder.py" "$ROOT/.." "$lane" --rates 90 --bitrate 12 "$@"
