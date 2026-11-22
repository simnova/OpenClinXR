"""Body fur: CC0 Hair editor curve fur per region, midline taper, flatten, thinning, cuts."""
from __future__ import annotations

import math
from pathlib import Path

import bpy  # type: ignore

from blender.assets import FUR_REL, FUR_RGB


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
