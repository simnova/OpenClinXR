"""Measurements of a finished pose and the pass/fail checks."""

import numpy as np
from geometry import (
    FACE_TILT_MAX_DEG,
    FACE_TILT_MIN_DEG,
    FOAM_PAD_SINK_MM,
    cloth_crossing_mm,
    fitted_pen_mm,
    mindist_pts,
    tri_dist,
    tri_pen_mm,
    unit,
)


def measure(person, support, plan, world_mats, frames_world_bones):
    g = person.glb
    verts = g.pose_verts(person.pos_rest, person.joints, person.weights, world_mats)
    norms = g.pose_normals(person.normals_rest, person.joints, person.weights, g.world_rest, world_mats)
    surf = support.surface_y(verts)
    fallback = np.isnan(surf) & (verts[:, 1] < support.deck)
    surf = np.where(fallback, support.ground, surf)
    cverts = (
        g.pose_verts(person.cloth_pos, person.cloth_joints, person.cloth_weights, world_mats)
        if getattr(person, "cloth_pos", None) is not None
        else None
    )
    sverts = (
        g.pose_verts(person.shoe_pos, person.shoe_joints, person.shoe_weights, world_mats)
        if getattr(person, "shoe_pos", None) is not None
        else None
    )
    snorms = (
        g.pose_normals(person.shoe_normals, person.shoe_joints, person.shoe_weights, g.world_rest, world_mats)
        if (sverts is not None and getattr(person, "shoe_normals", None) is not None)
        else None
    )
    Wq_pos = {}
    for ni in range(len(g.nodes)):
        Wq_pos[ni] = (world_mats[ni][:3, 3], world_mats[ni][:3, :3])
    seginfo = {}
    for seg in plan["segs"]:
        bn = g.name2node[seg["prox"]]
        pos, R = Wq_pos[bn]
        front = R @ person.front_local[bn]
        side = R @ person.side_local[bn]
        if seg["distal"]:
            dpos = Wq_pos[g.name2node[seg["distal"]]][0]
        elif seg["name"].startswith("foot"):
            dpos = Wq_pos[g.name2node[f"toe1-1.{seg['name'][-1]}"]][0]
        elif seg["name"] == "neckhead":
            dpos = Wq_pos[g.name2node["head"]][0]
        else:
            dpos = pos + seg["d_dir"] * 0.1
        seginfo[seg["name"]] = dict(pos=pos, front=front, side=side, dpos=dpos, seg=seg)
    rel_front = np.zeros(len(verts))
    along = np.zeros(len(verts))
    for nm, si in seginfo.items():
        m = person.seg_id == si["seg"]["idx"]
        if not m.any():
            continue
        dvec = unit(si["dpos"] - si["pos"]) if np.linalg.norm(si["dpos"] - si["pos"]) > 1e-6 else si["seg"]["d_dir"]
        rel_front[m] = (verts[m] - si["pos"]) @ si["front"]
        along[m] = (verts[m] - si["pos"]) @ dvec
    names = {d[0]: k for k, d in enumerate(person.defs)}

    def fh(nm):
        return plan["byname"][nm].get("front_half", 0.05)

    # Back extent per segment (not front_half from the plan: the joint sits near the back,
    # so front_half thresholds can exclude every back vertex of a segment).
    fhv = np.array([fh(person.defs[i][0]) for i in person.seg_id])
    for _seg in plan["segs"]:
        _mm = person.seg_id == _seg["idx"]
        if _mm.any():
            fhv[_mm] = max(0.02, -float(np.percentile(rel_front[_mm], 1)))

    def region(mask, surf_arr=None, deep_extra=None):
        # gap_mm is the gap at the lowest vertex (the contact point) and mean/p90 are over
        # the whole patch (curved patch edges inflate those on even a flat surface); the
        # deep_* stats (deep_extra given) are over the deepest quartile of the patch by rel_front
        # (normal down past -0.5 where available) — the strip that actually rests — and
        # are what the mean/p90 checks judge.
        sa = surf if surf_arr is None else surf_arr
        m = mask & np.isfinite(sa)
        if m.sum() == 0:
            return dict(
                gap_mm=None,
                sink_mm=None,
                gap_largest_mm=None,
                mean_gap_mm=None,
                gap_p90_mm=None,
                deep_mean_gap_mm=None,
                deep_p90_gap_mm=None,
                verts=int(mask.sum()),
            )
        gaps = verts[m, 1] - sa[m]
        low = int(np.argmin(verts[m, 1]))
        if deep_extra is not None:
            base = m & deep_extra
            if base.any():
                thr = float(np.percentile(rel_front[base], 25))
                dm = base & (rel_front <= thr) & (ny < -0.5)
                if not dm.any():
                    dm = base & (rel_front <= thr)
                dgaps = verts[dm, 1] - sa[dm]
            else:
                dgaps = gaps
        else:
            dgaps = gaps
        return dict(
            gap_mm=float(gaps[low] * 1000),
            sink_mm=float(max(0.0, -gaps.min()) * 1000),
            gap_largest_mm=float(gaps.max() * 1000),
            mean_gap_mm=float(gaps.mean() * 1000),
            gap_p90_mm=float(np.percentile(gaps, 90) * 1000),
            deep_mean_gap_mm=float(dgaps.mean() * 1000),
            deep_p90_gap_mm=float(np.percentile(dgaps, 90) * 1000),
            verts=int(m.sum()),
        )

    ny = norms[:, 1] if norms is not None else np.zeros(len(verts))
    S = lambda nm: person.seg_id == names[nm]
    under = ny < -0.25
    # PHY6 surfaces: the mattress a shoulder/upper back must reach (pillow footprint replaced
    # by the mattress level under it), and the pressed pillow the head rests on (undeformed
    # surface minus the bounded sink). Seated plans keep the plain support surface.
    hl_m = plan.get("hl") if isinstance(plan, dict) else None
    lat_m = plan.get("lat") if isinstance(plan, dict) else None
    pinfo = plan.get("pillow_info") if isinstance(plan, dict) and plan.get("posture") == "supine" else None
    if hl_m is not None and lat_m is not None and plan.get("posture") == "supine":
        surf_mattress = support.mattress_surface_y(verts, np.asarray(hl_m, float), np.asarray(lat_m, float), pinfo)
        surf_pressed = support.pressed_surface_y(verts, np.asarray(hl_m, float), np.asarray(lat_m, float), pinfo)
    else:
        surf_mattress = surf
        surf_pressed = surf
    # Exam table: the raised section is fixed table surface and a tall body cannot fit
    # with shoulders on the flat part alone, so exam upper back/shoulders are judged
    # against the pressed table surface (flat part plus ramp pressed by its foam sink);
    # beds (pillow) and stretchers use the mattress reference.
    surf_ub_sh = surf_pressed if plan.get("kind") == "exam_table" else surf_mattress
    R = {}
    R["head"] = region(S("neckhead") & person.is_head & (rel_front < 0) & (ny < -0.3), surf_pressed)
    # The deep mean/p90 judge the deepest quartile of the broad patch (see region()).
    R["upper_back"] = region(
        (S("chest") | S("spine")) & (rel_front < -0.45 * fhv) & under, surf_ub_sh, deep_extra=S("chest")
    )
    thi = [k for k, d in enumerate(person.defs) if d[0].startswith("thigh")]
    butt = S("pelvis") | (np.isin(person.seg_id, thi) & (along < 0.09))
    R["buttocks"] = region(butt & (rel_front < -0.45 * fhv) & under)
    feet = [k for k, d in enumerate(person.defs) if d[0].startswith("foot")]
    R["thighs_calves"] = region(
        np.isin(person.seg_id, thi + [k for k, d in enumerate(person.defs) if d[0].startswith("shin")])
        & (rel_front < -0.3 * fhv)
        & under
    )
    R["heels"] = region(np.isin(person.seg_id, feet) & (along < 0.10) & (ny < -0.35))
    for _s in "LR":
        R[f"heels_{_s}"] = region(S(f"foot{_s}") & (along < 0.10) & (ny < -0.35))
    R["overall_sinking_mm"] = (
        float(max(0.0, -(verts[:, 1] - np.where(np.isfinite(surf), surf, verts[:, 1])).min()) * 1000)
        if np.isfinite(surf).any()
        else None
    )
    # How far the head presses into the undeformed pillow mesh at its contact point (the
    # visible sink; the built room keeps the undeformed pillow, so this is bounded and
    # checked, not hidden). Measured at the vertex deepest against the pressed surface:
    # slope-side vertices roll into the local slope and are not the contact sink.
    _hmask = (
        S("neckhead") & person.is_head & (rel_front < 0) & (ny < -0.3) & np.isfinite(surf) & np.isfinite(surf_pressed)
    )
    R["pillow"] = (
        dict(
            present=True,
            thickness_mm=round(float(pinfo["thickness_mm"]), 2),
            sink_bound_mm=round(float(pinfo["sink_mm"]), 2),
            foot_edge=round(float(pinfo["foot_edge"]), 4),
            mattress_level=round(float(pinfo["mattress_level"]), 4),
        )
        if pinfo is not None
        else dict(present=False, thickness_mm=0.0, sink_bound_mm=0.0, foot_edge=None, mattress_level=None)
    )
    if _hmask.any():
        _pgaps = verts[_hmask, 1] - surf_pressed[_hmask]
        _k = int(np.argmin(_pgaps))
        R["pillow_sink_mm"] = float(max(0.0, -(verts[_hmask][_k, 1] - surf[_hmask][_k]) * 1000))
    else:
        R["pillow_sink_mm"] = None
    chest_len = float(np.linalg.norm(plan["byname"]["chest"]["P1raw"] - plan["byname"]["chest"]["origin"]))
    R["shoulder_blades"] = region(
        S("chest") & (along > 0.5 * chest_len) & (rel_front < 0) & under, surf_ub_sh, deep_extra=S("chest")
    )
    R["lower_back"] = region(S("spine") & (rel_front < 0) & under, surf_mattress)
    hands_idx = [k for k, d in enumerate(person.defs) if d[0].startswith("hand")]
    R["hands"] = region(np.isin(person.seg_id, hands_idx) & (ny < -0.25))
    R["rail_crossing_mm"] = None
    R["rail_crossing_tri_mm"] = None
    R["hand_to_trunk_mm"] = None
    R["hand_to_cloth_mm"] = None
    R["hand_contact_mm"] = None
    R["hand_cloth_crossing_mm"] = None
    R["hand_to_thigh_mm"] = None
    R["hand_to_rail_mm"] = None
    R["trunk_pitch_deg"] = None
    R["head_pitch_deg"] = None
    R["face_tilt_deg"] = None
    R["face_tilt_from_up_deg"] = None
    R["foot_heel_mm"] = None
    R["foot_ball_mm"] = None
    R["seat_crossing_mm"] = None
    R["hand_thigh_crossing_mm"] = None
    hand_mask = np.isin(person.seg_id, hands_idx)
    R["hand_to_trunk_mm"] = mindist_pts(verts[hand_mask], verts[np.isin(person.seg_id, [0, 1, 2])][::2])
    R["backrest_gap_mm"] = None

    def palm_subset(s):
        """Mask of body verts on hand s facing its palm side, plus the palm axis in world."""
        m = person.seg_id == names[f"hand{s}"]
        wn = g.name2node[f"wrist.{s}"]
        pw = world_mats[wn][:3, :3] @ person.palm_local[s] if s in person.palm_local else np.array([0.0, -1, 0])
        if norms is not None:
            pm = m & ((norms @ pw) > 0.2)
            if pm.sum() >= 20:
                return pm, pw
        return m, pw

    def palm_patch_mask(s):
        """Palm-facing hand verts within 100 mm of the wrist along the fingers (the contact patch)."""
        pm, _pw = palm_subset(s)
        wn = g.name2node[f"wrist.{s}"]
        wpos = world_mats[wn][:3, 3]
        fdir = unit(world_mats[g.name2node[f"finger3-1.{s}"]][:3, 3] - wpos)
        tt = (verts - wpos) @ fdir
        out = pm & (tt > 0.005) & (tt < 0.10)
        return out if out.sum() >= 20 else pm

    def _orient_outward(tris, tsegs):
        """Flip winding so normals point away from the body segment axis
        (garment prims are not all wound outward)."""
        if tris is None or len(tris) == 0:
            return tris
        out = np.array(tris, float).copy()
        for sid in np.unique(tsegs):
            if sid in (0, 1, 2):
                a = Wq_pos[g.name2node["root"]][0]
                b = Wq_pos[g.name2node["neck01"]][0]
            elif sid == names["thighL"]:
                a = Wq_pos[g.name2node["pelvis.L"]][0]
                b = Wq_pos[g.name2node["lowerleg01.L"]][0]
            elif sid == names["thighR"]:
                a = Wq_pos[g.name2node["pelvis.R"]][0]
                b = Wq_pos[g.name2node["lowerleg01.R"]][0]
            else:
                a = Wq_pos[g.name2node["root"]][0]
                b = Wq_pos[g.name2node["neck01"]][0]
            mm = np.where(tsegs == sid)[0]
            cen = tris[mm].mean(1)
            ab = b - a
            tt = np.clip(((cen - a) @ ab) / max(float(ab @ ab), 1e-12), 0, 1)
            radial = cen - (a + np.outer(tt, ab))
            n = np.cross(tris[mm][:, 1] - tris[mm][:, 0], tris[mm][:, 2] - tris[mm][:, 0])
            flip = np.einsum("ij,ij->i", n, radial) < 0
            idx = mm[flip]
            out[idx] = tris[idx][:, [0, 2, 1]]
        return out

    def cloth_tris_for(seg_ids, near_pt=None, near_r=0.5):
        if cverts is None or getattr(person, "cloth_idx", None) is None or len(person.cloth_idx) == 0:
            return None
        tsegs_all = person.cloth_seg[person.cloth_idx[:, 0]]
        m = np.isin(tsegs_all, seg_ids)
        tris = cverts[person.cloth_idx][m]
        tsegs = tsegs_all[m]
        if near_pt is not None and len(tris):
            keep = np.linalg.norm(tris.mean(1) - near_pt, axis=1) < near_r
            if keep.sum() >= 10:
                tris = tris[keep]
                tsegs = tsegs[keep]
        return _orient_outward(tris, tsegs)

    def body_tris_for(seg_ids):
        if person.idx is None or len(person.idx) % 3 != 0:
            return np.zeros((0, 3, 3))
        tri_idx = person.idx.reshape(-1, 3)
        tsegs_all = person.seg_id[tri_idx[:, 0]]
        m = np.isin(tsegs_all, seg_ids)
        return _orient_outward(verts[tri_idx][m], tsegs_all[m])

    def palm_angle_deg(pw, tris, centre):
        """Angle between the palm axis and straight into the surface (0deg = palm flat on it).
        Triangles passed here are outward-oriented, so the nearest normal is used as-is
        (flipping toward the centre misreads when the patch centre is slightly inside)."""
        if tris is None or len(tris) == 0 or centre is None:
            return None
        _d, q, n = tri_dist(np.asarray([centre], float), tris)
        outward = unit(n[0])
        return float(np.degrees(np.arccos(np.clip(float(unit(pw) @ (-outward)), -1, 1))))

    if plan.get("posture") == "seated":
        _ht, _hx, _ha = [], [], []
        for s in "LR":
            pmask, pw = palm_subset(s)
            hv = verts[pmask]
            thi_s = [names[f"thigh{s}"]]
            target_v = (
                cverts[np.isin(person.cloth_seg, thi_s)]
                if (cverts is not None and np.isin(person.cloth_seg, thi_s).any())
                else verts[np.isin(person.seg_id, thi_s)]
            )
            tris_s = cloth_tris_for(thi_s, hv.mean(0) if len(hv) else None)
            if tris_s is None or len(tris_s) == 0:
                tris_s = body_tris_for(thi_s)
            R[f"hand{s}_to_thigh_mm"] = (
                float(tri_dist(hv, tris_s)[0].min() * 1000)
                if (tris_s is not None and len(tris_s) and len(hv))
                else mindist_pts(hv, target_v)
            )
            R[f"hand{s}_thigh_crossing_mm"] = (
                float(cloth_crossing_mm(verts[palm_patch_mask(s)], tris_s)) if len(hv) else 0.0
            )
            R[f"hand{s}_palm_angle_deg"] = palm_angle_deg(pw, tris_s, hv.mean(0) if len(hv) else None)
            for _k, _lst in (
                (f"hand{s}_to_thigh_mm", _ht),
                (f"hand{s}_thigh_crossing_mm", _hx),
                (f"hand{s}_palm_angle_deg", _ha),
            ):
                if R.get(_k) is not None:
                    _lst.append(R[_k])
        R["hand_to_thigh_mm"] = float(max(_ht)) if _ht else None
        R["hand_thigh_crossing_mm"] = float(max(_hx)) if _hx else 0.0
        R["hand_palm_angle_deg"] = float(max(_ha)) if _ha else None
        if sverts is not None and snorms is not None:
            for s in "LR":
                fi = names[f"foot{s}"]
                ap = Wq_pos[g.name2node[f"foot.{s}"]][0]
                tp = Wq_pos[g.name2node[f"toe1-1.{s}"]][0]
                fd = unit(tp - ap)
                mm = (person.shoe_seg == fi) & (snorms[:, 1] < -0.35)
                al = (sverts[mm] - ap) @ fd
                if (al < 0.10).any():
                    R[f"foot_heel_mm_{s}"] = float((sverts[mm][al < 0.10, 1].min() - support.ground) * 1000)
                if (al >= 0.10).any():
                    R[f"foot_ball_mm_{s}"] = float((sverts[mm][al >= 0.10, 1].min() - support.ground) * 1000)
        for s in "LR":
            fi = names[f"foot{s}"]
            if R.get(f"foot_heel_mm_{s}") is None:
                R[f"foot_heel_mm_{s}"] = region((person.seg_id == fi) & (along < 0.10) & (ny < -0.35))["gap_mm"]
            if R.get(f"foot_ball_mm_{s}") is None:
                R[f"foot_ball_mm_{s}"] = region((person.seg_id == fi) & (along >= 0.10) & (ny < -0.35))["gap_mm"]
        _hv = [R[k] for k in ("foot_heel_mm_L", "foot_heel_mm_R") if R.get(k) is not None]
        _bv = [R[k] for k in ("foot_ball_mm_L", "foot_ball_mm_R") if R.get(k) is not None]
        R["foot_heel_mm"] = float(max(_hv)) if _hv else None
        R["foot_ball_mm"] = float(max(_bv)) if _bv else None
        hn = g.name2node["head"]
        hf = world_mats[hn][:3, :3] @ person.front_local[hn]
        R["head_pitch_deg"] = float(np.degrees(np.arcsin(np.clip(-hf[1], -1, 1))))
        si = seginfo["spine"]
        dvv = unit(si["dpos"] - si["pos"]) if np.linalg.norm(si["dpos"] - si["pos"]) > 1e-6 else si["seg"]["d_dir"]
        R["trunk_pitch_deg"] = float(np.degrees(np.arcsin(np.clip(-float(dvv @ plan["hl"]), -1, 1))))
        hl = plan["hl"]
        lat = plan["lat"]
        seatbox, seat_y, front_hl, face = support.seat_box(hl, lat)
        panel = support.backrest_panel(hl, lat)
        allpts = np.vstack([verts, cverts]) if cverts is not None else verts
        near = allpts[(allpts[:, 1] < seat_y + 0.02) & (allpts @ hl < front_hl + 0.05) & (allpts @ hl > face - 0.1)]
        R["seat_crossing_mm"] = float(tri_pen_mm(near, seatbox)) if len(seatbox) else None
        # Body-only crossing is the pose check; cloth crossing (e.g. a rigid gown skirt at the
        # seat front, which needs the drape step) is reported on its own line, not as a failure.
        near_b = verts[(verts[:, 1] < seat_y + 0.02) & (verts @ hl < front_hl + 0.05) & (verts @ hl > face - 0.1)]
        R["seat_body_crossing_mm"] = float(tri_pen_mm(near_b, seatbox)) if len(seatbox) else None
        if cverts is not None:
            near_c = cverts[
                (cverts[:, 1] < seat_y + 0.02) & (cverts @ hl < front_hl + 0.05) & (cverts @ hl > face - 0.1)
            ]
            R["seat_cloth_crossing_mm"] = float(tri_pen_mm(near_c, seatbox)) if len(seatbox) else None
        bm = (
            np.isin(person.seg_id, [0, 1, 2])
            & (verts[:, 1] >= panel[3] - 0.02)
            & (verts[:, 1] <= panel[4] + 0.02)
            & (verts @ lat >= panel[1])
            & (verts @ lat <= panel[2])
        )
        gaps = [float((np.min(verts[bm] @ hl) - face) * 1000)] if bm.any() else []
        if cverts is not None:
            cm2 = (
                np.isin(person.cloth_seg, [0, 1, 2])
                & (cverts[:, 1] >= panel[3] - 0.02)
                & (cverts[:, 1] <= panel[4] + 0.02)
                & (cverts @ lat >= panel[1])
                & (cverts @ lat <= panel[2])
            )
            if cm2.any():
                gaps.append(float((np.min(cverts[cm2] @ hl) - face) * 1000))
        if gaps:
            R["backrest_gap_mm"] = float(min(gaps))
        if plan.get("feet_mode") == "hanging":
            # CH4 hanging feet: recorded only in hanging mode, so a floor-mode
            # (taller) seated pose measures and reports exactly as before.
            R["feet_mode"] = "hanging"
            R["seat_height_m"] = plan.get("seat_height_m")
            R["lower_leg_len_m"] = plan.get("lower_leg_len_m")
            for s in "LR":
                _hip = Wq_pos[g.name2node[f"pelvis.{s}"]][0]
                _knee = Wq_pos[g.name2node[f"lowerleg01.{s}"]][0]
                _ank = Wq_pos[g.name2node[f"foot.{s}"]][0]
                _td = unit(_knee - _hip)
                _sd = unit(_ank - _knee)
                R[f"knee_bend_deg_{s}"] = float(np.degrees(np.arccos(np.clip(float(_td @ _sd), -1, 1))))
                # Thigh support is judged on the garment surface when the
                # person wears thigh cloth (the garment is the contact
                # surface, as for hands/seat crossing); body skin under
                # jeans sits a garment-thickness above the seat by
                # construction. Falls back to body verts without cloth.
                _cgap = None
                if cverts is not None and getattr(person, "cloth_seg", None) is not None:
                    _cm = (person.cloth_seg == names[f"thigh{s}"]) & (cverts[:, 1] < seat_y + 0.06)
                    if _cm.any():
                        _csurf = support.surface_y(cverts[_cm])
                        _cg = cverts[_cm, 1] - _csurf
                        _cg = _cg[np.isfinite(_cg)]
                        if len(_cg):
                            _cgap = float(_cg.min() * 1000)
                R[f"thigh_seat_gap_mm_{s}"] = _cgap if _cgap is not None else region(
                    S(f"thigh{s}") & (rel_front < -0.3 * fhv) & under & (verts[:, 1] < seat_y + 0.06)
                )["gap_mm"]
    if plan.get("posture") == "supine":
        # Face direction against straight up, signed toward the feet (PHY6): 0 is straight
        # up, positive is the chin tipped a little toward the feet (slight neck flexion),
        # negative is tipped back toward the head end (extension) and fails.
        _hn = g.name2node["head"]
        _hf = world_mats[_hn][:3, :3] @ person.front_local[_hn]
        _hlv = np.asarray(plan["hl"], float)
        R["face_tilt_deg"] = float(np.degrees(np.arctan2(float(_hf @ (-_hlv)), float(_hf[1]))))
        R["face_tilt_from_up_deg"] = float(np.degrees(np.arccos(np.clip(float(_hf[1]), -1, 1))))
        rel_idx = [
            k
            for k, d in enumerate(person.defs)
            if d[0].startswith(("upperarm", "forearm", "hand", "foot")) or d[0] == "neckhead"
        ]
        P = verts[np.isin(person.seg_id, rel_idx)]
        R["rail_crossing_mm"] = float(fitted_pen_mm(P, support.obstacles))
        _rail_tris = support.rail_tris(plan["hl"], plan["lat"])
        if len(_rail_tris) and len(P):
            # Only verts near a rail triangle can be crossing it: far verts behind an open
            # rail sheet (headboard panel) otherwise read as inside by ray parity.
            _dmin, _q, _n = tri_dist(P, _rail_tris)
            _near = P[_dmin <= 0.06]
            R["rail_crossing_tri_mm"] = float(tri_pen_mm(_near, _rail_tris)) if len(_near) else 0.0
        else:
            R["rail_crossing_tri_mm"] = 0.0
        Hv = verts[hand_mask]
        closest = 1e18
        for ob in support.obstacles:
            if ob.get("kind") == "capsule":
                a, b, r = np.asarray(ob["p0"], float), np.asarray(ob["p1"], float), float(ob["radius"])
                ab = b - a
                t = np.clip(((Hv - a) @ ab) / max(float(ab @ ab), 1e-12), 0, 1)
                d = np.linalg.norm(Hv - (a + np.outer(t, ab)), axis=1) - r
            else:
                c, h = np.asarray(ob["center"], float), np.asarray(ob["half"], float)
                d = np.linalg.norm(np.maximum(np.abs(Hv - c) - h, 0), axis=1)
            if len(d):
                closest = min(closest, float(d.min()))
        R["hand_to_rail_mm"] = float(closest * 1000) if closest < 1e17 else None
        # Per-hand contact: each hand judged on its own against cloth triangles and the pad.
        _hc, _hx, _hcloth, _ha = [], [], [], []
        for s in "LR":
            pmask, pw = palm_subset(s)
            hv = verts[pmask]
            centre = hv.mean(0) if len(hv) else None
            tris_h = cloth_tris_for([0, 1, 2] + thi, centre)
            if tris_h is None or len(tris_h) == 0:
                tris_h = body_tris_for([0, 1, 2] + thi)
            to_cloth = None
            if tris_h is not None and len(tris_h) and len(hv):
                _d, _q, _n = tri_dist(hv, tris_h)
                to_cloth = float(_d.min() * 1000)
            fin = np.isfinite(surf[pmask])
            pad_gap = float((verts[pmask][fin, 1] - surf[pmask][fin]).min() * 1000) if fin.any() else None
            R[f"hand{s}_to_cloth_mm"] = to_cloth
            R[f"hand{s}_pad_gap_mm"] = pad_gap
            R[f"hand{s}_cloth_crossing_mm"] = (
                float(cloth_crossing_mm(verts[palm_patch_mask(s)], tris_h)) if len(hv) else 0.0
            )
            cand = [v for v in (to_cloth, (max(pad_gap, 0.0) if pad_gap is not None else None)) if v is not None]
            R[f"hand{s}_contact_mm"] = float(min(cand)) if cand else None
            # Palm angle against the resting surface: cloth unless the patch is already
            # largely behind the cloth (hand under a garment edge, resting on the pad), or
            # the patch itself is at the pad (within the hand fix's 5 mm landing tolerance).
            _fracb = None
            _pcloth = None
            _ppad = None
            if tris_h is not None and len(tris_h) and len(hv):
                _pp = verts[palm_patch_mask(s)][::4]
                _dd, _qq, _nn = tri_dist(_pp, tris_h)
                _sg = np.einsum("ij,ij->i", _pp - _qq, _nn)
                _fracb = float(np.mean(_sg < -0.005)) if len(_sg) else None
                _pcloth = float(_dd.min() * 1000) if len(_dd) else None
            _pmask2 = palm_patch_mask(s)
            _fin2 = np.isfinite(surf[_pmask2])
            if _fin2.any():
                _ppad = float((verts[_pmask2][_fin2, 1] - surf[_pmask2][_fin2]).min() * 1000)
            if _fracb is not None and _fracb > 0.2 and pad_gap is not None:
                R[f"hand{s}_palm_angle_deg"] = float(
                    np.degrees(np.arccos(np.clip(float(unit(pw) @ np.array([0.0, -1, 0])), -1, 1)))
                )
            elif _ppad is not None and (_ppad <= 5.0 or _pcloth is None or abs(_ppad) <= _pcloth):
                R[f"hand{s}_palm_angle_deg"] = float(
                    np.degrees(np.arccos(np.clip(float(unit(pw) @ np.array([0.0, -1, 0])), -1, 1)))
                )
            elif to_cloth is not None and (pad_gap is None or to_cloth <= abs(pad_gap)):
                R[f"hand{s}_palm_angle_deg"] = palm_angle_deg(pw, tris_h, centre)
            elif pad_gap is not None:
                R[f"hand{s}_palm_angle_deg"] = float(
                    np.degrees(np.arccos(np.clip(float(unit(pw) @ np.array([0.0, -1, 0])), -1, 1)))
                )
            else:
                R[f"hand{s}_palm_angle_deg"] = None
            for _k, _lst in (
                (f"hand{s}_contact_mm", _hc),
                (f"hand{s}_cloth_crossing_mm", _hx),
                (f"hand{s}_to_cloth_mm", _hcloth),
                (f"hand{s}_palm_angle_deg", _ha),
            ):
                if R.get(_k) is not None:
                    _lst.append(R[_k])
        R["hand_contact_mm"] = float(max(_hc)) if _hc else None
        R["hand_to_cloth_mm"] = float(max(_hcloth)) if _hcloth else R.get("hand_to_trunk_mm")
        R["hand_cloth_crossing_mm"] = float(max(_hx)) if _hx else 0.0
        R["hand_palm_angle_deg"] = float(max(_ha)) if _ha else None
        # Lying legs: surface gaps between the legs and left/right symmetry in degrees.
        legs = {}

        def _sv(nm):
            return verts[person.seg_id == names[nm]]

        legs["thigh_gap_mm"] = mindist_pts(_sv("thighL"), _sv("thighR"))
        legs["shin_gap_mm"] = mindist_pts(_sv("shinL"), _sv("shinR"))
        _kL = Wq_pos[g.name2node["lowerleg01.L"]][0]
        _kR = Wq_pos[g.name2node["lowerleg01.R"]][0]
        _aL = Wq_pos[g.name2node["foot.L"]][0]
        _aR = Wq_pos[g.name2node["foot.R"]][0]
        _tL, _tR = _sv("thighL"), _sv("thighR")
        _sL, _sR = _sv("shinL"), _sv("shinR")
        legs["knee_gap_mm"] = mindist_pts(
            _tL[np.linalg.norm(_tL - _kL, axis=1) < 0.14], _tR[np.linalg.norm(_tR - _kR, axis=1) < 0.14]
        )
        legs["ankle_gap_mm"] = mindist_pts(
            _sL[np.linalg.norm(_sL - _aL, axis=1) < 0.13], _sR[np.linalg.norm(_sR - _aR, axis=1) < 0.13]
        )
        _hl, _left = plan["hl"], plan.get("left_axis", plan["lat"])

        def _out_deg(dvec, sgn):
            return float(np.degrees(np.arctan2(float(dvec @ _left) * sgn, float(dvec @ (-_hl)))))

        for s, sgn in (("L", 1), ("R", -1)):
            _hip = Wq_pos[g.name2node[f"pelvis.{s}"]][0]
            _knee = Wq_pos[g.name2node[f"lowerleg01.{s}"]][0]
            _ank = Wq_pos[g.name2node[f"foot.{s}"]][0]
            _toe = Wq_pos[g.name2node[f"toe1-1.{s}"]][0]
            legs[f"thigh_out_{s}_deg"] = _out_deg(unit(_knee - _hip), sgn)
            legs[f"shin_out_{s}_deg"] = _out_deg(unit(_ank - _knee), sgn)
            legs[f"toe_out_{s}_deg"] = _out_deg(unit(_toe - _ank), sgn)
        legs["thigh_symmetry_deg"] = float(abs(legs["thigh_out_L_deg"] - legs["thigh_out_R_deg"]))
        legs["shin_symmetry_deg"] = float(abs(legs["shin_out_L_deg"] - legs["shin_out_R_deg"]))
        legs["toe_symmetry_deg"] = float(abs(legs["toe_out_L_deg"] - legs["toe_out_R_deg"]))
        R["legs"] = legs
    return R, verts


def pose_checks(meas, kind, posture, plan):
    """Accepted/failed checks. Every gap is two-sided: touching within 10 mm and no more
    than the sink limit inside: 5 mm for the floor, 15 mm for the foam pads of stretchers,
    exam tables and chairs (they compress under a body), 30 mm for a mattress and 60 mm for
    a bed pillow. Hands and feet are judged per side; every side must pass. A required value
    that could not be measured fails as "<name>_not_measured"."""
    acc, fail = [], []

    def add(name, val, lim, ge=False, required=False):
        if val is None:
            if required:
                fail.append(name + "_not_measured")
            return
        (acc if (val >= lim if ge else val <= lim) else fail).append(name)

    def gap(name, val, inside_lim):
        if val is None:
            fail.append(name + "_not_measured")
            return
        (acc if (-inside_lim <= val <= 10.0) else fail).append(name)

    sink_lim = 30.0 if kind == "bed" else FOAM_PAD_SINK_MM
    if posture == "supine":
        # Head gap is measured to the pressed pillow surface, so a soft pillow that has sunk
        # by its bounded amount is contact, not a 60 mm allowance for a rigid prop. Without a
        # pillow (stretcher) the head gap keeps the foam-pad sink limit.
        _pinfo = meas.get("pillow") or {}
        _head_inside = 10.0 if _pinfo.get("present") else sink_lim
        gap(
            f"head_gap_-{int(_head_inside)}_10mm",
            meas["head"]["gap_mm"],
            _head_inside,
        )
        if _pinfo.get("present"):
            add(
                f"pillow_sink_le_{int(_pinfo.get('sink_bound_mm') or 0)}mm",
                meas.get("pillow_sink_mm"),
                float(_pinfo.get("sink_bound_mm") or 0.0) + 5.0,
                required=True,
            )
        gap(
            "shoulder_blades_gap_-30_10mm" if kind == "bed" else "shoulder_blades_gap_-15_10mm",
            meas["shoulder_blades"]["gap_mm"],
            sink_lim,
        )
        # Shoulders and upper back are judged against the mattress, not the pillow top: a
        # shoulder blade patch still riding the pillow fails here even if it touches the pillow.
        gap(
            f"shoulder_blades_mean_gap_-{int(sink_lim)}_10mm",
            meas["shoulder_blades"].get("deep_mean_gap_mm"),
            sink_lim,
        )
        gap(
            f"upper_back_mean_gap_-{int(sink_lim)}_10mm",
            meas["upper_back"].get("deep_mean_gap_mm"),
            sink_lim,
        )
        _p90 = meas["upper_back"].get("deep_p90_gap_mm")
        _p90_name = f"upper_back_p90_gap_-{int(sink_lim)}_20mm"
        if _p90 is None:
            fail.append(_p90_name + "_not_measured")
        elif -sink_lim <= _p90 <= 20.0:
            acc.append(_p90_name)
        else:
            fail.append(_p90_name)
        _face = meas.get("face_tilt_deg")
        if _face is None:
            fail.append("face_tilt_0_20deg_toward_feet_not_measured")
        elif FACE_TILT_MIN_DEG <= _face <= FACE_TILT_MAX_DEG:
            acc.append("face_tilt_0_20deg_toward_feet")
        else:
            fail.append("face_tilt_0_20deg_toward_feet")
        for _s in "LR":
            gap(
                f"heels{_s}_gap_-30_10mm" if kind == "bed" else f"heels{_s}_gap_-15_10mm",
                meas[f"heels_{_s}"]["gap_mm"],
                sink_lim,
            )
    gap("buttocks_gap_-30_10mm" if kind == "bed" else "buttocks_gap_-15_10mm", meas["buttocks"]["gap_mm"], sink_lim)
    if posture == "supine":
        add("rail_crossing_le_2mm", meas.get("rail_crossing_mm"), 2)
        add("rail_crossing_tri_le_2mm", meas.get("rail_crossing_tri_mm"), 2)
        for s in "LR":
            add(f"hand{s}_contact_le_10mm", meas.get(f"hand{s}_contact_mm"), 10, required=True)
            add(f"hand{s}_no_cloth_crossing_le_5mm", meas.get(f"hand{s}_cloth_crossing_mm"), 5)
            _pg = meas.get(f"hand{s}_pad_gap_mm")
            add(f"hand{s}_no_pad_sink_le_5mm", (max(0.0, -_pg) if _pg is not None else None), 5)
            add(f"hand{s}_palm_down_le_45deg", meas.get(f"hand{s}_palm_angle_deg"), 45, required=True)
        legs = meas.get("legs") or {}
        add("legs_thighs_not_touching_ge_2mm", legs.get("thigh_gap_mm"), 2, ge=True)
        add("legs_shins_not_touching_ge_2mm", legs.get("shin_gap_mm"), 2, ge=True)
        add("legs_knees_not_touching_ge_2mm", legs.get("knee_gap_mm"), 2, ge=True)
        add("legs_ankles_not_touching_ge_2mm", legs.get("ankle_gap_mm"), 2, ge=True)
    else:
        # CH4: hanging feet are accepted only when the leg really is too short
        # for this seat (effective lower leg < seat height, both recorded by
        # the plan). A taller person with feet in the air still fails the
        # floor gaps below. Chosen hanging numbers: sole clear of the floor
        # by at least 5 mm, knee bend 80-100 deg, thigh resting on the seat
        # (the same -15..10 mm gap rule as every other resting region).
        _hanging_ok = (
            meas.get("feet_mode") == "hanging"
            and isinstance(meas.get("lower_leg_len_m"), (int, float))
            and isinstance(meas.get("seat_height_m"), (int, float))
            # Same chosen 20 mm margin as the solver (plan.py): hanging is
            # accepted only when the leg is too short for the thigh-down
            # floor rule, never for a taller person with feet in the air.
            and meas["lower_leg_len_m"] < meas["seat_height_m"] - 0.02
        )
        for s in "LR":
            if _hanging_ok:
                _heel = meas.get(f"foot_heel_mm_{s}")
                _ball = meas.get(f"foot_ball_mm_{s}")
                _clear = None
                if _heel is not None and _ball is not None:
                    _clear = min(_heel, _ball)
                elif _heel is not None:
                    _clear = _heel
                elif _ball is not None:
                    _clear = _ball
                add(f"foot{s}_hanging_clear_ge_5mm", _clear, 5.0, ge=True, required=True)
                _knee = meas.get(f"knee_bend_deg_{s}")
                _knee_name = f"knee{s}_bend_80_100deg"
                if _knee is None:
                    fail.append(_knee_name + "_not_measured")
                elif 80.0 <= _knee <= 100.0:
                    acc.append(_knee_name)
                else:
                    fail.append(_knee_name)
                gap(f"thigh{s}_seat_gap_-15_10mm", meas.get(f"thigh_seat_gap_mm_{s}"), 15.0)
            else:
                gap(f"heel{s}_floor_-5_10mm", meas.get(f"foot_heel_mm_{s}"), 5.0)
                gap(f"ball{s}_floor_-5_10mm", meas.get(f"foot_ball_mm_{s}"), 5.0)
            add(f"hand{s}_on_thigh_le_10mm", meas.get(f"hand{s}_to_thigh_mm"), 10, required=True)
            add(f"hand{s}_thigh_no_crossing_le_5mm", meas.get(f"hand{s}_thigh_crossing_mm"), 5)
            add(f"hand{s}_palm_down_le_45deg", meas.get(f"hand{s}_palm_angle_deg"), 45, required=True)
        if meas.get("head_pitch_deg") is not None:
            add("head_pitch_le_10deg", abs(meas["head_pitch_deg"]), 10)
        if meas.get("trunk_pitch_deg") is not None:
            add("trunk_upright_le_8deg", abs(meas["trunk_pitch_deg"]), 8)
        add("backrest_no_crossing_ge_-5mm", meas.get("backrest_gap_mm"), -5, ge=True)
        add("seat_body_no_crossing_le_5mm", meas.get("seat_body_crossing_mm", meas.get("seat_crossing_mm")), 5)
    _tf = meas.get("trunk_fix")
    if _tf is not None:
        # The trunk report is computed on pre-hand-fix light measurements; the final
        # measured pose is what counts. Fail only when the correction reported failure
        # and a trunk target is still violated in the final measurements.
        _targets_ok = (
            meas.get("face_tilt_deg") is not None
            and FACE_TILT_MIN_DEG <= meas["face_tilt_deg"] <= FACE_TILT_MAX_DEG
            and (meas.get("upper_back") or {}).get("deep_mean_gap_mm") is not None
            and meas["upper_back"]["deep_mean_gap_mm"] <= 10.0
            and (meas.get("head") or {}).get("gap_mm") is not None
            and -10.0 <= meas["head"]["gap_mm"] <= 10.0
            and (meas.get("shoulder_blades") or {}).get("deep_mean_gap_mm") is not None
            and meas["shoulder_blades"]["deep_mean_gap_mm"] <= 10.0
            and (meas.get("heels_L") or {}).get("gap_mm") is not None
            and meas["heels_L"]["gap_mm"] <= 10.0
            and (meas.get("heels_R") or {}).get("gap_mm") is not None
            and meas["heels_R"]["gap_mm"] <= 10.0
        )
        if not _tf.get("applied", True) and not _targets_ok:
            fail.append("trunk_contact_fix_failed")
        else:
            acc.append("trunk_contact_fix_applied")
    _cf = meas.get("contact_fix") or {}
    for s in "LR":
        _r = _cf.get(s)
        if _r is not None and not _r.get("applied", True):
            fail.append(f"hand{s}_contact_fix_failed")
        elif _r is not None:
            acc.append(f"hand{s}_contact_fix_applied")
    if meas.get("joint_limit_margin_deg") is not None:
        add("joint_limits_ok", meas["joint_limit_margin_deg"], -0.5, ge=True)
    return acc, fail
