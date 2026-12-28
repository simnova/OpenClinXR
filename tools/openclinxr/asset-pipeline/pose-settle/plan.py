"""Seated solve and the starting pose for the settle."""

import numpy as np
from glb import q_to_mat, mat_to_q
from body import JOINTS
from geometry import (
    BED_SPINE_STIFFNESS_FACTOR,
    EXAM_TOE_OVERHANG_M,
    SHOULDER_PILLOW_CLEARANCE_M,
    UP,
    check_width,
    mindist_pts,
    tri_pen_mm,
    unit,
)
from supports import SUPPORTS


def signed_angle(ref, dvec, axis):
    return float(np.arctan2(np.cross(ref, dvec) @ axis, ref @ dvec))


def widen(lo, hi):
    lo, hi = max(lo, -170.0), min(hi, 170.0)
    return [float(-2.0 if lo > -1.0 else lo), float(2.0 if hi < 1.0 else hi)]


def cloth_top_pen_mm(H, S, hl, lat):
    """Deepest hand vertex below the cloth top surface in interior (hl,lat) grid cells, mm. Edge cells excluded."""
    if len(H) == 0 or len(S) == 0:
        return 0.0
    cell = 0.01
    sh, sl = S @ hl, S @ lat
    o1, o2 = float(sh.min() - cell), float(sl.min() - cell)
    n1 = int(np.ceil((sh.max() - o1) / cell)) + 1
    n2 = int(np.ceil((sl.max() - o2) / cell)) + 1
    top = np.full(n1 * n2, -1e18)
    np.maximum.at(top, (np.floor((sh - o1) / cell).astype(int) * n2 + np.floor((sl - o2) / cell).astype(int)), S[:, 1])
    T = top.reshape(n1, n2)
    interior = np.zeros_like(T, bool)
    if n1 > 2 and n2 > 2:
        interior[1:-1, 1:-1] = (
            (T[1:-1, 1:-1] > -1e17)
            & (T[:-2, 1:-1] > -1e17)
            & (T[2:, 1:-1] > -1e17)
            & (T[1:-1, :-2] > -1e17)
            & (T[1:-1, 2:] > -1e17)
        )
    hi1 = np.floor(((H @ hl) - o1) / cell).astype(int)
    hi2 = np.floor(((H @ lat) - o2) / cell).astype(int)
    valid = (hi1 >= 0) & (hi1 < n1) & (hi2 >= 0) & (hi2 < n2)
    if not valid.any():
        return 0.0
    ii = np.where(valid)[0]
    ii = ii[interior[hi1[ii], hi2[ii]]]
    return float(max(0.0, (T[hi1[ii], hi2[ii]] - H[ii, 1]).max() * 1000)) if len(ii) else 0.0


def hand_thigh_cross_mm(person, bv, cv, hl, lat):
    """Deepest hand vertex below the cloth-over-thigh top surface (10mm hl/lat grid), mm."""
    names = {d[0]: k for k, d in enumerate(person.defs)}
    thi = [names["thighL"], names["thighR"]]
    hand_i = [names["handL"], names["handR"]]
    S = (
        cv[np.isin(person.cloth_seg, thi)]
        if (cv is not None and np.isin(person.cloth_seg, thi).any())
        else bv[np.isin(person.seg_id, thi)]
    )
    H = bv[np.isin(person.seg_id, hand_i)]
    if len(S) == 0 or len(H) == 0:
        return 0.0
    cell = 0.01
    sh, sl = S @ hl, S @ lat
    o1, o2 = float(sh.min() - cell), float(sl.min() - cell)
    n1 = int(np.ceil((sh.max() - o1) / cell)) + 1
    n2 = int(np.ceil((sl.max() - o2) / cell)) + 1
    top = np.full(n1 * n2, -1e18)
    np.maximum.at(top, (np.floor((sh - o1) / cell).astype(int) * n2 + np.floor((sl - o2) / cell).astype(int)), S[:, 1])
    hi1 = np.floor(((H @ hl) - o1) / cell).astype(int)
    hi2 = np.floor(((H @ lat) - o2) / cell).astype(int)
    valid = (hi1 >= 0) & (hi1 < n1) & (hi2 >= 0) & (hi2 < n2)
    if not valid.any():
        return 0.0
    tv = top[hi1[valid] * n2 + hi2[valid]]
    pen = tv - tv * 0 - H[valid, 1]
    pen = pen[tv > -1e17]
    return float(max(0.0, pen.max() * 1000)) if len(pen) else 0.0


def solve_seated(person, support, P, hl, lat, root_lat, press_m=0.0, toes_down_deg=None):
    """Direct geometry solve (no gravity): buttocks on seat, minimal forward slide,
    thigh from seat height, shin vertical, sole flat, trunk <=8deg back clear of
    backrest, head level, hands on thighs.

    press_m lets a person with hanging feet sink that far into the seat (flesh gives);
    toes_down_deg replaces their default 45 deg toe angle."""
    g = person.glb
    root_node = g.name2node["root"]
    seatbox, seat_y, front, face = support.seat_box(hl, lat)
    panel = support.backrest_panel(hl, lat)
    lat_lo, lat_hi = (
        (float((seatbox.reshape(-1, 3) @ lat).min()), float((seatbox.reshape(-1, 3) @ lat).max()))
        if len(seatbox)
        else (root_lat - 0.2, root_lat + 0.2)
    )
    Rpos = lambda n: g.world_rest[g.name2node[n]][:3, 3].copy()
    thigh_len = float(np.linalg.norm(Rpos("lowerleg01.L") - Rpos("pelvis.L")))
    shin_len = float(np.linalg.norm(Rpos("foot.L") - Rpos("lowerleg01.L")))
    fore_len = float(np.linalg.norm(Rpos("wrist.L") - Rpos("lowerarm01.L")))
    # CH4 hanging feet (chosen numbers): the effective lower leg is the shin
    # (knee->ankle) plus the measured ankle-to-sole height; the seat height is
    # the seat top above the floor. When the effective lower leg is shorter
    # than the seat height (clinic chairs stay 0.45 m; never shrunk), the
    # person sits back with thighs supported horizontal and feet hanging:
    # thigh_down_deg 0 (chosen), shin vertical (chosen, so the knee bend is
    # 90 deg, inside the chosen 80-100 deg check range), toes dangling down
    # (chosen toe direction below). Taller people keep the floor rule below
    # byte-identically (every hanging branch is skipped when not hanging).
    seat_height_m = float(seat_y - support.ground)
    lower_leg_len_m = float(shin_len + float(getattr(person, "ankle_h_sole", 0.07)))
    # Chosen 20 mm margin: a shortfall under this still reaches the floor
    # comfortably with the thigh angled down a few degrees (measured Sofia,
    # 15y: effective lower leg 0.446 m vs the 0.45 m seat — 9 deg of thigh-down
    # reaches; her dangling ball instead lands on the floor). Hanging is only
    # for legs too short for that (Mara 0.305, Tomas 0.323, Ines 0.371,
    # Leo 0.399 m on the same seat).
    hanging = bool(lower_leg_len_m < seat_height_m - 0.02)
    hanging_toe_dir = unit(np.array([0.0, -0.70, 0.71]))  # chosen: toes ~45 deg below horizontal (relaxed dangle; the 70 deg try put Sofia's ball below the floor)
    if toes_down_deg is not None:
        hanging_toe_dir = np.array([0.0, -np.sin(np.radians(toes_down_deg)), np.cos(np.radians(toes_down_deg))])
    pelv = person.pos_rest[person.seg_id == 0]
    root_y = float(seat_y + (Rpos("root")[1] - pelv[:, 1].min()) + 0.001) if len(pelv) else seat_y + 0.1
    back_off = -0.05
    if getattr(person, "cloth_pos", None) is not None and (np.isin(person.cloth_seg, [0, 1, 2])).any():
        back_off = float(((person.cloth_pos[np.isin(person.cloth_seg, [0, 1, 2])] - Rpos("root")) @ (P.T @ hl)).min())
    root_len = float(face - back_off + 0.002)
    lean, ext, upper_fwd, fore_down, down = 3.0, -12.0, 22.0, 48.0, 10.0
    reachable = True
    D = -9.0
    max_root_len = root_len + 0.3
    locals_try = None
    names = {d[0]: k for k, d in enumerate(person.defs)}
    thi = [names["thighL"], names["thighR"]]
    hand_i = [names["handL"], names["handR"]]
    for _it in range(6):
        if hanging:
            down = 0.0  # CH4 chosen: thigh horizontal, fully supported by the seat
        old = (root_len, root_y, down, lean, ext, upper_fwd, fore_down)
        seat = dict(
            thigh_down_deg=down,
            shin_back_deg=0.0,
            upper_fwd_deg=upper_fwd,
            fore_down_deg=fore_down,
            spine_lean=lean,
            neck_ext=ext,
            pelvis_pitch_deg=-8.0 if hanging else 0.0,  # CH4 chosen hanging pitch (measured: -8 deg brought the 6y buttock strip to 11.1/11.4 mm; -10 deg overshot into seat crossing)
            toe_dir=hanging_toe_dir
            if hanging
            else getattr(person, "foot_toe_dir", np.array([0.0, -0.45, 1.0])),
        )
        locals_try = person.target_locals("seated", seat=seat)
        qsup = dict(locals_try)
        qsup[root_node] = mat_to_q(P @ g.world_rest[root_node][:3, :3])
        root_try = hl * root_len + lat * root_lat + UP * root_y
        W, info = g.fk_quats_pos(qsup, {root_node: root_try})
        bv = g.pose_verts(person.pos_rest, person.joints, person.weights, W)
        cv = (
            g.pose_verts(person.cloth_pos, person.cloth_joints, person.cloth_weights, W)
            if getattr(person, "cloth_pos", None) is not None
            else None
        )
        pos = {
            n: info[g.name2node[n]][1]
            for n in g.name2node
            if n
            in (
                "pelvis.L",
                "upperleg01.L",
                "lowerleg01.L",
                "upperleg01.R",
                "lowerleg01.R",
                "wrist.L",
                "wrist.R",
                "head",
            )
            or n.startswith("wrist.")
        }
        pb = bv[person.seg_id == 0]
        dy = float(seat_y + 0.001 - pb[:, 1].min()) if len(pb) else 0.0
        if cv is not None and (person.cloth_seg == 0).any():
            dy = max(dy, float(seat_y - 0.004 - cv[person.cloth_seg == 0][:, 1].min()))
        if hanging:
            # Thighs rest on the seat too: seat the root on the lowest of
            # buttocks/thighs (body and cloth), so the horizontal thighs are
            # supported instead of penetrating the seat front edge.
            _tb0 = bv[np.isin(person.seg_id, thi)]
            if len(_tb0):
                dy = max(dy, float(seat_y + 0.001 - _tb0[:, 1].min()))
            if cv is not None and np.isin(person.cloth_seg, thi).any():
                dy = max(dy, float(seat_y - 0.004 - cv[np.isin(person.cloth_seg, thi)][:, 1].min()))
            dy -= press_m
        dy = float(np.clip(dy, -0.06, 0.06))
        root_y += dy
        hip_y = float(pos.get("pelvis.L", np.array([0.0, root_y, 0]))[1] + dy)
        drop = hip_y - (support.ground + float(getattr(person, "ankle_h_sole", 0.07)) + shin_len)
        sinp = float(np.clip(drop / max(thigh_len, 1e-9) * 1.0143, -0.18, 0.669))
        down = float(np.degrees(np.arcsin(sinp)))
        reachable_down = bool(drop <= thigh_len * 0.669 / 1.0143 + 0.005)
        if hanging:
            down = 0.0
            reachable_down = True
        tb = bv[np.isin(person.seg_id, thi)]
        band = (
            (tb @ hl >= front - 0.04)
            & (tb @ hl <= front + 0.002)
            & (tb @ lat >= lat_lo)
            & (tb @ lat <= lat_hi)
            & (tb[:, 1] < seat_y + 0.03)
        )
        D = float(seat_y - tb[band, 1].min()) if band.any() else -9.0
        low = pb[pb[:, 1] < pb[:, 1].min() + 0.02] if len(pb) else pb
        centre_hl = float(np.mean(low @ hl)) if len(low) else root_len
        max_root_len = float(front - (centre_hl - root_len))
        if D > 0.003:
            dz = (D - 0.003) / float(np.tan(np.radians(max(down, 1.0)))) if down > 1.0 else 0.05
            root_len = float(min(root_len + dz, max_root_len))
        if cv is not None:
            cpts = []
            for s in "LR":
                a2, b2 = pos[f"upperleg01.{s}"], pos[f"lowerleg01.{s}"]
                ax2 = unit(b2 - a2)
                cp2 = cv[person.cloth_seg == names[f"thigh{s}"]]
                if len(cp2):
                    rel2 = cp2 - a2
                    rad2 = np.linalg.norm(rel2 - np.outer(rel2 @ ax2, ax2), axis=1)
                    cpts.append(cp2[rad2 <= 0.12])
            if cpts:
                C2 = np.vstack(cpts)
                near2 = C2[(C2[:, 1] < seat_y + 0.02) & (C2 @ hl < front + 0.05) & (C2 @ hl > face - 0.1)]
                pen_c = tri_pen_mm(near2, seatbox)
                if pen_c > 3.0:
                    root_len = float(min(max_root_len, root_len + (pen_c - 3.0) / 1000 + 0.002))
        backs = [bv[np.isin(person.seg_id, [0, 1, 2])]] + (
            [cv[np.isin(person.cloth_seg, [0, 1, 2])]] if cv is not None else []
        )
        B = np.vstack(backs)
        bm = (B[:, 1] >= panel[3]) & (B[:, 1] <= panel[4]) & (B @ lat >= panel[1]) & (B @ lat <= panel[2])
        gap = float(np.min(B[bm] @ hl) - face) if bm.any() else 9.0
        gap_after = gap + (root_len - old[0])
        if gap_after < 0.002:
            need = 0.002 - gap_after
            red = float(min(lean, np.degrees(np.arcsin(np.clip(need / 0.45, 0, 1)))))
            lean -= red
            gap_after += float(np.sin(np.radians(red)) * 0.45)
            if gap_after < 0.002:
                root_len = float(min(max_root_len, root_len + (0.002 - gap_after)))
        elif gap_after > 0.02 and lean < 5.0:
            lean += float(min(5.0 - lean, np.degrees(np.arctan((gap_after - 0.002) / 0.45))))
        lean = float(np.clip(lean, 0.0, 8.0))
        hn = g.name2node.get("head")
        hf = q_to_mat(info[hn][0]) @ person.front_local[hn] if hn is not None else np.array([0.0, 0, 1])
        pitch = float(np.degrees(np.arcsin(np.clip(-hf[1], -1, 1))))
        ext = float(np.clip(ext + pitch * 0.9, -35.0, 15.0))
        hv = bv[np.isin(person.seg_id, hand_i)]
        cvt = (
            cv[np.isin(person.cloth_seg, thi)]
            if cv is not None and np.isin(person.cloth_seg, thi).any()
            else bv[np.isin(person.seg_id, thi)]
        )
        dhand = mindist_pts(hv, cvt)
        pen = hand_thigh_cross_mm(person, bv, cv, hl, lat)
        if pen > 2.0:
            fore_down = float(np.clip(fore_down - np.degrees(pen / 1000 / max(fore_len, 0.05)), 5.0, 85.0))
        elif dhand is not None and dhand > 4.0:
            fore_down = float(
                np.clip(fore_down + np.degrees((min(dhand, 80.0) - 2.0) / 1000 / max(fore_len, 0.05)), 5.0, 85.0)
            )
        ss = []
        for s in "LR":
            if f"wrist.{s}" in pos and f"upperleg01.{s}" in pos:
                a2, b2 = pos[f"upperleg01.{s}"], pos[f"lowerleg01.{s}"]
                ss.append(float((pos[f"wrist.{s}"] - a2) @ unit(b2 - a2) / max(float(np.linalg.norm(b2 - a2)), 1e-9)))
        if ss:
            sm = float(np.mean(ss))
            if sm < 0.25:
                upper_fwd = float(np.clip(upper_fwd + 5.0, 0.0, 45.0))
            elif sm > 0.8:
                upper_fwd = float(np.clip(upper_fwd - 5.0, 0.0, 45.0))
        reachable = bool(reachable_down and not (D > 0.005 and root_len >= max_root_len - 0.002))
        if (
            max(abs(root_len - old[0]), abs(root_y - old[1])) < 0.001
            and max(
                abs(down - old[2]),
                abs(lean - old[3]),
                abs(ext - old[4]),
                abs(upper_fwd - old[5]),
                abs(fore_down - old[6]),
            )
            < 0.4
        ):
            break
    return dict(
        locals=locals_try,
        root_len=float(root_len),
        root_y=float(root_y),
        reachable=bool(reachable),
        feet_mode="hanging" if hanging else "floor",
        seat_height_m=float(seat_height_m),
        lower_leg_len_m=float(lower_leg_len_m),
    )


def build_plan(person, support, kind, posture, free_hands=False, press_m=0.0, toes_down_deg=None):
    g = person.glb
    spec_sup = SUPPORTS[kind]
    if posture == "supine":
        hl = spec_sup["head"]
        front_img = UP.copy()
        lat = unit(np.cross(hl, UP))
        P = np.column_stack([unit(np.cross(hl, front_img)), hl, front_img])
    else:
        hl = np.array([0.0, 0, 1])
        front_img = hl.copy()
        lat = unit(np.cross(hl, UP))
        P = np.column_stack([unit(np.cross(UP, front_img)), UP, front_img])
    support.finish_obstacles(hl, lat)
    l0p, l1p, w0p, w1p = support.lenlat_rect(hl, lat)

    def Rpos(n):
        return g.world_rest[g.name2node[n]][:3, 3].copy()

    arm = None
    seat = None
    hands_belly = False
    seat_reachable = True
    feet_mode = None
    seat_height_m = None
    lower_leg_len_m = None
    seated_root_len = 0.0
    seated_root_y = 0.0
    if posture == "supine":
        sh_lat = abs(float(Rpos("shoulder01.L")[0]))
        up_len = float(np.linalg.norm(Rpos("lowerarm01.L") - Rpos("shoulder01.L")))
        fo_len = float(np.linalg.norm(Rpos("wrist.L") - Rpos("lowerarm01.L")))
        ci = [d[0] for d in person.defs].index("chest")
        torso_half = (
            float(np.ptp(person.pos_rest[person.seg_id == ci][:, 0]) / 2) if (person.seg_id == ci).any() else 0.20
        )
        rail_lat = None
        wc0 = (w0p + w1p) / 2
        for ob in support.obstacles:
            if ob.get("kind") == "capsule":
                cen = (np.asarray(ob["p0"]) + np.asarray(ob["p1"])) / 2
                dv = np.asarray(ob["p1"]) - np.asarray(ob["p0"])
                if abs(float(dv @ hl)) > 0.12 and abs(float(dv @ lat)) < 0.03:
                    rail_lat = abs(float(cen @ lat) - wc0)
        rect_half = (w1p - w0p) / 2
        allow = rect_half - 0.075
        if rail_lat is not None:
            allow = min(allow, rail_lat - 0.055)
        if rect_half - torso_half < 0.085:
            arm = {"out": 0.10, "belly": True}
            hands_belly = True
        else:
            arm = {"out": float(np.clip((allow - sh_lat + fo_len * 0.03) / up_len, 0.02, 0.50 if free_hands else 0.20))}
            if free_hands:
                arm["fore_in"] = -0.10  # forearms point slightly outward, clear of the hips
        if hands_belly:
            sh_y = float(Rpos("shoulder01.L")[1])
            if getattr(person, "cloth_pos", None) is not None:
                _sp, _ss = person.cloth_pos, person.cloth_seg
            else:
                _sp, _ss = person.pos_rest, person.seg_id
            cm = (
                np.isin(_ss, [0, 1, 2])
                & (_sp[:, 1] > sh_y - 0.36)
                & (_sp[:, 1] < sh_y - 0.24)
                & (np.abs(_sp[:, 0]) < 0.11)
            )
            front_w = float(np.percentile(_sp[cm, 2], 97)) if cm.any() else 0.18
            _ud, _fd = {}, {}
            for s, sgn in (("L", 1), ("R", -1)):
                sh = Rpos(f"shoulder01.{s}")
                w_tgt = np.array(
                    [sgn * 0.055, sh_y - 0.30, front_w + float(getattr(person, "palm_off", 0.015)) + 0.002]
                )
                axis = w_tgt - sh
                d = float(np.linalg.norm(axis))
                if d > up_len + fo_len - 0.03:
                    w_tgt = sh + axis / d * (up_len + fo_len - 0.03)
                    axis = w_tgt - sh
                    d = float(np.linalg.norm(axis))
                axis = axis / max(d, 1e-9)
                a = (up_len**2 - fo_len**2 + d * d) / (2 * d)
                h = float(np.sqrt(max(up_len**2 - a * a, 0.0)))
                ref = np.array([sgn * 1.0, -0.35, -0.45])
                perp = unit(ref - axis * (ref @ axis))
                elbow_tgt = sh + axis * a + perp * h
                _ud[s] = unit(elbow_tgt - sh).tolist()
                elbow_act = sh + unit(elbow_tgt - sh) * up_len
                _fd[s] = unit(w_tgt - elbow_act).tolist()
            arm["upper_dir"] = _ud
            arm["fore_dir"] = _fd
    else:
        _sol = solve_seated(person, support, P, hl, lat, (w0p + w1p) / 2, press_m, toes_down_deg)
        seat_reachable = _sol["reachable"]
        seated_root_len = _sol["root_len"]
        seated_root_y = _sol["root_y"]
        feet_mode = _sol.get("feet_mode")
        seat_height_m = _sol.get("seat_height_m")
        lower_leg_len_m = _sol.get("lower_leg_len_m")
    locals_person = _sol["locals"] if posture == "seated" else person.target_locals(posture, arm=arm, seat=seat)
    Wp, infop = g.fk_quats_pos(locals_person)

    def Ppos(name):
        return infop[g.name2node[name]][1]

    root_p = Ppos("root")

    def off(p):
        return P @ (p - root_p)

    l0, l1, w0, w1 = support.lenlat_rect(hl, lat)
    pillow_info = support.pillow_info(hl, lat) if posture == "supine" else None
    if posture == "supine":
        pc = support.pillow(hl, lat)
        edge = support.pillow_edge(hl, lat)
        head_off = off(Ppos("head")) @ hl
        shoulder_off = (off(Ppos("shoulder01.L")) @ hl + off(Ppos("shoulder01.R")) @ hl) / 2
        toe_off = min(off(Ppos("toe1-1.L")) @ hl, off(Ppos("toe1-1.R")) @ hl)
        top_off = head_off + 0.20
        if pillow_info is not None:
            # PHY6: the pillow supports head and neck only. The shoulder joint centre sits
            # footward of the pillow foot edge, so the shoulder blades rest on the mattress
            # and the head (about a neck length headward of the shoulders) lies on the pillow.
            root_len = pillow_info["foot_edge"] - SHOULDER_PILLOW_CLEARANCE_M - shoulder_off
        elif edge is not None:
            root_len = edge - SHOULDER_PILLOW_CLEARANCE_M - shoulder_off
        elif pc is not None:
            root_len = pc - head_off
        else:
            root_len = (l0 + l1) / 2 - (top_off + toe_off) / 2
        # An exam table has no footboard: the toes of a patient longer than the table hang past
        # its end while the heels stay on the pad. Anyone who fits stays wholly on it.
        too_tall = (top_off - toe_off) >= (l1 - l0)
        toe_min = l0 - EXAM_TOE_OVERHANG_M if kind == "exam_table" and too_tall else l0 + 0.01
        for ob in support.obstacles:
            if ob.get("kind") == "capsule":
                cen = (np.asarray(ob["p0"], float) + np.asarray(ob["p1"], float)) / 2
                extL = max(float(np.asarray(ob["p0"]) @ hl), float(np.asarray(ob["p1"]) @ hl)) + float(ob["radius"])
            else:
                cen = np.asarray(ob["center"], float)
                extL = float(cen @ hl + np.sum(np.abs(hl) * np.asarray(ob["half"], float)))
            if float(cen @ hl) < l0 + 0.10:
                toe_min = max(toe_min, extL + 0.03)
        root_len = (
            float(np.clip(root_len, toe_min - toe_off, l1 - top_off))
            if (top_off - toe_off) < (l1 - min(l0, toe_min))
            else (l0 + l1) / 2 - (top_off + toe_off) / 2
        )
    else:
        root_len = (l0 + l1) / 2
    root_lat = (w0 + w1) / 2
    root_prov = hl * root_len + lat * root_lat
    root_node = g.name2node["root"]
    qsup = dict(locals_person)
    qsup[root_node] = mat_to_q(P @ g.world_rest[root_node][:3, :3])
    Wsup, infosup = g.fk_quats_pos(qsup, {root_node: root_prov})

    def Spos(name):
        return infosup[g.name2node[name]][1]

    def Squat(name):
        return infosup[g.name2node[name]][0]

    verts_sup = g.pose_verts(person.pos_rest, person.joints, person.weights, Wsup)
    defs = person.defs
    if posture == "seated":
        root_len = seated_root_len
        root_prov = hl * root_len + lat * root_lat
        Wsup, infosup = g.fk_quats_pos(qsup, {root_node: root_prov})
        verts_sup = g.pose_verts(person.pos_rest, person.joints, person.weights, Wsup)
    cloth_sup = (
        g.pose_verts(person.cloth_pos, person.cloth_joints, person.cloth_weights, Wsup)
        if (posture == "supine" and getattr(person, "cloth_pos", None) is not None)
        else None
    )
    hipw = 0.0
    mi = person.seg_id == 0
    if mi.any():
        hipw = float(np.ptp(verts_sup[mi] @ lat))
    check_width(w1 - w0, hipw)
    segs = []
    byname = {}
    for k, (name, prox, distal, parent, gkind, frac, jkind, side) in enumerate(defs):
        P0 = Spos(prox)
        if distal:
            P1raw = Spos(distal)
        elif name == "neckhead":
            P1raw = Spos("head")
        elif name.startswith("hand"):
            P1raw = P0 + unit(Spos(f"finger3-1.{name[-1]}") - P0) * 0.17
        elif name.startswith("foot"):
            P1raw = Spos(f"toe1-1.{name[-1]}")
        else:
            P1raw = P0
        seg = dict(
            name=name,
            prox=prox,
            distal=distal,
            parent=parent,
            gkind=gkind,
            frac=frac,
            jkind=jkind,
            side=side,
            origin=P0.copy(),
            P1raw=P1raw,
            mass=frac * person.weight,
            idx=k,
            shell_geoms=[],
        )
        segs.append(seg)
        byname[name] = seg
    for seg in segs:
        seg["d_dir"] = (
            unit(seg["P1raw"] - seg["origin"]) if np.linalg.norm(seg["P1raw"] - seg["origin"]) > 1e-6 else UP.copy()
        )
    for seg in segs:
        name = seg["name"]
        if name == "pelvis":
            seg["frame"] = q_to_mat(Squat("root"))
            seg["limits"] = []
            seg["stiff"] = []
            continue
        par = byname[seg["parent"]]
        p_dir = par["d_dir"]
        dvec = seg["d_dir"]
        pnode = g.name2node[par["prox"]]
        front_p = q_to_mat(Squat(par["prox"])) @ person.front_local[pnode]
        side_p = q_to_mat(Squat(par["prox"])) @ person.side_local[pnode]
        js = JOINTS[name]
        up_p = q_to_mat(Squat(par["prox"])) @ person.up_local[pnode]
        if js.get("ref") == "foot":
            ref = unit(front_p - p_dir * (front_p @ p_dir))
        elif seg["jkind"] == "hinge" or name.startswith("hand"):
            ref = p_dir if js.get("ref") != "neg" else -p_dir
        elif js.get("ref") == "neg":
            ref = -up_p
        else:
            ref = up_p
        posref = {"front": front_p, "back": -front_p, "parent": p_dir}[js.get("pos", "front")]
        crd = np.cross(ref, dvec)
        if np.linalg.norm(crd) > 0.25:  # bent joint: positive flexion axis follows ref->d rotation
            fx = side_p if (crd @ side_p) >= 0 else -side_p
        else:  # straight joint: flexion moves the segment toward the anatomical front/back
            fx = side_p if (np.cross(side_p, dvec) @ posref) > 0 else -side_p
        fx = unit(fx - dvec * (fx @ dvec)) if abs(fx @ dvec) < 0.999 else fx
        fy = unit(np.cross(dvec, fx))
        seg["frame"] = np.column_stack([fx, fy, dvec])
        tflex = np.degrees(signed_angle(ref, dvec, fx))
        lims = [widen(js["flex"][0] - tflex, js["flex"][1] - tflex)]
        stiffs = [js["k"]]
        if seg["jkind"] == "3hinge":
            outward = unit((seg["side"] * side_p) if js.get("abdmode") == "out" else side_p)
            tabd = float(np.degrees(np.arctan2(dvec @ outward, np.sqrt(max(1e-9, 1 - (dvec @ outward) ** 2)))))
            apos = unit(np.cross(dvec, outward)) if np.linalg.norm(np.cross(dvec, outward)) > 1e-6 else fy
            if (fy @ apos) >= 0:
                lims.append(widen(js["abd"][0] - tabd, js["abd"][1] - tabd))
            else:
                lims.append(widen(-(js["abd"][1] - tabd), -(js["abd"][0] - tabd)))
            lims.append([-float(js["twist"]), float(js["twist"])])
            stiffs += [js["k"] * 0.8, js["k"] * 0.5]
        if posture == "seated":  # trunk must balance upright on the seat: stiffer passive springs than supine sag
            mul = {"spine": 10, "chest": 10, "neckhead": 10}.get(name, 2 if name.startswith("thigh") else 1)
            stiffs = [k * mul for k in stiffs]
        if posture == "supine" and kind == "bed" and name in ("spine", "chest"):
            stiffs = [k * BED_SPINE_STIFFNESS_FACTOR for k in stiffs]
        if person.weight < 35:
            # CH4 (chosen): JOINTS stiffnesses are adult passive values (Nm/rad).
            # A child-size body (the <35 kg volume branch in body.py) gets them
            # scaled by weight/70 kg — joint stiffness scales with size^3, hence
            # with mass at equal density. Measured on Ines (33.6 kg): adult
            # stiffness never reaches the rest threshold within 75 s of simulated
            # time (foot/forearm micro-oscillation ~0.01-0.02 rad/s); scaled by
            # 0.48 she rests at 57.3 s. Bodies at 35 kg and above are unchanged.
            # Damping below is recomputed from the scaled stiffness, so each
            # joint keeps its designed damping ratio.
            stiffs = [k * (person.weight / 70.0) for k in stiffs]
        seg["limits"] = lims
        seg["stiff"] = stiffs
        seg["jspec"] = js
    children = {}
    for seg in segs:
        children.setdefault(seg["parent"], []).append(seg["name"])

    def desc_mass(nm):
        s = byname[nm]
        return s["mass"] + sum(desc_mass(c) for c in children.get(nm, []))

    for seg in segs:
        if not seg["stiff"]:
            seg["damp"] = []
            continue
        dm = desc_mass(seg["name"])
        L = float(np.linalg.norm(seg["P1raw"] - seg["origin"])) or 0.2
        Ifl = dm * (0.35 * L * L + 0.004)
        Itw = dm * 0.006
        Is = [Itw if i == 2 else Ifl for i in range(len(seg["stiff"]))]
        seg["damp"] = [float(2 * np.sqrt(k * I) * 1.15) for k, I in zip(seg["stiff"], Is)]
    for seg in segs:
        m = person.seg_id == seg["idx"]
        vv = verts_sup[m]
        F = seg["frame"]
        P0 = seg["origin"]
        fax = unit(q_to_mat(Squat(seg["prox"])) @ person.front_local[g.name2node[seg["prox"]]])
        seg["front_half"] = float(np.percentile(np.abs((vv - P0) @ fax), 99)) if len(vv) else 0.05
        seg["geoms"] = []

        def capsule(Pa, Pb, mask_local, trange=(0.2, 0.8)):
            L = float(np.linalg.norm(Pb - Pa))
            ax = unit(Pb - Pa)
            src = vv if mask_local is None else mask_local
            t = (src - Pa) @ ax
            fc = (src - Pa) @ fax
            sel = (t > trange[0] * L) & (t < trange[1] * L)
            if sel.sum() < 20:
                sel = (t > 0) & (t < L)
            back = sel & (fc < 0)
            use = back if back.sum() >= 20 else sel
            r = (
                float(np.percentile(np.linalg.norm((src[use] - Pa) - np.outer(t[use], ax), axis=1), 97))
                if use.any()
                else 0.03
            )
            r = float(np.clip(r, 0.012, 0.17))
            return dict(
                kind="capsule", p0l=(F.T @ (Pa - P0)).tolist(), p1l=(F.T @ (Pb - P0)).tolist(), r=r, Pa=Pa, Pb=Pb
            )

        if seg["gkind"] == "capsule":
            Pa = (
                Spos(f"upperleg01.{seg['name'][-1]}")
                if seg["name"].startswith("thigh")
                else (Spos(f"upperarm01.{seg['name'][-1]}") if seg["name"].startswith("upperarm") else P0)
            )
            if seg["name"].startswith(("thigh", "shin")):  # tapered leg: two capsules, proximal/distal radii
                Pm = (Pa + seg["P1raw"]) / 2
                g1 = capsule(Pa, Pm, None, (0.25, 0.60))
                g2 = capsule(Pm, seg["P1raw"], None, (0.45, 0.92))
                g1["mass"] = g2["mass"] = seg["mass"] / 2
                seg["geoms"] = [g1, g2]
            else:
                gg = capsule(Pa, seg["P1raw"], None)
                gg["mass"] = seg["mass"]
                seg["geoms"] = [gg]
        elif seg["gkind"] == "box" and seg["name"] in ("pelvis", "spine", "chest"):
            C = (vv - P0) @ F
            med = float(np.median(C[:, 0])) if len(C) else 0.0
            seg["geoms"] = []
            for side_m in (C[:, 0] <= med, C[:, 0] > med):
                Cs = C[side_m]
                if len(Cs) < 20:
                    continue
                lo = np.percentile(Cs, 0.7, axis=0)
                hi = np.percentile(Cs, 99.3, axis=0)
                seg["geoms"].append(
                    dict(
                        kind="ellipsoid",
                        centerl=((lo + hi) / 2).tolist(),
                        half=np.maximum((hi - lo) / 2, 0.008).tolist(),
                        mass=seg["mass"] / 2,
                    )
                )
            if not seg["geoms"]:
                lo = np.percentile(C, 0.7, axis=0)
                hi = np.percentile(C, 99.3, axis=0)
                seg["geoms"] = [
                    dict(
                        kind="ellipsoid",
                        centerl=((lo + hi) / 2).tolist(),
                        half=np.maximum((hi - lo) / 2, 0.008).tolist(),
                        mass=seg["mass"],
                    )
                ]
            if cloth_sup is not None and hands_belly and (person.cloth_seg == seg["idx"]).sum() >= 20:
                Cc = (cloth_sup[person.cloth_seg == seg["idx"]] - P0) @ F
                sfront = 1.0 if float(fax @ F[:, 1]) >= 0 else -1.0
                lo2, hi2 = float(np.percentile(C[:, 2], 0.7)), float(np.percentile(C[:, 2], 99.3))
                mid2 = (Cc[:, 2] >= lo2 + 0.25 * (hi2 - lo2)) & (Cc[:, 2] <= hi2 - 0.25 * (hi2 - lo2))
                for gg in seg["geoms"]:
                    cen = list(gg["centerl"])
                    half = list(gg["half"])
                    _wn = f"wrist.{'L' if cen[0] <= med else 'R'}"
                    _wl = (Spos(_wn) - P0) @ F
                    hm2 = (np.abs(Cc[:, 2] - _wl[2]) <= 0.07) & (np.abs(Cc[:, 0] - _wl[0]) <= 0.08)
                    if hm2.sum() < 20:
                        hm2 = mid2 & ((Cc[:, 0] <= med) if cen[0] <= med else (Cc[:, 0] > med))
                    target = (
                        float(np.percentile(sfront * Cc[hm2, 1], 97))
                        if hm2.sum() >= 20
                        else float(np.percentile(sfront * Cc[:, 1], 99))
                    )
                    delta = float(np.clip(target - (sfront * cen[1] + half[1]), -0.03, 0.09))
                    cen[1] += sfront * delta / 2
                    half[1] = max(0.008, half[1] + delta / 2)
                    seg["shell_geoms"].append(dict(kind="ellipsoid", centerl=cen, half=half, mass=0.001))
        elif seg["gkind"] == "box":
            C = (vv - P0) @ F
            lo = np.percentile(C, 0.7, axis=0)
            hi = np.percentile(C, 99.3, axis=0)
            seg["geoms"] = [
                dict(
                    kind="box",
                    centerl=((lo + hi) / 2).tolist(),
                    half=np.maximum((hi - lo) / 2, 0.008).tolist(),
                    mass=seg["mass"],
                )
            ]
        elif seg["gkind"] == "neckhead":
            Ph = Spos("head")
            dh = unit(Ph - P0)
            hv = verts_sup[person.is_head]
            top_off = float(np.percentile((hv - Ph) @ dh, 99.5)) * 0.99 if len(hv) else 0.15
            Ptop = Ph + dh * max(top_off, 0.05)
            nv = verts_sup[person.is_neck]
            g1 = capsule(P0, Ph, nv)
            Ch = Ph + dh * (max(top_off, 0.05) * 0.45)
            hvb = hv[(hv - Ch) @ dh < 0] if len(hv) else hv
            rh = float(np.clip(np.percentile(np.linalg.norm(hvb - Ch, axis=1), 97), 0.06, 0.12)) if len(hvb) else 0.09
            g2 = dict(kind="sphere", centerl=(F.T @ (Ch - P0)).tolist(), r=rh, Pa=Ch, Pb=Ch)
            L1, L2 = np.linalg.norm(Ph - P0), np.linalg.norm(Ptop - Ph)
            tot = L1 + L2
            g1["mass"] = seg["mass"] * L1 / tot
            g2["mass"] = seg["mass"] * L2 / tot
            g1["sub"] = "neck"
            g2["sub"] = "head"
            seg["geoms"] = [g1, g2]
            seg["Ptop"] = Ptop
    clear = []
    for seg in segs:
        if posture == "seated" and not (seg["name"] == "pelvis" or seg["name"].startswith(("thigh", "shin", "foot"))):
            continue
        for gg in seg["geoms"]:
            if gg["kind"] in ("capsule", "sphere"):
                for tt in (0.0, 0.5, 1.0):
                    p = gg["Pa"] * (1 - tt) + gg["Pb"] * tt
                    clear.append(p[1] - gg["r"] - support.sample(p[0], p[2]))
            else:
                cen = seg["origin"] + seg["frame"] @ np.array(gg["centerl"])
                half = np.array(gg["half"])
                for ax in range(3):
                    for sgn in (-1, 1):
                        for u in (-1.0, 0.0, 1.0):
                            for v in (-1.0, 0.0, 1.0):
                                off = np.zeros(3)
                                off[ax] = sgn * half[ax]
                                others = [i for i in range(3) if i != ax]
                                off[others[0]] = u * half[others[0]]
                                off[others[1]] = v * half[others[1]]
                                p = cen + seg["frame"] @ off
                                clear.append(p[1] - support.sample(p[0], p[2]))
    shift = 0.02 - min(clear) if clear else 0.0
    if posture == "seated":
        shift = float(seated_root_y - root_prov[1])
    root_start = root_prov + UP * shift
    for seg in segs:
        seg["origin"] = seg["origin"] + UP * shift
        seg["P1raw"] = seg["P1raw"] + UP * shift
        if "Ptop" in seg:
            seg["Ptop"] = seg["Ptop"] + UP * shift
        for gg in seg["geoms"]:
            if "Pa" in gg:
                gg["Pa"] = gg["Pa"] + UP * shift
                gg["Pb"] = gg["Pb"] + UP * shift
    plan = dict(
        segs=segs,
        byname=byname,
        root_pos=root_start,
        root_prov=root_prov,
        P=P,
        hl=hl,
        lat=lat,
        left_axis=P[:, 0].copy(),
        qsup=qsup,
        locals_person=locals_person,
        verts_prov=verts_sup,
        root_node=root_node,
        kind=kind,
        posture=posture,
        support=support,
        person=person,
        hands_belly=hands_belly,
        free_hands=bool(free_hands and not hands_belly),
        seat_reachable=seat_reachable,
        feet_mode=feet_mode,
        seat_height_m=seat_height_m,
        lower_leg_len_m=lower_leg_len_m,
        pillow_info=pillow_info,
    )
    return plan
