#!/usr/bin/env python3
"""diff-neckline-triangle-candidate.py — converter comparison for the triangle candidate GLB.

The skill's check_local_glb_patch.py guards vertex-attribute trials only; an
index-only material reassignment (topology repack, BIN length conserved) uses
this separate comparison instead. Allowed diffs, derived from the explicit
selection file (no hardcoded counts):

  * accessors[1647/1648/1649/1650].count shifts by the moved set sizes
  * bufferViews for the affected runs: byteLength/byteOffset shifts inside
    each adjacent hidden->skin pair (total BIN length conserved)
  * index bytes for those runs (moved set == selection ownership mapping)

Everything else must be byte-identical: all vertex pools (POSITION, NORMAL,
TEXCOORD_0, JOINTS_0, WEIGHTS_0), all morph-target accessors, all other index
runs, all materials/nodes/skins/animations/textures/images, and the JSON
document modulo the allowed count/offset/length edits above. Total triangle
count conserved (2175 across both upper-chest pairs); no vertex repositioned.

Usage:
  python3 diff-neckline-triangle-candidate.py BASE CANDIDATE --selection SELECTION.json
Exit 0 prints the report; exit 1 on any unallowed diff.
"""
import argparse
import json
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import triangle_id_map as m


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
    codes = m.validate_selection(sel)
    by_hidden = m.split_by_prim(codes)
    assert set(sel.get("moves", {}).keys()) == set(str(k) for k in by_hidden), \
        "selection moves/derive mismatch"
    for h_acc, want in by_hidden.items():
        got = sel["moves"][str(h_acc)]["local_tri_ids"]
        assert sorted(got) == sorted(want), f"move list drift on acc{h_acc}"

    bgl, bbin = load_glb(ns.base)
    cgl, cbin = load_glb(ns.candidate)
    report = {"scope": "neckline-triangle-candidate-diff",
              "selected_codes": len(codes), "checks": []}

    def check(name, ok, detail=""):
        report["checks"].append({"name": name, "ok": bool(ok),
                                "detail": detail})
        if not ok:
            print(json.dumps(report, indent=1))
            sys.exit(f"Patch rejected: {name} {detail}")

    check("bin_length_conserved", len(bbin) == len(cbin),
          f"{len(bbin)} vs {len(cbin)}")
    # expected counts per accessor from the selection
    exp = {}
    for h_acc, s_acc in m.PAIRS:
        bh = bgl["accessors"][h_acc]["count"] // 3
        bs = bgl["accessors"][s_acc]["count"] // 3
        n = len(by_hidden.get(h_acc, []))
        exp[h_acc] = (bh - n) * 3
        exp[s_acc] = (bs + n) * 3
    for acc, want in exp.items():
        check(f"accessor_{acc}_count",
              cgl["accessors"][acc]["count"] == want,
              str(cgl["accessors"][acc]["count"]))
    bj = json.loads(json.dumps(bgl))
    cj = json.loads(json.dumps(cgl))
    for acc in exp:
        for k in ("min", "max"):
            bj["accessors"][acc].pop(k, None)
            cj["accessors"][acc].pop(k, None)
        bj["accessors"][acc]["count"] = cj["accessors"][acc]["count"]
    touched_bv = set()
    for h_acc, s_acc in m.PAIRS:
        if h_acc in by_hidden:
            touched_bv.add(bgl["accessors"][h_acc]["bufferView"])
            touched_bv.add(bgl["accessors"][s_acc]["bufferView"])
    for bv in touched_bv:
        for k in ("byteOffset", "byteLength"):
            bj["bufferViews"][bv][k] = cj["bufferViews"][bv][k]
    check("json_only_allowed_edits", bj == cj,
          "parsed JSON identical modulo counts/offsets")
    all_accs = [a for pair in m.PAIRS for a in pair]
    total_b = sum(bgl["accessors"][a]["count"] for a in all_accs) // 3
    total_c = sum(cgl["accessors"][a]["count"] for a in all_accs) // 3
    check("total_tris_conserved", total_b == total_c == 2175,
          f"{total_b} vs {total_c}")

    for bv_idx, bv in enumerate(bgl["bufferViews"]):
        if bv_idx in touched_bv:
            continue
        bo, ln = bv.get("byteOffset", 0), bv["byteLength"]
        check(f"bufferView_{bv_idx}_identical",
              bbin[bo:bo + ln] == cbin[bo:bo + ln], f"bv {bv_idx} len {ln}")

    import numpy as np

    def idx_set(gl, bbin, acc):
        ac = gl["accessors"][acc]
        bv = gl["bufferViews"][ac["bufferView"]]
        bo = bv.get("byteOffset", 0) + ac.get("byteOffset", 0)
        return set(tuple(sorted(t)) for t in
                   np.frombuffer(bbin[bo:bo + ac["count"] * 4],
                                 dtype="<u4").reshape(-1, 3).tolist())

    for h_acc, s_acc in m.PAIRS:
        if h_acc not in by_hidden:
            continue
        bh, ch = idx_set(bgl, bbin, h_acc), idx_set(cgl, cbin, h_acc)
        bs, cs = idx_set(bgl, bbin, s_acc), idx_set(cgl, cbin, s_acc)
        h_idx = np.frombuffer(
            bbin[bgl["bufferViews"][bgl["accessors"][h_acc]["bufferView"]]
                 .get("byteOffset", 0):
                 bgl["bufferViews"][bgl["accessors"][h_acc]["bufferView"]]
                 .get("byteOffset", 0)
                 + bgl["accessors"][h_acc]["count"] * 4],
            dtype="<u4").reshape(-1, 3)
        want_moved = set(tuple(sorted(h_idx[t].tolist()))
                         for t in by_hidden[h_acc])
        check(f"pair_{h_acc}_{s_acc}_moved_set_matches_selection",
              (bh - ch) == want_moved, f"hidden removed {len(bh - ch)}")
        check(f"pair_{h_acc}_{s_acc}_skin_adds_match_selection",
              (cs - bs) == want_moved, f"skin added {len(cs - bs)}")
        check(f"pair_{h_acc}_{s_acc}_no_other_tri_changes",
              (ch - bh) == set() and (bs - cs) == set())
    print(json.dumps({**report,
                      "verdict": "TRIANGLE_CANDIDATE_INDICES_ONLY_OK",
                      "moved_tris": len(codes)}, indent=1))


if __name__ == "__main__":
    main()
