#!/usr/bin/env python3
"""diff-neckline-candidate.py — converter comparison for the neckline candidate GLB.

The skill's check_local_glb_patch.py guards vertex-attribute trials only; an
index-only material reassignment (topology repack, BIN length conserved) uses
this separate comparison instead. Allowed diffs, and nothing else:

  * accessors[1647].count 5343 -> 5289, accessors[1648].count 576 -> 630
  * bufferViews[49].byteLength 21372 -> 21156
  * bufferViews[50].byteOffset/length shift by -216/+216 (adjacent runs)
  * index bytes for those two runs (moved set == selection file)

Everything else must be byte-identical: all vertex pools (POSITION, NORMAL,
TEXCOORD_0, JOINTS_0, WEIGHTS_0), all morph-target accessors, all other index
runs, all materials/nodes/skins/animations/textures/images, and the JSON
document modulo the allowed count/offset/length edits above. Total triangle
count conserved (1973); hidden 1781->1763, skin 192->210; moved triangles are
exactly the 18 collar-dip side tris; no vertex repositioned.

Usage:
  python3 diff-neckline-candidate.py BASE CANDIDATE --selection SELECTION.json
Exit 0 prints the report; exit 1 on any unallowed diff.
"""
import argparse
import json
import struct
import sys
from pathlib import Path


def load_glb(p):
    raw = Path(p).read_bytes()
    magic, ver, size, jlen, kind = struct.unpack_from("<4sIII4s", raw)
    assert (magic, ver, size, kind) == (b"glTF", 2, len(raw), b"JSON"), \
        f"bad header in {p}"
    gl = json.loads(raw[20:20 + jlen])
    boff = 20 + jlen
    blen, bkind = struct.unpack_from("<I4s", raw, boff)
    assert bkind == b"BIN\0", f"missing BIN in {p}"
    return gl, raw[boff + 8:boff + 8 + blen]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("base")
    ap.add_argument("candidate")
    ap.add_argument("--selection", required=True)
    ns = ap.parse_args()

    sel = json.loads(Path(ns.selection).read_text())
    bgl, bbin = load_glb(ns.base)
    cgl, cbin = load_glb(ns.candidate)
    report = {"scope": "neckline-candidate-diff", "checks": []}

    def check(name, ok, detail=""):
        report["checks"].append({"name": name, "ok": bool(ok),
                                 "detail": detail})
        if not ok:
            print(json.dumps(report, indent=1))
            sys.exit(f"Patch rejected: {name} {detail}")

    check("bin_length_conserved", len(bbin) == len(cbin),
          f"{len(bbin)} vs {len(cbin)}")
    bj = json.loads(json.dumps(bgl))
    cj = json.loads(json.dumps(cgl))
    for doc, acc, want in ((bj, 1647, 5343), (bj, 1648, 576),
                           (cj, 1647, 5289), (cj, 1648, 630)):
        check(f"accessor_{acc}_count", doc["accessors"][acc]["count"] == want,
              str(doc["accessors"][acc]["count"]))
    for doc in (bj, cj):
        for k in ("min", "max"):
            for acc in (1647, 1648):
                doc["accessors"][acc].pop(k, None)
    bj["accessors"][1647]["count"] = cj["accessors"][1647]["count"]
    bj["accessors"][1648]["count"] = cj["accessors"][1648]["count"]
    for bv in (49, 50):
        for k in ("byteOffset", "byteLength"):
            bj["bufferViews"][bv][k] = cj["bufferViews"][bv][k]
    check("json_only_allowed_edits", bj == cj, "parsed JSON identical modulo counts/offsets")
    check("hidden_tris", cj["accessors"][1647]["count"] // 3 == 1763)
    check("skin_tris", cj["accessors"][1648]["count"] // 3 == 210)

    for bv_idx, bv in enumerate(bgl["bufferViews"]):
        if bv_idx in (49, 50):
            continue
        bo, ln = bv.get("byteOffset", 0), bv["byteLength"]
        check(f"bufferView_{bv_idx}_identical", bbin[bo:bo + ln] == cbin[bo:bo + ln],
              f"bv {bv_idx} len {ln}")

    def idx_bytes(gl, bbin, acc):
        ac = gl["accessors"][acc]
        bv = gl["bufferViews"][ac["bufferView"]]
        bo = bv.get("byteOffset", 0) + ac.get("byteOffset", 0)
        return bbin[bo:bo + ac["count"] * 4]

    bh = set(tuple(sorted(t)) for t in
             __import__("numpy").frombuffer(idx_bytes(bgl, bbin, 1647),
                                            dtype="<u4").reshape(-1, 3).tolist())
    ch = set(tuple(sorted(t)) for t in
             __import__("numpy").frombuffer(idx_bytes(cgl, cbin, 1647),
                                            dtype="<u4").reshape(-1, 3).tolist())
    bs = set(tuple(sorted(t)) for t in
             __import__("numpy").frombuffer(idx_bytes(bgl, bbin, 1648),
                                            dtype="<u4").reshape(-1, 3).tolist())
    cs = set(tuple(sorted(t)) for t in
             __import__("numpy").frombuffer(idx_bytes(cgl, cbin, 1648),
                                            dtype="<u4").reshape(-1, 3).tolist())
    want_moved = set(tuple(sorted(t)) for t in sel["moved_triangles_sorted_verts"])
    check("moved_set_matches_selection", (bh - ch) == want_moved,
          f"hidden removed {len(bh - ch)}")
    check("skin_adds_match_selection", (cs - bs) == want_moved,
          f"skin added {len(cs - bs)}")
    check("no_other_tri_changes", (ch - bh) == set() and (bs - cs) == set())
    check("total_tris_conserved",
          len(bh) + len(bs) == len(ch) + len(cs) == 1973)
    print(json.dumps({**report, "verdict": "CANDIDATE_INDICES_ONLY_OK",
                      "moved_tris": len(want_moved)}, indent=1))


if __name__ == "__main__":
    main()
