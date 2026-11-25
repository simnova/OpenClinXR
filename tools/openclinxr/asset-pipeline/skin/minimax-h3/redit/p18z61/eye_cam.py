"""Item 18z61: front orthographic eye-band camera on a shipped GLB (Blender, Cycles).

  blender -b --factory-startup --python eye_cam.py -- --glb <glb> --out <png> --mode measure|beauty [--res 3000]

measure: the eye material emits a code image (R = UV distance from the nearer iris centre in texture px / 256,
G = 1 as the eye flag), every other material emits black, lash/brow materials are transparent; 1 spp, box filter
0.01 px, EXR read back in-script. Per eye, the iris centre is the visible eye pixel with the smallest d; prints the
largest visible d in the up sector (image angle within +-20 deg of vertical above the centre) and the down sector.
That up-sector d is the smallest iris radius that leaves no sclera visible above the iris.
beauty: the GLB's own materials, a soft key plus grey world, 128 spp, for 1:1 grading.
"""
import json
import math
import sys

import bpy
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
opt = dict(zip(argv[::2], argv[1::2]))
GLB, OUT, MODE, RES = opt["--glb"], opt["--out"], opt["--mode"], int(opt.get("--res", 3000))
CENTRES = [(296.9, 723.9), (722.7, 302.5)]  # px-top on the 1024 eye texture (vitruvian_eye_resample.DST_CENTRES)
TRANSPARENT = ("lash", "brow")

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=GLB)
sc = bpy.context.scene


def eye_material():
    for m in bpy.data.materials:
        if "eye" not in m.name.lower() or not m.use_nodes:
            continue
        for n in m.node_tree.nodes:
            if n.type == "TEX_IMAGE" and n.image and ("iris" in n.image.name.lower() or "eye" in n.image.name.lower()):
                return m
    raise RuntimeError("no eye material with an iris/eye image")


EYE = eye_material()
eye_objs = [o for o in sc.objects if o.type == "MESH" and any(s.material == EYE for s in o.material_slots)]
dg = bpy.context.evaluated_depsgraph_get()
pts = []
for o in eye_objs:
    ev = o.evaluated_get(dg)
    me = ev.to_mesh()
    pts += [ev.matrix_world @ v.co for v in me.vertices]
    ev.to_mesh_clear()
pts = np.array([tuple(p) for p in pts])
lo, hi = pts.min(0), pts.max(0)
mid = (lo + hi) / 2
body = np.array([tuple(o.matrix_world @ Vector(c)) for o in sc.objects if o.type == "MESH" for c in o.bound_box])
front = 1.0 if mid[1] > body[:, 1].mean() else -1.0  # eyes sit forward of the body centre on y
cam_d = bpy.data.cameras.new("cam")
cam_d.type = "ORTHO"
span = hi[0] - lo[0]
cam_d.ortho_scale = span * 1.6
cam = bpy.data.objects.new("cam", cam_d)
sc.collection.objects.link(cam)
cam.location = (mid[0], mid[1] + front * 0.6, mid[2])
cam.rotation_euler = (math.pi / 2, 0, 0 if front < 0 else math.pi)
cam_d.clip_end = 2.0
sc.camera = cam
sc.render.engine = "CYCLES"
sc.render.resolution_x = RES
sc.render.resolution_y = int(RES * 0.4)
sc.render.resolution_percentage = 100
sc.view_settings.view_transform = "Standard"


def emission(mat, colour_node_setup):
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    colour_node_setup(nt, out)


if MODE == "measure":
    W = 1024
    yy, xx = np.mgrid[0:W, 0:W].astype(np.float64)
    d = np.min([np.hypot(xx - cx, yy - cy) for cx, cy in CENTRES], axis=0)
    px = np.zeros((W, W, 4), np.float32)
    px[..., 0] = d / 256.0
    px[..., 1] = 1.0
    px[..., 3] = 1.0
    img = bpy.data.images.new("code", W, W, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    img.pixels[:] = px[::-1].ravel()  # Blender rows run bottom-up

    def eye_setup(nt, out):
        uv = nt.nodes.new("ShaderNodeUVMap")
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image, t.interpolation = img, "Closest"
        e = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(uv.outputs["UV"], t.inputs["Vector"])
        nt.links.new(t.outputs["Color"], e.inputs["Color"])
        nt.links.new(e.outputs[0], out.inputs["Surface"])

    def black(nt, out):
        e = nt.nodes.new("ShaderNodeEmission")
        e.inputs["Color"].default_value = (0, 0, 0, 1)
        nt.links.new(e.outputs[0], out.inputs["Surface"])

    def clear(nt, out):
        nt.links.new(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], out.inputs["Surface"])

    for m in list(bpy.data.materials):
        emission(m, eye_setup if m == EYE else clear if any(k in m.name.lower() for k in TRANSPARENT) else black)
    sc.cycles.samples = 1
    sc.cycles.use_denoising = False
    sc.cycles.filter_width = 0.01
    sc.cycles.max_bounces = 0
    sc.cycles.transparent_max_bounces = 16
    sc.view_settings.view_transform = "Raw"
    sc.render.image_settings.file_format = "OPEN_EXR"
    sc.render.filepath = OUT
    bpy.ops.render.render(write_still=True)
    r = bpy.data.images.load(OUT)
    a = np.array(r.pixels[:], np.float32).reshape(r.size[1], r.size[0], 4)[::-1]  # top-down
    eye = a[..., 1] > 0.5
    dd = a[..., 0] * 256.0
    H, Wd = eye.shape
    res = {"glb": GLB, "res": [Wd, H], "eyes": []}
    for off in (0, Wd // 2):
        ys, xs = np.nonzero(eye[:, off:off + Wd // 2])
        xs = xs + off
        dv = dd[ys, xs]
        i = int(np.argmin(dv))
        cy, cx = ys[i], xs[i]
        ang = np.degrees(np.arctan2(cx - xs, cy - ys))  # 0 = straight up in the image
        up = np.abs(ang) <= 20
        down = np.abs(np.abs(ang) - 180) <= 20
        sector = {f"{k}{w}": round(float(dv[np.abs(np.abs(ang) - c) <= w].max()), 2)
                  for k, c in (("up", 0), ("down", 180)) for w in (3, 10, 20, 30)}
        res["eyes"].append({"centre_px": [int(cx), int(cy)], "centre_d": round(float(dv[i]), 2), **sector,
                            "up_max_d": round(float(dv[up].max()), 2), "down_max_d": round(float(dv[down].max()), 2),
                            "visible_px": int(len(xs))})
    print("EYE_MEASURE " + json.dumps(res))
else:
    w = bpy.data.worlds.new("w")
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.5, 0.5, 0.5, 1)
    w.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.35
    sc.world = w
    ld = bpy.data.lights.new("key", "AREA")
    # key 0.3 m (was 0.6, item 18z80): the 0.6 box drew a pale square over the upper iris; --key-size/--key-z probe
    ld.energy, ld.size = 12.0, float(opt.get("--key-size", 0.3))
    key = bpy.data.objects.new("key", ld)
    sc.collection.objects.link(key)
    key.location = (mid[0] + 0.25, mid[1] + front * 0.9, mid[2] + float(opt.get("--key-z", 0.35)))
    key.rotation_euler = (Vector(mid) - key.location).to_track_quat("-Z", "Y").to_euler()
    # item 18z83 probes on the mpfb_skin_ body: --body-subdiv N (Catmull-Clark at render), --terminator X
    # (Cycles shadow terminator geometry offset)
    for o in sc.objects:
        if o.type == "MESH" and any(s.material and s.material.name.lower().startswith("mpfb_skin_")
                                    for s in o.material_slots):
            if int(opt.get("--body-subdiv", 0)):
                mod = o.modifiers.new("probe_subdiv", "SUBSURF")
                mod.levels = mod.render_levels = int(opt["--body-subdiv"])
            if "--terminator" in opt:
                o.shadow_terminator_geometry_offset = float(opt["--terminator"])
    sc.cycles.samples = 128
    sc.cycles.use_denoising = False
    sc.render.image_settings.file_format = "PNG"
    sc.render.filepath = OUT
    bpy.ops.render.render(write_still=True)
    print("EYE_BEAUTY " + OUT)
