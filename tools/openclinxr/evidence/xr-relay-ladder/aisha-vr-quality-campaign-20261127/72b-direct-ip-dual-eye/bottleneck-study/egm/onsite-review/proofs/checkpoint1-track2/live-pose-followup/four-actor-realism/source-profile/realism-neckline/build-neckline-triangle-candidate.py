#!/usr/bin/env python3
"""build-neckline-triangle-candidate.py — CPU builder for the triangle-ID candidate GLB.

Reads the pinned stock GLB read-only and moves ONLY the explicitly selected
hidden triangles (global palette codes 1..1814 from triangle_id_map.py,
captured by decode-neckline-triangle-ids.py on headed tri-id shots and
recorded in an explicit selection file) from hidden-upper to skin:

  pair 1: acc1647 (hidden_upper,   1781 tris) -> acc1648 (skin patch, 192 tris)
  pair 2: acc1649 (hidden_upper.001, 33 tris) -> acc1650 (skin patch, 169 tris)

Both pairs are adjacent index runs (hidden run immediately followed by its
skin run), so the repack conserves BIN length exactly. Everything else is
preserved byte-identical: all vertex pools (POSITION, NORMAL, TEXCOORD_0,
JOINTS_0, WEIGHTS_0), all 47 morph targets per prim, all materials, nodes,
skins, animations, textures, images. No mesh reposition, no new geometry on
top, no weight edits (verts are shared, so original weights ride along), no
positioning or authored body/rig/shirt remap. Below-shirt, seams and runtime
skin math are untouched: only the selected identities move material slots.

There is deliberately NO coordinate-bound derivation here. The selection
must be explicit; use --ids with {"selected_codes": [...]} (global codes).
Contaminated codes (decode's lit-collision guard) are refused when flagged
in the selection file.

Usage:
  python3 build-neckline-triangle-candidate.py --ids selection.json \
      --out candidate/aisha-coverage-cards-neckline-triangle-candidate.glb \
      --selection-out candidate/neckline_triangle_candidate_selection.json
"""
import argparse
import hashlib
import json
import struct
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import triangle_id_map as m

GLB = Path("/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", required=True,
                    help="explicit selection JSON with selected_codes")
    ap.add_argument("--out", required=True)
    ap.add_argument("--selection-out", required=True)
    ns = ap.parse_args()
    out = Path(ns.out)
    sel_out = Path(ns.selection_out)

    sel_doc = json.loads(Path(ns.ids).read_text())
    if sel_doc.get("contaminated_codes"):
        sys.exit(f"refusing selection carrying contaminated codes: "
                 f"{sel_doc['contaminated_codes'][:8]}")
    codes = m.validate_selection(sel_doc)
    by_hidden = m.split_by_prim(codes)

    raw = GLB.read_bytes()
    clen, _ = struct.unpack("<II", raw[12:20])
    gl = json.loads(raw[20:20 + clen])
    bin_off = 20 + clen
    blen, _ = struct.unpack("<II", raw[bin_off:bin_off + 8])
    binbuf = bytearray(raw[bin_off + 8:bin_off + 8 + blen])
    assert raw[:4] == b"glTF" and len(binbuf) == blen

    prims = gl["meshes"][4]["primitives"]

    def get_idx(acc):
        ac = gl["accessors"][acc]
        bv = gl["bufferViews"][ac["bufferView"]]
        bo = bv.get("byteOffset", 0) + ac.get("byteOffset", 0)
        return np.frombuffer(
            binbuf[bo:bo + ac["count"] * 4], dtype=np.uint32).astype(np.int64)

    def get_pos(pool_acc):
        bv = gl["bufferViews"][gl["accessors"][pool_acc]["bufferView"]]
        bo0, stride = bv["byteOffset"], bv["byteStride"]
        n = gl["accessors"][pool_acc]["count"]
        out = np.zeros((n, 3))
        for r in range(n):
            out[r] = struct.unpack_from("<fff", binbuf, bo0 + r * stride)[:3]
        return out, bv["byteOffset"], bv["byteStride"]

    # pool POSITION accessors per pair (shared pools, read-only geometry)
    pair_pool = {1647: 1575, 1649: 1590}
    moves_report = {}
    for h_acc, s_acc in m.PAIRS:
        if h_acc not in by_hidden:
            continue
        want = sorted(by_hidden[h_acc])
        h_idx = get_idx(h_acc).reshape(-1, 3)
        s_idx = get_idx(s_acc).reshape(-1, 3)
        h_prim = next(p for p in prims if p["indices"] == h_acc)
        s_prim = next(p for p in prims if p["indices"] == s_acc)
        assert (h_prim.get("targets", []) == s_prim.get("targets", [])), \
            f"morph drift on pair {h_acc}/{s_acc}"
        assert len(h_prim.get("targets", [])) == 47, \
            f"morph count drift on pair {h_acc}/{s_acc}"
        n_hidden, n_skin = len(h_idx), len(s_idx)
        assert all(0 <= t < n_hidden for t in want), \
            f"local tri id out of range on acc{h_acc}"
        vpool, bo0, stride = get_pos(pair_pool[h_acc])
        involved = sorted(set(int(v) for t in want for v in h_idx[t].tolist()))
        for r in involved:
            w = struct.unpack_from("<ffff", binbuf, bo0 + r * stride + 36)
            jj = struct.unpack_from("<BBBB", binbuf, bo0 + r * stride + 32)
            assert all(0 <= x < 137 for x in jj), f"joint drift at vert {r}"
            assert abs(sum(w) - 1) <= 1e-5 and all(0 <= x <= 1 for x in w), \
                f"weight drift at vert {r}"
        moved_tris = [sorted(h_idx[t].tolist()) for t in want]
        keep = np.ones(len(h_idx), bool)
        keep[want] = False
        new_hidden = h_idx[keep]
        new_skin = np.vstack([s_idx, np.array(moved_tris, dtype=np.int64)])
        hbv = gl["bufferViews"][gl["accessors"][h_acc]["bufferView"]]
        sbv = gl["bufferViews"][gl["accessors"][s_acc]["bufferView"]]
        assert hbv["byteOffset"] + hbv["byteLength"] == sbv["byteOffset"], \
            f"index runs not adjacent on pair {h_acc}/{s_acc}"
        new_hidden_b = new_hidden.astype(np.uint32).tobytes()
        new_skin_b = new_skin.astype(np.uint32).tobytes()
        assert len(new_hidden_b) + len(new_skin_b) == \
            hbv["byteLength"] + sbv["byteLength"], "BIN length must conserve"
        start = hbv["byteOffset"]
        binbuf[start:start + len(new_hidden_b)] = new_hidden_b
        binbuf[start + len(new_hidden_b):
               start + len(new_hidden_b) + len(new_skin_b)] = new_skin_b
        hbv["byteLength"] = len(new_hidden_b)
        sbv["byteOffset"] = start + len(new_hidden_b)
        sbv["byteLength"] = len(new_skin_b)
        gl["accessors"][h_acc]["count"] = len(new_hidden) * 3
        gl["accessors"][s_acc]["count"] = len(new_skin) * 3
        moves_report[str(h_acc)] = {
            "local_tri_ids": want,
            "global_codes": sorted(c for c in codes
                                   if m.ownership(c)["hidden_acc"] == h_acc),
            "moved_triangles_sorted_verts": moved_tris,
            "involved_vert_count": len(involved),
            "tri_counts": {"hidden_before": n_hidden,
                           "hidden_after": len(new_hidden),
                           "skin_before": n_skin,
                           "skin_after": len(new_skin)},
        }

    assert moves_report, "selection moved nothing (empty intersection?)"

    json_bytes = json.dumps(gl, separators=(",", ":")).encode("utf-8")
    pad = (4 - len(json_bytes) % 4) % 4
    json_bytes += b" " * pad
    total = 12 + 8 + len(json_bytes) + 8 + len(binbuf)
    blob = (struct.pack("<4sII", b"glTF", 2, total)
            + struct.pack("<II", len(json_bytes), 0x4E4F534A)
            + json_bytes + struct.pack("<II", len(binbuf), 0x004E4942)
            + bytes(binbuf))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(blob)
    sha = hashlib.sha256(blob).hexdigest()

    selection = {
        "scope": "neckline-triangle-candidate-selection",
        "derived_from": str(ns.ids),
        "derive_handler": "triangle_id_map.py (same palette + ownership as "
                          "decode-neckline-triangle-ids.py; no coordinate "
                          "bounds)",
        "stock_actor_sha256": m.STOCK_ACTOR_SHA256,
        "selected_codes": codes,
        "moves": moves_report,
        "weights": "shared pools: unchanged, verified finite normalized "
                   "in-palette",
        "candidate_sha256": sha,
        "candidate_bytes": len(blob),
        "guards": "no reposition, no new geometry, no weight edits, morph "
                  "targets shared (identical accessors), BIN length "
                  "conserved, below-shirt/seams/runtime skin math untouched",
    }
    sel_out.parent.mkdir(parents=True, exist_ok=True)
    sel_out.write_text(json.dumps(selection, indent=1) + "\n")
    print(json.dumps({"scope": "neckline-triangle-candidate-build",
                      "out": str(out), "bytes": len(blob), "sha256": sha,
                      "moved_tris": len(codes),
                      "selection": str(sel_out)}, indent=1))


if __name__ == "__main__":
    main()
