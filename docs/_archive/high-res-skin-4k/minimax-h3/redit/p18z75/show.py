"""Item 18z75 (Blender): inferior scleral show per eye and per candidate iris radius, from a p18z61 eye_cam measure EXR
(R = UV distance d from the nearer iris centre in texture px / 256, G = eye flag).
  blender -b --factory-startup --python show.py -- --exr <exr> --out <json>
Per eye: below-centre visible pixels within +-30 deg of straight down whose d exceeds R (rendered sclera px under the
iris), for R in 114..126, and the largest such gap below the iris edge in rendered px along the vertical."""
import json
import sys

import bpy
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:]
opt = dict(zip(argv[::2], argv[1::2]))
r = bpy.data.images.load(opt["--exr"])
a = np.array(r.pixels[:], np.float32).reshape(r.size[1], r.size[0], 4)[::-1]
eye = a[..., 1] > 0.5
dd = a[..., 0] * 256.0
H, W = eye.shape
res = {"exr": opt["--exr"], "eyes": []}
for off in (0, W // 2):
    ys, xs = np.nonzero(eye[:, off:off + W // 2])
    xs = xs + off
    dv = dd[ys, xs]
    i = int(np.argmin(dv))
    cy, cx = int(ys[i]), int(xs[i])
    ang = np.degrees(np.arctan2(cx - xs, cy - ys))
    down = np.abs(np.abs(ang) - 180) <= 30
    col = eye[:, cx]
    below = np.nonzero(col[cy:])[0]
    lid = cy + int(below.max()) if len(below) else cy  # lowest visible eye px straight down
    colv = dd[cy:lid + 1, cx]
    e = {"centre_px": [cx, cy], "down30_px": {}, "vertical_gap_px": {}}
    for R in range(114, 127, 2):
        e["down30_px"][R] = int((dv[down] > R).sum())
        e["vertical_gap_px"][R] = int((colv > R).sum())
    res["eyes"].append(e)
print("EYE_SHOW " + json.dumps(res))
