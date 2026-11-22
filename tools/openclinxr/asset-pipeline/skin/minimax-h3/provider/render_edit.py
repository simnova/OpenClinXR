"""Render-space H3 edit, projected back onto the texture. Exploratory.

  python3 -m provider.render_edit --run <run> send --view face|hand [--n 4]
  python3 -m provider.render_edit --run <run> bake --view face|hand --sha <sha> --src <skin dir> --dst <skin dir>

<run>/redit/src/*-closeup_{face,L}.png and <run>/redit/verts/closeup_{face,L}.npz come from
render_skin.py --turnaround --closeup --dump-dir (white world, Standard view). send: one H3 edit
of that render. bake: ECC-align the candidate to the render (affine, grey), take its Lab detail
band (sigma = composite.DETAIL_SIGMA texels in image px), weight it by the render silhouette
(ramped 24 px in from the edge), visibility and facing (normal . view 0.3..0.6), minus the
eyelid/lip zones (face), and warp it per triangle into UV, replacing the source's detail band.
"""
from __future__ import annotations

import argparse
import glob
import json
import shutil
from pathlib import Path

import cv2
import numpy as np

from pipeline import composite as C
from provider import openrouter_images as OR
from provider import prompts
from lib import skinlib as L
from pipeline import target_fit as F

CAM = {"face": "closeup_face", "hand": "closeup_L", "face34L": "closeup_face34L", "face34R": "closeup_face34R",
       "neck": "closeup_neck", "palm": "closeup_palmL", "uarm": "closeup_uarmL", "legs": "closeup_legs"}
MAX_USD = 2.40
F_FACE = ("head", "jaw", "levator", "oculi", "oris", "orbicularis", "risorius", "special")
RAMP = 24.0


def spent(run: Path) -> float:
    t = 0.0
    for f in glob.glob(str(run / "**" / "calls" / "*.json"), recursive=True):
        t += float((json.loads(Path(f).read_text()).get("usage") or {}).get("cost") or 0.0)
    return t


FINE_GAIN = None
KEEP_LIPS = False
BROW_DARK = None   # dL threshold: mask only brow-box pixels the edit darkened (6 px blur) by more than this; None = whole box
SCALP_MM = 30.0    # face views ramp out above browCutZ + this
BROW_DILATE = 15   # px, dilation of the --brow-dark mask
FACING = (0.3, 0.6)   # normal . view ramp
SRC = "src"   # render dir the candidates were made from; verts dir is SRC with src -> verts


def src_png(run: Path, view: str) -> Path:
    return next((run / "redit" / SRC).glob(f"*-{CAM[view]}.png"))


def send(run: Path, view: str, n: int, young: bool = False, tag: str = "") -> dict:
    plan = json.loads((run / "plan.json").read_text())
    body = OR.build_request(prompts.render_edit_prompt(plan["phenotype"], plan["sex"], view, young),
                            [src_png(run, view).read_bytes()], n=n, resolution="1K", aspect="1:1")
    worst = n * (OR.image_tokens(1024, 1024) * OR.USD_PER_OUTPUT_TOKEN + OR.TOKENS_PER_REFERENCE * OR.USD_PER_INPUT_TOKEN)
    if spent(run) + worst > MAX_USD:
        raise SystemExit(f"render_edit: spend {spent(run):.4f} + {worst:.4f} > {MAX_USD}")
    d = run / "redit"
    k = len(list((d / "calls").glob(f"RE-{view}*.json"))) if (d / "calls").exists() else 0
    rec = OR.generate(body, OR.LiveTransport(), d, call_id=f"RE-{view}" + (f"-{k + 1}" if k else ""),
                      route="RE" + tag, unit=view)
    return {"status": rec["status"], "http": rec["httpStatus"], "images": rec["images"],
            "cost": (rec.get("usage") or {}).get("cost"), "spent": round(spent(run), 4),
            "revisedPrompts": rec.get("revisedPrompts")}


def align(render: np.ndarray, cand: np.ndarray, mask: np.ndarray):
    """Coarse-to-fine ECC: translation, then affine, on grey blurred at 8 then 3 px; -1 if it fails."""
    W = np.eye(2, 3, dtype=np.float32)
    cc = -1.0
    m = cv2.dilate(mask.astype(np.uint8), np.ones((15, 15), np.uint8))
    for motion, blur in ((cv2.MOTION_TRANSLATION, 8), (cv2.MOTION_AFFINE, 8), (cv2.MOTION_AFFINE, 3)):
        g0 = cv2.GaussianBlur(cv2.cvtColor(render, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255, (0, 0), blur)
        g1 = cv2.GaussianBlur(cv2.cvtColor(cand, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255, (0, 0), blur)
        try:
            cc, W = cv2.findTransformECC(g0, g1, W, motion,
                                         (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 300, 1e-6), m, 5)
        except cv2.error:
            return cand, W, -1.0
    out = cv2.warpAffine(cand, W, render.shape[1::-1], flags=cv2.INTER_LINEAR + cv2.WARP_INVERSE_MAP,
                         borderMode=cv2.BORDER_REPLICATE)
    # local refinement: dense flow between the 6 px blurred greys, so features land on the render's
    g0 = cv2.GaussianBlur(cv2.cvtColor(render, cv2.COLOR_BGR2GRAY), (0, 0), 6)
    g1 = cv2.GaussianBlur(cv2.cvtColor(out, cv2.COLOR_BGR2GRAY), (0, 0), 6)
    flow = cv2.calcOpticalFlowFarneback(g0, g1, None, 0.5, 4, 41, 5, 7, 1.5, 0)
    h, w = g0.shape
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    out = cv2.remap(out, gx + flow[..., 0], gy + flow[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return out, W, float(cc)


def bake(run: Path, view: str, sha: str, src: Path, dst: Path, gain: float = 1.0, sigma_px: float = 0.0,
         normal_share: float = 1.0) -> dict:
    cam = CAM[view]
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    vd = np.load(run / "redit" / SRC.replace("src", "verts") / f"{cam}.npz")
    toward = vd["toward"] if "toward" in vd else {"face": np.array([0.0, -1.0, 0.0]), "hand": np.array([0.0, 0.0, 1.0])}[view]
    res = 1024
    xy = np.stack([vd["xy"][:, 0] * res, (1 - vd["xy"][:, 1]) * res], 1)
    facing = np.clip((vd["normal"] @ toward - FACING[0]) / (FACING[1] - FACING[0]), 0, 1) * vd["visible"]
    names = [str(n) for n in mesh["weight_names"]]
    z = mesh["vertices"][:, 2]
    if view.startswith("face"):   # scalp: H3 draws stubble or hair there; ramp out above the forehead
        brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
        facing = facing * np.clip((brow + SCALP_MM / 1000 - z) / 0.02, 0, 1)
    if view == "neck":            # the face belongs to the face views
        fcols = [i for i, n in enumerate(names) if n.startswith(F_FACE)]
        facing = facing * (mesh["weights"][:, fcols].sum(1) < 0.5)
    rn = cv2.imread(str(src_png(run, view)))
    cand = cv2.imread(str(run / "redit" / "candidates" / f"{sha}.png"))
    cand = cv2.resize(cand, (res, res), interpolation=cv2.INTER_AREA)
    fgm = (np.linalg.norm(F.lab_of(rn) - np.array([100.0, 0.0, 0.0]), axis=-1) > 4).astype(np.uint8)   # white world
    al, W, cc = align(rn, cand, fgm)
    d = run / "redit" / "bake" / f"{view}-{sha[:8]}-{dst.name}"
    d.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(d / "aligned.png"), al)
    inside = fgm.copy()
    if view.startswith("face"):   # brows: H3 draws them despite the exclusion; keep the base there
        for side in ("L", "R"):
            cols = [i for i, n in enumerate(names) if n.startswith(("orbicularis03", "orbicularis04")) and n.endswith(side)]
            ev = (mesh["weights"][:, cols].max(1) >= 0.3) & vd["visible"]
            if ev.sum() < 10:
                continue
            ex, ey = xy[ev, 0], xy[ev, 1]
            w, h = ex.max() - ex.min(), ey.max() - ey.min()
            x0, x1 = int(ex.min() - 0.25 * w), int(ex.max() + 0.25 * w)
            y0, y1 = int(ey.min() - 1.6 * h), int(ey.min() - 0.1 * h)
            sl = (slice(max(y0, 0), max(y1, 0)), slice(max(x0, 0), max(x1, 0)))
            if BROW_DARK is None:
                inside[sl] = 0
            else:   # age edits: keep forehead lines, drop only the drawn brow
                dl = cv2.GaussianBlur(F.lab_of(al)[..., 0] - F.lab_of(rn)[..., 0], (0, 0), 6)
                drawn = cv2.dilate((dl < -BROW_DARK).astype(np.uint8), np.ones((BROW_DILATE, BROW_DILATE), np.uint8)) > 0
                inside[sl][drawn[sl]] = 0
    # the turnaround underwear is a grey band in the skin shader: its pixels (and the H3 garment edge)
    # must not reach the skin texture
    lr_ = F.lab_of(rn)
    garment = (np.hypot(lr_[..., 1], lr_[..., 2]) < 4) & (fgm > 0)
    inside[cv2.dilate(garment.astype(np.uint8), np.ones((13, 13), np.uint8)) > 0] = 0
    w_img = np.clip((cv2.distanceTransform(inside, cv2.DIST_L2, 5) - 4) / RAMP, 0, 1).astype(np.float32)
    cv2.imwrite(str(d / "weight-img.png"), (w_img * 255).astype(np.uint8))
    lab_c = F.lab_of(al).astype(np.float32)
    lab_r = F.lab_of(rn).astype(np.float32)

    polys = L.face_uv_polys(mesh)
    start, count, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    body = L.read_gray(run / "regions" / "body-mask.png") > 0.5 if view == "hand" else None
    tris = []
    for f, p in enumerate(polys):
        idx = lv[start[f]:start[f] + count[f]]
        fc = float(facing[idx].min())
        if fc <= 0:
            continue
        for k in range(1, len(idx) - 1):
            t = [0, k, k + 1]
            tris.append((p[t].astype(np.float32), xy[idx[t]].astype(np.float32), fc))

    def area(t):
        (ax, ay), (bx, by) = t[1] - t[0], t[2] - t[0]
        return abs(ax * by - ay * bx)

    full = [(u, i) for u, i, fc in tris if fc >= 1]
    tpp = float(np.sqrt(sum(area(u) for u, _ in full) / max(sum(area(i) for _, i in full), 1e-9)))
    sig = sigma_px or C.DETAIL_SIGMA / tpp
    # detail the edit added: candidate band minus the render's own band, so existing detail is not doubled
    d_img = (lab_c - cv2.GaussianBlur(lab_c, (0, 0), sig)) - (lab_r - cv2.GaussianBlur(lab_r, (0, 0), sig))
    if FINE_GAIN is not None:   # split at 3 px: the fine band (H3 pores, ~0.5 mm at the face framing) gets its own gain
        fine = (lab_c - cv2.GaussianBlur(lab_c, (0, 0), 3)) - (lab_r - cv2.GaussianBlur(lab_r, (0, 0), 3))
        d_img = (d_img - fine) * gain + fine * FINE_GAIN
    else:
        d_img = d_img * gain
    d_img = np.clip(d_img, -12, 12)
    stack = np.dstack([d_img * w_img[..., None], w_img]).astype(np.float32)
    acc = np.zeros((L.ATLAS, L.ATLAS, 4), np.float32)
    for uv, im, fc in tris:
        bx0, by0 = np.floor(uv.min(0)).astype(int)
        bx1, by1 = np.ceil(uv.max(0)).astype(int) + 1
        M = cv2.getAffineTransform(im, uv - np.float32([bx0, by0]))
        patch = cv2.warpAffine(stack, M, (bx1 - bx0, by1 - by0), flags=cv2.INTER_LINEAR)
        m = np.zeros((by1 - by0, bx1 - bx0), np.uint8)
        cv2.fillConvexPoly(m, np.round((uv - [bx0, by0]) * 4).astype(np.int32), 1, shift=2)
        acc[by0:by1, bx0:bx1][m > 0] = patch[m > 0] * fc
    if view.startswith("face") or view == "neck":
        z = L.read_gray(run / "regions" / "zones.png")
        if KEEP_LIPS:   # eyelids stay excluded; lips take the edit
            z = np.clip(z - L.read_gray(run / "regions" / "lips.png"), 0, 1)
        keep = L.feather(L.dilate(z, C.ZONE_DILATE), C.ZONE_FEATHER)
        acc *= (1.0 - keep)[..., None].astype(np.float32)
    # earlier render-edit bakes own their texels: a later view only fills what they left (no doubled pores)
    cov = L.read_gray(src / "coverage.png") if (src / "coverage.png").exists() else np.zeros(acc.shape[:2])
    acc *= (1.0 - cov)[..., None].astype(np.float32)
    lab0 = L.to_lab(L.read_rgb(src / "albedo.png"))
    lab = lab0 + acc[..., :3].astype(np.float64)
    albedo = np.clip(L.to_rgb(lab), 0, 1)
    # normals see only normal_share of the added detail (pores at texel scale read as pits in full relief)
    for_normal = albedo if normal_share >= 1 else np.clip(L.to_rgb(lab0 + normal_share * acc[..., :3]), 0, 1)
    bm = L.read_gray(run / "regions" / "body-mask.png")
    bm = np.maximum(bm, np.clip(acc[..., 3], 0, 1))     # derive normals wherever detail was added
    lips = L.read_gray(run / "regions" / "lips.png")
    tex = C.texel_size(mesh, bm.shape[0])
    s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), L.read_gray(run / "regions" / "body-mask.png"), tex)
    normal, rough = C.derive_maps(for_normal, bm, lips, s, tex)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.glob("*.mhmat"):
        shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", albedo)
    L.write_png(dst / "normal.png", normal)
    L.write_png(dst / "roughness.png", rough)
    L.write_png(dst / "redit-weight.png", np.clip(acc[..., 3], 0, 1))
    L.write_png(dst / "coverage.png", np.maximum(cov, np.clip(acc[..., 3], 0, 1)))
    rec = {"view": view, "sha": sha, "ecc": round(cc, 4), "affine": W.round(4).tolist(), "texelPerPx": round(tpp, 3),
           "sigmaPx": round(sig, 2), "gain": gain, "normalShare": normal_share, "fineGain": FINE_GAIN, "browDark": BROW_DARK, "scalpMm": SCALP_MM, "browDilate": BROW_DILATE, "facing": list(FACING), "srcDir": SRC, "dst": str(dst), "texelsWeighted": int((acc[..., 3] > 0.01).sum())}
    L.write_json(d / "bake.json", rec)
    return rec


# Face gates, fitted 2026-11-20 on the 8 front-face candidates of RE-face and RE-face-2 (they
# reproduce the manual grade: only bf636e06 passes); not yet tested on held-out candidates.
GATE_ECC, GATE_AGE, GATE_BROW = 0.8, 2.4, 1.0


def score_face(run: Path) -> dict:
    """Per face candidate: ECC, ageRatio (mid-band L* std over forehead and nasolabial boxes,
    candidate / render) and browDarken (L* drop in the brow boxes beyond the forehead's)."""
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    names = [str(n) for n in mesh["weight_names"]]
    rn = cv2.imread(str(src_png(run, "face")))
    vd = np.load(run / "redit" / SRC.replace("src", "verts") / "closeup_face.npz")
    xy = np.stack([vd["xy"][:, 0] * 1024, (1 - vd["xy"][:, 1]) * 1024], 1)
    cs = []
    for side in ("L", "R"):
        cols = [i for i, n in enumerate(names) if n.startswith(("orbicularis03", "orbicularis04")) and n.endswith(side)]
        cs.append(xy[(mesh["weights"][:, cols].max(1) >= 0.3) & vd["visible"]].mean(0))
    cs = np.array(cs)
    d, cy = float(np.linalg.norm(cs[0] - cs[1])), float(cs[:, 1].mean())
    brow = [(int(cy - 0.45 * d), int(cy - 0.18 * d), int(c[0] - 0.3 * d), int(c[0] + 0.3 * d)) for c in cs]
    fore = (max(0, int(cy - 1.0 * d)), int(cy - 0.5 * d), int(cs[:, 0].min()), int(cs[:, 0].max()))
    naso = [(int(cy + 0.55 * d), int(cy + 1.0 * d), int(c[0] - 0.15 * d), int(c[0] + 0.15 * d)) for c in cs]
    fgm = (np.linalg.norm(F.lab_of(rn) - np.array([100.0, 0.0, 0.0]), axis=-1) > 4).astype(np.uint8)
    Lr = F.lab_of(rn)[..., 0].astype(np.float32)

    def mid(x):
        return cv2.GaussianBlur(x, (0, 0), 2) - cv2.GaussianBlur(x, (0, 0), 10)

    mr = mid(Lr)
    out = {}
    for f in sorted((run / "redit" / "candidates").glob("*.json")):
        meta = json.loads(f.read_text())
        if meta["unit"] != "face":
            continue
        c = cv2.resize(cv2.imread(str(f.with_suffix(".png"))), (1024, 1024), interpolation=cv2.INTER_AREA)
        al, _, cc = align(rn, c, fgm)
        Lc = F.lab_of(al)[..., 0].astype(np.float32)
        diff = Lr - Lc
        fd = np.median(diff[fore[0]:fore[1], fore[2]:fore[3]])
        bd = float(np.mean([np.median(diff[a:b, x0:x1]) - fd for a, b, x0, x1 in brow]))
        m = mid(Lc)
        age = float(np.mean([m[a:b, x0:x1].std() / max(mr[a:b, x0:x1].std(), 1e-3) for a, b, x0, x1 in [fore] + naso]))
        out[meta["sha256"][:8]] = {"route": meta["route"], "ecc": round(cc, 3), "ageRatio": round(age, 2),
                                   "browDarken": round(bd, 2),
                                   "pass": bool(cc > GATE_ECC and age < GATE_AGE and bd < GATE_BROW)}
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["send", "bake", "score"])
    ap.add_argument("--run", required=True)
    ap.add_argument("--view", required=True, choices=list(CAM))
    ap.add_argument("--n", type=int, default=4)
    ap.add_argument("--young", action="store_true", help="face prompt v2: young adult skin, no added wrinkles")
    ap.add_argument("--tag", default="")
    ap.add_argument("--sha")
    ap.add_argument("--src")
    ap.add_argument("--dst")
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--fine-gain", type=float)
    ap.add_argument("--keep-lips", action="store_true")
    ap.add_argument("--brow-dark", type=float, help="brow box masks only pixels darkened by more than this dL (age edits)")
    ap.add_argument("--scalp-mm", type=float, default=30.0)
    ap.add_argument("--brow-dilate", type=int, default=15)
    ap.add_argument("--facing", type=float, nargs=2, default=[0.3, 0.6])
    ap.add_argument("--normal-share", type=float, default=1.0)
    ap.add_argument("--srcdir", default="src")
    ap.add_argument("--sigma-px", type=float, default=0.0, help="detail band sigma in image px (default: 12 texels)")
    a = ap.parse_args()
    run = Path(a.run)
    global SRC, FINE_GAIN, KEEP_LIPS, BROW_DARK, SCALP_MM
    BROW_DARK, SCALP_MM = a.brow_dark, a.scalp_mm
    global BROW_DILATE, FACING
    BROW_DILATE, FACING = a.brow_dilate, tuple(a.facing)
    SRC = a.srcdir
    FINE_GAIN = a.fine_gain
    KEEP_LIPS = a.keep_lips
    if a.step == "send":
        L.emit(send(run, a.view, a.n, a.young, a.tag))
    elif a.step == "score":
        if a.view != "face":
            raise SystemExit("render_edit: score has gates for the face view only")
        L.emit(score_face(run))
    else:
        L.emit(bake(run, a.view, a.sha, Path(a.src), Path(a.dst), a.gain, a.sigma_px, a.normal_share))


if __name__ == "__main__":
    main()
