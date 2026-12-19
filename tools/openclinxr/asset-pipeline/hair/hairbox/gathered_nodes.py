"""Gathered hair (ponytail / bun) with Blender's own hair nodes (headless).

    Blender --background --factory-startup --python gathered_nodes.py -- \
        --body apps/ui-xr/public/generated-humanoids/mpfb-clinical-physician-adult.glb \
        --out-dir <dir> --style ponytail --tie-height mid --length long --seed 7

Design (elephant-6 option B; no strand marcher of our own):
  * scalp mesh + ear landmarks + node trees + evaluated-curve extraction are
    reused from tools/openclinxr/hair-groom-2/groom/groom.py;
  * scalp control guides run root -> tie, slerped around the head centre and
    projected onto the body surface (2 mm off skin), including centre-crossing
    guides (the scalp is one island: no centre part cut for a pulled-back style);
  * the hairline is a low-frequency wave (3-8 mm peak-to-peak) cut into the scalp
    mesh, with density falling to zero over its last 8 mm, short fine hairs
    (5-20 mm) in the edge band and single roots in front of the edge;
  * the tail / bun is a few control curves rooted on a small disc at the tie,
    filled by the bundled Interpolate Hair Curves + Clump Hair Curves assets
    (the bun adds the bundled Roll Hair Curves);
  * exports the evaluated strands (Blender world) to an .npz for the .cxrhair
    writer in generate.py, and renders front/profile/rear when views are given.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = Path(__file__).resolve()
GROOM_PY = HERE.parents[3] / "hair-groom-2" / "groom" / "groom.py"
_spec = importlib.util.spec_from_file_location("groom_helpers", GROOM_PY)
groom = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(groom)

SEED = 20261219
SCALP_GUIDES = 240
CENTRE_GUIDES = 28             # explicit midline-crossing control guides
SHORT_GUIDES = 170             # short fine hairs in the hairline band (5-20 mm)
SINGLE_GUIDES = 44             # single roots in front of the wavy edge (5-20 mm)
SCALP_DENSITY = 800_000.0      # children per m2 of scalp
TAIL_DENSITY = 18_000_000.0    # children per m2 of the tie disc (~7k strands)
TAIL_RING_R = 0.0095           # disc radius of the outer tail control ring (m)
DISC_R = 0.011                 # tie disc radius (m)
GUIDE_OFF = 0.0018             # scalp guides sit this far off the skin (m)
# Hairline wave: offset(az) in mm, low frequency in signed azimuth (degrees).
WAVE_P1, WAVE_L1 = 2.6, 65.0   # mm amplitude, wavelength
WAVE_P2, WAVE_L2 = 0.9, 29.0
WAVE_BASE = 3.5                # offset = base + wave, clamped to [0, 7] mm (3-8 mm p-p)
TAIL_DROP_M = {"shoulder": 0.17, "long": 0.23, "very-long": 0.30}
# Tie heights in hairbox axes (x, y-up, z-front), from playbook.json lexicon.tie.
TIE_U = {
    ("ponytail", "high"): (0.0, 0.62, -0.78), ("ponytail", "mid"): (0.0, 0.31, -0.95),
    ("ponytail", "low"): (0.0, -0.10, -0.99),
    ("bun", "high"): (0.0, 0.80, -0.60), ("bun", "mid"): (0.0, 0.42, -0.91),
    ("bun", "low"): (0.0, -0.38, -0.925),
}
BUN_ROLL = {"factor": 0.5, "length": 0.10, "radius": 0.024, "subdivision": 2, "seed": 11}


def cli():
    p = argparse.ArgumentParser()
    p.add_argument("--body", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--recipe", default=str(GROOM_PY.parent / "recipes" / "straight_centre_part_collarbone.json"))
    p.add_argument("--views", default="front,side,back")
    p.add_argument("--samples", type=int, default=24)
    p.add_argument("--seed", type=int, default=SEED)
    p.add_argument("--style", default="ponytail", choices=("ponytail", "bun"))
    p.add_argument("--tie-height", default="mid", choices=("high", "mid", "low"))
    p.add_argument("--tie-u", default=None, help="hairbox tie unit vector 'x,y,z' (overrides --tie-height)")
    p.add_argument("--tie-point-gltf", default=None,
                   help="recipe tie point in glTF metres 'x,y,z': the tie surface point "
                        "nearest it wins (overrides --tie-u/--tie-height banding)")
    p.add_argument("--length", default="long", choices=("shoulder", "long", "very-long"))
    p.add_argument("--export", default=None, help="evaluated-strands .npz path (default <out-dir>/evaluated.npz)")
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    return p.parse_args(argv)


def wave_params(seed):
    """Seeded phases for the low-frequency hairline wave (deterministic per seed)."""
    rng = np.random.default_rng(seed + 77)
    return float(rng.uniform(0, 2 * math.pi)), float(rng.uniform(0, 2 * math.pi))


def wave_offset_mm(phi_deg, phases):
    """Hairline recession (mm, 0..7) at signed azimuth phi (0=front, +-90=size).
    Amplitude tapers to zero by |phi|=115 so the nape edge keeps its coverage."""
    p1, p2 = phases
    phi = np.asarray(phi_deg, float)
    taper = np.clip((115.0 - np.abs(phi)) / 25.0, 0.0, 1.0)
    off = WAVE_BASE + WAVE_P1 * np.sin(np.radians(phi) * 360.0 / WAVE_L1 + p1) \
        + WAVE_P2 * np.sin(np.radians(phi) * 360.0 / WAVE_L2 + p2)
    return np.clip(off, 0.0, 7.0) * taper


def wavy_hairline(scalp, seed, origin, R, centre, table, phases, ear=None, eh=None, rounds=6):
    """Cut the scalp edge to a low-frequency wavy contour: boundary faces below
    nominal_hairline(az) + wave_offset(signed_az) are deleted, front/side only
    (|az| < 115 deg; the wave tapers to zero there so the nape keeps coverage).
    The edge then undulates 3-8 mm peak-to-peak instead of following one arc.
    The mesh is subdivided once first so the cut follows the wave closely
    instead of quantising to whole decimated faces."""
    Rm = np.array(R, float)
    o = np.array(origin, float)
    cen = np.array(centre, float)
    bm = bmesh.new()
    bm.from_mesh(scalp.data)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1, use_grid_fill=True)
    bm.normal_update()
    deleted = 0
    for _ in range(rounds):
        bm.faces.ensure_lookup_table()

        def below_wave(f):
            loc = Rm @ (np.array(f.calc_center_median()) - o)
            if ear is not None and eh is not None:
                _mm = loc * 1000.0
                _e = ear["L" if _mm[0] >= 0 else "R"]
                _w = float(eh.get("sideburnWidthMm", 14.0))
                # Taper the sideburn wedge to a point (diagonal bottom edge from
                # the tragus up-forward) instead of a square tab.
                if abs(_mm[0]) > 40.0 and (_e["yFrontMm"] - _w <= _mm[1] < _e["yFrontMm"]) \
                        and _mm[2] < _e["zTragusMm"] + (_e["yFrontMm"] - _mm[1]) * 0.9:
                    return True
                if groom.ear_hairline_mm(_mm, ear, eh) is not None:
                    return False    # ear-governed edge: the wave must not eat it
            rel = loc - cen
            phi = math.degrees(math.atan2(rel[0], -rel[1]))
            if abs(phi) >= 115.0:
                return False
            h0 = float(np.interp(abs(phi), table[:, 0], table[:, 1]))          # mm above origin
            edge_mm = h0 + float(wave_offset_mm(phi, phases))
            return loc[2] * 1000.0 < edge_mm

        kill = [f for f in bm.faces
                if below_wave(f) and any(len(e.link_faces) == 1 for e in f.edges)]
        if not kill:
            break
        deleted += len(kill)
        bmesh.ops.delete(bm, geom=kill, context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        bm.normal_update()
    bm.to_mesh(scalp.data)
    bm.free()
    scalp.data.update()
    grid = np.linspace(-80, 80, 161)
    offs = wave_offset_mm(grid, phases)
    print("WAVY_HAIRLINE deleted_faces=%d offset_p2p_front80_mm=%.2f phases=%s"
          % (deleted, float(offs.max() - offs.min()), [round(float(p), 4) for p in phases]), flush=True)
    return phases


def ear_zone_reject(local_m, ear):
    """Roots on the ear itself never become guides: ears stay free. Roots in
    front of the ear (the tapered sideburn wedge) and behind it (the nape) ARE
    guides, so real strands cover the temple/behind-ear skin instead of the
    body's painted scalp texture showing through as a grey haze."""
    x, y, z = local_m * 1000.0
    if abs(x) < 40.0:
        return False
    e = ear["L" if x >= 0 else "R"]
    return (e["yFrontMm"] - 2.0 <= y <= e["yBackMm"]) and z < e["zTopMm"] + 6.0


def catmull(points, samples):
    pts = [points[0]] + list(points) + [points[-1]]
    out = []
    for i in range(len(pts) - 3):
        p0, p1, p2, p3 = (np.array(p, float) for p in pts[i:i + 4])
        for j in range(samples):
            t = j / samples
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(np.array(points[-1], float))
    return np.array(out)


def node_tree(name, seed, density, interp_guides, clump, trim_offset, frizz=None, roll=None):
    ng = bpy.data.node_groups.new(name, "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    gi, go = N.new("NodeGroupInput"), N.new("NodeGroupOutput")

    def grp(gname, values):
        n = N.new("GeometryNodeGroup")
        n.node_tree = bpy.data.node_groups[gname]
        for k, v in values.items():
            n.inputs[k].default_value = v
        return n

    chain = [
        grp("Interpolate Hair Curves", {
            "Resting Surface": False, "Follow Surface Normal": False, "Part by Mesh Islands": False,
            "Interpolation Guides": interp_guides, "Distribution Method": "Random",
            "Density": float(density), "Viewport Amount": 1.0, "Seed": seed}),
        grp("Clump Hair Curves", {
            "Factor": clump["factor"], "Shape": clump["shape"], "Tip Spread": clump["tipSpreadMm"] / 1000.0,
            "Distance Threshold": clump["distanceThresholdMm"] / 1000.0, "Seed": seed + 1,
            "Preserve Length": True, "Existing Guide Map": False,
            "Guide Distance": clump["guideDistanceMm"] / 1000.0}),
    ]
    if roll:
        n = N.new("GeometryNodeGroup")
        n.node_tree = bpy.data.node_groups["Roll Hair Curves"]
        n.inputs["Factor"].default_value = float(roll["factor"])
        n.inputs["Roll Length"].default_value = float(roll["length"])
        n.inputs["Roll Radius"].default_value = float(roll["radius"])
        n.inputs["Subdivision"].default_value = int(roll["subdivision"])
        n.inputs["Roll Direction"].default_value = tuple(float(v) for v in roll["direction"])
        n.inputs["Seed"].default_value = int(roll["seed"])
        chain.append(n)
    if frizz:
        chain.append(grp("Frizz Hair Curves", {
            "Factor": frizz["factor"], "Distance": frizz["distanceMm"] / 1000.0, "Shape": frizz["shape"],
            "Seed": seed + 2, "Preserve Length": True}))
    chain.append(grp("Trim Hair Curves", {
        "Replace Length": False, "Length Factor": 1.0, "Random Offset": trim_offset, "Seed": seed + 3}))
    prev = gi.outputs[0]
    for n in chain:
        L.new(prev, n.inputs["Geometry"])
        prev = n.outputs["Geometry"]
    L.new(prev, go.inputs[0])
    return ng


def disc_surface(centre, e1, e2, radius):
    """Small fan disc at the tie; tail children root on it and nowhere else."""
    c = np.asarray(centre, float)
    verts = [tuple(c)] + [tuple(c + e1 * (radius * math.cos(a)) + e2 * (radius * math.sin(a)))
                          for a in [2 * math.pi * i / 24 for i in range(24)]]
    faces = [(0, 1 + i, 1 + (i + 1) % 24) for i in range(24)]
    me = bpy.data.meshes.new("tie_disc")
    me.from_pydata(verts, [], faces)
    me.update()
    uv = me.uv_layers.new(name="UVMap")
    for loop in me.loops:
        co = Vector(me.vertices[loop.vertex_index].co) - Vector(centre)
        uv.data[loop.index].uv = (0.5 + co.dot(e1) / (2 * radius), 0.5 + co.dot(e2) / (2 * radius))
    ob = bpy.data.objects.new("tie_disc", me)
    bpy.context.scene.collection.objects.link(ob)
    ob.hide_render = True
    ob.hide_viewport = True
    return ob


def strand_slices(off):
    return [(int(off[i]), int(off[i + 1])) for i in range(len(off) - 1)]


def filter_scalp_strands(pos, off, localise, ear, table, phases, centre, seed):
    """Thin the evaluated scalp strands at the hairline and clear the haze zones.

    * density falls linearly to zero over the last 8 mm above the wavy edge
      (front/side, |az| < 115 deg): the contour breaks into sparse singles
      instead of ending on one cut line;
    * strands rooted on the ear itself are dropped (see ear_zone_reject).
    Temple and behind-ear coverage comes from real guides there, not from
    filtering: sparse fuzz over bare temple skin was the grey haze.
    Returns (pos, off, stats)."""
    rng = np.random.default_rng(seed + 913)
    loc = localise(pos)
    stats = {"in": len(off) - 1, "edge_falloff": 0, "ear_zone": 0, "temple_haze": 0, "behind_ear_haze": 0}
    keep = []
    cen = np.array(centre, float)
    for si, (a0, b0) in enumerate(strand_slices(off)):
        if b0 - a0 < 2:
            continue
        rl = loc[a0]
        arc = float(np.linalg.norm(np.diff(pos[a0:b0], axis=0), axis=1).sum())
        if ear_zone_reject(rl, ear):
            stats["ear_zone"] += 1
            continue
        x_mm, y_mm, z_mm = rl * 1000.0
        rel = rl - cen
        phi = math.degrees(math.atan2(rel[0], -rel[1]))
        if abs(phi) < 75.0:   # forehead edge only; temple/ear edge is ear-governed, keep its strands
            h0_mm = float(np.interp(abs(phi), table[:, 0], table[:, 1]))
            edge_mm = h0_mm + float(wave_offset_mm(phi, phases))
            dh_mm = z_mm - edge_mm
            if dh_mm < 8.0:
                p_keep = float(np.clip(dh_mm / 8.0, 0.0, 1.0))
                if rng.random() >= p_keep:
                    stats["edge_falloff"] += 1
                    continue
        keep.append(si)
    if not keep:
        return pos[:0], np.array([0], dtype=np.int64), stats
    chunks, sizes = [], []
    for si in keep:
        a0, b0 = int(off[si]), int(off[si + 1])
        chunks.append(pos[a0:b0])
        sizes.append(b0 - a0)
    out_pos = np.concatenate(chunks)
    out_off = np.concatenate([[0], np.cumsum(sizes)]).astype(np.int64)
    stats["kept"] = len(keep)
    print("STRAND_FILTER in=%d kept=%d edge_falloff=%d ear_zone=%d temple_haze=%d behind_ear_haze=%d"
          % (stats["in"], len(keep), stats["edge_falloff"], stats["ear_zone"],
             stats["temple_haze"], stats["behind_ear_haze"]), flush=True)
    return out_pos, out_off, stats


def main():
    a = cli()
    t0 = time.time()
    out = Path(a.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(a.seed)
    rc = json.loads(Path(a.recipe).read_text())
    rc["part"]["partWidthMm"] = 0.0           # one scalp island: guides cross the centre (no pale part streak)
    rc["scalp"]["minUpwardNormal"] = -1.0     # keep low-nape faces (groom's -0.35 cuts the nape)
    rc["scalp"]["earHairline"]["aboveEarClearMm"] = 6.0
    # Wider, lower sideburn wedge + lower ramp: real strands cover the temple
    # skin in front of the ear instead of the body's painted scalp texture
    # showing through below a high ramp as a grey haze. Behind the ear the
    # hairline table is lowered 8 mm (az >= 100) so the nape mass covers the
    # behind-ear texture band too.
    rc["scalp"]["earHairline"]["sideburnWidthMm"] = 14.0
    rc["scalp"]["earHairline"]["rampTopAboveEarMm"] = 10.0
    for _row in rc["scalp"]["hairlineMmAboveHeadOriginByAzimuthDeg"]:
        if _row[0] >= 100:
            _row[1] = float(_row[1]) - 8.0 * min((_row[0] - 95.0) / 15.0, 1.0)

    body, garments, rig, hidden = groom.load_body(Path(a.body))
    bbm = groom.world_bmesh(body)
    origin, R, centre, ztop_local = groom.head_frame(rig, bbm)
    bbm.free()
    ear = groom.ear_landmarks(body, origin, R)
    print("EAR_LANDMARKS", json.dumps(ear), flush=True)
    scalp, islands, area, dropped = groom.build_scalp(body, origin, R, centre, rc, ear)
    print("SCALP islands=%d areaM2=%.4f dropped=%d" % (islands, area, dropped), flush=True)
    hairline_table = np.array(rc["scalp"]["hairlineMmAboveHeadOriginByAzimuthDeg"], float)
    phases = wave_params(a.seed)
    wavy_hairline(scalp, a.seed, origin, R, centre, hairline_table, phases, ear=ear,
                  eh=rc["scalp"].get("earHairline"))

    Rm = np.array(R, float)                    # rows: local axes in world coords
    o = np.array(origin, float)
    centre = np.array(centre, float)
    right_w, back_w, up_w = Rm[0], Rm[1], Rm[2]

    def to_world(local):
        return o + Rm.T @ np.asarray(local, float)

    body_only = groom.Collider([body])
    garment_col = groom.Collider(garments, open_cloth=True) if garments else None
    colliders = [body_only] + ([garment_col] if garment_col else [])

    # ---- tie point: back of head at the requested height (hairbox tie_u) ----
    if a.tie_u:
        tie_u_hb = np.array([float(v) for v in a.tie_u.split(",")], float)
    else:
        tie_u_hb = np.array(TIE_U[(a.style, a.tie_height)], float)
    tie_u_hb = tie_u_hb / np.linalg.norm(tie_u_hb)
    # groom local axes: x = subject left, y = back, z = up; hairbox: z = front.
    tie_dir_local = np.array([tie_u_hb[0], -tie_u_hb[2], tie_u_hb[1]])
    tie_dir_local = tie_dir_local / np.linalg.norm(tie_dir_local)
    bm = groom.world_bmesh(body)
    vs = np.array([tuple(v.co) for v in bm.verts])
    bm.free()
    loc_vs = (vs - o) @ Rm.T
    d = loc_vs - centre
    print("CENTRE local_mm=%s headradius≈%.0f" % (np.round(centre * 1000, 1),
          np.linalg.norm(d, axis=1).max() * 1000), flush=True)
    score = (d @ tie_dir_local) / (np.linalg.norm(d, axis=1) + 1e-12)
    if a.tie_point_gltf:
        # Recipe tie point (generate.py, hairbox ellipsoid) in glTF world:
        # Blender world = (gx, -gz, gy). Nearest midline back surface point wins,
        # so the Blender tie matches the recipe tie_u the validator checks.
        _tg = np.array([float(v) for v in a.tie_point_gltf.split(",")], float)
        tie_world = np.array([_tg[0], -_tg[2], _tg[1]])
        _cand = (loc_vs[:, 1] > centre[1]) & (np.abs(loc_vs[:, 0] - centre[0]) < 0.008)
        _dist = np.linalg.norm(vs - tie_world, axis=1)
        _dist = np.where(_cand, _dist, 1e9)
        tie_surf_local = loc_vs[int(np.argmin(_dist))]
        print("TIE_POINT nearest_surface_mm=%.1f" % (float(np.min(_dist)) * 1000.0), flush=True)
    else:
        # Height band around the expected tie level (ear top is the datum).
        _tie_z_off = {("ponytail", "high"): 38.0, ("ponytail", "mid"): 4.0, ("ponytail", "low"): -28.0,
                      ("bun", "high"): 48.0, ("bun", "mid"): 18.0, ("bun", "low"): -18.0}[(a.style, a.tie_height)]
        _tie_z_mm = ear["L"]["zTopMm"] + _tie_z_off
        head_band = (loc_vs[:, 1] > centre[1]) & (np.abs(loc_vs[:, 0] - centre[0]) < 0.006) \
            & (np.abs(loc_vs[:, 2] * 1000.0 - _tie_z_mm) < 20.0)
        score = np.where(head_band, score, -2.0)
        tie_surf_local = loc_vs[int(np.argmax(score))]
    tie_surf_w = o + Rm.T @ tie_surf_local
    s, tie_loc, tie_nrm = body_only.signed(Vector(tie_surf_w))
    tie_n = np.array(tie_nrm, float)
    tie_centre = tie_surf_w + tie_n * 0.006 + back_w * 0.002
    print("TIE local_mm=%s centre_local_mm=%s" % (np.round((tie_surf_local) * 1000, 1),
          np.round((to_world(tie_centre) - o) @ Rm.T * 1000 if False else (Rm @ (tie_centre - o)) * 1000, 1)), flush=True)

    # ---- scalp control guides: root -> tie along the scalp ----
    roots, uvs, nrms, prad = groom.sample_roots(scalp, SCALP_GUIDES + 260, a.seed)
    # Centre-crossing roots: on the midline from the front hairline over the crown
    # to the tie, projected onto the skin. Their guides (and children) cross the
    # centre instead of leaving the pale interpolation gap of a centre part.
    centre_roots, centre_uvs = [], []
    _tie_len0 = float(np.linalg.norm(loc_vs[int(np.argmax(score))] - centre))
    for ci in range(CENTRE_GUIDES):
        ang_front = math.radians(34.0 + (150.0 - 34.0) * ci / max(CENTRE_GUIDES - 1, 1))
        dir_l = np.array([0.0, -math.cos(ang_front), math.sin(ang_front)])
        dir_l[0] = (0.0008 if ci % 2 == 0 else -0.0008) / max(_tie_len0, 1e-9)
        dir_l = dir_l / np.linalg.norm(dir_l)
        target_w = to_world(centre + dir_l * _tie_len0)
        _sd, lc, _nm = body_only.signed(Vector(target_w))
        if lc is None:
            continue
        root_w = np.array(lc, float)
        q = (Rm @ (root_w - o)) - centre
        azm = math.atan2(q[0], -q[1])
        elm = math.atan2(q[2], math.hypot(q[0], q[1]))
        centre_roots.append(root_w)
        centre_uvs.append((0.5 + azm / (2 * math.pi), 0.5 + elm / math.pi))
    roots = list(centre_roots) + list(roots)
    uvs = list(centre_uvs) + list(uvs)
    print("CENTRE_ROOTS placed=%d" % len(centre_roots), flush=True)
    guides_path, guides_uv, guides_sizes = [], [], []
    tie_dir = (tie_surf_local - centre) / np.linalg.norm(tie_surf_local - centre)
    tie_len = np.linalg.norm(tie_surf_local - centre)
    kept = 0
    for root, uv in zip(roots, uvs):
        rl = Rm @ (np.array(root) - o)
        if ear_zone_reject(rl, ear):
            continue
        d0 = (rl - centre) / np.linalg.norm(rl - centre)
        ang = math.acos(float(np.clip(d0 @ tie_dir, -1, 1)))
        if ang < 1e-6:
            continue
        P = 20
        ts = np.linspace(0.0, 1.0, P)
        dirs = (np.sin((1 - ts)[:, None] * ang) * d0 + np.sin(ts[:, None] * ang) * tie_dir) / math.sin(ang)
        lens = (1 - ts) * np.linalg.norm(rl - centre) + ts * tie_len + 0.002 * np.sin(np.pi * ts)
        pts_local = centre + dirs * lens[:, None]
        pts = np.array([to_world(q) for q in pts_local])
        for i in range(1, P):
            sd, lc, nm = body_only.signed(Vector(pts[i]))
            if lc is not None:
                pts[i] = np.array(lc) + np.array(nm) * GUIDE_OFF
        end_off = e1e2 = None
        rr = rng.random() * 0.005
        th = rng.random() * 2 * math.pi
        endp = tie_centre + right_w * (rr * math.cos(th)) + up_w * (rr * math.sin(th))
        pts[-2] = 0.5 * (pts[-2] + endp)
        pts[0] = root
        pts[-1] = endp
        guides_path.append(pts)
        guides_uv.append(uv)
        guides_sizes.append(P)
        kept += 1
        if kept >= SCALP_GUIDES:
            break
    print("SCALP_GUIDES kept=%d" % kept, flush=True)

    # ---- short fine hairline guides (fringe that breaks the edge) ----
    # roots taken from scalp vertices in the hairline band (denser than area sampling there)
    table = np.array(rc["scalp"]["hairlineMmAboveHeadOriginByAzimuthDeg"], float)
    sverts = np.array([tuple(v.co) for v in scalp.data.vertices])
    sloc = (sverts - o) @ Rm.T
    srel = sloc - centre
    sphi = np.degrees(np.arctan2(srel[:, 0], -srel[:, 1]))
    saz = np.abs(sphi)
    shline = (np.interp(saz, table[:, 0], table[:, 1])
              + wave_offset_mm(sphi, phases)) / 1000.0
    ok = (saz < 115) & (sloc[:, 2] > shline - 0.002) & (sloc[:, 2] < shline + 0.014)
    ok_idx = np.where(ok)[0]
    rng.shuffle(ok_idx)
    edge_roots, edge_uvs = [], []
    for vi in ok_idx[:300]:
        if ear_zone_reject(sloc[vi], ear):
            continue
        q = srel[vi]
        azm = math.atan2(q[0], -q[1])
        elm = math.atan2(q[2], math.hypot(q[0], q[1]))
        edge_roots.append(sverts[vi])
        edge_uvs.append((0.5 + azm / (2 * math.pi), 0.5 + elm / math.pi))
        if len(edge_roots) >= 260:
            break
    print("EDGE_POOL verts=%d" % len(edge_roots), flush=True)
    short_kept = 0
    for root, uv in zip(edge_roots, edge_uvs):
        rl = Rm @ (np.array(root) - o)
        if ear_zone_reject(rl, ear):
            continue
        rel = rl - centre
        phi_s = math.degrees(math.atan2(rel[0], -rel[1]))
        az = abs(phi_s)
        if az > 115:
            continue
        hline = (np.interp(az, table[:, 0], table[:, 1])
                 + float(wave_offset_mm(phi_s, phases))) / 1000.0
        if rl[2] > hline + 0.016:
            continue                      # only the last ~16 mm band at the edge
        d0 = rel / np.linalg.norm(rel)
        ang = math.acos(float(np.clip(d0 @ tie_dir, -1, 1)))
        if ang < 0.05:
            continue
        arc_target = rng.uniform(0.005, 0.020)   # short fine hairs: 5-20 mm
        t_end = float(np.clip(arc_target / max(ang * np.linalg.norm(rel), 1e-9), 0.03, 0.6))
        P = 8
        ts = np.linspace(0.0, t_end, P)
        dirs = (np.sin((1 - ts)[:, None] * ang) * d0 + np.sin(ts[:, None] * ang) * tie_dir) / math.sin(ang)
        lens = (1 - ts) * np.linalg.norm(rel) + ts * tie_len
        pts = np.array([to_world(centre + dirs[i] * lens[i]) for i in range(P)])
        for i in range(1, P):
            sd, lc, nm = body_only.signed(Vector(pts[i]))
            if lc is not None:
                pts[i] = np.array(lc) + np.array(nm) * 0.0012
        pts[0] = root
        guides_path.append(pts)
        guides_uv.append(uv)
        guides_sizes.append(P)
        short_kept += 1
        if short_kept >= SHORT_GUIDES:
            break
    print("SHORT_GUIDES kept=%d" % short_kept, flush=True)
    scalp_kept = kept

    # ---- single roots in front of the edge: isolated fine hairs on the forehead ----
    # Roots sit 2-9 mm below the wavy edge on the skin itself (not on the scalp
    # mesh), each a 5-20 mm hair combed toward the tie. Kept out of the scalp
    # interpolation (they are singles, not a field) and exported/rendered as-is.
    single_paths = []
    _Rr = float(np.linalg.norm(tie_surf_local - centre))
    for si in range(SINGLE_GUIDES):
        if si < 36:
            phi_deg = float(rng.uniform(-75.0, 75.0))
        else:
            phi_deg = float(rng.choice([-1.0, 1.0]) * rng.uniform(75.0, 95.0))
        h0_mm = float(np.interp(abs(phi_deg), table[:, 0], table[:, 1]))
        edge_mm = h0_mm + float(wave_offset_mm(phi_deg, phases))
        z_mm = edge_mm - float(rng.uniform(2.0, 9.0))
        dz = (z_mm / 1000.0) - centre[2]
        sin_el = float(np.clip(dz / max(_Rr, 1e-9), -0.9, 0.95))
        phi_r = math.radians(phi_deg)
        dir_l = np.array([math.sin(phi_r) * math.sqrt(max(1 - sin_el ** 2, 0.0)),
                          -math.cos(phi_r) * math.sqrt(max(1 - sin_el ** 2, 0.0)), sin_el])
        target_w = to_world(centre + dir_l * _Rr * 0.985)
        _sd, lc, nm = body_only.signed(Vector(target_w))
        if lc is None:
            continue
        root_w = np.array(lc, float)
        rl = Rm @ (root_w - o)
        if ear_zone_reject(rl, ear):
            continue
        rel = rl - centre
        d0 = rel / np.linalg.norm(rel)
        ang = math.acos(float(np.clip(d0 @ tie_dir, -1, 1)))
        if ang < 0.05:
            continue
        arc_target = float(rng.uniform(0.005, 0.015))
        t_end = float(np.clip(arc_target / max(ang * np.linalg.norm(rel), 1e-9), 0.02, 0.6))
        P_s = 6
        ts_s = np.linspace(0.0, t_end, P_s)
        dirs_s = (np.sin((1 - ts_s)[:, None] * ang) * d0 + np.sin(ts_s[:, None] * ang) * tie_dir) / math.sin(ang)
        lens_s = (1 - ts_s) * np.linalg.norm(rel) + ts_s * tie_len
        pts_s = np.array([to_world(centre + dirs_s[i] * lens_s[i]) for i in range(P_s)])
        for i in range(1, P_s):
            sd2, lc2, nm2 = body_only.signed(Vector(pts_s[i]))
            if lc2 is not None:
                pts_s[i] = np.array(lc2) + np.array(nm2) * 0.0010
        pts_s[0] = root_w
        single_paths.append(pts_s)
    print("SINGLE_GUIDES kept=%d" % len(single_paths), flush=True)

    pos_all = np.concatenate(guides_path).astype(np.float64)
    groom.load_assets()
    scalp_ob = groom.make_curves("gathered_scalp_guides", guides_sizes, pos_all,
                                 uv=np.array(guides_uv))
    scalp_ob.data.surface = scalp
    scalp_ob.data.surface_uv_map = groom.SCALP_UV
    mod = scalp_ob.modifiers.new("children", "NODES")
    mod.node_group = node_tree(
        "gathered_scalp_children", a.seed, SCALP_DENSITY, 2,
        {"factor": 0.35, "shape": 0.4, "tipSpreadMm": 0.6, "distanceThresholdMm": 0.0, "guideDistanceMm": 6.0},
        trim_offset=0.05,
        frizz={"factor": 0.03, "distanceMm": 0.4, "shape": 0.7})
    scalp_pos, scalp_off = groom.read_curves(scalp_ob)
    print("SCALP_EVAL strands=%d points=%d" % (len(scalp_off) - 1, len(scalp_pos)), flush=True)

    def localise(P):
        return (np.asarray(P, float) - o) @ Rm.T

    scalp_pos, scalp_off, filter_stats = filter_scalp_strands(
        scalp_pos, scalp_off, localise, ear, table, phases, centre, a.seed)
    print("SCALP_FILTERED strands=%d" % (len(scalp_off) - 1), flush=True)

    # ---- tail: 13 control curves on a disc at the tie ----
    e1 = right_w / np.linalg.norm(right_w)
    e2 = np.cross(tie_n, e1)
    e2 = e2 / np.linalg.norm(e2)
    disc = disc_surface(tie_centre, Vector(e1), Vector(e2), DISC_R)
    def bundle_r(t):
        # narrow at tie -> fuller -> tapering (t = arc fraction)
        prof = [(0.0, 0.0085), (0.08, 0.013), (0.25, 0.018), (0.5, 0.021), (0.75, 0.016), (0.92, 0.010), (1.0, 0.006)]
        return float(np.interp(t, [p[0] for p in prof], [p[1] for p in prof]))

    # centreline: at each descending WORLD z level below the tie, the backmost
    # (+Y world; the figure faces -Y) midline body surface point, offset back by
    # the bundle radius -> tail lies on occiput, neck and upper back (touching).
    _drop_total = TAIL_DROP_M[a.length] * 1000.0
    drops_mm = [round(_drop_total * f) for f in (0.17, 0.37, 0.57, 0.76, 0.94)]
    gvs_list = []
    for go in garments:
        gbm = groom.world_bmesh(go)
        gvs_list.append(np.array([tuple(v.co) for v in gbm.verts]))
        gbm.free()
    gvs = np.concatenate(gvs_list) if gvs_list else vs
    cl_world = [tie_centre]
    for li, drop in enumerate(drops_mm):
        wz = tie_centre[2] - drop / 1000.0
        src = gvs if drop >= 130 else vs   # below the collar the tail lies on the coat
        cand = (np.abs(src[:, 2] - wz) < 0.012) & (np.abs(src[:, 0] - tie_centre[0]) < 0.030)
        idx = np.where(cand)[0]
        if not len(idx):
            continue
        surf_w = src[idx[int(np.argmax(src[idx, 1]))]]
        frac = 0.08 + 0.85 * li / max(len(drops_mm) - 1, 1)
        cl_world.append(surf_w + np.array([0.0, bundle_r(frac) + 0.001, 0.0]))
        print("CENTRELINE drop_mm=%d surf_world=%s" % (drop, np.round(surf_w, 3)), flush=True)
    cl_smooth = catmull([tuple(p) for p in cl_world], 8)

    tail_specs = [(0.0, 0.0)]                                    # centre guide
    for i in range(10):                                        # outer ring
        tail_specs.append((TAIL_RING_R, 2 * math.pi * i / 10 + 0.2))
    for i in range(6):                                         # inner ring
        tail_specs.append((TAIL_RING_R * 0.55, 2 * math.pi * i / 6 + 0.7))
    tail_guides, tail_uv, tail_sizes = [], [], []
    for gi, (r0, th) in enumerate(tail_specs):
        off_dir = math.cos(th) * e1 + math.sin(th) * back_w
        off_dir = off_dir - tie_n * (off_dir @ tie_n) * 0.0    # keep authored disc offset
        root = tie_centre + (math.cos(th) * e1 + math.sin(th) * e2) * r0
        uv = (0.5 + (root - tie_centre) @ e1 / (2 * DISC_R), 0.5 + (root - tie_centre) @ e2 / (2 * DISC_R))
        length_scale = 1.0 if gi == 0 else float(rng.uniform(0.80, 1.07))
        phase = 0.0 if gi == 0 else float(rng.uniform(-0.002, 0.002))
        guide = []
        seg = np.linalg.norm(np.diff(cl_smooth, axis=0), axis=1)
        s_arc = np.concatenate([[0.0], np.cumsum(seg)])
        total = s_arc[-1] * length_scale
        targets = np.linspace(0.0, total, 24)
        for t_arc in targets:
            f = min(t_arc / max(total, 1e-9), 1.0)
            base = np.stack([np.interp(t_arc, s_arc, cl_smooth[:, k]) for k in range(3)])
            # shorten: compress the drop when this guide is shorter
            drop = (base - cl_smooth[0]) @ up_w
            base = base + up_w * (-drop) * (1.0 - length_scale) if t_arc > 0 else base
            off = bundle_r(f) * (math.cos(th) * e1 + math.sin(th) * back_w) if r0 > 0 else np.zeros(3)
            p = base + off * (r0 / TAIL_RING_R if r0 > 0 else 0.0) + Vector((0, 0, 0))[:]
            p = np.asarray(p, float) + phase * back_w
            if t_arc > 1e-9:
                pz = float((Rm @ (np.asarray(p, float) - o))[2])
                cols = [body_only] if pz > -0.06 else colliders
                p = np.array(groom.push_out(Vector(p), cols, bundle_r(f) * (r0 / TAIL_RING_R if r0 else 0.3) + 0.0008))
            guide.append(p)
        guide[0] = root
        guide = groom.resample(np.array(guide), 24)
        guide[0] = root
        tail_guides.append(guide)
        tail_uv.append(uv)
        tail_sizes.append(24)
    if a.style == "bun":
        # Bun control curves: from the tie disc, out along the tie normal, then
        # wrapping 1.6-2.4 turns around the horizontal (e1) axis through a centre
        # 30 mm out from the tie. The bundled Roll node below tightens the wrap
        # into a rope; Interpolate/Clump fill the volume.
        bun_centre = tie_centre + tie_n * 0.034
        bun_guides = []
        for gi, (r0, th) in enumerate(tail_specs):
            root = tie_centre + (math.cos(th) * e1 + math.sin(th) * e2) * r0
            axial0 = float((root - tie_centre) @ e1)
            turns = float(rng.uniform(1.8, 2.6)) if gi else 2.2
            theta0 = th + float(rng.uniform(-0.3, 0.3))
            r_mid = float(rng.uniform(0.024, 0.028))
            axial_drift = float(rng.uniform(-0.006, 0.006))
            pts_b = [root]
            nseg = 20
            for k in range(nseg + 1):
                t = k / nseg
                theta = theta0 + turns * 2 * math.pi * t
                r_t = 0.008 + (r_mid - 0.008) * math.sin(math.pi * min(t * 1.15, 1.0)) \
                    if t < 0.87 else r_mid + (0.010 - r_mid) * (t - 0.87) / 0.13
                axial = axial0 * 3.0 + axial_drift * t
                p_b = bun_centre + e1 * axial + e2 * (r_t * math.cos(theta)) + tie_n * (r_t * math.sin(theta))
                if k == 0:
                    p_b = 0.5 * (root + p_b) + tie_n * 0.004
                pts_b.append(np.asarray(p_b, float))
            guide_b = groom.resample(np.array(pts_b), 24)
            guide_b[0] = root
            for i in range(1, len(guide_b)):
                guide_b[i] = np.array(groom.push_out(Vector(guide_b[i]), colliders, 0.0012))
            guide_b[0] = root
            bun_guides.append(guide_b)
        tail_guides = bun_guides
        _bb = np.concatenate(tail_guides)
        print("BUN_CONTROL bbox_ptp_mm=%s" % np.round(np.ptp(_bb, axis=0) * 1000, 1), flush=True)
    tail_pos_all = np.concatenate(tail_guides)
    tail_ob = groom.make_curves("gathered_tail_guides", tail_sizes, tail_pos_all, uv=np.array(tail_uv))
    tail_ob.data.surface = disc
    tail_ob.data.surface_uv_map = "UVMap"
    tmod = tail_ob.modifiers.new("children", "NODES")
    _roll = dict(BUN_ROLL, direction=tuple(float(v) for v in e1)) if a.style == "bun" else None
    tmod.node_group = node_tree(
        "gathered_tail_children", a.seed + 5, TAIL_DENSITY, 2,
        {"factor": 0.25, "shape": 0.5, "tipSpreadMm": 1.2 if a.style == "bun" else 3.0,
         "distanceThresholdMm": 20.0, "guideDistanceMm": 12.0},
        trim_offset=0.08 if a.style == "bun" else 0.22, roll=_roll)
    tail_pos, tail_off = groom.read_curves(tail_ob)
    print("TAIL_EVAL strands=%d points=%d control=%d" % (len(tail_off) - 1, len(tail_pos), len(tail_guides)), flush=True)

    # ---- measurements (head-local) ----
    def localise(P):
        return (np.asarray(P, float) - o) @ Rm.T

    tail_loc = localise(tail_pos)
    sizes = np.diff(tail_off)
    half_pts = []
    for s_idx in range(len(sizes)):
        a0, b0 = int(tail_off[s_idx]), int(tail_off[s_idx + 1])
        if b0 - a0 >= 4:
            half_pts.append(tail_loc[a0 + (b0 - a0) // 2])
    half_pts = np.array(half_pts)
    width_mm = float(np.ptp(half_pts[:, 0]) * 1000)
    depth_mm = float(np.ptp(half_pts[:, 1]) * 1000)
    ratio = depth_mm / width_mm if width_mm > 0 else 0.0
    print("MEASURE tail_half width_mm=%.1f depth_mm=%.1f ratio=%.3f n=%d" % (width_mm, depth_mm, ratio, len(half_pts)), flush=True)
    ow = float((np.percentile(half_pts[:, 0], 95) - np.percentile(half_pts[:, 0], 5)) * 1000)
    od = float((np.percentile(half_pts[:, 1], 95) - np.percentile(half_pts[:, 1], 5)) * 1000)
    print("MEASURE tail_half_occupied p95-p5 width_mm=%.1f depth_mm=%.1f ratio=%.3f" % (ow, od, od / ow if ow else 0), flush=True)

    all_loc = np.concatenate([localise(scalp_pos), tail_loc])
    overhang = {}
    for side, sname in ((1.0, "L"), (-1.0, "R")):
        e = ear[sname]
        z0, z1 = e["zBottomMm"] / 1000.0, e["zTopMm"] / 1000.0
        band_hair = all_loc[(all_loc[:, 2] >= z0) & (all_loc[:, 2] <= z1) & (all_loc[:, 0] * side > 0)]
        band_body = loc_vs[(loc_vs[:, 2] >= z0) & (loc_vs[:, 2] <= z1) & (loc_vs[:, 0] * side > 0)]
        ear_tip = float(np.max(np.abs(band_body[:, 0]))) * 1000 if len(band_body) else 0.0
        hair_max = float(np.max(np.abs(band_hair[:, 0]))) * 1000 if len(band_hair) else 0.0
        overhang[sname] = {"earTipMm": ear_tip, "hairMaxMm": hair_max, "overhangMm": hair_max - ear_tip}
    print("MEASURE ear_overhang_mm=%s" % json.dumps({k: round(v["overhangMm"], 2) for k, v in overhang.items()}), flush=True)
    # tail-to-neck touch: min signed distance (body BVH) of sampled tail points in the neck band
    tail_neck_w = tail_pos[(tail_loc[:, 2] < -0.02) & (tail_loc[:, 2] > -0.12)]
    dmin = -1.0
    if len(tail_neck_w):
        step = max(1, len(tail_neck_w) // 400)
        dmin = float(min(body_only.signed(Vector(p))[0] for p in tail_neck_w[::step]) * 1000)
    print("MEASURE tail_neck_touch_min_mm=%.2f (bundle surface near 1.5-3 mm = touching)" % dmin, flush=True)

    def _pack(paths):
        if not paths:
            return np.zeros((0, 3)), np.array([0], dtype=np.int64)
        pp = np.concatenate(paths)
        oo = np.concatenate([[0], np.cumsum([len(p) for p in paths])]).astype(np.int64)
        return pp, oo

    short_pos, short_off = _pack([np.asarray(p, float) for p in guides_path[scalp_kept:]])
    single_pos, single_off = _pack(single_paths)
    _grid = np.linspace(-80, 80, 161)
    _woffs = wave_offset_mm(_grid, phases)
    meta = {
        "style": a.style, "tie_height": a.tie_height, "length": a.length, "seed": int(a.seed),
        "tie_u_hairbox": [float(v) for v in tie_u_hb],
        "wave_phases": [float(p) for p in phases],
        "wave_p2p_front80_mm": float(_woffs.max() - _woffs.min()),
        "filter_stats": {k: int(v) for k, v in filter_stats.items()},
        "counts": {"scalp_guides": int(scalp_kept), "short_guides": int(short_kept),
                   "single_guides": int(len(single_paths)),
                   "scalp_eval": int(len(scalp_off) - 1), "tail_eval": int(len(tail_off) - 1)},
        "bun_roll": BUN_ROLL if a.style == "bun" else None,
        "blender_version": ".".join(str(v) for v in bpy.app.version),
    }
    print("EXPORT_META %s" % json.dumps(meta), flush=True)
    export_path = Path(a.export) if a.export else out / "evaluated.npz"
    export_path.parent.mkdir(parents=True, exist_ok=True)
    _step = max(1, len(vs) // 4000)
    np.savez_compressed(str(export_path),
                        scalp_pos=scalp_pos, scalp_off=scalp_off,
                        tail_pos=tail_pos, tail_off=tail_off,
                        short_pos=short_pos, short_off=short_off,
                        single_pos=single_pos, single_off=single_off,
                        tie_centre=tie_centre, tie_surf_local=tie_surf_local,
                        origin=o, R=Rm, centre=centre,
                        body_sample_world=vs[::_step],
                        meta_json=json.dumps(meta),
                        ear_json=json.dumps(ear))
    print("EXPORT_DONE path=%s" % export_path, flush=True)

    views = [v for v in a.views.split(",") if v]
    if not views:
        print("GATHERED_DONE seconds=%.1f scalp_strands=%d tail_strands=%d (export only)"
              % (time.time() - t0, len(scalp_off) - 1, len(tail_off) - 1), flush=True)
        return

    # ---- render the evaluated hair as one curves object (groom.py pattern) ----
    for gob in (scalp_ob, tail_ob):
        gob.hide_render = True
        gob.hide_viewport = True
    disc.hide_render = True
    all_pos = np.concatenate([p for p in (scalp_pos, single_pos, tail_pos) if len(p)])
    _parts = [scalp_off] + ([single_off[1:] + scalp_off[-1]] if len(single_pos) else []) \
        + [tail_off[1:] + (scalp_off[-1] + (single_off[-1] if len(single_pos) else 0))]
    all_off = np.concatenate(_parts).astype(np.int64)
    sizes_all = np.diff(all_off)
    rr = rc["strand"]["rootRadiusMm"] / 1000.0 * 1.3
    tr = rc["strand"]["tipRadiusMm"] / 1000.0 * 1.3
    rad = np.concatenate([np.linspace(rr, tr, s) for s in sizes_all])
    hob = groom.make_curves("gathered_evaluated", [int(s) for s in sizes_all], all_pos, radius=rad)
    mat, model = groom.hair_material(rc)
    hob.data.materials.append(mat)
    sh = rc["shading"]
    for n in mat.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED_HAIR" and "Melanin" in n.inputs:
            n.inputs["Melanin"].default_value = 0.85   # brown hair so shape reads
    print("RENDER_MATERIAL model=%s" % model, flush=True)

    views = [v for v in a.views.split(",") if v]
    if views:
        devs = groom.setup_render(a.samples)
        eye_z = groom.eye_height()
        place, cam = groom.camera_rig(origin, R, centre, ztop_local, eye_z, rc.get("lighting"))
        for v in views:
            groom.VIEW_AZIMUTH_DEG.setdefault("back", 180.0)
            place(groom.VIEW_AZIMUTH_DEG.get(v, {"front": 0.0, "side": 90.0, "back": 180.0}[v]))
            bpy.context.scene.render.filepath = str(out / ("gate1_%s.png" % v))
            t1 = time.time()
            bpy.ops.render.render(write_still=True)
            print("VIEW_DONE %s %.1fs devices=%s" % (v, time.time() - t1, devs), flush=True)
    print("GATHERED_DONE seconds=%.1f scalp_strands=%d tail_strands=%d" %
          (time.time() - t0, len(scalp_off) - 1, len(tail_off) - 1), flush=True)


if __name__ == "__main__":
    main()
