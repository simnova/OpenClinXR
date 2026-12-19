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


def short_head_surface(glb, head_to_model, line):
    """Opt-in short-hair surface: the base head skin plus the contiguous posterior
    upper neck, for growth, clearance and finishing of the short family only.

    `line` is the short_cut outline (angle_deg, y) pair in groom space. Extra
    triangles keep the actor's own skin mesh where every vertex has
    head+neck weight > 0.5, the centroid is posterior (azimuth >= 102 deg,
    z < 0.02, so face and throat stay out), within 32 mm below the outline at
    that azimuth, and outside the pinna protrusion; reachability is by
    shared-vertex contiguity from the base head triangles within each
    primitive. The default `head_of` behaviour above is unchanged.
    """
    binds, names, prims = [], set(), []
    to_groom = np.linalg.inv(head_to_model)
    for node in glb.json["nodes"]:
        if "skin" not in node or "mesh" not in node:
            continue
        skin = glb.json["skins"][node["skin"]]
        joint = next(k for k, n in enumerate(skin["joints"]) if glb.json["nodes"][n]["name"].lower() == "head")
        neck_joints = [k for k, n in enumerate(skin["joints"])
                       if glb.json["nodes"][n]["name"].lower().startswith("neck")]
        names.add(glb.json["nodes"][skin["joints"][joint]]["name"])
        binds.append(glb.accessor(skin["inverseBindMatrices"])[joint].reshape(4, 4).T)
        for prim in glb.json["meshes"][node["mesh"]]["primitives"]:
            if not glb.json["materials"][prim["material"]]["name"].startswith("mpfb_skin"):
                continue
            at = prim["attributes"]
            points = glb.accessor(at["POSITION"]).astype(float)
            weights = glb.accessor(at["WEIGHTS_0"])
            joint_ids = glb.accessor(at["JOINTS_0"])
            head_w = (weights * (joint_ids == joint)).sum(1)
            neck_w = sum((weights * (joint_ids == k)).sum(1) for k in neck_joints) if neck_joints else np.zeros(len(points))
            index = glb.accessor(prim["indices"]).reshape(-1, 3).astype(int)
            groom = (np.c_[points, np.ones(len(points))] @ to_groom.T)[:, :3]
            prims.append((groom, index, (head_w[index] > 0.5).all(1), (head_w[index] + neck_w[index] > 0.5).all(1)))
    if not all(np.allclose(binds[0], b, atol=1e-4) for b in binds) or len(names) != 1:
        raise SystemExit("the actor's meshes disagree about the head bone")
    base_verts = np.concatenate([groom[idx[mask].ravel()] for groom, idx, mask, _s in prims if mask.any()])
    side = np.abs(base_verts[:, 0])
    side_max = float(side.max())
    ear = base_verts[side > side_max - 0.012]
    ear_top_y, ear_low_y = float(ear[:, 1].max()), float(ear[:, 1].min())
    kept, n_base, n_added = [], 0, 0
    lowest_posterior_y = None
    for groom, index, base_mask, neck_mask in prims:
        tri = groom[index]
        centroid = tri.mean(axis=1)
        azimuth = np.degrees(np.arctan2(np.abs(centroid[:, 0]), centroid[:, 2]))
        floor_y = np.interp(azimuth, *line) - 0.032
        pinna = ((np.abs(centroid[:, 0]) > side_max - 0.008) & (centroid[:, 2] > -0.034)
                 & (centroid[:, 2] < 0.020) & (centroid[:, 1] > ear_low_y - 0.003))
        extra = (neck_mask & (azimuth >= 102) & (centroid[:, 2] < 0.020)
                 & (centroid[:, 1] <= ear_low_y + 0.80 * (ear_top_y - ear_low_y))
                 & (centroid[:, 1] >= floor_y) & ~pinna)
        eligible = base_mask | extra
        # Contiguity: flood from base triangles over shared vertex indices.
        by_vertex = {}
        for t in np.flatnonzero(eligible):
            for vtx in index[t]:
                by_vertex.setdefault(int(vtx), []).append(int(t))
        seen = set(int(t) for t in np.flatnonzero(base_mask))
        stack = list(seen)
        while stack:
            t = stack.pop()
            for vtx in index[t]:
                for nxt in by_vertex.get(int(vtx), ()):
                    if nxt not in seen:
                        seen.add(nxt)
                        stack.append(nxt)
        keep = np.zeros(len(index), bool)
        keep[sorted(seen)] = True
        kept.append(tri[keep])
        n_base += int(base_mask.sum())
        n_added += int((keep & ~base_mask).sum())
        post = keep & (azimuth >= 160)
        if post.any():
            y = float(centroid[post, 1].min())
            lowest_posterior_y = y if lowest_posterior_y is None else min(lowest_posterior_y, y)
    info = {"base_triangles": n_base, "added_triangles": n_added,
            "total_triangles": n_base + n_added,
            "ear_top_y": ear_top_y, "ear_low_y": ear_low_y, "side_max_x": side_max,
            "lowest_posterior_160deg_centroid_y": lowest_posterior_y,
            "weight_rule": "all vertices head+neck > 0.5 (neck* joints summed)",
            "azimuth_min_deg": 102, "floor_below_outline_m": 0.032,
            "contiguity": "shared-vertex flood from base head triangles per primitive"}
    return names.pop(), binds[0], np.concatenate(kept), info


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


def garment_triangles(glb, head_to_model, min_y=-0.35):
    """Garment (shirt/dress/gown) triangles in groom space, torso near the head only.

    Straight hair hangs onto the torso garment; the head-only finish cannot see it,
    so hanging guides pass through the shirt and the visible hair ends where the
    garment surface cuts it. Selecting by material keeps skin/hair/eyes out; the
    y floor drops the lower torso no strand can reach."""
    words = ("shirt", "dress", "gown", "blouse")
    to_groom = np.linalg.inv(head_to_model)
    kept = []
    for node in glb.json["nodes"]:
        if "mesh" not in node:
            continue
        for prim in glb.json["meshes"][node["mesh"]]["primitives"]:
            mat = glb.json["materials"][prim["material"]]["name"].lower()
            if not any(w in mat for w in words):
                continue
            at = prim["attributes"]
            points = glb.accessor(at["POSITION"]).astype(float)
            index = glb.accessor(prim["indices"]).reshape(-1, 3).astype(int)
            groom = (np.c_[points, np.ones(len(points))] @ to_groom.T)[:, :3]
            tri = groom[index]
            kept.append(tri[tri.mean(axis=1)[:, 1] > min_y])
    if not kept:
        return np.empty((0, 3, 3))
    return np.concatenate(kept)


def lift_garment(points, triangles, clearance, near_m, below_y):
    """Rest points below `below_y` on the garment surface at `clearance`.

    Points already outside are untouched; points inside (or grazing) the garment
    shell move to the nearest surface point offset along its normal, so hair lies
    on the shirt instead of being cut by it. Only points within `near_m` of the
    surface move, so free-hanging hair in front of the body is not vacuumed in."""
    flat = points.reshape(-1, 3)
    rows = np.flatnonzero(flat[:, 1] < below_y)
    if not len(rows) or not len(triangles):
        return points, 0
    hit, normal, _signed = closest(flat[rows], triangles)
    # Garment winding is not consistent (double-sided cloth), so the raw signed
    # distance flips triangle to triangle. Orient each normal away from the
    # torso centre instead: the sign is then inside/outside of the body volume.
    centre = np.array([0.0, -0.25, 0.0])
    outward = hit - centre
    flip = np.einsum("ij,ij->i", normal, outward) < 0
    normal = np.where(flip[:, None], -normal, normal)
    signed = np.einsum("ij,ij->i", flat[rows] - hit, normal)
    move = (signed < clearance) & (np.linalg.norm(flat[rows] - hit, axis=1) < near_m)
    if not move.any():
        return points, 0
    out = points.copy()
    flat_out = out.reshape(-1, 3)
    flat_out[rows[move]] = hit[move] + normal[move] * clearance
    return out, int(move.sum())


def _smooth_along(points_disp):
    """Spread a per-point displacement along each strand ([1,2,3,2,1]/9, twice).

    The garment settle moves strands, not isolated points: a point projected
    onto the garment drags its neighbours with it, so the drape from the neck
    down has no kinked last point and no step where the strand meets cloth.
    Tips carry their neighbours' smoothed displacement, never a snap of their
    own. Roots (index 0) never move."""
    disp = points_disp.copy()
    for _ in range(2):
        pad = np.pad(disp, ((0, 0), (2, 2), (0, 0)), mode="edge")
        disp = sum(w * pad[:, o:o + disp.shape[1]] for o, w in enumerate((1.0, 2.0, 3.0, 2.0, 1.0))) / 9.0
    disp[:, 0] = 0.0
    return disp


def settle_garment(points, triangles, clearance, near_m, below_y, steps=(0.025, 0.025, 0.015, 0.012),
                   max_step=0.010):
    """Rest below-neck points on the garment by smoothed strand displacement.

    Each step computes the wanted offset (surface point at `clearance` minus
    the point) for points inside or grazing the cloth within `near_m`, spreads
    those offsets along the strand, caps them, and applies them. Points whose
    nearest cloth is farther than `near_m` (across the collar opening, say)
    are left alone; deep points creep in `max_step` increments over the steps
    instead of being projected onto a distant collar edge in one jump. No
    step snaps a point directly: the last point of a strand moves only by the
    smoothed field, so nothing kinks at the tip or shelves at the shoulder."""
    points = points.copy()
    moved_total = 0
    for near in steps:
        flat = points.reshape(-1, 3)
        rows = np.flatnonzero(flat[:, 1] < below_y)
        if not len(rows) or not len(triangles):
            break
        hit, normal, _signed = closest(flat[rows], triangles)
        centre = np.array([0.0, -0.25, 0.0])
        outward = hit - centre
        flip = np.einsum("ij,ij->i", normal, outward) < 0
        normal = np.where(flip[:, None], -normal, normal)
        signed = np.einsum("ij,ij->i", flat[rows] - hit, normal)
        dist = np.linalg.norm(flat[rows] - hit, axis=1)
        want = (signed < clearance) & (dist < near)
        if not want.any():
            continue
        disp = np.zeros_like(points)
        flat_disp = disp.reshape(-1, 3)
        target = hit + normal * clearance
        flat_disp[rows[want]] = target[want] - flat[rows[want]]
        disp = _smooth_along(disp)
        mag = np.linalg.norm(disp, axis=2, keepdims=True)
        disp = disp * np.minimum(1.0, max_step / np.maximum(mag, 1e-12))
        if np.max(np.linalg.norm(disp, axis=2)) < 1e-9:
            continue
        points = points + disp
        moved_total += int(want.sum())
    return points, moved_total


def lift(points, triangles, clearance):
    """Move points that dip under (or graze) the skin out to the clearance; roots stay."""
    flat = points[:, 1:].reshape(-1, 3).copy()
    hit, normal, signed = closest(flat, triangles)
    near = (np.linalg.norm(flat - hit, axis=1) < NEAR) & (signed < clearance)
    flat[near] = hit[near] + normal[near] * clearance
    out = points.copy()
    out[:, 1:] = flat.reshape(points.shape[0], -1, 3)
    return out, int(near.sum())


def finish(data, triangles, frizz, passes, clearance=CLEARANCE, garment=None,
           garment_clearance=None, garment_below_y=-0.12, garment_near=0.025):
    """Return the `.cxrhair` bytes with finished guides, and how many points were lifted.

    With `garment` triangles (straight styles only), hanging points below
    `garment_below_y` are additionally rested on the garment surface, smoothed
    between projections so the drape has no kinks. Without it the bytes are
    exactly the head-only finish (short family unchanged)."""
    data = bytearray(data)
    if data[:4] != b"CXRH":
        raise SystemExit("not a .cxrhair file")
    guides, count = struct.unpack("<2I", data[8:16])
    rows = np.frombuffer(data, "<f4", guides * count * 4, HEADER).reshape(guides, count, 4).astype(float).copy()
    free = rows[:, :, 3] > 0
    free[:, 0] = free[:, -1] = False
    points, lifted = lift(smooth(rows[:, :, :3], free, passes), triangles, clearance)
    if garment is not None and len(garment):
        gc = clearance if garment_clearance is None else garment_clearance
        # Settle onto the cloth by strand-smoothed displacement (see
        # settle_garment): gentle guide smoothing between steps, and the
        # search radius shrinks so the final settle only grazes nearby cloth.
        for near in (garment_near, garment_near, 0.015, 0.012):
            points, moved = settle_garment(points, garment, gc, near, garment_below_y, steps=(near,))
            lifted += moved
            points = smooth(points, free, 2)
    rows[:, :, :3] = points
    data[HEADER : HEADER + guides * count * 16] = rows.astype("<f4").tobytes()
    data[36:40] = struct.pack("<f", frizz)
    low, high = np.split(np.array(struct.unpack("<6f", data[40:64])), 2)
    flat = points.reshape(-1, 3)
    data[40:64] = struct.pack("<6f", *np.minimum(low, flat.min(0)), *np.maximum(high, flat.max(0)))
    return bytes(data), lifted


def install_groom(glb, data, entry):
    """The one install path: write `<actor>.cxrhair` beside the GLB and set
    the actor's entry in the `strand-hair.json` beside it (file, colour,
    headBone, headLocalToBone, source). Every installer (this tool's CLI,
    the hair_generate station finish, evidence captures) goes through here,
    so the groom file and its index entry — colour included — always land
    together, in the shipped form the runtime loader reads."""
    glb = pathlib.Path(glb)
    name = glb.stem + ".cxrhair"
    (glb.parent / name).write_bytes(data)
    index = glb.parent / "strand-hair.json"
    entries = json.loads(index.read_text()) if index.exists() else {}
    installed = dict(entry)
    installed["file"] = name
    entries[glb.name] = installed
    index.write_text(json.dumps(entries, indent=2) + "\n")
    return {"file": name, "index": str(index)}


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
    install_groom(a.glb, data, {
        "file": name,
        "color": a.colour,
        "headBone": bone,
        "headLocalToBone": [round(float(x), 6) for x in (bind @ head_to_model).flatten()],
        "source": manifest["request"]["description"] if "short_cut.py" in manifest["request"]["description"]
        else f"hairbox (procedural, CPU) from the text request: {manifest['request']['description']}",
    })
    print(json.dumps({"file": name, "bytes": len(data), "lifted_points": lifted}))


if __name__ == "__main__":
    main()
