"""H6 Gate 1: ponytail proved with Blender's own hair nodes (headless).

    Blender-5.2.2 --background --factory-startup --python gathered_nodes.py -- \
        --body apps/ui-xr/public/generated-humanoids/mpfb-clinical-physician-adult.glb \
        --out-dir /Volumes/files/openclinxr-assets/store/cleanup-2026-12-19/h6

Design (elephant-6 option B; no strand marcher of our own):
  * scalp mesh + ear landmarks + node trees + evaluated-curve extraction are
    reused from tools/openclinxr/hair-groom-2/groom/groom.py;
  * scalp control guides run root -> tie, slerped around the head centre and
    projected onto the body surface (2 mm off skin);
  * the tail is a few (13) control curves rooted on a small disc at the tie,
    filled by the bundled Interpolate Hair Curves + Clump Hair Curves assets;
  * renders front/profile/rear and prints the Gate-1 measurements.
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
SHORT_GUIDES = 130
SCALP_DENSITY = 800_000.0      # children per m2 of scalp
TAIL_DENSITY = 18_000_000.0    # children per m2 of the tie disc (~7k strands)
TAIL_RING_R = 0.0095           # disc radius of the outer tail control ring (m)
DISC_R = 0.011                 # tie disc radius (m)
GUIDE_OFF = 0.0018             # scalp guides sit this far off the skin (m)


def cli():
    p = argparse.ArgumentParser()
    p.add_argument("--body", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--recipe", default=str(GROOM_PY.parent / "recipes" / "straight_centre_part_collarbone.json"))
    p.add_argument("--views", default="front,side,back")
    p.add_argument("--samples", type=int, default=24)
    p.add_argument("--seed", type=int, default=SEED)
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    return p.parse_args(argv)


def ragged_hairline(scalp, seed, origin, R, centre, rounds=3, prob=0.50):
    """Seeded deletion of boundary faces so the scalp edge is not a cut contour.
    Front/side only (az < 115 deg): the nape edge must keep its coverage."""
    rng = np.random.default_rng(seed + 31)
    Rm = np.array(R, float)
    o = np.array(origin, float)
    bm = bmesh.new()
    bm.from_mesh(scalp.data)
    deleted = 0
    for _ in range(rounds):
        bm.faces.ensure_lookup_table()
        def az_of(f):
            loc = Rm @ (np.array(f.calc_center_median()) - o) - np.array(centre)
            return math.degrees(math.atan2(abs(loc[0]), -loc[1]))
        boundary = {f for f in bm.faces if any(len(e.link_faces) == 1 for e in f.edges) and az_of(f) < 115.0}
        # banded by azimuth per round: alternate 9-degree bands erode deeper, so the
        # rebuilt edge waves in/out instead of receding evenly (= still a smooth arc)
        kill = [f for f in boundary if rng.random() < prob and ((az_of(f) + _ * 7.0) % 18.0) < 9.0 + 9.0 * (_ / max(rounds - 1, 1))]
        if not kill:
            break
        deleted += len(kill)
        bmesh.ops.delete(bm, geom=kill, context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        bm.normal_update()
    bm.to_mesh(scalp.data)
    bm.free()
    scalp.data.update()
    print("RAGGED_HAIRLINE deleted_faces=%d" % deleted, flush=True)


def ear_zone_reject(local_m, ear):
    """Low lateral roots in/just in front of the ear band never become guides:
    ears stay free and there is no square sideburn block."""
    x, y, z = local_m * 1000.0
    if abs(x) < 40.0:
        return False
    e = ear["L" if x >= 0 else "R"]
    # in front of / over the ear only: roots behind the ear (y > yBack) are kept,
    # they cover the behind-ear nape and pass behind the ear to the tie
    return (e["yFrontMm"] - 25.0 <= y <= e["yBackMm"]) and z < e["zTopMm"] + 10.0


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


def node_tree(name, seed, density, interp_guides, clump, trim_offset, frizz=None):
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


def main():
    a = cli()
    t0 = time.time()
    out = Path(a.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(a.seed)
    rc = json.loads(Path(a.recipe).read_text())
    rc["part"]["partWidthMm"] = 0.2           # no centre part in a pulled-back pony
    rc["scalp"]["minUpwardNormal"] = -1.0     # keep low-nape faces (groom's -0.35 cuts the nape)
    rc["scalp"]["earHairline"]["aboveEarClearMm"] = 6.0
    rc["scalp"]["earHairline"]["sideburnWidthMm"] = 6.0

    body, garments, rig, hidden = groom.load_body(Path(a.body))
    bbm = groom.world_bmesh(body)
    origin, R, centre, ztop_local = groom.head_frame(rig, bbm)
    bbm.free()
    ear = groom.ear_landmarks(body, origin, R)
    print("EAR_LANDMARKS", json.dumps(ear), flush=True)
    scalp, islands, area, dropped = groom.build_scalp(body, origin, R, centre, rc, ear)
    print("SCALP islands=%d areaM2=%.4f dropped=%d" % (islands, area, dropped), flush=True)
    ragged_hairline(scalp, a.seed, origin, R, centre)

    Rm = np.array(R, float)                    # rows: local axes in world coords
    o = np.array(origin, float)
    centre = np.array(centre, float)
    right_w, back_w, up_w = Rm[0], Rm[1], Rm[2]

    def to_world(local):
        return o + Rm.T @ np.asarray(local, float)

    body_only = groom.Collider([body])
    garment_col = groom.Collider(garments, open_cloth=True) if garments else None
    colliders = [body_only] + ([garment_col] if garment_col else [])

    # ---- tie point: back of head, mid-height (20 deg above centre horizon) ----
    tie_dir_local = np.array([0.0, math.cos(math.radians(20)), math.sin(math.radians(20))])
    bm = groom.world_bmesh(body)
    vs = np.array([tuple(v.co) for v in bm.verts])
    bm.free()
    loc_vs = (vs - o) @ Rm.T
    d = loc_vs - centre
    print("CENTRE local_mm=%s headradius≈%.0f" % (np.round(centre * 1000, 1),
          np.linalg.norm(d, axis=1).max() * 1000), flush=True)
    score = (d @ tie_dir_local) / (np.linalg.norm(d, axis=1) + 1e-12)
    head_band = (loc_vs[:, 2] > (ear["L"]["zTopMm"] - 35) / 1000.0) & (loc_vs[:, 2] < (ear["L"]["zTopMm"] + 35) / 1000.0) \
        & (loc_vs[:, 1] > centre[1]) & (np.abs(loc_vs[:, 0] - centre[0]) < 0.006)
    score = np.where(head_band, score, -2.0)
    tie_surf_local = loc_vs[int(np.argmax(score))]
    tie_surf_w = o + Rm.T @ tie_surf_local
    s, tie_loc, tie_nrm = body_only.signed(Vector(tie_surf_w))
    tie_n = np.array(tie_nrm, float)
    tie_centre = tie_surf_w + tie_n * 0.014 + back_w * 0.004
    print("TIE local_mm=%s centre_local_mm=%s" % (np.round((tie_surf_local) * 1000, 1),
          np.round((to_world(tie_centre) - o) @ Rm.T * 1000 if False else (Rm @ (tie_centre - o)) * 1000, 1)), flush=True)

    # ---- scalp control guides: root -> tie along the scalp ----
    roots, uvs, nrms, prad = groom.sample_roots(scalp, SCALP_GUIDES + 260, a.seed)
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
    saz = np.degrees(np.arctan2(np.abs(srel[:, 0]), -srel[:, 1]))
    shline = np.interp(saz, table[:, 0], table[:, 1]) / 1000.0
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
        if len(edge_roots) >= 160:
            break
    print("EDGE_POOL verts=%d" % len(edge_roots), flush=True)
    short_kept = 0
    for root, uv in zip(edge_roots, edge_uvs):
        rl = Rm @ (np.array(root) - o)
        if ear_zone_reject(rl, ear):
            continue
        rel = rl - centre
        az = math.degrees(math.atan2(abs(rel[0]), -rel[1]))
        if az > 115:
            continue
        hline = np.interp(az, table[:, 0], table[:, 1]) / 1000.0
        if rl[2] > hline + 0.016:
            continue                      # only the last ~16 mm band at the edge
        d0 = rel / np.linalg.norm(rel)
        ang = math.acos(float(np.clip(d0 @ tie_dir, -1, 1)))
        if ang < 0.05:
            continue
        arc_target = rng.uniform(0.012, 0.026)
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
    drops_mm = [40, 85, 130, 175, 220]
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
    tail_pos_all = np.concatenate(tail_guides)
    tail_ob = groom.make_curves("gathered_tail_guides", tail_sizes, tail_pos_all, uv=np.array(tail_uv))
    tail_ob.data.surface = disc
    tail_ob.data.surface_uv_map = "UVMap"
    tmod = tail_ob.modifiers.new("children", "NODES")
    tmod.node_group = node_tree(
        "gathered_tail_children", a.seed + 5, TAIL_DENSITY, 2,
        {"factor": 0.25, "shape": 0.5, "tipSpreadMm": 3.0, "distanceThresholdMm": 20.0, "guideDistanceMm": 12.0},
        trim_offset=0.22)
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

    np.savez_compressed(str(out / "evaluated.npz"),
                        scalp_pos=scalp_pos, scalp_off=scalp_off,
                        tail_pos=tail_pos, tail_off=tail_off,
                        tie_centre=tie_centre, tie_surf_local=tie_surf_local,
                        origin=o, R=Rm, centre=centre,
                        ear_json=json.dumps(ear))

    # ---- render the evaluated hair as one curves object (groom.py pattern) ----
    for gob in (scalp_ob, tail_ob):
        gob.hide_render = True
        gob.hide_viewport = True
    disc.hide_render = True
    all_pos = np.concatenate([scalp_pos, tail_pos])
    all_off = np.concatenate([scalp_off, scalp_off[-1] + tail_off[1:]]).astype(np.int64)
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
