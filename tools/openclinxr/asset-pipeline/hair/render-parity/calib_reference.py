#!/usr/bin/env python3
"""A23 S3/G4 calibration pair (Cycles side): neutral diffuse card + chrome/
grey spheres in the studio HDRI world, matched to the three.js parity
calib captures (swatchCard white 0.35 m at the camera target facing the
camera; calib spheres r=0.035 m at target-0.10*fwd +/- 0.14*right).

Renders per camera: card (AgX PNG16 + linear EXR) and spheres (AgX PNG16 +
linear EXR), CPU, 64 spp, seed 0, no denoise/adaptive. Card/sphere
geometry is put in Blender space via (x,-z,y) from the three-space camera.
Also records the HDRI brightest texel (Blender convention) in the manifest.
"""
import argparse, hashlib, json, math, sys, time
from pathlib import Path
import bpy
from mathutils import Matrix, Vector


def log(m):
    print(m, flush=True)


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def to_blender(pt):
    return Vector((pt[0], -pt[2], pt[1]))


def lookat_matrix(loc, target, up=Vector((0, 0, 1))):
    fwd = (target - loc).normalized(); z = -fwd
    x = up.cross(z)
    if x.length < 1e-9:
        x = Vector((1, 0, 0))
    x.normalize(); y = z.cross(x).normalized()
    return Matrix(((x.x, y.x, z.x, loc.x), (x.y, y.y, z.y, loc.y), (x.z, y.z, z.z, loc.z), (0, 0, 0, 1)))


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--hdri", required=True)
    p.add_argument("--cameras", required=True)
    p.add_argument("--camera", default="head_rear34")
    p.add_argument("--out", required=True)
    p.add_argument("--samples", type=int, default=64)
    args = p.parse_args(argv)
    import numpy as np

    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    cams_doc = json.load(open(args.cameras))
    rec = cams_doc["cameras"][args.camera]
    w, h = rec.get("resolution", [1280, 1000]); vfov = rec["vfovDeg"]
    pos3 = rec["position"]; tgt3 = rec["target"]
    # three-space camera basis (for sphere centres, shared with driver math)
    pos = np.array(pos3, float); tgt = np.array(tgt3, float); up = np.array(rec.get("up", [0, 1, 0]), float)
    fwd = tgt - pos; fwd = fwd / np.linalg.norm(fwd)
    right = np.cross(fwd, up); right = right / np.linalg.norm(right)
    base = tgt - fwd * 0.10
    chrome3 = (base - right * 0.14).tolist(); grey3 = (base + right * 0.14).tolist()

    bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete(use_global=False)
    sc = bpy.context.scene
    world = bpy.data.worlds.new("A23_CALIB_WORLD"); sc.world = world; world.use_nodes = True
    nt = world.node_tree; bg = nt.nodes.get("Background")
    tex = nt.nodes.new("ShaderNodeTexEnvironment")
    tex.image = bpy.data.images.load(str(args.hdri))
    coord = nt.nodes.new("ShaderNodeTexCoord"); mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Rotation"].default_value = (0, 0, 0)
    nt.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
    nt.links.new(tex.outputs["Color"], bg.inputs["Color"]); bg.inputs["Strength"].default_value = 1.0

    brightest = {}
    try:
        img = tex.image; iw, ih = img.size
        px = np.array(img.pixels[:], dtype=np.float64).reshape(-1, 4)
        lum = px[:, 0] * 0.2126 + px[:, 1] * 0.7152 + px[:, 2] * 0.0722
        bi = int(np.argmax(lum))
        brightest = {"col": int(bi % iw), "rowFromBottom": int(bi // iw), "rowTop": int(ih - 1 - bi // iw), "lum": float(lum[bi]), "width": iw, "height": ih}
        log(f"HDRI_BRIGHTEST {brightest}")
    except Exception as e:
        brightest = {"error": repr(e)}

    sc.render.engine = "CYCLES"; sc.cycles.device = "CPU"
    sc.cycles.use_adaptive_sampling = False; sc.cycles.use_denoising = False
    sc.cycles.samples = int(args.samples); sc.cycles.seed = 0
    sc.render.film_transparent = False
    vs = sc.view_settings; vs.view_transform = "AgX"; vs.look = "None"; vs.exposure = 0.0; vs.gamma = 1.0
    sc.display_settings.display_device = "sRGB"
    sc.render.resolution_x, sc.render.resolution_y = w, h; sc.render.resolution_percentage = 100

    cd = bpy.data.cameras.new(args.camera); cd.sensor_fit = "VERTICAL"; cd.sensor_width = 36.0; cd.sensor_height = 24.0
    cd.lens = (cd.sensor_height / 2.0) / math.tan(math.radians(vfov / 2.0))
    cd.clip_start = rec.get("near", 0.02); cd.clip_end = rec.get("far", 100.0)
    co = bpy.data.objects.new(args.camera, cd); sc.collection.objects.link(co)
    co.matrix_world = lookat_matrix(to_blender(pos3), to_blender(tgt3))
    sc.camera = co; bpy.context.view_layer.update()

    def principled(name, base_rgb, metallic, roughness):
        m = bpy.data.materials.new(name); m.use_nodes = True
        bs = m.node_tree.nodes.get("Principled BSDF")
        bs.inputs["Base Color"].default_value = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
        bs.inputs["Metallic"].default_value = float(metallic)
        bs.inputs["Roughness"].default_value = float(roughness)
        return m

    timings = {}
    def render_pair(stem, hide_objs):
        for o in hide_objs:
            o.hide_render = True
        bpy.context.view_layer.update()
        t0 = time.time(); bpy.ops.render.render(); dt = time.time() - t0
        timings[stem] = dt
        sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGB"; sc.render.image_settings.color_depth = "16"
        bpy.data.images["Render Result"].save_render(str(out / f"{stem}.png"))
        sc.render.image_settings.file_format = "OPEN_EXR"; sc.render.image_settings.color_depth = "32"
        bpy.data.images["Render Result"].save_render(str(out / f"{stem}.exr"))
        for o in hide_objs:
            o.hide_render = False
        log(f"CALIB {stem} {dt:.1f}s")

    # diffuse card: 0.35 m plane at target facing camera (white, roughness 1)
    bpy.ops.mesh.primitive_plane_add(size=0.35, location=to_blender(tgt3))
    card = bpy.context.active_object; card.name = "A23_DIFFUSE_CARD"
    card.data.materials.append(principled("A23_CARD_WHITE", (1, 1, 1), 0.0, 1.0))
    card.rotation_euler = (to_blender(pos3) - to_blender(tgt3)).to_track_quat("Z", "Y").to_euler()
    card.update_tag(); bpy.context.view_layer.update()

    # spheres r=0.035: chrome (metallic1 rough0 white), grey (0.18 linear rough0.5)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.035, segments=64, ring_count=32, location=to_blender(chrome3))
    chrome = bpy.context.active_object; chrome.name = "A23_CHROME"
    chrome.data.materials.append(principled("A23_CHROME_MAT", (1, 1, 1), 1.0, 0.0))
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.035, segments=64, ring_count=32, location=to_blender(grey3))
    grey = bpy.context.active_object; grey.name = "A23_GREY"
    grey.data.materials.append(principled("A23_GREY_MAT", (0.18, 0.18, 0.18), 0.0, 0.5))

    render_pair("card", [chrome, grey])
    render_pair("spheres", [card])

    manifest = {
        "camera": args.camera, "threePosition": pos3, "threeTarget": tgt3, "vfovDeg": vfov,
        "resolution": [w, h],
        "hdri": str(args.hdri), "hdriSha256": sha256_file(args.hdri),
        "hdriBrightestBlender": brightest,
        "card": {"sizeM": 0.35, "baseColorLinear": [1, 1, 1], "roughness": 1.0, "metallic": 0.0, "centerThree": tgt3},
        "spheres": {"radiusM": 0.035, "chromeCenterThree": [float(v) for v in chrome3], "greyCenterThree": [float(v) for v in grey3],
                    "chrome": "metallic1 roughness0 white", "grey": "baseColor 0.18 linear roughness0.5"},
        "samples": int(args.samples), "seed": 0, "device": "CPU", "denoiser": "off", "adaptiveSampling": False,
        "viewTransform": "AgX", "exposure": 0.0, "timingsSeconds": timings,
        "blenderVersion": bpy.app.version_string,
    }
    json.dump(manifest, open(out / "manifest.json", "w"), indent=1)
    log(f"WROTE {out/'manifest.json'}")


main()
