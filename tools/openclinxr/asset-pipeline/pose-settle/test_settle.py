import json, os, struct, sys, tempfile, unittest
from unittest import mock
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mujoco
import hands as H
from hands import apply_hand_contact_fix
from glb import GLB
from body import Person, seg_defs
from geometry import NotAtRest, Refusal, check_width, clean, cloth_crossing_mm, fitted_pen_mm, tri_pen_mm, unit
from supports import Support
from plan import build_plan
from measure import measure, pose_checks
from simulate import simulate
from settle import seat_adjustment


CHECK = unittest.TestCase()


def box_tris(c=(0, 0.45, 0), h=(0.9, 0.05, 0.45)):
    x0, x1, y0, y1, z0, z1 = c[0] - h[0], c[0] + h[0], c[1] - h[1], c[1] + h[1], c[2] - h[2], c[2] + h[2]
    v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    f = [(0, 1, 2, 3), (5, 4, 7, 6), (4, 0, 3, 7), (1, 5, 6, 2), (3, 2, 6, 7), (4, 5, 1, 0)]
    return np.array([[v[a], v[b], v[c]] for a, b, c, d in f for b, c in ((b, c), (c, d))], float)


def grid_tris(hfn):
    xs = np.arange(-0.8, 0.91, 0.05)
    zs = np.arange(-0.4, 0.41, 0.05)
    out = []
    H = [[hfn(x, z) for x in xs] for z in zs]
    for i in range(len(zs) - 1):
        for j in range(len(xs) - 1):
            a = (xs[j], H[i][j], zs[i])
            b = (xs[j + 1], H[i][j + 1], zs[i])
            c = (xs[j + 1], H[i + 1][j + 1], zs[i + 1])
            d = (xs[j], H[i + 1][j], zs[i + 1])
            out += [(a, b, c), (a, c, d)]
    return np.array(out, float)


F = np.array([[0.0, 0, -1], [0, 1, 0], [1, 0, 0]])  # hinge frame: flex=lat(z), abd=up(y), twist=-x


def seg(name, parent, origin, geoms, limits, stiff, jkind="hinge", frame=None):
    return dict(
        name=name,
        parent=parent,
        origin=np.array(origin, float),
        frame=F if frame is None else frame,
        jkind=jkind,
        limits=limits,
        stiff=stiff,
        damp=[max(0.5, 1.2 * s) for s in stiff],
        geoms=geoms,
        side=0,
        mass=1.0,
    )


def cap2(origin, rel, r, mass):
    return dict(kind="capsule", p0l=[0.0, 0.0, 0.0], p1l=(F.T @ np.array(rel, float)).tolist(), r=r, mass=mass)


def body_plan(shin_limits=([-20.0, 20.0],)):
    segs = [
        seg(
            "pelvis",
            None,
            (0, 0.63, 0),
            [dict(kind="box", centerl=[0.0, 0, 0], half=[0.16, 0.09, 0.13], mass=12.0)],
            [],
            [],
            "free",
            np.eye(3),
        ),
        seg(
            "spine",
            "pelvis",
            (0.16, 0.63, 0),
            [cap2((0.16, 0.63, 0), (0.30, 0, 0), 0.07, 8.0)],
            [[-50.0, 50.0]],
            [80.0],
        ),
        seg(
            "neckhead",
            "spine",
            (0.46, 0.63, 0),
            [cap2((0.46, 0.63, 0), (0.22, 0, 0), 0.075, 4.0)],
            [[-50.0, 50.0]],
            [6.0],
        ),
        seg(
            "thighL",
            "pelvis",
            (-0.02, 0.63, 0.10),
            [cap2((-0.02, 0.63, 0.10), (-0.38, 0, 0), 0.08, 8.0)],
            [[-50.0, 50.0]],
            [30.0],
        ),
        seg(
            "shinL",
            "thighL",
            (-0.40, 0.63, 0.10),
            [cap2((-0.40, 0.63, 0.10), (-0.34, 0, 0), 0.06, 4.0)],
            [list(shin_limits[0])],
            [20.0],
        ),
    ]
    return dict(
        segs=segs,
        byname={s["name"]: s for s in segs},
        root_pos=np.array([0.0, 0.63, 0]),
        lat=np.array([0.0, 0, 1]),
        left_axis=np.array([0.0, 0, 1]),
        posture="supine",
    )


def bottoms(sim):
    out = {}
    for s in sim["segs"]:
        if s["kind"] == "capsule":
            out[s["name"]] = min(s["p0"][1], s["p1"][1]) - s["radius"]
        elif s["kind"] == "box":
            cen = np.array(s["center"])
            ax = np.array(s["axes"])
            sz = np.array(s["size"]) / 2
            out[s["name"]] = min(
                (cen + ax[0] * sx * sz[0] + ax[1] * sy * sz[1] + ax[2] * sz2 * sz[2])[1]
                for sx in (-1, 1)
                for sy in (-1, 1)
                for sz2 in (-1, 1)
            )
    return out


def test_flat_box_settles_with_gap_under_1cm():
    sim = simulate(body_plan(), Support(box_tris(), "bed"))
    assert bottoms(sim)["pelvis"] > 0.5 - 0.01  # pelvis box rests on the 0.50 top (gap < 1 cm, sink < 3 cm)
    assert bottoms(sim)["pelvis"] < 0.5 + 0.03


def raised(plan, dy):
    segs = [dict(s, origin=s["origin"] + np.array([0.0, dy, 0])) for s in plan["segs"]]
    return dict(
        plan, segs=segs, byname={s["name"]: s for s in segs}, root_pos=plan["root_pos"] + np.array([0.0, dy, 0])
    )


def test_pillow_bump_lifts_head_only():
    flat = Support(grid_tris(lambda x, z: 0.5), "bed")
    bump = Support(grid_tris(lambda x, z: 0.5 + 0.09 * np.exp(-(((x - 0.62) ** 2 + z**2) / 0.03))), "bed")
    sf = bottoms(simulate(body_plan(), flat))
    sb = bottoms(simulate(raised(body_plan(), 0.05), bump))
    lift = sb["neckhead"] - sf["neckhead"]
    assert lift > 0.025  # bump lifts the head capsule
    assert (
        abs(sb["pelvis"] - sf["pelvis"]) < 0.008 and abs(sb["spine"] - sf["spine"]) < lift * 0.6
    )  # flat-region pelvis stays put
    assert (
        sf["neckhead"] < 0.515 and sb["neckhead"] > 0.54
    )  # flat plane: head rests at the plane, so the bump-lift assertion would fail there


def test_narrow_support_is_refused():
    with CHECK.assertRaisesRegex(Refusal, "too narrow"):
        check_width(0.24, 0.34)
    check_width(0.60, 0.34)


def test_two_runs_same_bytes():
    a = simulate(body_plan(), Support(box_tris(), "bed"))
    b = simulate(body_plan(), Support(box_tris(), "bed"))
    da = json.dumps(clean(a["segs"]), sort_keys=True).encode()
    assert da == json.dumps(clean(b["segs"]), sort_keys=True).encode() and a["steps"] == b["steps"]


def test_limits_hold():
    sim = simulate(body_plan(), Support(box_tris(), "bed"))
    assert sim["margin"] > -0.5
    jid = mujoco.mj_name2id(sim["model"], mujoco.mjtObj.mjOBJ_JOINT, "j_shinL")
    q = float(np.degrees(sim["data"].qpos[sim["model"].jnt_qposadr[jid]]))
    assert -20.5 <= q <= 20.5


def test_rail_obstacle_stops_arm():
    tris = np.vstack([grid_tris(lambda x, z: 0.5), box_tris((0, 0.59, 0.30), (0.55, 0.06, 0.015))])
    sup = Support(tris, "bed")
    sup.finish_obstacles(np.array([1.0, 0, 0]), np.array([0.0, 0, 1]))
    assert any(o.get("kind") in ("capsule", "box") for o in sup.obstacles)
    pelvis = seg(
        "pelvis",
        None,
        (0, 0.75, 0),
        [dict(kind="box", centerl=[0.0, 0, 0], half=[0.16, 0.09, 0.13], mass=12.0)],
        [],
        [],
        "free",
        np.eye(3),
    )
    arm = seg(
        "upperarmL",
        "pelvis",
        (0, 0.75, 0.05),
        [cap2((0, 0.75, 0.05), (0.28, -0.03, 0.30), 0.04, 1.0)],
        [[-60.0, 60.0]],
        [25.0],
    )
    plan = dict(
        segs=[pelvis, arm],
        byname={"pelvis": pelvis, "upperarmL": arm},
        root_pos=np.array([0.0, 0.75, 0]),
        lat=np.array([0.0, 0, 1]),
        left_axis=np.array([0.0, 0, 1]),
        posture="supine",
    )

    def rail_pen(sim):
        s = [x for x in sim["segs"] if x["name"] == "upperarmL"][0]
        a, b = np.array(s["p0"]), np.array(s["p1"])
        c = np.array([0.0, 0.59, 0.30])
        h = np.array([0.55, 0.06, 0.015])
        pen = -9e9
        for t in np.linspace(0, 1, 41):
            p = a + (b - a) * t
            q = np.abs(p - c) - h
            d = float(np.linalg.norm(np.maximum(q, 0))) if (q > 0).any() else float(q.max())
            pen = max(pen, s["radius"] - d)
        return pen, b

    pen, end = rail_pen(simulate(plan, sup))
    assert (
        pen <= 0.002 and end[2] > 0.32
    )  # arm target crosses the rail plane: it comes to rest over the rail, not through it
    pen2, end2 = rail_pen(simulate(plan, Support(tris, "bed")))
    assert pen2 > 0.01  # without the fitted obstacle the same arm passes through the rail volume


def fake_faces(verts):
    """Triangles over the generated body: boxes are 54 points (6 faces of 3x3), limbs are rings of 16."""
    tris, i, last_ring = [], 0, None
    quad = lambda a, b, c, d: tris.extend([(a, b, c), (a, c, d)])  # noqa: E731
    while i < len(verts):
        name = verts[i][3]
        if name == "pelvis" or name[:4] in ("hand", "foot"):
            for f in range(i, i + 54, 9):
                for r, c in ((0, 0), (0, 1), (1, 0), (1, 1)):
                    a = f + 3 * r + c
                    quad(a, a + 1, a + 4, a + 3)
            i, last_ring = i + 54, None
            continue
        if last_ring == name:
            for k in range(16):
                n = (k + 1) % 16
                quad(i - 16 + k, i - 16 + n, i + n, i + k)
        i, last_ring = i + 16, name
    return np.array(tris, int)


def fake_person(split_forearm=False):
    nodes = []

    def N(nm, par, pos):
        nodes.append((nm, par, np.array(pos, float)))

    N("root", None, (0, 0.90, 0))
    N("spine03", "root", (0, 1.02, 0))
    N("spine01", "spine03", (0, 1.18, 0))
    N("neck01", "spine01", (0, 1.34, 0))
    N("head", "neck01", (0, 1.44, 0.02))
    for s, sgn in (("L", 1), ("R", -1)):
        N(f"pelvis.{s}", "root", (sgn * 0.09, 0.88, 0))
        N(f"upperleg01.{s}", f"pelvis.{s}", (sgn * 0.10, 0.86, 0))
        N(f"lowerleg01.{s}", f"upperleg01.{s}", (sgn * 0.11, 0.45, 0.01))
        N(f"foot.{s}", f"lowerleg01.{s}", (sgn * 0.11, 0.09, 0.02))
        N(f"toe1-1.{s}", f"foot.{s}", (sgn * 0.11, 0.025, 0.133))
        N(f"shoulder01.{s}", "neck01", (sgn * 0.10, 1.32, 0))
        N(f"upperarm01.{s}", f"shoulder01.{s}", (sgn * 0.16, 1.30, 0))
        N(f"lowerarm01.{s}", f"upperarm01.{s}", (sgn * 0.17, 1.02, 0.01))
        if split_forearm:  # a second forearm bone a little off the elbow-to-wrist line
            N(f"lowerarm02.{s}", f"lowerarm01.{s}", (sgn * 0.176, 0.91, 0.02))
        N(f"wrist.{s}", f"lowerarm02.{s}" if split_forearm else f"lowerarm01.{s}", (sgn * 0.17, 0.80, 0.02))
        N(f"finger3-1.{s}", f"wrist.{s}", (sgn * 0.17, 0.70, 0.03))
        for fi in range(1, 6):
            prev = f"wrist.{s}"
            x0 = sgn * 0.17 + (fi - 3) * 0.018
            for jj in (1, 2, 3):
                nm = f"finger{fi}-{jj}.{s}"
                N(nm, prev, (x0, 0.80 - 0.045 * jj, 0.02 + 0.005 * jj))
                prev = nm
    g = GLB.__new__(GLB)
    g.nodes = []
    g.parent = []
    g.children = []
    g.name2node = {}
    g.local_t = []
    g.rest_q = []
    g.scale = []
    pos_of = {}
    for nm, par, pos in nodes:
        g.name2node[nm] = len(g.nodes)
        g.parent.append(g.name2node[par] if par else -1)
        g.children.append([])
        g.local_t.append(pos - (pos_of[par] if par else np.zeros(3)))
        pos_of[nm] = pos
        g.nodes.append({"name": nm, "children": []})
        g.rest_q.append(np.array([0.0, 0, 0, 1]))
        g.scale.append(np.ones(3))
    for i, p in enumerate(g.parent):
        if p >= 0:
            g.children[p].append(i)
            g.nodes[p]["children"].append(i)
    g.roots = [g.name2node["root"]]
    g.joint_nodes = list(range(len(g.nodes)))
    g.world_rest = g.fk_mats()
    g.ibm = {i: np.linalg.inv(g.world_rest[i]) for i in g.joint_nodes}
    g.js = {}
    g.bin = b""

    def ring(a, b, ts, rads, node, segname, off):
        a, b = np.array(a, float), np.array(b, float)
        ax = unit(b - a)
        u = np.cross(ax, np.array([0.0, 0, 1]))
        u = unit(u) if np.linalg.norm(u) > 1e-6 else np.array([1.0, 0, 0])
        v = np.cross(ax, u)
        out = []
        for t, r in zip(ts, rads):
            c = a + (b - a) * t
            for k in range(16):
                th = 2 * np.pi * k / 16
                out.append(
                    (
                        c + np.cos(th) * u * (r[0] + off) + np.sin(th) * v * (r[1] + off),
                        unit(np.cos(th) * u + np.sin(th) * v),
                        node,
                        segname,
                        t,
                    )
                )
        return out

    def box(c, h, node, segname, off):
        c, h = np.array(c, float), np.array(h, float) + off
        out = []
        for ax in range(3):
            for sgn in (-1, 1):
                nrm = np.zeros(3)
                nrm[ax] = sgn
                oth = [i for i in range(3) if i != ax]
                for uu in (-1.0, 0.0, 1.0):
                    for vv in (-1.0, 0.0, 1.0):
                        p = c.copy()
                        p[ax] += sgn * h[ax]
                        p[oth[0]] += uu * h[oth[0]]
                        p[oth[1]] += vv * h[oth[1]]
                        out.append((p, nrm.copy(), node, segname, 0.5))
        return out

    def make(off, with_shoe):
        shoe_out = []
        out = box((0, 0.89, 0.01), (0.15, 0.09, 0.10), "root", "pelvis", off)
        out += ring((0, 1.02, 0), (0, 1.18, 0), (0.2, 0.5, 0.8), [(0.13, 0.09)] * 3, "spine03", "spine", off)
        out += ring((0, 1.18, 0), (0, 1.34, 0), (0.2, 0.5, 0.8), [(0.15, 0.10)] * 3, "spine01", "chest", off)
        out += ring(
            (0, 1.34, 0),
            (0, 1.44, 0.02),
            (0.0, 0.33, 0.66, 1.0),
            [(0.04, 0.04), (0.09, 0.10), (0.10, 0.11), (0.05, 0.06)],
            "neck01",
            "neckhead",
            off,
        )
        for s, sgn in (("L", 1), ("R", -1)):
            out += ring(
                (sgn * 0.09, 0.88, 0),
                (sgn * 0.11, 0.45, 0.01),
                list(np.arange(0.04, 0.97, 0.04)),
                [(0.075, 0.075)] * 24,
                f"pelvis.{s}",
                f"thigh{s}",
                off,
            )
            out += ring(
                (sgn * 0.11, 0.45, 0.01),
                (sgn * 0.11, 0.09, 0.02),
                list(np.arange(0.08, 0.96, 0.16)),
                [(0.055, 0.055)] * 6,
                f"lowerleg01.{s}",
                f"shin{s}",
                off,
            )
            out += box((sgn * 0.11, 0.0525, 0.09), (0.035, 0.0375, 0.11), f"foot.{s}", f"foot{s}", off)
            out += ring(
                (sgn * 0.10, 1.32, 0),
                (sgn * 0.17, 1.02, 0.01),
                (0.2, 0.5, 0.8),
                [(0.045, 0.045)] * 3,
                f"shoulder01.{s}",
                f"upperarm{s}",
                off,
            )
            out += ring(
                (sgn * 0.17, 1.02, 0.01),
                (sgn * 0.17, 0.80, 0.02),
                (0.2, 0.5, 0.8),
                [(0.04, 0.04)] * 3,
                f"lowerarm01.{s}",
                f"forearm{s}",
                off,
            )
            out += box((sgn * 0.17, 0.75, 0.025), (0.04, 0.085, 0.012), f"wrist.{s}", f"hand{s}", off)
            if with_shoe:
                sb = box((sgn * 0.11, 0.0375, 0.09), (0.04, 0.0375, 0.12), f"foot.{s}", f"foot{s}", 0.0)
                out += sb
                shoe_out += sb
        return out, shoe_out

    segidx = {d[0]: k for k, d in enumerate(seg_defs())}

    def arrays(vl):
        pos = np.array([v[0] for v in vl])
        nor = np.array([v[1] for v in vl]).reshape(-1, 3)
        joints = np.zeros((len(vl), 4), int)
        joints[:, 0] = [g.name2node[v[2]] for v in vl]
        wts = np.zeros((len(vl), 4))
        wts[:, 0] = 1.0
        seg = np.array([segidx[v[3]] for v in vl])
        return pos, nor, joints, wts, seg

    body, _ = make(0.0, False)
    cloth, shoe = make(0.012, True)
    p = Person.__new__(Person)
    p.glb = g
    p.defs = seg_defs()
    p.mesh_name = "fake_body"
    p.pos_rest, p.normals_rest, p.joints, p.weights, p.seg_id = arrays(body)
    p.dom = p.joints[:, 0].copy()
    p.idx = fake_faces(body).reshape(-1)
    prox2seg = {d[1]: k for k, d in enumerate(p.defs)}

    def seg_for(node):
        while node >= 0:
            nm = g.nodes[node].get("name")
            if nm in prox2seg:
                return prox2seg[nm]
            node = g.parent[node]
        return -1

    p.seg_of_joint = {j: seg_for(j) for j in range(len(g.nodes))}
    p.cloth_idx = fake_faces(cloth)
    p.cloth_pos, _, p.cloth_joints, p.cloth_weights, p.cloth_seg = arrays(cloth)
    p.shoe_pos, p.shoe_normals, p.shoe_joints, p.shoe_weights, p.shoe_seg = arrays(shoe)
    p.is_head = np.array([(v[3] == "neckhead" and v[4] >= 0.33) for v in body])
    p.is_neck = np.array([(v[3] == "neckhead" and v[4] < 0.33) for v in body])
    p.weight = 50.0
    p.weight_source = "fake generated test body"
    p.front_local = {i: np.array([0.0, 0, 1]) for i in range(len(g.nodes))}
    p.side_local = {i: np.array([1.0, 0, 0]) for i in range(len(g.nodes))}
    p.up_local = {i: np.array([0.0, 1, 0]) for i in range(len(g.nodes))}
    p.palm_local = {"L": np.array([0.0, 0, -1]), "R": np.array([0.0, 0, -1])}
    p.palm_off = 0.015
    p.foot_toe_dir = unit(np.array([0.0, -0.5, 0.866]))
    p.ankle_h_sole = 0.09
    return p


def fake_chair():
    tris = [box_tris((0, 0.33, 0), (0.28, 0.015, 0.26))]
    for sx in (-0.24, 0.24):
        tris.append(box_tris((sx, 0.55, -0.24), (0.03, 0.22, 0.02)))
        tris.append(box_tris((sx, 0.165, 0.22), (0.025, 0.165, 0.025)))
        tris.append(box_tris((sx, 0.165, -0.22), (0.025, 0.165, 0.025)))
    tris.append(box_tris((0, 0.74, -0.24), (0.27, 0.04, 0.02)))
    tris.append(box_tris((0, 0.58, -0.24), (0.27, 0.025, 0.018)))
    return np.vstack(tris)


def test_seated_solver_on_generated_body_and_chair():
    person = fake_person()
    sup = Support(fake_chair(), "chair")
    plan = build_plan(person, sup, "chair", "seated")
    g = person.glb
    W = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_pos"]})
    _, W, fix = apply_hand_contact_fix(person, plan, None, [W[i] for i in range(len(g.nodes))], plan["root_pos"])
    meas, _ = measure(person, sup, plan, W, W)
    meas["contact_fix"] = fix  # the pose the tool writes
    assert fix["L"]["applied"] and fix["R"]["applied"], fix
    assert (
        -5 <= meas["foot_heel_mm"] <= 10 and -5 <= meas["foot_ball_mm"] <= 10
    )  # shoe sole at heel and ball on the floor
    assert abs(meas["foot_heel_mm"] - meas["foot_ball_mm"]) <= 10  # the sole itself is flat, not a foot edge
    assert meas["hand_to_thigh_mm"] <= 10 and meas["hand_thigh_crossing_mm"] <= 5
    assert abs(meas["head_pitch_deg"]) <= 10 and abs(meas["trunk_pitch_deg"]) <= 8
    assert meas.get("seat_crossing_mm", 999) <= 5 and meas.get("backrest_gap_mm", -999) >= -5
    acc, fail = pose_checks(meas, "chair", "seated", plan)  # the same checks the tool reports must pass per side
    for nm in (
        "heelL_floor_-5_10mm",
        "heelR_floor_-5_10mm",
        "ballL_floor_-5_10mm",
        "ballR_floor_-5_10mm",
        "handL_on_thigh_le_10mm",
        "handR_on_thigh_le_10mm",
        "handL_thigh_no_crossing_le_5mm",
        "handR_thigh_no_crossing_le_5mm",
        "seat_body_no_crossing_le_5mm",
    ):
        assert nm in acc, (nm, fail)
    bv = g.pose_verts(person.pos_rest, person.joints, person.weights, W)
    fi = [k for k, d in enumerate(person.defs) if d[0].startswith("foot")]
    assert (
        bv[np.isin(person.seg_id, fi), 1].min() > 0.010
    )  # body sole is above the floor: contact measured is the shoe sole


def fake_high_chair():
    # Seat top at 0.50 m (0.485 + 0.015): above the fake person's effective
    # lower leg (shin 0.36 + ankle-to-sole 0.09 = 0.45 m) by more than the
    # chosen 20 mm hanging margin.
    tris = [box_tris((0, 0.485, 0), (0.28, 0.015, 0.26))]
    for sx in (-0.24, 0.24):
        tris.append(box_tris((sx, 0.705, -0.24), (0.03, 0.22, 0.02)))
        tris.append(box_tris((sx, 0.2425, 0.22), (0.025, 0.2425, 0.025)))
        tris.append(box_tris((sx, 0.2425, -0.22), (0.025, 0.2425, 0.025)))
    tris.append(box_tris((0, 0.895, -0.24), (0.27, 0.04, 0.02)))
    tris.append(box_tris((0, 0.735, -0.24), (0.27, 0.025, 0.018)))
    return np.vstack(tris)


def test_seated_solver_hanging_feet_on_high_chair():
    person = fake_person()
    sup = Support(fake_high_chair(), "chair")
    plan = build_plan(person, sup, "chair", "seated")
    assert plan.get("feet_mode") == "hanging", plan.get("feet_mode")
    assert plan["lower_leg_len_m"] < plan["seat_height_m"] - 0.02
    g = person.glb
    W = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_pos"]})
    _, W, fix = apply_hand_contact_fix(person, plan, None, [W[i] for i in range(len(g.nodes))], plan["root_pos"])
    meas, _ = measure(person, sup, plan, W, W)
    meas["contact_fix"] = fix
    assert fix["L"]["applied"] and fix["R"]["applied"], fix
    for s in "LR":
        assert 80.0 <= meas[f"knee_bend_deg_{s}"] <= 100.0, (s, meas[f"knee_bend_deg_{s}"])
        assert meas[f"foot_ball_mm_{s}"] >= 5.0 and meas[f"foot_heel_mm_{s}"] >= 5.0, (
            s,
            meas[f"foot_heel_mm_{s}"],
            meas[f"foot_ball_mm_{s}"],
        )  # soles clear of the floor
        assert -15.0 <= meas[f"thigh_seat_gap_mm_{s}"] <= 10.0, (s, meas[f"thigh_seat_gap_mm_{s}"])
    acc, fail = pose_checks(meas, "chair", "seated", plan)
    for nm in (
        "footL_hanging_clear_ge_5mm",
        "footR_hanging_clear_ge_5mm",
        "kneeL_bend_80_100deg",
        "kneeR_bend_80_100deg",
        "thighL_seat_gap_-15_10mm",
        "thighR_seat_gap_-15_10mm",
    ):
        assert nm in acc, (nm, fail)
    assert not any(nm.startswith(("heel", "ball")) for nm in fail), fail
    # The same fake person on the standard 0.345 m chair keeps the floor rule.
    plan_floor = build_plan(person, Support(fake_chair(), "chair"), "chair", "seated")
    assert plan_floor.get("feet_mode") == "floor"


def test_hanging_person_held_up_by_the_thighs_sinks_into_the_seat():
    high = dict(feet_mode="hanging", buttocks=dict(gap_mm=10.1), foot_heel_mm=42.0, foot_ball_mm=7.7)
    adjust = seat_adjustment(high)
    assert abs(adjust["press_m"] - 0.0041) < 1e-9 and adjust["toes_down_deg"] == 20.0
    far = seat_adjustment(dict(high, buttocks=dict(gap_mm=14.0), foot_ball_mm=110.0))
    assert far == dict(press_m=0.005, toes_down_deg=None)  # never more than 5 mm
    assert seat_adjustment(dict(high, buttocks=dict(gap_mm=5.5))) is None
    assert seat_adjustment(dict(high, feet_mode="floor")) is None

    person = fake_person()
    sup = Support(fake_high_chair(), "chair")
    plan = build_plan(person, sup, "chair", "seated")
    pressed = build_plan(person, sup, "chair", "seated", press_m=0.004, toes_down_deg=20.0)
    assert abs((plan["root_pos"][1] - pressed["root_pos"][1]) - 0.004) < 0.001


def test_pose_checks_hanging_feet_only_for_short_leg():
    def seated_meas(**over):
        meas = dict(
            buttocks=_reg(5),
            foot_heel_mm_L=120.0,
            foot_heel_mm_R=118.0,
            foot_ball_mm_L=60.0,
            foot_ball_mm_R=58.0,
            handL_to_thigh_mm=3.0,
            handR_to_thigh_mm=3.0,
            handL_thigh_crossing_mm=0.0,
            handR_thigh_crossing_mm=0.0,
            handL_palm_angle_deg=10.0,
            handR_palm_angle_deg=10.0,
            head_pitch_deg=0.0,
            trunk_pitch_deg=3.0,
            backrest_gap_mm=20.0,
            seat_body_crossing_mm=0.0,
            feet_mode="hanging",
            seat_height_m=0.45,
            lower_leg_len_m=0.32,
            knee_bend_deg_L=90.0,
            knee_bend_deg_R=85.0,
            thigh_seat_gap_mm_L=2.0,
            thigh_seat_gap_mm_R=3.0,
            joint_limit_margin_deg=None,
        )
        meas.update(over)
        return meas

    acc, fail = pose_checks(seated_meas(), "chair", "seated", None)
    assert "footL_hanging_clear_ge_5mm" in acc and "kneeR_bend_80_100deg" in acc
    assert "heelL_floor_-5_10mm" not in fail and "ballR_floor_-5_10mm" not in fail
    # A taller person with feet in the air still fails the floor gaps: the
    # hanging acceptance must not fire when the leg is not too short.
    acc, fail = pose_checks(seated_meas(lower_leg_len_m=0.50), "chair", "seated", None)
    assert "heelL_floor_-5_10mm" in fail and "ballL_floor_-5_10mm" in fail
    assert "footL_hanging_clear_ge_5mm" not in acc
    # Borderline within the chosen 20 mm margin: still the floor rule.
    acc, fail = pose_checks(seated_meas(lower_leg_len_m=0.446), "chair", "seated", None)
    assert "heelL_floor_-5_10mm" in fail
    # Knee too straight / sole not clear / thigh off the seat each fail.
    acc, fail = pose_checks(seated_meas(knee_bend_deg_L=40.0), "chair", "seated", None)
    assert "kneeL_bend_80_100deg" in fail and "kneeR_bend_80_100deg" in acc
    acc, fail = pose_checks(seated_meas(foot_ball_mm_R=-2.0), "chair", "seated", None)
    assert "footR_hanging_clear_ge_5mm" in fail and "footL_hanging_clear_ge_5mm" in acc
    acc, fail = pose_checks(seated_meas(thigh_seat_gap_mm_L=25.0), "chair", "seated", None)
    assert "thighL_seat_gap_-15_10mm" in fail and "thighR_seat_gap_-15_10mm" in acc


def test_contact_fix_reports_failure_and_leaves_the_arm():
    person = fake_person()
    sup = Support(fake_chair(), "chair")
    plan = build_plan(person, sup, "chair", "seated")
    g = person.glb
    W0 = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_pos"]})
    W0 = [W0[i] for i in range(len(g.nodes))]
    with mock.patch.object(H, "FOREARM_TWIST_LIMIT_DEG", -1.0):
        _, W, fix = apply_hand_contact_fix(person, plan, None, W0, plan["root_pos"])
    assert not fix["L"]["applied"] and fix["L"]["reason"] == "forearm_twist_limit"
    assert np.allclose(W[g.name2node["wrist.L"]], W0[g.name2node["wrist.L"]], atol=1e-6)
    meas = _meas_supine()
    meas["contact_fix"] = fix
    _, fail = pose_checks(meas, "bed", "supine", None)
    assert "handL_contact_fix_failed" in fail


def test_forearm_twist_leaves_the_palm_facing_down():
    sup = Support(fake_chair(), "chair")
    palms = []
    for split in (False, True):
        person = fake_person(split_forearm=split)
        g = person.glb
        plan = build_plan(person, sup, "chair", "seated")
        W0 = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_pos"]})
        _, W, fix = apply_hand_contact_fix(person, plan, None, [W0[i] for i in range(len(g.nodes))], plan["root_pos"])
        assert fix["L"]["applied"] and abs(fix["L"]["forearm_twist_deg"]) > 20, fix["L"]
        palms.append(W[g.name2node["wrist.L"]][:3, :3] @ person.palm_local["L"])
    assert np.degrees(np.arccos(np.clip(palms[0] @ palms[1], -1, 1))) < 5


def test_unmeasured_hand_or_heel_fails():
    meas = _meas_supine()
    del meas["handL_contact_mm"]
    _, fail = pose_checks(meas, "bed", "supine", None)
    assert "handL_contact_le_10mm_not_measured" in fail and "handR_contact_le_10mm_not_measured" not in fail
    _, fail = pose_checks(dict(buttocks=_reg(5)), "chair", "seated", None)
    assert "heelL_floor_-5_10mm_not_measured" in fail and "handR_on_thigh_le_10mm_not_measured" in fail


def test_rail_tri_catches_what_fitted_misses():
    # The plate stands beside the pillow footprint (lat 0.27, outside the bump's raised
    # footprint) but inside the fitted-obstacle pillow window, so fitted drops it and the
    # real-triangle measure must catch it. Pillow surface triangles themselves are the
    # soft support and are excluded from rail_tris (PHY6).
    tris = np.vstack(
        [
            grid_tris(lambda x, z: 0.5 + 0.09 * np.exp(-(((x - 0.62) ** 2 + z**2) / 0.03))),
            box_tris((0.62, 0.57, 0.27), (0.012, 0.05, 0.03)),
        ]
    )
    sup = Support(tris, "bed")
    hl = np.array([1.0, 0, 0])
    lat = np.array([0.0, 0, 1])
    sup.finish_obstacles(hl, lat)
    pt = np.array([[0.62, 0.57, 0.27]])
    assert fitted_pen_mm(pt, sup.obstacles) == 0.0  # fitted obstacles drop this rail plate (pillow window)
    assert tri_pen_mm(pt, sup.rail_tris(hl, lat)) > 5.0  # real triangles catch a point inside the plate
    assert (
        tri_pen_mm(np.array([[0.62, 0.70, 0.27]]), sup.rail_tris(hl, lat)) == 0.0
    )  # above the plate, within its z length
    assert (
        tri_pen_mm(np.array([[0.72, 0.57, 0.27]]), sup.rail_tris(hl, lat)) == 0.0
    )  # beside the plate, within its z length


def _reg(gap, sink=0.0):
    return dict(
        gap_mm=gap,
        sink_mm=sink,
        gap_largest_mm=gap,
        mean_gap_mm=gap,
        gap_p90_mm=gap,
        deep_mean_gap_mm=gap,
        deep_p90_gap_mm=gap,
        verts=10,
    )


def _meas_supine():
    return dict(
        head=_reg(5),
        upper_back=_reg(5),
        shoulder_blades=_reg(5),
        buttocks=_reg(5),
        heels=_reg(5),
        heels_L=_reg(5),
        heels_R=_reg(5),
        face_tilt_deg=10.0,
        pillow=dict(present=True, thickness_mm=70.0, sink_bound_mm=25.0),
        pillow_sink_mm=12.0,
        trunk_fix=dict(applied=True),
        hands=_reg(5),
        rail_crossing_mm=0.0,
        rail_crossing_tri_mm=0.0,
        handL_contact_mm=2.0,
        handR_contact_mm=2.0,
        handL_cloth_crossing_mm=0.0,
        handR_cloth_crossing_mm=0.0,
        handL_pad_gap_mm=2.0,
        handR_pad_gap_mm=2.0,
        handL_palm_angle_deg=10.0,
        handR_palm_angle_deg=10.0,
        legs=dict(thigh_gap_mm=20.0, shin_gap_mm=20.0, knee_gap_mm=20.0, ankle_gap_mm=20.0),
        joint_limit_margin_deg=5.0,
    )


def test_pose_checks_one_hand_hovering_fails_only_that_hand():
    meas = _meas_supine()
    meas["handL_contact_mm"] = 25.0  # left palm hovers 25 mm off every surface
    acc, fail = pose_checks(meas, "bed", "supine", None)
    assert "handL_contact_le_10mm" in fail and "handR_contact_le_10mm" in acc
    meas = _meas_supine()
    meas["handR_pad_gap_mm"] = -20.0  # right palm 20 mm inside the pad
    acc, fail = pose_checks(meas, "bed", "supine", None)
    assert "handR_no_pad_sink_le_5mm" in fail and "handL_no_pad_sink_le_5mm" in acc


def test_pose_checks_foot_through_floor_fails():
    meas = dict(
        buttocks=_reg(5),
        foot_heel_mm_L=-40.0,
        foot_heel_mm_R=0.0,
        foot_ball_mm_L=2.0,
        foot_ball_mm_R=2.0,
        handL_to_thigh_mm=3.0,
        handR_to_thigh_mm=3.0,
        handL_thigh_crossing_mm=0.0,
        handR_thigh_crossing_mm=0.0,
        handL_palm_angle_deg=10.0,
        handR_palm_angle_deg=10.0,
        head_pitch_deg=0.0,
        trunk_pitch_deg=3.0,
        backrest_gap_mm=20.0,
        seat_body_crossing_mm=0.0,
        seat_cloth_crossing_mm=44.0,
        joint_limit_margin_deg=None,
    )
    acc, fail = pose_checks(meas, "chair", "seated", None)
    assert "heelL_floor_-5_10mm" in fail  # a sole 40 mm under the floor must fail, not pass on <=10
    assert "heelR_floor_-5_10mm" in acc and "ballL_floor_-5_10mm" in acc and "ballR_floor_-5_10mm" in acc
    assert "seat_body_no_crossing_le_5mm" in acc  # cloth-only seat crossing is reported separately, not a pose failure


def test_palm_inside_vertical_cloth_face_fails():
    a, b, c, d = (0.0, 0, -0.5), (0.0, 0, 0.5), (0.0, 1, 0.5), (0.0, 1, -0.5)  # vertical sheet, outward normal +x
    tris = np.array([[a, c, b], [a, d, c]], float)
    inside = cloth_crossing_mm(np.array([[-0.02, 0.5, 0.0]]), tris)
    outside = cloth_crossing_mm(np.array([[0.02, 0.5, 0.0]]), tris)
    assert inside > 5.0 and abs(inside - 20.0) < 1.0 and outside == 0.0
    meas = _meas_supine()
    meas["handL_cloth_crossing_mm"] = inside
    acc, fail = pose_checks(meas, "bed", "supine", None)
    assert "handL_no_cloth_crossing_le_5mm" in fail and "handR_no_cloth_crossing_le_5mm" in acc


def test_pillow_info_measures_thickness_and_bounds_sink():
    hl = np.array([1.0, 0, 0])
    lat = np.array([0.0, 0, 1])
    sup = Support(grid_tris(lambda x, z: 0.5 + 0.09 * np.exp(-(((x - 0.62) ** 2 + z**2) / 0.03))), "bed")
    info = sup.pillow_info(hl, lat)
    assert info is not None and info["thickness_mm"] > 40.0, info  # thickness from the actual mesh top
    assert info["sink_mm"] <= 30.0 and info["sink_mm"] <= 0.4 * info["thickness_mm"] + 1e-9
    assert info["foot_edge"] < 0.62 < info["head_end"]
    flat = Support(grid_tris(lambda x, z: 0.5), "bed")
    assert flat.pillow_info(hl, lat) is None  # a flat pad (stretcher-like) has no pillow


def test_soft_pillow_sinks_head_into_bump_without_falling_through():
    def plan_hl():
        p = body_plan()
        p["hl"] = np.array([1.0, 0, 0])
        p["lat"] = np.array([0.0, 0, 1])
        return p

    bump = Support(grid_tris(lambda x, z: 0.5 + 0.09 * np.exp(-(((x - 0.62) ** 2 + z**2) / 0.03))), "bed")
    soft = bottoms(simulate(raised(plan_hl(), 0.05), bump))["neckhead"]
    with mock.patch.object(Support, "pillow_info", lambda self, hl, lat: None):
        rigid = bottoms(simulate(raised(plan_hl(), 0.05), bump))["neckhead"]
    assert soft < rigid - 0.008  # pressed pillow: the head sits lower than on the rigid bump
    assert soft > 0.49  # ...but never through the mattress (0.50) it rests above


def test_new_supine_checks_fail_the_old_style_pose():
    meas = _meas_supine()
    acc, fail = pose_checks(meas, "bed", "supine", None)
    for nm in (
        "upper_back_mean_gap_-30_10mm",
        "upper_back_p90_gap_-30_20mm",
        "shoulder_blades_mean_gap_-30_10mm",
        "face_tilt_0_20deg_toward_feet",
        "heelsL_gap_-30_10mm",
        "heelsR_gap_-30_10mm",
        "head_gap_-10_10mm",
        "pillow_sink_le_25mm",
    ):
        assert nm in acc, (nm, fail)
    meas["upper_back"] = _reg(55.0)  # PHY3/PHY4 bed bridge: upper back 61 mm off the mattress
    meas["shoulder_blades"] = _reg(70.0)  # blades riding the rigid pillow, not the mattress
    meas["heels_L"] = _reg(36.0)
    meas["heels_R"] = _reg(5.0)
    meas["face_tilt_deg"] = -14.0  # chin up, face tipped back toward the head end
    meas["pillow"] = dict(present=True, thickness_mm=70.0, sink_bound_mm=25.0)
    meas["pillow_sink_mm"] = 70.0  # head buried through the pillow mesh
    meas["trunk_fix"] = dict(applied=False)
    acc, fail = pose_checks(meas, "bed", "supine", None)
    for nm in (
        "upper_back_mean_gap_-30_10mm",
        "upper_back_p90_gap_-30_20mm",
        "shoulder_blades_mean_gap_-30_10mm",
        "shoulder_blades_gap_-30_10mm",
        "face_tilt_0_20deg_toward_feet",
        "heelsL_gap_-30_10mm",
        "pillow_sink_le_25mm",
        "trunk_contact_fix_failed",
    ):
        assert nm in fail, (nm, acc)


def test_face_tilt_goal_and_trunk_fix_on_generated_body():
    from trunk import _rodrigues, apply_trunk_contact_fix

    person = fake_person()
    sup = Support(grid_tris(lambda x, z: 0.5), "bed")
    plan = build_plan(person, sup, "bed", "supine")
    g = person.glb
    W = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_pos"]})
    meas, _ = measure(person, sup, plan, W, W)
    assert 0.0 <= meas["face_tilt_deg"] <= 20.0, meas.get("face_tilt_deg")  # calculated goal pose
    worlds = {i: np.array(W[i], float).copy() for i in range(len(g.nodes))}
    neck = g.name2node["neck01"]
    pivot = worlds[neck][:3, 3].copy()
    R = _rodrigues(np.asarray(plan["lat"], float), np.radians(-25.0))  # tip the face back
    stack = [neck]
    sub = []
    while stack:
        nd = stack.pop()
        sub.append(nd)
        stack += list(g.children[nd])
    for nd in sub:
        worlds[nd][:3, 3] = pivot + R @ (worlds[nd][:3, 3] - pivot)
        worlds[nd][:3, :3] = R @ worlds[nd][:3, :3]
    _locals, W2, _root, rep = apply_trunk_contact_fix(person, plan, [worlds[i] for i in range(len(g.nodes))], plan["root_pos"])
    meas2, _ = measure(person, sup, plan, W2, W2)
    assert 0.0 <= meas2["face_tilt_deg"] <= 20.0, (meas2.get("face_tilt_deg"), rep)
    # The generated body floats well off this synthetic grid, so the full applied criterion
    # (upper back within 10 mm) is not reachable here; the neck/face correction is the part
    # under test, and it must engage and land the face in range.
    assert rep["face_before_deg"] < 0.0 and rep["neck_deg"] > 0.0, rep
    assert rep["upper_back_mean_after_mm"] < rep["upper_back_mean_before_mm"], rep


def test_only_a_patient_longer_than_the_exam_table_hangs_toes_past_its_end():
    def toe_past_end(length, kind):
        tris = grid_tris(lambda x, z: 0.5)
        half = float(np.abs(tris[:, :, 0]).max())
        tris[:, :, 0] *= length / (2 * half)
        sup = Support(tris, kind)
        plan = build_plan(fake_person(), sup, kind, "supine")
        g = plan["person"].glb
        W = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_pos"]})
        l0, _l1, _w0, _w1 = sup.lenlat_rect(plan["hl"], plan["lat"])
        toe = min(float(W[g.name2node[f"toe1-1.{s}"]][:3, 3] @ plan["hl"]) for s in "LR")
        return l0 - toe

    assert toe_past_end(2.4, "exam_table") <= 0.0
    assert 0.02 < toe_past_end(1.7, "exam_table") <= 0.101


def test_trapped_hands_settle_again_with_hands_freed():
    import settle as st
    from simulate import build_model

    person = fake_person()
    sup = Support(box_tris(h=(1.2, 0.05, 0.45)), "exam_table")
    normal = st.plan_with_frames(person, sup, "exam_table", "supine")
    freed = st.plan_with_frames(person, sup, "exam_table", "supine", free_hands=True)

    def hand_meets_thigh(plan):
        m = build_model(plan, sup)[0]
        a, b = m.geom("g_handL_0").id, m.geom("g_thighL_0").id
        return bool((m.geom_contype[a] & m.geom_conaffinity[b]) or (m.geom_contype[b] & m.geom_conaffinity[a]))

    assert hand_meets_thigh(normal) and not hand_meets_thigh(freed)

    saved = st.simulate, st.hips_held_up
    try:
        for held, rests, want in ((False, True, False), (True, True, True), (False, False, True)):

            def fake_sim(plan, _sup, rests=rests):
                if not plan["free_hands"] and not rests:
                    raise NotAtRest("still moving")
                return {"freed": plan["free_hands"]}

            st.simulate = fake_sim
            st.hips_held_up = lambda *_a, held=held: held
            plan, sim = st.settle_lying(person, sup, "exam_table", "supine", normal)
            assert plan["free_hands"] is want and sim["freed"] is want
            assert (plan is normal) is (not want)

        def only_first_rests(plan, _sup):
            if plan["free_hands"]:
                raise NotAtRest("still moving")
            return {"freed": False}

        st.simulate = only_first_rests
        st.hips_held_up = lambda *_a: True
        plan, sim = st.settle_lying(person, sup, "exam_table", "supine", normal)
        assert plan is normal and sim == {"freed": False}
    finally:
        st.simulate, st.hips_held_up = saved


def test_rest_limit_message_states_real_limit():
    with CHECK.assertRaisesRegex(Refusal, "0.02 seconds"):
        simulate(body_plan(), Support(box_tris(), "bed"), max_seconds=0.02)


def test_glb_parser_tiny():
    pos = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    idx = struct.pack("<3H", 0, 1, 2)
    js = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "tri", "mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
        "buffers": [{"byteLength": len(pos) + len(idx)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos)},
            {"buffer": 0, "byteOffset": len(pos), "byteLength": len(idx)},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
            {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"},
        ],
    }
    jsb = json.dumps(js).encode()
    jsb += b" " * ((4 - len(jsb) % 4) % 4)
    binb = pos + idx
    binb += b"\0" * ((4 - len(binb) % 4) % 4)
    data = (
        b"glTF"
        + struct.pack("<II", 2, 0)
        + struct.pack("<I", len(jsb))
        + b"JSON"
        + jsb
        + struct.pack("<I", len(binb))
        + b"BIN\0"
        + binb
    )
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "tiny.glb")
        with open(path, "wb") as f:
            f.write(data)
        tris = GLB(path).static_tris()
    assert tris.shape == (1, 3, 3) and np.allclose(tris[0, 1], [1, 0, 0])


def load_tests(loader, tests, pattern):
    found = [f for name, f in globals().items() if name.startswith("test_") and callable(f)]
    return unittest.TestSuite(unittest.FunctionTestCase(f) for f in found)


if __name__ == "__main__":
    unittest.main()
