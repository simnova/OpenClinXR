#!/bin/sh
# preflight.sh — CPU-only preflight for the optics EXAK stage (own scope).
# No GPU, no VT, no Electron, no network. Runs: syntax, build, proof CLI,
# node geometry/arm gates, comparer self-test, host ffmpeg hevc presence +
# a synthetic CPU HEVC roundtrip (libx265 encode -> hevc decode -> PNG dims)
# proving the decode-compare host path. Writes preflight-report.json
# (measured:false, synthetic:true). The coordinator owns the measured run.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
TMP=$(mktemp -d /private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/q72o-preflight-XXXXXX)
trap 'rm -rf "$TMP"' EXIT INT TERM

node --check "$HERE/check.mjs"
node --check "$HERE/q72o_optics_ward.cjs"
/bin/sh "$HERE/build.sh" all
PROOF_OUT=$("$HERE/q72o_proof" --allow-cpu-proof)
echo "$PROOF_OUT" | python3 -c "import json,sys;d=json.load(sys.stdin);assert d['valid'] is True and d['measured'] is False, d;print('proof-cli: valid:true measured:false')"
node -e "const m=require('$HERE/q72o_optics.node');if(m.geometry(3584,1824)!==1||m.geometry(3584,1792)!==0)throw new Error('gate');console.log('node-geometry: ok')"
python3 "$HERE/q72o_compare.py" --self-test
ffmpeg -hide_banner -v error -y -f lavfi -i testsrc=size=128x128:rate=1:duration=1 \
  -c:v libx265 -x265-params keyint=1:repeat-headers=1 -pix_fmt yuv420p "$TMP/synth.h265"
ffmpeg -hide_banner -v error -y -c:v hevc -i "$TMP/synth.h265" -frames:v 1 "$TMP/synth.png"
DIM=$(python3 -c "
import struct
raw=open('$TMP/synth.png','rb').read()
w,h=struct.unpack('>II',raw[16:24])
print('%dx%d'%(w,h))")
if [ "$DIM" != "128x128" ]; then echo "preflight REFUSED: synthetic roundtrip dims $DIM" >&2; exit 1; fi
echo "host-roundtrip: libx265->hevc $DIM ok (CPU-only)"
node "$HERE/check.mjs" > "$TMP/check-lines.txt"
tail -1 "$TMP/check-lines.txt" | python3 -c "import json,sys;d=json.load(sys.stdin);assert d['pass'] is True, d;print('check.mjs: pass:true')"
NCHECKS=$(grep -c '^PASS' "$TMP/check-lines.txt")
python3 - "$HERE" "$NCHECKS" <<'EOF'
import json, sys, datetime
here, n = sys.argv[1], int(sys.argv[2])
rep = {
    "scope": "mac-only",
    "stage": "q72o-cpu-preflight",
    "atUTC": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "valid": True,
    "measured": False,
    "synthetic": True,
    "kind": "cpu-validation-only",
    "claims": {
        "exactOffscreenIOSurfaceContents": False,
        "liveNativeEncoder": False,
        "exactEyePixelParityMeasured": False,
    },
    "checks": {
        "nodeSyntax": True,
        "buildAll": True,
        "proofCliValid": True,
        "nodeGeometryGate": True,
        "comparerSelfTest": True,
        "hostHevcRoundtrip128": True,
        "checkMjsPass": True,
        "checkMjsCount": n,
    },
    "hostCodecs": "ffmpeg 8.1 CPU hevc decoder present; synthetic libx265->hevc 128x128 PNG roundtrip ok",
    "pendingCoordinator": [
        "GO_GPU hardware run: run-optics.sh hardware (3 warm + 1 EXAK key pair + stale control)",
        "decode-compare.sh on the staged run dir (host hevc decode + q72o_compare.py join)",
    ],
    "reason": None,
}
open(here + "/preflight-report.json", "w").write(json.dumps(rep, indent=1) + "\n")
print("preflight-report.json: valid:true measured:false checks:%d" % n)
EOF
