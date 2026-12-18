#!/usr/bin/env python3
"""A28: build the clinicReplay record from an A27 clinic freeze export.

Usage: a28-prep-clinic-replay.py GUIDES_CLINIC_JSON GUIDES_BIN GUIDES_URL OUT.json [--expect-projection 0|1]
Fails closed on guide sha1 mismatch, capsule count != 6, packed-length mismatch.
"""
import hashlib, json, pathlib, sys

gj_path, bin_path, url, out_path = sys.argv[1:5]
expect_proj = None
if "--expect-projection" in sys.argv:
    expect_proj = int(sys.argv[sys.argv.index("--expect-projection") + 1])
gj = json.load(open(gj_path))
cap = gj["capsulesInfo"]
data = pathlib.Path(bin_path).read_bytes()
sha1 = hashlib.sha1(data).hexdigest()
if sha1 != gj["sha1"]:
    raise SystemExit(f"guides bin sha1 {sha1} != freeze record {gj['sha1']} — refusing")
packed = cap["packed"]
if cap["count"] != 6 or len(packed) != 42:
    raise SystemExit(f"capsules count={cap['count']} packedLen={len(packed)} (need 6/42) — refusing")
if expect_proj is not None and cap.get("bodyProjection") != expect_proj:
    raise SystemExit(f"bodyProjection {cap.get('bodyProjection')} != expected {expect_proj} — refusing")
rec = {
    "guidesUrl": url,
    "guidesSha1": sha1,
    "groomMatrixWorld": cap["groomMatrixWorld"],
    "capsulesPacked": packed,
    "bodyProjection": cap.get("bodyProjection"),
}
pathlib.Path(out_path).write_text(json.dumps(rec, indent=1) + "\n")
print(f"wrote {out_path} guidesSha1={sha1} capsules=6 bodyProjection={cap.get('bodyProjection')}")
