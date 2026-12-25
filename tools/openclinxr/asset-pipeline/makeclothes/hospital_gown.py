"""Hospital gown from two library garments worn together in one cloth (J1-2).

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py \\
      --glb IN_BAKE.glb --out OUT.glb [--top-mhclo FILE.mhclo] [--skirt-mhclo FILE.mhclo]

The hand-built cage (bake_mpfb_gown_inspect.py, F3c) read as cardboard: a
flat yoke off the shoulders, a step at each sleeve. The orchestrator's
first shape -- one joined mesh (fitted library top + crudegown skirt) --
was tried four ways on F41 (hem-loop join, hem-following join, and
below-chest / waist / hip plane joins): the hem joins pass bind (e) only
marginally and leave a sawtooth band at the waist; the plane joins leave
a clean seam but fail bind check (e) on the crudegown front-panel drape
verts (52 mm off the body vs a tight top's 13 mm torso p95). Per the
brief's fallback this builder therefore ships TWO garments in the same
cloth, and says so: the fitted library top (default elvs men's T-shirt;
--top-mhclo Scrub_Shirt also passes) worn over the crudegown skirt cut at
the knee, its top extending one overlap above the top's hem so the hem
stays covered in motion. One light-blue material on both meshes.

No bespoke body numbers: both pieces are the MakeClothes library fits
(garment_swap.fitted_library_mesh: library_fit on this body's hm08,
weights barycentric from this body's skin). The only planes are derived
from this body's own skeleton/geometry: the skirt is clipped at the knee
joint (lowerleg01 world height) and at the top's own lowest point plus
SKIRT_OVERLAP_M. The top mesh keeps its library name (the garment table
row for its .mhclo), the skirt keeps crudegown's, so garment_refit ORDER
and cast_bind_check LIBRARY classify each piece as itself. Trousers under
the gown are replaced by the skirt; any declared upper-layer marker is
deleted (node+mesh removal with index remap). Every other mesh (body,
hair, eyes, teeth, brows, lashes, footwear) keeps its input accessors.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cast_bind_check import LIB, LIBRARY, node_world  # noqa: E402
from garment_refit import top4  # noqa: E402
from garment_swap import append_attr, fitted_library_mesh  # noqa: E402
from glb_index_io import append_index_arrays, read_glb, write_glb  # noqa: E402

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py"
MATERIAL_NAME = "openclinxr_real_garment_hospital_gown_phenotype_L0"
# The locked clinical-gown colour the shipped gown carries (Anny builder).
GOWN_FACTOR = [0.15, 0.55, 0.82, 1.0]
# How far the skirt extends above the top's hem (metres): a garment
# construction overlap, not a body measurement -- the skirt waist must
# stay under the top's hem through its undulation and motion.
SKIRT_OVERLAP_M = 0.10

UPPER_TOKENS = ("toigo_t_shirt", "crude_t_shirt_male", "male_polo_shirt",
                "fisherman_sweater", "scrub_shirt", "lab_coat", "library_gown",
                "real_garment_hospital_gown")
LOWER_TOKENS = ("female_tight_jeans_pants", "straight_leg_jeans_pants",
                "bootcut_jeans_pants", "classic_jeans_pants", "wool_pants",
                "cargo_pants", "scrub_pants", "male_trousers_1",
                "male_trousers_2", "male_trouser")


def _weld(pos, uv, weights, tris):
    """Weld split corners by position (1e-5 grid, as garment_swap); first
    corner's uv/weights win. Unreferenced welded verts are dropped."""
    pos = np.asarray(pos, float)
    if not np.isfinite(pos).all():
        raise SystemExit("hospital gown: non-finite vertex positions (clip produced NaN)")
    ids = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_index=True, return_inverse=True)[2].ravel()
    tris = ids[np.asarray(tris, dtype=np.int64)]
    keep_tri = (tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])
    tris = tris[keep_tri]
    used = np.unique(tris)
    remap = -np.ones(ids.max() + 1, dtype=np.int64)
    remap[used] = np.arange(len(used))
    first = np.zeros(ids.max() + 1, dtype=np.int64)
    first[ids] = np.arange(len(pos))
    src = first[used]
    return {"pos": pos[src], "uv": np.asarray(uv, float)[src],
            "weights": np.asarray(weights, float)[src], "tris": remap[tris]}


def _lerp(a, b, t):
    return tuple(a[k] + (b[k] - a[k]) * t for k in range(len(a)))


def clip_y_band(pos, uv, weights, tris, y_lo, y_hi):
    """Clip every triangle to y_lo <= y <= y_hi (Sutherland-Hodgman on the
    triangle polygon, attributes lerped at crossings), then weld."""
    pos = np.asarray(pos, float)

    def attrs(i):
        return (tuple(pos[i]), tuple(uv[i]), tuple(weights[i]))

    out_tris, out_attrs = [], []

    def _lerp3(a, b, t):
        return (_lerp(a[0], b[0], t), _lerp(a[1], b[1], t), _lerp(a[2], b[2], t))

    def clip(current, threshold, keep_above):
        def inside(p):
            return p[0][1] >= threshold if keep_above else p[0][1] <= threshold

        def crossing(prv, cur):
            dy = cur[0][1] - prv[0][1]
            t = (threshold - prv[0][1]) / dy if abs(dy) > 1e-12 else 0.5
            return _lerp3(prv, cur, min(1.0, max(0.0, t)))

        new = []
        for i in range(len(current)):
            cur, prv = current[i], current[i - 1]
            ci, pi = inside(cur), inside(prv)
            if ci:
                if not pi:
                    new.append(crossing(prv, cur))
                new.append(cur)
            elif pi:
                new.append(crossing(prv, cur))
        return new

    for tri in tris:
        current = [attrs(int(i)) for i in tri]
        current = clip(current, y_lo, True)
        if len(current) >= 3:
            current = clip(current, y_hi, False)
        if len(current) < 3:
            continue
        ids = []
        for p in current:
            out_attrs.append(p)
            ids.append(len(out_attrs) - 1)
        for k in range(1, len(ids) - 1):
            out_tris.append((ids[0], ids[k], ids[k + 1]))
    if not out_tris:
        raise SystemExit(f"skirt clip to [{y_lo:.3f}, {y_hi:.3f}] m left no triangles")
    P = np.array([p[0] for p in out_attrs])
    U = np.array([p[1] for p in out_attrs])
    W = np.array([p[2] for p in out_attrs])
    return _weld(P, U, W, np.array(out_tris))


def delete_meshes(doc: dict, mesh_indices: list[int]) -> dict:
    """Remove meshes and their nodes, remapping every node/mesh index.
    Refuses if a deleted node is a skin joint (it never is for garments)."""
    doomed_mesh = set(mesh_indices)
    joint_nodes = {j for s in doc.get("skins", []) for j in s.get("joints", [])}
    doomed_nodes = {i for i, n in enumerate(doc["nodes"]) if n.get("mesh") in doomed_mesh}
    if doomed_nodes & joint_nodes:
        raise SystemExit(f"refusing to delete skin-joint nodes {sorted(doomed_nodes & joint_nodes)}")
    node_map, mesh_map = {}, {}
    for i in range(len(doc["nodes"])):
        if i not in doomed_nodes:
            node_map[i] = len(node_map)
    for i in range(len(doc["meshes"])):
        if i not in doomed_mesh:
            mesh_map[i] = len(mesh_map)
    nodes = []
    for i, n in enumerate(doc["nodes"]):
        if i in doomed_nodes:
            continue
        n = dict(n)
        if "mesh" in n:
            n["mesh"] = mesh_map[n["mesh"]]
        if "children" in n:
            n["children"] = [node_map[c] for c in n["children"] if c not in doomed_nodes]
        nodes.append(n)
    doc["nodes"] = nodes
    doc["meshes"] = [m for i, m in enumerate(doc["meshes"]) if i not in doomed_mesh]
    for scene in doc.get("scenes", []):
        if "nodes" in scene:
            scene["nodes"] = [node_map[i] for i in scene["nodes"] if i not in doomed_nodes]
    for skin in doc.get("skins", []):
        skin["joints"] = [node_map[j] for j in skin["joints"]]
    for anim in doc.get("animations", []):
        channels = []
        for ch in anim.get("channels", []):
            node = ch.get("target", {}).get("node")
            if node in doomed_nodes:
                continue
            if node is not None:
                ch["target"]["node"] = node_map[node]
            channels.append(ch)
        anim["channels"] = channels
    return {"deletedMeshes": sorted(doomed_mesh), "deletedNodes": sorted(doomed_nodes)}


def gown_material_index(doc: dict) -> int:
    for i, m in enumerate(doc.get("materials", [])):
        if m.get("name") == MATERIAL_NAME:
            return i
    doc.setdefault("materials", []).append({
        "name": MATERIAL_NAME,
        "pbrMetallicRoughness": {"baseColorFactor": GOWN_FACTOR, "roughnessFactor": 0.78, "metallicFactor": 0},
        "doubleSided": True,
    })
    return len(doc["materials"]) - 1


def _write_primitive(doc, out, prim, fit, material_idx):
    """Append one fitted mesh's accessors and point prim at them."""
    # recompute smooth normals over the welded fit when tris were clipped
    pos, tris = fit["pos"], fit["tris"]
    if "normals" in fit and len(fit["normals"]) == len(pos):
        normals = fit["normals"]
    else:
        fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        normals = np.zeros_like(pos)
        for k in range(3):
            np.add.at(normals, tris[:, k], fn)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    w = fit.get("dense")
    if w is None:
        # sparse j4/w4 back to dense for a uniform top4 finish
        nj = int(fit["j4"].max()) + 1 if len(fit["j4"]) else 1
        # caller passes dense for clipped fits; fitted_library_mesh fits carry dense
        raise SystemExit("internal: fit carries no dense weights")
    w = top4(w / np.maximum(w.sum(1, keepdims=True), 1e-12))
    order = np.argsort(-w, axis=1)[:, :4]
    j4 = order.astype("<u2")
    w4 = (np.take_along_axis(w, order, 1) / np.maximum(np.take_along_axis(w, order, 1).sum(1, keepdims=True), 1e-12)).astype("<f4")
    prim["attributes"] = {
        "POSITION": append_attr(doc, out, pos.astype("<f4"), 5126, "VEC3"),
        "NORMAL": append_attr(doc, out, normals.astype("<f4"), 5126, "VEC3"),
        "TEXCOORD_0": append_attr(doc, out, fit["uv"].astype("<f4"), 5126, "VEC2"),
        "JOINTS_0": append_attr(doc, out, j4, 5123, "VEC4"),
        "WEIGHTS_0": append_attr(doc, out, w4, 5126, "VEC4"),
    }
    flat = tris.ravel()
    prim["indices"] = append_index_arrays(doc, out, {"i": flat}, 5123 if flat.max() < 65536 else 5125)["i"]
    prim["material"] = material_idx
    prim.pop("targets", None)


def garment_slots(doc: dict):
    """(upper, lower, declared) mesh indices of a bake GLB by garment-table
    library tokens. Footwear/hair/eyes/body are never garment slots."""
    names = [m.get("name", "").lower() for m in doc["meshes"]]
    upper = [i for i, n in enumerate(names) if any(t in n for t in UPPER_TOKENS) and "declared" not in n]
    lower = [i for i, n in enumerate(names) if any(t in n for t in LOWER_TOKENS)]
    declared = [i for i, n in enumerate(names) if "declared" in n and "upper" in n]
    return upper, lower, declared


def run(a) -> dict:
    doc, blob = read_glb(str(a.glb))
    out = bytearray(blob)
    bodies = [m for m in doc["meshes"] if m.get("name", "").endswith("_body")]
    if len(bodies) != 1:
        raise SystemExit(f"expected exactly one mesh ending in _body, found {len(bodies)}")
    body = bodies[0]
    subject = body["name"][: -len("_body")].removeprefix("mpfb_")
    upper, lower, declared = garment_slots(doc)
    if len(upper) != 1:
        raise SystemExit(
            f"hospital gown needs exactly one upper garment mesh to host the top, found "
            f"{[doc['meshes'][i]['name'] for i in upper]}")
    if len(lower) > 1:
        raise SystemExit(f"hospital gown needs at most one lower garment mesh, found "
                         f"{[doc['meshes'][i]['name'] for i in lower]}")

    node = next(n for n in doc["nodes"] if "mesh" in n and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]
    body_skin = node["skin"]
    world, _, _ = node_world(doc)
    joint_y = {doc["nodes"][j].get("name", ""): float(world[j][1][3]) for j in joints}
    knee_vals = [joint_y[n] for n in ("lowerleg01.L", "lowerleg01.R") if n in joint_y]
    if not knee_vals:
        raise SystemExit("body skeleton has no lowerleg01 (knee) joint to cut the skirt at")
    knee_y = float(np.mean(knee_vals))

    top_fit = fitted_library_mesh(doc, blob, body, joints, a.top_mhclo)
    skirt_fit = fitted_library_mesh(doc, blob, body, joints, a.skirt_mhclo)
    top_hem_y = float(np.min(top_fit["pos"][:, 1]))
    skirt_top_y = top_hem_y + SKIRT_OVERLAP_M
    skirt = clip_y_band(skirt_fit["pos"], skirt_fit["uv"], skirt_fit["dense"],
                        skirt_fit["tris"], knee_y, skirt_top_y)
    skirt = {**skirt, "dense": skirt["weights"]}

    material_idx = gown_material_index(doc)
    extras_top = {"sourceRecipe": f"{TOOL}#two-garments-same-cloth",
                  "garmentClass": "gown-top", "topMhclo": Path(str(a.top_mhclo)).name}
    extras_skirt = {"sourceRecipe": f"{TOOL}#two-garments-same-cloth",
                    "garmentClass": "gown-skirt", "skirtMhclo": Path(str(a.skirt_mhclo)).name,
                    "kneeY": round(knee_y, 4), "skirtTopY": round(skirt_top_y, 4)}

    host = doc["meshes"][upper[0]]
    if len(host["primitives"]) != 1:
        raise SystemExit(f"host upper mesh {host['name']!r} has {len(host['primitives'])} primitives, expected 1")
    _write_primitive(doc, out, host["primitives"][0], top_fit, material_idx)
    host["name"] = f"{a.top_library}_mpfb_{subject}_mesh"
    host["extras"] = extras_top
    for n in doc["nodes"]:
        if n.get("mesh") == upper[0]:
            n["name"] = host["name"]

    skirt_name = f"{a.skirt_library}_mpfb_{subject}_mesh"
    if lower:
        slot = doc["meshes"][lower[0]]
        if len(slot["primitives"]) != 1:
            raise SystemExit(f"lower mesh {slot['name']!r} has {len(slot['primitives'])} primitives, expected 1")
        _write_primitive(doc, out, slot["primitives"][0], skirt, material_idx)
        slot["name"] = skirt_name
        slot["extras"] = extras_skirt
        for n in doc["nodes"]:
            if n.get("mesh") == lower[0]:
                n["name"] = skirt_name
    else:
        prim: dict = {}
        _write_primitive(doc, out, prim, skirt, material_idx)
        doc["meshes"].append({"name": skirt_name, "primitives": [prim], "extras": extras_skirt})
        doc["nodes"].append({"name": skirt_name, "mesh": len(doc["meshes"]) - 1, "skin": body_skin})
        if doc.get("scenes"):
            doc["scenes"][doc.get("scene", 0)].setdefault("nodes", []).append(len(doc["nodes"]) - 1)

    deleted = delete_meshes(doc, declared) if declared else {"deletedMeshes": [], "deletedNodes": []}

    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(a.out), doc, bytes(out))
    report = {"mode": "two-garments-same-cloth", "top": host["name"], "skirt": skirt_name,
              "topVerts": int(len(top_fit["pos"])), "skirtVerts": int(len(skirt["pos"])),
              "kneeY": round(knee_y, 4), "skirtTopY": round(skirt_top_y, 4),
              "deleted": deleted, "material": MATERIAL_NAME,
              "topMhclo": str(a.top_mhclo), "skirtMhclo": str(a.skirt_mhclo)}
    print(f"HOSPITAL_GOWN_TWO_GARMENTS {json.dumps(report)}")
    from glb_index_io import decode
    back, back_blob = read_glb(str(a.out))
    for want in (host["name"], skirt_name):
        mesh = next(m for m in back["meshes"] if m.get("name") == want)
        for ai in mesh["primitives"][0]["attributes"].values():
            decode(back, back_blob, ai)
        decode(back, back_blob, mesh["primitives"][0]["indices"])
    print(f"re-read {a.out.name}: gown accessors decode, meshes={[m.get('name') for m in back['meshes']]}")
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="hospital gown: fitted library top over a knee-cut crudegown skirt, one cloth")
    ap.add_argument("--glb", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--top-mhclo", type=Path, default=Path(LIB) / (LIBRARY["scrub_shirt"] + ".mhclo"))
    ap.add_argument("--skirt-mhclo", type=Path, default=Path(LIB) / (LIBRARY["gown"] + ".mhclo"))
    ap.add_argument("--top-library", default="makeclothes_library_scrub_shirt",
                    help="mesh library prefix for the top (garment-table row for --top-mhclo)")
    # Lower-slot name (the garment_swap convention for a dress in the lower
    # slot): refit ORDER then layers the skirt UNDER the top, so the top's
    # hem stays over the skirt through the overlap instead of the skirt
    # being lifted outside it. bind LIBRARY still resolves it as gown.
    ap.add_argument("--skirt-library", default="makeclothes_library_gown_pants")
    a = ap.parse_args()
    print(a.out.name, run(a))


if __name__ == "__main__":
    main()
