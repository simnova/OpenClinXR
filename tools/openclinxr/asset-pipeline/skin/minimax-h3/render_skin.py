"""Blender 5.3 + MPFB 2.0.18: render one or more skins on the case body (design step 8).

Run:  blender --background --factory-startup --python render_skin.py -- \
          --phenotype <json> --out <dir> --skin <label>=<dir-with-.mhmat> [--skin ...] \
          [--samples 128] [--res 1600] [--sss-label <label>] [--turnaround]

--turnaround (route D exemplar): arms posed horizontal (palms down), orthographic camera
front and back, no suns, uniform white world light; writes <label>-tpose_front.png and
<label>-tpose_back.png, each res x res. No garments: procedural grey briefs (hip joint
-0.07 m to +0.10 m) and, for a female phenotype, a chest band (breast bone tail +-0.06 m),
mixed into the skin shader by object-space position within |x| < 0.24 m, so the skin shows
everywhere else. (Operator 2026-11-20: minimal clothing so the exemplar shows the skin.)
--light white (tone scoring, default) | lit | both. lit: world 0.15 grey plus three suns placed
relative to each camera; --closeup adds an orthographic top-down view of the left hand and
distal forearm (wrist-to-fingertip = 0.59 of the frame, as in the H3 close-up target) (key az -40 el 30 strength 2.5, fill az +60 el 10 0.5, rim az 160 el 20
4.0) so specular, roughness and SSS show; writes <label>-tpose_<side>_lit.png.

Rig: key sun azimuth 35 deg, elevation 30 deg, strength 3; fill sun opposite, 0.6; world
0.3 grey; AgX. Cameras 85 mm: front head-and-shoulders, three-quarter (yaw 35 deg), face
close-up, forearm L, forearm R. The body wears MPFB procedural eyes and a plain grey
T-shirt (CC0 makehuman shirts01) and dark cargo pants (CC0 pants01), each lifted 4 mm off
the body by a DISPLACE modifier so no torso or leg skin pokes through. (A vertex mask from
the mhclo references was tried and opened a hole visible inside the collar.)
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bpy  # type: ignore
from mathutils import Euler, Vector  # type: ignore

VIEW = "AgX"   # --view Standard for comparison with an sRGB target image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import base_body  # noqa: E402

KEY_AZ, KEY_EL = 35.0, 30.0
SENSOR = 36.0
LENS = 85.0
EYES_REL = ".openclinxr-local/provider-cache/eyes/makehuman-default/low-poly.mhclo"
SHIRT_REL = (".openclinxr-local/provider-cache/garments/sources/makehuman-shirts01/"
             "toigo_basic_tucked_t-shirt/toigo_basic_tucked_t-shirt.mhclo")
PANTS_REL = (".openclinxr-local/provider-cache/garments/sources/makehuman-pants01/"
             "cortu_cargo_pants/cargo_pants.mhclo")


def direction(az_deg: float, el_deg: float) -> Vector:
    az, el = math.radians(az_deg), math.radians(el_deg)
    return Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))


def add_sun(name: str, toward: Vector, strength: float) -> None:
    data = bpy.data.lights.new(name, "SUN")
    data.energy = strength
    data.angle = math.radians(2.0)
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = toward.to_track_quat("Z", "Y").to_euler()


def plain_material(name: str, rgb, rough=0.8):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    return m


def bone_world(rig, name: str, at: float = 0.5) -> Vector:
    b = rig.data.bones[name]
    return rig.matrix_world @ b.head_local.lerp(b.tail_local, at)


def frames(rig) -> dict:
    head = bone_world(rig, "head", 0.5)
    neck = bone_world(rig, "neck01", 0.0)
    shoulders = (bone_world(rig, "clavicle.L", 1.0) + bone_world(rig, "clavicle.R", 1.0)) / 2
    face = bone_world(rig, "head", 0.35)
    out = {
        "front": (((head + shoulders) / 2), 0.0, 8.0, 0.62),
        "three_quarter": (((head + shoulders) / 2), 35.0, 8.0, 0.62),
        "face": (face + Vector((0.0, -0.02, 0.0)), 0.0, 4.0, 0.30),
    }
    for side in ("L", "R"):
        a = bone_world(rig, f"lowerarm01.{side}", 0.0)
        hand = bone_world(rig, f"finger3-3.{side}", 1.0)
        out[f"forearm_{side}"] = ((a + hand) / 2, 0.0, 30.0, (hand - a).length * 1.25)
    out["_neck"] = (neck, 0.0, 0.0, 0.0)
    return out


def deform(basemesh, rig, mode: str) -> str:
    """lbs: MPFB's linear-blend armature as built.
    smooth: a corrective smooth after the armature, relaxing posed edge lengths toward rest."""
    arm = next(m for m in basemesh.modifiers if m.type == "ARMATURE")
    if mode == "smooth":
        # Bound at the rest pose, so it relaxes only what posing changed; unposed areas (face,
        # hands) come back exactly as built.
        cs = basemesh.modifiers.new("PoseCorrect", "CORRECTIVE_SMOOTH")
        cs.rest_source = "BIND"
        cs.smooth_type = "LENGTH_WEIGHTED"
        cs.iterations = 40
        cs.use_pin_boundary = True
        with bpy.context.temp_override(object=basemesh):
            bpy.ops.object.modifier_move_to_index(modifier=cs.name,
                                                  index=list(basemesh.modifiers).index(arm) + 1)
        rig.data.pose_position = "REST"
        bpy.context.view_layer.update()
        with bpy.context.temp_override(object=basemesh, active_object=basemesh):
            bpy.ops.object.correctivesmooth_bind(modifier=cs.name)
        rig.data.pose_position = "POSE"
    bpy.context.view_layer.update()
    return f"deform: {mode}"


def subdivide(basemesh, levels: int) -> str:
    """MPFB's own render subdivision (as its character builder adds it). The hm08 basemesh is
    coarse (~15 mm edges, ~30 deg dihedrals over the trapezius), so a grazing sun draws Cycles
    shadow-terminator flaps on it; one render level removes them."""
    if levels:
        MS = base_body._mpfb("mpfb.services.modifierservice", "ModifierService")
        MS.create_subsurf_modifier(basemesh, "Subdivision", levels=0, render_levels=levels)
    return f"subdiv: {levels}"


def lip_shader(basemesh, skin_dir: Path, gain: float) -> str:
    """Resolution-independent lip relief in MPFB's Human.lips material. The atlas gives the lips
    ~4 texels/mm (2.5 render px per texel at a 2560 face close-up), so baked lines render soft.
    UV x runs across the lip on the hm08 face island: vertical lines = noise stretched along x.
    Height = lines (depth-modulated) + micro relief, masked by lip-fields.png R (vermilion) when
    the skin has one; drives a bump after MPFB's normal map and a roughness offset."""
    mat = next((m for m in basemesh.data.materials if m and m.name.endswith(".lips")), None)
    if mat is None or gain <= 0:
        return "lip shader: off"
    nt = mat.node_tree
    N, Lk = nt.nodes, nt.links
    uv = N.new("ShaderNodeTexCoord")

    def noise(sx, sy, detail, rough, distort, offset):
        mp = N.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (sx, sy, 1.0)
        mp.inputs["Location"].default_value = (offset, offset * 0.37, 0.0)
        Lk.new(uv.outputs["UV"], mp.inputs["Vector"])
        nz = N.new("ShaderNodeTexNoise")
        nz.inputs["Scale"].default_value = 1.0
        nz.inputs["Detail"].default_value = detail
        nz.inputs["Roughness"].default_value = rough
        nz.inputs["Distortion"].default_value = distort
        Lk.new(mp.outputs["Vector"], nz.inputs["Vector"])
        return nz.outputs["Fac"]

    def math(op, a, b):
        m = N.new("ShaderNodeMath")
        m.operation = op
        for i, x in enumerate((a, b)):
            if isinstance(x, (int, float)):
                m.inputs[i].default_value = x
            else:
                Lk.new(x, m.inputs[i])
        return m.outputs[0]

    lines = math("SUBTRACT", noise(200.0, 1000.0, 2.0, 0.5, 0.4, 3.1), 0.5)       # ~1 mm spacing
    depth = noise(260.0, 260.0, 1.0, 0.5, 0.0, 7.7)                              # groove depth varies
    micro = math("SUBTRACT", noise(2600.0, 2600.0, 2.0, 0.5, 0.0, 1.3), 0.5)     # fine relief
    h = math("ADD", math("MULTIPLY", lines, math("MULTIPLY", depth, 2.0)), math("MULTIPLY", micro, 0.2))
    fields = skin_dir / "lip-fields.png"
    if fields.exists():
        img = N.new("ShaderNodeTexImage")
        img.image = bpy.data.images.load(str(fields))
        img.image.colorspace_settings.name = "Non-Color"
        sep = N.new("ShaderNodeSeparateColor")
        Lk.new(img.outputs["Color"], sep.inputs["Color"])
        h = math("MULTIPLY", h, sep.outputs["Red"])
    bump = N.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = min(1.0, gain)
    bump.inputs["Distance"].default_value = 0.0004 * gain
    Lk.new(h, bump.inputs["Height"])
    Lk.new(N["bumpmap"].outputs["Normal"], bump.inputs["Normal"])
    bsdf = N["Principled BSDF"]
    Lk.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    r = math("ADD", N["roughnessmapTexture"].outputs["Color"], math("MULTIPLY", h, -0.12 * gain))
    Lk.new(r, bsdf.inputs["Roughness"])
    return f"lip shader: gain {gain}, mask {'lip-fields' if fields.exists() else 'material'}"


def tpose(rig) -> list[str]:
    """Rotate upperarm01 then lowerarm01 on each side so the bone points straight out along X."""
    notes = []
    for side in ("L", "R"):
        for name in (f"upperarm01.{side}", f"lowerarm01.{side}"):
            bpy.context.view_layer.update()
            pb = rig.pose.bones[name]
            m = rig.matrix_world @ pb.matrix
            d = (m @ Vector((0.0, pb.length, 0.0)) - m.translation).normalized()
            target = Vector((1.0 if d.x > 0 else -1.0, 0.0, 0.0))
            q_world = d.rotation_difference(target)
            rot = m.to_quaternion()
            pb.rotation_mode = "QUATERNION"
            pb.rotation_quaternion = pb.rotation_quaternion @ (rot.inverted() @ q_world @ rot)
            notes.append(f"{name}: {math.degrees(d.angle(target)):.1f} deg rotated to horizontal")
    bpy.context.view_layer.update()
    return notes


def underwear(basemesh, rig, female: bool) -> str:
    """Grey bands mixed into every skin material by object-space position: x within the torso,
    z within the briefs band (and the chest band for a female phenotype). Arms in T-pose sit
    above both bands, so no arm exclusion is needed."""
    hip = (rig.matrix_world @ rig.data.bones["upperleg01.L"].head_local).z
    bands = [(hip - 0.07, hip + 0.10)]
    if female:
        nip = (rig.matrix_world @ rig.data.bones["breast.L"].tail_local).z
        bands.append((nip - 0.06, nip + 0.06))
    mixed = 0
    for mat in {m for m in basemesh.data.materials if m and m.use_nodes}:
        nt = mat.node_tree
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
        if out is None or not out.inputs["Surface"].links:
            continue
        skin = out.inputs["Surface"].links[0].from_socket
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(tc.outputs["Object"], sep.inputs[0])

        def math(op, a, b=None):
            m = nt.nodes.new("ShaderNodeMath")
            m.operation = op
            for i, v in enumerate((a, b)):
                if v is None:
                    continue
                if isinstance(v, (int, float)):
                    m.inputs[i].default_value = float(v)
                else:
                    nt.links.new(v, m.inputs[i])
            return m.outputs[0]

        band = None
        for lo, hi in bands:
            b = math("MULTIPLY", math("GREATER_THAN", sep.outputs["Z"], lo), math("LESS_THAN", sep.outputs["Z"], hi))
            band = b if band is None else math("MAXIMUM", band, b)
        fac = math("MULTIPLY", band, math("LESS_THAN", math("ABSOLUTE", sep.outputs["X"]), 0.24))
        grey = nt.nodes.new("ShaderNodeBsdfPrincipled")
        grey.inputs["Base Color"].default_value = (0.32, 0.33, 0.35, 1.0)
        grey.inputs["Roughness"].default_value = 0.8
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(fac, mix.inputs["Fac"])
        nt.links.new(skin, mix.inputs[1])
        nt.links.new(grey.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
        mixed += 1
    return f"underwear: {mixed} materials masked, bands {[(round(a, 3), round(b, 3)) for a, b in bands]}"


LIT = (("Key", -40.0, 30.0, 2.5), ("Fill", 60.0, 10.0, 0.5), ("Rim", 160.0, 20.0, 4.0))


def turnaround_scene(lit: bool = False, back: bool = False) -> None:
    """lit=False: uniform white world, no lights. lit=True: LIT suns, azimuths relative to the camera."""
    sc = bpy.context.scene
    for o in [o for o in sc.objects if o.type == "LIGHT"]:
        bpy.data.objects.remove(o, do_unlink=True)
    bg = sc.world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.15, 0.15, 0.15, 1.0) if lit else (1.0, 1.0, 1.0, 1.0)
    if lit:
        for name, az, el, strength in LIT:
            add_sun(name, direction(az + (180.0 if back else 0.0), el), strength)


def turnaround_cameras(basemesh) -> dict:
    pts = [basemesh.matrix_world @ v.co for v in basemesh.data.vertices]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    centre = (lo + hi) / 2
    scale = max(hi.x - lo.x, hi.z - lo.z) * 1.06
    out = {}
    for name, y in (("tpose_front", -1.0), ("tpose_back", 1.0)):
        data = bpy.data.cameras.new(name)
        data.type = "ORTHO"
        data.ortho_scale = scale
        data.clip_start = 0.01
        cam = bpy.data.objects.new(name, data)
        bpy.context.scene.collection.objects.link(cam)
        cam.location = centre + Vector((0.0, 4.0 * y, 0.0))
        cam.rotation_euler = Vector((0.0, -y, 0.0)).to_track_quat("-Z", "Y").to_euler()
        out[name] = cam
    return out


def closeup_camera(rig, res: int, side: str = "L", palm: bool = False):
    wrist = rig.matrix_world @ rig.pose.bones[f"wrist.{side}"].head      # posed (T-pose), not rest
    tip = rig.matrix_world @ rig.pose.bones[f"finger3-3.{side}"].tail
    name = f"closeup_{'palm' if palm else ''}{side}"
    data = bpy.data.cameras.new(name)
    data.type = "ORTHO"
    data.ortho_scale = (tip - wrist).length / 0.59
    data.clip_start = 0.01
    cam = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(cam)
    centre = wrist + (tip - wrist) * 0.15
    up = -1.0 if palm else 1.0
    cam.location = centre + Vector((0.0, 0.0, up))
    cam.rotation_euler = Vector((0.0, 0.0, -up)).to_track_quat("-Z", "Y").to_euler()
    return cam


def view_camera(name: str, centre, yaw: float, scale: float):
    """Orthographic camera on `centre`, yaw degrees around Z from the front (+ toward the actor's left)."""
    data = bpy.data.cameras.new(name)
    data.type = "ORTHO"
    data.ortho_scale = scale
    data.clip_start = 0.01
    cam = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(cam)
    d = direction(yaw, 0.0)
    cam.location = centre + d * 2.0
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    return cam


def face_camera(rig):
    """Orthographic front view of the face, 0.22 m frame (chin to hairline)."""
    data = bpy.data.cameras.new("closeup_face")
    data.type = "ORTHO"
    data.ortho_scale = 0.22
    data.clip_start = 0.01
    cam = bpy.data.objects.new("closeup_face", data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = bone_world(rig, "head", 0.35) + Vector((0.0, -2.0, -0.01))
    cam.rotation_euler = Vector((0.0, 1.0, 0.0)).to_track_quat("-Z", "Y").to_euler()
    return cam


def dump_screen(basemesh, cam, path: Path) -> None:
    import numpy as np
    from bpy_extras.object_utils import world_to_camera_view  # type: ignore
    off = [m for m in basemesh.modifiers if m.type not in ("ARMATURE", "CORRECTIVE_SMOOTH") and m.show_viewport]
    for m in off:   # keep helper vertices so indices match mesh.npz
        m.show_viewport = False
    bpy.context.view_layer.update()
    ev = basemesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    mw = ev.matrix_world
    sc = bpy.context.scene
    pos = [mw @ v.co for v in me.vertices]
    xy = np.array([tuple(world_to_camera_view(sc, cam, q))[:2] for q in pos])
    nrm = np.array([tuple((mw.to_3x3() @ v.normal).normalized()) for v in me.vertices])
    ev.to_mesh_clear()
    for m in off:
        m.show_viewport = True
    bpy.context.view_layer.update()
    # visible: nothing rendered lies between the vertex (lifted 2 mm) and the camera
    fwd = (cam.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized()
    dg = bpy.context.evaluated_depsgraph_get()
    vis = np.array([not sc.ray_cast(dg, q - fwd * 0.002, -fwd)[0] for q in pos])
    np.savez_compressed(path, xy=xy, normal=nrm, visible=vis, toward=-np.array(tuple(fwd)))


def place_camera(target: Vector, yaw: float, pitch: float, height: float):
    cam = bpy.data.objects.get("GradeCam")
    if cam is None:
        data = bpy.data.cameras.new("GradeCam")
        data.lens = LENS
        data.sensor_width = SENSOR
        data.sensor_fit = "VERTICAL"
        data.sensor_height = SENSOR
        data.clip_start = 0.01
        cam = bpy.data.objects.new("GradeCam", data)
        bpy.context.scene.collection.objects.link(cam)
    dist = height * LENS / SENSOR
    d = direction(yaw, pitch)
    cam.location = target + d * dist
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam


def setup_scene(samples: int, res: int) -> None:
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.seed = 0
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        sc.cycles.device = "GPU"
    except Exception:  # noqa: BLE001
        sc.cycles.device = "CPU"
    sc.render.resolution_x = res
    sc.render.resolution_y = res
    sc.render.film_transparent = False
    sc.view_settings.view_transform = VIEW
    world = bpy.data.worlds.new("Grey") if sc.world is None else sc.world
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.3, 0.3, 0.3, 1.0)
    bg.inputs["Strength"].default_value = 1.0
    add_sun("Key", direction(KEY_AZ, KEY_EL), 3.0)
    add_sun("Fill", direction(KEY_AZ + 180.0, KEY_EL), 0.6)


# Linear RGB (major, minor) for the MPFB EnhancedEye iris; the default material is blue.
IRIS = {"brown": ((0.20, 0.09, 0.035), (0.07, 0.032, 0.014)), "dark_brown": ((0.09, 0.04, 0.015), (0.035, 0.016, 0.007)),
        "hazel": ((0.25, 0.16, 0.06), (0.09, 0.08, 0.03)), "green": ((0.12, 0.20, 0.08), (0.05, 0.08, 0.03))}


def dress(basemesh, root: Path, garments: bool = True, eye_color: str | None = None) -> list[str]:
    HS = base_body._mpfb("mpfb.services.humanservice", "HumanService")
    notes = []
    eyes = HS.add_mhclo_asset(str(root / EYES_REL), basemesh, asset_type="Eyes",
                              material_type="PROCEDURAL_EYES")
    notes.append(f"eyes: {eyes.name if eyes else 'none'}")
    if eyes is not None and eye_color in IRIS:
        for m in eyes.data.materials:
            for n in m.node_tree.nodes:
                if n.type == "GROUP" and n.node_tree and n.node_tree.name == "EnhancedEye":
                    n.inputs["IrisMajorColor"].default_value = (*IRIS[eye_color][0], 1.0)
                    n.inputs["IrisMinorColor"].default_value = (*IRIS[eye_color][1], 1.0)
                    notes.append(f"iris: {eye_color}")
    for rel, colour in () if not garments else ((SHIRT_REL, (0.32, 0.33, 0.35)), (PANTS_REL, (0.10, 0.11, 0.13))):
        g = HS.add_mhclo_asset(str(root / rel), basemesh, asset_type="Clothes", material_type="MAKESKIN")
        if g is None:
            raise SystemExit(f"render_skin: garment {rel} did not load")
        g.data.materials.clear()
        g.data.materials.append(plain_material(f"Garment{len(notes)}", colour))
        # Lift the garment 4 mm off the body: the mhclo offsets leave nipples and shoulder
        # tips poking through on this phenotype.
        disp = g.modifiers.new(name="minimax_lift", type="DISPLACE")
        disp.strength = 0.004
        disp.mid_level = 0.0
        notes.append(f"garment: {g.name}")
    return notes


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--phenotype", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--skin", action="append", required=True)
    ap.add_argument("--samples", type=int, default=128)
    ap.add_argument("--res", type=int, default=1600)
    ap.add_argument("--sss-label")
    ap.add_argument("--turnaround", action="store_true")
    ap.add_argument("--wear", choices=["underwear"], default="underwear")
    ap.add_argument("--view", choices=["AgX", "Standard"], default="AgX")
    ap.add_argument("--closeup", action="store_true")
    ap.add_argument("--dump-closeup", help="npz: posed vertex screen xy (0..1, y up) and world normals, closeup camera")
    ap.add_argument("--dump-dir", help="dir: <camera>.npz per close-up camera (xy, normal, visible)")
    ap.add_argument("--light", choices=["white", "lit", "both"], default="white")
    ap.add_argument("--deform", choices=["lbs", "smooth"], default="lbs",
                    help="smooth: corrective smooth bound at rest; removes the T-pose trapezius fold")
    ap.add_argument("--subdiv", type=int, default=1,
                    help="render subdivision levels; 1 (default, operator-accepted 2026-11-20) removes the "
                         "shoulder shadow-terminator flap; 0 for renders comparable with pre-2026-11-20 ones")
    ap.add_argument("--lip-detail", type=float, default=0.0,
                    help="gain of the procedural lip relief in the Human.lips shader (0 = off)")
    a = ap.parse_args(argv)
    global VIEW
    VIEW = a.view
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    root = base_body._repo_root()
    base_body.enable_mpfb()
    basemesh, rig, _m, _d = base_body.build_human(json.loads(Path(a.phenotype).read_text()))
    phenotype = json.loads(Path(a.phenotype).read_text())
    notes = dress(basemesh, root, garments=not a.turnaround, eye_color=phenotype.get("eye_color"))
    setup_scene(a.samples, a.res)
    cams = None
    if a.turnaround:
        notes += tpose(rig)
        notes.append(deform(basemesh, rig, a.deform))
        notes.append(subdivide(basemesh, a.subdiv))
        turnaround_scene()
        cams = turnaround_cameras(basemesh)
        if a.closeup:
            cams["closeup_L"] = closeup_camera(rig, a.res)
            cams["closeup_R"] = closeup_camera(rig, a.res, "R")
            cams["closeup_palmL"] = closeup_camera(rig, a.res, "L", palm=True)
            cams["closeup_face"] = face_camera(rig)
            head = bone_world(rig, "head", 0.35) + Vector((0.0, 0.0, -0.01))
            cams["closeup_face34L"] = view_camera("closeup_face34L", head, 55.0, 0.24)
            cams["closeup_face34R"] = view_camera("closeup_face34R", head, -55.0, 0.24)
            pb = rig.pose.bones
            ua = rig.matrix_world @ ((pb["upperarm01.L"].head + pb["lowerarm01.L"].head) / 2)
            cams["closeup_uarmL"] = view_camera("closeup_uarmL", ua + Vector((0.04, 0.0, 0.0)), 0.0, 0.40)
            knees = rig.matrix_world @ ((pb["lowerleg01.L"].head + pb["lowerleg01.R"].head) / 2)
            cams["closeup_legs"] = view_camera("closeup_legs", knees + Vector((0.0, 0.0, -0.05)), 0.0, 0.95)
            cams["closeup_neck"] = view_camera("closeup_neck", bone_world(rig, "neck01", 0.5) + Vector((0.0, 0.0, -0.02)), 0.0, 0.22)
            if a.dump_dir:
                Path(a.dump_dir).mkdir(parents=True, exist_ok=True)
                for k in [k for k in cams if k.startswith("closeup")]:
                    dump_screen(basemesh, cams[k], Path(a.dump_dir) / f"{k}.npz")
            if a.dump_closeup:
                dump_screen(basemesh, cams["closeup_L"], Path(a.dump_closeup))
    HS = base_body._mpfb("mpfb.services.humanservice", "HumanService")
    fr = {k: v for k, v in frames(rig).items() if not k.startswith("_")}
    written = []
    jobs = [(spec.split("=", 1)[0], Path(spec.split("=", 1)[1]), "MAKESKIN") for spec in a.skin]
    if a.sss_label:
        jobs.append((a.sss_label + "_sss", dict((j[0], j[1]) for j in jobs)[a.sss_label], "ENHANCED_SSS"))
    for label, skin_dir, skin_type in jobs:
        mhmats = sorted(skin_dir.glob("*.mhmat"))
        if len(mhmats) != 1:
            raise SystemExit(f"render_skin: {skin_dir} must hold exactly one .mhmat")
        # Every skin dir names its maps albedo/normal/roughness.png; Blender reuses an image block
        # by name, so without this every later skin renders the first one's maps.
        for img in [i for i in bpy.data.images
                    if Path(bpy.path.abspath(i.filepath)).name in ("albedo.png", "normal.png", "roughness.png", "lip-fields.png")]:
            bpy.data.images.remove(img)
        HS.set_character_skin(str(mhmats[0]), basemesh, skin_type=skin_type)
        notes.append(f"{label}: " + lip_shader(basemesh, skin_dir, a.lip_detail))
        stray = sorted({bpy.path.abspath(n.image.filepath) for m in basemesh.data.materials if m and m.use_nodes
                        for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image and n.image.filepath
                        and Path(bpy.path.abspath(n.image.filepath)).parent.resolve() != skin_dir.resolve()})
        if stray:
            raise SystemExit(f"render_skin: {label} bound images outside {skin_dir}: {stray}")
        unbound = [n.name for m in basemesh.data.materials if m and m.use_nodes
                   for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and (n.image is None or not n.image.has_data and not n.image.filepath)]
        if cams is not None:
            notes.append(underwear(basemesh, rig, str(phenotype.get("gender_presentation", "")).startswith("adult_female")))
            for lit in {"white": (False,), "lit": (True,), "both": (False, True)}[a.light]:
                for name, cam in cams.items():
                    turnaround_scene(lit, back=name.endswith("back"))
                    bpy.context.scene.camera = cam
                    path = out / f"{label}-{name}{'_lit' if lit else ''}.png"
                    bpy.context.scene.render.filepath = str(path)
                    bpy.ops.render.render(write_still=True)
                    written.append(path.name)
            notes.append(f"{label}: {skin_type}, unbound texture nodes {unbound}")
            continue
        frames_iter = fr.items() if skin_type == "MAKESKIN" else [("front", fr["front"])]
        for name, (target, yaw, pitch, height) in frames_iter:
            place_camera(target, yaw, pitch, height)
            path = out / f"{label}-{name}.png"
            bpy.context.scene.render.filepath = str(path)
            bpy.ops.render.render(write_still=True)
            written.append(path.name)
        notes.append(f"{label}: {skin_type}, unbound texture nodes {unbound}")
        notes.append(f"{label}: images " + str(sorted({bpy.path.abspath(n.image.filepath) for m in basemesh.data.materials
                     if m and m.use_nodes for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image})))
    rec ={"stage": "render", "renders": written, "notes": notes}
    (out / "render.json").write_text(json.dumps(rec, indent=2) + "\n")
    print(json.dumps(rec))


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
