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

import time
import argparse
import json
import math
import sys
from pathlib import Path

import bpy  # type: ignore
from mathutils import Euler, Quaternion, Vector  # type: ignore

VIEW = "AgX"
DEVICE = "GPU"   # CPU whenever --fur: Metal hung in ShaderCache::load_kernel (0% CPU, killed at 19 min) on closeup_uarmL   # --view Standard for comparison with an sRGB target image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import base_body  # noqa: E402

KEY_AZ, KEY_EL = 35.0, 30.0
SENSOR = 36.0
LENS = 85.0
EYES_REL = ".openclinxr-local/provider-cache/eyes/makehuman-default/low-poly.mhclo"
# CC0 Mindfront mesh eyelashes (licence ledger row makehuman-eyelashes01); no texture, coloured here.
LASHES_REL = ".openclinxr-local/provider-cache/facial/sources/makehuman-eyelashes01/extracted/eyelashes"
LASH_RGB = {"dark_brown": (0.030, 0.020, 0.014), "black": (0.012, 0.010, 0.010), "brown": (0.060, 0.038, 0.024)}
# CC0 MakeHuman system assets (2020 CC0 release, header in each .mhclo): without them the parted
# lips show the unlit head interior as an RGB 0 slit.
TEETH_REL = ".openclinxr-local/provider-cache/facial/teeth_base/teeth_base.mhclo"
TONGUE_REL = ".openclinxr-local/provider-cache/facial/tongue01/tongue01.mhclo"
SHIRT_REL = (".openclinxr-local/provider-cache/garments/sources/makehuman-shirts01/"
             "toigo_basic_tucked_t-shirt/toigo_basic_tucked_t-shirt.mhclo")
# CC0 MakeHuman "Hair editor" pack (Tomas Klecer): geometry-node curve fur per body region on the hm08 UV.
FUR_REL = ".openclinxr-local/provider-cache/haireditor/hair/haireditor/fur.blend"
FUR_RGB = {"brown": ((0.117, 0.094, 0.047), (0.031, 0.016, 0.004)),
           "dark_brown": ((0.060, 0.040, 0.022), (0.016, 0.009, 0.003)),
           "black": ((0.020, 0.016, 0.013), (0.006, 0.005, 0.004)),
           "blonde": ((0.40, 0.30, 0.16), (0.16, 0.10, 0.04)),
           "grey": ((0.35, 0.33, 0.31), (0.10, 0.09, 0.08))}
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


PORE_ROUGH = 0.08   # roughness added at a pit centre (h = -1); 0.2 read as matte spots on the shiny nose
PORE_RADIUS = 0.5   # pit radius as a fraction of the Voronoi cell; smaller reads as dark specks
# body microrelief (half-width mm, depth in pit units; bump Distance 60 um = 1): adult volar forearm
# ~1.0 closed polygon per mm2 (Trojahn 2015, Skin Res Technol); primary lines 30-100 um deep,
# secondary 5-40 um (PMC9838641). Secondary cells at half the primary size.
FURROW_PRIMARY = (0.08, 0.6)
FURROW_SECONDARY = (0.05, 0.25)
# oriented primary lines (--furrow-lines): long near-straight furrows in 3 sets, two crossing at +-30 deg
# to the limb axis (world X in T-pose) and a weaker circumferential set, forming rhomboids. (dir, depth scale)
LINE_SETS = (((0.5, 0.612, 0.612), 1.0), ((-0.5, 0.612, 0.612), 1.0), ((1.0, 0.0, 0.0), 0.5))


def pore_shader(basemesh, skin_dir: Path, gain: float, spacing_mm: float, body_mm: float = 0.0,
                furrow_mm: float = 0.0, cavity: float = 0.0, lines_mm: float = 0.0,
                rough: float = PORE_ROUGH, depth: float = 1.0, spec_occl: float = 0.0, graze: float = 0.0,
                micro: str = "", micro_mm: float = 50.0, micro_amp: float = 0.0) -> str:
    """Pores at one physical scale on every skin material (lips excluded). The atlas resolves
    0.15-0.6 mm detail only on the face (0.16-0.24 mm/texel); arms, torso and legs sit at
    0.32-0.54 mm/texel, so their pores cannot live in the maps. Two object-space Voronoi (F1)
    lattices, --pore-spacing mm and 1.5x that; each cell's pit radius varies with its random
    colour (0.6..1.4 x PORE_RADIUS). With pore-map.png in the skin (pore_map.py), R x 1.5 scales
    the pit depth, G picks the coarse lattice and B x 2 scales the pit radius; without it, depth 1
    on the fine lattice."""
    if gain <= 0:
        return "pore shader: off"
    pmap = skin_dir / "pore-map.png"
    done = []
    for mat in {m for m in basemesh.data.materials if m and m.use_nodes and not m.name.endswith(".lips")}:
        nt = mat.node_tree
        N, Lk = nt.nodes, nt.links
        if "bumpmap" not in N or "Principled BSDF" not in N:
            continue
        tc = N.new("ShaderNodeTexCoord")

        def math(op, x, y):
            m = N.new("ShaderNodeMath")
            m.operation = op
            for k, val in enumerate((x, y)):
                if isinstance(val, (int, float)):
                    m.inputs[k].default_value = val
                else:
                    Lk.new(val, m.inputs[k])
            return m.outputs[0]

        pm = None
        if pmap.exists():
            img = N.new("ShaderNodeTexImage")
            img.image = bpy.data.images.get(pmap.name) or bpy.data.images.load(str(pmap))
            img.image.colorspace_settings.name = "Non-Color"
            pm = N.new("ShaderNodeSeparateColor")
            Lk.new(img.outputs["Color"], pm.inputs["Color"])

        def pits(mm, frac=PORE_RADIUS):
            vor = N.new("ShaderNodeTexVoronoi")
            vor.feature = "F1"
            vor.inputs["Scale"].default_value = 1000.0 / mm
            vor.inputs["Randomness"].default_value = 0.9
            Lk.new(tc.outputs["Object"], vor.inputs["Vector"])
            sep = N.new("ShaderNodeSeparateColor")
            Lk.new(vor.outputs["Color"], sep.inputs["Color"])
            radius = math("ADD", math("MULTIPLY", sep.outputs["Red"], 0.8 * frac), 0.6 * frac)
            if pm is not None:
                radius = math("MULTIPLY", radius, math("MULTIPLY", pm.outputs["Blue"], 2.0))
            ramp = N.new("ShaderNodeMapRange")
            ramp.interpolation_type = "SMOOTHERSTEP"
            ramp.inputs["From Min"].default_value = 0.0
            Lk.new(radius, ramp.inputs["From Max"])
            ramp.inputs["To Min"].default_value = 0.0
            ramp.inputs["To Max"].default_value = 1.0
            Lk.new(vor.outputs["Distance"], ramp.inputs["Value"])
            return math("SUBTRACT", ramp.outputs["Result"], 1.0)       # 0 on skin, -1 at a pit centre

        def furrows(mm, half_w_mm, depth, seed):
            # microrelief furrow network: Voronoi cell edges, 4D with a seed so cells do not share the pit lattice
            vor = N.new("ShaderNodeTexVoronoi")
            vor.voronoi_dimensions = "4D"
            vor.feature = "DISTANCE_TO_EDGE"
            vor.inputs["Scale"].default_value = 1000.0 / mm
            vor.inputs["Randomness"].default_value = 1.0
            vor.inputs["W"].default_value = seed
            Lk.new(tc.outputs["Object"], vor.inputs["Vector"])
            ramp = N.new("ShaderNodeMapRange")
            ramp.interpolation_type = "SMOOTHERSTEP"
            ramp.inputs["From Min"].default_value = 0.0
            ramp.inputs["From Max"].default_value = half_w_mm / mm
            ramp.inputs["To Min"].default_value = -depth
            ramp.inputs["To Max"].default_value = 0.0
            Lk.new(vor.outputs["Distance"], ramp.inputs["Value"])
            return ramp.outputs["Result"]                               # 0 on a plateau, -depth in a furrow

        def lines(mm, half_w_mm, depth, d, seed):
            # parallel furrows: distance to the nearest level of p.d at mm spacing, wobbled by noise,
            # depth varied per line by a second noise
            dot = N.new("ShaderNodeVectorMath")
            dot.operation = "DOT_PRODUCT"
            Lk.new(tc.outputs["Object"], dot.inputs[0])
            dot.inputs[1].default_value = d
            wob = N.new("ShaderNodeTexNoise")
            wob.noise_dimensions = "4D"
            wob.inputs["Scale"].default_value = 1000.0 / (6 * mm)
            wob.inputs["W"].default_value = seed
            Lk.new(tc.outputs["Object"], wob.inputs["Vector"])
            u = math("ADD", math("MULTIPLY", dot.outputs["Value"], 1000.0 / mm), math("MULTIPLY", wob.outputs["Fac"], 1.5))
            dist = math("SUBTRACT", 0.5, math("ABSOLUTE", math("SUBTRACT", math("FRACT", u, 0.0), 0.5), 0.0))
            ramp = N.new("ShaderNodeMapRange")
            ramp.interpolation_type = "SMOOTHERSTEP"
            ramp.inputs["From Min"].default_value = 0.0
            ramp.inputs["From Max"].default_value = half_w_mm / mm
            ramp.inputs["To Min"].default_value = -1.0
            ramp.inputs["To Max"].default_value = 0.0
            Lk.new(dist, ramp.inputs["Value"])
            var = N.new("ShaderNodeTexNoise")
            var.noise_dimensions = "4D"
            var.inputs["Scale"].default_value = 1000.0 / (3 * mm)
            var.inputs["W"].default_value = seed + 11.0
            Lk.new(tc.outputs["Object"], var.inputs["Vector"])
            amp = math("MULTIPLY", math("ADD", math("MULTIPLY", var.outputs["Fac"], 1.4), 0.3), depth)
            return math("MULTIPLY", ramp.outputs["Result"], amp)

        fine, coarse = pits(spacing_mm), pits(1.5 * spacing_mm)
        if pm is not None:
            mix = N.new("ShaderNodeMix")
            mix.data_type = "FLOAT"
            Lk.new(pm.outputs["Green"], mix.inputs["Factor"])
            Lk.new(fine, mix.inputs["A"])
            Lk.new(coarse, mix.inputs["B"])
            h = math("MULTIPLY", mix.outputs["Result"], math("MULTIPLY", pm.outputs["Red"], 1.5))
        else:
            h = fine
        bmap = skin_dir / "pore-body.png"
        hb = None
        if body_mm > 0 and bmap.exists():
            # follicle-spaced lattice off the face: same pit size in mm as the fine lattice, lower density
            bimg = N.new("ShaderNodeTexImage")
            bimg.image = bpy.data.images.get(bmap.name) or bpy.data.images.load(str(bmap))
            bimg.image.colorspace_settings.name = "Non-Color"
            sparse = pits(body_mm, PORE_RADIUS * spacing_mm / body_mm)
            if furrow_mm > 0:
                for cell, half_w, depth, seed in ((furrow_mm, *FURROW_PRIMARY, 3.7),
                                                  (0.5 * furrow_mm, *FURROW_SECONDARY, 8.1)):
                    sparse = math("MINIMUM", sparse, furrows(cell, half_w, depth, seed))
            if lines_mm > 0:
                for k, (d, scale) in enumerate(LINE_SETS):
                    sparse = math("MINIMUM", sparse, lines(lines_mm, FURROW_PRIMARY[0], FURROW_PRIMARY[1] * scale, d, 5.3 + 7 * k))
            micro_h = None
            if micro and micro_amp > 0:
                # tiled microrelief height (micro_height.py), box-projected in object space at micro_mm per tile;
                # std micro_amp pit units; drives the bump height only (no cavity/roughness/spec terms), body only via pore-body.png
                mimg = N.new("ShaderNodeTexImage")
                mimg.image = bpy.data.images.get(Path(micro).name) or bpy.data.images.load(str(micro))
                mimg.image.colorspace_settings.name = "Non-Color"
                mimg.projection, mimg.projection_blend = "BOX", 0.3
                sc = N.new("ShaderNodeVectorMath")
                sc.operation = "SCALE"
                Lk.new(tc.outputs["Object"], sc.inputs[0])
                sc.inputs["Scale"].default_value = 1000.0 / micro_mm
                Lk.new(sc.outputs["Vector"], mimg.inputs["Vector"])
                micro_h = math("MULTIPLY", math("SUBTRACT", mimg.outputs["Color"], 0.5), 8.0 * micro_amp)
            if pm is not None:
                sparse = math("MULTIPLY", sparse, math("MULTIPLY", pm.outputs["Red"], 1.5))
            bmix = N.new("ShaderNodeMix")
            bmix.data_type = "FLOAT"
            Lk.new(bimg.outputs["Color"], bmix.inputs["Factor"])
            Lk.new(h, bmix.inputs["A"])
            Lk.new(sparse, bmix.inputs["B"])
            h = bmix.outputs["Result"]
            if micro_h is not None:
                hb = math("ADD", h, math("MULTIPLY", micro_h, bimg.outputs["Color"]))
        bump = N.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = min(1.0, gain)
        if graze > 0:   # bump has no masking: at grazing view a pit hides behind its rim; fade the bump by N.V / graze
            geo = N.new("ShaderNodeNewGeometry")
            ndv = N.new("ShaderNodeVectorMath")
            ndv.operation = "DOT_PRODUCT"
            Lk.new(geo.outputs["Normal"], ndv.inputs[0])
            Lk.new(geo.outputs["Incoming"], ndv.inputs[1])
            fade = math("MULTIPLY", ndv.outputs["Value"], 1.0 / graze)
            fade.node.use_clamp = True
            Lk.new(math("MULTIPLY", fade, min(1.0, gain)), bump.inputs["Strength"])
        bump.inputs["Distance"].default_value = 0.00006 * gain * depth
        Lk.new(hb if hb is not None else h, bump.inputs["Height"])
        bsdf = N["Principled BSDF"]
        prev = bsdf.inputs["Normal"].links[0].from_socket if bsdf.inputs["Normal"].is_linked else N["bumpmap"].outputs["Normal"]
        Lk.new(prev, bump.inputs["Normal"])
        Lk.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        if cavity > 0 and bsdf.inputs["Base Color"].is_linked:   # bump has no self-occlusion: darken the pit floor
            mixc = N.new("ShaderNodeMix")
            mixc.data_type = "RGBA"
            mixc.blend_type = "MULTIPLY"
            mixc.inputs["Factor"].default_value = 1.0
            Lk.new(bsdf.inputs["Base Color"].links[0].from_socket, mixc.inputs["A"])
            c = math("ADD", math("MULTIPLY", h, cavity), 1.0)
            comb = N.new("ShaderNodeCombineColor")
            for ch in ("Red", "Green", "Blue"):
                Lk.new(c, comb.inputs[ch])
            Lk.new(comb.outputs["Color"], mixc.inputs["B"])
            Lk.new(mixc.outputs["Result"], bsdf.inputs["Base Color"])
        if bsdf.inputs["Roughness"].is_linked:      # pits hold sebum and shade: rougher, no sparkle
            r_src = bsdf.inputs["Roughness"].links[0].from_socket
            Lk.new(math("SUBTRACT", r_src, math("MULTIPLY", h, rough)), bsdf.inputs["Roughness"])
        if spec_occl > 0:     # bump has no self-shadowing: the lit pit wall sparkles; occlude its specular
            sock = bsdf.inputs["Specular IOR Level"]
            src = sock.links[0].from_socket if sock.is_linked else sock.default_value
            Lk.new(math("MULTIPLY", src, math("MAXIMUM", math("ADD", math("MULTIPLY", h, spec_occl), 1.0), 0.0)), sock)
        done.append(mat.name)
    return (f"pore shader: gain {gain}, spacing {spacing_mm} mm, body spacing {body_mm} mm, furrow cell {furrow_mm} mm, lines {lines_mm} mm, "
            f"cavity {cavity}, map {'pore-map' if pmap.exists() else 'none'}, body map {(skin_dir / 'pore-body.png').exists()}, "
            f"materials {sorted(done)}")


def jaw_close(rig, deg: float) -> str:
    """Rotate the jaw bone about world X by deg (positive raises the chin; the body faces -Y).
    The MakeHuman rest mouth is parted ~1 mm, which renders as a black slit under the key light."""
    bpy.context.view_layer.update()
    pb = rig.pose.bones["jaw"]
    m = rig.matrix_world @ pb.matrix
    tail0 = m @ Vector((0.0, pb.length, 0.0))
    q_world = Quaternion((1.0, 0.0, 0.0), math.radians(-deg))
    rot = m.to_quaternion()
    pb.rotation_mode = "QUATERNION"
    pb.rotation_quaternion = pb.rotation_quaternion @ (rot.inverted() @ q_world @ rot)
    bpy.context.view_layer.update()
    m = rig.matrix_world @ pb.matrix
    dz = (m @ Vector((0.0, pb.length, 0.0)) - tail0).z * 1000
    return f"jaw: {deg:+.2f} deg about world X, tail dz {dz:+.2f} mm"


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


def underwear_bands(rig, female: bool) -> list:
    hip = (rig.matrix_world @ rig.data.bones["upperleg01.L"].head_local).z
    bands = [(hip - 0.07, hip + 0.10)]
    if female:
        nip = (rig.matrix_world @ rig.data.bones["breast.L"].tail_local).z
        bands.append((nip - 0.06, nip + 0.06))
    return bands


FINGER_BARE_MM = 12.0   # terminal hair on the fingers stops at the proximal phalanx; middle/distal segments bare


# Male trunk hair concentrates on the sternum and the linea alba and thins laterally (Setty 1970, chest
# patterns; Ferriman-Gallwey scoring sites). Per region: (sigma m across |x|, kept share far from the midline).
MIDLINE = {"chest": (0.07, 0.2), "belly": (0.035, 0.1)}


def fur_midline(sigma: float, floor: float, seed: int):
    """GN group keeping each curve with probability floor + (1 - floor) exp(-(x / sigma)^2), x = curve mean x."""
    ng = bpy.data.node_groups.new(f"minimax_fur_midline_{seed}", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    gi, go = N.new("NodeGroupInput"), N.new("NodeGroupOutput")
    ev = N.new("GeometryNodeFieldOnDomain")
    ev.domain, ev.data_type = "CURVE", "FLOAT_VECTOR"
    L.new(N.new("GeometryNodeInputPosition").outputs[0], ev.inputs[0])
    sep = N.new("ShaderNodeSeparateXYZ")
    L.new(ev.outputs[0], sep.inputs[0])

    def math(op, a, b):
        m = N.new("ShaderNodeMath")
        m.operation = op
        for i, v in enumerate((a, b)):
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = float(v)
            else:
                L.new(v, m.inputs[i])
        return m.outputs[0]
    z = math("DIVIDE", sep.outputs["X"], sigma)
    keep = math("ADD", floor, math("MULTIPLY", 1.0 - floor, math("EXPONENT", math("MULTIPLY", math("MULTIPLY", z, z), -1.0), 0.0)))
    rnd = N.new("FunctionNodeRandomValue")
    rnd.data_type = "FLOAT"
    rnd.inputs["Seed"].default_value = seed
    ev2 = N.new("GeometryNodeFieldOnDomain")
    ev2.domain, ev2.data_type = "CURVE", "FLOAT"
    L.new(rnd.outputs["Value"], ev2.inputs[0])
    dg = N.new("GeometryNodeDeleteGeometry")
    dg.domain = "CURVE"
    L.new(gi.outputs[0], dg.inputs["Geometry"])
    L.new(math("GREATER_THAN", ev2.outputs[0], keep), dg.inputs["Selection"])
    L.new(dg.outputs[0], go.inputs[0])
    return ng


def fur_flatten(surface, k: float, floor_mm: float = 0.3):
    """GN group pulling each curve point toward the posed surface: height h above the nearest face along
    its normal becomes floor + (1 - k)(h - floor) for h > floor."""
    ng = bpy.data.node_groups.new("minimax_fur_flatten", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    gi, go = N.new("NodeGroupInput"), N.new("NodeGroupOutput")
    oi = N.new("GeometryNodeObjectInfo")
    oi.inputs["Object"].default_value = surface
    oi.transform_space = "RELATIVE"
    pos = N.new("GeometryNodeInputPosition").outputs[0]
    sn = N.new("GeometryNodeSampleNearestSurface")
    sn.data_type = "FLOAT_VECTOR"
    L.new(oi.outputs["Geometry"], sn.inputs["Mesh"])
    L.new(N.new("GeometryNodeInputNormal").outputs[0], sn.inputs["Value"])
    L.new(pos, sn.inputs["Sample Position"])
    sq = N.new("GeometryNodeSampleNearestSurface")
    sq.data_type = "FLOAT_VECTOR"
    L.new(oi.outputs["Geometry"], sq.inputs["Mesh"])
    L.new(N.new("GeometryNodeInputPosition").outputs[0], sq.inputs["Value"])
    L.new(pos, sq.inputs["Sample Position"])
    nrm = N.new("ShaderNodeVectorMath")
    nrm.operation = "NORMALIZE"
    L.new(sn.outputs["Value"], nrm.inputs[0])
    d = N.new("ShaderNodeVectorMath")
    d.operation = "SUBTRACT"
    L.new(pos, d.inputs[0])
    L.new(sq.outputs["Value"], d.inputs[1])
    h = N.new("ShaderNodeVectorMath")
    h.operation = "DOT_PRODUCT"
    L.new(d.outputs[0], h.inputs[0])
    L.new(nrm.outputs[0], h.inputs[1])
    ex = N.new("ShaderNodeMath")
    ex.operation = "SUBTRACT"
    L.new(h.outputs["Value"], ex.inputs[0])
    ex.inputs[1].default_value = floor_mm / 1000.0
    mx = N.new("ShaderNodeMath")
    mx.operation = "MAXIMUM"
    L.new(ex.outputs[0], mx.inputs[0])
    mx.inputs[1].default_value = 0.0
    sc = N.new("ShaderNodeVectorMath")
    sc.operation = "SCALE"
    L.new(nrm.outputs[0], sc.inputs[0])
    mul = N.new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    L.new(mx.outputs[0], mul.inputs[0])
    mul.inputs[1].default_value = -k
    L.new(mul.outputs[0], sc.inputs["Scale"])
    sp = N.new("GeometryNodeSetPosition")
    L.new(gi.outputs[0], sp.inputs["Geometry"])
    L.new(sc.outputs[0], sp.inputs["Offset"])
    L.new(sp.outputs[0], go.inputs[0])
    return ng


def thin_guides(curves, r: float = 0.01, q: float = 75.0, seed: int = 0) -> int:
    """Seeded removal of template guide curves in hot spots: a guide with n root neighbours within r is kept
    with probability min(1, n_q / n), n_q the q-th percentile of n over the template. Returns curves removed."""
    import numpy as np
    from mathutils.kdtree import KDTree  # type: ignore
    R = [curves.points[c.first_point_index].position.copy() for c in curves.curves]
    kd = KDTree(len(R))
    for i, p in enumerate(R):
        kd.insert(p, i)
    kd.balance()
    n = np.array([len(kd.find_range(p, r)) - 1 for p in R])
    cap = max(np.percentile(n, q), 1.0)
    drop = np.nonzero(np.random.default_rng(seed).random(len(n)) > np.minimum(1.0, cap / np.maximum(n, 1)))[0]
    if len(drop):
        curves.remove_curves(indices=[int(i) for i in drop])
    return len(drop)


def finger_mask(rig):
    """Edge mesh along the posed middle and distal phalanges of both hands (finger*-2, finger*-3)."""
    verts, edges = [], []
    for side in ("L", "R"):
        for f in range(1, 6):
            for seg in (2, 3):
                pb = rig.pose.bones[f"finger{f}-{seg}.{side}"]
                verts += [rig.matrix_world @ pb.head, rig.matrix_world @ pb.tail]
                edges.append((len(verts) - 2, len(verts) - 1))
    me = bpy.data.meshes.new("minimax_finger_mask")
    me.from_pydata([tuple(v) for v in verts], edges, [])
    ob = bpy.data.objects.new("minimax_finger_mask", me)
    bpy.context.scene.collection.objects.link(ob)
    ob.hide_render = True
    return ob


def fur_cut(bands: list, half_x: float = 0.24, mask=None, bare_mm: float = FINGER_BARE_MM):
    """GN group deleting curve points inside the underwear bands, so fur never covers the briefs,
    and within bare_mm of the mask edges (middle/distal phalanges)."""
    ng = bpy.data.node_groups.new("minimax_fur_cut", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    gi, go = N.new("NodeGroupInput"), N.new("NodeGroupOutput")
    sep = N.new("ShaderNodeSeparateXYZ")
    L.new(N.new("GeometryNodeInputPosition").outputs[0], sep.inputs[0])

    def math(op, a, b):
        m = N.new("ShaderNodeMath")
        m.operation = op
        for i, v in enumerate((a, b)):
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = float(v)
            else:
                L.new(v, m.inputs[i])
        return m.outputs[0]
    band = None
    for lo, hi in bands:
        b = math("MULTIPLY", math("GREATER_THAN", sep.outputs["Z"], lo), math("LESS_THAN", sep.outputs["Z"], hi))
        band = b if band is None else math("MAXIMUM", band, b)
    sel = math("MULTIPLY", band, math("LESS_THAN", math("ABSOLUTE", sep.outputs["X"], 0.0), half_x)) if band else None
    if mask is not None:
        oi = N.new("GeometryNodeObjectInfo")
        oi.inputs["Object"].default_value = mask
        oi.transform_space = "RELATIVE"
        prox = N.new("GeometryNodeProximity")
        prox.target_element = "EDGES"
        L.new(oi.outputs["Geometry"], prox.inputs[0])
        near = math("LESS_THAN", prox.outputs["Distance"], bare_mm / 1000.0)
        sel = near if sel is None else math("MAXIMUM", sel, near)
    dg = N.new("GeometryNodeDeleteGeometry")
    dg.domain = "POINT"
    L.new(gi.outputs[0], dg.inputs["Geometry"])
    L.new(sel, dg.inputs["Selection"])
    L.new(dg.outputs[0], go.inputs[0])
    return ng


def underwear(basemesh, rig, female: bool) -> str:
    """Grey bands mixed into every skin material by object-space position: x within the torso,
    z within the briefs band (and the chest band for a female phenotype). Arms in T-pose sit
    above both bands, so no arm exclusion is needed."""
    bands = underwear_bands(rig, female)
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


def set_region(box: list[int], res: int) -> None:
    x0, y0, x1, y1 = (min(max(v, 0), res) for v in box)
    r = bpy.context.scene.render
    r.use_border, r.use_crop_to_border = True, False
    r.border_min_x, r.border_max_x = x0 / res, x1 / res
    r.border_min_y, r.border_max_y = 1 - y1 / res, 1 - y0 / res


def setup_scene(samples: int, res: int) -> None:
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.seed = 0
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        if DEVICE == "CPU":
            raise RuntimeError("CPU requested")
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


# med_to, med_gain, tint: evolve t17b
SCLERA = {"med_from": 0.0180, "med_to": 0.0230, "med_gain": 0.58, "lat_from": 0.0408, "lat_to": 0.0370,
          "lat_gain": 0.30, "tint": [0.80, 0.477, 0.40], "plica_from": 0.0186, "plica_to": 0.0198,
          "plica_gain": 0.45, "plica": [0.86, 0.60, 0.56]}
SCLERA_NODES: list[dict] = []


def canthus_sclera(eyes) -> str:
    """Conjunctiva toward the canthi and the plica semilunaris on the EnhancedEye white.

    World-space |x| of the shading point drives two smoothstep tints (medial med_from -> med_to,
    lateral lat_from -> lat_to; canthus.py puts the visible medial end at |x| 18 mm) and a plica
    that fills |x| < plica_from with one soft lateral edge to plica_to (a two-sided band read as
    two parallel lines). Values: SCLERA, overridden per skin by <skin>/sclera.json (set_sclera)."""
    mw = eyes.matrix_world
    xs = [abs((mw @ v.co).x) for v in eyes.data.vertices]
    for m in eyes.data.materials:
        nt = m.node_tree
        grp = next((n for n in nt.nodes if n.type == "GROUP" and n.node_tree and n.node_tree.name == "EnhancedEye"), None)
        if grp is None or "EyeWhiteColor" not in grp.inputs:
            continue
        N = nt.nodes.new
        geo, sep = N("ShaderNodeNewGeometry"), N("ShaderNodeSeparateXYZ")
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        ax = N("ShaderNodeMath"); ax.operation = "ABSOLUTE"
        nt.links.new(sep.outputs["X"], ax.inputs[0])

        def ramp():
            r = N("ShaderNodeMapRange"); r.interpolation_type = "SMOOTHSTEP"
            nt.links.new(ax.outputs[0], r.inputs["Value"])
            return r
        med, lat, band = ramp(), ramp(), ramp()
        add = N("ShaderNodeMath"); add.operation = "ADD"; add.use_clamp = True
        nt.links.new(med.outputs["Result"], add.inputs[0]); nt.links.new(lat.outputs["Result"], add.inputs[1])
        mix = N("ShaderNodeMix"); mix.data_type = "RGBA"
        mix.inputs["A"].default_value = tuple(grp.inputs["EyeWhiteColor"].default_value)
        nt.links.new(add.outputs[0], mix.inputs["Factor"])
        mix2 = N("ShaderNodeMix"); mix2.data_type = "RGBA"
        nt.links.new(mix.outputs["Result"], mix2.inputs["A"])
        nt.links.new(band.outputs["Result"], mix2.inputs["Factor"])
        nt.links.new(mix2.outputs["Result"], grp.inputs["EyeWhiteColor"])
        SCLERA_NODES.append({"med": med, "lat": lat, "band": band, "mix": mix, "mix2": mix2})
    set_sclera(SCLERA)
    return f"canthus sclera: eye |x| {min(xs) * 1000:.1f}..{max(xs) * 1000:.1f} mm world"


def set_sclera(p: dict) -> None:
    def rng(r, a, b, lo, hi):
        r.inputs["From Min"].default_value, r.inputs["From Max"].default_value = a, b
        r.inputs["To Min"].default_value, r.inputs["To Max"].default_value = lo, hi
    for n in SCLERA_NODES:
        rng(n["med"], p["med_from"], p["med_to"], p["med_gain"], 0.0)
        rng(n["lat"], p["lat_to"], p["lat_from"], 0.0, p["lat_gain"])
        rng(n["band"], p["plica_from"], p["plica_to"], p["plica_gain"], 0.0)
        n["mix"].inputs["B"].default_value = (*p["tint"], 1.0)
        n["mix2"].inputs["B"].default_value = (*p["plica"], 1.0)


def dress(basemesh, root: Path, garments: bool = True, eye_color: str | None = None,
          lashes: str | None = None, hair_color: str | None = None, canthus: bool = False,
          mouth: bool = False) -> list[str]:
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
                    # limbal ring (iris section 4): MPFB's default is dark blue (0.056, 0.056, 0.117),
                    # which outlined brown irises in navy; use the minor colour at half value
                    n.inputs["IrisSection4Color"].default_value = (*(c * 0.5 for c in IRIS[eye_color][1]), 1.0)
                    notes.append(f"iris: {eye_color}")
    if eyes is not None and canthus:
        notes.append(canthus_sclera(eyes))
    if lashes:
        mhclo = root / LASHES_REL / f"mindfront_eyelashes_{lashes}" / f"mindfront_eyelashes_{lashes}.mhclo"
        la = HS.add_mhclo_asset(str(mhclo), basemesh, asset_type="Eyelashes", material_type="MAKESKIN")
        if la is None:
            raise SystemExit(f"render_skin: eyelashes {mhclo} did not load")
        la.data.materials.clear()
        la.data.materials.append(plain_material("Eyelashes", LASH_RGB.get(hair_color or "", LASH_RGB["dark_brown"]), rough=0.75))
        la.visible_shadow = False      # thick mesh strands cast a striped shadow on the sclera
        notes.append(f"eyelashes: mindfront_eyelashes_{lashes}, {len(la.data.polygons)} faces, colour {hair_color}, no shadow")
    for rel, kind in ((TEETH_REL, "Teeth"), (TONGUE_REL, "Tongue")) if mouth else ():
        o = HS.add_mhclo_asset(str(root / rel), basemesh, asset_type=kind, material_type="MAKESKIN")
        if o is None:
            raise SystemExit(f"render_skin: {kind} {rel} did not load")
        notes.append(f"{kind.lower()}: {o.name}, {len(o.data.polygons)} faces")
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


def body_fur(basemesh, root: Path, regions: dict, length: float, hair_color: str | None, bands: list,
             mask=None, radius: float | None = None, lighten: float = 0.0, flatten: float = 0.0,
             thin_q: float = 75.0) -> str:
    names = [f"fur_{r}" for r in regions]
    with bpy.data.libraries.load(str(root / FUR_REL), link=False) as (src, dst):
        missing = [n for n in names if n not in src.objects]
        dst.objects = [n for n in names if n in src.objects]
    if missing:
        raise SystemExit(f"render_skin: fur regions {missing} not in {FUR_REL}")
    basemesh.add_rest_position_attribute = True
    uv = basemesh.data.uv_layers.active.name
    c1, c2 = FUR_RGB.get(hair_color or "", FUR_RGB["brown"])
    c1, c2 = (tuple(c + (0.45 - c) * lighten for c in col) for col in (c1, c2))
    cut = fur_cut(bands, mask=mask) if bands or mask else None
    flat = fur_flatten(basemesh, flatten) if flatten else None
    out = []
    for o in dst.objects:
        bpy.context.scene.collection.objects.link(o)
        o.data.surface, o.data.surface_uv_map = basemesh, uv
        o.parent, o.matrix_parent_inverse = basemesh, basemesh.matrix_world.inverted()
        thinned = thin_guides(o.data, q=thin_q, seed=len(out))
        prof = o.modifiers["Set Hair Curve Profile"].properties.inputs
        prof.Socket_0.value = regions[o.name[4:]]
        prof.Socket_1.value = length
        if radius:
            prof.Input_3.value = radius
        if cut:
            o.modifiers.new("minimax_fur_cut", "NODES").node_group = cut
        if o.name[4:] in MIDLINE:
            o.modifiers.new("minimax_fur_midline", "NODES").node_group = fur_midline(*MIDLINE[o.name[4:]], seed=7919 + len(out))
        if flat:
            o.modifiers.new("minimax_fur_flatten", "NODES").node_group = flat
        for n in (n for m in o.data.materials if m and m.node_tree for n in m.node_tree.nodes if n.type == "GROUP"):
            n.inputs["Color 1"].default_value, n.inputs["Color 2"].default_value = (*c1, 1.0), (*c2, 1.0)
        out.append(f"{o.name[4:]} {regions[o.name[4:]]} (-{thinned} guides)")
    return f"fur ({hair_color}, length {length}, radius {radius}, lighten {lighten}, flatten {flatten}): " + ", ".join(out)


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
    ap.add_argument("--subdiv", type=int, default=2,
                    help="render subdivision levels; 1 removes the shoulder shadow-terminator flap, 2 (default "
                         "2026-11-22) also rounds the faceted scalp/temple and helix silhouette at +4%% render "
                         "time; 1 for renders comparable with 2026-11-20..22 ones, 0 with older ones")
    ap.add_argument("--eyelashes", choices=["01", "02", "03", "04", "05"], help="fit CC0 Mindfront mesh eyelashes")
    ap.add_argument("--canthus", action="store_true", help="pink conjunctiva toward the canthi and a plica on the sclera")
    ap.add_argument("--sss-weight", type=float, default=0.0,
                    help="Principled Subsurface Weight on every skin material (MAKESKIN leaves it 0; probe)")
    ap.add_argument("--normal-strength", type=float, default=None,
                    help="override the Normal Map node strength on every skin material (probe)")
    ap.add_argument("--ear-sss", type=float, default=0.0,
                    help="Subsurface Weight on Human.ears only (thin cartilage transmits a backlight)")
    ap.add_argument("--ear-sss-mfp", type=float, nargs=3, metavar=("R", "G", "B"),
                    help="ear Subsurface Radius in mm (scale 0.001); unset keeps Blender's 0.05 m scale x (1, 0.2, 0.1). "
                         "Jensen 2001 skin1 diffuse mean free path: 3.67 1.37 0.68")
    ap.add_argument("--jaw-close", type=float, default=0.0, help="raise the jaw this many degrees (closes parted lips)")
    ap.add_argument("--mouth", action="store_true", help="fit CC0 MakeHuman teeth_base and tongue01")
    ap.add_argument("--only", help="comma-separated camera names to render (probes)")
    ap.add_argument("--region", type=int, nargs=4, metavar=("X0", "Y0", "X1", "Y1"),
                    help="Cycles render region in full-frame px, top-left origin; the image stays full size "
                         "(outside the region is black) so window coordinates are unchanged")
    ap.add_argument("--pores", type=float, default=0.0, help="gain of the object-space pore bump on skin (0 = off)")
    ap.add_argument("--pore-spacing", type=float, default=0.5, help="pore cell size, mm")
    ap.add_argument("--pore-rough", type=float, default=PORE_ROUGH, help="roughness added at a pit centre")
    ap.add_argument("--pore-depth", type=float, default=1.0, help="scale on the pore bump Distance (60 um x gain)")
    ap.add_argument("--pore-spec-occl", type=float, default=0.0, help="specular x (1 + h x this) in a pit (h = -1 at the centre; 0 = off)")
    ap.add_argument("--pore-graze", type=float, default=0.0, help="pore bump x clamp(N.V / this) (rim masking at grazing view; 0 = off)")
    ap.add_argument("--pore-cavity", type=float, default=0.0, help="albedo x (1 - this) at a pit centre (0 = off)")
    ap.add_argument("--pore-body-spacing", type=float, default=0.0,
                    help="follicle lattice cell size off the face, mm, where the skin has pore-body.png (0 = off)")
    ap.add_argument("--furrow", type=float, default=0.0,
                    help="microrelief primary polygon size off the face, mm (needs --pore-body-spacing; 0 = off)")
    ap.add_argument("--lip-detail", type=float, default=0.0,
                    help="gain of the procedural lip relief in the Human.lips shader (0 = off)")
    ap.add_argument("--furrow-lines", type=float, default=0.0, help="oriented primary line spacing, mm (0 = off)")
    ap.add_argument("--micro", default="", help="body microrelief height tile (micro_height.py), box-projected")
    ap.add_argument("--micro-mm", type=float, default=50.0, help="physical size of one --micro tile, mm")
    ap.add_argument("--micro-amp", type=float, default=0.0, help="--micro height std in pit units (bump Distance 60 um = 1)")
    ap.add_argument("--fur", help="auto (recipe.fur from the phenotype) or region=density,... (fur.blend regions)")
    ap.add_argument("--device", choices=["GPU", "CPU"], default="GPU")
    ap.add_argument("--fur-length", type=float, default=1.0)
    ap.add_argument("--fur-thin-q", type=float, default=75.0,
                    help="guide hot-spot cap: percentile of template root-neighbour counts within 10 mm (100 = off)")
    ap.add_argument("--fur-flatten", type=float, help="0..1: scale strand height above the posed skin by 1-k (auto: recipe.FUR_FLATTEN)")
    a = ap.parse_args(argv)
    global VIEW, DEVICE
    VIEW, DEVICE = a.view, "CPU" if a.fur else a.device
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    root = base_body._repo_root()
    base_body.enable_mpfb()
    basemesh, rig, _m, _d = base_body.build_human(json.loads(Path(a.phenotype).read_text()))
    phenotype = json.loads(Path(a.phenotype).read_text())
    notes = dress(basemesh, root, garments=not a.turnaround, eye_color=phenotype.get("eye_color"),
                  lashes=a.eyelashes, hair_color=phenotype.get("hair_color"), canthus=a.canthus, mouth=a.mouth)
    setup_scene(a.samples, a.res)
    if a.region:
        set_region(a.region, a.res)
    cams = None
    if a.turnaround:
        notes += tpose(rig)
        if a.jaw_close:
            notes.append(jaw_close(rig, a.jaw_close))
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
        if a.only:
            cams = {k: c for k, c in cams.items() if k in a.only.split(",")}
            if a.dump_dir:
                Path(a.dump_dir).mkdir(parents=True, exist_ok=True)
                for k in [k for k in cams if k.startswith("closeup")]:
                    dump_screen(basemesh, cams[k], Path(a.dump_dir) / f"{k}.npz")
            if a.dump_closeup:
                dump_screen(basemesh, cams["closeup_L"], Path(a.dump_closeup))
    if a.fur:
        import recipe
        sex = "male" if str(phenotype.get("gender_presentation", "")).endswith("_male") else "female"
        regions = (recipe.fur(sex, float(phenotype.get("age", 34))) if a.fur == "auto"
                   else {k: float(v) for k, v in (kv.split("=") for kv in a.fur.split(","))})
        if regions:
            bands = underwear_bands(rig, sex == "female") if a.turnaround else []
            style = recipe.fur_style(sex) if a.fur == "auto" else {"length": 1.0, "radius": None, "lighten": 0.0, "flatten": 0.0}
            notes.append(body_fur(basemesh, root, regions, a.fur_length * style["length"], phenotype.get("hair_color"),
                                  bands, finger_mask(rig) if a.turnaround else None, style["radius"], style["lighten"], style["flatten"] if a.fur_flatten is None else a.fur_flatten, a.fur_thin_q))
    HS = base_body._mpfb("mpfb.services.humanservice", "HumanService")
    fr = {k: v for k, v in frames(rig).items() if not k.startswith("_")}
    written = []
    jobs = [(spec.split("=", 1)[0], Path(spec.split("=", 1)[1]), "MAKESKIN") for spec in a.skin]
    if a.sss_label:
        jobs.append((a.sss_label + "_sss", dict((j[0], j[1]) for j in jobs)[a.sss_label], "ENHANCED_SSS"))
    for label, skin_dir, skin_type in jobs:
        if SCLERA_NODES:
            sj = skin_dir / "sclera.json"
            sp = {**SCLERA, **(json.loads(sj.read_text()) if sj.exists() else {})}
            set_sclera(sp)
            notes.append(f"{label}: sclera {json.dumps(sp, sort_keys=True)}")
        mhmats = sorted(skin_dir.glob("*.mhmat"))
        if len(mhmats) != 1:
            raise SystemExit(f"render_skin: {skin_dir} must hold exactly one .mhmat")
        # Every skin dir names its maps albedo/normal/roughness.png; Blender reuses an image block
        # by name, so without this every later skin renders the first one's maps.
        for img in [i for i in bpy.data.images
                    if Path(bpy.path.abspath(i.filepath)).name in ("albedo.png", "normal.png", "roughness.png", "lip-fields.png", "pore-map.png", "pore-body.png")]:
            bpy.data.images.remove(img)
        HS.set_character_skin(str(mhmats[0]), basemesh, skin_type=skin_type)
        if a.sss_weight:
            for m in [m for m in basemesh.data.materials if m and m.node_tree]:
                for n in [n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"]:
                    n.inputs["Subsurface Weight"].default_value = a.sss_weight
            notes.append(f"{label}: subsurface weight {a.sss_weight} on all skin materials")
        if a.normal_strength is not None:
            k = 0
            for m in [m for m in basemesh.data.materials if m and m.node_tree]:
                for n in [n for n in m.node_tree.nodes if n.type == "NORMAL_MAP"]:
                    n.inputs["Strength"].default_value = a.normal_strength
                    k += 1
            notes.append(f"{label}: normal map strength {a.normal_strength} on {k} nodes")
        if a.ear_sss:
            for m in [m for m in basemesh.data.materials if m and m.node_tree and m.name.endswith(".ears")]:
                for n in [n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"]:
                    n.inputs["Subsurface Weight"].default_value = a.ear_sss
                    if a.ear_sss_mfp:
                        n.inputs["Subsurface Scale"].default_value = 0.001
                        n.inputs["Subsurface Radius"].default_value = a.ear_sss_mfp
                    notes.append(f"{label}: {m.name} subsurface weight {a.ear_sss}, scale "
                                 f"{n.inputs['Subsurface Scale'].default_value:.4g} m, radius "
                                 f"{[round(x, 3) for x in n.inputs['Subsurface Radius'].default_value]}")
        notes.append(f"{label}: " + lip_shader(basemesh, skin_dir, a.lip_detail))
        notes.append(f"{label}: " + pore_shader(basemesh, skin_dir, a.pores, a.pore_spacing, a.pore_body_spacing, a.furrow, a.pore_cavity, a.furrow_lines,
                                                          a.pore_rough, a.pore_depth, a.pore_spec_occl, a.pore_graze,
                                                          a.micro, a.micro_mm, a.micro_amp))
        stray = sorted({bpy.path.abspath(n.image.filepath) for m in basemesh.data.materials if m and m.use_nodes
                        for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image and n.image.filepath
                        and Path(bpy.path.abspath(n.image.filepath)).parent.resolve() != skin_dir.resolve()
                        and not (a.micro and Path(bpy.path.abspath(n.image.filepath)).resolve() == Path(a.micro).resolve())})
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
                    t0 = time.perf_counter()
                    bpy.ops.render.render(write_still=True)
                    written.append(path.name)
                    notes.append(f"{path.name}: render {time.perf_counter() - t0:.1f} s")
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
