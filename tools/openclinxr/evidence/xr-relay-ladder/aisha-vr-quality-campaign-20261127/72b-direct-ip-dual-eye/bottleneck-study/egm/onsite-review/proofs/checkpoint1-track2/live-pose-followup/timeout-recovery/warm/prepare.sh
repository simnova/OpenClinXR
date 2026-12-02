#!/bin/sh
# Reconstruct the measured WebCodecs warm-rekey treatment from its stock source.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
STOCK="$ROOT/../ward-encoded/live"
OUT="$ROOT/.warm-source"
mkdir -p "$OUT"
cp "$STOCK/ward-encoded.mjs" "$STOCK/ward-encoded-driver.js" "$OUT/"
cd "$OUT"
patch -p1 -s < "$ROOT/warm/encoder-rekey.patch"
shasum -a 256 -c "$ROOT/warm/encoder-rekey.sha256"
node --check ward-encoded.mjs
node --check ward-encoded-driver.js
