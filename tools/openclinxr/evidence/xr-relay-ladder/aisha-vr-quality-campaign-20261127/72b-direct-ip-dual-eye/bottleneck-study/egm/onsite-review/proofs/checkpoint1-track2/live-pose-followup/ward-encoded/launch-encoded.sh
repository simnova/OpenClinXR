#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RATE=90
BITRATE=12
YAW=0,1,-1,4,-4
PERIOD=5
RASTER=1792x1792
MAX_SEC=100
LANE=
JSONL=
previous=
for arg do
    case "$previous" in
        --rate) RATE=$arg ;;
        --bitrate-mbps) BITRATE=$arg ;;
        --yaw-cycle) YAW=$arg ;;
        --yaw-period-sec) PERIOD=$arg ;;
        --raster) if [ "$arg" = 0 ]; then RASTER=1680x1760; fi ;;
        --max-sec) MAX_SEC=$arg ;;
        --lane-dir) LANE=$arg ;;
        --jsonl) JSONL=$arg ;;
    esac
    previous=$arg
done
[ -n "$LANE" ] && [ -n "$JSONL" ] || exit 2
gateway_log=$(dirname -- "$JSONL")/gateway-wrapper.txt
: > "$gateway_log"
"$ROOT/transport/launch.sh" "$@" > "$gateway_log" &
gateway_pid=$!
source_pid=
cleanup() {
    trap - EXIT INT TERM
    for pid in ${source_pid:-} "$gateway_pid"; do kill -TERM "$pid" 2>/dev/null || :; done
    for pid in ${source_pid:-} "$gateway_pid"; do wait "$pid" 2>/dev/null || :; done
}
trap 'cleanup; exit 130' INT TERM
trap 'cleanup' EXIT
i=0
base=
while [ "$i" -lt 75 ]; do
    base=$(sed -n 's/^WARD_ENCODED_GATEWAY_BASE=//p' "$gateway_log" | head -1)
    if [ -n "$base" ]; then break; fi
    kill -0 "$gateway_pid" 2>/dev/null || exit 1
    i=$((i + 1))
    sleep 0.2
done
[ -n "$base" ] || exit 1
node "$ROOT/live/ward-encoded.mjs" --driver-base "$base" --raster "$RASTER" \
    --rate "$RATE" --bitrate-mbps "$BITRATE" --yaw-cycle "$YAW" \
    --yaw-period-sec "$PERIOD" --max-sec "$MAX_SEC" --pair-path frame \
    --orig-ward "$LANE/ward" --jsonl "$(dirname -- "$JSONL")/browser-source.jsonl" &
source_pid=$!
wait "$source_pid"
