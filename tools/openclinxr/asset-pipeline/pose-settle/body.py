"""Body segments, joint limits and the person read from a GLB."""

import numpy as np
from glb import GLB, q_to_mat, mat_to_q, qmul, qinv, rot_between
from geometry import NECK_FLEX_GOAL_DEG, unit


def seg_defs():
    d = [
        ("pelvis", "root", "spine03", None, "box", 0.160, "free", 0),
        ("spine", "spine03", "spine01", "pelvis", "box", 0.170, "3hinge", 0),
        ("chest", "spine01", "neck01", "spine", "box", 0.170, "3hinge", 0),
        ("neckhead", "neck01", None, "chest", "neckhead", 0.078, "3hinge", 0),
    ]
    for s, sgn in (("L", 1), ("R", -1)):
        d += [
            (f"upperarm{s}", f"shoulder01.{s}", f"lowerarm01.{s}", "chest", "capsule", 0.028, "3hinge", sgn),
            (f"forearm{s}", f"lowerarm01.{s}", f"wrist.{s}", f"upperarm{s}", "capsule", 0.016, "hinge", sgn),
            (f"hand{s}", f"wrist.{s}", None, f"forearm{s}", "box", 0.006, "3hinge", sgn),
            (f"thigh{s}", f"pelvis.{s}", f"lowerleg01.{s}", "pelvis", "capsule", 0.100, "3hinge", sgn),
            (f"shin{s}", f"lowerleg01.{s}", f"foot.{s}", f"thigh{s}", "capsule", 0.0465, "hinge", sgn),
            (f"foot{s}", f"foot.{s}", None, f"shin{s}", "box", 0.0145, "3hinge", sgn),
        ]
    return d


JOINTS = {  # flex/abd deg ranges, twist deg, stiffness Nm/rad, ref/pos modes
    "spine": dict(flex=(-25, 40), abd=(-20, 20), twist=15, k=6, ref="along", pos="front", abdmode="side", key="lumbar"),
    "chest": dict(
        flex=(-25, 35), abd=(-25, 25), twist=20, k=5, ref="along", pos="front", abdmode="side", key="thoracic"
    ),
    "neckhead": dict(
        flex=(-45, 50), abd=(-45, 45), twist=50, k=5, ref="along", pos="front", abdmode="side", key="neck"
    ),
    "upperarmL": dict(
        flex=(-60, 170), abd=(-30, 150), twist=90, k=28, ref="neg", pos="front", abdmode="out", key="shoulder"
    ),
    "upperarmR": dict(
        flex=(-60, 170), abd=(-30, 150), twist=90, k=28, ref="neg", pos="front", abdmode="out", key="shoulder"
    ),
    "forearmL": dict(flex=(0, 145), k=14, pos="front", key="elbow"),
    "forearmR": dict(flex=(0, 145), k=14, pos="front", key="elbow"),
    "handL": dict(flex=(-70, 70), abd=(-25, 25), twist=45, k=8, ref="along", pos="front", abdmode="side", key="wrist"),
    "handR": dict(flex=(-70, 70), abd=(-25, 25), twist=45, k=8, ref="along", pos="front", abdmode="side", key="wrist"),
    "thighL": dict(flex=(-30, 120), abd=(-20, 45), twist=45, k=40, ref="neg", pos="front", abdmode="out", key="hip"),
    "thighR": dict(flex=(-30, 120), abd=(-20, 45), twist=45, k=40, ref="neg", pos="front", abdmode="out", key="hip"),
    "shinL": dict(flex=(-5, 135), k=12, pos="back", key="knee"),
    "shinR": dict(flex=(-5, 135), k=12, pos="back", key="knee"),
    "footL": dict(flex=(-35, 50), abd=(-25, 25), twist=20, k=12, ref="foot", pos="parent", abdmode="side", key="ankle"),
    "footR": dict(flex=(-35, 50), abd=(-25, 25), twist=20, k=12, ref="foot", pos="parent", abdmode="side", key="ankle"),
}


class Person:
    def __init__(self, path):
        self.glb = GLB(path)
        g = self.glb
        (pos, idx, jw, w, nrm), mname = g.body_prim()
        self.mesh_name = mname
        self.pos_rest = pos
        self.idx = idx
        self.joints = jw
        self.weights = w
        self.normals_rest = nrm
        self.dom = jw[np.arange(len(jw)), np.argmax(w, axis=1)]
        defs = seg_defs()
        self.defs = defs
        prox2seg = {d[1]: k for k, d in enumerate(defs)}
        seg_of_node = {}

        def seg_for(node):
            if node in seg_of_node:
                return seg_of_node[node]
            nm = g.nodes[node].get("name")
            v = prox2seg.get(nm, seg_for(g.parent[node]) if g.parent[node] >= 0 else -1)
            seg_of_node[node] = v
            return v

        self.seg_of_joint = {j: seg_for(g.joint_nodes[j]) for j in range(len(g.joint_nodes))}
        self.seg_id = np.array([self.seg_of_joint[j] for j in self.dom])
        head_node = g.name2node.get("head")
        cp, cj, cw, cs, sp, sj, sw, sn, ss, ci = [], [], [], [], [], [], [], [], [], []
        for nm2, (pos2, idx2, jw2, w2, nr2) in g.export_meshes():
            if jw2 is None or nm2 == self.mesh_name:
                continue
            dom2 = jw2[np.arange(len(jw2)), np.argmax(w2, axis=1)]
            sg2 = np.array([self.seg_of_joint.get(int(j), -1) for j in dom2])
            ci.append(idx2.reshape(-1, 3) + sum(len(x) for x in cp))
            cp.append(pos2)
            cj.append(jw2)
            cw.append(w2)
            cs.append(sg2)
            if "footwear" in nm2 or "shoe" in nm2:
                sp.append(pos2)
                sj.append(jw2)
                sw.append(w2)
                sn.append(nr2)
                ss.append(sg2)
        self.cloth_idx = np.vstack(ci) if ci else None
        self.cloth_pos = np.vstack(cp) if cp else None
        self.cloth_joints = np.concatenate(cj) if cj else None
        self.cloth_weights = np.concatenate(cw) if cw else None
        self.cloth_seg = np.concatenate(cs) if cs else None
        self.shoe_pos = np.vstack(sp) if sp else None
        self.shoe_joints = np.concatenate(sj) if sj else None
        self.shoe_weights = np.concatenate(sw) if sw else None
        self.shoe_normals = np.vstack(sn) if sn and all(x is not None for x in sn) else None
        self.shoe_seg = np.concatenate(ss) if ss else None
        self.palm_local = {}
        self.palm_off = 0.015
        self.foot_toe_dir = None
        self.ankle_h_sole = 0.07
        _ah = []
        for s in "LR":
            wn, fn2, tn = (
                g.name2node.get(f"wrist.{s}"),
                g.name2node.get(f"finger3-1.{s}"),
                g.name2node.get(f"finger1-1.{s}"),
            )
            if wn is not None and fn2 is not None:
                wp, fp = g.world_rest[wn][:3, 3], g.world_rest[fn2][:3, 3]
                Fv = unit(fp - wp)
                # Palm normal: plane spanned by fingers (wrist->finger3) and wrist->little finger;
                # sign from the thumb tip, which sits on the palm side of that plane. (The old
                # cross(fingers, thumb-base) sign test dotted ~0 and flipped some hands palm-up.)
                pn5 = g.name2node.get(f"finger5-1.{s}")
                tn3 = g.name2node.get(f"finger1-3.{s}")
                if pn5 is not None:
                    Nv = unit(np.cross(Fv, unit(g.world_rest[pn5][:3, 3] - wp)))
                elif tn is not None:
                    Nv = unit(np.cross(Fv, unit(g.world_rest[tn][:3, 3] - wp)))
                else:
                    Nv = np.array([0.0, 0, -1])
                if tn3 is not None and float((g.world_rest[tn3][:3, 3] - wp) @ Nv) < 0:
                    Nv = -Nv
                self.palm_local[s] = g.world_rest[wn][:3, :3].T @ Nv
                hm = (
                    (self.seg_id == [d[0] for d in defs].index(f"hand{s}"))
                    & (self.normals_rest is not None)
                    & (self.normals_rest @ Nv > 0.3)
                )
                if hm.any():
                    self.palm_off = float(max(self.palm_off, np.percentile((self.pos_rest[hm] - wp) @ Nv, 90)))
            an, tn2 = g.name2node.get(f"foot.{s}"), g.name2node.get(f"toe1-1.{s}")
            if an is not None and tn2 is not None:
                ap, tp = g.world_rest[an][:3, 3], g.world_rest[tn2][:3, 3]
                td = unit(tp - ap)
                fi = [d[0] for d in defs].index(f"foot{s}")
                use_shoe = self.shoe_pos is not None and self.shoe_normals is not None and (self.shoe_seg == fi).any()
                if use_shoe:
                    m2 = (self.shoe_seg == fi) & (self.shoe_normals[:, 1] < -0.5)
                    sole = self.shoe_pos[m2]
                else:
                    m2 = (self.seg_id == fi) & (self.normals_rest[:, 1] < -0.5)
                    sole = self.pos_rest[m2]
                if len(sole):
                    _ah.append(float(ap[1] - sole[:, 1].min()))
                    heel, ball = sole[np.argmin(sole[:, 2])], sole[np.argmax(sole[:, 2])]
                    pitch = float(np.arctan2(ball[1] - heel[1], max(ball[2] - heel[2], 1e-6)))
                    cp_, sp_ = np.cos(pitch), np.sin(pitch)
                    td = unit(np.array([td[0], td[1] * cp_ - td[2] * sp_, td[1] * sp_ + td[2] * cp_]))
                self.foot_toe_dir = td if self.foot_toe_dir is None else unit(self.foot_toe_dir + td)
        if self.foot_toe_dir is None:
            self.foot_toe_dir = np.array([0.0, -0.45, 1.0])
        if _ah:
            self.ankle_h_sole = float(np.mean(_ah))

        def in_subtree(node, anc):
            while node >= 0 and node != anc:
                node = g.parent[node]
            return node == anc

        neck_node = g.name2node["neck01"]
        self.is_head = np.array([in_subtree(g.joint_nodes[j], head_node) for j in self.dom])
        self.is_neck = np.array(
            [in_subtree(g.joint_nodes[j], neck_node) and not h for j, h in zip(self.dom, self.is_head)]
        )
        vol = abs(g.body_volume()) * 1060.0
        if 35 <= vol <= 130:
            self.weight = float(np.clip(vol, 40, 120))
            self.weight_source = "skin volume x 1060 kg/m3"
        elif 12 <= vol < 35:
            # CH4 (chosen bound 12 kg): a child-size skin volume. Measured on the
            # CH2/CH3 proof bodies the volume mass tracks the case weight within
            # ~4% (19.9 vs 19 kg at 6, 33.6 vs 32 kg at 10, 48.3 vs 48 kg at 10),
            # but the adult 35 kg plausibility floor sent every lighter child to
            # the 70 kg adult fallback. The adult range above is unchanged.
            self.weight = float(vol)
            self.weight_source = "skin volume x 1060 kg/m3 (child-size volume)"
        else:
            self.weight = 70.0
            self.weight_source = "fallback 70 kg (skin volume implausible)"
        self.front_local = {}
        self.side_local = {}
        self.up_local = {}
        for ni in g.joint_nodes:
            R = g.world_rest[ni][:3, :3]
            self.front_local[ni] = R.T @ np.array([0.0, 0, 1])
            self.side_local[ni] = R.T @ np.array([1.0, 0, 0])
            self.up_local[ni] = R.T @ np.array([0.0, 1, 0])

    def target_locals(self, posture, arm=None, seat=None):
        g = self.glb
        q = {i: g.rest_q[i].copy() for i in range(len(g.nodes))}

        def align(bone, target_dir, end):
            W, info = g.fk_quats_pos(q)
            bn = g.name2node[bone]
            en = g.name2node[end]
            cur = unit(info[en][1] - info[bn][1])
            Rd = rot_between(cur, unit(target_dir))
            neww = mat_to_q(Rd @ q_to_mat(info[bn][0]))
            par = g.parent[bn]
            pw = info[par][0] if par >= 0 else np.array([0.0, 0, 0, 1])
            q[bn] = qmul(qinv(pw), neww)

        def align_hand(s, Fd, Nd):
            bn = g.name2node.get(f"wrist.{s}")
            en = g.name2node.get(f"finger3-1.{s}")
            if bn is None or en is None or s not in self.palm_local:
                return
            W, info = g.fk_quats_pos(q)
            Rw = q_to_mat(info[bn][0])
            curF = unit(info[en][1] - info[bn][1])
            curN = Rw @ self.palm_local[s]
            Nd = unit(np.asarray(Nd, float))
            Fd = unit(np.asarray(Fd, float) - Nd * (np.asarray(Fd, float) @ Nd))
            Ld = unit(np.cross(Nd, Fd))
            curN = unit(curN - curF * (curN @ curF))
            curL = unit(np.cross(curN, curF))
            curF = unit(np.cross(curL, curN))
            R = np.column_stack([Fd, Ld, Nd]) @ np.column_stack([curF, curL, curN]).T
            neww = mat_to_q(R @ Rw)
            par = g.parent[bn]
            pw = info[par][0] if par >= 0 else np.array([0.0, 0, 0, 1])
            q[bn] = qmul(qinv(pw), neww)

        def curl_fingers(s):
            wn = g.name2node.get(f"wrist.{s}")
            if wn is None or s not in self.palm_local:
                return
            for fi in range(1, 6):
                for jj, ang in enumerate((8.0, 6.0, 5.0) if fi > 1 else (6.0, 4.0, 5.0), start=1):
                    bn = g.name2node.get(f"finger{fi}-{jj}.{s}")
                    if bn is None:
                        continue
                    W, info = g.fk_quats_pos(q)
                    bp = info[bn][1]
                    nxt = g.name2node.get(f"finger{fi}-{jj + 1}.{s}")
                    ep = info[nxt][1] if nxt is not None else bp + (bp - info[g.parent[bn]][1])
                    dv = unit(ep - bp)
                    Ncur = q_to_mat(info[wn][0]) @ self.palm_local[s]
                    ax = np.cross(dv, Ncur)
                    if np.linalg.norm(ax) < 1e-6:
                        continue
                    ax = unit(ax)
                    a = np.radians(ang)
                    K = np.array([[0.0, -ax[2], ax[1]], [ax[2], 0, -ax[0]], [-ax[1], ax[0], 0]])
                    R = np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * (K @ K)
                    neww = mat_to_q(R @ q_to_mat(info[bn][0]))
                    q[bn] = qmul(qinv(info[g.parent[bn]][0]), neww)

        d = np.radians
        arm = arm or {}
        seat = seat or {}
        if posture == "supine":
            # Calculated neutral supine goal (PHY6 route b): rotate the neck bone about the
            # person's side axis by the goal flexion. Rotating the face from the rest front
            # (+z) toward -y (down the front of the neck, chin to chest) is exactly a supine
            # face tilt from straight up toward the feet, whatever tilt the skeleton's rest
            # neck axis happens to carry.
            _nf = d(float(arm.get("neck_flex_deg", NECK_FLEX_GOAL_DEG)))
            _bn = g.name2node["neck01"]
            _W, _info = g.fk_quats_pos(q)
            _Rx = np.array(
                [[1.0, 0, 0], [0, np.cos(_nf), -np.sin(_nf)], [0, np.sin(_nf), np.cos(_nf)]]
            )
            _neww = mat_to_q(_Rx @ q_to_mat(_info[_bn][0]))
            _par = g.parent[_bn]
            _pw = _info[_par][0] if _par >= 0 else np.array([0.0, 0, 0, 1])
            q[_bn] = qmul(qinv(_pw), _neww)
        if posture == "seated":
            _pp = float(seat.get("pelvis_pitch_deg", 0.0))
            if _pp:
                # CH4 hanging seats only (the seated solver passes this only
                # when hanging): a posterior pelvis pitch about the rest side
                # axis brings the buttock back-strip down to the seat plane
                # (negative = back-strip down, forward hip crease). The spine
                # aligns below then re-uprights the trunk in the rest frame.
                _bn = g.name2node["root"]
                _W, _info = g.fk_quats_pos(q)
                _a = d(_pp)
                _Rx = np.array(
                    [[1.0, 0, 0], [0, np.cos(_a), -np.sin(_a)], [0, np.sin(_a), np.cos(_a)]]
                )
                _neww = mat_to_q(_Rx @ q_to_mat(_info[_bn][0]))
                _par = g.parent[_bn]
                _pw = _info[_par][0] if _par >= 0 else np.array([0.0, 0, 0, 1])
                q[_bn] = qmul(qinv(_pw), _neww)
            lean = float(seat.get("spine_lean", 3.0))
            ext = float(seat.get("neck_ext", 6.0))
            align("spine03", np.array([0.0, np.cos(d(lean)), -np.sin(d(lean))]), "spine01")
            align("spine01", np.array([0.0, np.cos(d(lean)), -np.sin(d(lean))]), "neck01")
            align("neck01", np.array([0.0, np.cos(d(ext)), -np.sin(d(ext))]), "head")
        for s, sgn in (("L", 1), ("R", -1)):
            if posture == "supine":
                # Relaxed lying legs: thighs slightly apart, shins near-straight, toes turned out ~18deg.
                leg_out = float(arm.get("leg_out", 0.24))
                align(f"pelvis.{s}", np.array([sgn * leg_out, -0.99, 0.0]), f"lowerleg01.{s}")
                align(f"lowerleg01.{s}", np.array([sgn * float(arm.get("shin_out", 0.06)), -1.0, 0.01]), f"foot.{s}")
                toe_out = np.radians(float(arm.get("toe_out_deg", 18.0)))
                # Relaxed supine feet plantarflex (toes toward the feet) and turn out; the
                # posterior heel then meets the mattress (PHY6). The trunk correction pitches
                # the ankle further only until each heel meets the support.
                pf = np.radians(float(arm.get("foot_plantarflex_deg", 45.0)))
                align(
                    f"foot.{s}",
                    np.array([sgn * np.sin(toe_out) * np.cos(pf), -np.sin(pf), np.cos(toe_out) * np.cos(pf)]),
                    f"toe1-1.{s}",
                )
                out = float(arm.get("out", 0.20))
                _ud = arm.get("upper_dir")
                align(
                    f"shoulder01.{s}",
                    np.array(_ud[s], float) if isinstance(_ud, dict) else np.array([sgn * out, -0.97, -0.20]),
                    f"lowerarm01.{s}",
                )
                if arm.get("belly"):
                    _fd = arm.get("fore_dir")
                    fdir = (
                        np.array(_fd[s], float)
                        if isinstance(_fd, dict)
                        else np.array([-sgn * 0.65, -0.30, float(arm.get("fore_front", 0.70))])
                    )
                    align(f"lowerarm01.{s}", fdir, f"wrist.{s}")
                else:
                    fdir = np.array([-sgn * float(arm.get("fore_in", 0.03)), -0.98, -0.02])
                    align(f"lowerarm01.{s}", fdir, f"wrist.{s}")
                if arm.get("belly"):
                    align_hand(s, fdir, np.array([0.0, 0, -1]))
                else:
                    align_hand(
                        s,
                        np.array([-sgn * float(arm.get("fore_in", 0.03)), -0.91, -0.42]),
                        np.array([0.0, 0.42, -0.91]),
                    )
                curl_fingers(s)
            else:
                down = float(seat.get("thigh_down_deg", -4.0))
                sb = float(seat.get("shin_back_deg", 0.0))
                shin_b = np.radians(sb)
                align(f"pelvis.{s}", np.array([sgn * 0.17, -np.sin(d(down)), np.cos(d(down))]), f"lowerleg01.{s}")
                align(f"lowerleg01.{s}", np.array([0.0, -np.cos(shin_b), -np.sin(shin_b)]), f"foot.{s}")
                uf = float(seat.get("upper_fwd_deg", 10.0))
                fd = float(seat.get("fore_down_deg", 10.0))
                align(
                    f"shoulder01.{s}",
                    np.array([sgn * np.sin(d(8)), -np.cos(d(uf)) * np.cos(d(8)), np.sin(d(uf)) * np.cos(d(8))]),
                    f"lowerarm01.{s}",
                )
                align(f"lowerarm01.{s}", np.array([-sgn * np.sin(d(10)), -np.sin(d(fd)), np.cos(d(fd))]), f"wrist.{s}")
                _th = np.array([-sgn * 0.10, -np.sin(d(down)), np.cos(d(down))])
                align_hand(s, _th, np.cross(np.array([1.0, 0, 0]), _th))
                curl_fingers(s)
                align(f"foot.{s}", np.asarray(seat.get("toe_dir", np.array([0.0, -0.45, 1.0])), float), f"toe1-1.{s}")
        return q
