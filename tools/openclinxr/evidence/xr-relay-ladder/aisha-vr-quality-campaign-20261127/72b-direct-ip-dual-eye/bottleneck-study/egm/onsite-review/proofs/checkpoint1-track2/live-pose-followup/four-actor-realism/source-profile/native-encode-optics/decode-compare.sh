#!/bin/sh
# decode-compare.sh — CPU-only post-hardware optical join (own scope).
# Decodes the coordinator-staged EXAK Annex-B pair with the approved host
# ffmpeg hevc decoder and scores source vs decoded with q72o_compare.py.
# No device, no browser, no network, no GPU. Fails closed: any missing file,
# decode error, or comparer FAIL exits nonzero with no same-frame claim.
# Usage: sh decode-compare.sh [run-dir]
#   run-dir defaults to the newest runs/optics-exak-* under this dir.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUN=${1:-}
if [ -z "$RUN" ]; then
  RUN=$(ls -dt "$HERE"/runs/optics-exak-* 2>/dev/null | head -1 || true)
fi
if [ -z "$RUN" ] || [ ! -d "$RUN" ]; then
  echo "decode-compare REFUSED: no EXAK run dir (coordinator HW run pending)" >&2
  exit 2
fi
JOIN="$RUN/exak-result.json"
if [ ! -f "$JOIN" ]; then echo "decode-compare REFUSED: missing $JOIN" >&2; exit 2; fi
SEQ=$(python3 -c "import json;print(json.load(open('$JOIN'))['source']['poseSeq'])")
for E in L R; do
  IN="$RUN/exak_${SEQ}_${E}.h265"
  OUT="$RUN/decoded_${SEQ}_${E}.png"
  if [ ! -f "$IN" ]; then echo "decode-compare REFUSED: missing $IN" >&2; exit 2; fi
  SZ=$(wc -c <"$IN" | tr -d ' ')
  if [ "$SZ" -le 0 ] || [ "$SZ" -gt 16777216 ]; then echo "decode-compare REFUSED: eye file size $SZ ($E)" >&2; exit 2; fi
  ffmpeg -hide_banner -v error -y -c:v hevc -i "$IN" -frames:v 1 "$OUT" || {
    echo "decode-compare REFUSED: host hevc decode failed ($E)" >&2; exit 1; }
  if [ ! -f "$OUT" ]; then echo "decode-compare REFUSED: no decoded PNG ($E)" >&2; exit 1; fi
done
python3 "$HERE/q72o_compare.py" \
  --source-L "$RUN/source_${SEQ}_L.png" --source-R "$RUN/source_${SEQ}_R.png" \
  --decoded-L "$RUN/decoded_${SEQ}_L.png" --decoded-R "$RUN/decoded_${SEQ}_R.png" \
  --join "$JOIN" --out "$RUN/compare-report.json"
