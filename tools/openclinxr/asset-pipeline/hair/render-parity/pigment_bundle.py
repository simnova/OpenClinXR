#!/usr/bin/env python3
"""A24 S2: pigment-semantics bundle renders in Cycles.

Dense curved multilayer native-fibre bundle (geometry from --bundle-points
.npy, generated deterministically by the E-local make_bundle.py) with a
matte neutral backing, the fixed neutral Sun control plus the studio HDRI
world (strength 1, same file as the full-head reference), and a diffuse
card of the corresponding linear colour on the backing plane.

For each material record (nurse / robert / synthetic dark control) renders:
  - ABSORPTION parametrisation with the record sigmaA
  - COLOR (direct reflectance) parametrisation with the record linear RGB
both CHIANG, roughness/radial 0.3, IOR 1.55, tilt 2deg, coat 0, no random
colour/roughness variation. Plus per-record card-only renders (bundle
hidden) and (optional) seed repeats. One shared coverage mask render
(white emission fibres, black backing) defines the bundle domain.

Outputs per config: linear EXR + AgX PNG; manifest.json with both
parametrization readbacks (active socket evidence) and the records.

Usage:
  Blender -b --factory-startup --python pigment_bundle.py -- \
    --hdri studio.hdr --bundle-points pts.npy --bundle-radius rad.npy \
    --materials materials.json --out DIR [--samples 192] [--seeds 0,1]
materials.json: [{"name": "nurse", "record": {...record...}}, ...]
"""
import argparse, hashlib, json, math, sys, time
from pathlib import Path
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent) if "__file__" in dir() else "")
import fibre_material as fm


def log(m):
    print(m, flush=True)


def sha256_file(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def lookat(loc, target, up=Vector((0, 0, 1))):
    fwd = (target - loc).normalized()
    z = -fwd
    x = up.cross(z)
    if x.length < 1e-9:
        x = Vector((1, 0, 0))
    x.normalize()
    y = z.cross(x).normalized()
    return Matrix(((x.x, y.x, z.x, loc.x), (x.y, y.y, z.y, loc.y), (x.z, y.z, z.z, loc.z), (0, 0, 0, 1)))


def set_in(node, name, val):
    for i in node.inputs:
        if i.name == name:
            i.default_value = val
            return
    raise KeyError(name)


def get_in(node, name):
    for i in node.inputs:
        if i.name == name:
            v = i.default_value
            return [float(x) for x in v] if hasattr(v, "__len__") else float(v)
    raise KeyError(name)


def hair_material(name, mode, rec):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    outn = nt.nodes.new("ShaderNodeOutputMaterial")
    hb = nt.nodes.new("ShaderNodeBsdfHairPrincipled")
    hb.model = "CHIANG"
    hb.parametrization = mode
    sigma = rec["absorptionSigmaA"]
    lin = rec["linearReflectance"]
    # Set BOTH sockets; only the parametrized one is active (readback proves it).
    set_in(hb, "Absorption Coefficient", (sigma[0], sigma[1], sigma[2]))
    set_in(hb, "Color", (lin[0], lin[1], lin[2], 1.0))
    set_in(hb, "Roughness", float(rec["roughnessLongitudinal"]))
    set_in(hb, "Radial Roughness", float(rec["roughnessAzimuthal"]))
    set_in(hb, "Coat", float(rec["coat"]))
    set_in(hb, "IOR", float(rec["ior"]))
    set_in(hb, "Aspect Ratio", 0.85)
    set_in(hb, "Offset", float(rec["cuticleTiltRad"]))
    for opt in ("Random Color", "Random Roughness", "Random"):
        try:
            set_in(hb, opt, 0.0)
        except KeyError:
            pass
    try:
        set_in(hb, "Tint", (1.0, 1.0, 1.0, 1.0))
    except Exception:
        pass
    nt.links.new(hb.outputs["BSDF"], outn.inputs["Surface"])
    readback = {
        "parametrization": hb.parametrization,
        "absorptionCoefficient": get_in(hb, "Absorption Coefficient"),
        "color": get_in(hb, "Color"),
        "roughness": get_in(hb, "Roughness"),
        "radialRoughness": get_in(hb, "Radial Roughness"),
        "ior": get_in(hb, "IOR"),
        "offsetRad": get_in(hb, "Offset"),
        "coat": get_in(hb, "Coat"),
    }
    assert hb.parametrization == mode, f"parametrization {hb.parametrization} != requested {mode}"
    return m, readback


def diffuse_material(name, rgb_linear):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bs = m.node_tree.nodes.get("Principled BSDF")
    bs.inputs["Base Color"].default_value = (rgb_linear[0], rgb_linear[1], rgb_linear[2], 1.0)
    bs.inputs["Roughness"].default_value = 1.0
    return m


def emission_material(name, rgb):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes.get("Principled BSDF")
    if b:
        nt.nodes.remove(b)
    e = nt.nodes.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
    e.inputs["Strength"].default_value = 1.0
    nt.links.new(e.outputs["Emission"], nt.nodes.get("Material Output").inputs["Surface"])
    return m


def plane(name, size, loc, rot):
    bpy.ops.mesh.primitive_plane_add(size=size, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    return o


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--hdri", required=True)
    p.add_argument("--bundle-points", required=True)
    p.add_argument("--bundle-radius", required=True)
    p.add_argument("--materials", required=True, help="json [{name, record}]")
    p.add_argument("--out", required=True)
    p.add_argument("--samples", type=int, default=192)
    p.add_argument("--seeds", default="0")
    p.add_argument("--size", type=int, default=512)
    # A25 matched-bundle controls (defaults preserve A24 behaviour).
    p.add_argument("--no-sun", action="store_true", help="omit the fixed neutral Sun control")
    p.add_argument("--hide-card", action="store_true", help="hide the diffuse colour card in beauty renders")
    p.add_argument("--backing-no-shadow", action="store_true",
                   help="backing plane casts no shadow (visible to camera, transparent to shadow rays) so it cannot occlude the HDRI for the fibres")
    p.add_argument("--abs-only", action="store_true", help="render ABSORPTION parametrisation only")
    p.add_argument("--fibre-stride", type=int, default=1, help="take every Nth fibre (single-layer fixture)")
    p.add_argument("--fibre-offset", type=int, default=0)
    args = p.parse_args(argv)
    import numpy as np

    t_all = time.time()
    out = Path(args.out)
    (out / "beauty").mkdir(parents=True, exist_ok=True)
    (out / "masks").mkdir(parents=True, exist_ok=True)
    mats_in = json.load(open(args.materials))
    records = {}
    for item in mats_in:
        records[item["name"]] = fm.validate_record(item["record"])
    pts = np.load(args.bundle_points).astype(np.float64)
    rad = np.load(args.bundle_radius).astype(np.float64)
    if args.fibre_stride > 1 or args.fibre_offset:
        if not (0 <= args.fibre_offset < args.fibre_stride):
            raise ValueError("--fibre-offset must be in [0, --fibre-stride)")
        pts = pts[args.fibre_offset::args.fibre_stride]
        rad = rad[args.fibre_offset::args.fibre_stride]
    n_fib, n_pts = pts.shape[0], pts.shape[1]

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    sc = bpy.context.scene
    world = bpy.data.worlds.new("A24_BUNDLE_WORLD")
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes.get("Background")
    tex = nt.nodes.new("ShaderNodeTexEnvironment")
    tex.image = bpy.data.images.load(str(args.hdri))
    coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    nt.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
    nt.links.new(tex.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 1.0

    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_adaptive_sampling = False
    sc.cycles.use_denoising = False
    sc.cycles.seed = 0
    sc.render.film_transparent = False
    vs = sc.view_settings
    vs.view_transform = "AgX"
    vs.look = "None"
    vs.exposure = 0.0
    vs.gamma = 1.0
    sc.display_settings.display_device = "sRGB"
    sc.render.resolution_x = args.size
    sc.render.resolution_y = args.size
    sc.render.resolution_percentage = 100

    # Fixed neutral illumination control (in addition to the HDRI world).
    if not args.no_sun:
        sun_data = bpy.data.lights.new("A24_NEUTRAL_SUN", "SUN")
        sun_data.energy = 2.0
        sun_data.angle = math.radians(5.0)
        sun_data.color = (1.0, 1.0, 1.0)
        sun = bpy.data.objects.new("A24_NEUTRAL_SUN", sun_data)
        sc.collection.objects.link(sun)
        sun.location = (-0.25, -0.35, 0.45)
        sun.rotation_euler = (math.radians(50.0), math.radians(8.0), math.radians(-25.0))

    # Matte neutral backing + diffuse colour card on it (bottom strip).
    backing = plane("BACKING", 0.4, (0.0, 0.016, 0.0), (math.pi / 2, 0, 0))
    if args.backing_no_shadow:
        backing.visible_shadow = False
    backing.data.materials.append(diffuse_material("BACKING_MAT", (0.18, 0.18, 0.18)))
    card = plane("CARD", 1.0, (-0.045, 0.015, -0.062), (math.pi / 2, 0, 0))
    card.scale = (0.055, 0.022, 1.0)

    # Native hair curves bundle.
    cu = bpy.data.hair_curves.new("BUNDLE")
    cu.add_curves([n_pts] * n_fib)
    cu.attributes["position"].data.foreach_set("vector", np.ascontiguousarray(pts, dtype=np.float32).ravel())
    if "radius" in cu.attributes:
        cu.attributes["radius"].data.foreach_set("value", np.ascontiguousarray(rad, dtype=np.float32).ravel())
    else:
        ra = cu.attributes.new("radius", "FLOAT", "POINT")
        ra.data.foreach_set("value", np.ascontiguousarray(rad, dtype=np.float32).ravel())
    hair_obj = bpy.data.objects.new("BUNDLE", cu)
    sc.collection.objects.link(hair_obj)
    if getattr(cu, "render_cycles", None) is not None:
        rc = cu.render_cycles
        for attr in ("use_simplify_subdivision", "use_simplify_bevel", "use_simplify_caps"):
            if hasattr(rc, attr):
                setattr(rc, attr, False)

    cd = bpy.data.cameras.new("BUNDLE_CAM")
    cd.sensor_fit = "VERTICAL"
    cd.sensor_width = 36.0
    cd.sensor_height = 24.0
    vfov = 32.0
    cd.lens = (cd.sensor_height / 2.0) / math.tan(math.radians(vfov / 2.0))
    cd.clip_start = 0.02
    cd.clip_end = 10.0
    cam = bpy.data.objects.new("BUNDLE_CAM", cd)
    sc.collection.objects.link(cam)
    cam.matrix_world = lookat(Vector((0.10, -0.42, 0.03)), Vector((0.0, 0.0, -0.002)))
    sc.camera = cam
    bpy.context.view_layer.update()
    assert abs(math.degrees(cd.angle_y) - vfov) < 1e-3

    seeds = [int(x) for x in args.seeds.split(",") if x.strip()]
    timings = {}
    readbacks = {}

    def render(tag, samples, seed):
        sc.cycles.samples = int(samples)
        sc.cycles.seed = int(seed)
        t0 = time.time()
        bpy.ops.render.render()
        dt = time.time() - t0
        timings[tag] = dt
        sc.render.image_settings.file_format = "PNG"
        sc.render.image_settings.color_mode = "RGB"
        sc.render.image_settings.color_depth = "16"
        png = out / "beauty" / f"{tag}.png"
        bpy.data.images["Render Result"].save_render(str(png))
        sc.render.image_settings.file_format = "OPEN_EXR"
        sc.render.image_settings.color_depth = "32"
        exr = out / "beauty" / f"{tag}.exr"
        bpy.data.images["Render Result"].save_render(str(exr))
        log(f"RENDER {tag} {dt:.1f}s")
        return png, exr

    # Shared coverage mask (white emission fibres over black backing).
    white = emission_material("COV_WHITE", (1, 1, 1))
    blackm = emission_material("COV_BLACK", (0, 0, 0))
    card.data.materials.clear()
    card.data.materials.append(white)
    backing.data.materials.clear()
    backing.data.materials.append(blackm)
    cu.materials.clear()
    cu.materials.append(white)
    sc.world = bpy.data.worlds.new("BLACK_WORLD")
    sc.world.use_nodes = True
    sc.world.node_tree.nodes.get("Background").inputs["Color"].default_value = (0, 0, 0, 1)
    sc.cycles.samples = 64
    sc.cycles.seed = 0
    if hasattr(sc.cycles, "filter_width"):
        sc.cycles.filter_width = 1.5
    sc.cycles.pixel_filter_type = "GAUSSIAN"
    vs.view_transform = "Standard"
    bpy.ops.render.render()
    sc.render.image_settings.file_format = "OPEN_EXR"
    sc.render.image_settings.color_depth = "32"
    cov_exr = out / "masks" / "bundle-cov.exr"
    bpy.data.images["Render Result"].save_render(str(cov_exr))
    chk = bpy.data.images.load(str(cov_exr))
    px = np.array(chk.pixels[:], dtype=np.float64).reshape(args.size, args.size, 4)
    bpy.data.images.remove(chk)
    cov = np.flipud(px).astype(np.float32)
    np.save(str(out / "masks" / "bundle-cov.npy"), cov[:, :, 0])
    # Card-only mask (bundle hidden, card white emission).
    hair_obj.hide_render = True
    bpy.ops.render.render()
    sc.render.image_settings.file_format = "OPEN_EXR"
    card_exr = out / "masks" / "card-cov.exr"
    bpy.data.images["Render Result"].save_render(str(card_exr))
    chk = bpy.data.images.load(str(card_exr))
    px = np.array(chk.pixels[:], dtype=np.float64).reshape(args.size, args.size, 4)
    bpy.data.images.remove(chk)
    ccov = np.flipud(px).astype(np.float32)
    np.save(str(out / "masks" / "card-cov.npy"), ccov[:, :, 0])
    hair_obj.hide_render = False
    # Restore studio world + AgX.
    sc.world = world
    vs.view_transform = "AgX"
    backing.data.materials.clear()
    backing.data.materials.append(diffuse_material("BACKING_MAT2", (0.18, 0.18, 0.18)))

    if args.hide_card:
        card.hide_render = True
    for name, rec in records.items():
        mode_list = (("ABSORPTION", "abs"),) if args.abs_only else (("ABSORPTION", "abs"), ("COLOR", "col"))
        for mode, tag_mode in mode_list:
            hm, rb = hair_material(f"HAIR_{name}_{tag_mode}", mode, rec)
            readbacks[f"{name}-{tag_mode}"] = rb
            cu.materials.clear()
            cu.materials.append(hm)
            cm = diffuse_material(f"CARD_{name}", rec["linearReflectance"])
            card.data.materials.clear()
            card.data.materials.append(cm)
            for seed in seeds:
                render(f"{name}-{tag_mode}-s{seed}", args.samples, seed)
            # Card-only context render (bundle hidden).
            if not args.hide_card:
                hair_obj.hide_render = True
                render(f"{name}-card-s{seeds[0]}", 64, seeds[0])
                hair_obj.hide_render = False
        log(f"DONE {name} hash={rec['materialHash']}")

    manifest = {
        "materials": {k: v for k, v in records.items()},
        "nodeReadbacks": readbacks,
        "samples": args.samples, "seeds": seeds, "size": args.size,
        "hdri": str(args.hdri), "hdriSha256": sha256_file(args.hdri),
        "bundlePointsSha256": hashlib.sha256(Path(args.bundle_points).read_bytes()).hexdigest(),
        "fibres": n_fib, "pointsPerFibre": n_pts,
        "radiusMeanM": float(rad.mean()), "radiusRootMeanM": float(rad[:, 0].mean()),
        "lighting": "studio HDRI world strength 1" + (" (no Sun, A25 matched bundle)" if args.no_sun else " + fixed neutral SUN energy 2 angle 5deg at (-0.25,-0.35,0.45) rot(50,8,-25)deg"),
        "fibreStrideOffset": [args.fibre_stride, args.fibre_offset], "absOnly": args.abs_only, "hideCard": args.hide_card,
        "backingNoShadow": args.backing_no_shadow,
        "backing": "matte neutral linear 0.18 plane y=+0.016",
        "timingsSeconds": timings,
        "blenderVersion": bpy.app.version_string,
        "totalWallSeconds": time.time() - t_all,
    }
    json.dump(manifest, open(out / "manifest.json", "w"), indent=1)
    log(f"WROTE manifest total={manifest['totalWallSeconds']:.1f}s")


main()
