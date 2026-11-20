"""Target-image scoring and tone fit. Exploratory and minimal.

A target is an H3 image of the case actor (T-pose turnaround, front|back). A render of a skin
in the same pose is compared with it region by region on skin statistics, since the two bodies
differ in shape and hair and cannot be compared pixel by pixel.

  target_fit.py measure --img <png> [--half left|right] [--sheet <png>]    region stats
  target_fit.py fit --run <run> --target <png> [--res 512] [--samples 16]  tone fit, renders, writes <run>/target-fit/
  target_fit.py regional --run <run> [--res 2048] [--samples 128]  per-region a*/b* on top of target-fit/fit
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np

import skinlib as L

BLENDER = "/Applications/Blender-5.3.app/Contents/MacOS/Blender"
HERE = Path(__file__).resolve().parent
REGIONS = ("face", "upper_arm", "forearm", "hand", "torso", "thigh")


def lab_of(bgr: np.ndarray) -> np.ndarray:
    return L.to_lab(bgr[..., ::-1].astype(np.float64) / 255.0)


def regions(bgr: np.ndarray) -> tuple[dict, np.ndarray]:
    """Region masks of a front or back T-pose image on a plain grey background."""
    lab = lab_of(bgr)
    h, w = lab.shape[:2]
    bg = np.median(np.concatenate([lab[:8].reshape(-1, 3), lab[-8:].reshape(-1, 3)]), 0)
    fg = np.linalg.norm(lab - bg, axis=-1) > 6
    fg = cv2.morphologyEx(fg.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
    chroma = np.hypot(lab[..., 1], lab[..., 2])
    skin = fg & (chroma > 4) & (lab[..., 2] > 2) & (lab[..., 0] > 30)   # garments are grey (chroma < 2)
    ys, xs = np.nonzero(fg)
    y0, y1 = ys.min(), ys.max()
    H = y1 - y0
    width = fg.sum(1)
    arm_rows = np.nonzero(width > 0.55 * (xs.max() - xs.min()))[0]
    ay0, ay1 = arm_rows.min(), arm_rows.max()
    legs = fg[int(y0 + 0.75 * H)]
    cx = int(np.median(np.nonzero(fg[int(y0 + 0.45 * H)])[0]))     # body centre at the waist
    xl, xr = xs.min(), xs.max()
    m = {k: np.zeros_like(skin) for k in REGIONS}
    band = np.zeros_like(skin)
    band[ay0:ay1 + 1] = True
    xx = np.arange(w)[None, :].repeat(h, 0)
    for sign, xe in ((-1, xl), (1, xr)):
        t = (xx - cx) / float(xe - cx)                                 # 0 at centre, 1 at fingertip
        t = np.where(np.sign(xx - cx) == sign, t, -1)
        m["upper_arm"] |= band & (t > 0.30) & (t < 0.50)
        m["forearm"] |= band & (t > 0.55) & (t < 0.78)
        m["hand"] |= band & (t > 0.86) & (t < 0.98)
    yy = np.arange(h)[:, None].repeat(w, 1)
    near = np.abs(xx - cx) < 0.09 * H
    m["face"] = (yy > y0 + 0.04 * H) & (yy < y0 + 0.10 * H) & (np.abs(xx - cx) < 0.035 * H)
    m["torso"] = (yy > y0 + 0.36 * H) & (yy < y0 + 0.46 * H) & near
    m["thigh"] = (yy > y0 + 0.56 * H) & (yy < y0 + 0.66 * H) & (np.abs(xx - cx) < 0.12 * H)
    for k in m:
        m[k] = cv2.erode((m[k] & skin).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    del legs
    return m, lab


def stats(bgr: np.ndarray) -> dict:
    m, lab = regions(bgr)
    det = lab[..., 0] - cv2.GaussianBlur(lab[..., 0].astype(np.float32), (0, 0), 2.0)
    out = {}
    for k, mk in m.items():
        if mk.sum() < 30:
            out[k] = None
            continue
        v = lab[mk]
        out[k] = {"px": int(mk.sum()), "lab": [round(float(x), 2) for x in np.median(v, 0)],
                  "detailStd": round(float(det[mk].std()), 3)}
    return out


def de(a: list, b: list) -> float:
    return float(np.linalg.norm(np.asarray(a) - np.asarray(b)))


def compare(render: dict, target: dict) -> dict:
    rows = {k: {"dE": round(de(render[k]["lab"], target[k]["lab"]), 2),
                "dLab": [round(r - t, 2) for r, t in zip(render[k]["lab"], target[k]["lab"])]}
            for k in REGIONS if render.get(k) and target.get(k)}
    rows["meanDE"] = round(float(np.mean([r["dE"] for r in rows.values()])), 2)
    return rows


def half(img: np.ndarray, side: str) -> np.ndarray:
    w = img.shape[1] // 2
    return img[:, :w] if side == "left" else img[:, w:]


def sheet(bgr: np.ndarray, out: Path) -> None:
    m, _ = regions(bgr)
    col = {"face": (0, 0, 255), "upper_arm": (0, 255, 255), "forearm": (0, 255, 0), "hand": (255, 0, 0),
           "torso": (255, 0, 255), "thigh": (255, 255, 0)}
    vis = bgr.copy()
    for k, mk in m.items():
        vis[mk] = (0.5 * vis[mk] + 0.5 * np.array(col[k])).astype(np.uint8)
    cv2.imwrite(str(out), vis)


def shifted_skin(run: Path, src: Path, dst: Path, shift: np.ndarray) -> None:
    """Copy a skin dir with a Lab offset added to the whole albedo (regions/body-mask.png covers only
    the five units, so it would leave torso, upper arms and legs unshifted)."""
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "albedo.png":
            shutil.copy2(p, dst / p.name)
    alb = L.read_rgb(src / "albedo.png")
    lab = L.to_lab(alb) + shift[None, None, :]
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(lab), 0, 1))


def render(run: Path, skins: dict, out: Path, res: int, samples: int, extra: list | None = None) -> None:
    args = [BLENDER, "--background", "--factory-startup", "--python", str(HERE / "render_skin.py"), "--",
            "--phenotype", str(run / "base" / "phenotype.json"), "--out", str(out), "--turnaround",
            "--wear", "underwear", "--res", str(res), "--samples", str(samples), "--view", "Standard"]
    args += extra or []
    for k, d in skins.items():
        args += ["--skin", f"{k}={d}"]
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(r.stdout[-2000:] + r.stderr[-2000:])


def render_stats(out: Path, label: str) -> dict:
    return stats(cv2.imread(str(out / f"{label}-tpose_front.png")))


def fit(run: Path, target: Path, res: int, samples: int, src: Path) -> dict:
    d = run / "target-fit"
    d.mkdir(exist_ok=True)
    tgt = stats(half(cv2.imread(str(target)), "left"))
    probe = np.array([-6.0, 8.0, 8.0])
    shifted_skin(run, src, d / "probe", probe)
    render(run, {"base": src, "probe": d / "probe"}, d / "r0", res, samples)
    s0, s1 = render_stats(d / "r0", "base"), render_stats(d / "r0", "probe")
    ks = [k for k in REGIONS if s0.get(k) and tgt.get(k)]
    # Per-channel gain of rendered median Lab per unit albedo offset (a*, b*), pooled over regions.
    t = np.array([tgt[k]["lab"] for k in ks])
    r0 = np.array([s0[k]["lab"] for k in ks])
    r1 = np.array([s1[k]["lab"] for k in ks])
    gain = (r1 - r0).mean(0) / probe            # rendered median Lab per unit albedo offset
    need = (t - r0).mean(0)
    shift = need / gain
    shifted_skin(run, src, d / "fit", shift)
    render(run, {"fit": d / "fit"}, d / "r1", res, samples)
    s2 = render_stats(d / "r1", "fit")
    rec = {"target": str(target), "targetStats": tgt, "probe": probe.tolist(), "gainLab": gain.round(3).tolist(),
           "shift": shift.round(2).tolist(), "base": compare(s0, tgt), "fit": compare(s2, tgt),
           "baseStats": s0, "fitStats": s2, "res": res, "samples": samples, "src": str(src)}
    L.write_json(d / "fit.json", rec)
    return {k: rec[k] for k in ("gainLab", "shift")} | {"baseMeanDE": rec["base"]["meanDE"],
                                                         "fitMeanDE": rec["fit"]["meanDE"]}


def vertex_regions(mesh: dict) -> np.ndarray:
    """Body vertex -> index into REGIONS (thigh = whole leg), -1 off the body. Weights carry only
    head/neck/face, lower arm and hand bones; the rest is split by rest-pose position."""
    names = [str(n) for n in mesh["weight_names"]]
    w, v = mesh["weights"], mesh["vertices"]

    def wsum(pred):
        return w[:, [i for i, n in enumerate(names) if pred(n)]].sum(1) > 0.5

    lab = np.full(len(v), REGIONS.index("torso"))
    lab[v[:, 2] < 0.80] = REGIONS.index("thigh")
    lab[(np.abs(v[:, 0]) > 0.20) & (v[:, 2] > 1.0)] = REGIONS.index("upper_arm")
    lab[wsum(lambda n: n.startswith("lowerarm"))] = REGIONS.index("forearm")
    lab[wsum(lambda n: n.startswith(("wrist", "finger", "metacarpal")))] = REGIONS.index("hand")
    lab[wsum(lambda n: n.startswith(FACE_BONES))] = REGIONS.index("face")
    lab[w[:, names.index("body")] <= 0.5] = -1
    return lab


FACE_BONES = ("head", "jaw", "levator", "oculi", "oris", "orbicularis", "risorius", "special", "neck")


def offset_atlas(mesh: dict, per_region: np.ndarray, size: int = 1024, iters: int = 60) -> np.ndarray:
    """Per-region Lab offsets -> a UV atlas field, smoothed over mesh edges first so region borders
    blend on the body and both sides of a UV seam read the same 3D field."""
    lab = vertex_regions(mesh)
    val = np.where(lab[:, None] >= 0, per_region[np.clip(lab, 0, None)], 0.0)
    start, count, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    import scipy.sparse as sp
    rows, cols = [], []
    for s0, c in zip(start.tolist(), count.tolist()):
        idx = lv[s0:s0 + c]
        rows += idx.tolist()
        cols += np.roll(idx, 1).tolist()
    A = sp.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(len(lab), len(lab))).tocsr()
    A = ((A + A.T) > 0).astype(np.float64)
    A = sp.diags(1.0 / np.maximum(A.sum(1).A1, 1)) @ A
    for _ in range(iters):
        val = 0.5 * val + 0.5 * (A @ val)
    faces = list(range(len(start)))
    fv = np.array([val[lv[s0:s0 + c]].mean(0) for s0, c in zip(start.tolist(), count.tolist())])
    field = L.raster_faces(L.face_uv_polys(mesh, size), faces, size, fv).astype(np.float32)
    m = (L.raster_faces(L.face_uv_polys(mesh, size), faces, size) > 0.5).astype(np.float32)
    fill = cv2.GaussianBlur(field * m[..., None], (0, 0), 4) / np.maximum(cv2.GaussianBlur(m, (0, 0), 4), 1e-6)[..., None]
    field = np.where(m[..., None] > 0, field, fill)     # pad island edges before upsampling
    return L.resize(field, (L.ATLAS, L.ATLAS), cv2.INTER_LINEAR)


def regional(run: Path, res: int, samples: int) -> dict:
    d = run / "target-fit"
    f = json.loads((d / "fit.json").read_text())
    gain = np.array(f["gainLab"])
    res0 = f["fit"]
    per = np.zeros((len(REGIONS), 3))
    for i, k in enumerate(REGIONS):
        per[i, 1:] = -np.array(res0[k]["dLab"][1:]) / gain[1:]    # a*, b* only: L* differs by lighting
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    field = offset_atlas(mesh, per)
    dst = d / "regional"
    dst.mkdir(exist_ok=True)
    for p in (d / "fit").iterdir():
        if p.name != "albedo.png":
            shutil.copy2(p, dst / p.name)
    alb = L.read_rgb(d / "fit" / "albedo.png")
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(L.to_lab(alb) + field), 0, 1))
    render_args = ["--light", "both"]
    out = d / "regional-r"
    render(run, {"fit": d / "fit", "regional": dst}, out, res, samples, render_args)
    tgt = f["targetStats"]
    rec = {"perRegionShift": {k: per[i].round(2).tolist() for i, k in enumerate(REGIONS)}}
    for lbl in ("fit", "regional"):
        for lit in ("", "_lit"):
            rec[f"{lbl}{lit or '_white'}"] = compare(stats(cv2.imread(str(out / f"{lbl}-tpose_front{lit}.png"))), tgt)
    L.write_json(d / "regional.json", rec)
    return {k: (v["meanDE"] if isinstance(v, dict) and "meanDE" in v else v) for k, v in rec.items()}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["measure", "fit", "regional"])
    ap.add_argument("--img")
    ap.add_argument("--half", choices=["left", "right"])
    ap.add_argument("--sheet")
    ap.add_argument("--run")
    ap.add_argument("--target")
    ap.add_argument("--src", help="skin dir to shift (default <run>/control)")
    ap.add_argument("--res", type=int, default=512)
    ap.add_argument("--samples", type=int, default=16)
    a = ap.parse_args()
    if a.step == "measure":
        img = cv2.imread(a.img)
        if a.half:
            img = half(img, a.half)
        if a.sheet:
            sheet(img, Path(a.sheet))
        L.emit(stats(img))
    elif a.step == "regional":
        L.emit(regional(Path(a.run), a.res, a.samples))
    else:
        run = Path(a.run)
        L.emit(fit(run, Path(a.target), a.res, a.samples, Path(a.src) if a.src else run / "control"))


if __name__ == "__main__":
    main()
