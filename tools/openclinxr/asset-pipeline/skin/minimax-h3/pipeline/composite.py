"""Composite the picked candidates onto the tone-shifted CC0 base; derive normal and
roughness; write the .mhmat (design steps 6-7).

Run:  composite.py --run <run> --route A|B|control

Low band (sigma >= 12 texels) and tone come from base/base-atlas.png. A route adds each
picked candidate's detail band in place of the base's, inside the feathered unit mask,
warped by the warp recorded in gates.json. A unit with no pick keeps CC0 pixels.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from pipeline import write_mhmat

DETAIL_SIGMA = 12.0
# Height comes from albedo L detail; slope is taken per unit of mesh surface, so a coarse UV
# island (forearm, 2.4x the face's texel size) gets gentler slopes than a dense one for the
# same per-texel change. p99 world slope over the base's body is pinned to this tilt.
NORMAL_TILT_P99 = math.tan(math.radians(6.0))
HEIGHT_PRESMOOTH = 1.0   # texels; the base is a 2x Lanczos upsample, its 1-texel band is ringing
EDGE_FEATHER = 6.0       # texels inside an island edge over which the tilt ramps to zero
LIP_ROUGHNESS = 0.45
ZONE_DILATE = 24         # texels, as gates.ZONE_DILATE
ZONE_FEATHER = 6.0


def _lab_detail(lab: np.ndarray, sigma: float) -> np.ndarray:
    low = L.gauss(lab, sigma)
    assert low.shape == lab.shape, (low.shape, lab.shape)
    return lab - low


def apply_unit(atlas_lab: np.ndarray, base_lab: np.ndarray, run: Path, row: dict, cand_png: Path,
               warp: list[list[float]]) -> None:
    x0, y0, x1, y1 = row["bbox"]
    size = tuple(row["cropSize"])
    cand = np.clip(L.resize(L.read_rgb(cand_png), size), 0, 1)
    cand = cv2.warpAffine(cand.astype(np.float32), np.asarray(warp, np.float32), size,
                          flags=cv2.INTER_LANCZOS4 + cv2.WARP_INVERSE_MAP,
                          borderMode=cv2.BORDER_REFLECT).astype(np.float64)
    cand = np.clip(L.resize(np.clip(cand, 0, 1), (x1 - x0, y1 - y0)), 0, 1)
    mask = L.read_gray(run / "regions" / f"{row['id']}-mask.png")[y0:y1, x0:x1]
    if row["region"] == "face":
        # Round 3 change 6: the base keeps the eyelid and lip zones (invention does not see them).
        z = L.read_gray(run / "regions" / "zones.png")[y0:y1, x0:x1] > 0.5
        keep = L.feather(L.dilate(z.astype(np.float64), ZONE_DILATE), ZONE_FEATHER)
        mask = mask * (1.0 - keep)
    d_cand = _lab_detail(L.to_lab(cand), DETAIL_SIGMA)
    d_base = _lab_detail(base_lab[y0:y1, x0:x1], DETAIL_SIGMA)
    atlas_lab[y0:y1, x0:x1] += mask[..., None] * (d_cand - d_base)


def texel_size(mesh: dict, size: int = L.ATLAS) -> np.ndarray:
    """Mesh-surface length of one atlas texel, per polygon, rasterised over the atlas (0 off-mesh)."""
    polys = L.face_uv_polys(mesh, size)
    v, lv = mesh["vertices"], mesh["loop_vert"]
    sizes = np.zeros(len(polys))
    for i, (st, ct) in enumerate(zip(mesh["poly_start"].tolist(), mesh["poly_count"].tolist(), strict=True)):
        p = v[lv[st:st + ct]]
        a3 = 0.5 * np.linalg.norm(sum(np.cross(p[k] - p[0], p[k + 1] - p[0]) for k in range(1, ct - 1)))
        x, y = polys[i][:, 0], polys[i][:, 1]
        a2 = 0.5 * abs(float(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))))
        sizes[i] = math.sqrt(a3 / a2) if a2 > 1e-9 else 0.0
    return L.raster_faces(polys, range(len(polys)), size, values=sizes[:, None])[..., 0]


def _slope(albedo: np.ndarray, tex: np.ndarray, body: np.ndarray):
    """d(height)/d(surface) along atlas x and rows, height = L detail / 100."""
    h = L.gauss(_lab_detail(L.to_lab(albedo)[..., 0], DETAIL_SIGMA) / 100.0, HEIGHT_PRESMOOTH)
    dh_drow, dh_dx = np.gradient(h)
    inside = (body > 0.5) & (tex > 0)
    safe = np.where(inside, tex, 1.0)
    return np.where(inside, dh_dx / safe, 0.0), np.where(inside, dh_drow / safe, 0.0)


def edge_weight(body: np.ndarray) -> np.ndarray:
    inside = (body > 0.5).astype(np.uint8)
    dist = cv2.distanceTransform(inside, cv2.DIST_L2, 5)
    return np.clip(dist / EDGE_FEATHER, 0.0, 1.0)


def normal_scale(base_rgb: np.ndarray, body: np.ndarray, tex: np.ndarray) -> float:
    """One strength for every column, fixed by the CC0 base so routes are comparable."""
    sx, sy = _slope(base_rgb, tex, body)
    core = L.erode(body, int(EDGE_FEATHER)) > 0.5
    p99 = float(np.percentile(np.hypot(sx, sy)[core], 99))
    return NORMAL_TILT_P99 / p99 if p99 > 0 else 0.0


def derive_maps(albedo: np.ndarray, body: np.ndarray, lips: np.ndarray, s: float, tex: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    sx, sy = _slope(albedo, tex, body)
    w = s * edge_weight(body)
    # OpenGL +Y: green points to +v, and image rows grow toward -v.
    n = np.stack([-w * sx, w * sy, np.ones_like(sx)], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    normal = (n + 1.0) / 2.0
    d = _lab_detail(L.to_lab(albedo)[..., 0], DETAIL_SIGMA)
    mean = cv2.blur(d.astype(np.float32), (7, 7))
    sq = cv2.blur((d * d).astype(np.float32), (7, 7))
    std = np.sqrt(np.maximum(sq - mean * mean, 0)).astype(np.float64)
    rough = np.clip(0.55 + 0.06 * std, 0.35, 0.80)
    rough = np.where(lips > 0.5, LIP_ROUGHNESS, rough)
    rough = np.where(body > 0.5, rough, 0.55)
    return normal, rough


def run(run_dir: Path, route: str) -> dict:
    plan = json.loads((run_dir / "plan.json").read_text())
    regions = json.loads((run_dir / "regions" / "regions.json").read_text())
    base_rgb = L.read_rgb(run_dir / "base" / "base-atlas.png")
    body = L.read_gray(run_dir / "regions" / "body-mask.png")
    lips = L.read_gray(run_dir / "regions" / "lips.png")
    tex = texel_size(L.load_mesh(run_dir / "base" / "mesh.npz"), body.shape[0])
    s = normal_scale(base_rgb, body, tex)
    units = {}
    if route == "control":
        albedo = base_rgb
        license_text = "CC0"
    else:
        gates = json.loads((run_dir / "gates.json").read_text())["routes"].get(route, {})
        base_lab = L.to_lab(base_rgb)
        atlas_lab = base_lab.copy()
        for row in regions["regions"]:
            g = gates.get(row["id"], {})
            sha = g.get("pick")
            units[row["id"]] = sha
            if sha is None:
                continue
            warp = next(c["warp"] for c in g["candidates"] if c["sha"] == sha)
            cand = run_dir / "candidates" / f"{sha}.png"
            if not cand.exists() or L.sha256_file(cand) != sha:
                raise SystemExit(f"composite: route {route} unit {row['id']} candidate {sha} missing or altered")
            apply_unit(atlas_lab, base_lab, run_dir, row, cand, warp)
        albedo = L.to_rgb(atlas_lab)
        license_text = "CC0 base + MiniMax H3 output (terms UNKNOWN, see Q4)"
    normal, rough = derive_maps(albedo, body, lips, s, tex)
    out = run_dir / (route if route == "control" else f"route-{route}")
    out.mkdir(parents=True, exist_ok=True)
    shas = {"albedo.png": L.write_png(out / "albedo.png", albedo),
            "normal.png": L.write_png(out / "normal.png", normal),
            "roughness.png": L.write_png(out / "roughness.png", rough)}
    name = f"minimax_skin_{plan['actorId']}_{route}"
    mh = write_mhmat.write(out, name, license_text)
    shas[mh.name] = L.sha256_file(mh)
    return {"stage": "composite", "route": route, "dir": str(out), "normalScale": round(s, 6),
            "normalTiltP99Deg": round(math.degrees(math.atan(NORMAL_TILT_P99)), 3),
            "units": units, "files": shas}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--route", required=True, choices=["A", "B", "D", "E4", "E4r", "control"])
    a = ap.parse_args()
    L.emit(run(Path(a.run), a.route))


if __name__ == "__main__":
    main()
