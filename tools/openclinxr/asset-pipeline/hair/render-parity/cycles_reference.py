#!/usr/bin/env python3
"""A22 S3: matched Cycles reference over the SAME canonical frozen children
the advanced three.js harness draws (tools/.../render-parity/
build_canonical.py). Blender 5.2.2 background, CPU (Metal hangs on curve
hair in this build, reproduced in r5a), Cycles Principled Hair (Chiang).

Inputs: body GLB (bind pose), studio HDRI bytes, cameras json in the r21
parity format ({"cameras": {name: {position, target, up, vfovDeg,
resolution, near, far}}} in three-space), canonical CXRC binary.

Outputs per camera: AgX beauty PNG16 + scene-linear EXR (per seed), flat-ID
mask PNG (1 spp, BOX) and matched linear coverage (A23: 64 spp, Gaussian
1.5, white unlit fibres over a BLACK OPAQUE retained body/clothing with
body depth, black background; brows/lashes/card hair/scalp excluded by
hiding; saved as linear EXR + float .npy from the Render Result).
Plus manifest.json with hashes, camera matrices, settings and timings.

A23: hair geometry is native Blender hair curves (bpy.data.hair_curves,
point positions + point radii set explicitly), not beveled CURVE tubes.
The canonical segment nodes are the curve points verbatim.

Differences from the three.js advanced model (documented, not fitted):
Cycles does full path-traced scattering + self-shadowing + shadowing of
the body by hair; three.js approximates both (deep-opacity grid + env
taps). Absorption coefficients start from the r4 Chiang derivation at
beta 0.3 for each subject colour (nurse #927a5e, Robert #8a7f74); IOR 1.55;
roughness / radial roughness 0.3 (Blender node defaults-probed values);
cuticle offset 0.0349 rad; aspect 0.85; coat 0. No scalp-tint mesh exists
in Cycles (the three.js legacy mesh has one; the advanced three.js mode
hides it for the matched pair).

Usage:
  Blender -b --factory-startup --python cycles_reference.py -- --help
  Blender -b --factory-startup --python cycles_reference.py -- \
    --glb G --hdri H --cameras C.json --canonical K.bin --subject nurse \
    --out DIR --samples 128 --seeds 0 --cameras-list head_rear34
"""
import argparse, hashlib, json, math, struct, sys, time
from pathlib import Path
import bpy
from mathutils import Matrix, Vector

# A24 S1: NO per-subject pigment constants here. Pigment comes only from the
# shared fibre-material record (--fibre-material, fibre_material.py), resolved
# from the strand-hair.json attachment colour. Subject keys below name only
# the body materials needed for mask categorisation / card-hair hiding.
SUBJECTS = {
    "nurse": {
        "skin": "mpfb_skin_ed_chest_pain_nurse_adult",
        "cardhair": "openclinxr_fitted_hair_toigo_blunt_bob_mpfb_ed_chest_pain_nurse_adult_mat",
    },
    "robert": {
        "skin": "mpfb_skin_robert_reference",
        "cardhair": "openclinxr_fitted_hair_toigo_blunt_bob_with_bangs_mpfb_robert_reference_mat",
    },
}


def load_fibre_material_module():
    """Load the sibling fibre_material.py resolver (Blender may not put the
    script dir on sys.path)."""
    candidates = []
    try:
        candidates.append(Path(__file__).resolve().parent / "fibre_material.py")
    except NameError:
        pass
    candidates.append(Path.cwd() / "tools/openclinxr/asset-pipeline/hair/render-parity/fibre_material.py")
    for c in candidates:
        if c.exists():
            import importlib.util
            spec = importlib.util.spec_from_file_location("a24_fibre_material", str(c))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    raise FileNotFoundError(f"fibre_material.py not found in {candidates}")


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


def parse_canonical(path):
    b = open(path, "rb").read()
    assert b[:4] == b"CXRC" and struct.unpack_from("<I", b, 4)[0] == 1, "bad canonical"
    cc, npts, segs, flags = struct.unpack_from("<IIII", b, 8)
    bw, tw, lodws, clump, frizz = struct.unpack_from("<fffff", b, 24)
    assert len(b) == 128 + cc * npts * 5 * 4, f"canonical size {len(b)}"
    import numpy as np
    rec = np.frombuffer(b, dtype="<f4", offset=128).reshape(cc, npts, 5).copy()
    return {"childCount": cc, "pointsPerChild": npts, "segments": segs, "flags": flags,
            "baseWidth": bw, "tipWidth": tw, "lod0WidthScale": lodws,
            "xyz": rec[:, :, 0:3].astype(np.float64), "radius": rec[:, :, 3].astype(np.float64),
            "sha256": hashlib.sha256(b).hexdigest(), "bytes": len(b)}


def projected_border_rect(xyz_three, cam_rec, res, pad_px):
    """Projected hair extent (top-origin px) for a Cycles render border."""
    import numpy as np
    pts = np.asarray(xyz_three, dtype=np.float64).reshape(-1, 3)
    pos = np.array(cam_rec["position"], dtype=np.float64)
    tgt = np.array(cam_rec["target"], dtype=np.float64)
    up = np.array(cam_rec.get("up", [0, 1, 0]), dtype=np.float64)
    fwd = tgt - pos; fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, up); right /= np.linalg.norm(right)
    true_up = np.cross(right, fwd)
    w, h = int(res[0]), int(res[1])
    focal = (h / 2.0) / math.tan(math.radians(float(cam_rec["vfovDeg"])) / 2.0)
    d = pts - pos
    cz = d @ fwd; cx = d @ right; cy = d @ true_up
    valid = cz > 0.02
    assert valid.any(), "no canonical points in front of camera"
    u = w / 2.0 + focal * cx[valid] / cz[valid]
    v = h / 2.0 - focal * cy[valid] / cz[valid]
    x0 = max(0, int(math.floor(float(u.min()))) - pad_px)
    x1 = min(w, int(math.ceil(float(u.max()))) + pad_px + 1)
    y0 = max(0, int(math.floor(float(v.min()))) - pad_px)
    y1 = min(h, int(math.ceil(float(v.max()))) + pad_px + 1)
    return [x0, y0, x1, y1]


def mask_category(subject, mat_name):
    s = SUBJECTS[subject]
    if mat_name is None:
        return "hidden"
    if mat_name == s["skin"]:
        return "skin"
    if mat_name in ("mat_makeclothes_library_scrub_shirt", "mat_makeclothes_library_scrub_pants",
                    "openclinxr_real_garment_hospital_gown_phenotype_L0.001"):
        return "clothing"
    if mat_name.startswith("mat_makeclothes_library_eyes_"):
        return "eyes"
    if "teeth" in mat_name or "tongue" in mat_name:
        return "teeth"
    if "fitted_eyebrow" in mat_name or "fitted_eyelash" in mat_name:
        return "hair"
    if mat_name == s["cardhair"]:
        return "cardhair"
    if mat_name.startswith("openclinxr_hidden_"):
        return "hidden"
    return "other"


MASK_COLORS = {"skin": (1, 0, 0, 1), "eyes": (0, 1, 0, 1), "clothing": (0, 0, 1, 1),
               "hair": (1, 1, 0, 1), "teeth": (1, 0, 1, 1), "hidden": (0, 0, 0, 1),
               "cardhair": (0, 0, 0, 1), "other": (0, 0, 0, 1)}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--glb", required=True)
    p.add_argument("--hdri", required=True)
    p.add_argument("--cameras", required=True, help="r21-format cameras json")
    p.add_argument("--canonical", required=True)
    p.add_argument("--subject", choices=["nurse", "robert"], default="")
    p.add_argument("--out", required=True)
    p.add_argument("--samples", type=int, default=128)
    p.add_argument("--seeds", default="0")
    p.add_argument("--cameras-list", default="", help="comma list; default all")
    p.add_argument("--fibre-material", required=True,
                   help="A24 shared fibre-material record JSON (fibre_material.py output); the ONLY pigment source — validated by hash before use")
    p.add_argument("--device", choices=["cpu", "gpu"], default="cpu",
                   help="gpu = Metal if the build enables it (A27: verified or recorded as failed)")
    p.add_argument("--hide-body", action="store_true",
                   help="A27 hair-only control: hide all imported body meshes (bind-pose body must never be compared against a clinic-pose groom)")
    p.add_argument("--black-background", action="store_true",
                   help="A27 hair-only control: black world instead of the HDRI backdrop (identical background for all three consumers)")
    p.add_argument("--border", action="store_true",
                   help="A27: render only the projected-hair border at full camera resolution (pad px), stitch to the full frame")
    p.add_argument("--border-pad-px", type=int, default=32)
    p.add_argument("--coverage-scale", type=float, default=1.0,
                   help="scale for the A23 coverage pass resolution (0.25 maps 5120 -> native 1280)")
    p.add_argument("--skip-masks", action="store_true")
    p.add_argument("--coverage-only", action="store_true", help="A23 rerun helper: skip beauty renders (files already exist)")
    p.add_argument("--transport-mode", choices=["full", "first-event"], default="full",
                   help="A30 S2: full = unchanged Chiang transport; first-event = camera-ray Chiang only, "
                        "secondary fibre hits absorb (LightPath Is Camera Ray mix to black diffuse)")
    p.add_argument("--explicit-borders", default="",
                   help="A30 S2: 'label:x0,y0,x1,y1;...' top-origin px in the render resolution; "
                        "renders each crop only (no stitch), saved as beauty/{label}-{camera}-s{seed}.{png,exr}")
    args = p.parse_args(argv)
    import numpy as np

    # A30 S2 explicit border crops (top-origin px, render resolution).
    explicit_borders = []
    if args.explicit_borders:
        for part in args.explicit_borders.split(";"):
            part = part.strip()
            if not part:
                continue
            label, rect = part.split(":", 1)
            x0, y0, x1, y1 = (int(v) for v in rect.split(","))
            assert 0 <= x0 < x1 and 0 <= y0 < y1, f"bad explicit border {part!r}"
            explicit_borders.append((label, [x0, y0, x1, y1]))
        assert explicit_borders, "explicit borders parsed empty"
    transport_mode = args.transport_mode

    t_all = time.time()
    out = Path(args.out)
    for sub in ("beauty", "masks"):
        (out / sub).mkdir(parents=True, exist_ok=True)
    subject = args.subject or ("nurse" if "nurse" in args.glb else "robert")
    # A24 S1: shared material record, validated (hash + recomputed sigmaA).
    fm = load_fibre_material_module()
    fibre_record = fm.validate_record(json.load(open(args.fibre_material)))
    glb_base = Path(args.glb).name
    if fibre_record["glbKey"] != glb_base:
        raise ValueError(
            f"fibre-material glbKey {fibre_record['glbKey']!r} != GLB basename {glb_base!r} — refusing mismatched material")
    sigma = tuple(float(x) for x in fibre_record["absorptionSigmaA"])
    roughness_long = float(fibre_record["roughnessLongitudinal"])
    roughness_rad = float(fibre_record["roughnessAzimuthal"])
    ior_val = float(fibre_record["ior"])
    tilt_rad = float(fibre_record["cuticleTiltRad"])
    coat_val = float(fibre_record["coat"])
    log(f"FIBRE_MATERIAL hash={fibre_record['materialHash']} glbKey={fibre_record['glbKey']} "
        f"color={fibre_record['authoredSrgbHex']} sigma={sigma}")

    cams_doc = json.load(open(args.cameras))
    cam_names = [c.strip() for c in args.cameras_list.split(",") if c.strip()] or list(cams_doc["cameras"].keys())
    seeds = [int(x) for x in args.seeds.split(",") if x.strip()]

    bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(args.glb))
    imported = list(bpy.context.selected_objects)
    imported_names = {o.name for o in imported}
    for o in list(bpy.data.objects):
        if o.name not in imported_names:
            o.hide_render = True
    for o in bpy.data.objects:
        if o.animation_data is not None:
            o.animation_data_clear()
    for a in list(bpy.data.actions):
        bpy.data.actions.remove(a)
    for arm in [o for o in bpy.data.objects if o.type == "ARMATURE"]:
        arm.data.pose_position = "REST"
    bpy.context.view_layer.update()

    hidden_cards = []
    for o in imported:
        if o.type != "MESH":
            continue
        mats = [s.material.name if s.material else "" for s in o.material_slots]
        if any(m == SUBJECTS[subject]["cardhair"] for m in mats):
            o.hide_render = True; hidden_cards.append(o.name)
    log(f"HIDDEN_CARDHAIR {hidden_cards}")
    if args.hide_body:
        hidden_body = []
        for o in imported:
            if o.type == "MESH":
                o.hide_render = True; hidden_body.append(o.name)
        log(f"HIDDEN_BODY {hidden_body}")

    sc = bpy.context.scene
    world = bpy.data.worlds.new("A22_WORLD"); sc.world = world; world.use_nodes = True
    nt = world.node_tree; bg = nt.nodes.get("Background")
    tex = None
    if args.black_background:
        # A27 fix: black only for CAMERA rays (visible backdrop), HDRI for all
        # illumination paths — a plain black world removes every light.
        tex = nt.nodes.new("ShaderNodeTexEnvironment")
        tex.image = bpy.data.images.load(str(args.hdri))
        coord = nt.nodes.new("ShaderNodeTexCoord"); mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.inputs["Rotation"].default_value = (0, 0, 0)
        nt.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
        nt.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
        lp = nt.nodes.new("ShaderNodeLightPath")
        mix = nt.nodes.new("ShaderNodeMixRGB")
        mix.inputs["Color2"].default_value = (0, 0, 0, 1)
        nt.links.new(tex.outputs["Color"], mix.inputs["Color1"])
        nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
        nt.links.new(mix.outputs["Color"], bg.inputs["Color"]); bg.inputs["Strength"].default_value = 1.0
        log("BLACK_BACKGROUND camera-only via LightPath mix (HDRI illumination retained)")
    else:
        tex = nt.nodes.new("ShaderNodeTexEnvironment")
        tex.image = bpy.data.images.load(str(args.hdri))
        coord = nt.nodes.new("ShaderNodeTexCoord"); mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.inputs["Rotation"].default_value = (0, 0, 0)
        nt.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
        nt.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
        nt.links.new(tex.outputs["Color"], bg.inputs["Color"]); bg.inputs["Strength"].default_value = 1.0

    # brightest texel direction (Blender world), for the manifest/orientation record
    brightest = {}
    try:
        img = tex.image
        w, h = img.size
        px = np.array(img.pixels[:], dtype=np.float64).reshape(-1, 4)
        lum = px[:, 0] * 0.2126 + px[:, 1] * 0.7152 + px[:, 2] * 0.0722
        bi = int(np.argmax(lum)); col = bi % w; row = bi // w
        # Blender image row 0 is the bottom row of the file data as loaded.
        brightest = {"blenderPxIndex": bi, "lum": float(lum[bi]), "col": int(col), "rowFromBottom": int(row),
                     "width": w, "height": h}
        log(f"HDRI_BRIGHTEST {brightest}")
    except Exception as e:
        brightest = {"error": repr(e)}

    sc.render.engine = "CYCLES"
    device_record = {"requested": args.device, "computeDeviceType": None, "enabledDevices": []}
    if args.device == "gpu":
        try:
            cyc_prefs = bpy.context.preferences.addons["cycles"].preferences
            cyc_prefs.compute_device_type = "METAL"
            device_record["computeDeviceType"] = cyc_prefs.compute_device_type
            for d in cyc_prefs.devices:
                d.use = True
                device_record["enabledDevices"].append(f"{d.type}:{d.name}")
            sc.cycles.device = "GPU"
            log(f"GPU_DEVICE {device_record}")
            if not device_record["enabledDevices"]:
                raise RuntimeError("no Metal devices enabled — refusing silent CPU fallback")
        except Exception as e:
            log(f"GPU_DEVICE_FAILED {e!r} — refusing (no silent fallback)")
            raise
    else:
        sc.cycles.device = "CPU"
    sc.cycles.use_adaptive_sampling = False
    sc.cycles.use_denoising = False
    sc.render.film_transparent = False
    vs = sc.view_settings; vs.view_transform = "AgX"; vs.look = "None"; vs.exposure = 0.0; vs.gamma = 1.0
    sc.display_settings.display_device = "sRGB"

    cam_objs = {}; cam_records = {}
    for name in cam_names:
        rec = cams_doc["cameras"][name]
        w, h = rec.get("resolution", [1280, 1000]); vfov = rec["vfovDeg"]
        loc = to_blender(rec["position"]); target = to_blender(rec["target"])
        cd = bpy.data.cameras.new(name); cd.sensor_fit = "VERTICAL"; cd.sensor_width = 36.0; cd.sensor_height = 24.0
        cd.lens = (cd.sensor_height / 2.0) / math.tan(math.radians(vfov / 2.0))
        cd.clip_start = rec.get("near", 0.02); cd.clip_end = rec.get("far", 100.0)
        co = bpy.data.objects.new(name, cd); sc.collection.objects.link(co)
        co.matrix_world = lookat_matrix(loc, target, to_blender(rec.get("up", [0, 1, 0])) if tuple(rec.get("up", [0, 1, 0])) != (0, 1, 0) else Vector((0, 0, 1)))
        sc.camera = co; bpy.context.view_layer.update()
        assert abs(math.degrees(cd.angle_y) - vfov) < 1e-3
        cam_objs[name] = co
        cam_records[name] = {"threePosition": rec["position"], "threeTarget": rec["target"], "vfovDeg": vfov,
                             "resolution": [w, h],
                             "blenderMatrixWorld": [[float(co.matrix_world[r][c]) for c in range(4)] for r in range(4)]}
        log(f"CAM {name} three={rec['position']} blender={[round(float(v),4) for v in loc]} vfov={vfov}")

    # canonical hair curves (three world -> blender (x,-z,y)), physical radii
    can = parse_canonical(args.canonical)
    pts_b = np.empty_like(can["xyz"])
    pts_b[:, :, 0] = can["xyz"][:, :, 0]; pts_b[:, :, 1] = -can["xyz"][:, :, 2]; pts_b[:, :, 2] = can["xyz"][:, :, 1]
    assert np.isfinite(pts_b).all() and (can["radius"] > 0).all()
    mat = bpy.data.materials.new("A22_HAIR"); mat.use_nodes = True
    hnt = mat.node_tree; hnt.nodes.clear()
    outn = hnt.nodes.new("ShaderNodeOutputMaterial")
    hb = hnt.nodes.new("ShaderNodeBsdfHairPrincipled")
    hb.model = "CHIANG"; hb.parametrization = "ABSORPTION"
    def set_in(node, name, val):
        for i in node.inputs:
            if i.name == name:
                i.default_value = val; return
        raise KeyError(name)
    set_in(hb, "Absorption Coefficient", (sigma[0], sigma[1], sigma[2]))
    set_in(hb, "Roughness", roughness_long)
    set_in(hb, "Radial Roughness", roughness_rad)
    set_in(hb, "Coat", coat_val); set_in(hb, "IOR", ior_val)
    set_in(hb, "Aspect Ratio", 0.85); set_in(hb, "Offset", tilt_rad)
    # A24: no unmatched per-fibre random variation on either consumer.
    for opt_name, opt_val in (("Random Color", 0.0), ("Random Roughness", 0.0), ("Random", 0.0)):
        try:
            set_in(hb, opt_name, opt_val)
        except KeyError:
            pass
    try:
        set_in(hb, "Tint", (1.0, 1.0, 1.0, 1.0))
    except Exception:
        pass
    if transport_mode == "first-event":
        # A30 S2 diagnostic: primary camera-visible Chiang response only.
        # LightPath "Is Camera Ray" selects the Chiang hair BSDF for the
        # camera's first fibre hit; every other fibre hit (a ray arriving
        # via a scattering bounce from another fibre) sees black diffuse
        # and absorbs, suppressing secondary fibre-to-fibre scattering.
        # Direct HDRI lighting of the first hit is preserved: its incident
        # shadow rays still test occlusion against opaque hair surfaces
        # (black diffuse is opaque to shadow rays). Validated on the A30
        # sparse/dense fibre fixture before any region attribution.
        lp = hnt.nodes.new("ShaderNodeLightPath")
        mixsh = hnt.nodes.new("ShaderNodeMixShader")
        black = hnt.nodes.new("ShaderNodeBsdfDiffuse")
        black.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
        black.inputs["Roughness"].default_value = 1.0
        hnt.links.new(lp.outputs["Is Camera Ray"], mixsh.inputs["Fac"])
        hnt.links.new(black.outputs["BSDF"], mixsh.inputs[1])
        hnt.links.new(hb.outputs["BSDF"], mixsh.inputs[2])
        hnt.links.new(mixsh.outputs["Shader"], outn.inputs["Surface"])
        log("TRANSPORT first-event: IsCameraRay->Chiang, else black diffuse (secondary fibre hits absorb)")
    else:
        hnt.links.new(hb.outputs["BSDF"], outn.inputs["Surface"])
    # A24 S1 readback: actual bound node parameters + active sockets, checked
    # against the shared record before any render (G1/G2 consumer agreement).
    def get_in(node, name):
        for i in node.inputs:
            if i.name == name:
                v = i.default_value
                return [float(x) for x in v] if hasattr(v, "__len__") else float(v)
        raise KeyError(name)
    node_readback = {
        "model": hb.model, "parametrization": hb.parametrization,
        "absorptionCoefficient": get_in(hb, "Absorption Coefficient"),
        "roughness": get_in(hb, "Roughness"),
        "radialRoughness": get_in(hb, "Radial Roughness"),
        "ior": get_in(hb, "IOR"), "offsetRad": get_in(hb, "Offset"),
        "coat": get_in(hb, "Coat"), "aspectRatio": get_in(hb, "Aspect Ratio"),
    }
    log(f"HAIR_NODE_READBACK {node_readback}")
    assert hb.model == "CHIANG" and hb.parametrization == "ABSORPTION", "Chiang absorption sockets not active"
    for got, want, tol, label in (
        (node_readback["absorptionCoefficient"], list(sigma), 1e-6, "absorption"),
        (node_readback["roughness"], roughness_long, 1e-6, "roughness"),
        (node_readback["radialRoughness"], roughness_rad, 1e-6, "radialRoughness"),
        (node_readback["ior"], ior_val, 1e-6, "ior"),
        (node_readback["offsetRad"], tilt_rad, 1e-6, "offset"),
        (node_readback["coat"], coat_val, 1e-6, "coat"),
    ):
        if isinstance(want, list):
            assert all(abs(float(g) - float(w)) <= tol for g, w in zip(got, want)), f"{label} readback {got} != record {want}"
        else:
            assert abs(float(got) - float(want)) <= tol, f"{label} readback {got} != record {want}"
    # A23: native hair curves (same construction as
    # tools/openclinxr/hair-groom/strands/_blender_render.py:build_strand_hair).
    cu = bpy.data.hair_curves.new("A23_STRAND_HAIR")
    NP = can["pointsPerChild"]
    NC = int(pts_b.shape[0])
    t0 = time.time()
    cu.add_curves([NP] * NC)
    cu.attributes["position"].data.foreach_set(
        "vector", np.ascontiguousarray(pts_b, dtype=np.float32).ravel())
    if "radius" in cu.attributes:
        cu.attributes["radius"].data.foreach_set(
            "value", np.ascontiguousarray(can["radius"], dtype=np.float32).ravel())
    else:
        rattr = cu.attributes.new("radius", "FLOAT", "POINT")
        rattr.data.foreach_set(
            "value", np.ascontiguousarray(can["radius"], dtype=np.float32).ravel())
    hair_obj = bpy.data.objects.new("A23_STRAND_HAIR", cu); sc.collection.objects.link(hair_obj)
    cu.materials.append(mat)
    # verify object type / curve count / point attributes (A23 G2)
    _pos = cu.attributes["position"].data
    _rad = cu.attributes["radius"].data
    hair_verify = {
        "objectType": hair_obj.type,
        "dataType": type(cu).__name__,
        "curveCount": int(len(cu.curves)) if hasattr(cu, "curves") else -1,
        "pointsPerCurveExpected": int(NP),
        "positionPointCount": int(len(_pos)),
        "radiusPointCount": int(len(_rad)),
        "radiusFirst": float(_rad[0].value),
        "radiusMean": float(np.mean(can["radius"])),
        "positionFirst": [float(v) for v in _pos[0].vector],
        "canonicalFirstPointBlender": [float(v) for v in pts_b[0, 0]],
    }
    log(f"HAIR_VERIFY {hair_verify}")
    log(f"CURVES_BUILT {NC} native hair curves x {NP} pts in {time.time()-t0:.1f}s")
    if getattr(cu, "render_cycles", None) is not None:
        rc = cu.render_cycles
        for attr, val in (("use_simplify_subdivision", False), ("use_simplify_bevel", False), ("use_simplify_caps", False)):
            if hasattr(rc, attr):
                setattr(rc, attr, val)

    timings = {}
    def save_views(png_path, exr_path=None):
        sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGB"; sc.render.image_settings.color_depth = "16"
        bpy.data.images["Render Result"].save_render(str(png_path))
        if exr_path:
            sc.render.image_settings.file_format = "OPEN_EXR"; sc.render.image_settings.color_depth = "32"
            bpy.data.images["Render Result"].save_render(str(exr_path))

    border_rects = {}
    for seed in ([] if args.coverage_only else seeds):
        sc.cycles.samples = int(args.samples); sc.cycles.seed = int(seed)
        for name in cam_names:
            rec = cams_doc["cameras"][name]; w, h = rec.get("resolution", [1280, 1000])
            sc.render.resolution_x, sc.render.resolution_y = w, h; sc.render.resolution_percentage = 100
            sc.camera = cam_objs[name]; bpy.context.view_layer.update()
            if explicit_borders:
                # A30 S2: render each explicit crop at full pixel density; the
                # saved EXR/PNG is the crop itself (no stitching).
                for label, erct in explicit_borders:
                    ex0, ey0t, ex1, ey1t = erct
                    assert ex1 <= w and ey1t <= h, f"explicit border {label} {erct} outside {w}x{h}"
                    sc.render.use_border = True
                    sc.render.border_min_x = ex0 / w; sc.render.border_max_x = ex1 / w
                    sc.render.border_min_y = 1.0 - ey1t / h; sc.render.border_max_y = 1.0 - ey0t / h
                    border_rects[f"{label}:{name}"] = {"rectTopOriginPx": erct, "resolution": [w, h],
                                                        "transportMode": transport_mode}
                    t0 = time.time(); bpy.ops.render.render(); dt = time.time() - t0
                    timings[f"crop_{label}_{name}_s{seed}"] = dt
                    save_views(out / "beauty" / f"{label}-{name}-s{seed}.png",
                               out / "beauty" / f"{label}-{name}-s{seed}.exr")
                    log(f"CROP {label} {name} seed={seed} rect={erct} {dt:.1f}s")
                sc.render.use_border = False
                continue
            rect = None
            if args.border:
                rect = projected_border_rect(can["xyz"], rec, [w, h], int(args.border_pad_px))
                border_rects[name] = {"rectTopOriginPx": rect, "padPx": int(args.border_pad_px),
                                      "resolution": [w, h]}
                x0, y0t, x1, y1t = rect
                sc.render.use_border = True
                sc.render.border_min_x = x0 / w; sc.render.border_max_x = x1 / w
                sc.render.border_min_y = 1.0 - y1t / h; sc.render.border_max_y = 1.0 - y0t / h
                log(f"BORDER {name} rect={rect} frac=({x0/w:.4f},{1.0-y1t/h:.4f})-({x1/w:.4f},{1.0-y0t/h:.4f})")
            t0 = time.time(); bpy.ops.render.render(); dt = time.time() - t0
            timings[f"beauty_{name}_s{seed}"] = dt
            png_path = out / "beauty" / f"{name}-s{seed}.png"
            exr_path = out / "beauty" / f"{name}-s{seed}.exr"
            save_views(png_path, exr_path)
            if args.border and rect is not None:
                sc.render.use_border = False
                # Stitch the bordered crop into the exact full frame at the
                # recorded coordinates (Blender saves the crop only).
                x0, y0t, x1, y1t = rect
                bw, bh = x1 - x0, y1t - y0t
                chk = bpy.data.images.load(str(exr_path))
                cw, ch = int(chk.size[0]), int(chk.size[1])
                if (cw, ch) != (w, h):
                    assert (cw, ch) == (bw, bh), f"border EXR size {(cw, ch)} != rect {(bw, bh)}"
                    crop = np.array(chk.pixels[:], dtype=np.float32).reshape(bh, bw, 4).copy()
                    cs_name = chk.colorspace_settings.name
                    bpy.data.images.remove(chk)
                    full = np.zeros((h, w, 4), dtype=np.float32)
                    y0b = h - y1t  # bottom-origin row of the crop's first row
                    full[y0b:y0b + bh, x0:x1] = crop
                    full_img = bpy.data.images.new(f"A27_STITCH_{name}_{seed}", w, h, alpha=True, float_buffer=True)
                    full_img.colorspace_settings.name = cs_name
                    full_img.pixels.foreach_set(full.ravel().tolist())
                    full_img.update()
                    sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGB"; sc.render.image_settings.color_depth = "16"
                    full_img.save_render(str(png_path))
                    sc.render.image_settings.file_format = "OPEN_EXR"; sc.render.image_settings.color_depth = "32"
                    full_img.save_render(str(exr_path))
                    bpy.data.images.remove(full_img)
                    log(f"BORDER_STITCH {name} seed={seed} crop {(bw, bh)} -> full {(w, h)} at {(x0, y0b)}")
                else:
                    bpy.data.images.remove(chk)
                    log(f"BORDER_FULL {name} seed={seed} (Blender saved full frame despite border)")
            log(f"BEAUTY {name} seed={seed} {dt:.1f}s")

    mask_counts = {}
    if not args.skip_masks:
        emit = {}
        for cat, rgba in MASK_COLORS.items():
            m = bpy.data.materials.new("A22_MASK_" + cat); m.use_nodes = True
            nt2 = m.node_tree; bs = nt2.nodes.get("Principled BSDF")
            if bs:
                nt2.nodes.remove(bs)
            em = nt2.nodes.new("ShaderNodeEmission"); em.inputs["Color"].default_value = rgba; em.inputs["Strength"].default_value = 1.0
            nt2.links.new(em.outputs["Emission"], nt2.nodes.get("Material Output").inputs["Surface"])
            emit[cat] = m
        swap = []
        for o in [x for x in bpy.data.objects if x.type in ("MESH", "CURVE", "CURVES")]:
            if o.hide_render and o is not hair_obj:
                continue
            for slot in o.material_slots:
                mname = slot.material.name if slot.material else None
                cat = "hair" if o is hair_obj else mask_category(subject, mname)
                if cat != "hidden":
                    swap.append((slot, slot.material)); slot.material = emit[cat]
        black = bpy.data.worlds.new("A22_BLACK"); black.use_nodes = True
        black.node_tree.nodes.get("Background").inputs["Color"].default_value = (0, 0, 0, 1)
        sc.cycles.samples = 1; sc.cycles.seed = 0; sc.cycles.use_denoising = False
        if hasattr(sc.cycles, "filter_width"):
            sc.cycles.filter_width = 0.01
        sc.cycles.pixel_filter_type = "BOX"
        vs.view_transform = "Standard"; vs.look = "None"; vs.exposure = 0.0; vs.gamma = 1.0
        sc.world = black; sc.render.film_transparent = False
        for name in cam_names:
            rec = cams_doc["cameras"][name]; w, h = rec.get("resolution", [1280, 1000])
            sc.render.resolution_x, sc.render.resolution_y = w, h; sc.render.resolution_percentage = 100
            sc.camera = cam_objs[name]; bpy.context.view_layer.update()
            bpy.ops.render.render()
            sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGB"; sc.render.image_settings.color_depth = "8"
            mp = out / "masks" / f"{name}-id.png"; bpy.data.images["Render Result"].save_render(str(mp))
            chk = bpy.data.images.load(str(mp)); px = np.array(chk.pixels[:], dtype=np.float64).reshape(-1, 4)[:, :3]; bpy.data.images.remove(chk)
            cc = {}
            cc["skin"] = int(((px[:, 0] > 0.9) & (px[:, 1] < 0.1) & (px[:, 2] < 0.1)).sum())
            cc["clothing"] = int(((px[:, 2] > 0.9) & (px[:, 0] < 0.1) & (px[:, 1] < 0.1)).sum())
            cc["hair"] = int(((px[:, 0] > 0.9) & (px[:, 1] > 0.9) & (px[:, 2] < 0.1)).sum())
            cc["eyes"] = int(((px[:, 1] > 0.9) & (px[:, 0] < 0.1) & (px[:, 1] < 0.1)).sum())
            cc["teeth"] = int(((px[:, 0] > 0.9) & (px[:, 2] > 0.9) & (px[:, 1] < 0.1)).sum())
            cc["black"] = int((px.max(axis=1) < 0.1).sum())
            cc["other"] = int(px.shape[0] - sum(cc.values()))
            mask_counts[name] = cc; log(f"MASK {name} {cc}")
        for slot, m in swap:
            slot.material = m
        sc.world = world; vs.view_transform = "AgX"
        # A23 matched coverage: white unlit fibres, BLACK OPAQUE retained
        # body/clothing (body depth occludes strands behind it, as in
        # three.js), black background; brows/lashes/card hair excluded by
        # hiding. Same canonical geometry + camera as beauty. Linear float
        # coverage preserved (EXR + Render Result .npy), no display-space
        # thresholding anywhere downstream.
        def emission_mat(name, rgb):
            m = bpy.data.materials.new(name); m.use_nodes = True
            nt = m.node_tree; b = nt.nodes.get("Principled BSDF")
            if b:
                nt.nodes.remove(b)
            e = nt.nodes.new("ShaderNodeEmission")
            e.inputs["Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
            e.inputs["Strength"].default_value = 1.0
            nt.links.new(e.outputs["Emission"], nt.nodes.get("Material Output").inputs["Surface"])
            return m
        white = emission_mat("A23_COV_WHITE", (1, 1, 1))
        blackm = emission_mat("A23_COV_BLACKBODY", (0, 0, 0))
        saved = hair_obj.data.materials[0] if hair_obj.data.materials else None
        hair_obj.data.materials.clear(); hair_obj.data.materials.append(white)
        hidden_now = []
        body_swap = []
        cov_hidden_names = []
        for o in imported:
            if o.type != "MESH" or o.hide_render:
                continue
            mats = [s.material.name if s.material else "" for s in o.material_slots]
            if any(("eyebrow" in m or "eyelash" in m or m == SUBJECTS[subject]["cardhair"]) for m in mats) or "eyebrow" in o.name.lower() or "eyelash" in o.name.lower():
                o.hide_render = True; hidden_now.append(o); cov_hidden_names.append(o.name)
                continue
            for slot in o.material_slots:
                body_swap.append((slot, slot.material)); slot.material = blackm
        for co in cam_objs.values():
            co.hide_render = True
        sc.cycles.samples = 64; sc.cycles.seed = 0; sc.cycles.use_denoising = False
        sc.cycles.use_adaptive_sampling = False
        if hasattr(sc.cycles, "filter_width"):
            sc.cycles.filter_width = 1.5
        sc.cycles.pixel_filter_type = "GAUSSIAN"
        vs.view_transform = "Standard"; sc.world = black
        cov_stats = {}
        for name in cam_names:
            rec = cams_doc["cameras"][name]; w0, h0 = rec.get("resolution", [1280, 1000])
            w, h = int(round(w0 * args.coverage_scale)), int(round(h0 * args.coverage_scale))
            sc.render.resolution_x, sc.render.resolution_y = w, h; sc.render.resolution_percentage = 100
            sc.camera = cam_objs[name]; bpy.context.view_layer.update()
            t0 = time.time(); bpy.ops.render.render(); dt = time.time() - t0
            timings[f"coverage_{name}"] = dt
            sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGB"; sc.render.image_settings.color_depth = "16"
            cp = out / "masks" / f"{name}-cov.png"; bpy.data.images["Render Result"].save_render(str(cp))
            sc.render.image_settings.file_format = "OPEN_EXR"; sc.render.image_settings.color_depth = "32"
            ep = out / "masks" / f"{name}-cov.exr"; bpy.data.images["Render Result"].save_render(str(ep))
            # A23 fix: Render Result .pixels is empty in this Blender build
            # after render() (observed size 0); reload the just-written EXR
            # (verified readable) and take scene-linear pixels from it.
            # Blender image pixels are bottom-up -> flip to top-origin .npy.
            chk = bpy.data.images.load(str(ep))
            px = np.array(chk.pixels[:], dtype=np.float64).reshape(h, w, 4)
            bpy.data.images.remove(chk)
            cov = np.flipud(px[:, :, 0]).astype(np.float32)
            np.save(str(out / "masks" / f"{name}-cov.npy"), cov)
            cov_stats[name] = {
                "integrated": float(cov.sum()), "mean": float(cov.mean()),
                "max": float(cov.max()), "fracGt0.5": float((cov > 0.5).mean()),
                "exrPxMeanR": float(px[:, :, 0].mean()),
                "seconds": float(dt),
            }
            log(f"COV {name} {cov_stats[name]}")
            log(f"COV_FILES {cp} {ep}")
        for slot, m in body_swap:
            slot.material = m
        for o in hidden_now:
            o.hide_render = False
        hair_obj.data.materials.clear()
        if saved:
            hair_obj.data.materials.append(saved)
        sc.world = world; vs.view_transform = "AgX"

    manifest = {
        "subject": subject, "glb": str(args.glb), "glbSha256": sha256_file(args.glb),
        "hdri": str(args.hdri), "hdriSha256": sha256_file(args.hdri),
        "canonical": str(args.canonical), "canonicalSha256": can["sha256"], "canonicalBytes": can["bytes"],
        "childCount": can["childCount"], "pointsPerChild": can["pointsPerChild"], "segments": can["segments"],
        "baseWidth": can["baseWidth"], "tipWidth": can["tipWidth"],
        "device": args.device, "deviceRecord": device_record,
        "hideBody": bool(args.hide_body), "blackBackground": bool(args.black_background),
        "transportMode": transport_mode,
        "transportGraph": ("LightPath IsCameraRay ? ChiangHair : blackDiffuse (secondary fibre hits absorb)"
                           if transport_mode == "first-event" else "ChiangHair direct"),
        "explicitBorders": explicit_borders,
        "border": bool(args.border), "borderRects": border_rects,
        "coverageScale": float(args.coverage_scale),
        "samples": int(args.samples), "seeds": seeds, "denoiser": "off",
        "adaptiveSampling": False, "simplify": "off (best effort attrs)",
        "viewTransform": "AgX", "exposure": 0.0,
        "hairMaterial": {"node": "PrincipledHair", "model": "CHIANG", "parametrisation": "ABSORPTION",
                         "absorptionCoefficient": list(sigma), "roughness": roughness_long,
                         "radialRoughness": roughness_rad, "ior": ior_val,
                         "aspectRatio": 0.85, "offsetRad": tilt_rad, "coat": coat_val,
                         "fibreMaterialRecord": fibre_record,
                         "fibreMaterialHash": fibre_record["materialHash"],
                         "nodeReadback": node_readback},
        "cameras": cam_records, "hiddenCardhair": hidden_cards,
        "hairObjectVerification": hair_verify,
        "coveragePass": "A23 matched: white emission fibres, black opaque retained body/clothing, black bg, brows/lashes/cardhair hidden, 64spp Gaussian1.5 seed0, linear EXR + cov.npy (top-origin, Render Result R flipped)",
        "coverageStats": cov_stats if not args.skip_masks else {},
        "coverageHiddenMeshes": cov_hidden_names if not args.skip_masks else [],
        "hdriBrightest": brightest, "maskPixelCounts": mask_counts,
        "timingsSeconds": timings, "totalWallSeconds": time.time() - t_all,
        "blenderVersion": bpy.app.version_string,
        "coordinateConversion": "three (x,y,z) -> blender (x,-z,y) for points and camera loc/target",
    }
    json.dump(manifest, open(out / "manifest.json", "w"), indent=1)
    log(f"WROTE manifest total={manifest['totalWallSeconds']:.1f}s")


main()
