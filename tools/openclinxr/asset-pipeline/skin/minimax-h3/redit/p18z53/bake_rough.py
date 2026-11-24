"""Item 18z53 probe: eye plan Step 2 base roughness baked into an eye-UV glTF metallicRoughness PNG,
attached to a scratch copy of a shipped GLB's eye material.

  python3 bake_rough.py <src.glb> <out.glb> [--coat]

Zones on the -r114 texture (eyes.VIT_CENTRES_PX, radius 113.8 px, pupil stamp 34 px):
d = distance / iris radius; d < 34/113.8 -> 1.0 (pupil), else smoothstep(0.98, 1.02) 0.45 -> 0.30.
G = roughness, B = metallic 0, R = 255 (unused). roughnessFactor -> 1.0 (glTF multiplies).
--coat adds KHR_materials_clearcoat with Step 2's tear film (factor 0.6, roughness 0.03)."""
import argparse
import hashlib
import io
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[6]
sys.path.insert(0, str(REPO / "tools/openclinxr/asset-pipeline/eyes"))
from apply_vitruvian_eye_texture import find_eye_image, read_glb, write_glb  # noqa: E402

CENTRES_PX = ((296.9, 723.9), (722.7, 302.5))
IRIS_PX = 0.39 * 0.285 * 1024
PUPIL_PX = 34.0
ROUGH_IRIS, ROUGH_SCLERA, ROUGH_PUPIL = 0.45, 0.30, 1.0
COAT, COAT_ROUGH = 0.6, 0.03


def rough_png(size: int = 1024) -> bytes:
    y, x = np.mgrid[0:size, 0:size] + 0.5
    d = np.min([np.hypot(x - cx, y - cy) for cx, cy in CENTRES_PX], axis=0) / IRIS_PX
    t = np.clip((d - 0.98) / 0.04, 0, 1)
    t = t * t * (3 - 2 * t)
    r = ROUGH_IRIS + (ROUGH_SCLERA - ROUGH_IRIS) * t
    r = np.where(d < PUPIL_PX / IRIS_PX, ROUGH_PUPIL, r)
    img = np.zeros((size, size, 3), np.uint8)
    img[..., 0] = 255
    img[..., 1] = np.round(r * 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(img, "RGB").save(buf, "PNG", optimize=True)
    return buf.getvalue()


def attach(doc: dict, bindata: bytes, png: bytes, coat: bool) -> bytes:
    img_idx, mat_name = find_eye_image(doc)
    mat = next(m for m in doc["materials"] if m["name"] == mat_name)
    base_tex = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    while len(bindata) % 4:
        bindata += b"\x00"
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(bindata), "byteLength": len(png)})
    bindata += png
    doc["buffers"][0]["byteLength"] = len(bindata)
    doc["images"].append({"name": "eye-roughness-step2", "mimeType": "image/png", "bufferView": len(doc["bufferViews"]) - 1})
    tex = {"source": len(doc["images"]) - 1}
    if "sampler" in doc["textures"][base_tex]:
        tex["sampler"] = doc["textures"][base_tex]["sampler"]
    doc["textures"].append(tex)
    pbr = mat["pbrMetallicRoughness"]
    pbr["metallicRoughnessTexture"] = {"index": len(doc["textures"]) - 1}
    pbr["roughnessFactor"] = 1.0
    pbr["metallicFactor"] = 0
    if coat:
        mat.setdefault("extensions", {})["KHR_materials_clearcoat"] = {"clearcoatFactor": COAT, "clearcoatRoughnessFactor": COAT_ROUGH}
        used = doc.setdefault("extensionsUsed", [])
        if "KHR_materials_clearcoat" not in used:
            used.append("KHR_materials_clearcoat")
    return bindata


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--coat", action="store_true")
    a = ap.parse_args()
    png = rough_png()
    (HERE / "eye-roughness-step2.png").write_bytes(png)
    doc, bindata = read_glb(Path(a.src))
    n_img = len(doc["images"])
    bindata = attach(doc, bindata, png, a.coat)
    write_glb(Path(a.out), doc, bindata)
    d0, b0 = read_glb(Path(a.src))
    d1, b1 = read_glb(Path(a.out))

    def seg(d, b, i):
        v = d["bufferViews"][d["images"][i]["bufferView"]]
        return bytes(b[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]])
    moved = [i for i in range(n_img) if seg(d0, b0, i) != seg(d1, b1, i)]
    assert not moved, f"existing images moved: {moved}"
    print(f"rough png {len(png)} B sha {hashlib.sha256(png).hexdigest()[:12]}; images {n_img} -> {len(d1['images'])}; "
          f"coat {a.coat}; out {a.out} {Path(a.out).stat().st_size} B")


if __name__ == "__main__":
    main()
