#!/usr/bin/env python3
"""Build one actor's progressive 4K skin pack for OpenCloudXR / desktop ($0, CC0).

  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/build_high_tier.py \\
    --src <4K skin dir> --out <.../skin-high/<stem>> --stem <actor GLB stem> [--size 4096] [...]

Reads albedo.png (RGB), normal.png (RGB) and roughness.png (grayscale) from --src
(resizing with LANCZOS only when a map is not already --size square), applies the
tuned matte roughness finish so dry skin does not read oily/plastic in Three.js,
renormalises the normal map to unit length (the stable fixed-point approach of
embed_skin_glb.renorm_stable), and writes albedo.webp (or albedo.png), lossless
normal.png / roughness.png, plus manifest.json (schema openclinxr.skin-high.v1)
with SHA-256 + byte sizes for the runtime loader. Prints a JSON summary.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def png_bytes(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def renorm_stable(im: Image.Image) -> bytes:
    """Unit-length normal map bytes, a fixed point of this op (embed_skin_glb shape)."""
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


def matte_roughness(arr_u8: np.ndarray, matte: float, min_roughness: float,
                    max_roughness: float) -> np.ndarray:
    """Tuned matte finish on a uint8 grayscale roughness map -> uint8 grayscale."""
    rough = np.asarray(arr_u8).astype(np.float64) / 255.0
    dry = np.clip((rough - 0.28) / 0.10, 0.0, 1.0)
    rough_out = np.clip(np.maximum(rough + matte * dry, min_roughness), 0.0, max_roughness)
    return np.round(rough_out * 255.0).astype(np.uint8)


def load_resized(path: Path, mode: str, size: int) -> Image.Image:
    with Image.open(path) as im:
        im = im.convert(mode)
        if im.size != (size, size):
            im = im.resize((size, size), Image.LANCZOS)
        return im.copy()


def update_index(path: Path, stem: str) -> list[str]:
    """Add `stem` to a skin-high index.json, sorted and deduplicated.

    Preserves the existing shape: a JSON list stays a list, a JSON object keeps its
    keys with its "stems" list updated; a missing/invalid file becomes {"stems": [...]}.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = None
    if path.is_file():
        text = path.read_text(encoding="utf-8").strip()
        if text:
            try:
                doc = json.loads(text)
            except json.JSONDecodeError:
                doc = None
    if isinstance(doc, list):
        stems = sorted({str(s) for s in doc} | {stem})
        path.write_text(json.dumps(stems, indent=2) + "\n", encoding="utf-8")
        return stems
    if isinstance(doc, dict):
        existing = doc.get("stems")
        stems = sorted({str(s) for s in existing} | {stem}) if isinstance(existing, list) else [stem]
        doc = dict(doc)
        doc["stems"] = stems
        path.write_text(json.dumps(doc, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        return stems
    stems = [stem]
    path.write_text(json.dumps({"stems": stems}, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return stems


def file_info(path: Path) -> dict:
    return {"sha256": sha256_file(path), "bytes": int(path.stat().st_size)}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--src", required=True,
                    help="directory with albedo.png, normal.png, roughness.png")
    ap.add_argument("--out", required=True, help="output directory for the actor's skin-high pack")
    ap.add_argument("--stem", required=True, help="actor GLB stem, e.g. mpfb-peds-nurse-kevin")
    ap.add_argument("--size", type=int, default=4096)
    ap.add_argument("--matte", type=float, default=0.18, help="matte finish lift for dry skin")
    ap.add_argument("--min-roughness", type=float, default=0.44,
                    help="roughness floor to prevent oily/plastic highlights in Three.js")
    ap.add_argument("--max-roughness", type=float, default=0.92)
    ap.add_argument("--normal-scale", type=float, default=1.0)
    ap.add_argument("--env-map-intensity", type=float, default=0.85)
    ap.add_argument("--albedo-format", choices=("webp", "png"), default="webp")
    ap.add_argument("--webp-quality", type=int, default=95)
    ap.add_argument("--source-label", default=None, help="optional provenance note")
    ap.add_argument("--licence", default="CC0-1.0",
                    help="provenance.licence written to manifest.json (default CC0-1.0). "
                         "Use the recorded label when the maps were edited with an AI image model.")
    ap.add_argument("--update-index", default=None,
                    help="optional path to skin-high/index.json to add stem sorted & deduplicated")
    a = ap.parse_args()

    src, out = Path(a.src), Path(a.out)
    if a.size <= 0:
        raise SystemExit(f"build_high_tier: --size {a.size} must be positive")
    albedo_src, normal_src, rough_src = src / "albedo.png", src / "normal.png", src / "roughness.png"
    for p in (albedo_src, normal_src, rough_src):
        if not p.is_file():
            raise SystemExit(f"build_high_tier: required input {p} not found")
    out.mkdir(parents=True, exist_ok=True)

    albedo = load_resized(albedo_src, "RGB", a.size)
    normal = load_resized(normal_src, "RGB", a.size)
    rough_arr = np.asarray(load_resized(rough_src, "L", a.size))

    rough_out = out / "roughness.png"
    Image.fromarray(matte_roughness(rough_arr, a.matte, a.min_roughness, a.max_roughness),
                    mode="L").save(rough_out, format="PNG")

    normal_out = out / "normal.png"
    normal_out.write_bytes(renorm_stable(normal))

    if a.albedo_format == "webp":
        albedo_name = "albedo.webp"
        albedo.save(out / albedo_name, format="WEBP", quality=a.webp_quality, method=4)
    else:
        albedo_name = "albedo.png"
        albedo.save(out / albedo_name, format="PNG")
    albedo_out = out / albedo_name

    manifest = {
        "schema": "openclinxr.skin-high.v1",
        "stem": a.stem,
        "resolution": int(a.size),
        "textures": {
            "albedo": albedo_name,
            "normal": "normal.png",
            "roughness": "roughness.png",
        },
        "materialTuning": {
            "roughness": 1.0,
            "normalScale": float(a.normal_scale),
            "envMapIntensity": float(a.env_map_intensity),
        },
        "provenance": {
            "licence": a.licence,
            "matte": float(a.matte),
            "minRoughness": float(a.min_roughness),
            "maxRoughness": float(a.max_roughness),
            "sourceLabel": a.source_label,
            "files": {
                "albedo": file_info(albedo_out),
                "normal": file_info(normal_out),
                "roughness": file_info(rough_out),
            },
        },
    }
    manifest_path = out / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n",
                             encoding="utf-8")

    if a.update_index:
        update_index(Path(a.update_index), a.stem)

    summary = {**manifest, "out": str(out), "manifest": str(manifest_path)}
    print(json.dumps(summary, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
