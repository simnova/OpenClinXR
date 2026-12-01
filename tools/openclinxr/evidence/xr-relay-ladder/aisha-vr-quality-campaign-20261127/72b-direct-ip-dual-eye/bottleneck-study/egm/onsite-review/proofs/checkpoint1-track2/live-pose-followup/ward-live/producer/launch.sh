#!/bin/sh
# launch.sh — Lane 72B live Ward pose-bound producer launcher (diagnostic).
# CLI contract (all flags long; cert/key/gpu-gate required):
#   bash launch.sh --cert PATH --key PATH --gpu-gate ID --lane-dir PATH
#     --bind IP:PORT --origin ORIGIN --pairs N --raster 1 --bitrate-mbps N
#     --yaw-cycle 0,1,-1,4,-4 --yaw-period-sec SEC --frustum 2
#     --rate 20|45|60|72|90 --max-sec SEC --jsonl PATH
# Spawns native ward-producer + Node ward-renderer (control plane), owns both
# subprocesses, stops cleanly on SIGINT/SIGTERM. Coordinator runs only: the
# native binary enforces the genuine GO_GPU gate before any VT/Metal create,
# and Ward readiness is verified (pinned actor + 4x MSAA + raster) before any
# pair is admitted. Nothing runs without the gate + headed Chrome + Ward page.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BIN="$DIR/build/ward-producer"
RENDERER="$DIR/ward-renderer.mjs"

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
[ -x "$BIN" ] || { echo "launch.sh: missing executable $BIN (run bash build.sh first)" >&2; exit 2; }
[ -f "$RENDERER" ] || { echo "launch.sh: missing $RENDERER" >&2; exit 2; }
command -v node >/dev/null 2>&1 || { echo "launch.sh: node not found" >&2; exit 2; }
# CPU-safe gate pre-check (fail fast; the native binary re-enforces before VT).
if [ -f "$LANEDIR/GO_GPU" ]; then
  head -c 512 "$LANEDIR/GO_GPU" | grep -q "^$GATE " \
    || { echo "launch.sh: GO_GPU gate mismatch in $LANEDIR (want leading '$GATE ')" >&2; exit 3; }
else
  echo "launch.sh: no GO_GPU file in $LANEDIR (coordinator-gated)" >&2; exit 3
fi
case "$RASTER" in
  0) RASTER_NAME="1680x1760" ;;
  1) RASTER_NAME="1792x1792" ;;
  *) echo "launch.sh: --raster must be 0|1" >&2; exit 2 ;;
esac

NLOG=$(dirname -- "$JSONL")/ward-producer.stdout.log
mkdir -p "$(dirname -- "$JSONL")"
: > "$NLOG"

cleanup() {
  for p in ${RENDER_PID:-} ${NATIVE_PID:-}; do
    if kill -0 "$p" 2>/dev/null; then kill -TERM "$p" 2>/dev/null || true; fi
  done
  for p in ${RENDER_PID:-} ${NATIVE_PID:-}; do
    wait "$p" 2>/dev/null || true
  done
}
trap 'cleanup; exit 130' INT TERM

# 1. Native producer (binds q72n transport + loopback ingest, prints driver base).
"$BIN" --cert "$CERT" --key "$KEY" --gpu-gate "$GATE" --lane-dir "$LANEDIR" \
  --bind "$BIND" --origin "$ORIGIN" --pairs "$PAIRS" --raster "$RASTER" \
  --bitrate-mbps "$BITRATE" ${YAW_CYCLE:+--yaw-cycle "$YAW_CYCLE"} \
  --yaw-period-sec "$YAW_PERIOD" --frustum "$FRUSTUM" --rate "$RATE" \
  --max-sec "$MAXSEC" --jsonl "$JSONL" >>"$NLOG" 2>&1 &
NATIVE_PID=$!

# 2. Wait for the native data-plane base (bounded; native gates before VT).
DBASE=""
for _ in $(seq 1 150); do
  if ! kill -0 "$NATIVE_PID" 2>/dev/null; then
    echo "launch.sh: native exited during startup; see $NLOG" >&2
    tail -n 20 "$NLOG" >&2 || true
    exit 1
  fi
  DBASE=$(grep -m1 '^WARD_PRODUCER_DRIVER_BASE=' "$NLOG" 2>/dev/null | cut -d= -f2- || true)
  [ -n "$DBASE" ] && break
  sleep 0.2
done
[ -n "$DBASE" ] || { echo "launch.sh: timed out waiting for native driver base" >&2; exit 1; }

# 3. Renderer control plane (ward-server + headed Chrome + CDP inject).
node "$RENDERER" --driver-base "$DBASE" --raster "$RASTER_NAME" &
RENDER_PID=$!

NRC=0
wait "$NATIVE_PID" || NRC=$?
# Native done (pairs complete, max-sec, SIGINT, or fatal): stop the renderer.
if kill -0 "$RENDER_PID" 2>/dev/null; then kill -TERM "$RENDER_PID" 2>/dev/null || true; fi
wait "$RENDER_PID" 2>/dev/null || true
trap - INT TERM
exit "$NRC"
