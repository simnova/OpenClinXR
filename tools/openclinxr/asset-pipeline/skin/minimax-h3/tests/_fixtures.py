"""Small synthetic inputs so the suite runs in seconds without Blender or network."""
from __future__ import annotations

import base64
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

TOOL = Path(__file__).resolve().parents[1]
if str(TOOL) not in sys.path:
    sys.path.insert(0, str(TOOL))

from lib import skinlib as L  # noqa: E402


def skin_texture(w: int, h: int, seed: int = 0) -> np.ndarray:
    """Skin-like sRGB texture: tone, mid-scale blotches, pores, and two dark features."""
    rng = np.random.default_rng(seed)
    base = np.array([0.80, 0.62, 0.52], np.float32)
    blot = L.gauss(rng.standard_normal((h, w)).astype(np.float32), 6.0)
    blot /= blot.std()
    pores = L.gauss(rng.standard_normal((h, w)).astype(np.float32), 0.8)
    pores *= 0.04 / pores.std()
    img = base[None, None, :] * (1.0 + blot[..., None] * 0.08 + pores[..., None])
    import cv2
    for cx, cy in ((w // 3, h // 3), (2 * w // 3, 2 * h // 3)):
        cv2.ellipse(img, (cx, cy), (w // 12, h // 24), 0, 0, 360, (0.45, 0.30, 0.28), -1, cv2.LINE_AA)
    return np.clip(img, 0, 1)


def png_bytes(arr: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(np.clip(np.round(arr * 255), 0, 255).astype(np.uint8)).save(buf, format="PNG")
    return buf.getvalue()


def ok_response(images: list[bytes], cost: float = 0.01):
    from provider import openrouter_images as OR
    body = {"created": 0, "data": [{"b64_json": base64.b64encode(b).decode(), "media_type": "image/png"} for b in images],
            "usage": {"cost": cost}}
    return OR.Response(200, json.dumps(body).encode())


def refusal_response():
    from provider import openrouter_images as OR
    body = {"error": {"code": 422, "message": "Input image flagged by content moderation (1026)"}}
    return OR.Response(422, json.dumps(body).encode())


def synthetic_run(root: Path, size: int = 256) -> Path:
    """A run directory with a 256 atlas, one unit, base atlas, masks and plan."""
    run = root / "run1"
    (run / "base").mkdir(parents=True)
    (run / "regions").mkdir(parents=True)
    atlas = skin_texture(size, size, seed=1)
    L.write_png(run / "base" / "base-atlas.png", atlas)
    body = np.zeros((size, size), np.float32)
    body[16:240, 16:240] = 1.0
    L.write_png(run / "regions" / "body-mask.png", body)
    # One quad over the whole UV square, 1 x 1 mesh units: every texel is 1/size long.
    np.savez(run / "base" / "mesh.npz",
             vertices=np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], np.float64),
             poly_start=np.array([0]), poly_count=np.array([4]), loop_vert=np.arange(4),
             loop_uv=np.array([[0, 0], [1, 0], [1, 1], [0, 1]], np.float64))
    L.write_png(run / "regions" / "lips.png", np.zeros((size, size), np.float32))
    L.write_png(run / "regions" / "zones.png", np.zeros((size, size), np.float32))
    m = np.zeros((size, size), np.float32)
    m[64:192, 64:192] = 1.0
    L.write_png(run / "regions" / "face-mask.png", L.feather(m, 8))
    box = [48, 48, 208, 208]
    crop = atlas[48:208, 48:208]
    L.write_png(run / "regions" / "face-crop.png", crop)
    L.write_png(run / "regions" / "face-guide.png", np.zeros((160, 160, 3), np.float32))
    L.write_json(run / "regions" / "regions.json", {"regions": [
        {"id": "face", "region": "face", "bbox": box, "cropSize": [160, 160], "aspect": 1.0,
         "texelsPerOutputPx": 1.0}]})
    L.write_json(run / "plan.json", {"actorId": "synthetic_adult", "sex": "female", "n": 2,
                                     "resolution": "2K", "maxUsd": 1.0,
                                     "phenotype": {"age": 40, "skin_tone": "warm_light"}})
    return run
