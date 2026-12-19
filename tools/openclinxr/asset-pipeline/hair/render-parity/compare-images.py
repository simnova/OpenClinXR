#!/usr/bin/env python3
"""Compare two captures: pixel difference and silhouette (mask) overlap.

Silhouette = pixels with any channel above --mask-threshold (default 8,
i.e. not near-black background), or explicit --mask-a/--mask-b images when
given. Sizes must match; missing inputs fail closed (nonzero, no JSON).

Landmark mode (--landmarks BIN CAMERAS_JSON LANDMARKS_APP_JSON VIEW):
projected app-geometry landmarks (root/mid/tip px1280) vs the canonical
bin rebuilt independently; exits 1 when RMS error exceeds 1 px.

Usage:
  compare-images.py A.png B.png [--mask-a M.png --mask-b M.png] [--json-out F]
  compare-images.py --landmarks CANON.bin CAMERAS.json LANDMARKS_APP.json VIEW
"""
import argparse
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def need(path, label):
    p = Path(path)
    if not p.is_file():
        raise SystemExit(f"MISSING {label}: {p}")
    return p


def load_rgb(path):
    img = np.asarray(Image.open(need(path, "image")).convert("RGB"), dtype=np.float64)
    if not np.all(np.isfinite(img)):
        raise SystemExit(f"NONFINITE pixels in {path}")
    return img


def silhouette(img, threshold=8):
    return img.max(axis=2) > threshold


def coverage_metrics(mask_a, mask_b):
    a = np.asarray(mask_a, dtype=bool)
    b = np.asarray(mask_b, dtype=bool)
    if a.shape != b.shape:
        raise SystemExit(f"MISSING shared shape: masks differ {a.shape} vs {b.shape}")
    inter = int(np.count_nonzero(a & b))
    union = int(np.count_nonzero(a | b))
    return {
        "iou": (inter / union) if union else 1.0,
        "dice": (2 * inter / (int(np.count_nonzero(a)) + int(np.count_nonzero(b))))
        if (a.any() or b.any()) else 1.0,
        "aPx": int(np.count_nonzero(a)),
        "bPx": int(np.count_nonzero(b)),
        "intersectionPx": inter,
        "unionPx": union,
    }


def pixel_diff(a, b):
    if a.shape != b.shape:
        raise SystemExit(f"MISSING shared shape: images differ {a.shape} vs {b.shape}")
    d = np.abs(a - b)
    return {
        "mae": float(d.mean()) if d.size else 0.0,
        "maxAbs": float(d.max()) if d.size else 0.0,
        "rmse": float(np.sqrt((d * d).mean())) if d.size else 0.0,
        "fracChannelsChanged": float((d > 0).mean()) if d.size else 0.0,
        "fracChannelsChangedGt1": float((d > 1).mean()) if d.size else 0.0,
        "identical": bool(d.size == 0 or not d.any()),
    }


def compare(path_a, path_b, mask_a=None, mask_b=None, threshold=8):
    a, b = load_rgb(path_a), load_rgb(path_b)
    if mask_a or mask_b:
        if not (mask_a and mask_b):
            raise SystemExit("explicit masks need both --mask-a and --mask-b")
        ma = silhouette(load_rgb(mask_a), threshold)
        mb = silhouette(load_rgb(mask_b), threshold)
    else:
        ma, mb = silhouette(a, threshold), silhouette(b, threshold)
    return {
        "a": str(path_a), "b": str(path_b),
        "width": int(a.shape[1]), "height": int(a.shape[0]),
        "pixel": pixel_diff(a, b),
        "silhouette": coverage_metrics(ma, mb),
    }


def landmark_rms(app_px, can_px):
    app = np.asarray(app_px, dtype=np.float64)
    can = np.asarray(can_px, dtype=np.float64)
    if app.shape != can.shape or app.size == 0:
        raise SystemExit(f"MISSING landmark pairs: shapes {app.shape} vs {can.shape}")
    if not (np.all(np.isfinite(app)) and np.all(np.isfinite(can))):
        raise SystemExit("NONFINITE landmark coordinates")
    errs = np.linalg.norm(app - can, axis=1)
    return {"rmsPx": float(np.sqrt((errs ** 2).mean())), "meanPx": float(errs.mean()),
            "maxPx": float(errs.max()), "nPoints": int(len(errs))}


def check_landmarks(canon_path, cam_path, lm_path, view):
    need(canon_path, "canonical bin"); need(cam_path, "cameras json"); need(lm_path, "landmarks-app json")
    raw = Path(canon_path).read_bytes()
    _cc, npts, _segs, flags = struct.unpack_from("<IIII", raw, 8)
    cc = struct.unpack_from("<I", raw, 8)[0]
    rec = np.frombuffer(raw, dtype="<f4", offset=128).reshape(cc, npts, 5).copy()
    cam = json.loads(Path(cam_path).read_text())[view]
    pos = np.array(cam["position"]); tgt = np.array(cam["centre"]); up = np.array(cam["Y"])
    fwd = tgt - pos; fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, up); right /= np.linalg.norm(right)
    tu = np.cross(right, fwd)
    width, height = 1280, 1000
    focal = (height / 2) / math.tan(math.radians(cam["fov"]) / 2)

    def project(p):
        d = p - pos
        return np.array([width / 2 + focal * float(d @ right) / float(d @ fwd),
                         height / 2 - focal * float(d @ tu) / float(d @ fwd)])

    def canon_point(child, t):
        x = t * (npts - 1)
        j0 = int(math.floor(x)); j1 = min(j0 + 1, npts - 1); f = x - j0
        return rec[child, j0, :3] * (1 - f) + rec[child, j1, :3] * f

    lm = json.loads(Path(lm_path).read_text())
    app_px, can_px, worst = [], [], []
    for ch in lm["children"]:
        for key, t in (("root", 0.0), ("mid", 0.5), ("tip", 1.0)):
            a = np.array(ch[key]["px1280"], dtype=np.float64)
            c = project(canon_point(ch["child"], t))
            app_px.append(a); can_px.append(c)
            worst.append((float(np.linalg.norm(a - c)), ch["child"], key))
    stats = landmark_rms(app_px, can_px)
    worst.sort(reverse=True)
    return {
        "view": view, "canonical": str(canon_path), "landmarksApp": str(lm_path),
        "guidesSha1": lm.get("guidesSha1"), "nChildren": len(lm["children"]),
        **stats, "worst5": [{"errPx": e, "child": c, "point": k} for e, c, k in worst[:5]],
        "bodyProjectionFlag": int(flags & 1), "bodyProjectionApp": lm.get("bodyProjection"),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("images", nargs="*", help="A.png B.png (image mode)")
    ap.add_argument("--mask-a", default=""); ap.add_argument("--mask-b", default="")
    ap.add_argument("--mask-threshold", type=float, default=8)
    ap.add_argument("--json-out", default="")
    ap.add_argument("--landmarks", nargs=4, metavar=("CANON", "CAMERAS", "LMAPP", "VIEW"))
    args = ap.parse_args(argv)
    if args.landmarks:
        result = check_landmarks(*args.landmarks)
        print(json.dumps(result, indent=1))
        return 0 if result["rmsPx"] <= 1.0 else 1
    if len(args.images) != 2:
        ap.error("image mode needs exactly A.png B.png (or --landmarks ...)")
    result = compare(args.images[0], args.images[1], args.mask_a or None,
                     args.mask_b or None, args.mask_threshold)
    text = json.dumps(result, indent=1)
    print(text)
    if args.json_out:
        Path(args.json_out).write_text(text + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
