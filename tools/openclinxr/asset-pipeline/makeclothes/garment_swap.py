"""Replace a body-derived cover-shell garment with a real MakeClothes library garment fitted to this actor's body.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/garment_swap.py --glb IN --out OUT \\
    --replace SUBSTRING --mhclo FILE.mhclo [--provenance S --output-provenance S]

Shape: the library .obj's vertex positions are replaced by library_fit (the
MakeClothes .mhclo fit on this body's hm08 vertices, recovered through the
shared UV layout); its faces are triangulated and split at UV seams so every
glTF vertex has one POSITION and one TEXCOORD_0. Weights: barycentric blend of
the body's dense weights at the closest body triangle, then near_bones, then
top4 (the cast_bind_check (d) rule). The target mesh keeps its node (same skin);
its single primitive is repointed at appended accessors.

Material: the swapped-in garment wears its own .mhmat diffuseTexture, embedded
as baseColorTexture with no baseColorFactor (the authored look, as the bake's
jeans branch does with patch_factor=False). Keeping the replaced cover shell's
material left the child's jeans untextured at the shell's pale-blue role colour.

A replay stages only the pinned .mhclo and .obj, so the .mhmat and texture are not beside the
staged copy. --material-dir names the library directory to resolve them from; it must hold a
.mhclo byte-identical to --mhclo, so the material belongs to the pinned garment. The .mhmat and
texture sha256 are recorded in the report.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from cast_bind_check import hm08_of, library_fit, mesh_data, node_world, obj_of, read_obj  # noqa: E402
from garment_refit import Surface, near, near_bones, top4  # noqa: E402
from glb_index_io import append_index_arrays, decode, read_glb, write_glb  # noqa: E402

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/garment_swap.py"


def library_key(mhclo: Path, replace: str) -> str:
    """Name fragment for the swapped-in garment, e.g. punkduck_female_tight_jeans -> female_tight_jeans_pants."""
    parts = mhclo.stem.split("_")
    base = "_".join(parts[1:]) if len(parts) > 1 else mhclo.stem
    tail = replace.split("_")[-1]
    if not base.endswith(tail):
        base += "_" + tail
    return base


def mhmat_of(mhclo: Path) -> Path | None:
    """The .mhmat a .mhclo names on its `material` line, resolved beside the .mhclo."""
    for line in mhclo.read_text(errors="ignore").splitlines():
        if line.startswith("material "):
            return mhclo.parent / line.split(None, 1)[1].strip()
    return None


def diffuse_of(mhmat: Path) -> Path | None:
    """The .mhmat's diffuseTexture, resolved beside the .mhmat."""
    for line in mhmat.read_text(errors="ignore").splitlines():
        if line.startswith("diffuseTexture "):
            return mhmat.parent / line.split(None, 1)[1].strip()
    return None


def material_source(mhclo: Path, material_dir: Path | None) -> Path:
    """The .mhmat for mhclo: beside it, else in material_dir when that holds the same .mhclo bytes."""
    mhmat = mhmat_of(mhclo)
    if mhmat is None:
        raise SystemExit(f"{mhclo.name} names no material")
    if mhmat.is_file() or material_dir is None:
        return mhmat
    twin = material_dir / mhclo.name
    if not twin.is_file() or twin.read_bytes() != mhclo.read_bytes():
        raise SystemExit(f"--material-dir {material_dir} holds no .mhclo byte-identical to {mhclo.name}")
    return material_dir / mhmat.name


def library_material(doc: dict, out: bytearray, mhclo: Path, key: str, old: int | None,
                     material_dir: Path | None = None) -> tuple[int, dict]:
    """Append the library garment's own material: its diffuseTexture as baseColorTexture, no factor.

    The replaced material is copied (doubleSided, roughness, alpha mode) and left in place for any
    other primitive; the new one is named mat_makeclothes_library_<key>. Raises when the .mhclo names
    a material whose diffuse texture is missing, so a swap cannot ship an untextured garment."""
    mhmat = material_source(mhclo, material_dir)
    if not mhmat.is_file():
        raise SystemExit(f"{mhclo.name} names {mhmat.name}, which is not beside it")
    tex = diffuse_of(mhmat)
    if tex is None or not tex.is_file():
        raise SystemExit(f"{mhmat.name} has no diffuseTexture file beside it ({tex})")
    mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}.get(tex.suffix.lower())
    if mime is None:
        raise SystemExit(f"{tex.name}: unsupported texture type")
    raw = tex.read_bytes()
    while len(out) % 4:
        out.append(0)
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(out), "byteLength": len(raw)})
    out.extend(raw)
    doc.setdefault("images", []).append({"name": tex.stem, "mimeType": mime, "bufferView": len(doc["bufferViews"]) - 1})
    texture: dict = {"source": len(doc["images"]) - 1}
    if doc.get("samplers"):
        texture["sampler"] = 0
    doc.setdefault("textures", []).append(texture)
    base = dict(doc["materials"][old]) if old is not None else {}
    pbr = dict(base.get("pbrMetallicRoughness", {}))
    pbr.pop("baseColorFactor", None)
    pbr["baseColorTexture"] = {"index": len(doc["textures"]) - 1}
    pbr.setdefault("metallicFactor", 0)
    mat = {k: v for k, v in base.items() if k in ("doubleSided", "alphaMode", "alphaCutoff")}
    mat.update({"name": f"mat_makeclothes_library_{key}", "pbrMetallicRoughness": pbr})
    doc.setdefault("materials", []).append(mat)
    record = {"material": mat["name"], "mhmat": mhmat.name, "diffuseTexture": tex.name, "textureBytes": len(raw),
              "mhmatSha256": hashlib.sha256(mhmat.read_bytes()).hexdigest(),
              "textureSha256": hashlib.sha256(raw).hexdigest(),
              "replacedMaterial": doc["materials"][old].get("name") if old is not None else None}
    return len(doc["materials"]) - 1, record


def append_attr(doc: dict, out: bytearray, values: np.ndarray, ctype: int, gtype: str) -> int:
    """Append a tightly-packed vertex attribute array as its own 4-aligned bufferView + accessor."""
    while len(out) % 4:
        out.append(0)
    raw = np.ascontiguousarray(values)
    byte_offset = len(out)
    out.extend(raw.tobytes())
    doc["bufferViews"].append({"buffer": 0, "byteOffset": byte_offset, "byteLength": len(raw.tobytes()), "target": 34962})
    acc: dict = {"bufferView": len(doc["bufferViews"]) - 1, "byteOffset": 0, "componentType": ctype,
                 "count": len(raw), "type": gtype}
    if gtype == "VEC3" and ctype == 5126:
        acc["min"], acc["max"] = raw.min(0).tolist(), raw.max(0).tolist()
    doc["accessors"].append(acc)
    return len(doc["accessors"]) - 1


def fitted_library_mesh(doc, blob, body, joints, mhclo) -> dict:
    """The MakeClothes fit of one library garment on this GLB body (J1-2:
    extracted from run() so hospital_gown.py joins two fits without a
    second fitter). Returns pos/uv/tris/normals/j4/w4 arrays exactly as
    run() appends them, plus the dense (pre-top4) skin weights."""
    # 1. this actor's hm08 body, then the MakeClothes fit of the library garment on it
    bv, bf, _, _, buv = mesh_data(doc, blob, body, uv=True)
    hm, frac = hm08_of(bv, bf, buv)
    if frac < 0.9:
        raise SystemExit(f"only {frac:.0%} of hm08 recovered through UVs")
    fitted = library_fit(hm, str(mhclo))

    # 2. library faces, triangulated as a fan and split at UV seams; v flipped as cast_bind_check does
    _, vt, f, ft, _ = read_obj(obj_of(str(mhclo)))
    if any(t < 0 for corners in ft for t in corners):
        raise SystemExit("library .obj has faces without texture coordinates")
    pos, uv, tris, seen = [], [], [], {}
    for corners, tcorners in zip(f, ft):
        for k in range(1, len(corners) - 1):
            for vi, ti in ((corners[0], tcorners[0]), (corners[k], tcorners[k]), (corners[k + 1], tcorners[k + 1])):
                kk = (vi, ti)
                if kk not in seen:
                    seen[kk] = len(pos)
                    pos.append(fitted[vi])
                    uv.append((vt[ti][0], 1 - vt[ti][1]))
                tris.append(seen[kk])
    pos = np.array(pos)
    uv = np.array(uv)
    tris = np.array(tris, dtype=np.int64).reshape(-1, 3)

    # area-weighted normals per welded (position-shared) vertex, so UV seams stay smooth
    ids = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_inverse=True)[1].ravel()
    nrm = np.zeros((ids.max() + 1, 3))
    fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    for k in range(3):
        np.add.at(nrm, ids[tris[:, k]], fn)
    nrm = nrm / np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
    normals = nrm[ids]

    # 3. skin weights: barycentric blend of the body's dense weights at the closest body triangle
    skin = Surface(doc, blob, body["primitives"], len(joints))
    _, _, _, t, bary = near(pos, skin.p[skin.tri])
    dense = np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t]])
    w = near_bones(dense, pos, skin, dense)
    dense_top4 = top4(w)
    top = np.argsort(-dense_top4, axis=1)[:, :4]
    j4 = top.astype("<u2")
    w4 = (np.take_along_axis(dense_top4, top, 1) / np.maximum(np.take_along_axis(dense_top4, top, 1).sum(1, keepdims=True), 1e-12)
          ).astype("<f4")

    # keep the obj winding unless the normals point into the body
    hit, _, _, _, _ = near(pos, skin.p[skin.tri])
    if float((((pos - hit) * normals).sum(1)).mean()) < 0:
        tris = tris[:, [0, 2, 1]]
        normals = -normals
    return {"pos": pos, "uv": uv, "tris": tris, "normals": normals,
            "j4": j4, "w4": w4, "dense": w}


def run(a) -> dict:
    doc, blob = read_glb(str(a.glb))
    out = bytearray(blob)

    bodies = [m for m in doc["meshes"] if m.get("name", "").endswith("_body")]
    if len(bodies) != 1:
        raise SystemExit(f"expected exactly one mesh ending in _body, found {len(bodies)}")
    body = bodies[0]
    hits = [m for m in doc["meshes"] if a.replace in m.get("name", "")]
    if len(hits) != 1:
        raise SystemExit(f"expected exactly one mesh containing {a.replace!r}, found {len(hits)}")
    target = hits[0]
    if len(target["primitives"]) != 1:
        raise SystemExit(f"expected a single primitive in {target['name']}, found {len(target['primitives'])}")
    prim = target["primitives"][0]

    node = next(n for n in doc["nodes"] if "mesh" in n and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]

    fit = fitted_library_mesh(doc, blob, body, joints, a.mhclo)
    pos, uv, tris, normals, j4, w4 = fit["pos"], fit["uv"], fit["tris"], fit["normals"], fit["j4"], fit["w4"]

    # 4. append accessors, repoint the single primitive at them and at the garment's own material
    a_pos = append_attr(doc, out, pos.astype("<f4"), 5126, "VEC3")
    a_nrm = append_attr(doc, out, normals.astype("<f4"), 5126, "VEC3")
    a_uv = append_attr(doc, out, uv.astype("<f4"), 5126, "VEC2")
    a_j = append_attr(doc, out, j4, 5123, "VEC4")
    a_w = append_attr(doc, out, w4, 5126, "VEC4")
    flat = tris.ravel()
    ctype = 5123 if flat.max() < 65536 else 5125
    a_i = append_index_arrays(doc, out, {"i": flat}, ctype)["i"]
    prim["attributes"] = {"POSITION": a_pos, "NORMAL": a_nrm, "TEXCOORD_0": a_uv,
                          "JOINTS_0": a_j, "WEIGHTS_0": a_w}
    prim["indices"] = a_i

    key = library_key(a.mhclo, a.replace)
    if getattr(a, "keep_material", False):
        # F3b fit-test harness: some library garments stage no .mhmat/texture
        # beside the .mhclo (male crude lab coat), so the material swap would
        # refuse a fit that is otherwise measurable. Keeping the replaced
        # mesh's material changes only the dress, never geometry/weights --
        # refit and cast_bind_check measure those.
        material = {"keptMaterial": doc["materials"][prim["material"]].get("name") if prim.get("material") is not None else None,
                    "reason": "--keep-material: no staged library material resolved; replaced material kept"}
    else:
        prim["material"], material = library_material(doc, out, a.mhclo, key, prim.get("material"), a.material_dir)
    target["name"] = target["name"].replace(a.replace, key)
    if target["name"].endswith(".001"):
        target["name"] = target["name"][:-4]
    for n in doc["nodes"]:
        if "mesh" in n and doc["meshes"][n["mesh"]] is target and a.replace in n.get("name", ""):
            n["name"] = n["name"].replace(a.replace, key)
            if n["name"].endswith(".001"):
                n["name"] = n["name"][:-4]

    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(a.out), doc, bytes(out))

    # hip-to-ankle span of the new garment beside the body's own joint heights
    world, _, _ = node_world(doc)
    head = {doc["nodes"][j].get("name", ""): world[j][:3, 3] for j in joints}
    ankle = float(head.get("foot.L", head.get("footL", [np.nan, np.nan, np.nan]))[1])
    hip = float(head.get("upperleg01.L", head.get("upperleg01L", [np.nan, np.nan, np.nan]))[1])
    report = {"mesh": target["name"], "verts": len(pos), "libraryKey": key,
              "yMin": round(float(pos[:, 1].min()), 4), "yMax": round(float(pos[:, 1].max()), 4),
              "ankleY": round(ankle, 4), "hipY": round(hip, 4), "material": material}
    print(f"{target['name']}: y [{report['yMin']}, {report['yMax']}] ankle {ankle:.4f} hip {hip:.4f}")

    # re-read OUT and decode every accessor of the new primitive
    back, back_blob = read_glb(str(a.out))
    for k, ai in back["meshes"][[m.get("name") for m in back["meshes"]].index(target["name"])]["primitives"][0][
            "attributes"].items():
        decode(back, back_blob, ai)
    decode(back, back_blob, back["meshes"][[m.get("name") for m in back["meshes"]].index(target["name"])]["primitives"][0]["indices"])
    print(f"re-read {a.out.name}: all {len(prim['attributes']) + 1} accessors decode")
    return report


def main() -> None:
    ap = argparse.ArgumentParser()
    for flag in ("--glb", "--out", "--mhclo"):
        ap.add_argument(flag, required=True, type=Path)
    ap.add_argument("--replace", required=True)
    ap.add_argument("--material-dir", type=Path)
    ap.add_argument("--keep-material", action="store_true",
                    help="keep the replaced mesh's material instead of requiring the library .mhmat texture")
    ap.add_argument("--provenance", type=Path)
    ap.add_argument("--output-provenance", type=Path)
    a = ap.parse_args()
    pre = a.glb.read_bytes()
    report = run(a)
    if a.provenance:
        import garment_finish
        garment_finish.TOOL = TOOL
        argv = ["--replace", a.replace, "--mhclo", str(a.mhclo)]
        if a.material_dir:
            argv += ["--material-dir", str(a.material_dir)]
        if getattr(a, "keep_material", False):
            argv += ["--keep-material"]
        garment_finish.write_sidecar(a.provenance, a.output_provenance or a.provenance, pre,
                                     a.out.read_bytes(), argv, report)
    print(a.out.name, report)


if __name__ == "__main__":
    main()
