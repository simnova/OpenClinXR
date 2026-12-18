#!/usr/bin/env python3
"""A32 S2: neutral diffuse probe for the three.js -> Cycles clinic light mapping.

Runs inside Blender (--python). Renders a 0.5-albedo diffuse plane under each
synthetic frozen light alone (through cycles_reference.build_clinic_world_and_lights)
and compares centre radiance with the analytic three.js expectation:
  directional: L = albedo/pi * I * color * max(dot(N, -d), 0)
  point:       L = albedo/pi * I * color / dist^2      (decay=2)
  hemisphere:  L = albedo/pi * I * mix(ground, sky, 0.5+0.5*N.up)
No fitted multipliers: ratio ~1 validates the documented conversion.
Usage:
  Blender -b --factory-startup --python a32-light-probe.py -- OUT.json
"""
import importlib.util, json, math, sys
from pathlib import Path
import bpy
from mathutils import Vector
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
out_path = argv[0] if argv else "a32-light-probe.json"
here = Path(__file__).resolve().parent if "__file__" in globals() else Path.cwd() / "tools/openclinxr/asset-pipeline/hair/render-parity"
ref_path = here / "cycles_reference.py"
spec = importlib.util.spec_from_file_location("a32_cycles_reference", str(ref_path))
ref = importlib.util.module_from_spec(spec); spec.loader.exec_module(ref)

ALBEDO = 0.5


def clear_scene():
    bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.cameras, bpy.data.lights, bpy.data.worlds):
        for x in list(coll):
            try:
                coll.remove(x)
            except Exception:
                pass


def make_plane(flip=False):
    mat = bpy.data.materials.new("PROBE_DIFFUSE"); mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (ALBEDO, ALBEDO, ALBEDO, 1.0)
    bsdf.inputs["Roughness"].default_value = 1.0
    me = bpy.data.meshes.new("probe_plane")
    me.from_pydata([(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0)], [], [(0, 1, 2, 3)])
    me.update()
    for p in me.polygons:
        p.use_smooth = False
    if flip:
        for p in me.polygons:
            p.flip()
        me.update()
    ob = bpy.data.objects.new("probe_plane", me); bpy.context.scene.collection.objects.link(ob)
    me.materials.append(mat)
    return ob


def render_centre(lights, flip=False):
    clear_scene()
    sc = bpy.context.scene
    make_plane(flip)
    world, conversion = ref.build_clinic_world_and_lights(sc, lights)
    sc.render.engine = "CYCLES"; sc.cycles.device = "CPU"
    sc.cycles.samples = 32; sc.cycles.seed = 0; sc.cycles.use_denoising = False
    sc.cycles.use_adaptive_sampling = False
    vs = sc.view_settings; vs.view_transform = "Standard"; vs.look = "None"; vs.exposure = 0.0; vs.gamma = 1.0
    sc.display_settings.display_device = "sRGB"
    cd = bpy.data.cameras.new("probe_cam"); cd.type = "ORTHO"; cd.ortho_scale = 0.4
    co = bpy.data.objects.new("probe_cam", cd); sc.collection.objects.link(co)
    if flip:
        # down-facing plane: camera below looking up (+Z world)
        co.location = (0, 0, -2.0)
        co.rotation_euler = (math.pi, 0, 0)
    else:
        co.location = (0, 0, 2.0)
        co.rotation_euler = (0, 0, 0)  # identity: camera looks along world -Z, at the plane
    sc.camera = co
    sc.render.resolution_x = 256; sc.render.resolution_y = 256; sc.render.resolution_percentage = 100
    sc.render.use_border = False
    bpy.ops.render.render()
    # A23 finding: Render Result .pixels can be empty after render() in this
    # build — save an EXR and reload it (verified readable there).
    import tempfile, os
    tmp_exr = os.path.join(tempfile.gettempdir(), f"a32probe_{name if False else 'x'}.exr")
    sc.render.image_settings.file_format = "OPEN_EXR"; sc.render.image_settings.color_depth = "32"
    bpy.data.images["Render Result"].save_render(tmp_exr)
    img = bpy.data.images.load(tmp_exr)
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float64).reshape(h, w, 4)
    bpy.data.images.remove(img)
    c = px[h // 2 - 2:h // 2 + 2, w // 2 - 2:w // 2 + 2, :3].reshape(-1, 3).mean(axis=0)
    return [float(x) for x in c], conversion


def expected_dir(spec_lt, normal_three=(0, 1, 0)):
    pos = np.array(spec_lt["worldPosition"], float); tgt = np.array(spec_lt.get("targetWorldPosition", [0, 0, 0]), float)
    d = tgt - pos; d = d / np.linalg.norm(d)
    n = np.array(normal_three, float)
    cosv = max(float(np.dot(n, -d)), 0.0)
    return ALBEDO / math.pi * float(spec_lt["intensity"]) * np.array(spec_lt["color"], float) * cosv


def expected_point(spec_lt, at=(0.0, 0.0, 0.0)):
    pos = np.array(spec_lt["worldPosition"], float); p = np.array(at, float)
    dist = float(np.linalg.norm(pos - p))
    return ALBEDO / math.pi * float(spec_lt["intensity"]) * np.array(spec_lt["color"], float) / (dist ** 2)


def expected_hemi(spec_lt, normal_three=(0, 1, 0)):
    n = np.array(normal_three, float); up = np.array([0.0, 1.0, 0.0])
    f = 0.5 + 0.5 * float(np.dot(n, up))
    mix = (1 - f) * np.array(spec_lt["groundColor"], float) + f * np.array(spec_lt["color"], float)
    return ALBEDO / math.pi * float(spec_lt["intensity"]) * mix


CASES = []
DIR = {"type": "DirectionalLight", "name": "probe-dir", "intensity": 1.7, "color": [1.0, 0.8, 0.6],
       "worldPosition": [2.0, 3.0, 1.0], "targetWorldPosition": [0.0, 0.0, 0.0]}
POINT = {"type": "PointLight", "name": "probe-point", "intensity": 2.0, "color": [0.9, 0.8, 0.7],
         "worldPosition": [0.0, 0.5, 0.0], "distance": 0, "decay": 2}
HEMI = {"type": "HemisphereLight", "name": "probe-hemi", "intensity": 2.5, "color": [0.9, 0.85, 0.8],
        "groundColor": [0.6866853124288864] * 3, "worldPosition": [0, 1, 0]}

for name, lt, exp, flip in (
    ("directional_up", DIR, expected_dir(DIR), False),
    ("point_above", POINT, expected_point(POINT), False),
    ("hemisphere_up", HEMI, expected_hemi(HEMI, (0, 1, 0)), False),
    ("hemisphere_down", HEMI, expected_hemi(HEMI, (0, -1, 0)), True),
):
    got, conversion = render_centre([lt], flip)
    exp_list = [float(x) for x in exp]
    ratios = [g / e if e > 1e-12 else None for g, e in zip(got, exp_list)]
    case = {"case": name, "expectedCentreRadiance": exp_list, "measuredCentreRadiance": got,
            "ratio": ratios, "meanRatio": float(np.mean([r for r in ratios if r is not None])),
            "conversion": conversion["lights"][0] if conversion["lights"] else None,
            "unsupported": conversion["unsupported"]}
    CASES.append(case)
    print(f"PROBE {name} expected={exp_list} got={got} ratios={ratios}", flush=True)

report = {"albedo": ALBEDO, "cases": CASES,
          "pass": all(abs(c["meanRatio"] - 1.0) <= 0.10 for c in CASES)}
Path(out_path).write_text(json.dumps(report, indent=1) + "\n")
print("WROTE", out_path, "PASS", report["pass"], flush=True)
