"""Eyes: inner-canthus sclera shading on the MPFB eye material."""
from __future__ import annotations

import json

# med_to, med_gain, tint: evolve t17b. lat_to 0.0370 -> 0.0300 (item 18z90): the 3.8 mm lateral ramp in world |x| drew
# two straight vertical bands on the lateral sclera (Tara R, spouse both eyes); over 10.8 mm it reads as a soft shade
SCLERA = {"med_from": 0.0180, "med_to": 0.0230, "med_gain": 0.58, "lat_from": 0.0408, "lat_to": 0.0300,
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


# MPFB CenterCoordinates / EyeCoordinateInfo constants (procedural_eyes.json): UV centre of each
# iris, EyeballSize (MaxSize: IsInRange = UV distance < this), iris edge = IrisToEyeWhiteRelation x EyeballSize.
UV_CENTRES = ((0.295, 0.300), (0.705, 0.700))
EYEBALL_UV = 0.285
IRIS_REL = 0.39   # MPFB default; the procedural look keeps it
VIT_IRIS_UV = 120 / 1024   # Vitruvian -r120 / shipped-GLB iris radius (item 18z79; manifest.json iris_radius_r120); 126 px 18z61-18z78, 113.8 px 18z50-18z60
VIT_IRIS_REL = VIT_IRIS_UV / EYEBALL_UV   # 0.4112: vitruvian_iris moves the procedural edge onto the photo's


def iris_uv(eyes) -> float:
    """The live procedural iris radius in eye UV: the material's IrisToEyeWhiteRelation x EYEBALL_UV."""
    m = eyes.data.materials[0]
    grp = next(n for n in m.node_tree.nodes if n.type == "GROUP" and n.node_tree and n.node_tree.name.startswith("EnhancedEye"))
    return grp.inputs["IrisToEyeWhiteRelation"].default_value * EYEBALL_UV


def find_eyes():
    """The object wearing the MPFB EnhancedEye material (MakeHuman low-poly eyes)."""
    import bpy  # type: ignore
    for o in bpy.data.objects:
        if o.type == "MESH" and any(m and m.node_tree and any(n.type == "GROUP" and n.node_tree and n.node_tree.name.startswith("EnhancedEye")
                                                              for n in m.node_tree.nodes) for m in o.data.materials):
            return o
    return None


def eye_geometry_hash(eyes, evaluated: bool = False) -> dict:
    """sha256[:16] of the eye vertex coordinates (raw or evaluated), matrix_world and dimensions.
    Every eye look step is shading only; this is the guard that it never moved the eyeball."""
    import hashlib

    import bpy  # type: ignore
    import numpy as np
    h = lambda b: hashlib.sha256(b).hexdigest()[:16]
    if evaluated:
        bpy.context.view_layer.update()
        ev = eyes.evaluated_get(bpy.context.evaluated_depsgraph_get())
        me = ev.to_mesh()
    else:
        me = eyes.data
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", co)
    n = len(me.vertices)
    if evaluated:
        ev.to_mesh_clear()
    mw = np.array(eyes.matrix_world, np.float64).ravel()
    dims = np.array(eyes.dimensions, np.float64)
    return {"n_verts": n, "verts": h(co.tobytes()), "matrix_world": h(mw.tobytes()), "dimensions": h(dims.tobytes()),
            "dims_m": [round(float(x), 6) for x in dims]}


GEOMETRY_KEYS = ("n_verts", "verts", "matrix_world", "dimensions")


def assert_same_geometry(a: dict, b: dict, what: str) -> None:
    bad = [k for k in GEOMETRY_KEYS if a.get(k) != b.get(k)]
    if bad:
        raise SystemExit(f"render_skin: eye geometry changed ({what}): {bad} {a} vs {b}")


def _uv_tris(me, mw):
    """World-space position and UV per loop-triangle corner, as numpy arrays (T, 3, 3) and (T, 3, 2)."""
    import numpy as np
    me.calc_loop_triangles()
    uv = me.uv_layers.active.data
    P = np.array([[tuple(mw @ me.vertices[me.loops[li].vertex_index].co) for li in t.loops] for t in me.loop_triangles])
    U = np.array([[tuple(uv[li].uv) for li in t.loops] for t in me.loop_triangles])
    return P, U


def _uv_to_world(P, U, q):
    """World point at UV q (barycentric inside the UV triangle that holds it), or None."""
    import numpy as np
    a, b, c = U[:, 0], U[:, 1], U[:, 2]
    v0, v1, v2 = b - a, c - a, np.asarray(q) - a
    den = v0[:, 0] * v1[:, 1] - v1[:, 0] * v0[:, 1]
    with np.errstate(divide="ignore", invalid="ignore"):
        s = (v2[:, 0] * v1[:, 1] - v1[:, 0] * v2[:, 1]) / den
        t = (v0[:, 0] * v2[:, 1] - v2[:, 0] * v0[:, 1]) / den
    ok = (s >= -1e-9) & (t >= -1e-9) & (s + t <= 1 + 1e-9) & (np.abs(den) > 1e-12)
    if not ok.any():
        return None
    i = int(np.flatnonzero(ok)[0])
    return P[i, 0] + s[i] * (P[i, 1] - P[i, 0]) + t[i] * (P[i, 2] - P[i, 0])


def eye_registration(eyes) -> dict:
    """Per eye (evaluated mesh, world space): iris centre, eyeball centre, optical axis, and the iris
    diameter in mm at the procedural edge (iris_uv) and at the Vitruvian/GLB edge
    (VIT_IRIS_UV). Also where MPFB's IsInRange (outer transmissive layer) is false on the surface."""
    import bpy  # type: ignore
    import numpy as np
    bpy.context.view_layer.update()
    ev = eyes.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    P, U = _uv_tris(me, ev.matrix_world)
    V = np.array([tuple(ev.matrix_world @ v.co) for v in me.vertices])
    ev.to_mesh_clear()
    r_proc = iris_uv(eyes)
    out = {"uv_iris_edge": r_proc, "uv_vit_edge": VIT_IRIS_UV, "eyes": {}}
    for cu in UV_CENTRES:
        apex = _uv_to_world(P, U, cu)
        side = "L" if apex[0] > 0 else "R"   # actor's left is +x (image right in the front view)
        ball = V[np.sign(V[:, 0]) == np.sign(apex[0])].mean(axis=0)
        axis = (apex - ball) / np.linalg.norm(apex - ball)
        rec = {"uv_centre": cu, "apex": apex.round(6).tolist(), "ball_centre": ball.round(6).tolist(), "axis": axis.round(5).tolist()}
        for key, r in (("proc", r_proc), ("vit", VIT_IRIS_UV)):
            ring = [_uv_to_world(P, U, (cu[0] + r * np.cos(a), cu[1] + r * np.sin(a))) for a in np.linspace(0, 2 * np.pi, 64, endpoint=False)]
            ring = np.array(ring)
            rec[f"iris_diameter_mm_{key}"] = round(float(np.linalg.norm(ring[:32] - ring[32:], axis=1).mean() * 1000), 3)
        out["eyes"][side] = rec
    # IsInRange: barycentric samples over every triangle
    w = np.array([(i / 6, j / 6) for i in range(7) for j in range(7 - i)])
    uvs = U[:, None, 0] + w[None, :, 0, None] * (U[:, None, 1] - U[:, None, 0]) + w[None, :, 1, None] * (U[:, None, 2] - U[:, None, 0])
    pos = P[:, None, 0] + w[None, :, 0, None] * (P[:, None, 1] - P[:, None, 0]) + w[None, :, 1, None] * (P[:, None, 2] - P[:, None, 0])
    dmin = np.min([np.linalg.norm(uvs - np.array(c), axis=-1) for c in UV_CENTRES], axis=0)
    outside = dmin >= EYEBALL_UV
    front = np.zeros_like(outside)
    for rec in out["eyes"].values():
        side = np.sign(pos[..., 0]) == np.sign(rec["apex"][0])
        front |= side & (((pos - np.array(rec["ball_centre"])) @ np.array(rec["axis"])) > 0)
    out["is_in_range_false_fraction"] = round(float(outside.mean()), 4)
    out["is_in_range_false_front_fraction"] = round(float((outside & front).sum() / max(front.sum(), 1)), 4)
    return out


def eye_pixel_map(eyes, cam, res: int, region=None) -> dict:
    """Ray-cast every pixel of the eyes' screen box from an orthographic camera. Returns arrays
    side (0 none, 1 L, 2 R), d (UV distance from the iris centre / procedural iris radius), absx and
    z (world mm). Pixels whose first hit is a lid, lash or skin are 0, so masks are the visible eye."""
    import bpy  # type: ignore
    import numpy as np
    from bpy_extras.object_utils import world_to_camera_view  # type: ignore
    from mathutils import Vector  # type: ignore
    sc = bpy.context.scene
    dg = bpy.context.evaluated_depsgraph_get()
    ev = eyes.evaluated_get(dg)
    me = ev.to_mesh()
    P, U = _uv_tris(me, ev.matrix_world)
    tri_of_poly: dict[int, list[int]] = {}
    for i, t in enumerate(me.loop_triangles):
        tri_of_poly.setdefault(t.polygon_index, []).append(i)
    xy = np.array([tuple(world_to_camera_view(sc, cam, ev.matrix_world @ v.co))[:2] for v in me.vertices])
    ev.to_mesh_clear()
    x0, x1 = int(xy[:, 0].min() * res) - 4, int(xy[:, 0].max() * res) + 5
    y0, y1 = int((1 - xy[:, 1].max()) * res) - 4, int((1 - xy[:, 1].min()) * res) + 5
    if region:
        x0, y0, x1, y1 = max(x0, region[0]), max(y0, region[1]), min(x1, region[2]), min(y1, region[3])
    rot = cam.matrix_world.to_3x3()
    right, up, fwd = rot @ Vector((1, 0, 0)), rot @ Vector((0, 1, 0)), rot @ Vector((0, 0, -1))
    s = cam.data.ortho_scale
    H, W = y1 - y0, x1 - x0
    side = np.zeros((H, W), np.uint8)
    d = np.full((H, W), np.nan, np.float32)
    absx = np.full((H, W), np.nan, np.float32)
    z = np.full((H, W), np.nan, np.float32)
    r_iris = iris_uv(eyes)
    for j in range(H):
        for i in range(W):
            o = cam.matrix_world.translation + right * (((x0 + i + 0.5) / res - 0.5) * s) + up * ((0.5 - (y0 + j + 0.5) / res) * s)
            hit, loc, _n, fi, obj, _m = sc.ray_cast(dg, o, fwd)
            if not hit or obj is None or obj.name != eyes.name:
                continue
            q = np.array(tuple(loc))
            for ti in tri_of_poly.get(fi, ()):
                a, b, c = P[ti]
                v0, v1, v2 = b - a, c - a, q - a
                d00, d01, d11, d20, d21 = v0 @ v0, v0 @ v1, v1 @ v1, v2 @ v0, v2 @ v1
                den = d00 * d11 - d01 * d01
                if den == 0:
                    continue
                bv, bw = (d11 * d20 - d01 * d21) / den, (d00 * d21 - d01 * d20) / den
                if bv < -1e-4 or bw < -1e-4 or bv + bw > 1 + 1e-4:
                    continue
                uv = U[ti, 0] + bv * (U[ti, 1] - U[ti, 0]) + bw * (U[ti, 2] - U[ti, 0])
                k = int(np.argmin([np.hypot(*(uv - np.array(cc))) for cc in UV_CENTRES]))
                side[j, i] = 1 if (q[0] > 0) else 2
                d[j, i] = np.hypot(*(uv - np.array(UV_CENTRES[k]))) / r_iris
                absx[j, i], z[j, i] = abs(q[0]) * 1000, q[2] * 1000
                break
    return {"box": [x0, y0, x1, y1], "side": side, "d": d, "absx": absx, "z": z}


# Vitruvian CC0 iris textures resampled to the MakeHuman low-poly eye UV (eyes/vitruvian/manifest.json):
# the -r120 set (eyes/vitruvian_derive_iris_radius.py --radius 120, 18z79; -r126 18z62-18z78) is the shipped
# -r120m without the baked limbal ring (--eye-limbus draws it at render time); vitruvian_iris sets the procedural
# edge to 120 px of 1024 (VIT_IRIS_REL); per-eye centres in image px (x right, y down).
VIT_DIR = "tools/openclinxr/asset-pipeline/eyes/vitruvian"
VIT_TEX = {c: f"vitruvian-iris-{c}-r120.png" for c in ("brown", "hazel", "green", "blue", "dark_brown")}
VIT_PROCEDURAL: set[str] = set()
VIT_CENTRES_PX = ((296.9, 723.9), (722.7, 302.5))   # same order as UV_CENTRES
VIT_RADIUS_PX = VIT_IRIS_UV * 1024   # UV scale s = 1.0 at the VIT_IRIS_REL edge
IRIS_MASK = (0.97, 1.00)   # photo -> procedural iris border across this band of PositionWithinIris (1.0 = iris edge)
VIT_HUE = 0.007   # Hue/Saturation hue offset on the photo (linear RGB, 1.0 = a full turn)
# per-colour override of VIT_HUE (18z43): the resample put green at OKLCH hue 150, which renders teal
VIT_HUE_BY: dict[str, float] = {"green": -0.10}   # rendered Lab hue 159 -> 131 (procedural green 126), spouse run3


def _eye_group(eyes):
    """The material's EnhancedEye node and a private copy of its group (EnhancedEyeLook) to extend."""
    m = eyes.data.materials[0]
    grp = next(n for n in m.node_tree.nodes if n.type == "GROUP" and n.node_tree and n.node_tree.name.startswith("EnhancedEye"))
    if grp.node_tree.name != "EnhancedEyeLook":
        g = grp.node_tree.copy()
        g.name = "EnhancedEyeLook"
        grp.node_tree = g
    return m.node_tree, grp, grp.node_tree


def vitruvian_iris(eyes, eye_color: str | None, root, hue: float | None = None) -> str:
    """Step 1: the Vitruvian photo iris replaces IrisMain.Color at PupilIrisColorSwitch only (iris disc),
    faded to the procedural border across IRIS_MASK, so MPFB's pupil, sclera (EyeWhiteColor and the
    canthus mix) and bump are untouched. IrisToEyeWhiteRelation is set to VIT_IRIS_REL, so the procedural
    edge (and every reader of iris_uv) sits on the photo's 120 px edge. The texture is sampled at
    c_tex + (uv - c_proc) x s with s = (VIT_RADIUS_PX / 1024) / iris_uv = 1.0."""
    import bpy  # type: ignore
    if eye_color in VIT_PROCEDURAL:
        return f"eye look iris: {eye_color} has no Vitruvian texture, procedural iris kept"
    if eye_color not in VIT_TEX:
        raise SystemExit(f"render_skin: --eye-look needs a phenotype eye_color in {sorted(VIT_TEX) + sorted(VIT_PROCEDURAL)}, got {eye_color!r}")
    png = root / VIT_DIR / VIT_TEX[eye_color]
    hue = VIT_HUE_BY.get(eye_color, VIT_HUE) if hue is None else hue
    nt, grp, g = _eye_group(eyes)
    if grp.inputs["IrisToEyeWhiteRelation"].is_linked:
        raise SystemExit("vitruvian_iris: IrisToEyeWhiteRelation is linked; the relation must be a default value")
    grp.inputs["IrisToEyeWhiteRelation"].default_value = VIT_IRIS_REL
    g.interface.new_socket("IrisTex", in_out="INPUT", socket_type="NodeSocketColor")
    gi = next(n for n in g.nodes if n.type == "GROUP_INPUT")
    N = g.nodes.new
    fade = N("ShaderNodeMapRange"); fade.interpolation_type = "SMOOTHSTEP"
    fade.inputs["From Min"].default_value, fade.inputs["From Max"].default_value = IRIS_MASK
    fade.inputs["To Min"].default_value, fade.inputs["To Max"].default_value = 1.0, 0.0
    g.links.new(g.nodes["EyeCoordinateInfo"].outputs["PositionWithinIris"], fade.inputs["Value"])
    mix = N("ShaderNodeMix"); mix.data_type = "RGBA"; mix.name = "IrisTexMix"
    g.links.new(fade.outputs["Result"], mix.inputs["Factor"])
    g.links.new(g.nodes["IrisMain"].outputs["Color"], mix.inputs["A"])
    g.links.new(gi.outputs["IrisTex"], mix.inputs["B"])
    g.links.new(mix.outputs["Result"], g.nodes["PupilIrisColorSwitch"].inputs["Color2"])
    # texture lookup in the material tree
    T = nt.nodes.new
    tex = T("ShaderNodeTexImage"); tex.image = bpy.data.images.load(str(png), check_existing=True)
    tex.image.colorspace_settings.name = "sRGB"; tex.interpolation = "Cubic"; tex.extension = "EXTEND"
    uvn = T("ShaderNodeUVMap"); uvn.uv_map = eyes.data.uv_layers.active.name
    sep = T("ShaderNodeSeparateXYZ"); nt.links.new(uvn.outputs["UV"], sep.inputs[0])
    right = T("ShaderNodeMath"); right.operation = "GREATER_THAN"; right.inputs[1].default_value = 0.5
    nt.links.new(sep.outputs["X"], right.inputs[0])

    def pick(a, b):
        mx = T("ShaderNodeMix"); mx.data_type = "VECTOR"
        mx.inputs[4].default_value, mx.inputs[5].default_value = a, b
        nt.links.new(right.outputs[0], mx.inputs["Factor"])
        return mx.outputs[1]
    c_tex = [(x / 1024, 1 - y / 1024, 0.0) for x, y in VIT_CENTRES_PX]
    cp, ct = pick((*UV_CENTRES[0], 0.0), (*UV_CENTRES[1], 0.0)), pick(*c_tex)
    s = (VIT_RADIUS_PX / 1024) / iris_uv(eyes)
    sub = T("ShaderNodeVectorMath"); sub.operation = "SUBTRACT"; sub.name = "IrisTexSub"   # eye_parallax relinks input 0
    nt.links.new(uvn.outputs["UV"], sub.inputs[0]); nt.links.new(cp, sub.inputs[1])
    sc = T("ShaderNodeVectorMath"); sc.operation = "SCALE"; sc.inputs["Scale"].default_value = s
    nt.links.new(sub.outputs[0], sc.inputs[0])
    add = T("ShaderNodeVectorMath"); add.operation = "ADD"
    nt.links.new(sc.outputs[0], add.inputs[0]); nt.links.new(ct, add.inputs[1])
    nt.links.new(add.outputs[0], tex.inputs["Vector"])
    hs = T("ShaderNodeHueSaturation"); hs.inputs["Hue"].default_value = 0.5 + hue
    nt.links.new(tex.outputs["Color"], hs.inputs["Color"])
    nt.links.new(hs.outputs["Color"], grp.inputs["IrisTex"])
    return (f"eye look iris: {png.name}, IrisToEyeWhiteRelation {VIT_IRIS_REL:.4f}, hue offset {hue}, UV scale {s:.4f}, "
            f"fade PositionWithinIris {IRIS_MASK[0]}..{IRIS_MASK[1]}")


# Step 2 specular split (plan values): matte stroma under a glossy tear-film coat
SPEC = {"rough_iris": 0.45, "rough_sclera": 0.30, "coat": 0.6, "coat_rough": 0.03, "coat_ior": 1.376, "iris_spec": 0.4, "iris_bump": 0.05}


def eye_specular(eyes) -> str:
    """Step 2: base roughness and specular level by zone (iris rough_iris / iris_spec, sclera rough_sclera,
    pupil kept rough), coat = the tear film (weight, roughness, IOR), and the bump height = IrisTex
    luminance on the iris annulus (pupil and sclera keep MPFB's height), feeding the base Normal; Coat
    Normal stays the geometry normal. Needs vitruvian_iris (IrisTex) first."""
    nt, grp, g = _eye_group(eyes)
    N = g.nodes.new
    pos = g.nodes["EyeCoordinateInfo"].outputs["PositionWithinIris"]
    bsdf = g.nodes["Principled BSDF"]
    zone = N("ShaderNodeMapRange"); zone.interpolation_type = "SMOOTHSTEP"
    zone.inputs["From Min"].default_value, zone.inputs["From Max"].default_value = 0.98, 1.02
    zone.inputs["To Min"].default_value, zone.inputs["To Max"].default_value = SPEC["rough_iris"], SPEC["rough_sclera"]
    g.links.new(pos, zone.inputs["Value"])
    pupil = N("ShaderNodeMath"); pupil.operation = "LESS_THAN"
    g.links.new(pos, pupil.inputs[0]); g.links.new(next(n for n in g.nodes if n.type == "GROUP_INPUT").outputs["PupilSize"], pupil.inputs[1])
    rough = N("ShaderNodeMix"); rough.data_type = "FLOAT"
    g.links.new(pupil.outputs[0], rough.inputs["Factor"]); g.links.new(zone.outputs["Result"], rough.inputs["A"])
    rough.inputs["B"].default_value = 1.0
    g.links.new(rough.outputs["Result"], bsdf.inputs["Roughness"])
    spec = N("ShaderNodeMapRange"); spec.interpolation_type = "SMOOTHSTEP"; spec.name = "IrisSpecZone"
    spec.inputs["From Min"].default_value, spec.inputs["From Max"].default_value = 0.98, 1.02
    spec.inputs["To Min"].default_value, spec.inputs["To Max"].default_value = SPEC["iris_spec"], 0.5
    g.links.new(pos, spec.inputs["Value"])
    g.links.new(spec.outputs["Result"], bsdf.inputs["Specular IOR Level"])
    bsdf.inputs["Coat IOR"].default_value = SPEC["coat_ior"]
    grp.inputs["Clearcoat"].default_value = SPEC["coat"]
    grp.inputs["Clearcoat Roughness"].default_value = SPEC["coat_rough"]
    lum = N("ShaderNodeRGBToBW")
    g.links.new(g.nodes["IrisTexMix"].inputs["B"].links[0].from_socket, lum.inputs["Color"])
    inner = N("ShaderNodeMapRange"); inner.interpolation_type = "SMOOTHSTEP"
    inner.inputs["From Min"].default_value, inner.inputs["From Max"].default_value = 0.32, 0.36
    outer = N("ShaderNodeMapRange"); outer.interpolation_type = "SMOOTHSTEP"
    outer.inputs["From Min"].default_value, outer.inputs["From Max"].default_value = 0.92, 0.97
    outer.inputs["To Min"].default_value, outer.inputs["To Max"].default_value = 1.0, 0.0
    for r in (inner, outer):
        g.links.new(pos, r.inputs["Value"])
    m1 = N("ShaderNodeMath"); m1.operation = "MULTIPLY"
    g.links.new(inner.outputs["Result"], m1.inputs[0]); g.links.new(outer.outputs["Result"], m1.inputs[1])
    # iris annulus: photo luminance; pupil and sclera keep MPFB's height (a sclera change is Step 5's)
    h = N("ShaderNodeMix"); h.data_type = "FLOAT"
    g.links.new(m1.outputs[0], h.inputs["Factor"])
    g.links.new(g.nodes["Bump"].inputs["Height"].links[0].from_socket, h.inputs["A"])
    # Bump strength stays MPFB's IrisBumpStrength (it also shapes the sclera, whose L* it sets: strength
    # 0.1 there brightened the white +6 L* and lit lashes and lid margin up to 11/255); the photo height
    # is scaled so the iris gets iris_bump.
    k = N("ShaderNodeMath"); k.operation = "MULTIPLY"
    k.inputs[1].default_value = SPEC["iris_bump"] / max(grp.inputs["IrisBumpStrength"].default_value, 1e-6)
    g.links.new(lum.outputs["Val"], k.inputs[0])
    g.links.new(k.outputs[0], h.inputs["B"])
    g.links.new(h.outputs["Result"], g.nodes["Bump"].inputs["Height"])
    return "eye look specular: " + json_compact(SPEC)


def json_compact(d: dict) -> str:
    return ", ".join(f"{k} {v}" for k, v in d.items())


EYE_LOOKS = ("procedural", "iris", "vitruvian")


def eye_look(eyes, look: str, eye_color: str | None, root, hue: float | None = None) -> list[str]:
    """Apply an eye look on top of the MPFB EnhancedEye material; procedural changes nothing."""
    notes = []
    if look in {"iris", "vitruvian"}:
        notes.append(vitruvian_iris(eyes, eye_color, root, hue))
    if look == "vitruvian" and eye_color not in VIT_PROCEDURAL:
        notes.append(eye_specular(eyes))
    return notes


# Step 4 (opt-in --eye-limbus): a narrow dark limbal ring at the iris edge, d = 1.0. dark 0.35 from item 18z54:
# the plan's 0.75-0.85 moved the rendered ring L* by under 2 (the tear-film coat sets a floor near L* 15)
LIMBUS = {"dark": 0.35, "inner": 0.92, "edge": 0.96, "outer": 1.04}


def eye_limbus(eyes, params: dict | None = None) -> str:
    """Replaces MPFB's hard iris/sclera switch at d 1.0, d = NormalizedDistance / IrisToEyeWhiteRelation
    (MPFB's PositionWithinIris clamps at 1.0). Inside: the iris colour hands over to IrisSection4Color (iris
    minor colour at half value, wardrobe.py) by smoothstep over d edge..1.0, the whole times 1 -> dark by
    smoothstep over d inner..1.0. Past 1.0: IrisSection4Color x dark mixed to EyeWhiteColor (canthus tint
    included) by smoothstep over d 1.0..outer. The hand-over keeps the photo iris's own limbus, which ramps
    to its sclera within ~0.02 of d 1.0, from showing as a bright annulus inside the ring."""
    unknown = set(params or {}) - set(LIMBUS)
    if unknown:
        raise SystemExit(f"eye_limbus: unknown params {sorted(unknown)}")
    P = {**LIMBUS, **(params or {})}
    _nt, _grp, g = _eye_group(eyes)
    N = g.nodes.new
    gi = next(n for n in g.nodes if n.type == "GROUP_INPUT")
    sw = g.nodes["IrisEyeWhiteColorSwitch"]
    d = N("ShaderNodeMath"); d.operation = "DIVIDE"
    g.links.new(g.nodes["EyeCoordinateInfo"].outputs["NormalizedDistance"], d.inputs[0])
    g.links.new(gi.outputs["IrisToEyeWhiteRelation"], d.inputs[1])

    def ramp(lo, hi, a=0.0, b=1.0):
        r = N("ShaderNodeMapRange"); r.interpolation_type = "SMOOTHSTEP"
        r.inputs["From Min"].default_value, r.inputs["From Max"].default_value = lo, hi
        r.inputs["To Min"].default_value, r.inputs["To Max"].default_value = a, b
        g.links.new(d.outputs[0], r.inputs["Value"])
        return r.outputs["Result"]

    def mix(fac, a, b, blend="MIX"):
        x = N("ShaderNodeMix"); x.data_type = "RGBA"; x.blend_type = blend
        if isinstance(fac, float):
            x.inputs["Factor"].default_value = fac
        else:
            g.links.new(fac, x.inputs["Factor"])
        for sock, v in ((x.inputs[6], a), (x.inputs[7], b)):
            if isinstance(v, tuple):
                sock.default_value = v
            else:
                g.links.new(v, sock)
        return x.outputs[2]
    k = P["dark"]
    ring = mix(1.0, gi.outputs["IrisSection4Color"], (k, k, k, 1.0), "MULTIPLY")
    m = N("ShaderNodeCombineXYZ")
    fall = ramp(P["inner"], 1.0, 1.0, k)
    for c in ("X", "Y", "Z"):
        g.links.new(fall, m.inputs[c])
    inner = mix(1.0, mix(ramp(P["edge"], 1.0), sw.inputs["Color1"].links[0].from_socket, gi.outputs["IrisSection4Color"]),
                m.outputs[0], "MULTIPLY")
    outer = mix(ramp(1.0, P["outer"]), ring, gi.outputs["EyeWhiteColor"])
    past = N("ShaderNodeMath"); past.operation = "GREATER_THAN"; past.inputs[1].default_value = 1.0
    g.links.new(d.outputs[0], past.inputs[0])
    out = mix(past.outputs[0], inner, outer)
    for lk in list(sw.outputs["Color"].links):
        g.links.new(out, lk.to_socket)
    return "eye limbus: " + json_compact(P)


# Step 10 (opt-in --eye-vessels): faint conjunctival vessels on the exposed sclera. Default off: injection and
# haemorrhage are clinical signs, so a case authors redness and its seed (D13), never the generator. 18z58's
# Voronoi edges read as a closed polygon net at x4; 18z60 grows seeded branching trees from the canthi instead
# (v2 values: read at 1:1 in white light, open forks at x4, zone a* rise <= 1.45).
VESSELS = {"seed": 0, "trunks": 6, "spread_deg": 25.0, "d_start": 1.75, "d_end": (1.03, 1.25), "step_mm": 0.15,
           "jitter_deg": 18.0, "pull": 0.2, "branch": 0.2, "branch_deg": (25.0, 50.0), "max_depth": 3,
           "width_mm": 0.15, "taper": 0.985, "min_mm": 0.035, "res": 2048,
           "d_from": 1.0, "d_to": 1.2, "tint": [0.80, 0.50, 0.48]}


def _vessel_mask(eyes, P: dict):
    """Float (res, res) mask over the eye UV (row 0 = v 0). Per eye, `trunks` trees start at d_start (d = UV
    distance from the iris centre / iris radius) around the medial and the lateral direction (+-spread_deg; the
    directions are the min and max world |x| on a UV ring) and walk inward step_mm per step with jitter_deg
    heading noise and `pull` toward the centre. Each step may fork (branch, +-branch_deg, width x 0.75, up to
    max_depth); width tapers by `taper` per step from width_mm, and a branch stops at its own d in d_end or below
    min_mm. Strength = width / width_mm, so the tips fade. Returns the mask and the segment count per eye."""
    import math
    import random

    import numpy as np
    rnd = random.Random(P["seed"])
    Pw, U = _uv_tris(eyes.data, eyes.matrix_world)
    r_iris = iris_uv(eyes)
    res = int(P["res"])
    M = np.zeros((res, res), np.float32)
    counts = []
    for cu in UV_CENTRES:
        ang = np.radians(np.arange(0, 360, 5))
        ring = [_uv_to_world(Pw, U, (cu[0] + 1.6 * r_iris * math.cos(t), cu[1] + 1.6 * r_iris * math.sin(t))) for t in ang]
        ax = np.array([abs(w[0]) if w is not None else np.nan for w in ring])
        c0, c1 = _uv_to_world(Pw, U, cu), _uv_to_world(Pw, U, (cu[0] + r_iris, cu[1]))
        uv_per_mm = r_iris / (float(np.linalg.norm(c1 - c0)) * 1000.0)
        heads = []
        for canth in (float(ang[np.nanargmin(ax)]), float(ang[np.nanargmax(ax)])):
            for _ in range(int(P["trunks"])):
                t0 = canth + math.radians(rnd.gauss(0.0, P["spread_deg"]))
                p = (cu[0] + P["d_start"] * r_iris * math.cos(t0), cu[1] + P["d_start"] * r_iris * math.sin(t0))
                heads.append((p, t0 + math.pi + math.radians(rnd.gauss(0.0, 8.0)), P["width_mm"], 0, rnd.uniform(*P["d_end"])))
        segs = []
        while heads:
            p, h, w, depth, d_end = heads.pop()
            while w >= P["min_mm"]:
                inward = math.atan2(cu[1] - p[1], cu[0] - p[0])
                h += math.radians(rnd.gauss(0.0, P["jitter_deg"]))
                h += P["pull"] * math.atan2(math.sin(inward - h), math.cos(inward - h))
                q = (p[0] + P["step_mm"] * uv_per_mm * math.cos(h), p[1] + P["step_mm"] * uv_per_mm * math.sin(h))
                segs.append((p, q, w))
                p, w = q, w * P["taper"]
                if math.hypot(p[0] - cu[0], p[1] - cu[1]) / r_iris < d_end:
                    break
                if depth < P["max_depth"] and rnd.random() < P["branch"]:
                    fork = h + rnd.choice((-1.0, 1.0)) * math.radians(rnd.uniform(*P["branch_deg"]))
                    heads.append((p, fork, w * 0.75, depth + 1, rnd.uniform(*P["d_end"])))
        counts.append(len(segs))
        for (x0, y0), (x1, y1), w in segs:
            hw = max(0.5 * w * uv_per_mm * res, 0.5)   # half width in px
            a, b = np.array((x0, y0)) * res, np.array((x1, y1)) * res
            lo = np.floor(np.minimum(a, b) - 2 * hw - 1).astype(int).clip(0, res - 1)
            hi = np.ceil(np.maximum(a, b) + 2 * hw + 1).astype(int).clip(0, res - 1)
            yy, xx = np.mgrid[lo[1]:hi[1] + 1, lo[0]:hi[0] + 1] + 0.5
            ab = b - a
            t = np.clip(((xx - a[0]) * ab[0] + (yy - a[1]) * ab[1]) / max(float(ab @ ab), 1e-9), 0.0, 1.0)
            dist = np.hypot(xx - a[0] - t * ab[0], yy - a[1] - t * ab[1])
            sl = M[lo[1]:hi[1] + 1, lo[0]:hi[0] + 1]
            np.maximum(sl, (w / P["width_mm"]) * np.exp(-(dist / hw) ** 2), out=sl)
    return M, counts


def eye_vessels(eyes, params: dict | None = None) -> str:
    """EyeWhiteColor x mix(1, tint, tree x zone) after the canthus mix (material tree); the sclera bump height keeps
    the vessel-free white through a new EyeWhiteHeight group input. tree = _vessel_mask as a float image on the
    eye UV; zone = smoothstep over d_from..d_to of d, so the vessels fade before the limbus."""
    import bpy  # type: ignore
    import numpy as np
    unknown = set(params or {}) - set(VESSELS)
    if unknown:
        raise SystemExit(f"eye_vessels: unknown params {sorted(unknown)}")
    P = {**VESSELS, **(params or {})}
    M, counts = _vessel_mask(eyes, P)
    res = int(P["res"])
    rgba = np.ones((res * res, 4), np.float32)
    rgba[:, :3] = M.reshape(-1, 1)
    img = bpy.data.images.new("EyeVesselMask", res, res, alpha=False, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    img.pixels[:] = rgba.ravel()   # not foreach_set: A8 bans it in this module (eye geometry guard)
    img.pack()
    for m in eyes.data.materials:
        nt = m.node_tree
        grp = next((n for n in nt.nodes if n.type == "GROUP" and n.node_tree and n.node_tree.name.startswith("EnhancedEye")), None)
        if grp is None:
            continue
        T = nt.nodes.new

        def ramp(src, lo, hi, a=0.0, b=1.0):
            r = T("ShaderNodeMapRange"); r.interpolation_type = "SMOOTHSTEP"
            r.inputs["From Min"].default_value, r.inputs["From Max"].default_value = lo, hi
            r.inputs["To Min"].default_value, r.inputs["To Max"].default_value = a, b
            nt.links.new(src, r.inputs["Value"])
            return r.outputs["Result"]
        uvn = T("ShaderNodeUVMap"); uvn.uv_map = eyes.data.uv_layers.active.name
        tex = T("ShaderNodeTexImage"); tex.image = img; tex.interpolation = "Linear"; tex.extension = "CLIP"
        nt.links.new(uvn.outputs["UV"], tex.inputs["Vector"])
        # d from the eye UV (same centres and radius as vitruvian_iris)
        sep = T("ShaderNodeSeparateXYZ"); nt.links.new(uvn.outputs["UV"], sep.inputs[0])
        right = T("ShaderNodeMath"); right.operation = "GREATER_THAN"; right.inputs[1].default_value = 0.5
        nt.links.new(sep.outputs["X"], right.inputs[0])
        cp = T("ShaderNodeMix"); cp.data_type = "VECTOR"
        cp.inputs[4].default_value, cp.inputs[5].default_value = (*UV_CENTRES[0], 0.0), (*UV_CENTRES[1], 0.0)
        nt.links.new(right.outputs[0], cp.inputs["Factor"])
        dist = T("ShaderNodeVectorMath"); dist.operation = "DISTANCE"
        nt.links.new(uvn.outputs["UV"], dist.inputs[0]); nt.links.new(cp.outputs[1], dist.inputs[1])
        d = T("ShaderNodeMath"); d.operation = "DIVIDE"; d.inputs[1].default_value = iris_uv(eyes)
        nt.links.new(dist.outputs["Value"], d.inputs[0])
        zone = ramp(d.outputs[0], P["d_from"], P["d_to"])
        f2 = T("ShaderNodeMath"); f2.operation = "MULTIPLY"; f2.use_clamp = True
        nt.links.new(tex.outputs["Color"], f2.inputs[0]); nt.links.new(zone, f2.inputs[1])
        # RGBA Mix sockets by index (6 A, 7 B, out 2), as eye_limbus
        tint = T("ShaderNodeMix"); tint.data_type = "RGBA"; tint.name = "EyeVessels"
        tint.inputs[6].default_value = (1.0, 1.0, 1.0, 1.0)
        tint.inputs[7].default_value = (*P["tint"], 1.0)
        nt.links.new(f2.outputs[0], tint.inputs["Factor"])
        # after the canthus mix, colour only: MPFB's EyewhiteHeight turns EyeWhiteColor into sclera bump height,
        # and a vessel there became a groove whose coat highlight read as a white line at any tint (probe dbg-grey)
        dst = grp.inputs["EyeWhiteColor"]
        src = dst.links[0].from_socket if dst.is_linked else None
        mul = T("ShaderNodeMix"); mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        mul.inputs[6].default_value = tuple(dst.default_value)
        if src is not None:
            nt.links.new(src, mul.inputs[6])
        nt.links.new(tint.outputs[2], mul.inputs[7])
        nt.links.new(mul.outputs[2], dst)
        g = grp.node_tree
        if "EyeWhiteHeight" not in grp.inputs:
            g.interface.new_socket("EyeWhiteHeight", in_out="INPUT", socket_type="NodeSocketColor")
            gi = next(n for n in g.nodes if n.type == "GROUP_INPUT")
            g.links.new(gi.outputs["EyeWhiteHeight"], g.nodes["EyewhiteHeight"].inputs["Color"])
        grp.inputs["EyeWhiteHeight"].default_value = tuple(dst.default_value)
        if src is not None:
            nt.links.new(src, grp.inputs["EyeWhiteHeight"])
    return f"eye vessels: segments per eye {counts}, " + json_compact(P)


# Step 3 (opt-in --eye-catchlight): corneal curvature in the coat normal plus one eye-only softbox.
CORNEA = {"radius": 0.0078, "blend_mm": 0.5, "iris_spec": 0.0}
SOFTBOX = {"size": (0.05, 0.05), "distance": 0.45, "power": 2.0, "target_d": 0.45, "target_screen": (-1.0, 0.6)}
_CORNEA: dict = {}


# Step 6 (opt-in --eye-lid-shade): soft lid shade on the upper eyeball, attached to the posed lid margin; band 3.0 / dark 0.65 from item 18z44
LID = {"band_mm": 3.0, "dark": 0.65, "iris_w": 0.5, "shell_mm": (-0.5, 1.5), "bin_mm": 1.0}


def eye_lid_shade(eyes, body, params: dict | None = None) -> str:
    """Base Color x (1 - (1 - dark) x s) with s = 1 at the upper lid margin falling to 0 over band_mm below it
    (smoothstep on world z), the iris at iris_w of the sclera weight. Margin z(x) per eye: a quadratic through
    the lowest front-facing skin vertex per bin_mm column among skin vertices within shell_mm of the eyeball
    sphere and above its centre (evaluated, posed mesh). Analytic and lid-attached (plan rows 14-19: baked and
    AO shades failed). Shading only; nothing is written to either mesh."""
    import bpy  # type: ignore
    import numpy as np
    unknown = set(params or {}) - set(LID)
    if unknown:
        raise SystemExit(f"eye_lid_shade: unknown params {sorted(unknown)}")
    P = {**LID, **(params or {})}
    dg = bpy.context.evaluated_depsgraph_get()

    def world(ob):
        ev = ob.evaluated_get(dg)
        me = ev.to_mesh()
        V = np.array([tuple(ev.matrix_world @ v.co) for v in me.vertices])
        ev.to_mesh_clear()
        return V
    E, B = world(eyes), world(body)
    fits, out = {}, {}
    for side, sgn in (("L", 1.0), ("R", -1.0)):
        pts = E[np.sign(E[:, 0]) == sgn]
        A = np.c_[2 * pts, np.ones(len(pts))]
        sol = np.linalg.lstsq(A, (pts ** 2).sum(1), rcond=None)[0]
        ctr, rad = sol[:3], float(np.sqrt(sol[3] + sol[:3] @ sol[:3]))
        d = np.linalg.norm(B - ctr, axis=1) - rad
        lo, hi = (s / 1000 for s in P["shell_mm"])
        m = (d > lo) & (d < hi) & (B[:, 2] > ctr[2]) & (B[:, 1] < ctr[1]) & (np.abs(B[:, 0] - ctr[0]) < rad)
        S = B[m]
        bins = np.floor((S[:, 0] - ctr[0]) / (P["bin_mm"] / 1000)).astype(int)
        xs, zs = [], []
        for b in np.unique(bins):
            k = bins == b
            i = np.argmin(S[k, 2])
            xs.append(S[k][i, 0]); zs.append(S[k][i, 2])
        if len(xs) < 4:
            raise SystemExit(f"eye_lid_shade: {side} eye found {len(xs)} lid-margin columns")
        c = np.polyfit(np.array(xs) - ctr[0], zs, 2)
        fits[side] = (c, ctr[0])
        out[side] = {"columns": len(xs), "margin_z_at_centre_mm": round(float(np.polyval(c, 0.0)) * 1000, 2),
                     "above_centre_mm": round((float(np.polyval(c, 0.0)) - ctr[2]) * 1000, 2)}
    nt, grp, g = _eye_group(eyes)
    T = nt.nodes.new
    geo = T("ShaderNodeNewGeometry")
    sep = T("ShaderNodeSeparateXYZ"); nt.links.new(geo.outputs["Position"], sep.inputs[0])
    left = T("ShaderNodeMath"); left.operation = "GREATER_THAN"; left.inputs[1].default_value = 0.0
    nt.links.new(sep.outputs["X"], left.inputs[0])

    def poly(c, x0):   # z_margin(x) = c0 u^2 + c1 u + c2, u = x - x0
        u = T("ShaderNodeMath"); u.operation = "SUBTRACT"; u.inputs[1].default_value = x0
        nt.links.new(sep.outputs["X"], u.inputs[0])
        q = T("ShaderNodeMath"); q.operation = "MULTIPLY_ADD"
        q.inputs[1].default_value, q.inputs[2].default_value = float(c[0]), float(c[1])
        nt.links.new(u.outputs[0], q.inputs[0])
        r = T("ShaderNodeMath"); r.operation = "MULTIPLY_ADD"; r.inputs[2].default_value = float(c[2])
        nt.links.new(q.outputs[0], r.inputs[0]); nt.links.new(u.outputs[0], r.inputs[1])
        return r.outputs[0]
    pick = T("ShaderNodeMix"); pick.data_type = "FLOAT"
    nt.links.new(left.outputs[0], pick.inputs["Factor"])
    nt.links.new(poly(*fits["R"]), pick.inputs["A"]); nt.links.new(poly(*fits["L"]), pick.inputs["B"])
    below = T("ShaderNodeMath"); below.operation = "SUBTRACT"
    nt.links.new(pick.outputs["Result"], below.inputs[0]); nt.links.new(sep.outputs["Z"], below.inputs[1])
    s = T("ShaderNodeMapRange"); s.interpolation_type = "SMOOTHSTEP"
    s.inputs["From Min"].default_value, s.inputs["From Max"].default_value = 0.0, P["band_mm"] / 1000
    s.inputs["To Min"].default_value, s.inputs["To Max"].default_value = 1.0, 0.0
    nt.links.new(below.outputs[0], s.inputs["Value"])
    g.interface.new_socket("LidShade", in_out="INPUT", socket_type="NodeSocketFloat")
    nt.links.new(s.outputs["Result"], grp.inputs["LidShade"])
    gi = next(n for n in g.nodes if n.type == "GROUP_INPUT")
    N = g.nodes.new
    w = N("ShaderNodeMapRange"); w.interpolation_type = "SMOOTHSTEP"
    w.inputs["From Min"].default_value, w.inputs["From Max"].default_value = 0.98, 1.02
    w.inputs["To Min"].default_value, w.inputs["To Max"].default_value = P["iris_w"], 1.0
    g.links.new(g.nodes["EyeCoordinateInfo"].outputs["PositionWithinIris"], w.inputs["Value"])
    amt = N("ShaderNodeMath"); amt.operation = "MULTIPLY"
    g.links.new(gi.outputs["LidShade"], amt.inputs[0]); g.links.new(w.outputs["Result"], amt.inputs[1])
    fac = N("ShaderNodeMath"); fac.operation = "MULTIPLY_ADD"
    fac.inputs[1].default_value, fac.inputs[2].default_value = -(1.0 - P["dark"]), 1.0
    g.links.new(amt.outputs[0], fac.inputs[0])
    bsdf = g.nodes["Principled BSDF"]
    src = bsdf.inputs["Base Color"].links[0].from_socket
    mul = N("ShaderNodeMix"); mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"; mul.inputs["Factor"].default_value = 1.0
    g.links.new(src, mul.inputs[6])
    comb = N("ShaderNodeCombineXYZ")
    for k in ("X", "Y", "Z"):
        g.links.new(fac.outputs[0], comb.inputs[k])
    g.links.new(comb.outputs[0], mul.inputs[7])
    g.links.new(mul.outputs[2], bsdf.inputs["Base Color"])
    return "eye lid shade: " + json_compact(P) + "; " + json.dumps(out)


def eye_cornea(eyes) -> str:
    """Coat Normal = normalize(P - C) over the iris disc, blended to the geometry normal across
    CORNEA blend_mm outside it. C = apex - radius x axis per eye; apex = the evaluated surface point at
    the UV iris centre, axis = apex minus the least-squares sphere centre of that eye's vertices.
    Shading only: the vertices are read, never written. Call after the mesh is posed."""
    import bpy  # type: ignore
    import numpy as np
    reg = eye_registration(eyes)
    ev = eyes.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    V = np.array([tuple(ev.matrix_world @ v.co) for v in me.vertices])
    ev.to_mesh_clear()
    nt, grp, g = _eye_group(eyes)
    out = {}
    for side, rec in reg["eyes"].items():
        apex = np.array(rec["apex"])
        pts = V[np.sign(V[:, 0]) == np.sign(apex[0])]
        A = np.c_[2 * pts, np.ones(len(pts))]
        sol = np.linalg.lstsq(A, (pts ** 2).sum(1), rcond=None)[0]
        ctr, rad = sol[:3], float(np.sqrt(sol[3] + sol[:3] @ sol[:3]))
        axis = (apex - ctr) / np.linalg.norm(apex - ctr)
        out[side] = {"apex": apex, "axis": axis, "C": apex - CORNEA["radius"] * axis, "ball_radius_mm": rad * 1000, "ball_ctr": ctr,
                     "r_iris_mm": rec["iris_diameter_mm_proc"] / 2}
    _CORNEA.clear()
    _CORNEA.update(out)
    # material: per-eye C picked by the sign of world x
    T = nt.nodes.new
    geo = T("ShaderNodeNewGeometry")
    sep = T("ShaderNodeSeparateXYZ"); nt.links.new(geo.outputs["Position"], sep.inputs[0])
    left = T("ShaderNodeMath"); left.operation = "GREATER_THAN"; left.inputs[1].default_value = 0.0
    nt.links.new(sep.outputs["X"], left.inputs[0])
    pick = T("ShaderNodeMix"); pick.data_type = "VECTOR"
    pick.inputs[4].default_value, pick.inputs[5].default_value = tuple(out["R"]["C"]), tuple(out["L"]["C"])
    nt.links.new(left.outputs[0], pick.inputs["Factor"])
    sub = T("ShaderNodeVectorMath"); sub.operation = "SUBTRACT"
    nt.links.new(geo.outputs["Position"], sub.inputs[0]); nt.links.new(pick.outputs[1], sub.inputs[1])
    nrm = T("ShaderNodeVectorMath"); nrm.operation = "NORMALIZE"; nt.links.new(sub.outputs[0], nrm.inputs[0])
    g.interface.new_socket("CorneaNormal", in_out="INPUT", socket_type="NodeSocketVector")
    nt.links.new(nrm.outputs[0], grp.inputs["CorneaNormal"])
    # group: blend by PositionWithinIris (1.0 = iris edge) to the shading normal
    N = g.nodes.new
    gi = next(n for n in g.nodes if n.type == "GROUP_INPUT")
    gg = N("ShaderNodeNewGeometry")
    edge = 1.0 + CORNEA["blend_mm"] / out["L"]["r_iris_mm"]
    f = N("ShaderNodeMapRange"); f.interpolation_type = "SMOOTHSTEP"
    f.inputs["From Min"].default_value, f.inputs["From Max"].default_value = 1.0, edge
    f.inputs["To Min"].default_value, f.inputs["To Max"].default_value = 1.0, 0.0
    g.links.new(g.nodes["EyeCoordinateInfo"].outputs["PositionWithinIris"], f.inputs["Value"])
    mix = N("ShaderNodeMix"); mix.data_type = "VECTOR"
    g.links.new(f.outputs["Result"], mix.inputs["Factor"])
    g.links.new(gg.outputs["Normal"], mix.inputs[4]); g.links.new(gi.outputs["CorneaNormal"], mix.inputs[5])
    n2 = N("ShaderNodeVectorMath"); n2.operation = "NORMALIZE"; g.links.new(mix.outputs[1], n2.inputs[0])
    g.links.new(n2.outputs[0], g.nodes["Principled BSDF"].inputs["Coat Normal"])
    # the stroma sits under the aqueous (index-matched): only the coat reflects the softbox. A base
    # specular lobe on the bumped iris rendered a white glitter veil at 34 deg (MY GRADE, 34L far eye).
    zone = g.nodes.get("IrisSpecZone")
    if zone is not None:
        zone.inputs["To Min"].default_value = CORNEA["iris_spec"]
    return "eye cornea: " + "; ".join(f"{s} ball r {v['ball_radius_mm']:.2f} mm, axis {np.round(v['axis'], 3).tolist()}, cornea r {CORNEA['radius'] * 1000} mm"
                                      for s, v in out.items()) + f", blend to PositionWithinIris {edge:.3f}"


# Step 8 (opt-in --eye-parallax, needs --eye-catchlight): the iris sits on a plane at chamber depth
# under the Step 3 corneal sphere. Gullstrand cornea n 1.376; ACD 3.0 mm (ES/eye-parallax.ts).
PARALLAX = {"ior": 1.376, "depth_mm": 3.0, "fade": (0.85, 1.0), "clamp": 0.98}


def _private_tree(node, name):
    if node.node_tree.name != name:
        t = node.node_tree.copy()
        t.name = name
        node.node_tree = t
    return node.node_tree


def eye_parallax(eyes, params: dict | None = None) -> str:
    """UV of the refracted view ray's hit on the iris plane, used by the photo iris and by MPFB's
    eye coordinates (pupil, procedural iris). Per eye: T = refract(-Incoming, normalize(P - C), 1/ior);
    plane through apex - depth x axis with normal axis; UV' = UV + A (H - P)_tangential, A the
    least-squares map from tangential world offset to UV over the iris-disc triangle corners
    (mesh-derived, so UV orientation is measured, never assumed). The offset fades to 0 across
    PositionWithinIris fade (sclera and limbus untouched) and UV' is clamped to clamp x the iris
    radius (no sclera samples inside the iris). Shading only; nothing is written to the mesh."""
    import bpy  # type: ignore
    import numpy as np
    if not _CORNEA:
        raise SystemExit("eye_parallax: needs eye_cornea first (--eye-catchlight)")
    unknown = set(params or {}) - set(PARALLAX)
    if unknown:
        raise SystemExit(f"eye_parallax: unknown params {sorted(unknown)}")
    P_ = {**PARALLAX, **(params or {})}
    ev = eyes.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    TP, TU = _uv_tris(me, ev.matrix_world)
    ev.to_mesh_clear()
    TP, TU = TP.reshape(-1, 3), TU.reshape(-1, 2)
    r_uv = iris_uv(eyes)
    per, out = {}, {}
    reg = eye_registration(eyes)["eyes"]
    for side, cor in _CORNEA.items():
        cu = reg[side]["uv_centre"]
        apex, axis = np.asarray(cor["apex"]), np.asarray(cor["axis"])
        k = np.linalg.norm(TU - np.array(cu), axis=1) < r_uv
        e1 = np.cross([0.0, 0.0, 1.0], axis); e1 /= np.linalg.norm(e1)
        e2 = np.cross(axis, e1)
        X = np.c_[(TP[k] - apex) @ e1, (TP[k] - apex) @ e2, np.ones(k.sum())]
        sol, res, *_ = np.linalg.lstsq(X, TU[k], rcond=None)
        a_u, a_v = sol[0, 0] * e1 + sol[1, 0] * e2, sol[0, 1] * e1 + sol[1, 1] * e2
        fit = np.abs(X @ sol - TU[k]).max()
        per[side] = {"C": cor["C"], "axis": axis, "Q": apex - P_["depth_mm"] / 1000 * axis, "a_u": a_u, "a_v": a_v, "c": cu}
        out[side] = {"apex": apex.round(6).tolist(), "axis": axis.round(6).tolist(), "C": np.asarray(cor["C"]).round(6).tolist(),
                     "ball_ctr": np.asarray(cor["ball_ctr"]).round(6).tolist(), "ball_r": round(cor["ball_radius_mm"] / 1000, 6),
                     "corners": int(k.sum()), "uv_per_mm": round(float(np.linalg.norm(sol[:2]) / 1000 / np.sqrt(2)), 5),
                     "fit_max_uv": round(float(fit), 5), "det_sign": int(np.sign(np.linalg.det(sol[:2])))}
    nt, grp, g = _eye_group(eyes)
    T = nt.nodes.new

    def vm(op, a=None, b=None, scale=None):
        n = T("ShaderNodeVectorMath"); n.operation = op
        for i, x in enumerate((a, b)):
            if x is None:
                continue
            if isinstance(x, tuple):
                n.inputs[i].default_value = x
            else:
                nt.links.new(x, n.inputs[i])
        if scale is not None:
            n.inputs["Scale"].default_value = scale
        return n.outputs["Value" if op in {"DOT_PRODUCT", "LENGTH", "DISTANCE"} else "Vector"]

    def mm(op, a, b):
        n = T("ShaderNodeMath"); n.operation = op
        for i, x in enumerate((a, b)):
            if isinstance(x, float):
                n.inputs[i].default_value = x
            else:
                nt.links.new(x, n.inputs[i])
        return n.outputs[0]
    geo = T("ShaderNodeNewGeometry")
    sep = T("ShaderNodeSeparateXYZ"); nt.links.new(geo.outputs["Position"], sep.inputs[0])
    left = mm("GREATER_THAN", sep.outputs["X"], 0.0)

    def pick(key):
        n = T("ShaderNodeMix"); n.data_type = "VECTOR"
        r, l_ = per["R"][key], per["L"][key]
        n.inputs[4].default_value = (*r, 0.0) if len(r) == 2 else tuple(float(v) for v in r)
        n.inputs[5].default_value = (*l_, 0.0) if len(l_) == 2 else tuple(float(v) for v in l_)
        nt.links.new(left, n.inputs["Factor"])
        return n.outputs[1]
    P = geo.outputs["Position"]
    C, ax, Q, au, av, c = (pick(k) for k in ("C", "axis", "Q", "a_u", "a_v", "c"))
    Nc = vm("NORMALIZE", vm("SUBTRACT", P, C))
    D = vm("SCALE", geo.outputs["Incoming"], scale=-1.0)
    rf = T("ShaderNodeVectorMath"); rf.operation = "REFRACT"
    nt.links.new(D, rf.inputs[0]); nt.links.new(Nc, rf.inputs[1]); rf.inputs["Scale"].default_value = 1.0 / P_["ior"]
    Tv = rf.outputs["Vector"]
    t = mm("DIVIDE", vm("DOT_PRODUCT", vm("SUBTRACT", Q, P), ax), vm("DOT_PRODUCT", Tv, ax))
    delta = vm("SCALE", Tv, None)
    nt.links.new(t, delta.node.inputs["Scale"])
    tang = vm("SUBTRACT", delta, None)
    pa = vm("SCALE", ax, None); nt.links.new(vm("DOT_PRODUCT", delta, ax), pa.node.inputs["Scale"])
    nt.links.new(pa, tang.node.inputs[1])
    du, dv = vm("DOT_PRODUCT", tang, au), vm("DOT_PRODUCT", tang, av)
    uvn = T("ShaderNodeUVMap"); uvn.uv_map = eyes.data.uv_layers.active.name
    UV = uvn.outputs["UV"]
    rel = vm("SUBTRACT", UV, c)
    pos = mm("DIVIDE", vm("LENGTH", rel), r_uv)
    fade = T("ShaderNodeMapRange"); fade.interpolation_type = "SMOOTHSTEP"
    fade.inputs["From Min"].default_value, fade.inputs["From Max"].default_value = P_["fade"]
    fade.inputs["To Min"].default_value, fade.inputs["To Max"].default_value = 1.0, 0.0
    nt.links.new(pos, fade.inputs["Value"])
    off = T("ShaderNodeCombineXYZ")
    nt.links.new(mm("MULTIPLY", du, fade.outputs["Result"]), off.inputs["X"])
    nt.links.new(mm("MULTIPLY", dv, fade.outputs["Result"]), off.inputs["Y"])
    rel2 = vm("ADD", rel, off.outputs[0])
    # clamp |rel2| to clamp x r_uv, only where the unrefracted point is inside the iris
    lim = P_["clamp"] * r_uv
    shrink = mm("MINIMUM", mm("DIVIDE", lim, mm("MAXIMUM", vm("LENGTH", rel2), 1e-9)), 1.0)
    inside = mm("LESS_THAN", pos, 1.0)
    k_ = mm("ADD", mm("MULTIPLY", inside, mm("SUBTRACT", shrink, 1.0)), 1.0)
    rel3 = vm("SCALE", rel2, None); nt.links.new(k_, rel3.node.inputs["Scale"])
    UVr = vm("ADD", rel3, c)
    # photo iris lookup
    sub = nt.nodes.get("IrisTexSub")
    if sub is not None:
        nt.links.new(UVr, sub.inputs[0])
    # MPFB eye coordinates: private copies, Texture Coordinate UV replaced by the refracted UV
    g.interface.new_socket("RefrUV", in_out="INPUT", socket_type="NodeSocketVector")
    nt.links.new(UVr, grp.inputs["RefrUV"])
    eci_node = g.nodes["EyeCoordinateInfo"]
    eci = _private_tree(eci_node, "EyeCoordinateInfoLook")
    if "UV" not in eci.interface.items_tree:
        eci.interface.new_socket("UV", in_out="INPUT", socket_type="NodeSocketVector")
    dfc_node = next(n for n in eci.nodes if n.type == "GROUP" and n.node_tree.name.startswith("DistanceFromCenter"))
    dfc = _private_tree(dfc_node, "DistanceFromCenterLook")
    if "UV" not in dfc.interface.items_tree:
        dfc.interface.new_socket("UV", in_out="INPUT", socket_type="NodeSocketVector")
    dgi = next(n for n in dfc.nodes if n.type == "GROUP_INPUT")
    relinked = 0
    for tc in [n for n in dfc.nodes if n.type == "TEX_COORD"]:
        for lk in list(tc.outputs["UV"].links):
            dfc.links.new(dgi.outputs["UV"], lk.to_socket); relinked += 1
    if relinked == 0:
        raise SystemExit("eye_parallax: DistanceFromCenter has no Texture Coordinate UV links")
    egi = next(n for n in eci.nodes if n.type == "GROUP_INPUT")
    eci.links.new(egi.outputs["UV"], dfc_node.inputs["UV"])
    gi = next(n for n in g.nodes if n.type == "GROUP_INPUT")
    g.links.new(gi.outputs["RefrUV"], eci_node.inputs["UV"])
    return f"eye parallax: {json_compact(P_)}; UV links relinked {relinked}; " + json.dumps(out)
