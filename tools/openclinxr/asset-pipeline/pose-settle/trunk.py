"""Trunk/head contact correction after the supine settle (PHY6).

Rigid corrections in the same style as the hand fix, iterated a few degrees at a time
until the pose meets its targets or nothing improves:

- pitch the spine segment at its joint so the deep upper-back strip reaches the mattress;
- rotate the neck at its joint until the face points 0-20 degrees from straight up toward
  the feet (the reseat phase re-aims at the head joint, where the centre barely rises);
- shift the whole body vertically so the head rests on the pressed pillow, bounded by the
  buttock sink floor;
- pitch each foot at the ankle toward plantarflexion until its heel meets the support.

Arms pitch with the chest; the hand fix that runs afterwards re-lands them (its travel
cap allows for the chest pitch carrying the wrist). Anything the correction cannot reach is reported
(applied=False) and the pose check fails it plainly. Runs before the hand fix.
"""

import numpy as np
from geometry import FACE_TILT_MAX_DEG, FACE_TILT_MIN_DEG, FACE_TILT_TARGET_DEG, UP, tri_pen_mm, unit
from hands import posed_from_bone_worlds

MAX_NECK_CORRECTION_DEG = 35.0
MAX_SPINE_CORRECTION_DEG = 12.0
NECK_FLEX_LIMIT_DEG = 52.0  # JOINTS neckhead flexion 50 deg, widened 2 deg like the hand fix
MAX_FOOT_CORRECTION_DEG = 37.5  # ankle pitch applied by the heel step, per foot, beyond the settled angle


def _rodrigues(axis, ang_rad):
    axis = np.asarray(axis, float)
    K = np.array([[0.0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + np.sin(ang_rad) * K + (1 - np.cos(ang_rad)) * (K @ K)


def apply_trunk_contact_fix(person, plan, W, root_pos):
    g = person.glb
    root = np.array(root_pos, float)
    report = dict(
        applied=False,
        reason=None,
        face_before_deg=None,
        face_after_deg=None,
        upper_back_mean_before_mm=None,
        upper_back_mean_after_mm=None,
        head_gap_before_mm=None,
        head_gap_after_mm=None,
        heel_gap_before_mm=None,
        heel_gap_after_mm=None,
        dy_mm=0.0,
        spine_pitch_deg=0.0,
        neck_deg=0.0,
        foot_pitch_deg={"L": 0.0, "R": 0.0},
    )
    if plan.get("posture") != "supine":
        report["reason"] = "not_supine"
        locals_q, W2, _ = posed_from_bone_worlds(person, plan, {i: W[i][:3, :3] for i in range(len(g.nodes))}, root)
        return locals_q, W2, root, report
    worlds = {i: np.array(W[i], float).copy() for i in range(len(g.nodes))}
    support = plan["support"]
    hl = np.asarray(plan["hl"], float)
    lat = np.asarray(plan["lat"], float)
    pinfo = plan.get("pillow_info")
    names = {d[0]: k for k, d in enumerate(person.defs)}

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

    def posed_list():
        return [worlds[i] for i in range(len(g.nodes))]

    # Patch masks are recomputed from the current pose each measurement (measure.py's
    # definitions): a settled pose can start tilted on the pillow, and a mask frozen from
    # its normals then misses the bridging strip entirely. The loop targets the deep
    # underside strip (back extent per segment, normal down past -0.5), not the broad
    # mask whose curved edges inflate the mean even on a flat surface.
    butt_floor_mm = -29.0 if plan.get("kind") == "bed" else -14.0
    # Pitch/dy floors keep margin under the check sink limits; settle.py runs a second
    # trunk+hand pass when the first pass's hand fix drifted a target out of range.
    ub_floor_mm = -18.0 if plan.get("kind") == "bed" else -12.0

    def light_meas():
        wl = posed_list()
        verts = g.pose_verts(person.pos_rest, person.joints, person.weights, wl)
        norms = (
            g.pose_normals(person.normals_rest, person.joints, person.weights, g.world_rest, wl)
            if person.normals_rest is not None
            else np.zeros_like(person.pos_rest)
        )
        ny = norms[:, 1]
        rel_front = np.zeros(len(verts))
        along = np.zeros(len(verts))
        for seg in plan["segs"]:
            if seg["name"] not in ("chest", "spine", "neckhead", "pelvis", "thighL", "thighR"):
                continue
            bn = g.name2node[seg["prox"]]
            front = worlds[bn][:3, :3] @ person.front_local[bn]
            m = person.seg_id == seg["idx"]
            if not m.any():
                continue
            pos = worlds[bn][:3, 3]
            rel_front[m] = (verts[m] - pos) @ front
            if seg["distal"]:
                dpos = worlds[g.name2node[seg["distal"]]][:3, 3]
            elif seg["name"] == "neckhead":
                dpos = worlds[g.name2node["head"]][:3, 3]
            else:
                dpos = pos + seg["d_dir"] * 0.1
            dvec = unit(dpos - pos) if np.linalg.norm(dpos - pos) > 1e-6 else seg["d_dir"]
            along[m] = (verts[m] - pos) @ dvec
        # Back extent per segment from the current pose (as in measure.py).
        fhv = np.full(len(verts), 0.05)
        for _seg in plan["segs"]:
            _mm = person.seg_id == _seg["idx"]
            if _mm.any():
                fhv[_mm] = max(0.02, -float(np.percentile(rel_front[_mm], 1)))

        def deepest_quartile(mask):
            if not mask.any():
                return mask
            thr = float(np.percentile(rel_front[mask], 25))
            dm = mask & (rel_front <= thr) & (ny < -0.5)
            return dm if dm.any() else (mask & (rel_front <= thr))

        ub_deep = deepest_quartile(
            (person.seg_id == names["chest"]) & (rel_front < -0.45 * fhv) & (ny < -0.25)
        )
        head_mask = (person.seg_id == names["neckhead"]) & person.is_head & (rel_front < 0) & (ny < -0.3)
        thi = [names["thighL"], names["thighR"]]
        butt_mask = (
            (person.seg_id == names["pelvis"]) | (np.isin(person.seg_id, thi) & (along < 0.09))
        ) & (rel_front < -0.45 * fhv) & (ny < -0.25)
        heel_masks = {}
        for s in "LR":
            fm = person.seg_id == names[f"foot{s}"]
            ankle = worlds[g.name2node[f"foot.{s}"]][:3, 3]
            toe = worlds[g.name2node[f"toe1-1.{s}"]][:3, 3]
            fdir = unit(toe - ankle)
            heel_masks[s] = fm & ((verts - ankle) @ fdir < 0.10) & (ny < -0.35)
        surf0 = support.surface_y(verts)
        sm = support.mattress_surface_y(verts, hl, lat, pinfo, surf0)
        sp = support.pressed_surface_y(verts, hl, lat, pinfo, surf0)

        def stats(mask, surf_arr):
            mm = mask & np.isfinite(surf_arr)
            if mm.sum() == 0:
                return None, None, None, None
            gaps = (verts[mm, 1] - surf_arr[mm]) * 1000
            low = int(np.argmin(verts[mm, 1]))
            return float(gaps.mean()), float(gaps[low]), verts[mm].mean(0), float(gaps.min())

        ub_mean, _, ub_cen, _ = stats(ub_deep, sp if plan.get("kind") == "exam_table" else sm)
        # Same reference as the check in measure.py: exam tables use the pressed raised section.
        ub_surf = sp if plan.get("kind") == "exam_table" else sm
        _ubmm = ub_deep & np.isfinite(ub_surf)
        ub_p90 = float(np.percentile((verts[_ubmm, 1] - ub_surf[_ubmm]) * 1000, 90)) if _ubmm.any() else None
        _chest_len = float(np.linalg.norm(plan["byname"]["chest"]["P1raw"] - plan["byname"]["chest"]["origin"]))
        sh_deep = deepest_quartile(
            (person.seg_id == names["chest"])
            & (along > 0.5 * _chest_len)
            & (rel_front < 0)
            & (ny < -0.25)
        )
        sh_mean, _, sh_cen, sh_min = stats(sh_deep, sp if plan.get("kind") == "exam_table" else sm)
        # Head gap for control is the deepest point against the pressed surface (the
        # contact penetration the sink check bounds); head_low is the gap at the lowest
        # vertex (measure()'s head check), which can hang over a pillow slope while the
        # deepest point already touches the slope top.
        _, head_low, head_cen, head_gap = stats(head_mask, sp)
        _hm2 = head_mask & np.isfinite(sp) & np.isfinite(surf0)
        if _hm2.any():
            _k = int(np.argmin(verts[_hm2, 1] - sp[_hm2]))
            sink_est = float(max(0.0, -(verts[_hm2][_k, 1] - surf0[_hm2][_k]) * 1000))
        else:
            sink_est = None
        _, butt_gap, _, _ = stats(butt_mask, surf0)
        heel_gap = None
        heel_by_side = {}
        for s in "LR":
            _, hg_s, _, _ = stats(heel_masks[s], sm)
            heel_by_side[s] = hg_s
            if hg_s is not None:
                heel_gap = hg_s if heel_gap is None else max(heel_gap, hg_s)
        hn = g.name2node["head"]
        hf = worlds[hn][:3, :3] @ person.front_local[hn]
        face = float(np.degrees(np.arctan2(float(hf @ (-hl)), float(hf[1]))))
        return dict(
            face=face,
            ub_mean=ub_mean,
            ub_p90=ub_p90,
            head_gap=head_gap,
            head_low=head_low,
            sink_est=sink_est,
            butt_gap=butt_gap,
            ub_cen=ub_cen,
            head_cen=head_cen,
            sh_mean=sh_mean,
            sh_cen=sh_cen,
            sh_min=sh_min,
            heel_gap=heel_gap,
            heel_by_side=heel_by_side,
            verts=verts,
        )

    def neck_flexion_deg():
        neck = worlds[g.name2node["neck01"]][:3, 3]
        head = worlds[g.name2node["head"]][:3, 3]
        trunk_top = worlds[g.name2node["spine01"]][:3, 3]

        def ang(v):
            return float(np.degrees(np.arctan2(float(v @ UP), float(v @ hl))))

        return ang(unit(head - neck)) - ang(unit(neck - trunk_top))

    spine_node = g.name2node["spine03"]
    neck_node = g.name2node["neck01"]
    head_node = g.name2node["head"]
    flex0 = neck_flexion_deg()
    total_neck = 0.0
    total_spine = 0.0
    total_dy = 0.0
    dy_up_total = 0.0
    foot_by_side = {"L": 0.0, "R": 0.0}
    heel_dead = {"L": False, "R": False}
    heel_start = {"L": None, "R": None}

    m = light_meas()
    report["face_before_deg"] = round(m["face"], 2)
    report["upper_back_mean_before_mm"] = round(m["ub_mean"], 2) if m["ub_mean"] is not None else None
    report["head_gap_before_mm"] = round(m["head_gap"], 2) if m["head_gap"] is not None else None
    report["heel_gap_before_mm"] = round(m["heel_gap"], 2) if m.get("heel_gap") is not None else None
    rail_tris_cached = support.rail_tris(hl, lat)

    for _round in range(30):
        face, ub, hg, bg = m["face"], m["ub_mean"], m["head_gap"], m["butt_gap"]
        ubp = m.get("ub_p90")
        if (
            abs(face - FACE_TILT_TARGET_DEG) <= 1.5
            and ub is not None
            and ub <= 3.0
            and (ubp is None or ubp <= 16.0)
            and (m.get("sh_mean") is None or m["sh_mean"] <= 3.0)
            and hg is not None
            and -4.0 <= hg <= 4.0
            and (m.get("head_low") is None or m["head_low"] <= 9.0)
            and (m.get("heel_gap") is None or m["heel_gap"] <= 8.0)
        ):
            break
        changed = False
        # Face: rotate at the neck joint only while buying pitch headroom (bridged upper
        # back with the head already near the pressed pillow): the head centre rises on
        # the neck arc, compensating the coming pitch, and the target sits at the top of
        # the range meanwhile. Otherwise rotate at the head joint, where the occiput
        # rolls on its surface and the centre barely rises (flat supports). Extending
        # back down to the target always uses the head joint.
        buying = (ub is not None and ub > 3.0) or (ubp is not None and ubp > 16.0)
        buying = buying and hg is not None and hg < 2.0
        face_target = 18.0 if buying else FACE_TILT_TARGET_DEG
        dface = float(np.clip(face_target - face, -6.0, 6.0))
        if (
            abs(dface) > 0.5
            and abs(total_neck + dface) <= MAX_NECK_CORRECTION_DEG
            and flex0 + total_neck + dface <= NECK_FLEX_LIMIT_DEG
            and flex0 + total_neck + dface >= -47.0
        ):
            _Rn = _rodrigues(lat, np.radians(dface))
            if dface >= 0 and buying:
                rotate_subtree(neck_node, worlds[neck_node][:3, 3].copy(), _Rn)
            else:
                rotate_subtree(head_node, worlds[head_node][:3, 3].copy(), _Rn)
            total_neck += dface
            changed = True
            m = light_meas()
            face, ub, hg, bg = m["face"], m["ub_mean"], m["head_gap"], m["butt_gap"]
        # Spine pitch lowers the head end: used both to bring a bridged upper back down to
        # the mattress and to reseat a head the face rotation lifted off its surface.
        need_ub = (ub is not None and ub > 3.0) or (ubp is not None and ubp > 16.0)
        need_sh = m.get("sh_mean") is not None and m["sh_mean"] > 3.0
        need_head = (
            hg is not None
            and (hg > 4.0 or (m.get("head_low") is not None and m["head_low"] > 9.0))
            and ub is not None
            and ub > ub_floor_mm + 2.0
        )
        if (
            (need_ub or need_head or need_sh)
            and abs(total_spine) < MAX_SPINE_CORRECTION_DEG
            and m["ub_cen"] is not None
            and hg is not None
            and m["head_cen"] is not None
        ):
            spine_pos = worlds[spine_node][:3, 3]
            lever = max(float((m["ub_cen"] - spine_pos) @ hl), 0.1)
            head_lever = max(float((m["head_cen"] - spine_pos) @ hl), 0.1)
            dspine_ub = (
                float(np.clip(np.degrees(np.arctan2((ub - 1.0) / 1000.0, lever)), 0.0, 3.0)) if need_ub else 0.0
            )
            if ubp is not None and ubp > 16.0:
                dspine_ub = max(
                    dspine_ub,
                    float(np.clip(np.degrees(np.arctan2((ubp - 12.0) / 1000.0, lever * 1.25)), 0.0, 3.0)),
                )
            if need_sh and m.get("sh_cen") is not None:
                lever_sh0 = max(float((m["sh_cen"] - spine_pos) @ hl), 0.1)
                dspine_ub = max(
                    dspine_ub,
                    float(np.clip(np.degrees(np.arctan2((m["sh_mean"] - 1.0) / 1000.0, lever_sh0)), 0.0, 3.0)),
                )
            worst_hg = max(hg, m.get("head_low") or hg)
            dspine_head = (
                float(np.clip(np.degrees(np.arctan2((worst_hg - 2.0) / 1000.0, head_lever)), 0.0, 3.0))
                if need_head
                else 0.0
            )
            dspine = max(dspine_ub, dspine_head)
            dspine = min(dspine, MAX_SPINE_CORRECTION_DEG - abs(total_spine))
            if ub is not None:
                # Never pitch the upper-back strip through its sink floor (0.8 safety:
                # the deep mean drops faster than the centroid-lever prediction).
                ub_rad = max(0.0, (ub - ub_floor_mm) / 1000.0) / lever
                dspine = min(dspine, 0.8 * float(np.degrees(ub_rad)))
            if m.get("sh_mean") is not None and m.get("sh_cen") is not None:
                # On the exam ramp the shoulder verts sit headward of their centroid, so
                # they drop faster per pitch degree than the centroid lever predicts.
                sh_safety = 0.5 if plan.get("kind") == "exam_table" else 0.8
                lever_sh = max(float((m["sh_cen"] - spine_pos) @ hl), 0.1)
                sh_rad = max(0.0, (m["sh_mean"] - ub_floor_mm) / 1000.0) / lever_sh
                dspine = min(dspine, sh_safety * float(np.degrees(sh_rad)))
                if m.get("sh_min") is not None:
                    sh_floor_min = -25.0 if plan.get("kind") == "bed" else -13.0
                    shmin_rad = max(0.0, (m["sh_min"] - sh_floor_min) / 1000.0) / lever_sh
                    dspine = min(dspine, sh_safety * float(np.degrees(shmin_rad)))
            if hg <= 4.0:
                # Do not pitch the head through the pressed pillow: cap by the sink
                # allowance (bound+3 at the contact vert), or pressed-gap headroom.
                if pinfo is not None and m.get("sink_est") is not None:
                    allowance_mm = (float(pinfo["sink_mm"]) + 3.0) - m["sink_est"]
                else:
                    allowance_mm = hg + 4.5
                headroom_rad = max(0.0, allowance_mm / 1000.0) / head_lever
                dspine = min(dspine, float(np.degrees(headroom_rad)))
            if dspine > 0.05:
                _Rs = _rodrigues(lat, np.radians(-dspine))
                rotate_subtree(spine_node, spine_pos.copy(), _Rs)
                total_spine -= dspine
                changed = True
                m = light_meas()
                face, ub, hg, bg = m["face"], m["ub_mean"], m["head_gap"], m["butt_gap"]
                # pitching the spine also pitches the face; the face step next round re-aims it
        if hg is not None:
            dy = 0.0
            ub_room = max(0.0, (ub - (-28.0 if plan.get("kind") == "bed" else -13.0)) / 1000.0) if ub is not None else 1.0
            if (hg > 4.0 or (m.get("head_low") is not None and m["head_low"] > 9.0)) and bg is not None:
                worst_hg = max(hg, m.get("head_low") or hg)
                dy = -min(
                    (worst_hg - 2.0) / 1000.0,
                    max(0.0, (bg - butt_floor_mm) / 1000.0),
                    ub_room,
                )
            elif need_ub and bg is not None and bg > butt_floor_mm + 1.0:
                # Pitch is headroom-blocked but the upper back still bridges: a vertical
                # shift drops it 1:1 (pitch-back afterwards restores the head, at the
                # lever ratio, keeping most of the gain; heels keep the full gain).
                dy = -min(0.006, max(0.0, (bg - butt_floor_mm) / 1000.0), ub_room)
            elif hg < -4.0:
                # Upward shifts are capped in total: they lift the upper back and heels
                # along with the head, so pitch-back (next rounds) is the better tool.
                dy = min((-4.0 - hg) / 1000.0, 0.03, max(0.0, (4.0 - dy_up_total) / 1000.0))
            if abs(dy) > 0.0001:
                for nd in worlds:
                    worlds[nd][1, 3] += dy
                root[1] += dy
                total_dy += dy * 1000
                if dy > 0:
                    dy_up_total += dy * 1000
                changed = True
                m = light_meas()
        # Pitch-back: a spine pitch that overshot the head into the pressed pillow is
        # eased back at the spine (not by lifting the whole body, which would raise the
        # upper back and heels again). Triggered by the estimated contact sink against
        # its bound (the check limit is bound+5), which on a pillow slope allows more
        # pressed penetration than at the plateau centre.
        hg_now = m["head_gap"]
        sink_now = m.get("sink_est")
        sink_bound = float(pinfo["sink_mm"]) if pinfo is not None else None
        over_sink = sink_now is not None and sink_bound is not None and sink_now > sink_bound + 2.0
        over_pressed = hg_now is not None and hg_now < -10.0 and sink_bound is None
        if (over_sink or over_pressed) and total_spine < 0.0 and m["head_cen"] is not None:
            spine_pos = worlds[spine_node][:3, 3]
            head_lever = max(float((m["head_cen"] - spine_pos) @ hl), 0.1)
            excess = (sink_now - (sink_bound + 2.0)) if over_sink else (-10.0 - hg_now)
            dback = min(2.0, float(np.degrees(np.arctan2(excess / 1000.0, head_lever))))
            dback = min(dback, abs(total_spine))
            if dback > 0.05:
                rotate_subtree(spine_node, spine_pos.copy(), _rodrigues(lat, np.radians(dback)))
                total_spine += dback
                changed = True
                m = light_meas()
        # Heels: pitch each foot at the ankle about the lateral axis toward plantarflexion
        # (toes toward the feet — the relaxed supine foot; rotating about +lat moves the toe
        # direction from straight up toward the feet and the posterior heel down onto the
        # mattress) until its heel meets the support, in 7.5-degree steps. The minimum-gap
        # vert is not the posterior heel until the foot has pitched enough, so steps are not
        # required to improve the gap one by one; a foot whose gap ends up far worse than it
        # started is restored and reported.
        for s in "LR":
            hg_s = (m.get("heel_by_side") or {}).get(s)
            if hg_s is None or hg_s <= 8.0 or foot_by_side[s] >= MAX_FOOT_CORRECTION_DEG or heel_dead[s]:
                continue
            if heel_start[s] is None:
                heel_start[s] = hg_s
            step = min(7.5, MAX_FOOT_CORRECTION_DEG - foot_by_side[s])
            fn = g.name2node[f"foot.{s}"]
            pivot = worlds[fn][:3, 3].copy()
            rotate_subtree(fn, pivot, _rodrigues(lat, np.radians(step)))
            foot_by_side[s] += step
            changed = True
            m = light_meas()
            # Toe guard: pitching must not drive the toe tips into the footboard (the
            # placement already sits at the toe-clip bound on short beds). Retry with a
            # third of the step before giving up on this foot.
            if len(rail_tris_cached):
                pen = tri_pen_mm(m["verts"][person.seg_id == names[f"foot{s}"]], rail_tris_cached)
                if pen > 2.0:
                    rotate_subtree(fn, pivot, _rodrigues(lat, np.radians(-step)))
                    foot_by_side[s] -= step
                    m = light_meas()
                    if step > 2.5:
                        foot_by_side[s] += step / 3.0
                        rotate_subtree(fn, pivot, _rodrigues(lat, np.radians(step / 3.0)))
                        m = light_meas()
                        pen2 = tri_pen_mm(m["verts"][person.seg_id == names[f"foot{s}"]], rail_tris_cached)
                        if pen2 <= 2.0:
                            changed = True
                            continue
                        rotate_subtree(fn, pivot, _rodrigues(lat, np.radians(-step / 3.0)))
                        foot_by_side[s] -= step / 3.0
                        m = light_meas()
                    heel_dead[s] = True
                    continue
            new_hg = (m.get("heel_by_side") or {}).get(s)
            if new_hg is not None and new_hg > heel_start[s] + 15.0:
                rotate_subtree(fn, pivot, _rodrigues(lat, np.radians(-foot_by_side[s])))
                foot_by_side[s] = 0.0
                heel_dead[s] = True
                m = light_meas()
        if not changed:
            break

    # Reseat phase (flat supports): the neck flexion lifted the head centre off the pad and
    # the loop's buttock floor blocked the vertical shift. Pitch the spine down within the
    # remaining budget and upper-back sink floor, re-aim the face at the head joint (small
    # centre rise), then trim vertically. Heels are pitched after this in the loop above on
    # the next settle; here a final heel check is left to the reported gaps.
    if (
        m["head_gap"] is not None
        and m["head_gap"] > 4.0
        and m["ub_mean"] is not None
        and m["ub_mean"] > ub_floor_mm + 2.0
        and m["ub_cen"] is not None
        and m["head_cen"] is not None
        and abs(total_spine) < MAX_SPINE_CORRECTION_DEG
    ):
        spine_pos = worlds[spine_node][:3, 3]
        lever = max(float((m["ub_cen"] - spine_pos) @ hl), 0.1)
        head_lever = max(float((m["head_cen"] - spine_pos) @ hl), 0.1)
        d = float(np.degrees(np.arctan2((m["head_gap"] - 1.0) / 1000.0, head_lever)))
        # 0.7 safety: the deep mean drops faster than the centroid-lever prediction.
        d = min(d, 0.7 * float(np.degrees(np.arctan2(max(0.0, (m["ub_mean"] - ub_floor_mm) / 1000.0), lever))))
        if m.get("sh_mean") is not None and m.get("sh_cen") is not None:
            lever_sh = max(float((m["sh_cen"] - spine_pos) @ hl), 0.1)
            d = min(
                d,
                (0.5 if plan.get("kind") == "exam_table" else 0.7)
                * float(np.degrees(np.arctan2(max(0.0, (m["sh_mean"] - ub_floor_mm) / 1000.0), lever_sh))),
            )
        d = min(d, MAX_SPINE_CORRECTION_DEG - abs(total_spine))
        if d > 0.05:
            _Rs = _rodrigues(lat, np.radians(-d))
            rotate_subtree(spine_node, spine_pos.copy(), _Rs)
            total_spine -= d
            m = light_meas()
            dface = float(np.clip(FACE_TILT_TARGET_DEG - m["face"], -10.0, 10.0))
            if abs(dface) > 0.3 and abs(total_neck + dface) <= MAX_NECK_CORRECTION_DEG:
                pivot = worlds[head_node][:3, 3].copy()
                rotate_subtree(head_node, pivot, _rodrigues(lat, np.radians(dface)))
                total_neck += dface
                m = light_meas()
            hg, bg = m["head_gap"], m["butt_gap"]
            if hg is not None and hg > 2.0 and bg is not None:
                dy = -min((hg - 1.0) / 1000.0, max(0.0, (bg - butt_floor_mm) / 1000.0))
                if abs(dy) > 0.0001:
                    for nd in worlds:
                        worlds[nd][1, 3] += dy
                    root[1] += dy
                    total_dy += dy * 1000
                    m = light_meas()

    report["face_after_deg"] = round(m["face"], 2)
    report["upper_back_mean_after_mm"] = round(m["ub_mean"], 2) if m["ub_mean"] is not None else None
    report["head_gap_after_mm"] = round(m["head_gap"], 2) if m["head_gap"] is not None else None
    report["dy_mm"] = round(total_dy, 2)
    report["spine_pitch_deg"] = round(total_spine, 2)
    report["neck_deg"] = round(total_neck, 2)
    report["foot_pitch_deg"] = {s: round(foot_by_side[s], 2) for s in "LR"}
    report["heel_gap_after_mm"] = round(m["heel_gap"], 2) if m.get("heel_gap") is not None else None
    reasons = []
    if not (FACE_TILT_MIN_DEG <= m["face"] <= FACE_TILT_MAX_DEG):
        reasons.append("face_tilt_out_of_range")
    if m["ub_mean"] is None or m["ub_mean"] > 10.0:
        reasons.append("upper_back_still_off_mattress")
    if m["head_gap"] is None or not (-10.0 <= m["head_gap"] <= 10.0):
        reasons.append("head_gap_out_of_range")
    if m.get("head_low") is not None and m["head_low"] > 10.0:
        reasons.append("head_low_out_of_range")
    if m.get("sh_mean") is not None and m["sh_mean"] > 10.0:
        reasons.append("shoulder_still_off_mattress")
    if m.get("heel_gap") is not None and m["heel_gap"] > 10.0:
        reasons.append("heels_still_off_mattress")
    if reasons:
        report["reason"] = reasons[0]
    else:
        report["applied"] = True
    locals_q, W2, _ = posed_from_bone_worlds(person, plan, {i: worlds[i][:3, :3] for i in range(len(g.nodes))}, root)
    return locals_q, W2, root, report
