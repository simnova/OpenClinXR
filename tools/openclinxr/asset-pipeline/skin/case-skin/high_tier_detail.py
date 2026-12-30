#!/usr/bin/env python3
"""Turn a case-skin 4096 result into the source maps of a 4K skin pack ($0, no network).

  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/high_tier_detail.py \\
    --src <run/redit/NN-uv_pad> --glb <shipped actor GLB> --relief <face relief normal.png> \\
    [--body-relief <body relief normal.png> --face-mask <run/regions/face-mask.png>] --out <dir>

The case-skin base pictures are 2048 px, so a plain 4096 build is an enlargement. This step adds
detail that only a 4K map can hold, taken from the CC0 Vitruvian skin relief on the same UV layout:

  1. colour: everything the 2K map can hold comes from the skin embedded in --glb, so the two tiers
     show the same person in the same tone; only finer detail is taken from --src;
  2. colour: pores and creases of the relief darken slightly, ridges lighten slightly (--cavity);
  3. relief: the normal map is blended with the same relief (ops.normal_base), so colour and
     shading put each pore in the same place.

Writes albedo.png, normal.png, roughness.png and detail.json; pack them with build_high_tier.py.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import struct
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ops import normal_base as nb  # noqa: E402


STORE = "/Volumes/files/openclinxr-assets/store"


def person_file(path: Path) -> Path:
    """`path` when it is a GLB in the repository, the asset store, the recipe runs or a temporary folder."""
    found = path.resolve()
    roots = (Path(__file__).resolve().parents[5], os.environ.get("OPENCLINXR_ASSET_STORE", STORE),
             os.environ.get("OPENCLINXR_RECIPE_RUNS_DIR", STORE), tempfile.gettempdir())
    for root in roots:
        if found.suffix == ".glb" and found.is_relative_to(Path(root).resolve()):
            return found
    raise SystemExit(f"high_tier_detail: {found} is not a person's GLB in the repository, the asset store or a recipe run")


def glb_skin_bytes(path: Path) -> bytes:
    """The colour picture of the visible skin material embedded in a GLB, as stored."""
    data = person_file(path).read_bytes()
    json_len = struct.unpack("<I", data[12:16])[0]
    doc = json.loads(data[20:20 + json_len])
    binary = 20 + json_len + 8
    for material in doc["materials"]:
        name = material.get("name", "").lower()
        texture = material.get("pbrMetallicRoughness", {}).get("baseColorTexture")
        if "skin" not in name or "hidden" in name or texture is None:
            continue
        tex = doc["textures"][texture["index"]]
        source = tex.get("source", tex.get("extensions", {}).get("EXT_texture_webp", {}).get("source"))
        view = doc["bufferViews"][doc["images"][source]["bufferView"]]
        start = binary + view.get("byteOffset", 0)
        return data[start:start + view["byteLength"]]
    raise SystemExit(f"high_tier_detail: {path} has no visible skin material with a colour map")


def glb_skin_sha256(path: Path) -> str:
    return hashlib.sha256(glb_skin_bytes(path)).hexdigest()


def glb_skin_albedo(path: Path) -> np.ndarray:
    """That picture as float32 RGB 0..255."""
    with Image.open(io.BytesIO(glb_skin_bytes(path))) as im:
        return np.asarray(im.convert("RGB")).astype(np.float32)


def anchor_to_2k(fine: np.ndarray, anchor: np.ndarray) -> np.ndarray:
    """Colour of `anchor` at every scale it can hold, plus what `fine` has beyond that."""
    size = (fine.shape[1], fine.shape[0])
    small = (anchor.shape[1], anchor.shape[0])
    own_low = cv2.resize(cv2.resize(fine, small, interpolation=cv2.INTER_AREA), size,
                         interpolation=cv2.INTER_CUBIC)
    return cv2.resize(anchor, size, interpolation=cv2.INTER_CUBIC) + fine - own_low


def cavity(relief: np.ndarray, sigma: float) -> np.ndarray:
    """Signed fine height of a unit normal field: pores and creases < 0, ridges > 0, in [-1, 1].

    The height is integrated from the slopes in Fourier space, high-passed at `sigma` texels and
    divided by its local strength, so calm and busy areas get the same contrast. Texels where the
    relief is flat (outside the scan) or folded (lid and lip rims) return 0.
    """
    slope_x = -relief[..., 0] / np.maximum(relief[..., 2], 0.2)
    slope_y = relief[..., 1] / np.maximum(relief[..., 2], 0.2)
    h, w = slope_x.shape
    fx = 2 * np.pi * np.fft.rfftfreq(w)[None, :].astype(np.float32)
    fy = 2 * np.pi * np.fft.fftfreq(h)[:, None].astype(np.float32)
    power = fx**2 + fy**2
    power[0, 0] = 1.0
    keep = 1.0 - np.exp(-0.5 * power * sigma**2)
    spectrum = -1j * (fx * np.fft.rfft2(slope_x) + fy * np.fft.rfft2(slope_y)) * keep / power
    spectrum[0, 0] = 0.0
    height = np.fft.irfft2(spectrum, s=(h, w)).astype(np.float32)
    strength = np.sqrt(cv2.GaussianBlur(height**2, (0, 0), 4 * sigma))
    signed = np.clip(height / np.maximum(strength, 1e-3) / 2.0, -1.0, 1.0)
    fold = np.linalg.norm(cv2.GaussianBlur(relief[..., :2], (0, 0), 6.0), axis=-1)
    calm = np.clip((0.22 - fold) / 0.10, 0.0, 1.0)
    present = np.clip(strength / 4e-3, 0.0, 1.0)
    return signed * cv2.GaussianBlur((calm * present).astype(np.float32), (0, 0), 4.0)


def tint(albedo: np.ndarray, signed: np.ndarray, gain: float) -> np.ndarray:
    """Darken cavities and lighten ridges by up to `gain`; blood shows, so red moves the least."""
    channel = np.array([0.75, 1.0, 1.1], dtype=np.float32)
    return albedo * np.exp(gain * signed[..., None] * channel)


def relief_at(path: Path, size: int) -> np.ndarray:
    rgb = nb.read_normal01(path)
    if rgb.shape[:2] != (size, size):
        raise SystemExit(f"high_tier_detail: {path} is {rgb.shape[1]}x{rgb.shape[0]}, needs {size}x{size}")
    return nb.decode(rgb)


def beyond_2k(rgb: np.ndarray, mask: np.ndarray) -> float:
    """Spread of the part of a 4096 map that disappears when it is halved."""
    half = cv2.resize(rgb, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    back = cv2.resize(half, (rgb.shape[1], rgb.shape[0]), interpolation=cv2.INTER_CUBIC)
    return round(float((rgb - back)[mask].std()), 3)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", required=True, type=Path)
    ap.add_argument("--glb", required=True, type=Path)
    ap.add_argument("--relief", required=True, type=Path)
    ap.add_argument("--body-relief", type=Path)
    ap.add_argument("--face-mask", type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--mix", type=float, default=0.5, help="share of the relief in the normal map")
    ap.add_argument("--cavity", type=float, default=0.04, help="largest colour change of a pore")
    ap.add_argument("--cavity-sigma", type=float, default=2.5, help="largest pore, in texels")
    a = ap.parse_args()
    if a.body_relief and not a.face_mask:
        raise SystemExit("high_tier_detail: --body-relief needs --face-mask")

    fine = np.asarray(Image.open(a.src / "albedo.png").convert("RGB")).astype(np.float32)
    size = fine.shape[0]
    if size < 4096:
        raise SystemExit(f"high_tier_detail: {a.src} is {size} px, needs 4096")
    relief = relief_at(a.relief, size)
    face = np.ones((size, size), dtype=bool)
    if a.face_mask:
        mask = np.asarray(Image.open(a.face_mask).convert("L").resize((size, size), Image.NEAREST))
        face = mask > 127
    if a.body_relief:
        weight = cv2.GaussianBlur(face.astype(np.float32), (0, 0), 40.0)[..., None]
        relief = nb.unit_normals(weight * relief + (1 - weight) * relief_at(a.body_relief, size))

    anchor = glb_skin_albedo(a.glb)
    base = anchor_to_2k(fine, anchor)
    albedo = np.clip(tint(base, cavity(relief, a.cavity_sigma), a.cavity), 0, 255)
    normal = nb.encode(nb.blend_rnm(nb.decode(nb.read_normal01(a.src / "normal.png")), relief, a.mix))

    a.out.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.round(albedo).astype(np.uint8)).save(a.out / "albedo.png")
    Image.fromarray(np.round(normal * 255).astype(np.uint8)).save(a.out / "normal.png")
    Image.open(a.src / "roughness.png").convert("L").save(a.out / "roughness.png")
    again = cv2.resize(albedo, (anchor.shape[1], anchor.shape[0]), interpolation=cv2.INTER_AREA)
    report = {"beyond2k": {"before": beyond_2k(fine, face), "after": beyond_2k(albedo, face)},
              "toneShift": (again - anchor).mean((0, 1)).round(3).tolist(),
              "mix": a.mix, "cavity": a.cavity, "cavitySigma": a.cavity_sigma}
    (a.out / "detail.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
