#!/usr/bin/env python3
"""build-neckline-candidate.py — CPU builder for the private neckline candidate GLB.

Reads the pinned stock GLB read-only, recomputes the collar-dip side band
selection from mesh labels + accessor fields + shared-edge topology (same
derivation as neckline_materialid_proof.py), and repacks ONLY the two index
runs for the upper-chest shared vertex pool:

  acc1647 (hidden_upper, 1781 tris) -> minus 18 collar-dip side tris
  acc1648 (skin patch,    192 tris) -> plus  18 tris (same winding, same verts)

Everything else is preserved byte-identical: all vertex pools (POSITION,
NORMAL, TEXCOORD_0, JOINTS_0, WEIGHTS_0), all 47 morph targets per prim, all
materials, nodes, skins, animations, textures, images. Total triangle count is
conserved (1973 before and after); BIN length is unchanged (216 bytes move
from bv49 to the adjacent bv50). No mesh reposition, no new geometry on top,
no weight edits (verts are shared, so original weights ride along), no body
visibility change below the shirt (moved tris sit in the collar-dip side
band Y 1.18-1.26, above the shirt-covered chest).

Per the animated-garment-fitting skill, check_local_glb_patch.py guards
vertex-attribute trials; a topology/index reassignment like this uses a
separate converter comparison instead (see diff-neckline-candidate.py).

Usage:
  python3 build-neckline-candidate.py --out candidate/aisha-coverage-cards-neckline-candidate.glb \
      --selection-out candidate/neckline_candidate_selection.json
"""
import argparse
import hashlib
import json
import struct
from collections import defaultdict
from pathlib import Path

import numpy as np

GLB = Path("/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb")

HIDDEN_IDX, SKIN_IDX = 1647, 1648
HIDDEN_BV, SKIN_BV = 49, 50


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--selection-out", required=True)
    ns = ap.parse_args()
    out = Path(ns.out)
    sel_out = Path(ns.selection_out)

    raw = GLB.read_bytes()
    clen, _ = struct.unpack("<II", raw[12:20])
    gl = json.loads(raw[20:20 + clen])
    bin_off = 20 + clen
    blen, _ = struct.unpack("<II", raw[bin_off:bin_off + 8])
    binbuf = bytearray(raw[bin_off + 8:bin_off + 8 + blen])
    assert raw[:4] == b"glTF" and len(binbuf) == blen

    assert gl["materials"][gl["meshes"][4]["primitives"][1]["material"]]["name"] == \
        "openclinxr_hidden_upper_mpfb_peds_anxious_parent_body_mesh"
    assert gl["materials"][gl["meshes"][4]["primitives"][8]["material"]]["name"] == \
        "mpfb_skin_peds_anxious_parent"
    assert gl["meshes"][4]["primitives"][1]["attributes"]["POSITION"] == \
        gl["meshes"][4]["primitives"][8]["attributes"]["POSITION"] == 1575

    def get_idx(acc):
        ac = gl["accessors"][acc]
        bv = gl["bufferViews"][ac["bufferView"]]
        bo = bv.get("byteOffset", 0) + ac.get("byteOffset", 0)
        return np.frombuffer(
            binbuf[bo:bo + ac["count"] * 4], dtype=np.uint32).astype(np.int64)

    h_idx = get_idx(HIDDEN_IDX).reshape(-1, 3)
    s_idx = get_idx(SKIN_IDX).reshape(-1, 3)
    assert len(h_idx) == 1781 and len(s_idx) == 192

    bv = gl["bufferViews"][18]
    bo0, stride = bv["byteOffset"], bv["byteStride"]
    v1 = np.zeros((1546, 3))
    for r in range(1546):
        v1[r] = struct.unpack_from("<fff", binbuf, bo0 + r * stride)[:3]

    edge_to_htris = defaultdict(list)
    for ti, t in enumerate(h_idx.tolist()):
        a, b, c = (int(x) for x in t)
        for e in (tuple(sorted((a, b))), tuple(sorted((b, c))),
                  tuple(sorted((c, a)))):
            edge_to_htris[e].append(ti)
    se = set()
    for t in s_idx.tolist():
        a, b, c = (int(x) for x in t)
        se.add(tuple(sorted((a, b))))
        se.add(tuple(sorted((b, c))))
        se.add(tuple(sorted((c, a))))
    bnd = [e for e in edge_to_htris if e in se]
    sel = []
    for e in bnd:
        mid = (v1[e[0]] + v1[e[1]]) / 2
        if 0.15 <= abs(float(mid[0])) <= 0.28 and 1.18 <= float(mid[1]) <= 1.26:
            sel.append(e)
    moved = sorted(set(ti for e in sel for ti in edge_to_htris[e]))
    assert len(bnd) == 73, f"boundary drift: {len(bnd)}"
    assert len(sel) == 20, f"observed-zone drift: {len(sel)}"
    assert len(moved) == 18, f"moved-trio drift: {len(moved)}"
    left = sum(1 for ti in moved
               if float(v1[h_idx[ti]].mean(axis=0)[0]) < 0)
    assert left == 9, f"symmetry drift: left={left}"
    involved = sorted(set(int(v) for ti in moved for v in h_idx[ti].tolist()))
    for r in involved:
        w = struct.unpack_from("<ffff", binbuf, bo0 + r * stride + 36)
        jj = struct.unpack_from("<BBBB", binbuf, bo0 + r * stride + 32)
        assert all(0 <= x < 137 for x in jj), f"joint drift at vert {r}"
        assert abs(sum(w) - 1) <= 1e-5 and all(0 <= x <= 1 for x in w), \
            f"weight drift at vert {r}"

    moved_tris = [sorted(h_idx[ti].tolist()) for ti in moved]
    keep_mask = np.ones(len(h_idx), bool)
    keep_mask[moved] = False
    new_hidden = h_idx[keep_mask]
    new_skin = np.vstack([s_idx, np.array(moved_tris, dtype=np.int64)])
    assert len(new_hidden) == 1781 - 18 and len(new_skin) == 192 + 18

    hbv, sbv = gl["bufferViews"][HIDDEN_BV], gl["bufferViews"][SKIN_BV]
    assert hbv["byteOffset"] + hbv["byteLength"] == sbv["byteOffset"], \
        "index runs must be adjacent"
    assert sbv["byteOffset"] + sbv["byteLength"] == \
        gl["bufferViews"][51]["byteOffset"], "tail runs must follow"
    new_hidden_bytes = new_hidden.astype(np.uint32).tobytes()
    new_skin_bytes = new_skin.astype(np.uint32).tobytes()
    assert len(new_hidden_bytes) + len(new_skin_bytes) == \
        hbv["byteLength"] + sbv["byteLength"], "BIN length must be conserved"
    start = hbv["byteOffset"]
    binbuf[start:start + len(new_hidden_bytes)] = new_hidden_bytes
    binbuf[start + len(new_hidden_bytes):
           start + len(new_hidden_bytes) + len(new_skin_bytes)] = new_skin_bytes
    gl["bufferViews"][HIDDEN_BV]["byteLength"] = len(new_hidden_bytes)
    gl["bufferViews"][SKIN_BV]["byteOffset"] = start + len(new_hidden_bytes)
    gl["bufferViews"][SKIN_BV]["byteLength"] = len(new_skin_bytes)
    gl["accessors"][HIDDEN_IDX]["count"] = len(new_hidden) * 3
    gl["accessors"][SKIN_IDX]["count"] = len(new_skin) * 3

    json_bytes = json.dumps(gl, separators=(",", ":")).encode("utf-8")
    pad = (4 - len(json_bytes) % 4) % 4
    json_bytes += b" " * pad
    total = 12 + 8 + len(json_bytes) + 8 + len(binbuf)
    header = struct.pack("<4sII", b"glTF", 2, total)
    blob = (header + struct.pack("<II", len(json_bytes), 0x4E4F534A)
            + json_bytes + struct.pack("<II", len(binbuf), 0x004E4942)
            + bytes(binbuf))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(blob)
    sha = hashlib.sha256(blob).hexdigest()

    selection = {
        "scope": "neckline-candidate-selection",
        "stock_actor_sha256": "772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0",
        "hidden_indices_accessor": HIDDEN_IDX,
        "skin_indices_accessor": SKIN_IDX,
        "moved_hidden_tri_ids": moved,
        "moved_triangles_sorted_verts": moved_tris,
        "observed_zone_boundary_edges": [list(e) for e in sorted(sel)],
        "involved_vert_count": len(involved),
        "weights": "shared pool: unchanged, verified finite normalized in-palette",
        "tri_counts": {"hidden_before": 1781, "hidden_after": 1763,
                       "skin_before": 192, "skin_after": 210,
                       "total_conserved": 1973},
        "candidate_sha256": sha,
        "candidate_bytes": len(blob),
        "guards": "no reposition, no new geometry, no weight edits, "
                  "morph targets shared (identical accessors), BIN length conserved",
    }
    sel_out.parent.mkdir(parents=True, exist_ok=True)
    sel_out.write_text(json.dumps(selection, indent=1) + "\n")
    print(json.dumps({"scope": "neckline-candidate-build", "out": str(out),
                      "bytes": len(blob), "sha256": sha,
                      "moved_tris": len(moved),
                      "selection": str(sel_out)}, indent=1))


if __name__ == "__main__":
    main()
