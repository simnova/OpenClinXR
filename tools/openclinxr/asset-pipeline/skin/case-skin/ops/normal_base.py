"""Blend a base tangent-space normal map into the skin normal map ($0, CC0).

  python3 -m ops.normal_base --src <skin dir> --dst <skin dir> --base <normal.png> [--mix 0.55]
      [--level <0..1>] [--level-sigma <texels>] [--level-max <rms>] [--bits16]

Blends the CC0 Vitruvian base relief (--base, any tangent-space normal PNG; resized to the
detail map with LANCZOS when its size differs) into src/normal.png by Reoriented Normal
Mapping (Mikkelsen): with unit base b and unit detail d,

  t = b + [0, 0, 1];  u = unit(d) * [-1, -1, 1]
  r = unit(t * dot(t, u) / max(t.z, 1e-6) - u)

and the result is unit((1 - mix) * d + mix * r), written back to dst/normal.png (8-bit by
default, 16-bit with --bits16). An identity (flat) base returns the detail unchanged at any
mix. --level (strength 0..1, default 0 = off) RMS-levels the blended xy detail: the
high-frequency part above a gauss(--level-sigma) lowband is scaled down when its RMS
exceeds --level-max, then z is rebuilt and the map renormalised. Reads/writes go through
lib.skinlib (L) like the other ops; --run is accepted for redit_chain compatibility and
ignored (this op needs no mesh). --src may also be a single normal.png file, with --dst
the output file or dir (default: in place). 100% CC0 / $0: no network, no paid calls.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L


def unit_normals(n: np.ndarray) -> np.ndarray:
    """Normalise tangent-space vectors (..., 3) to unit length; zero vectors become flat."""
    n = np.asarray(n, dtype=np.float32).copy()
    norm = np.linalg.norm(n, axis=-1, keepdims=True)
    flat = norm[..., 0] < 1e-9
    n = n / np.maximum(norm, 1e-9)
    if flat.any():
        n[flat] = (0.0, 0.0, 1.0)
    return n


def decode(rgb01: np.ndarray) -> np.ndarray:
    """0..1 RGB normal map -> unit tangent-space vectors."""
    return unit_normals(np.asarray(rgb01, dtype=np.float32) * 2.0 - 1.0)


def encode(vec: np.ndarray) -> np.ndarray:
    """Unit tangent-space vectors -> 0..1 RGB float."""
    return np.clip((unit_normals(vec) + 1.0) / 2.0, 0.0, 1.0)


def rnm(base_u: np.ndarray, detail_u: np.ndarray) -> np.ndarray:
    """Reoriented Normal Mapping of unit detail `detail_u` onto unit base `base_u`."""
    b = unit_normals(base_u)
    d = unit_normals(detail_u)
    t = b + np.array([0.0, 0.0, 1.0], dtype=np.float32)
    u = d * np.array([-1.0, -1.0, 1.0], dtype=np.float32)
    dot = np.sum(t * u, axis=-1, keepdims=True)
    r = t * dot / np.maximum(t[..., 2:3], 1e-6) - u
    return unit_normals(r)


def blend_rnm(detail_u: np.ndarray, base_u: np.ndarray, mix: float) -> np.ndarray:
    """Unit detail blended toward its RNM reorientation onto the base by `mix` in [0, 1]."""
    mix = float(np.clip(mix, 0.0, 1.0))
    d = unit_normals(detail_u)
    if mix <= 0.0:
        return d
    r = rnm(base_u, d)
    if mix >= 1.0:
        return r
    return unit_normals((1.0 - mix) * d + mix * r)


def level_rms(vec: np.ndarray, strength: float, sigma: float, max_rms: float) -> np.ndarray:
    """RMS-level the xy high-frequency detail of unit vectors; z rebuilt, renormalised.

    strength in [0, 1] blends back toward the unleveled map (0 = unchanged). The detail
    above gauss(sigma) is scaled by max_rms / RMS when its RMS exceeds max_rms.
    """
    strength = float(np.clip(strength, 0.0, 1.0))
    if strength <= 0.0:
        return unit_normals(vec)
    out = unit_normals(vec).copy()
    xy = out[..., :2]
    low = L.gauss(xy, float(sigma))
    high = xy - low
    rms = float(np.sqrt(np.mean(high.astype(np.float64) ** 2))) if high.size else 0.0
    if rms > float(max_rms) > 0.0:
        leveled = low + high * (float(max_rms) / rms)
        xy = (1.0 - strength) * xy + strength * leveled
        out[..., :2] = xy
        out[..., 2] = np.sqrt(np.clip(1.0 - xy[..., 0] ** 2 - xy[..., 1] ** 2, 0.0, 1.0))
    return unit_normals(out)


def blend_maps(detail01: np.ndarray, base01: np.ndarray, mix: float = 0.55,
               level: float = 0.0, level_sigma: float = 8.0, level_max: float = 0.05) -> np.ndarray:
    """0..1 normal RGB maps -> blended 0..1 normal RGB (base resized to detail if needed)."""
    detail01 = np.asarray(detail01, dtype=np.float32)
    base01 = np.asarray(base01, dtype=np.float32)
    if base01.shape[:2] != detail01.shape[:2]:
        h, w = detail01.shape[:2]
        base01 = L.resize(base01, (w, h))
    vec = blend_rnm(decode(detail01), decode(base01), mix)
    vec = level_rms(vec, level, level_sigma, level_max)
    return encode(vec)


def read_normal01(path: Path) -> np.ndarray:
    """Read an 8-bit (via L) or 16-bit (via cv2, BGR->RGB) normal PNG as 0..1 float RGB."""
    arr = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    if arr is not None and arr.dtype == np.uint16:
        out = arr.astype(np.float32) / np.float32(65535.0)
        if out.ndim == 2:
            out = np.stack([out] * 3, axis=-1)
        if out.shape[-1] == 4:
            out = out[..., :3]
        return out[..., ::-1].copy()
    return L.read_rgb(path)


def write_normal(path: Path, rgb01: np.ndarray, bits16: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if bits16:
        bgr16 = np.round(np.clip(rgb01, 0, 1)[..., ::-1] * 65535.0).astype(np.uint16)
        if not cv2.imwrite(str(path), bgr16):
            raise SystemExit(f"normal_base: failed to write {path}")
    else:
        L.write_png(path, np.clip(rgb01, 0, 1))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", default=None, help="accepted for redit_chain compatibility (unused)")
    ap.add_argument("--src", required=True, help="skin dir containing normal.png, or a normal.png file")
    ap.add_argument("--dst", "--out", dest="dst", default=None,
                    help="output skin dir (or normal.png file); default: in place")
    ap.add_argument("--base", required=True, help="base tangent-space normal PNG (CC0 Vitruvian relief)")
    ap.add_argument("--mix", type=float, default=0.55)
    ap.add_argument("--level", type=float, default=0.0, help="RMS leveling strength 0..1 (0 = off)")
    ap.add_argument("--level-sigma", type=float, default=8.0, help="RMS leveling lowband sigma (texels)")
    ap.add_argument("--level-max", type=float, default=0.05, help="RMS leveling cap on xy detail")
    ap.add_argument("--bits16", action="store_true", help="write a 16-bit normal.png")
    a = ap.parse_args()
    if not 0.0 <= a.mix <= 1.0:
        raise SystemExit(f"normal_base: --mix {a.mix} outside [0, 1]")
    src, base = Path(a.src), Path(a.base)
    if not base.is_file():
        raise SystemExit(f"normal_base: --base {base} is not a file")
    detail01 = base01 = None
    if src.is_dir():
        src_normal = src / "normal.png"
        if not src_normal.is_file():
            raise SystemExit(f"normal_base: {src_normal} not found")
        dst_dir = Path(a.dst) if a.dst else src
        if dst_dir.resolve() != src.resolve():
            dst_dir.mkdir(parents=True, exist_ok=True)
            for p in src.iterdir():
                if p.is_file() and p.name != "normal.png":
                    shutil.copy2(p, dst_dir / p.name)
        detail01, dst_normal = read_normal01(src_normal), dst_dir / "normal.png"
    elif src.is_file():
        if a.dst and (Path(a.dst).is_dir() or Path(a.dst).suffix.lower() != ".png"):
            dst_normal = Path(a.dst) / "normal.png"
        elif a.dst:
            dst_normal = Path(a.dst)
        else:
            dst_normal = src
        detail01 = read_normal01(src)
    else:
        raise SystemExit(f"normal_base: --src {src} is neither a dir nor a file")
    base01 = read_normal01(base)
    out = blend_maps(detail01, base01, mix=a.mix, level=a.level,
                     level_sigma=a.level_sigma, level_max=a.level_max)
    write_normal(dst_normal, out, a.bits16)
    L.emit({"mix": a.mix, "base": str(base), "level": a.level,
            "levelSigma": a.level_sigma, "levelMax": a.level_max,
            "bits16": a.bits16, "dst": str(dst_normal),
            "texels": int(out.shape[0] * out.shape[1])})


if __name__ == "__main__":
    main()
