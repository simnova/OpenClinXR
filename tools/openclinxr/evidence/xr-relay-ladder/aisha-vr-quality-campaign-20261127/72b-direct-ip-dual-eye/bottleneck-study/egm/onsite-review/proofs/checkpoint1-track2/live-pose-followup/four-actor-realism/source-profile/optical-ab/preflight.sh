#!/bin/sh
# preflight.sh -- CPU-only preflight for optical-ab (no device/browser/GPU/board/git).
# Writes only under $JOB_TMP (per-job temp); never writes to sibling scopes.
set -eu
AB=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
JOB_TMP=$(mktemp -d "${TMPDIR:-/tmp}/openclinxr-optical-ab-XXXXXX")
cleanup() { rm -rf "$JOB_TMP"; }
trap cleanup EXIT INT TERM
echo "optical-ab preflight (CPU only)"
python3 -m py_compile "$AB/score-fidelity.py"
echo "PASS py_compile score-fidelity.py"
sh -n "$AB/preflight.sh"
echo "PASS sh -n preflight.sh"
python3 "$AB/score-fidelity.py" --self-test
echo "PASS synthetic paired sample (good PASS, bad-seq/bad-digest FAIL_IDENTITY, swapped FAIL_SWAP, black FAIL_NONBLACK)"
# Real decoded packet parses (read-only, sibling scope untouched).
OPTICAL_JSON="/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/optical-proof/run/optical-packet.json"
OPTICAL_PNG="/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/optical-proof/run/optical.png"
python3 - "$OPTICAL_JSON" "$OPTICAL_PNG" <<'PY'
import base64, hashlib, json, struct, sys, zlib
jp, pp = sys.argv[1], sys.argv[2]
d = json.loads(open(jp).read())
assert d["source"] == "DECODED_SOURCE", d["source"]
assert d["route"] == "VideoFrame.clone->createImageBitmap->OffscreenCanvas2d->png", d["route"]
assert (d["poseSeq"], d["epoch"], d["xrFrame"]) == (2798, 1, 2804), d
assert d["capDigest"] == "2ab7b2b0", d["capDigest"]
assert (d["codedW_L"], d["codedH_L"], d["codedW_R"], d["codedH_R"]) == (1792, 1792, 1792, 1792)
raw = open(pp, "rb").read()
assert raw[:8] == b"\x89PNG\r\n\x1a\n"
off = 8; w = h = None
while off + 8 <= len(raw):
    ln = struct.unpack(">I", raw[off:off+4])[0]
    typ = raw[off+4:off+8]
    if typ == b"IHDR":
        w = struct.unpack(">I", raw[off+8:off+12])[0]
        h = struct.unpack(">I", raw[off+12:off+16])[0]
    off += 12 + ln
    if typ == b"IEND":
        break
assert (w, h) == (3584, 1792), (w, h)
assert len(raw) == d["pngBytes"] == 6967635, len(raw)
assert hashlib.sha256(raw).hexdigest() == d["pngSha256"] == "7dd857fa593cd305709d22e966f410b10e3fc9633405dc029da8f57a1787ea11"
print(f'PASS real decoded packet poseSeq=2798 epoch=1 xrFrame=2804 capDigest=2ab7b2b0 png=3584x1792 sha256 ok (join BLOCKED-needs-source-anchor, no same-frame claim)')
PY
echo "OPTICAL_AB_CPU_PREFLIGHT_OK"
rm -rf "$AB/__pycache__"
