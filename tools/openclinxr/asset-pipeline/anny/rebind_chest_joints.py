"""Bind the skin to where the chest joints now sit.

  mise exec -- python3 tools/openclinxr/asset-pipeline/anny/rebind_chest_joints.py --glb IN --out OUT \
    [--provenance SIDECAR --output-provenance SIDECAR]

separate_chest_anchor_joints.mjs moved breast.L / breast.R 85 mm sideways and left their inverse bind matrices at
the old place, so every vertex weighted to them moved too: up to 57 mm of skin and shirt pulled into points. This
writes inverse(rest world matrix) for the two joints. Only those 128 bytes change; the joints stay where they are."""
import argparse
import datetime
import hashlib
import json
import struct
import sys
from pathlib import Path

import numpy as np

TOOL = "tools/openclinxr/asset-pipeline/anny/rebind_chest_joints.py"
JOINTS = ("breast.L", "breast.R")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skin" / "case-skin"))


def local_matrix(n: dict) -> np.ndarray:
    if "matrix" in n:
        return np.array(n["matrix"], float).reshape(4, 4).T
    x, y, z, w = n.get("rotation", (0, 0, 0, 1))
    m = np.eye(4)
    m[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                          [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                          [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * n.get("scale", (1, 1, 1))
    m[:3, 3] = n.get("translation", (0, 0, 0))
    return m


def rebind(raw: bytes, joints=JOINTS) -> tuple[bytes, dict]:
    """New GLB bytes and, per joint, how far in mm its vertices were displaced at rest."""
    out = bytearray(raw)
    jl = struct.unpack_from("<I", raw, 12)[0]
    doc, blob = json.loads(raw[20:20 + jl]), 28 + jl
    nodes = doc["nodes"]
    parent = {c: i for i, n in enumerate(nodes) for c in n.get("children", ())}

    def world(i: int) -> np.ndarray:
        m = local_matrix(nodes[i])
        return world(parent[i]) @ m if i in parent else m

    moved, seen = {}, set()
    for skin in doc.get("skins", ()):
        a = doc["accessors"][skin["inverseBindMatrices"]]
        v = doc["bufferViews"][a["bufferView"]]
        at = blob + v.get("byteOffset", 0) + a.get("byteOffset", 0)
        for k, j in enumerate(skin["joints"]):
            if nodes[j].get("name") not in joints:
                continue
            p = at + k * (v.get("byteStride") or 64)
            parent_k = skin["joints"].index(parent[j])
            bind = [np.array(struct.unpack_from("<16f", out, at + q * (v.get("byteStride") or 64)), float).reshape(4, 4).T
                    for q in (k, parent_k)]
            if np.abs(world(parent[j]) @ bind[1] - np.eye(4)).max() > 1e-3:
                raise SystemExit(f"parent of {nodes[j]['name']} is not at its bind pose; refusing")
            moved[nodes[j]["name"]] = round(float(np.linalg.norm((world(j) @ bind[0])[:3, 3])) * 1000, 2)
            struct.pack_into("<16f", out, p, *np.linalg.inv(world(j)).T.ravel())
            seen.add(nodes[j]["name"])
    if seen != set(joints):
        raise SystemExit(f"joints found: {sorted(seen)} of {sorted(joints)}; refusing")
    return bytes(out), moved


def write_sidecar(src: Path, dest: Path, pre: bytes, post: bytes, moved: dict, joints=JOINTS) -> None:
    from build import nest_verbatim
    before = src.read_text()
    sc = json.loads(before)
    sc["byteLineage"] = {
        "correctedBy": TOOL,
        "correctedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "recordedBefore": {k: sc.get(k) for k in ("outputSha256", "outputBytes", "byteLineage")},
        "preImageSha256": hashlib.sha256(pre).hexdigest(),
        "preImageBytes": len(pre),
        "derivationArgv": ["mise", "exec", "--", "python3", TOOL, "--glb", "{pre}", "--out", "{out}"]
        + ([] if tuple(joints) == JOINTS else ["--joints", ",".join(joints)]),
        "reproduction": "byte-identical to the shipped file",
        "why": f"{'chest' if tuple(joints) == JOINTS else ','.join(joints)} joints bound where they sit; vertices had been displaced at rest by {moved} mm",
    }
    sc["outputSha256"], sc["outputBytes"] = hashlib.sha256(post).hexdigest(), len(post)
    indent = len(before.split("\n", 2)[1]) - len(before.split("\n", 2)[1].lstrip())
    dest.write_text(nest_verbatim(json.dumps(sc, indent=indent or 2, ensure_ascii=False) + "\n", before, sc))


def main() -> None:
    ap = argparse.ArgumentParser()
    for f in ("--glb", "--out"):
        ap.add_argument(f, required=True, type=Path)
    ap.add_argument("--provenance", type=Path)
    ap.add_argument("--output-provenance", type=Path)
    ap.add_argument("--joints", help="comma-separated joint names, parents before children (default the two chest joints)")
    a = ap.parse_args()
    joints = tuple(a.joints.split(",")) if a.joints else JOINTS
    pre = a.glb.read_bytes()
    post, moved = rebind(pre, joints)
    if max(moved.values()) < 1:
        raise SystemExit(f"{a.glb.name}: joints are already bound ({moved} mm); nothing to do")
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_bytes(post)
    if a.provenance:
        write_sidecar(a.provenance, a.output_provenance or a.provenance, pre, post, moved, joints)
    print(a.out.name, moved)


if __name__ == "__main__":
    main()
