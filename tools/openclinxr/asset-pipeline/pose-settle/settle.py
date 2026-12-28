#!/usr/bin/env python3
"""Settle a person GLB onto a support GLB with MuJoCo and write a fixed pose (test tool, not wired in).
Mass fractions: Dempster (1955) segment fractions (head+neck .08, trunk .50, upper arm .028, forearm .016,
hand .006, thigh .100, shank .047, foot .015). Joint limits: passive adult ranges from the same sources.
MuJoCo 4.2.0 names verified: spec springref/stiffness/damping; compiled qpos_spring;
sleep off via; tree_sleep_policy=mjSLEEP_NEVER; speculative contacts enableflag 128;
hfield via model.hfield_data."""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import mujoco
import numpy as np
from glb import GLB, q_to_mat
from body import Person
from geometry import MMAP, NotAtRest, Refusal, UP, dump, sha
from hands import apply_hand_contact_fix, bone_worlds_from_frames, posed_from_bone_worlds
from measure import measure, pose_checks
from plan import build_plan
from simulate import build_model, extract, simulate
from supports import SUPPORTS, Support
from trunk import apply_trunk_contact_fix


def write_obj(dirpath, person, world_mats):
    os.makedirs(dirpath, exist_ok=True)
    g = person.glb
    for name, (pos, idx, jw, w, nrm) in g.export_meshes():
        if jw is None:
            continue
        v = g.pose_verts(pos, jw, w, world_mats)
        safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in name)
        with open(os.path.join(dirpath, safe + ".obj"), "w") as f:
            for p in v:
                f.write(f"v {p[0]:.5f} {p[1]:.5f} {p[2]:.5f}\n")
            for t in idx.reshape(-1, 3):
                f.write(f"f {t[0] + 1} {t[1] + 1} {t[2] + 1}\n")


def plan_with_frames(person, support, kind, posture, **options):
    g = person.glb
    plan = build_plan(person, support, kind, posture, **options)
    _, infosup = g.fk_quats_pos(plan["qsup"], {plan["root_node"]: plan["root_prov"]})
    for seg in plan["segs"]:
        bn = g.name2node[seg["prox"]]
        seg["Cmat"] = q_to_mat(infosup[bn][0]).T @ seg["frame"]
    return plan


def hips_held_up(person, support, plan, sim):
    """Whether the settled hips still hang more than 10 mm above the support."""
    root_sup = MMAP @ sim["data"].qpos[:3]
    bw = bone_worlds_from_frames(person, plan, sim["frames"])
    _, W, _ = posed_from_bone_worlds(person, plan, bw, root_sup)
    gap = (measure(person, support, plan, W, bw)[0].get("buttocks") or {}).get("gap_mm")
    return gap is not None and gap > 10.0


def settle_lying(person, support, kind, posture, plan):
    """Settle a lying body; settle again with the hands freed when they got trapped.

    On small or narrow bodies the thighs can land on the hands beside them. The hands then
    prop the hips up, or the body rocks on them and never rests. The second settle starts
    the arms a little wider and lets the hands pass the thighs; the hand contact fix places
    them beside the body afterwards. A body that lies down properly the first time keeps
    that result unchanged.
    """
    refusal = sim = None
    try:
        sim = simulate(plan, support)
        if not hips_held_up(person, support, plan, sim):
            return plan, sim
    except NotAtRest as exc:
        refusal = exc
    freed = plan_with_frames(person, support, kind, posture, free_hands=True)
    if not freed["free_hands"]:
        if refusal is not None:
            raise refusal
        return plan, sim
    try:
        return freed, simulate(freed, support)
    except NotAtRest:
        if sim is None:
            raise
        return plan, sim  # the first pose rests; its raised hips are reported by the checks


def pose_seated(person, support, plan):
    """The solved seated pose with the hands put on the thighs, and its measurements."""
    root = plan["root_pos"]
    model, _ = build_model(plan, support)
    data = mujoco.MjData(model)
    data.qpos[:3] = MMAP @ root
    mujoco.mj_forward(model, data)
    segs, frames = extract(model, data, plan)
    bw = bone_worlds_from_frames(person, plan, frames)
    locals_q, W, _ = posed_from_bone_worlds(person, plan, bw, root)
    locals_q, W, fix = apply_hand_contact_fix(person, plan, locals_q, W, root)
    meas, _ = measure(person, support, plan, W, bw)
    meas["contact_fix"] = fix
    return locals_q, W, segs, meas


def seat_adjustment(meas):
    """Options for a second solve when a person with hanging feet sits too high, else None.

    Their thighs meet the seat first and hold the buttocks up, as if flesh did not give. The
    body may sink up to 5 mm (the seat crossing limit) to bring the buttocks to 6 mm. Toes that
    would then come within 10 mm of the floor point 20 deg down, not 45.
    """
    gap = (meas.get("buttocks") or {}).get("gap_mm")
    if meas.get("feet_mode") != "hanging" or gap is None or gap <= 6.0:
        return None
    press_mm = min(gap - 6.0, 5.0)
    feet = [meas.get(f"foot_{part}_mm") for part in ("heel", "ball")]
    near_floor = min((f for f in feet if f is not None), default=100.0) - press_mm < 10.0
    return dict(press_m=press_mm / 1000.0, toes_down_deg=20.0 if near_floor else None)


def run_case(person_path, support_path, kind, posture, out, baseline_out=None, obj_dir=None, baseline_only=False):
    support_glb = GLB(support_path)
    tris = support_glb.static_tris()
    if len(tris) == 0:
        raise Refusal("The support has no triangles to settle onto.")
    support = Support(tris, kind)
    person = Person(person_path)
    plan = plan_with_frames(person, support, kind, posture)
    g = person.glb
    results = {}
    if not baseline_only:
        if posture == "seated":
            locals_q, W, segs_s, meas = pose_seated(person, support, plan)
            adjust = seat_adjustment(meas)
            if adjust is not None:
                plan = plan_with_frames(person, support, kind, posture, **adjust)
                locals_q, W, segs_s, meas = pose_seated(person, support, plan)
                meas["seat_press_mm"] = adjust["press_m"] * 1000.0
            root_sup = plan["root_pos"]
            meas.update(
                dict(
                    joint_limit_margin_deg=None,
                    left_force_share=None,
                    final_speed=None,
                    settle_seconds_sim=0.0,
                    steps=0,
                )
            )
            if not plan.get("seat_reachable", True):
                meas["feet_note"] = (
                    "Legs are too short to reach the floor flat even at the seat edge with thighs angled down."
                )
            if meas.get("seat_crossing_mm") is not None and meas["seat_crossing_mm"] > 5:
                meas["seat_note"] = (
                    "Cloth still intersects the seat front block by more than 5mm at the solved slide "
                    "(rigid garment tube); pelvis was not slid past buttock contact."
                )
            results["settled"] = dict(
                locals=locals_q,
                W=W,
                meas=meas,
                segs=segs_s,
                root=root_sup,
                checks=pose_checks(meas, kind, posture, plan),
                engine=dict(name="direct geometry solver", version="seated-1", timestep=0.002, integrator="none"),
            )
        else:
            plan, sim = settle_lying(person, support, kind, posture, plan)
            root_sup = MMAP @ sim["data"].qpos[:3]
            bw = bone_worlds_from_frames(person, plan, sim["frames"])
            locals_q, W, _ = posed_from_bone_worlds(person, plan, bw, root_sup)
            # PHY6: trunk/head contact correction (upper back on the mattress, neutral neck,
            # head on the pressed pillow) runs before the hand fix so hands then land on the
            # corrected body. The pillow mesh in the room stays undeformed; see measure.py.
            # The hand fix's shoulder IK moves blended chest verts by a few mm, so when the
            # measured pose still violates a trunk target, a second trunk+hand pass runs
            # (its hand rotations are small, so the drift does not recur at that size).
            locals_q, W, root_sup, _tf = apply_trunk_contact_fix(person, plan, W, root_sup)
            locals_q, W, _cf = apply_hand_contact_fix(person, plan, locals_q, W, root_sup)
            meas, _ = measure(person, support, plan, W, bw)
            _sink_lim = 30.0 if kind == "bed" else 15.0

            def _trunk_target_violated(mm):
                def _g(*ks):
                    v = mm
                    for k in ks:
                        v = v.get(k) if isinstance(v, dict) else None
                    return v

                return (
                    mm.get("face_tilt_deg") is None
                    or not (0.0 <= mm["face_tilt_deg"] <= 20.0)
                    or _g("upper_back", "deep_mean_gap_mm") is None
                    or not (-_sink_lim <= _g("upper_back", "deep_mean_gap_mm") <= 10.0)
                    or _g("shoulder_blades", "deep_mean_gap_mm") is None
                    or not (-_sink_lim <= _g("shoulder_blades", "deep_mean_gap_mm") <= 10.0)
                    or _g("head", "gap_mm") is None
                    or not (-10.0 <= _g("head", "gap_mm") <= 10.0)
                    or _g("heels_L", "gap_mm") is None
                    or _g("heels_L", "gap_mm") > 10.0
                    or _g("heels_R", "gap_mm") is None
                    or _g("heels_R", "gap_mm") > 10.0
                )

            if _trunk_target_violated(meas):
                locals_q, W, root_sup, _tf = apply_trunk_contact_fix(person, plan, W, root_sup)
                locals_q, W, _cf = apply_hand_contact_fix(person, plan, locals_q, W, root_sup)
                meas, _ = measure(person, support, plan, W, bw)
            meas["contact_fix"] = _cf
            meas["trunk_fix"] = _tf
            meas.update(
                dict(
                    joint_limit_margin_deg=sim["margin"],
                    left_force_share=sim["force_share"],
                    final_speed=sim["final_speed"],
                    settle_seconds_sim=sim["settle_seconds"],
                    steps=sim["steps"],
                )
            )
            results["settled"] = dict(
                locals=locals_q,
                W=W,
                meas=meas,
                segs=sim["segs"],
                root=root_sup,
                checks=pose_checks(meas, kind, posture, plan),
                engine=dict(name="MuJoCo", version=mujoco.__version__, timestep=0.002, integrator="discrete"),
            )
    if baseline_out or baseline_only or obj_dir:
        W0 = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_prov"]})
        v0 = g.pose_verts(person.pos_rest, person.joints, person.weights, W0)
        surf0 = support.surface_y(v0)
        fb = np.isnan(surf0) & (v0[:, 1] < support.deck)
        surf0 = np.where(fb, support.ground, surf0)
        gaps = v0[:, 1] - surf0
        shift = -float(np.nanmin(gaps)) if np.isfinite(gaps).any() else 0.0
        root_base = plan["root_prov"] + UP * (shift)
        model_b, _ = build_model(plan, support)
        db = mujoco.MjData(model_b)
        db.qpos[:3] = MMAP @ root_base
        mujoco.mj_forward(model_b, db)
        segs_b, frames_b = extract(model_b, db, plan)
        bw_b = bone_worlds_from_frames(person, plan, frames_b)
        locals_b, Wbb, _ = posed_from_bone_worlds(person, plan, bw_b, root_base)
        meas_b, _ = measure(person, support, plan, Wbb, bw_b)
        meas_b.update(
            dict(joint_limit_margin_deg=None, left_force_share=None, final_speed=None, settle_seconds_sim=0.0, steps=0)
        )
        results["baseline"] = dict(
            locals=locals_b,
            W=Wbb,
            meas=meas_b,
            segs=segs_b,
            root=root_base,
            checks=pose_checks(meas_b, kind, posture, plan),
            engine=dict(name="none", version="baseline-lowering", timestep=0.002, integrator="none"),
        )

    def pose_obj(res, rkind):
        bones = {person.glb.nodes[ni].get("name"): res["locals"][ni].tolist() for ni in person.glb.joint_nodes}
        acc, fail = res.get("checks", ([], []))
        ok = "ok" if not fail else "Failed checks: " + ", ".join(fail) + "."
        return dict(
            schema="openclinxr.settled-pose.v1",
            mode=rkind,
            posture=posture,
            support_kind=kind,
            support_head_axis=SUPPORTS[kind]["head_name"],
            person_sha256=sha(person_path),
            support_sha256=sha(support_path),
            engine=res["engine"],
            root_position_support_frame=np.asarray(res["root"]).tolist(),
            bones=bones,
            segments=res["segs"],
            measurements=res["meas"],
            mass_kg=person.weight,
            weight_source=person.weight_source,
            accepted_checks=acc,
            failed_checks=fail,
            ok=ok,
            person_mesh=person.mesh_name,
        )

    if not baseline_only:
        dump(out, pose_obj(results["settled"], "settled"))
    if baseline_out and "baseline" in results:
        dump(baseline_out, pose_obj(results["baseline"], "baseline"))
    if obj_dir and "settled" in results:
        write_obj(os.path.join(obj_dir, "settled"), person, results["settled"]["W"])
    if obj_dir and "baseline" in results:
        write_obj(os.path.join(obj_dir, "baseline"), person, results["baseline"]["W"])
    return results


def main(argv=None):
    ap = argparse.ArgumentParser(description="Settle a person onto a support with MuJoCo (offline test tool).")
    ap.add_argument("--person", required=True)
    ap.add_argument("--support", required=True)
    ap.add_argument("--support-kind", required=True, choices=sorted(SUPPORTS.keys()))
    ap.add_argument("--posture", required=True, choices=["supine", "seated"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--baseline-out", default=None)
    ap.add_argument("--obj-dir", default=None)
    ap.add_argument("--baseline-only", action="store_true")
    a = ap.parse_args(argv)
    try:
        run_case(a.person, a.support, a.support_kind, a.posture, a.out, a.baseline_out, a.obj_dir, a.baseline_only)
    except Refusal as e:
        print(str(e), file=sys.stderr)
        return 2
    print("wrote " + a.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
