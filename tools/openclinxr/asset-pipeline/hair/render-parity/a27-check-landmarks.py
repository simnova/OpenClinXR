#!/usr/bin/env python3
"""A27 S1.6: projected app-geometry landmarks vs independently rebuilt canonical.

Usage: a27-check-landmarks.py CANONICAL.bin CAMERAS_FROZEN.json LANDMARKS_APP.json VIEW
CAMERAS_FROZEN.json is the clinic frozen file (position/quaternion/fov/aspect/centre/Y);
LANDMARKS_APP.json is live-clinic-a27 landmarks-app-<view>.json (root/mid/tip px1280
projected in-page from the actual app strand geometry incl. capsule projection).
Canonical points are interpolated linearly between segment nodes at t=0/0.5/1.
Prints RMS/max error in native (1280x1000) pixels and exits 1 if RMS > 1px.
"""
import json, math, struct, sys
import numpy as np

canon_path, cam_path, lm_path, view = sys.argv[1:5]
b = open(canon_path, "rb").read()
cc, npts, segs, flags = struct.unpack_from("<IIIIIIII".replace("IIIIIIII", "IIII"), b, 8) if False else struct.unpack_from("<IIII", b, 8)
rec = np.frombuffer(b, dtype="<f4", offset=128).reshape(cc, npts, 5).copy()
cam = json.load(open(cam_path))[view]
pos = np.array(cam["position"]); tgt = np.array(cam["centre"]); up = np.array(cam["Y"])
fwd = tgt - pos; fwd /= np.linalg.norm(fwd)
right = np.cross(fwd, up); right /= np.linalg.norm(right)
tu = np.cross(right, fwd)
W, H = 1280, 1000
focal = (H / 2) / math.tan(math.radians(cam["fov"]) / 2)

def project(p):
    d = p - pos
    cz = float(d @ fwd); cx = float(d @ right); cy = float(d @ tu)
    return np.array([W / 2 + focal * cx / cz, H / 2 - focal * cy / cz])

def canon_point(child, t):
    x = t * (npts - 1)
    j0 = int(math.floor(x)); j1 = min(j0 + 1, npts - 1); f = x - j0
    return rec[child, j0, :3] * (1 - f) + rec[child, j1, :3] * f

lm = json.load(open(lm_path))
errs = []
worst = []
for ch in lm["children"]:
    for key, t in (("root", 0.0), ("mid", 0.5), ("tip", 1.0)):
        app_px = np.array(ch[key]["px1280"])
        can_px = project(canon_point(ch["child"], t))
        e = float(np.linalg.norm(app_px - can_px))
        errs.append(e)
        worst.append((e, ch["child"], key, app_px.tolist(), can_px.tolist()))
errs = np.array(errs)
worst.sort(reverse=True)
print(json.dumps({
    "view": view, "canonical": canon_path, "landmarksApp": lm_path,
    "guidesSha1": lm.get("guidesSha1"), "nChildren": len(lm["children"]),
    "nPoints": int(len(errs)), "rmsPx1280": float(np.sqrt((errs ** 2).mean())),
    "meanPx": float(errs.mean()), "maxPx": float(errs.max()),
    "worst5": [{"errPx": e, "child": c, "point": k} for e, c, k, _, _ in worst[:5]],
    "bodyProjectionFlag": int(flags & 1), "bodyProjectionApp": lm.get("bodyProjection"),
}, indent=1))
sys.exit(0 if float(np.sqrt((errs ** 2).mean())) <= 1.0 else 1)
