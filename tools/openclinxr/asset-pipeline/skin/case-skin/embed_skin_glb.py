#!/usr/bin/env python3
"""Embed a case-skin CC0 build into a copy of a shipped MPFB GLB ($0).

  python3 tools/openclinxr/asset-pipeline/skin/case-skin/embed_skin_glb.py \\
    --glb <in> --skin <dir with albedo/normal/roughness.png> --out <glb> \\
    [--size 2048] [--maps albedo,normal,roughness] [--cast cast.json]

The skin material's baseColor image bytes are replaced in place; the normal image
bytes are replaced in place (bound, not re-pointed); where the material already
carries a metallicRoughnessTexture (partner ORM, peds-parent cavity-roughness) only
its GREEN channel is replaced, keeping R/B. A material with no normalTexture gets
one (partner, gown patient, Aisha). An occlusionTexture pointing at the replaced
image is dropped. Images shared with another material are cloned first so the
other material keeps its look. Re-running on an already-embedded GLB yields
identical bytes. Every other image, accessor, mesh, animation, and every
material's extras/extensions stay byte-identical (asserted). Buffer views are
4-byte aligned; output is deterministic.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image

MAPS = ("albedo", "normal", "roughness")
OUR_ROUGH = "skin-metallicRoughness"
OUR_NORMAL = "skin-normal"


def read_glb(p: Path):
    b = p.read_bytes()
    assert b[:4] == b"glTF", "not a GLB"
    ver, total = struct.unpack("<II", b[4:12])
    assert ver == 2 and total == len(b), f"GLB header {ver} {total} != {len(b)}"
    jb, bb, off = None, None, 12
    while off < len(b):
        clen, ctype = struct.unpack("<II", b[off:off + 8])
        off += 8
        if ctype == 0x4E4F534A:
            jb = b[off:off + clen]
        elif ctype == 0x004E4942:
            bb = b[off:off + clen]
        off += clen
    assert jb is not None and bb is not None
    return json.loads(jb), bytes(bb)


def write_glb(p: Path, doc: dict, bindata: bytes):
    jb = json.dumps(doc, separators=(",", ":")).encode()
    jb += b" " * (-len(jb) % 4)
    bindata = bindata + b"\x00" * (-len(bindata) % 4)
    out = b"glTF" + struct.pack("<II", 2, 12 + 8 + len(jb) + 8 + len(bindata))
    out += struct.pack("<II", len(jb), 0x4E4F534A) + jb
    out += struct.pack("<II", len(bindata), 0x004E4942) + bindata
    p.write_bytes(out)


def skin_material(doc: dict) -> dict:
    """The textured skin material on mesh mpfb_*_body primitives (the hidden_
    under-garment primitives share the mesh with untextured materials); exactly
    one body-primitive material may carry a baseColorTexture."""
    idx = [i for i, m in enumerate(doc.get("materials", []))
           if "skin" in (m.get("name") or "").lower()
           and "baseColorTexture" in m.get("pbrMetallicRoughness", {})]
    on_body = {p["material"] for m in doc.get("meshes", []) if (m.get("name") or "").startswith("mpfb_")
               and m.get("name", "").endswith("_body") for p in m.get("primitives", []) if "material" in p}
    hit = [i for i in idx if i in on_body]
    assert len(hit) == 1, f"expected 1 textured body skin material, found {hit}"
    return doc["materials"][hit[0]]


def view_bytes(doc: dict, bindata: bytes, bv: int) -> bytes:
    v = doc["bufferViews"][bv]
    return bytes(bindata[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]])


def png_bytes(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def load_rgb(skin: Path, name: str, size: int) -> Image.Image:
    im = Image.open(skin / f"{name}.png").convert("RGB")
    assert im.size[0] == im.size[1], im.size
    return im if im.size[0] == size else im.resize((size, size), Image.LANCZOS)


def renorm_stable(im: Image.Image) -> bytes:
    """Unit-length normal map bytes that are a fixed point of this very op, so a
    re-run on an already-embedded GLB writes identical bytes."""
    arr = np.asarray(im).astype(np.float64) / 255 * 2 - 1
    prev = None
    for _ in range(5):
        arr = arr / np.maximum(np.linalg.norm(arr, axis=-1, keepdims=True), 1e-9)
        cur = png_bytes(Image.fromarray(np.round((arr + 1) / 2 * 255).astype(np.uint8)))
        if cur == prev:
            return cur
        prev = cur
        arr = np.asarray(Image.open(io.BytesIO(cur))).astype(np.float64) / 255 * 2 - 1
    return prev


def check_cast(glb: Path, cast_path: Path | None, actor: str | None = None,
               skip: bool = False) -> str:
    """Refuse a GLB whose cast key is not a cast entry. Returns the cast key.

    skip=True is the supplied-phenotype route (build.py --phenotype): the caller
    has already planned the skin from explicit phenotype values, so cast
    membership must not gate the embed. Default off keeps the cast contract.
    """
    if skip:
        return actor or (glb.name[:-4] if glb.name.endswith(".glb") else glb.name)
    base = actor or (glb.name[:-4] if glb.name.endswith(".glb") else glb.name)
    if cast_path is None:
        here = Path(__file__).resolve().parent / "cast.json"
        cast_path = here if here.is_file() else None
    if cast_path is not None:
        cast = json.loads(Path(cast_path).read_text())
        if base not in cast.get("actorByGlb", {}):
            raise SystemExit(f"embed: {base} is not in {cast_path} (actorByGlb); refusing")
    return base


def referencing_textures(doc: dict, img_idx: int) -> list[int]:
    """Texture indexes whose source is this image (any material)."""
    return [ti for ti, t in enumerate(doc.get("textures", [])) if t.get("source") == img_idx]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True)
    ap.add_argument("--skin", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", type=int, choices=(2048, 4096), default=2048)
    ap.add_argument("--maps", default=",".join(MAPS))
    ap.add_argument("--cast", default=None, help="cast.json the GLB basename must appear in")
    ap.add_argument("--actor", default=None, help="cast.json actorByGlb key; defaults to the input basename (chain replay passes it because intermediate outputs are not named for the actor)")
    ap.add_argument("--skip-cast-check", action="store_true",
                    help="supplied-phenotype route: embed without cast.json membership (default off keeps the cast contract)")
    a = ap.parse_args()
    maps = a.maps.split(",")
    assert set(maps) <= set(MAPS) and maps, f"--maps: subset of {MAPS}"
    base = check_cast(Path(a.glb), Path(a.cast) if a.cast else None, a.actor, skip=a.skip_cast_check)
    skin, size = Path(a.skin), a.size
    doc, bindata = read_glb(Path(a.glb))
    snap = {k: json.dumps(doc.get(k), sort_keys=True) for k in ("accessors", "meshes", "animations")}
    snap_fx = [(m.get("extensions"), m.get("extras")) for m in doc.get("materials", [])]
    old_img = {i: view_bytes(doc, bindata, im["bufferView"]) for i, im in enumerate(doc["images"])
               if im.get("bufferView") is not None}
    notes: list[str] = []

    mat = skin_material(doc)
    pbr = mat.setdefault("pbrMetallicRoughness", {})
    base_tex = doc["textures"][pbr["baseColorTexture"]["index"]]
    base_sampler = base_tex.get("sampler", 0)
    repl: dict[int, bytes] = {}  # image index -> new bytes

    def target_image(tex_idx: int, purpose: str) -> int:
        """Image index the skin material may rewrite for this texture; clones the
        image first when another texture reads it, so the other look is kept."""
        img_idx = doc["textures"][tex_idx]["source"]
        others = [ti for ti in referencing_textures(doc, img_idx) if ti != tex_idx]
        if others:
            clone = dict(doc["images"][img_idx])
            clone["bufferView"] = None  # own view: the shared original keeps its bytes
            doc["images"].append(clone)
            doc["textures"][tex_idx]["source"] = len(doc["images"]) - 1
            notes.append(f"{purpose}: image {img_idx} also read by textures {others}; cloned")
            return len(doc["images"]) - 1
        return img_idx

    if "albedo" in maps:
        im = doc["images"][doc["textures"][pbr["baseColorTexture"]["index"]]["source"]]
        assert im.get("mimeType") == "image/png", im.get("mimeType")
        repl[target_image(pbr["baseColorTexture"]["index"], "albedo")] = png_bytes(load_rgb(skin, "albedo", size))
    if "normal" in maps:
        if mat.get("normalTexture") is None:
            doc["images"].append({"name": OUR_NORMAL, "mimeType": "image/png"})
            doc["textures"].append({"source": len(doc["images"]) - 1, "sampler": base_sampler})
            mat["normalTexture"] = {"index": len(doc["textures"]) - 1}
            notes.append(f"normal: no normalTexture on {mat.get('name')}; created with base-colour sampler {base_sampler}")
        im = doc["images"][doc["textures"][mat["normalTexture"]["index"]]["source"]]
        assert im.get("mimeType") == "image/png", im.get("mimeType")
        repl[target_image(mat["normalTexture"]["index"], "normal")] = renorm_stable(load_rgb(skin, "normal", size))
    if "roughness" in maps:
        r = np.asarray(Image.open(skin / "roughness.png").convert("L"))
        assert r.shape[0] == r.shape[1], r.shape
        if r.shape[0] != size:
            r = np.asarray(Image.fromarray(r).resize((size, size), Image.LANCZOS))
        if "metallicRoughnessTexture" in pbr:
            ti = pbr["metallicRoughnessTexture"]["index"]
            im = doc["images"][doc["textures"][ti]["source"]]
            assert im.get("mimeType") == "image/png", im.get("mimeType")
            cur = np.asarray(Image.open(io.BytesIO(view_bytes(doc, bindata, im["bufferView"]))).convert("RGB"))
            if cur.shape[0] != size or cur.shape[1] != size:
                cur = np.asarray(Image.fromarray(cur).resize((size, size), Image.LANCZOS))
            new_rgb = np.stack([cur[..., 0], r, cur[..., 2]], -1)
            repl[target_image(ti, "roughness")] = png_bytes(Image.fromarray(new_rgb))
            notes.append(f"roughness: replaced G of existing metallicRoughness image {im.get('name')!r} "
                         f"(factors {pbr.get('roughnessFactor', 1.0)}/{pbr.get('metallicFactor', 1.0)} kept)")
            occ = mat.get("occlusionTexture")
            if occ is not None and doc["textures"][occ["index"]]["source"] == doc["textures"][ti]["source"]:
                del mat["occlusionTexture"]
                notes.append("occlusion: dropped (it pointed at the replaced roughness image)")
        else:
            doc["images"].append({"name": OUR_ROUGH, "mimeType": "image/png"})
            doc["textures"].append({"source": len(doc["images"]) - 1, "sampler": base_sampler})
            pbr["metallicRoughnessTexture"] = {"index": len(doc["textures"]) - 1}
            pbr["roughnessFactor"], pbr["metallicFactor"] = 1.0, 1.0  # map holds absolutes (B=0 metal)
            repl[len(doc["images"]) - 1] = png_bytes(Image.fromarray(np.stack([np.full_like(r, 255), r, np.zeros_like(r)], -1)))
            notes.append(f"roughness: appended {OUR_ROUGH} with base-colour sampler {base_sampler}")

    # KHR/extras on the skin material stay; report any block that names the replaced maps.
    touched = set(repl)
    blob = json.dumps({"extensions": mat.get("extensions"), "extras": mat.get("extras")})
    for i in sorted(touched):
        nm = doc["images"][i].get("name")
        if nm and nm in blob:
            notes.append(f"material-fx: KHR/extras block names replaced image {nm!r}; left as-is")

    bv_of = {i: doc["images"][i].get("bufferView") for i in range(len(doc["images"]))}
    assert len(set(bv_of[i] for i in repl if bv_of[i] is not None)) == sum(1 for i in repl if bv_of[i] is not None), \
        "touched images share a bufferView"
    first_new_bv = new_bv = len(doc["bufferViews"])
    for i in repl:
        if bv_of[i] is None:
            doc["images"][i]["bufferView"] = new_bv
            doc["bufferViews"].append({"buffer": 0, "byteLength": 0})
            bv_of[i] = new_bv
            new_bv += 1
    seg: dict[int, bytes] = {}
    for j in range(len(doc["bufferViews"])):
        v = doc["bufferViews"][j]
        seg[j] = view_bytes(doc, bindata, j)  # an omitted byteOffset means 0
    old_seg = dict(seg)
    for i, b in repl.items():
        seg[bv_of[i]] = b
    old_count = len(doc["bufferViews"]) - (new_bv - first_new_bv)
    order = sorted(range(old_count), key=lambda j: doc["bufferViews"][j].get("byteOffset", 0))
    order += range(old_count, len(doc["bufferViews"]))
    new_bin = bytearray()
    for j in order:
        new_bin += b"\x00" * (-len(new_bin) % 4)
        doc["bufferViews"][j]["byteOffset"], doc["bufferViews"][j]["byteLength"] = len(new_bin), len(seg[j])
        new_bin += seg[j]
        assert doc["bufferViews"][j]["byteOffset"] % 4 == 0
    doc["buffers"][0]["byteLength"] = len(new_bin)
    write_glb(Path(a.out), doc, bytes(new_bin))

    doc2, bin2 = read_glb(Path(a.out))
    for i, b in old_img.items():
        if i not in repl:
            bv = doc2["images"][i].get("bufferView")
            assert bv is not None and view_bytes(doc2, bin2, bv) == b, f"image {i} changed"
    rewritten = {bv_of[i] for i in repl}
    for j, b in old_seg.items():
        if j not in rewritten:
            assert view_bytes(doc2, bin2, j) == b, f"bufferView {j} changed"
    for k, v in snap.items():
        assert json.dumps(doc2.get(k), sort_keys=True) == v, f"{k} changed"
    assert all(v.get("buffer") == 0 for v in doc2.get("bufferViews", [])), "bufferView without buffer 0"
    assert [(m.get("extensions"), m.get("extras")) for m in doc2["materials"]] == snap_fx, "material fx changed"
    print(f"WROTE {a.out} base={base} maps={','.join(maps)} size={size} "
          f"sha={hashlib.sha256(Path(a.out).read_bytes()).hexdigest()[:12]}")
    for n in notes:
        print(f"NOTE {n}")


if __name__ == "__main__":
    main()
