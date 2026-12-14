"""Finish one hairbox groom on one adult and put it beside the actor for the app to load.

    mise exec -- python3 ship_strand_hair.py <groom dir> <actor.glb> <#colour> [--frizz 0.0012] [--smooth 25] [--clearance 0.0025]

Smooths each guide (Taubin), lifts guide points that dip under the actor's own head, then writes
`<actor>.cxrhair` and the actor's entry in `strand-hair.json` next to the GLB. The GLB is only read.
The groom directory is a hairbox output: `hair.cxrhair` and `manifest.json`.
"""
import argparse
import json
import pathlib
import struct

import numpy as np

HEADER = 64
CLEARANCE = 0.0025  # metres above the skin from the second guide point on
NEAR = 0.012  # only points this close to the skin are tested; further out the sign means nothing

TYPES = {5120: ("i1", 127), 5121: ("u1", 255), 5122: ("<i2", 32767), 5123: ("<u2", 65535), 5125: ("<u4", 1), 5126: ("<f4", 1)}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


class Glb:
    def __init__(self, path):
        self.raw = pathlib.Path(path).read_bytes()
        size = struct.unpack("<I", self.raw[12:16])[0]
        self.json = json.loads(self.raw[20 : 20 + size])
        self.bin = 20 + size + 8

    def accessor(self, i):
        a = self.json["accessors"][i]
        view = self.json["bufferViews"][a["bufferView"]]
        kind, top = TYPES[a["componentType"]]
        size = np.dtype(kind).itemsize * WIDTH[a["type"]]
        stride = view.get("byteStride", size)
        start = self.bin + view.get("byteOffset", 0) + a.get("byteOffset", 0)
        raw = np.frombuffer(self.raw, "u1", offset=start, count=stride * (a["count"] - 1) + size)
        rows = np.lib.stride_tricks.as_strided(raw, (a["count"], size), (stride, 1)).copy()
        values = rows.view(kind).reshape(-1, WIDTH[a["type"]])
        return values / top if a.get("normalized") else values


def head_of(glb, head_to_model):
    """Head bone name, its inverse bind, and the head's skin triangles in groom space."""
    binds, names, triangles = [], set(), []
    to_groom = np.linalg.inv(head_to_model)
    for node in glb.json["nodes"]:
        if "skin" not in node or "mesh" not in node:
            continue
        skin = glb.json["skins"][node["skin"]]
        joint = next(k for k, n in enumerate(skin["joints"]) if glb.json["nodes"][n]["name"].lower() == "head")
        names.add(glb.json["nodes"][skin["joints"][joint]]["name"])
        binds.append(glb.accessor(skin["inverseBindMatrices"])[joint].reshape(4, 4).T)
        for prim in glb.json["meshes"][node["mesh"]]["primitives"]:
            if not glb.json["materials"][prim["material"]]["name"].startswith("mpfb_skin"):
                continue
            at = prim["attributes"]
            points = glb.accessor(at["POSITION"]).astype(float)
            weight = (glb.accessor(at["WEIGHTS_0"]) * (glb.accessor(at["JOINTS_0"]) == joint)).sum(1)
            index = glb.accessor(prim["indices"]).reshape(-1, 3).astype(int)
            index = index[(weight[index] > 0.5).all(1)]
            triangles.append((np.c_[points, np.ones(len(points))] @ to_groom.T)[:, :3][index])
    if not all(np.allclose(binds[0], b, atol=1e-4) for b in binds) or len(names) != 1:
        raise SystemExit("the actor's meshes disagree about the head bone")
    return names.pop(), binds[0], np.concatenate(triangles)


def closest(points, triangles):
    """Closest surface point, that triangle's unit normal, and the signed distance, for each point."""
    a, b, c = triangles[:, 0], triangles[:, 1], triangles[:, 2]
    normal = np.cross(b - a, c - a)
    length = np.linalg.norm(normal, axis=1)
    ok = length > 1e-12
    a, b, c, normal = a[ok], b[ok], c[ok], normal[ok] / length[ok][:, None]
    ab, ac = b - a, c - a
    d00, d01, d11 = (ab * ab).sum(1), (ab * ac).sum(1), (ac * ac).sum(1)
    den = d00 * d11 - d01**2
    hit, facing = np.empty_like(points), np.empty_like(points)
    for s in range(0, len(points), 400):
        p = points[s : s + 400][:, None]
        d20, d21 = ((p - a) * ab).sum(2), ((p - a) * ac).sum(2)
        v, w = (d11 * d20 - d01 * d21) / den, (d00 * d21 - d01 * d20) / den
        best = a + v[..., None] * ab + w[..., None] * ac
        dist = np.where((v >= 0) & (w >= 0) & (v + w <= 1), ((p - best) ** 2).sum(2), np.inf)
        for origin, edge in ((a, ab), (a, ac), (b, c - b)):
            t = np.clip(((p - origin) * edge).sum(2) / (edge * edge).sum(1), 0, 1)
            q = origin + t[..., None] * edge
            dd = ((p - q) ** 2).sum(2)
            best, dist = np.where((dd < dist)[..., None], q, best), np.minimum(dd, dist)
        k = dist.argmin(1)
        hit[s : s + 400], facing[s : s + 400] = best[np.arange(len(k)), k], normal[k]
    return hit, facing, np.einsum("ij,ij->i", points - hit, facing)


def smooth(points, free, passes):
    points = points.copy()
    for _ in range(passes):
        for k in (0.5, -0.53):
            step = np.zeros_like(points)
            step[:, 1:-1] = (points[:, 2:] + points[:, :-2]) / 2 - points[:, 1:-1]
            points += k * step * free[:, :, None]
    return points


def lift(points, triangles, clearance):
    """Move points that dip under (or graze) the skin out to the clearance; roots stay."""
    flat = points[:, 1:].reshape(-1, 3).copy()
    hit, normal, signed = closest(flat, triangles)
    near = (np.linalg.norm(flat - hit, axis=1) < NEAR) & (signed < clearance)
    flat[near] = hit[near] + normal[near] * clearance
    out = points.copy()
    out[:, 1:] = flat.reshape(points.shape[0], -1, 3)
    return out, int(near.sum())


def finish(data, triangles, frizz, passes, clearance=CLEARANCE):
    """Return the `.cxrhair` bytes with finished guides, and how many points were lifted."""
    data = bytearray(data)
    if data[:4] != b"CXRH":
        raise SystemExit("not a .cxrhair file")
    guides, count = struct.unpack("<2I", data[8:16])
    rows = np.frombuffer(data, "<f4", guides * count * 4, HEADER).reshape(guides, count, 4).astype(float).copy()
    free = rows[:, :, 3] > 0
    free[:, 0] = free[:, -1] = False
    points, lifted = lift(smooth(rows[:, :, :3], free, passes), triangles, clearance)
    rows[:, :, :3] = points
    data[HEADER : HEADER + guides * count * 16] = rows.astype("<f4").tobytes()
    data[36:40] = struct.pack("<f", frizz)
    low, high = np.split(np.array(struct.unpack("<6f", data[40:64])), 2)
    flat = points.reshape(-1, 3)
    data[40:64] = struct.pack("<6f", *np.minimum(low, flat.min(0)), *np.maximum(high, flat.max(0)))
    return bytes(data), lifted


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("groom", type=pathlib.Path)
    ap.add_argument("glb", type=pathlib.Path)
    ap.add_argument("colour")
    ap.add_argument("--frizz", type=float, default=0.0012)
    ap.add_argument("--smooth", type=int, default=25)
    ap.add_argument("--clearance", type=float, default=CLEARANCE)
    a = ap.parse_args()
    if "child" in a.glb.name:
        raise SystemExit("strand hair is for adults only")
    manifest = json.loads((a.groom / "manifest.json").read_text())
    head_to_model = np.array(manifest["attach"]["head_local_to_glb"], float)
    bone, bind, triangles = head_of(Glb(a.glb), head_to_model)
    data, lifted = finish((a.groom / "hair.cxrhair").read_bytes(), triangles, a.frizz, a.smooth, a.clearance)
    name = a.glb.stem + ".cxrhair"
    (a.glb.parent / name).write_bytes(data)
    index = a.glb.parent / "strand-hair.json"
    entries = json.loads(index.read_text()) if index.exists() else {}
    entries[a.glb.name] = {
        "file": name,
        "color": a.colour,
        "headBone": bone,
        "headLocalToBone": [round(float(x), 6) for x in (bind @ head_to_model).flatten()],
        "source": manifest["request"]["description"] if "short_cut.py" in manifest["request"]["description"]
        else f"hairbox (procedural, CPU) from the text request: {manifest['request']['description']}",
    }
    index.write_text(json.dumps(entries, indent=2) + "\n")
    print(json.dumps({"file": name, "bytes": len(data), "lifted_points": lifted}))


if __name__ == "__main__":
    main()
