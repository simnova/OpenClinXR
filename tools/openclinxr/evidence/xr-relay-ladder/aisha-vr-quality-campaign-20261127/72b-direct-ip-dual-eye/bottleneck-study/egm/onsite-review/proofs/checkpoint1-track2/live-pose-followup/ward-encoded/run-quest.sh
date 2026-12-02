#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$#" -ge 1 ] || { echo 'Usage: run-quest.sh ABSOLUTE_SOURCE_LANE [rate-ladder flags]' >&2; exit 2; }
LANE=$1
shift
export Q72_WARD_DIAGNOSTIC_LAUNCH="$ROOT/launch-encoded.sh"
export Q72_WARD_DIAGNOSTIC_OUTPUT="$ROOT"
exec python3 "$ROOT/../ward-live/integrated/run-ward-ladder.py" "$ROOT/.." "$LANE" "$@"
