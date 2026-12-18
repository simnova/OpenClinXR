#!/usr/bin/env python3
"""A24 S4: ONE identical Blender OCIO AgX display transform for both engines.

Applies Blender's AgX view transform (look None, exposure 0, gamma 1, sRGB
display device) to scene-linear inputs from BOTH renderers and writes PNG16:
  - Cycles: native linear EXR files loaded directly.
  - three.js: scene-linear RGBA half-float .halfbin frames loaded as raw
    float images (top-origin rows flipped to Blender bottom-origin), no
    intermediate EXR (channel naming in third-party EXR writers is unsafe).
The A23 per-engine display PNGs did NOT satisfy this requirement; A24 sheets
and display-domain measurements use only outputs of this script.

Usage:
  Blender -b --factory-startup --python common_display.py -- --jobs jobs.json
jobs.json: [{"input": path, "kind": "exr"|"halfbin", "width": W, "height": H,
             "output": pngPath}, ...]   (width/height only for halfbin)
"""
import argparse, json, sys, time
from pathlib import Path
import bpy


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--jobs", required=True)
    args = ap.parse_args(argv)
    import numpy as np

    jobs = json.load(open(args.jobs))
    sc = bpy.context.scene
    vs = sc.view_settings
    vs.view_transform = "AgX"
    vs.look = "None"
    vs.exposure = 0.0
    vs.gamma = 1.0
    sc.display_settings.display_device = "sRGB"
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGB"
    sc.render.image_settings.color_depth = "16"
    t0 = time.time()
    for job in jobs:
        out = Path(job["output"])
        out.parent.mkdir(parents=True, exist_ok=True)
        if job["kind"] == "exr":
            img = bpy.data.images.load(str(job["input"]))
        elif job["kind"] == "halfbin":
            w, h = int(job["width"]), int(job["height"])
            a = np.fromfile(job["input"], dtype="<f2").reshape(h, w, 4).astype(np.float32)
            a = np.flipud(a).copy()
            img = bpy.data.images.new("A24_COMMON", w, h, alpha=True, float_buffer=True)
            try:
                img.colorspace_settings.name = "Non-Color"
            except Exception as e:
                print(f"WARN colorspace set failed: {e}", flush=True)
            img.pixels.foreach_set(a.ravel().tolist())
            img.update()
        else:
            raise ValueError(f"unknown job kind {job['kind']}")
        img.save_render(str(out), scene=sc)
        print(f"COMMON {job.get('tag', job['input'])} -> {out} ({img.size[0]}x{img.size[1]})", flush=True)
        bpy.data.images.remove(img)
    print(f"COMMON_ALL_DONE {len(jobs)} jobs in {time.time()-t0:.1f}s", flush=True)


main()
