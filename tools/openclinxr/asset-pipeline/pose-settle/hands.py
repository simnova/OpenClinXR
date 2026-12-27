"""Hand contact correction after the settle, and writing bone poses back to the rig."""

import numpy as np
from glb import q_to_mat, mat_to_q, qmul, qinv, rot_between
from geometry import (
    CONTACT_FIX_MISS_MM,
    FOREARM_TWIST_LIMIT_DEG,
    SHOULDER_HELPS_ABOVE_DEG,
    UP,
    fitted_pen_mm,
    tri_dist,
    unit,
)
from plan import signed_angle


FINGER_CURL_DEG = {
    1: (4.0, 3.0, 3.0),
    2: (11.0, 15.0, 9.0),
    3: (15.0, 19.0, 11.0),
    4: (18.0, 24.0, 13.0),
    5: (22.0, 28.0, 15.0),
}  # thumb eased; index least curled, little most


def _rodrigues(axis, ang_rad):
    K = np.array([[0.0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + np.sin(ang_rad) * K + (1 - np.cos(ang_rad)) * (K @ K)


def apply_hand_contact_fix(person, plan, locals_q, W, root_pos):
    """Last correction after the settle: two-bone reach moves each wrist so the palm lands
    on its surface (outer clothing, body skin, or pad) palm-down with relaxed fingers.
    Fails per hand (recorded in the returned report) if the wrist would travel over 85 mm
    (the PHY6 trunk pitch legitimately carries the wrist by up to ~70 mm before this fix;
    the joint-angle limits below are what bound the anatomy) or a checked joint angle
    would leave its anatomical range."""
    g = person.glb
    worlds = {i: np.array(W[i], float).copy() for i in range(len(g.nodes))}
    names = {d[0]: k for k, d in enumerate(person.defs)}
    report = {}

    def subtree(node):
        out = [node]
        stack = [node]
        while stack:
            nd = stack.pop()
            for c in g.children[nd]:
                out.append(c)
                stack.append(c)
        return out

    def rotate_subtree(root_node, pivot, R):
        for nd in subtree(root_node):
            M = worlds[nd]
            M[:3, 3] = pivot + R @ (M[:3, 3] - pivot)
            M[:3, :3] = R @ M[:3, :3]

    def npos(name):
        return worlds[g.name2node[name]][:3, 3].copy()

    def posed_list():
        return [worlds[i] for i in range(len(g.nodes))]

    support = plan["support"]
    for s, sgn in (("L", 1), ("R", -1)):
        rep = dict(applied=False, travel_mm=None, reason=None, surface=None)
        report[s] = rep
        sh_n = g.name2node.get(f"shoulder01.{s}")
        el_n = g.name2node.get(f"lowerarm01.{s}")
        wr_n = g.name2node.get(f"wrist.{s}")
        if sh_n is None or el_n is None or wr_n is None or f"finger3-1.{s}" not in g.name2node:
            rep["reason"] = "missing arm bones"
            continue
        W0 = worlds[wr_n][:3, 3].copy()
        snap = {nd: worlds[nd].copy() for nd in subtree(sh_n)}

        def restore():
            for nd, M in snap.items():
                worlds[nd] = M.copy()

        WL = posed_list()
        bv = g.pose_verts(person.pos_rest, person.joints, person.weights, WL)
        bn0 = (
            g.pose_normals(person.normals_rest, person.joints, person.weights, g.world_rest, WL)
            if person.normals_rest is not None
            else None
        )
        _pw0 = worlds[wr_n][:3, :3] @ person.palm_local[s] if s in person.palm_local else np.array([0.0, -1, 0])
        _f0 = unit(npos(f"finger3-1.{s}") - W0)
        _tt = (bv - W0) @ _f0
        patch_mask = person.seg_id == names[f"hand{s}"]
        if bn0 is not None:
            _pm = (
                patch_mask & ((bn0 @ _pw0) > 0.1) & (_tt > 0.005) & (_tt < 0.13)
            )  # superset of measure()'s patch (wrist rotates during the fix)
            if _pm.sum() < 20:
                _pm = patch_mask & ((bn0 @ _pw0) > 0.2) & (_tt > 0.005) & (_tt < 0.10)
            if _pm.sum() >= 20:
                patch_mask = _pm
        PC = bv[patch_mask].mean(0) if patch_mask.any() else W0 + _f0 * 0.06
        thi = [names["thighL"], names["thighR"]]
        tris_h = None
        tsegs_h = None
        cv = (
            g.pose_verts(person.cloth_pos, person.cloth_joints, person.cloth_weights, WL)
            if getattr(person, "cloth_pos", None) is not None
            else None
        )
        if cv is not None and getattr(person, "cloth_idx", None) is not None and len(person.cloth_idx):
            _tsa = person.cloth_seg[person.cloth_idx[:, 0]]
            _mh = np.isin(_tsa, [0, 1, 2] + thi)
            tris_h = cv[person.cloth_idx][_mh]
            tsegs_h = _tsa[_mh]
            if len(tris_h):
                _keep = np.linalg.norm(tris_h.mean(1) - PC, axis=1) < 0.5
                if _keep.sum() >= 10:
                    tris_h = tris_h[_keep]
                    tsegs_h = tsegs_h[_keep]
        if tris_h is None or len(tris_h) == 0:
            tri_idx = person.idx.reshape(-1, 3)
            _tsa2 = person.seg_id[tri_idx[:, 0]]
            _mh2 = np.isin(_tsa2, [0, 1, 2] + thi)
            tris_h = bv[tri_idx][_mh2]
            tsegs_h = _tsa2[_mh2]
            if len(tris_h):
                _keep = np.linalg.norm(tris_h.mean(1) - PC, axis=1) < 0.5
                if _keep.sum() >= 10:
                    tris_h = tris_h[_keep]
                    tsegs_h = tsegs_h[_keep]
        if tris_h is not None and len(tris_h) and tsegs_h is not None:
            _out_h = np.array(tris_h, float).copy()
            for _sid in np.unique(tsegs_h):
                if _sid in (0, 1, 2):
                    _a = worlds[g.name2node["root"]][:3, 3]
                    _b = worlds[g.name2node["neck01"]][:3, 3]
                elif _sid == names["thighL"]:
                    _a = worlds[g.name2node["pelvis.L"]][:3, 3]
                    _b = worlds[g.name2node["lowerleg01.L"]][:3, 3]
                elif _sid == names["thighR"]:
                    _a = worlds[g.name2node["pelvis.R"]][:3, 3]
                    _b = worlds[g.name2node["lowerleg01.R"]][:3, 3]
                else:
                    continue
                _mm = np.where(tsegs_h == _sid)[0]
                _cen = tris_h[_mm].mean(1)
                _ab = _b - _a
                _tt2 = np.clip(((_cen - _a) @ _ab) / max(float(_ab @ _ab), 1e-12), 0, 1)
                _rad2 = _cen - (_a + np.outer(_tt2, _ab))
                _nn2 = np.cross(tris_h[_mm][:, 1] - tris_h[_mm][:, 0], tris_h[_mm][:, 2] - tris_h[_mm][:, 0])
                _flip2 = np.einsum("ij,ij->i", _nn2, _rad2) < 0
                _idx2 = _mm[_flip2]
                _out_h[_idx2] = tris_h[_idx2][:, [0, 2, 1]]
            tris_h = _out_h
        cands = []
        if tris_h is not None and len(tris_h):
            _d, _q, _n = tri_dist(np.array([PC]), tris_h)
            _out = _n[0] if float(_n[0] @ (PC - _q[0])) >= 0 else -_n[0]
            cands.append((float(_d[0]), "cloth", _q[0], unit(_out)))
        _sy = support.surface_y(np.array([[PC[0], 0.0, PC[2]]]))[0]
        if np.isfinite(_sy):
            cands.append((abs(float(PC[1] - _sy)), "pad", np.array([PC[0], _sy, PC[2]]), UP.copy()))
        if not cands:
            rep["reason"] = "no surface found"
            continue
        cands.sort(key=lambda c: c[0])
        _dist0, surf_kind, surf_pt, outward = cands[0]
        rep["surface"] = surf_kind
        patch_verts = bv[patch_mask]

        def patch_signed_before(kind, outv):
            if kind == "pad":
                _sy3 = support.surface_y(patch_verts)
                _fin3 = np.isfinite(_sy3)
                return (float((patch_verts[_fin3, 1] - _sy3[_fin3]).min()) if _fin3.any() else 0.0), None
            _d3, _q3, _n3 = tri_dist(patch_verts, tris_h)
            _sg3 = np.einsum("ij,ij->i", patch_verts - _q3, _n3)  # tris_h is outward-oriented above
            return float(_sg3.min()), float(np.mean(_sg3 < -0.005))

        patch_sd, frac_behind_cloth = patch_signed_before(surf_kind, outward)
        cloth_patch_sd = patch_sd if surf_kind == "cloth" else None
        use_pad = False
        if surf_kind == "cloth" and (
            (frac_behind_cloth is not None and frac_behind_cloth > 0.2) or float(outward @ UP) < 0.5
        ):
            # Hand is already past/under the cloth (e.g. fingers under a gown tube edge), or the
            # nearest cloth faces sideways (tube wall): not its resting surface; use the pad instead.
            _pad = [c for c in cands if c[1] == "pad"]
            if _pad:
                _dist0, surf_kind, surf_pt, outward = _pad[0]
                rep["surface"] = "pad"
                patch_sd, frac_behind_cloth = patch_signed_before(surf_kind, outward)
                use_pad = True
        Wt = W0 - outward * (patch_sd - 0.001)  # shift the wrist by the palm patch's deepest surface error
        lateral_dir = None
        lateral_amt = 0.0
        if use_pad and cloth_patch_sd is not None and cloth_patch_sd < 0:
            _ra = worlds[g.name2node["root"]][:3, 3]
            _rb = worlds[g.name2node["neck01"]][:3, 3]
            _ab = _rb - _ra
            _rp = _ra + _ab * float(np.clip(float((PC - _ra) @ _ab) / max(float(_ab @ _ab), 1e-12), 0, 1))
            _rad = PC - _rp
            _rad[1] = 0.0
            _rad = unit(_rad)
            _shift = min(0.05, -cloth_patch_sd)
            wrist_target_base = Wt.copy()
            while (
                _shift > 0
                and fitted_pen_mm(patch_verts + (wrist_target_base + _rad * _shift - W0), support.obstacles) > 0.002
            ):
                _shift -= 0.01  # sideways out of the tube, but not into a rail
            Wt = wrist_target_base + _rad * max(_shift, 0.0)
            lateral_dir = _rad
            lateral_amt = float(max(_shift, 0.0))

        def palm_signed_dist():
            WL2 = posed_list()
            bv2 = g.pose_verts(person.pos_rest, person.joints, person.weights, WL2)
            pv = bv2[patch_mask]
            if len(pv) == 0:
                return None
            if surf_kind == "pad":
                sy2 = support.surface_y(pv)
                fin = np.isfinite(sy2)
                return float((pv[fin, 1] - sy2[fin]).min()) if fin.any() else None
            _d2, _q2, _n2 = tri_dist(pv, tris_h)
            sgn2 = np.einsum("ij,ij->i", pv - _q2, _n2)  # tris_h outward-oriented
            return float(sgn2.min())

        def joint_angles():
            S = npos(f"shoulder01.{s}")
            E = npos(f"lowerarm01.{s}")
            Wc = npos(f"wrist.{s}")
            neck_n = g.name2node.get("neck01")
            Rn = worlds[neck_n][:3, :3]
            front_p = Rn @ person.front_local[neck_n]
            side_p = Rn @ person.side_local[neck_n]
            up_p = Rn @ person.up_local[neck_n]
            dvec = unit(E - S)
            ref = -up_p
            crd = np.cross(ref, dvec)
            fx = (
                (side_p if float(crd @ side_p) >= 0 else -side_p)
                if np.linalg.norm(crd) > 0.25
                else (side_p if float(np.cross(side_p, dvec) @ front_p) > 0 else -side_p)
            )
            fx = unit(fx - dvec * float(fx @ dvec)) if abs(float(fx @ dvec)) < 0.999 else fx
            sh_flex = float(np.degrees(signed_angle(ref, dvec, fx)))
            outward_s = unit(side_p * sgn)
            sh_abd = float(
                np.degrees(np.arctan2(float(dvec @ outward_s), np.sqrt(max(1e-9, 1 - float(dvec @ outward_s) ** 2))))
            )
            el_flex = float(180 - np.degrees(np.arccos(np.clip(float(unit(S - E) @ unit(Wc - E)), -1, 1))))
            Re = worlds[el_n][:3, :3]
            side_e = Re @ person.side_local[el_n]
            front_e = Re @ person.front_local[el_n]
            refw = unit(Wc - E)
            dvw = unit(npos(f"finger3-1.{s}") - Wc)
            side_o = unit(side_e - refw * float(side_e @ refw))  # side axis orthogonal to the forearm line
            crdw = np.cross(refw, dvw)
            fxw = (
                (side_o if float(crdw @ side_o) >= 0 else -side_o)
                if np.linalg.norm(crdw) > 0.25
                else (side_o if float(np.cross(side_o, dvw) @ front_e) > 0 else -side_o)
            )
            fxw = unit(fxw - dvw * float(fxw @ dvw)) if abs(float(fxw @ dvw)) < 0.999 else fxw
            wr_flex = float(np.degrees(signed_angle(refw, dvw, fxw)))
            wr_abd = float(
                np.degrees(np.arctan2(float(dvw @ side_o), np.sqrt(max(1e-9, 1 - float(dvw @ side_o) ** 2))))
            )
            return dict(
                shoulder_flex_deg=sh_flex,
                shoulder_abd_deg=sh_abd,
                elbow_flex_deg=el_flex,
                wrist_flex_deg=wr_flex,
                wrist_abd_deg=wr_abd,
            )

        def share_forearm_twist():
            """Turn of the hand about the forearm line, from the bind pose. A real forearm carries this
            turn along its length, so the lower forearm bone takes half and the wrist skin does not pinch."""
            mid_n = g.name2node.get(f"lowerarm02.{s}")
            rel_now = worlds[el_n][:3, :3].T @ worlds[wr_n][:3, :3]
            rel_rest = g.world_rest[el_n][:3, :3].T @ g.world_rest[wr_n][:3, :3]
            line = unit(g.world_rest[el_n][:3, :3].T @ (g.world_rest[wr_n][:3, 3] - g.world_rest[el_n][:3, 3]))
            dq = mat_to_q(rel_now @ rel_rest.T)
            twist = float((np.degrees(2 * np.arctan2(dq[:3] @ line, dq[3])) + 180) % 360 - 180)
            if mid_n is not None:
                mid_rest = g.world_rest[el_n][:3, :3].T @ g.world_rest[mid_n][:3, :3]
                _newR = worlds[el_n][:3, :3] @ _rodrigues(line, np.radians(twist / 2)) @ mid_rest
                # CH4: rotate the whole subtree about the mid joint, not just its
                # rotation. Setting the rotation alone left wrist/finger translations
                # where the untwisted chain put them, so posed_from_bone_worlds (FK)
                # swung the fingertips millimetres from the pose this fix judged
                # (Leo's right little fingertip: judged -0.6 mm, measured -6.7 mm).
                _delta = _newR @ worlds[mid_n][:3, :3].T
                rotate_subtree(mid_n, worlds[mid_n][:3, 3].copy(), _delta)
            return twist

        ok = False
        fail_reason = None
        shoulder_turn_deg = 0.0
        for attempt in range(14):  # 8 attempts could oscillate short of the surface after a trunk pitch
            restore()
            S = npos(f"shoulder01.{s}")
            E = npos(f"lowerarm01.{s}")
            Wc = npos(f"wrist.{s}")
            Lu = float(np.linalg.norm(E - S))
            Lf = float(np.linalg.norm(Wc - E))
            tgt = np.array(Wt, float)
            axis = tgt - S
            d = float(np.linalg.norm(axis))
            if d > Lu + Lf - 0.002:
                tgt = S + axis / d * (Lu + Lf - 0.002)
                axis = tgt - S
                d = float(np.linalg.norm(axis))
            if d < abs(Lu - Lf) + 0.002:
                tgt = S + axis / max(d, 1e-9) * (abs(Lu - Lf) + 0.002)
                axis = tgt - S
                d = float(np.linalg.norm(axis))
            axis = unit(axis)
            a = (Lu * Lu - Lf * Lf + d * d) / (2 * d)
            h = float(np.sqrt(max(Lu * Lu - a * a, 0.0)))
            pole = (E - S) - axis * float((E - S) @ axis)
            if np.linalg.norm(pole) < 1e-4:
                _ref = np.array([0.0, 0, 1]) if abs(axis[2]) < 0.9 else np.array([1.0, 0, 0])
                pole = _ref - axis * float(_ref @ axis)
            pole = unit(pole)
            Et = S + axis * a + pole * h
            rotate_subtree(sh_n, S, rot_between(unit(E - S), unit(Et - S)))
            E1 = npos(f"lowerarm01.{s}")
            W1 = npos(f"wrist.{s}")
            rotate_subtree(el_n, E1, rot_between(unit(W1 - E1), unit(tgt - E1)))
            if shoulder_turn_deg:  # whole arm about the shoulder-to-wrist line: the wrist stays on target
                rotate_subtree(sh_n, S, _rodrigues(unit(tgt - S), np.radians(shoulder_turn_deg)))
            if s in person.palm_local:
                Rw = worlds[wr_n][:3, :3].copy()
                Wp = worlds[wr_n][:3, 3].copy()
                a_n = unit(person.palm_local[s])
                rest_w = g.world_rest[wr_n][:3, :3]
                a_f = unit(
                    rest_w.T @ unit(g.world_rest[g.name2node[f"finger3-1.{s}"]][:3, 3] - g.world_rest[wr_n][:3, 3])
                )
                a_f = unit(a_f - a_n * float(a_f @ a_n))
                a_l = unit(np.cross(a_n, a_f))
                Nt = -outward
                f_cur = unit(Wp - E1)
                Ft = f_cur - Nt * float(f_cur @ Nt)  # fingers continue the forearm line (neutral wrist)
                if np.linalg.norm(Ft) < 1e-4:
                    f_cur = unit(npos(f"finger3-1.{s}") - Wp)
                    Ft = f_cur - Nt * float(f_cur @ Nt)
                Ft = unit(Ft)
                _Re2 = worlds[el_n][:3, :3]
                _side_e2 = _Re2 @ person.side_local[el_n]
                _front_e2 = _Re2 @ person.front_local[el_n]
                _refw2 = unit(Wp - E1)
                _side_o2 = unit(_side_e2 - _refw2 * float(_side_e2 @ _refw2))
                _best = None
                for _phi in (
                    0.0,
                    -15.0,
                    -30.0,
                    -45.0,
                    15.0,
                    30.0,
                    45.0,
                ):  # rotate fingers in the surface plane to respect wrist limits
                    _Ft = unit(_rodrigues(Nt, np.radians(_phi)) @ Ft)
                    _crd2 = np.cross(_refw2, _Ft)
                    _fx2 = (
                        (_side_o2 if float(_crd2 @ _side_o2) >= 0 else -_side_o2)
                        if np.linalg.norm(_crd2) > 0.25
                        else (_side_o2 if float(np.cross(_side_o2, _Ft) @ _front_e2) > 0 else -_side_o2)
                    )
                    _fx2 = unit(_fx2 - _Ft * float(_fx2 @ _Ft)) if abs(float(_fx2 @ _Ft)) < 0.999 else _fx2
                    _flex2 = float(np.degrees(signed_angle(_refw2, _Ft, _fx2)))
                    _abd2 = float(
                        np.degrees(
                            np.arctan2(float(_Ft @ _side_o2), np.sqrt(max(1e-9, 1 - float(_Ft @ _side_o2) ** 2)))
                        )
                    )
                    _pen2 = max(0.0, abs(_abd2) - 25.0) + 0.5 * max(0.0, abs(_flex2) - 70.0) + 0.01 * abs(_phi)
                    if _best is None or _pen2 < _best[0]:
                        _best = (_pen2, _Ft)
                Ft = _best[1]
                Ft = unit(Ft)
                Lt = unit(np.cross(Nt, Ft))
                Rt = np.column_stack([Ft, Lt, Nt]) @ np.column_stack([a_f, a_l, a_n]).T
                rotate_subtree(wr_n, Wp, Rt @ Rw.T)
            Rw2 = worlds[wr_n][:3, :3].copy()
            Wp2 = worlds[wr_n][:3, 3].copy()
            palm_world = Rw2 @ person.palm_local[s] if s in person.palm_local else -outward
            for fi in range(1, 6):
                chain = [g.name2node.get(f"finger{fi}-{jj}.{s}") for jj in (1, 2, 3)]
                chain = [c for c in chain if c is not None]
                if not chain:
                    continue
                par_node, par_R, par_P = wr_n, Rw2, Wp2
                for nd in chain:
                    _Rrel = g.world_rest[par_node][:3, :3].T @ g.world_rest[nd][:3, :3]
                    _prel = g.world_rest[par_node][:3, :3].T @ (g.world_rest[nd][:3, 3] - g.world_rest[par_node][:3, 3])
                    worlds[nd][:3, :3] = par_R @ _Rrel
                    worlds[nd][:3, 3] = par_P + par_R @ _prel
                    par_node, par_R, par_P = nd, worlds[nd][:3, :3].copy(), worlds[nd][:3, 3].copy()
                for jj, nd in enumerate(chain):
                    par2 = chain[jj - 1] if jj > 0 else wr_n
                    child = chain[jj + 1] if jj + 1 < len(chain) else None
                    dv = (
                        unit(worlds[child][:3, 3] - worlds[nd][:3, 3])
                        if child is not None
                        else unit(worlds[nd][:3, 3] - worlds[par2][:3, 3])
                    )
                    ax = np.cross(dv, palm_world)
                    if np.linalg.norm(ax) < 1e-6:
                        continue
                    rotate_subtree(
                        nd, worlds[nd][:3, 3].copy(), _rodrigues(unit(ax), np.radians(FINGER_CURL_DEG[fi][jj]))
                    )
            if lateral_dir is not None and lateral_amt > 0.005 and support.obstacles:
                _bvr = g.pose_verts(person.pos_rest, person.joints, person.weights, posed_list())
                _arm_mask = np.isin(person.seg_id, [names[f"upperarm{s}"], names[f"forearm{s}"], names[f"hand{s}"]])
                if fitted_pen_mm(_bvr[_arm_mask], support.obstacles) > 0.002:
                    lateral_amt = max(0.0, lateral_amt - 0.01)
                    Wt = Wt - lateral_dir * 0.01
                    continue  # forearm would cross the rail: back the sideways shift off
            twist_deg = share_forearm_twist()
            if abs(twist_deg) > SHOULDER_HELPS_ABOVE_DEG and shoulder_turn_deg == 0.0:
                # A straight arm turns its palm down with the shoulder as well as the forearm.
                shoulder_turn_deg = float(np.sign(twist_deg) * (abs(twist_deg) - SHOULDER_HELPS_ABOVE_DEG + 10.0))
                rep["shoulder_turn_deg"] = round(shoulder_turn_deg, 1)
                continue
            rep["forearm_twist_deg"] = round(twist_deg, 1)
            ang = joint_angles()
            rep["joint_angles_deg"] = {k: round(v, 1) for k, v in ang.items()}
            if not (
                -62 <= ang["shoulder_flex_deg"] <= 172
                and -32 <= ang["shoulder_abd_deg"] <= 152
                and -7 <= ang["elbow_flex_deg"] <= 147
                and -72 <= ang["wrist_flex_deg"] <= 72
                and -27 <= ang["wrist_abd_deg"] <= 27
            ):
                fail_reason = "joint_limit"
                break
            if abs(twist_deg) > FOREARM_TWIST_LIMIT_DEG:
                fail_reason = "forearm_twist_limit"
                break
            sd = palm_signed_dist()
            if sd is None:
                fail_reason = "palm_distance_not_measured"
                break
            rep["palm_distance_mm"] = round(sd * 1000, 1)
            if abs(sd - 0.001) <= 0.004:
                ok = True
                break
            Wt = tgt - outward * float(np.clip(sd - 0.001, -0.03, 0.03))
            if attempt == 13:
                ok = abs(sd - 0.001) * 1000 <= CONTACT_FIX_MISS_MM
        travel = float(np.linalg.norm(worlds[wr_n][:3, 3] - W0)) * 1000
        rep["travel_mm"] = round(travel, 1)
        if fail_reason is not None or not ok or travel > 85.0:
            restore()
            rep["reason"] = fail_reason or ("travel_over_85mm" if travel > 85.0 else "unreachable")
            continue
        rep["applied"] = True
        rep["finger_spread_deg"] = (
            round(
                float(
                    np.degrees(
                        np.arccos(
                            np.clip(
                                float(
                                    unit(npos(f"finger2-3.{s}") - npos(f"finger2-1.{s}"))
                                    @ unit(npos(f"finger5-3.{s}") - npos(f"finger5-1.{s}"))
                                ),
                                -1,
                                1,
                            )
                        )
                    )
                ),
                1,
            )
            if f"finger5-3.{s}" in g.name2node and f"finger2-3.{s}" in g.name2node
            else None
        )
    bone_R = {i: worlds[i][:3, :3] for i in worlds}
    locals2, W2, _ = posed_from_bone_worlds(person, plan, bone_R, root_pos)
    return locals2, W2, report


def bone_worlds_from_frames(person, plan, frames):
    out = {person.glb.name2node[s["prox"]]: frames[s["name"]] @ s["Cmat"].T for s in plan["segs"]}
    if "_target_R" not in plan:
        _, _info = person.glb.fk_quats_pos(plan["qsup"], {plan["root_node"]: plan["root_prov"]})
        plan["_target_R"] = {i: q_to_mat(v[0]) for i, v in _info.items()}
    prox_nodes = {person.glb.name2node[s["prox"]] for s in plan["segs"]}
    for s in plan["segs"]:
        if not s["name"].startswith("hand"):
            continue
        wn = person.glb.name2node[s["prox"]]
        stack = list(person.glb.children[wn])
        while stack:
            nd = stack.pop()
            if nd in person.glb.joint_nodes and nd not in prox_nodes:
                out[nd] = out[wn] @ (plan["_target_R"][wn].T @ plan["_target_R"][nd])
            stack += person.glb.children[nd]
    return out


def posed_from_bone_worlds(person, plan, bone_world_R, root_pos_sup):
    g = person.glb
    locals_q = {}
    world_q = {}
    des_q = {n: mat_to_q(R) for n, R in bone_world_R.items()}

    def rec(node, parent_wq):
        wq = des_q[node] if node in des_q else qmul(parent_wq, g.rest_q[node])
        world_q[node] = wq
        locals_q[node] = qmul(qinv(parent_wq), wq)
        for c in g.children[node]:
            rec(c, wq)

    for r in g.roots:
        rec(r, np.array([0.0, 0, 0, 1]))
    W = g.fk_mats(locals_q, {plan["root_node"]: np.asarray(root_pos_sup, float)})
    return locals_q, W, world_q
