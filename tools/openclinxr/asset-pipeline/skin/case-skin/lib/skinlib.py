"""Shared pixel helpers for the minimax_skin station (no Blender, no network).

Every function is deterministic: same inputs, same bytes. Library pins match CI
nightly: numpy 2.5.1, pillow 12.3.0, opencv-python-headless 5.0.0.93,
scikit-image 0.26.0.
"""
from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Iterable, Sequence
from pathlib import Path

import cv2
import numpy as np
import numpy.typing as npt
from PIL import Image
from skimage.color import rgb2lab

from lib.paths import DATA, repo_root
from lib.paths import STATION as TOOL_DIR

__all__ = ["DATA", "TOOL_DIR", "repo_root"]  # re-exported for callers of L.DATA / L.repo_root()

ATLAS = 4096


def sha256_file(path: str | os.PathLike) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_rgb(path: str | os.PathLike) -> np.ndarray:
    """sRGB image as float64 in 0..1, HxWx3."""
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"), dtype=np.float32) / np.float32(255.0)


def read_gray(path: str | os.PathLike) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("L"), dtype=np.float32) / np.float32(255.0)


def write_png(path: str | os.PathLike, arr: np.ndarray) -> str:
    """Write 0..1 float (or uint8) array as 8-bit PNG with pinned encoder settings."""
    if arr.dtype != np.uint8:
        arr = np.clip(np.round(arr * 255.0), 0, 255).astype(np.uint8)
    mode = "L" if arr.ndim == 2 else "RGB"
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(arr, mode=mode).save(path, format="PNG", compress_level=6, optimize=False)
    return sha256_file(path)


def write_json(path: str | os.PathLike, obj: object) -> str:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    data = (json.dumps(obj, indent=2, sort_keys=True) + "\n").encode()
    Path(path).write_bytes(data)
    return sha256_bytes(data)


_M = np.array([[0.412453, 0.357580, 0.180423],
               [0.212671, 0.715160, 0.072169],
               [0.019334, 0.119193, 0.950227]], dtype=np.float32)  # skimage's sRGB->XYZ
_WHITE = np.array([0.95047, 1.0, 1.08883], dtype=np.float32)  # D65, 2 degree
_MI = np.linalg.inv(_M.astype(np.float64)).astype(np.float32)


def to_lab(rgb: np.ndarray) -> np.ndarray:
    """sRGB 0..1 -> CIELAB D65, float32, same formulas as skimage.color.rgb2lab."""
    c = np.clip(np.asarray(rgb, dtype=np.float32), 0.0, 1.0)
    lin = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92).astype(np.float32)
    xyz = (lin @ _M.T) / _WHITE
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16.0 / 116.0).astype(np.float32)
    lab = np.empty_like(f)
    lab[..., 0] = 116.0 * f[..., 1] - 16.0
    lab[..., 1] = 500.0 * (f[..., 0] - f[..., 1])
    lab[..., 2] = 200.0 * (f[..., 1] - f[..., 2])
    return lab


def to_rgb(lab: np.ndarray) -> np.ndarray:
    lab = np.asarray(lab, dtype=np.float32)
    fy = (lab[..., 0] + 16.0) / 116.0
    f = np.stack([fy + lab[..., 1] / 500.0, fy, fy - lab[..., 2] / 200.0], axis=-1)
    xyz = np.where(f > 0.2068966, f ** 3, (f - 16.0 / 116.0) / 7.787).astype(np.float32) * _WHITE
    lin = np.clip(xyz @ _MI.T, 0.0, None)
    c = np.where(lin > 0.0031308, 1.055 * lin ** (1 / 2.4) - 0.055, 12.92 * lin)
    return np.clip(c, 0.0, 1.0).astype(np.float32)


def token_lab(rgb_token: Sequence[float]) -> np.ndarray:
    """Tone token (encoded sRGB triple, reference_constants.json) to CIELAB D65."""
    return rgb2lab(np.array([[rgb_token]], dtype=np.float64))[0, 0]


def gauss(img: np.ndarray, sigma: float) -> np.ndarray:
    img = np.asarray(img, dtype=np.float32)
    if sigma <= 0:
        return img.copy()
    return cv2.GaussianBlur(img, (0, 0), sigmaX=float(sigma), sigmaY=float(sigma),
                            borderType=cv2.BORDER_REFLECT)


def detail_band(img: np.ndarray, sigma: float) -> np.ndarray:
    return img - gauss(img, sigma)


def mid_band(img: np.ndarray, s_lo: float, s_hi: float) -> np.ndarray:
    return gauss(img, s_lo) - gauss(img, s_hi)


def resize(img: np.ndarray, size_wh: tuple[int, int], interp: int = cv2.INTER_LANCZOS4) -> np.ndarray:
    w, h = int(size_wh[0]), int(size_wh[1])
    return cv2.resize(np.asarray(img, dtype=np.float32), (w, h), interpolation=interp)


def pearson(a: np.ndarray, b: np.ndarray, mask: np.ndarray) -> float:
    m = mask > 0.5
    if m.sum() < 16:
        return 0.0
    x = a[m] - a[m].mean()
    y = b[m] - b[m].mean()
    den = float(np.sqrt((x * x).sum() * (y * y).sum()))
    return 0.0 if den == 0 else float((x * y).sum() / den)


# --- mesh rasterisation into UV space ------------------------------------------------

def load_mesh(path: str | os.PathLike) -> dict:
    with np.load(path, allow_pickle=False) as z:
        return {k: z[k] for k in z.files}


def face_uv_polys(mesh: dict, size: int = ATLAS) -> list[np.ndarray]:
    """Per-polygon UV loops in pixel coords (row 0 = v=1)."""
    uv = mesh["loop_uv"]
    start = mesh["poly_start"]
    count = mesh["poly_count"]
    polys = []
    for s, c in zip(start.tolist(), count.tolist(), strict=True):
        p = uv[s:s + c]
        px = np.stack([p[:, 0] * size, (1.0 - p[:, 1]) * size], axis=1)
        polys.append(px)
    return polys


def raster_faces(polys: list[np.ndarray], faces: Iterable[int], size: int = ATLAS, values: npt.ArrayLike | None = None) -> np.ndarray:
    """Fill the listed polygons. values: None -> 1.0 mask; else per-face vectors (len(faces) x C)."""
    if values is None:
        out = np.zeros((size, size), np.uint8)
        for f in faces:
            cv2.fillPoly(out, [np.round(polys[f] * 4).astype(np.int32)], 255, lineType=cv2.LINE_8, shift=2)
        return out.astype(np.float64) / 255.0
    values = np.asarray(values, dtype=np.float32)
    ch = values.shape[1]
    out = np.zeros((size, size, ch), np.float32)
    for f, v in zip(faces, values, strict=True):
        cv2.fillPoly(out, [np.round(polys[f] * 4).astype(np.int32)], v.tolist(), lineType=cv2.LINE_8, shift=2)
    return out.astype(np.float64)


def feather(mask: np.ndarray, texels: float) -> np.ndarray:
    """1 inside, linear ramp to 0 over `texels` outside."""
    inside = (mask > 0.5).astype(np.uint8)
    dist = cv2.distanceTransform(1 - inside, cv2.DIST_L2, 5)
    return np.clip(1.0 - dist / float(texels), 0.0, 1.0)


def erode(mask: np.ndarray, texels: int) -> np.ndarray:
    inside = (mask > 0.5).astype(np.uint8)
    dist = cv2.distanceTransform(inside, cv2.DIST_L2, 5)
    return (dist > texels).astype(np.float64)


def dilate(mask: np.ndarray, texels: int) -> np.ndarray:
    inside = (mask > 0.5).astype(np.uint8)
    dist = cv2.distanceTransform(1 - inside, cv2.DIST_L2, 5)
    return (dist <= texels).astype(np.float64)


def emit(obj: object) -> None:
    """Every stage script ends by printing one JSON line."""
    print(json.dumps(obj, sort_keys=True))
