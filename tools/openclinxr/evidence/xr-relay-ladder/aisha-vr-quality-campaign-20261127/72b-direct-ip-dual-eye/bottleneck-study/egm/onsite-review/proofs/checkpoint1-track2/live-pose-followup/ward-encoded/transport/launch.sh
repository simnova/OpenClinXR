#!/bin/sh
# launch.sh — Lane 72B encoded-pair gateway launcher (diagnostic).
# CLI contract mirrors the Ward producer (coordinator runs one CLI shape):
#   bash launch.sh --cert PATH --key PATH --gpu-gate ID --lane-dir PATH
#     --bind IP:PORT --origin ORIGIN --pairs N --raster 1 --bitrate-mbps N
#     --yaw-cycle 0,1,-1,4,-4 --yaw-period-sec SEC --frustum 2
#     --rate 20|45|60|72|90 --max-sec SEC --jsonl PATH
# Owns the gateway subprocess, prints WARD_ENCODED_GATEWAY_BASE once the
# loopback IPC plane is up, stops cleanly on SIGINT/SIGTERM. Coordinator
# runs only: the GO_GPU gate is verified before any socket is bound.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BIN="$DIR/build/ward-encoded-gateway"

CERT=""; KEY=""; GATE=""; LANEDIR=""
BIND="192.168.2.1:4433"; ORIGIN="http://127.0.0.1:60612"
PAIRS="90"; RASTER="1"; BITRATE="25"
YAW_CYCLE=""; YAW_PERIOD="5"; FRUSTUM="2"; RATE="20"; MAXSEC="120"; JSONL=""

while [ $# -gt 0 ]; do
  case "$1" in
    --cert) CERT="$2"; shift 2 ;;
    --key) KEY="$2"; shift 2 ;;
    --gpu-gate) GATE="$2"; shift 2 ;;
    --lane-dir) LANEDIR="$2"; shift 2 ;;
    --bind) BIND="$2"; shift 2 ;;
    --origin) ORIGIN="$2"; shift 2 ;;
    --pairs) PAIRS="$2"; shift 2 ;;
    --raster) RASTER="$2"; shift 2 ;;
    --bitrate-mbps) BITRATE="$2"; shift 2 ;;
    --yaw-cycle) YAW_CYCLE="$2"; shift 2 ;;
    --yaw-period-sec) YAW_PERIOD="$2"; shift 2 ;;
    --frustum) FRUSTUM="$2"; shift 2 ;;
    --rate) RATE="$2"; shift 2 ;;
    --max-sec) MAXSEC="$2"; shift 2 ;;
    --jsonl) JSONL="$2"; shift 2 ;;
    --help|-h)
      echo "usage: bash launch.sh --cert PATH --key PATH --gpu-gate ID --lane-dir PATH"
      echo "  --bind IP:PORT --origin ORIGIN --pairs N --raster 0|1 --bitrate-mbps N"
      echo "  --yaw-cycle 0,1,-1,4,-4 --yaw-period-sec SEC --frustum 0|1|2"
      echo "  --rate 1..90 --max-sec SEC --jsonl PATH"
      exit 0 ;;
    *) echo "launch.sh: unknown arg $1" >&2; exit 2 ;;
  esac
done

[ -n "$CERT" ] && [ -n "$KEY" ] && [ -n "$GATE" ] && [ -n "$LANEDIR" ] && [ -n "$JSONL" ] \
  || { echo "launch.sh: --cert --key --gpu-gate --lane-dir --jsonl are required" >&2; exit 2; }
# Caller gate handled here (same rule as the Ward producer): the gateway
# binary itself creates no Metal/VT state.
if [ -f "$LANEDIR/GO_GPU" ]; then
  head -c 512 "$LANEDIR/GO_GPU" | grep -q "^$GATE " \
    || { echo "launch.sh: GO_GPU gate mismatch in $LANEDIR (want leading '$GATE ')" >&2; exit 3; }
else
  echo "launch.sh: no GO_GPU file in $LANEDIR (coordinator-gated)" >&2; exit 3
fi
case "$RASTER" in
  0|1) ;;
  *) echo "launch.sh: --raster must be 0|1" >&2; exit 2 ;;
esac
if [ ! -x "$BIN" ]; then
  echo "launch.sh: building gateway (missing $BIN)" >&2
  bash "$DIR/build.sh" >&2 || exit 1
fi

NLOG=$(dirname -- "$JSONL")/ward-encoded-gateway.stdout.log
mkdir -p "$(dirname -- "$JSONL")"
: > "$NLOG"

"$BIN" --cert "$CERT" --key "$KEY" --gpu-gate "$GATE" --lane-dir "$LANEDIR" \
  --bind "$BIND" --origin "$ORIGIN" --pairs "$PAIRS" --raster "$RASTER" \
  --bitrate-mbps "$BITRATE" ${YAW_CYCLE:+--yaw-cycle "$YAW_CYCLE"} \
  --yaw-period-sec "$YAW_PERIOD" --frustum "$FRUSTUM" --rate "$RATE" \
  --max-sec "$MAXSEC" --jsonl "$JSONL" >>"$NLOG" 2>&1 &
GPID=$!

cleanup() {
  if kill -0 "$GPID" 2>/dev/null; then kill -TERM "$GPID" 2>/dev/null || true; fi
  wait "$GPID" 2>/dev/null || true
}
trap 'cleanup; exit 130' INT TERM

# Surface the loopback IPC base (run-owned capability prefix, not a
# credential) once the gateway prints it; fail fast on early exit.
DBASE=""
for _ in $(seq 1 150); do
  if ! kill -0 "$GPID" 2>/dev/null; then
    echo "launch.sh: gateway exited during startup; see $NLOG" >&2
    tail -n 20 "$NLOG" >&2 || true
    wait "$GPID" || exit "$?"
    exit 1
  fi
  DBASE=$(grep -m1 '^WARD_ENCODED_GATEWAY_BASE=' "$NLOG" 2>/dev/null | cut -d= -f2- || true)
  [ -n "$DBASE" ] && break
  sleep 0.2
done
[ -n "$DBASE" ] || { echo "launch.sh: timed out waiting for gateway base" >&2; cleanup; exit 1; }
echo "WARD_ENCODED_GATEWAY_BASE=$DBASE"

NRC=0
wait "$GPID" || NRC=$?
trap - INT TERM
exit "$NRC"
