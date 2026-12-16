"""Round the bust of a fitted shirt and make the skin under clothes match what can be seen.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/garment_finish.py --glb IN --out OUT \
    [--round shirt_name_part] [--uv-from REV:PATH] [--provenance SIDECAR --output-provenance SIDECAR]

Skin: every body triangle is tested with rays from just under the skin, over a 70 degree cone. One ray that leaves
without meeting a garment makes it visible; below the armpits a third of them must, because a seated hip pushes through
an open waistband. That closes the torn edges at collars (skin that
was hidden although the opening shows it) and removes skin poking through cloth (skin drawn although cloth covers
it). Index-only: triangles move between the body's own primitives. Foot triangles are left alone.
Shirt: --round smooths the named garment where it hangs on the chest joints, so it drapes instead of copying the
body's points: taut cloth that bridges hollows and gives way at most GIVE_M. Needs trimesh and embreex."""
import argparse
import copy
import datetime
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import trimesh
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "skin" / "case-skin")]
from glb_index_io import append_index_arrays, decode, read_glb, write_glb  # noqa: E402

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/garment_finish.py"
NOT_CLOTH = ("footwear", "hair", "eye", "teeth", "tongue", "brow", "lash")
GIVE_M, BARE, ISLAND = 0.006, 0.35, 24
CONE_DEG, INSET_M, CHEST_INSET_M, RAYS, NEAR = 70, 0.010, 0.030, 48, 6


def weld(p: np.ndarray) -> np.ndarray:
    return np.unique(np.round(p / 1e-5).astype(np.int64), axis=0, return_inverse=True)[1].ravel()


def chest_weight(doc, blob, prim, joints) -> np.ndarray:
    a = prim["attributes"]
    ids = [k for k, j in enumerate(joints) if doc["nodes"][j].get("name", "").startswith("breast")]
    w = decode(doc, blob, a["WEIGHTS_0"]).astype(float)
    w /= np.maximum(w.sum(1, keepdims=True), 1e-9)
    return (w * np.isin(decode(doc, blob, a["JOINTS_0"]), ids)).sum(1)


def write_back(doc, out, index, values):
    a = doc["accessors"][index]
    v = doc["bufferViews"][a["bufferView"]]
    n, at = values.shape[1] * 4, v.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = v.get("byteStride") or n
    for i, row in enumerate(values.astype("<f4")):
        out[at + i * stride:at + i * stride + n] = row.tobytes()


def round_bust(doc, blob, out, prim, joints, top, steps=120) -> float:
    """Smooth the cloth around the chest joints; returns the largest move in mm."""
    pos = decode(doc, blob, prim["attributes"]["POSITION"]).astype(float)
    tri = decode(doc, blob, prim["indices"]).reshape(-1, 3)
    ids = weld(pos)
    n = ids.max() + 1
    p = np.zeros((n, 3))
    p[ids] = pos
    t = ids[tri]
    e = np.unique(np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), axis=1), axis=0)
    e = e[e[:, 0] != e[:, 1]]
    deg = np.maximum(np.bincount(e.ravel(), minlength=n), 1)[:, None]

    def mean(x):
        y = np.zeros_like(x)
        np.add.at(y, e[:, 0], x[e[:, 1]])
        np.add.at(y, e[:, 1], x[e[:, 0]])
        return y / deg

    w = np.zeros((n, 1))
    w[ids, 0] = chest_weight(doc, blob, prim, joints)
    w = (w > 0.15).astype(float)
    for _ in range(3):
        w = mean(w) * 0.5 + w * 0.5
    w *= np.clip((top - 0.01 - p[:, 1:2]) / 0.05, 0, 1)  # the collar keeps its shape
    start = p.copy()
    out_n = np.zeros((n, 3))
    np.add.at(out_n, ids, decode(doc, blob, prim["attributes"]["NORMAL"]).astype(float))
    for _ in range(3):
        out_n = mean(out_n) + out_n
    out_n /= np.maximum(np.linalg.norm(out_n, axis=1, keepdims=True), 1e-12)
    for _ in range(steps):  # taut cloth over the old surface: it bridges hollows and gives way only at a point
        p += 0.6 * w * (mean(p) - p)
        d = np.einsum("ij,ij->i", p - start, out_n)
        p += (np.maximum(-d - GIVE_M * w[:, 0], 0))[:, None] * out_n
    write_back(doc, out, prim["attributes"]["POSITION"], p[ids])
    a = doc["accessors"][prim["attributes"]["POSITION"]]
    a["min"], a["max"] = (p[ids].astype("<f4").min(0).tolist(), p[ids].astype("<f4").max(0).tolist())
    c = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    old = decode(doc, blob, prim["attributes"]["NORMAL"]).astype(float)
    nrm = np.zeros_like(old)
    for k in range(3):  # per vertex of its own cloth side, then shared with every vertex at that point facing the same way
        np.add.at(nrm, tri[:, k], c)
    side = (np.einsum("ij,ij->i", nrm, np.array([0, 0, 1.0])[None]) > 0).astype(int)
    acc = np.zeros((n, 2, 3))
    np.add.at(acc, (ids, side), nrm)
    new = acc[ids, side]
    new /= np.maximum(np.linalg.norm(new, axis=1, keepdims=True), 1e-12)
    m = w[ids]
    flip = np.sign(np.einsum("ij,ij->i", new, old))[:, None]
    nn = old * (1 - np.minimum(1, m * 4)) + np.where(flip == 0, 1, flip) * new * np.minimum(1, m * 4)
    write_back(doc, out, prim["attributes"]["NORMAL"], nn / np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12))
    return float(np.linalg.norm(p - start, axis=1).max() * 1000)


def cone(n: np.ndarray) -> np.ndarray:
    """RAYS directions per normal, spread evenly over the cone."""
    i = np.arange(RAYS) + 0.5
    cos = 1 - i / RAYS * (1 - np.cos(np.radians(CONE_DEG)))
    phi, sin = np.pi * (1 + 5 ** 0.5) * i, np.sqrt(1 - cos ** 2)
    up = np.where(np.abs(n[:, 1:2]) < 0.9, [[0, 1.0, 0]], [[1.0, 0, 0]])
    u = np.cross(up, n)
    u /= np.linalg.norm(u, axis=1, keepdims=True)
    v = np.cross(n, u)
    return (n[:, None] * cos[None, :, None] + u[:, None] * (sin * np.cos(phi))[None, :, None]
            + v[:, None] * (sin * np.sin(phi))[None, :, None])


def head_weight_of(doc, blob, prims, tris, joints) -> np.ndarray:
    """How much each triangle follows the bones from the neck up that clothes never cover: head, jaw and face."""
    names = [doc["nodes"][j].get("name", "").lower() for j in joints]
    neck = {k for k, v in enumerate(names) if v.startswith(("head", "jaw", "oris", "tongue", "eye", "orbicularis", "levator",
                                                            "risorius", "special", "temporalis", "oculi"))}
    out = []
    for p, t in zip(prims, tris):
        w = decode(doc, blob, p["attributes"]["WEIGHTS_0"]).astype(float)
        w /= np.maximum(w.sum(1, keepdims=True), 1e-9)
        out.append((w * np.isin(decode(doc, blob, p["attributes"]["JOINTS_0"]), list(neck))).sum(1)[t].mean(1))
    return np.concatenate(out)


def arm_joint(doc, blob, node) -> np.ndarray:
    """Rest position of the left upper arm joint."""
    skin = doc["skins"][node["skin"]]
    k = next(k for k, j in enumerate(skin["joints"]) if doc["nodes"][j]["name"] in ("upperarm01L", "upperarm01.L"))
    return np.linalg.inv(decode(doc, blob, skin["inverseBindMatrices"]).reshape(-1, 4, 4)[k].T.astype(float))[:3, 3]


def first_hit(scene, origins: np.ndarray, dirs: np.ndarray) -> np.ndarray:
    out = np.full(len(origins), np.inf)
    where, ray, _ = scene.intersects_location(origins, dirs, multiple_hits=False)
    out[ray] = np.linalg.norm(where - origins[ray], axis=1)
    return out


def restore_uvs(doc, blob, out, body, donor: str) -> int:
    """Give hidden body parts that lost their texture coordinates the ones they had in an earlier revision."""
    rev, path = donor.split(":", 1)
    with tempfile.NamedTemporaryFile(suffix=".glb") as f:
        f.write(subprocess.run(["git", "show", f"{rev}:{path}"], check=True, capture_output=True).stdout)
        f.flush()
        was, was_blob = read_glb(f.name)
    key = lambda q: tuple(np.round(q * 2e4).astype(int).tolist())  # noqa: E731  0.05 mm
    old = {}
    for m in was["meshes"]:
        if not m.get("name", "").endswith("_body"):
            continue
        for p in m["primitives"]:
            xyz, uv = (decode(was, was_blob, p["attributes"][k]) for k in ("POSITION", "TEXCOORD_0"))
            for t in decode(was, was_blob, p["indices"]).reshape(-1, 3):
                ks = [key(xyz[i]) for i in t]
                old[frozenset(ks)] = dict(zip(ks, uv[t]))
    done = 0
    for p in body["primitives"]:
        if "TEXCOORD_0" in p["attributes"]:
            continue
        xyz = decode(doc, blob, p["attributes"]["POSITION"])
        uv, found = np.zeros((len(xyz), 2), "<f4"), 0
        tri = decode(doc, blob, p["indices"]).reshape(-1, 3)
        for t in tri:
            ks = [key(xyz[i]) for i in t]
            hit = old.get(frozenset(ks))
            if hit:
                found += 1
                for i, k in zip(t, ks):
                    uv[i] = hit[k]
        if found != len(tri):
            raise SystemExit(f"{len(tri) - found} of {len(tri)} triangles are not in the earlier revision")
        out += bytes(-len(out) % 4)
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(out), "byteLength": uv.nbytes, "target": 34962})
        out += uv.tobytes()
        doc["accessors"].append({"bufferView": len(doc["bufferViews"]) - 1, "componentType": 5126, "count": len(uv), "type": "VEC2"})
        p["attributes"]["TEXCOORD_0"] = len(doc["accessors"]) - 1
        done += 1
    return done


def move_triangles(doc, out, body, prims, tris, show) -> None:
    """Move triangles between the body's drawn and invisible primitives until exactly `show` is drawn."""
    def name(p):
        return doc["materials"][p["material"]].get("name", "")

    def layout(p):
        # Only primitives whose vertex streams can be shared may exchange indices. An omitted mode is glTF TRIANGLES.
        return json.dumps(
            [p["attributes"], p.get("targets", None), p.get("mode", 4)], sort_keys=True, separators=(",", ":")
        )

    def write_indices(p, flat):
        """Rewrite the accessor's bufferView when it fits; append a new index accessor otherwise."""
        a = doc["accessors"][p["indices"]]
        view = doc["bufferViews"][a["bufferView"]]
        component = a["componentType"]
        dtype = {5121: "u1", 5123: "<u2", 5125: "<u4"}[component]
        payload = flat.astype(dtype).tobytes()
        start = a.get("byteOffset", 0)
        peers = [q.get("byteOffset", 0) for q in doc["accessors"]
                 if q is not a and q.get("bufferView") == a["bufferView"]]
        later = [offset for offset in peers if offset > start]
        capacity = 0 if start in peers else (min(later) if later else view["byteLength"]) - start
        if len(payload) <= capacity:
            offset = view.get("byteOffset", 0) + start
            out[offset:offset + len(payload)] = payload
            a["count"], a["min"], a["max"] = len(flat), [int(flat.min())], [int(flat.max())]
            return
        appended_component = 5125 if component == 5125 or int(flat.max()) > 65535 else 5123
        p["indices"] = append_index_arrays(doc, out, {"i": flat}, appended_component)["i"]

    hidden_mat = next((p["material"] for p in prims if "_hidden_" in name(p)), None)
    skin_mat = next(p["material"] for p in prims if "mpfb_skin" in name(p))
    was = np.concatenate([np.full(len(t), "_hidden_" not in name(p)) for p, t in zip(prims, tris)])
    if hidden_mat is None and (~show & was).any():  # this body was trimmed earlier: give it an invisible material
        doc["materials"].append({"name": "openclinxr_hidden_under_clothes", "alphaMode": "MASK", "alphaCutoff": 0.5,
                                 "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 0]}})
        hidden_mat = len(doc["materials"]) - 1
    hidden_by_layout = {layout(p): p["material"] for p in prims if "_hidden_" in name(p)}
    visible_by_layout = {layout(p): p["material"] for p in prims if "_hidden_" not in name(p)}
    groups = {}
    k0 = 0
    for p, t in zip(prims, tris):
        s = show[k0:k0 + len(t)]
        k0 += len(t)
        visible = "_hidden_" not in name(p)
        primitive_layout = layout(p)
        parts = ((t[s], p["material"] if visible else visible_by_layout.get(primitive_layout, skin_mat)),
                 (t[~s], hidden_by_layout.get(primitive_layout, hidden_mat) if visible else p["material"]))
        for selected, material in parts:
            if not len(selected):
                continue
            key = (primitive_layout, material)
            if key not in groups:
                groups[key] = {"template": p, "parts": []}
            groups[key]["parts"].append(selected.ravel())
    if k0 != len(show):
        raise ValueError(f"show has {len(show)} entries for {k0} body triangles")

    used = set()
    final = []
    for (primitive_layout, material), group in groups.items():
        exact = [p for p in prims if id(p) not in used and layout(p) == primitive_layout
                 and p["material"] == material]
        reusable = [p for p in prims if id(p) not in used and layout(p) == primitive_layout]
        candidates = exact or reusable
        p = candidates[0] if candidates else copy.deepcopy(group["template"])
        used.add(id(p))
        p["material"] = material
        flat = np.concatenate(group["parts"])
        if candidates:
            write_indices(p, flat)
        else:
            component = doc["accessors"][p["indices"]]["componentType"]
            appended_component = 5125 if component == 5125 or int(flat.max()) > 65535 else 5123
            p["indices"] = append_index_arrays(doc, out, {"i": flat}, appended_component)["i"]
        final.append(p)

    input_ids = {id(p) for p in prims}
    rewritten = []
    inserted = False
    for p in body["primitives"]:
        if id(p) in input_ids:
            if not inserted:
                rewritten.extend(final)
                inserted = True
            continue
        rewritten.append(p)
    if not inserted:
        rewritten.extend(final)
    body["primitives"] = rewritten


def run(src: Path, dest: Path, rounded: str | None, uv_from: str | None = None) -> dict:
    doc, blob = read_glb(str(src))
    out, report = bytearray(blob), {}
    body = next(m for m in doc["meshes"] if m.get("name", "").endswith("_body"))
    node = next(n for n in doc["nodes"] if n.get("mesh") is not None and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]
    name = lambda p: doc["materials"][p["material"]]["name"] if "material" in p else ""  # noqa: E731
    arm = arm_joint(doc, blob, node)
    cloth = [(m, p) for m in doc["meshes"] for p in m["primitives"] if m is not body
             and ("garment" in m["name"] or "makeclothes_library" in m["name"]) and not any(k in m["name"] for k in NOT_CLOTH)]
    if uv_from:
        report["uvsRestored"] = restore_uvs(doc, blob, out, body, uv_from)
    if rounded:
        hits = [p for m, p in cloth if rounded in m["name"]]
        if not hits:
            raise SystemExit(f"no garment named *{rounded}*")
        report["roundedMm"] = [round(round_bust(doc, blob, out, p, joints, arm[1]), 1) for p in hits]
    v, f, at = [], [], 0
    for _, p in cloth:
        q = decode(doc, blob, p["attributes"]["POSITION"]).astype(float)
        v.append(q)
        f.append(decode(doc, blob, p["indices"]).reshape(-1, 3).astype(np.int64) + at)
        at += len(q)
    scene = trimesh.ray.ray_pyembree.RayMeshIntersector(trimesh.Trimesh(np.concatenate(v), np.concatenate(f), process=False))

    prims = [p for p in body["primitives"] if "hidden_foot" not in name(p)]
    tris = [decode(doc, blob, p["indices"]).reshape(-1, 3).astype(np.int64) for p in prims]
    pos = [decode(doc, blob, p["attributes"]["POSITION"]).astype(float) for p in prims]
    nrm = [decode(doc, blob, p["attributes"]["NORMAL"]).astype(float) for p in prims]
    c = np.concatenate([q[t].mean(1) for q, t in zip(pos, tris)])
    n = np.concatenate([q[t].sum(1) for q, t in zip(nrm, tris)])
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    chest = np.concatenate([chest_weight(doc, blob, p, joints)[t].mean(1) for p, t in zip(prims, tris)])
    solid = trimesh.ray.ray_pyembree.RayMeshIntersector(trimesh.Trimesh(
        np.concatenate([*v, *pos]), np.concatenate([*f, *(t + o for t, o in zip(tris, at + np.cumsum([0] + [len(q) for q in pos])))]),
        process=False))
    d = cone(n)
    blocked = solid.intersects_any(np.repeat(c + 0.0005 * n, RAYS, 0), d.reshape(-1, 3)).reshape(-1, RAYS)
    # Poking through: cloth lies just inside the skin, whichever way you look near the normal.
    inset = np.where(chest > 0.2, CHEST_INSET_M, INSET_M)
    near = d[:, :NEAR]
    far = first_hit(scene, np.repeat(c - inset[:, None] * n, NEAR, 0), near.reshape(-1, 3)).reshape(-1, NEAR)
    poking = (far < inset[:, None] + 0.002).mean(1) > 0.3
    # Low on the body the waistband is open upwards, and a seated hip pushes through: there it must be plainly bare.
    high = (c[:, 1] > arm[1] - 0.03) | (np.abs(c[:, 0]) > abs(arm[0]) + 0.04)
    seen = np.where(high, ~blocked.all(1), (~blocked).mean(1) > BARE) & ~poking
    # One ring more, so a bent collar does not open on the edge of the skin.
    allpos = np.concatenate(pos)
    ids, off = weld(allpos), np.cumsum([0] + [len(q) for q in pos])
    corner = np.concatenate([ids[t + off[k]] for k, t in enumerate(tris)])
    touched = np.zeros(ids.max() + 1, bool)
    touched[corner[seen].ravel()] = True
    snug = (far < inset[:, None] + 0.005).all(1)
    show = (seen | (touched[corner].any(1) & ~snug)) & ~((chest > 0.2) & (far < 0.06).any(1))
    was = np.concatenate([np.full(len(t), "_hidden_" not in name(p)) for p, t in zip(prims, tris)])
    # Below the armpits a seated pose moves cloth and skin apart, so there this only ever hides.
    show &= was | high
    # Only cloth hides skin: the mouth, the lids and the ears fold over themselves and have to stay.
    over = np.isfinite(first_hit(scene, np.repeat(c + 0.0005 * n, RAYS, 0), d.reshape(-1, 3))).reshape(-1, RAYS).mean(1)
    head = head_weight_of(doc, blob, prims, tris, joints)
    show |= was & (((over < 0.3) & ~poking) | (head > 0.5))
    # A few lone triangles of skin in the middle of cloth are a poke, not an opening.
    pair = np.sort(np.concatenate([corner[:, [0, 1]], corner[:, [1, 2]], corner[:, [2, 0]]]), axis=1)
    owner = np.tile(np.arange(len(corner)), 3)[order := np.lexsort(pair.T)]
    same = (pair[order][1:] == pair[order][:-1]).all(1) & show[owner[1:]] & show[owner[:-1]]
    island = connected_components(coo_matrix((np.ones(same.sum()), (owner[1:][same], owner[:-1][same])), [len(corner)] * 2))[1]
    show &= np.bincount(island)[island] >= ISLAND
    report |= {"shown": int((show & ~was).sum()), "hidden": int((~show & was).sum())}
    move_triangles(doc, out, body, prims, tris, show)
    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    dest.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(dest), doc, bytes(out))
    return report


def write_sidecar(src: Path, dest: Path, pre: bytes, post: bytes, args: list, report: dict,
                  why: str | None = None) -> None:
    from build import nest_verbatim
    before = src.read_text()
    sc = json.loads(before)
    sc["byteLineage"] = {
        "correctedBy": TOOL,
        "correctedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "recordedBefore": {k: sc.get(k) for k in ("outputSha256", "outputBytes", "byteLineage")},
        "preImageSha256": hashlib.sha256(pre).hexdigest(),
        "preImageBytes": len(pre),
        "derivationArgv": ["mise", "exec", "--", "python3", TOOL, "--glb", "{pre}", "--out", "{out}", *args],
        "reproduction": "byte-identical to the shipped file",
        "why": why or f"shirt and skin edges finished: {json.dumps(report)}",
    }
    sc["outputSha256"], sc["outputBytes"] = hashlib.sha256(post).hexdigest(), len(post)
    first = before.split("\n", 2)[1]
    dest.write_text(nest_verbatim(json.dumps(sc, indent=len(first) - len(first.lstrip()) or 2, ensure_ascii=False) + "\n", before, sc))


def main() -> None:
    ap = argparse.ArgumentParser()
    for flag in ("--glb", "--out"):
        ap.add_argument(flag, required=True, type=Path)
    ap.add_argument("--round")
    ap.add_argument("--uv-from", help="git revision:path of an earlier GLB that still has the body's texture coordinates")
    ap.add_argument("--provenance", type=Path)
    ap.add_argument("--output-provenance", type=Path)
    a = ap.parse_args()
    pre = a.glb.read_bytes()
    report = run(a.glb, a.out, a.round, a.uv_from)
    if a.provenance:
        write_sidecar(a.provenance, a.output_provenance or a.provenance, pre, a.out.read_bytes(),
                      [x for k, y in (("--round", a.round), ("--uv-from", a.uv_from)) if y for x in (k, y)], report)
    print(a.out.name, report)


if __name__ == "__main__":
    main()
