#!/usr/bin/env python3
"""A25 S1: ONE identical Blender OCIO AgX display transform for both engines.

Both input paths construct / load a scene-linear float image and save it
through the SAME scene view settings (AgX / look None / exposure 0 /
gamma 1 / sRGB display):

  - Cycles: native linear EXR files loaded directly.
  - three.js / averaged arrays: top-origin linear RGBA data (`.halfbin`
    RGBA half-float, or `.npy` float RGB/RGBA) built into a float image
    with opaque alpha.

Every image is explicitly assigned the installed scene-linear RGB
colour-space identifier before saving. The A24 revision set the three.js
images to "Non-Color", which bypassed the display transform entirely
(the saved PNGs were raw linear RGB rounded to PNG16); that behaviour is
refused here: scene-linear assignment is asserted by readback for every
job, and the recorded identifier is written to a manifest sidecar.

Usage:
  Blender -b --factory-startup --python common_display.py -- --jobs jobs.json
jobs.json: [{"input": path, "kind": "exr"|"halfbin"|"npy", "width": W,
             "height": H, "output": pngPath, "tag": ...}, ...]
(width/height required for halfbin; npy carries its own shape.)
"""
import argparse, hashlib, json, sys, time
from pathlib import Path
import bpy

SCENE_LINEAR_CANDIDATES = [
    "Linear Rec.709",
    "scene_linear",
    "Linear Rec.2020",
]


def scene_linear_name_for(probe_img=None):
    """Return the installed scene-linear colour-space name.

    Prefer the identifier Blender itself assigned to a loaded linear EXR
    (probe_img); otherwise probe the candidate list on a scratch image.
    Fail loudly on any unsupported configuration.
    """
    if probe_img is not None:
        name = probe_img.colorspace_settings.name
        if name and name != "Non-Color" and "inear" in name:
            return name
    scratch = bpy.data.images.new("A25_CS_PROBE", 1, 1, alpha=False, float_buffer=True)
    try:
        for cand in SCENE_LINEAR_CANDIDATES:
            try:
                scratch.colorspace_settings.name = cand
            except Exception:
                continue
            if scratch.colorspace_settings.name == cand:
                return cand
        raise RuntimeError(
            "no installed scene-linear RGB colour space found "
            f"(probe readbacks unavailable; candidates={SCENE_LINEAR_CANDIDATES}) — refusing")
    finally:
        bpy.data.images.remove(scratch)


def assign_scene_linear(img, name):
    img.colorspace_settings.name = name
    got = img.colorspace_settings.name
    if got != name:
        raise RuntimeError(f"scene-linear assignment failed: wanted {name!r}, read back {got!r} — refusing")
    if got == "Non-Color":
        raise RuntimeError("image is Non-Color (display transform bypass) — refusing")


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--jobs", required=True)
    args = ap.parse_args(argv)
    import numpy as np

    jobs = json.load(open(args.jobs))
    if not jobs:
        raise RuntimeError("empty jobs list — refusing")
    sc = bpy.context.scene
    vs = sc.view_settings
    vs.view_transform = "AgX"
    vs.look = "None"
    vs.exposure = 0.0
    vs.gamma = 1.0
    sc.display_settings.display_device = "sRGB"
    # Readback assertion: fail on unsupported configuration rather than
    # silently falling back to a different transform.
    assert vs.view_transform == "AgX", f"view_transform readback {vs.view_transform!r} != AgX — refusing"
    assert vs.look == "None", f"look readback {vs.look!r} != None — refusing"
    assert float(vs.exposure) == 0.0 and float(vs.gamma) == 1.0, "exposure/gamma readback drift — refusing"
    assert sc.display_settings.display_device == "sRGB", "display device readback drift — refusing"
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGB"
    sc.render.image_settings.color_depth = "16"

    # Resolve the scene-linear identifier once: from the first EXR job's
    # own loaded colorspace when available, else by probing candidates.
    linear_name = None
    for job in jobs:
        if job["kind"] == "exr":
            probe = bpy.data.images.load(str(job["input"]))
            linear_name = scene_linear_name_for(probe)
            bpy.data.images.remove(probe)
            break
    if linear_name is None:
        linear_name = scene_linear_name_for(None)
    print(f"COMMON_SCENE_LINEAR colorspace={linear_name!r}", flush=True)

    settings_record = {
        "viewTransform": vs.view_transform, "look": vs.look,
        "exposure": float(vs.exposure), "gamma": float(vs.gamma),
        "displayDevice": sc.display_settings.display_device,
        "sceneLinearColorspace": linear_name,
        "blenderVersion": bpy.app.version_string,
    }

    records = []
    t0 = time.time()
    for idx, job in enumerate(jobs):
        out = Path(job["output"])
        out.parent.mkdir(parents=True, exist_ok=True)
        if job["kind"] == "exr":
            img = bpy.data.images.load(str(job["input"]))
            assign_scene_linear(img, linear_name)
        elif job["kind"] in ("halfbin", "npy"):
            w = h = None
            if job["kind"] == "halfbin":
                w, h = int(job["width"]), int(job["height"])
                a = np.fromfile(job["input"], dtype="<f2").reshape(h, w, 4).astype(np.float32)
            else:
                a = np.load(job["input"]).astype(np.float32)
                if a.ndim == 2:
                    a = a[:, :, None]
                h, w = int(a.shape[0]), int(a.shape[1])
                if a.shape[2] == 3:
                    a = np.concatenate([a, np.ones((h, w, 1), dtype=np.float32)], axis=2)
                elif a.shape[2] != 4:
                    raise ValueError(f"npy job {job.get('tag')} shape {a.shape} not RGB/RGBA — refusing")
            if not np.isfinite(a).all():
                raise ValueError(f"non-finite linear values in {job.get('tag')} — refusing")
            # Opaque alpha, HDR preserved until the display transform.
            a = a.copy()
            a[:, :, 3] = 1.0
            # Top-origin rows -> Blender bottom-origin pixel order.
            a = np.flipud(a).copy()
            img = bpy.data.images.new(f"A25_COMMON_{idx}", w, h, alpha=True, float_buffer=True)
            assign_scene_linear(img, linear_name)
            img.pixels.foreach_set(a.ravel().tolist())
            img.update()
            got = img.colorspace_settings.name
            if got != linear_name:
                raise RuntimeError(f"tag={job.get('tag')} colorspace drift after pixel set: {got!r} — refusing")
        else:
            raise ValueError(f"unknown job kind {job['kind']}")
        img.save_render(str(out), scene=sc)
        rec = {
            "tag": job.get("tag", job["input"]), "input": str(job["input"]),
            "kind": job["kind"], "output": str(out),
            "imageColorspace": img.colorspace_settings.name,
            "size": [int(img.size[0]), int(img.size[1])],
            "sha256": hashlib.sha256(out.read_bytes()).hexdigest(),
        }
        records.append(rec)
        print(f"COMMON {rec['tag']} -> {out} ({img.size[0]}x{img.size[1]}) "
              f"colorspace={img.colorspace_settings.name!r}", flush=True)
        bpy.data.images.remove(img)
    manifest_path = Path(args.jobs).with_suffix(".common-manifest.json")
    json.dump({"settings": settings_record, "jobs": records}, open(manifest_path, "w"), indent=1)
    print(f"COMMON_MANIFEST {manifest_path}", flush=True)
    print(f"COMMON_ALL_DONE {len(jobs)} jobs in {time.time()-t0:.1f}s", flush=True)


main()
