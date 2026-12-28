"""The MuJoCo model and the settle."""

import mujoco
import numpy as np
from glb import mat_to_q
from geometry import MMAP, NotAtRest, Refusal, SOLIMP, qw
from supports import SUPPORTS


def build_model(plan, support):
    spec = mujoco.MjSpec()
    o = spec.option
    o.timestep = 0.002
    o.integrator = mujoco.mjtIntegrator.mjINT_DISCRETE
    o.solver = mujoco.mjtSolver.mjSOL_NEWTON
    o.iterations = 100
    o.tolerance = 1e-8
    o.cone = mujoco.mjtCone.mjCONE_ELLIPTIC
    o.impratio = 10.0
    o.gravity = [0, 0, -9.81]
    H = support.H
    base = float(H[support.covered].min()) - 0.05
    scale = max(0.1, float(H[support.covered].max() - H[support.covered].min()) + 0.1)
    nx, nz = H.shape[1], H.shape[0]
    data_hf = np.where(support.covered, np.clip((H - base) / scale, 0, None), 0.0)
    rx0, rx1, rz0, rz1 = support.rect_xz
    XX, ZZ = np.meshgrid(support.xs, support.zs)
    data_hf[(XX < rx0 - 0.05) | (XX > rx1 + 0.05) | (ZZ < rz0 - 0.05) | (ZZ > rz1 + 0.05)] = (
        0.0  # boards/rails stay obstacles, not hfield
    )
    hl_m = plan.get("hl")
    lat_m = plan.get("lat")
    if hl_m is not None and lat_m is not None:
        pinfo = support.pillow_info(np.asarray(hl_m, float), np.asarray(lat_m, float))
        if pinfo is not None:
            # Soft pillow (PHY6): the hfield pillow top is pressed in by the bounded sink, so
            # the head settles into it instead of being propped on the undeformed mesh. The
            # visible mesh is not deformed (see settle.py); the sink is recorded and checked.
            grid_pts = np.stack([XX.ravel(), np.zeros(XX.size), ZZ.ravel()], 1)
            sink_grid = support.sink_at(grid_pts, np.asarray(hl_m, float), np.asarray(lat_m, float), pinfo)
            data_hf = np.clip(data_hf - (sink_grid / scale).reshape(XX.shape), 0.0, None)
    data_hf = data_hf[:, ::-1].flatten()  # MJ cols: MJ-X ascending = support-X descending; rows: support-Z ascending
    spec.add_hfield(
        name="support_hf",
        size=[(support.xs[-1] - support.xs[0]) / 2, (support.zs[-1] - support.zs[0]) / 2, scale, 0.02],
        nrow=nz,
        ncol=nx,
        userdata=[0.0] * (nx * nz),
    )
    cx = (support.xs[0] + support.xs[-1]) / 2
    cz = (support.zs[0] + support.zs[-1]) / 2
    pos_mj = MMAP @ np.array([cx, base, cz])
    ss = SUPPORTS[support.kind]
    spec.worldbody.add_geom(
        name="support_hf",
        type=mujoco.mjtGeom.mjGEOM_HFIELD,
        hfieldname="support_hf",
        pos=pos_mj.tolist(),
        solref=ss["solref"],
        solimp=SOLIMP,
        condim=3,
        friction=[1.0, 0.005, 0.0001],
        priority=1,
    )
    spec.worldbody.add_geom(
        name="ground",
        type=mujoco.mjtGeom.mjGEOM_PLANE,
        size=[4, 4, 0.1],
        pos=[0, 0, support.ground],
        solref=[0.005, 1],
        solimp=SOLIMP,
        condim=3,
        friction=[1.0, 0.005, 0.0001],
        priority=1,
    )
    for i, ob in enumerate(support.obstacles):
        kw = dict(
            name=f"obstacle{i}", solref=[0.005, 1], solimp=SOLIMP, condim=3, friction=[1.0, 0.005, 0.0001], priority=1
        )
        if ob.get("kind") == "capsule":
            ft = (MMAP @ np.asarray(ob["p0"], float)).tolist() + (MMAP @ np.asarray(ob["p1"], float)).tolist()
            spec.worldbody.add_geom(type=mujoco.mjtGeom.mjGEOM_CAPSULE, fromto=ft, size=[float(ob["radius"])], **kw)
        else:
            c, h = np.asarray(ob["center"], float), np.asarray(ob["half"], float)
            spec.worldbody.add_geom(
                type=mujoco.mjtGeom.mjGEOM_BOX,
                pos=(MMAP @ c).tolist(),
                size=[float(h[0]), float(h[2]), float(h[1])],
                **kw,
            )
    term = {}
    for seg in plan["segs"]:
        nm = seg["name"]
        if seg["parent"] is None:
            body = spec.worldbody.add_body(
                name="b_" + nm, pos=(MMAP @ plan["root_pos"]).tolist(), quat=qw(mat_to_q(MMAP @ seg["frame"]))
            )
            body.add_joint(name="root_free", type=mujoco.mjtJoint.mjJNT_FREE)
        else:
            par = plan["byname"][seg["parent"]]
            pb = term[seg["parent"]]
            rel = par["frame"].T @ (seg["origin"] - par["origin"])
            Frel = par["frame"].T @ seg["frame"]
            if seg["jkind"] == "hinge":
                body = pb.add_body(name="b_" + nm, pos=rel.tolist(), quat=qw(mat_to_q(Frel)))
                body.add_joint(
                    name="j_" + nm,
                    type=mujoco.mjtJoint.mjJNT_HINGE,
                    axis=[1, 0, 0],
                    limited=True,
                    range=seg["limits"][0],
                    stiffness=[seg["stiff"][0], 0, 0],
                    springref=0.0,
                    damping=[seg["damp"][0], 0, 0],
                )
            else:
                b1 = pb.add_body(name="b_" + nm + "_1", pos=rel.tolist(), quat=qw(mat_to_q(Frel)))
                b1.mass = 1e-7
                b1.inertia = [1e-9, 1e-9, 1e-9]
                b1.ipos = [0, 0, 0]
                b1.explicitinertial = True
                b1.add_joint(
                    name="j_" + nm + "_x",
                    type=mujoco.mjtJoint.mjJNT_HINGE,
                    axis=[1, 0, 0],
                    limited=True,
                    range=seg["limits"][0],
                    stiffness=[seg["stiff"][0], 0, 0],
                    springref=0.0,
                    damping=[seg["damp"][0], 0, 0],
                )
                b2 = b1.add_body(name="b_" + nm + "_2", pos=[0, 0, 0], quat=[1, 0, 0, 0])
                b2.mass = 1e-7
                b2.inertia = [1e-9, 1e-9, 1e-9]
                b2.ipos = [0, 0, 0]
                b2.explicitinertial = True
                b2.add_joint(
                    name="j_" + nm + "_y",
                    type=mujoco.mjtJoint.mjJNT_HINGE,
                    axis=[0, 1, 0],
                    limited=True,
                    range=seg["limits"][1],
                    stiffness=[seg["stiff"][1], 0, 0],
                    springref=0.0,
                    damping=[seg["damp"][1], 0, 0],
                )
                body = b2.add_body(name="b_" + nm, pos=[0, 0, 0], quat=[1, 0, 0, 0])
                body.add_joint(
                    name="j_" + nm + "_z",
                    type=mujoco.mjtJoint.mjJNT_HINGE,
                    axis=[0, 0, 1],
                    limited=True,
                    range=seg["limits"][2],
                    stiffness=[seg["stiff"][2], 0, 0],
                    springref=0.0,
                    damping=[seg["damp"][2], 0, 0],
                )
        for gi, gg in enumerate(seg["geoms"]):
            ctype = 7 if nm.startswith("hand") else (3 if nm.startswith("forearm") else 1)
            # A freed-hands plan (settle.py) lets hands and forearms pass the thighs.
            thigh_arm_bit = 0 if plan.get("free_hands") else 2
            caff = thigh_arm_bit if nm.startswith("thigh") else 0
            if nm.startswith(("thigh", "shin", "foot")):
                # Left leg collides with right leg (and vice versa), never with itself:
                # each leg's contype carries the other leg's bit, its affinity its own bit.
                own_bit = 8 if nm.endswith("L") else 16
                other_bit = 16 if nm.endswith("L") else 8
                ctype = 1 | other_bit
                caff = own_bit | (thigh_arm_bit if nm.startswith("thigh") else 0)
            _solref = (
                [0.03, 1] if nm.startswith(("thigh", "shin", "foot")) else [0.006, 1]
            )  # softer leg-leg contact (support contacts keep the support's priority solref)
            kw = dict(
                name=f"g_{nm}_{gi}",
                condim=3,
                friction=[1.0, 0.005, 0.0001],
                solref=_solref,
                solimp=SOLIMP,
                priority=0,
                mass=float(gg["mass"]),
                contype=ctype,
                conaffinity=caff,
            )
            if gg["kind"] == "capsule":
                body.add_geom(type=mujoco.mjtGeom.mjGEOM_CAPSULE, fromto=gg["p0l"] + gg["p1l"], size=[gg["r"]], **kw)
            elif gg["kind"] == "sphere":
                body.add_geom(type=mujoco.mjtGeom.mjGEOM_SPHERE, pos=gg["centerl"], size=[gg["r"]], **kw)
            elif gg["kind"] == "ellipsoid":
                body.add_geom(type=mujoco.mjtGeom.mjGEOM_ELLIPSOID, pos=gg["centerl"], size=gg["half"], **kw)
            else:
                body.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, pos=gg["centerl"], size=gg["half"], **kw)
        for gi, gg in enumerate(seg.get("shell_geoms", [])):
            body.add_geom(
                type=mujoco.mjtGeom.mjGEOM_ELLIPSOID,
                pos=gg["centerl"],
                size=gg["half"],
                name=f"g_shell_{nm}_{gi}",
                condim=3,
                friction=[1.0, 0.005, 0.0001],
                solref=[0.006, 1],
                solimp=SOLIMP,
                priority=0,
                mass=0.001,
                contype=0,
                conaffinity=4,
            )
        term[nm] = body
    model = spec.compile()
    model.hfield_data[:] = data_hf
    try:
        model.tree_sleep_policy[:] = int(mujoco.mjtSleepPolicy.mjSLEEP_NEVER)
    except Exception:
        pass
    model.opt.enableflags |= int(mujoco.mjtEnableBit.mjENBL_SPECULATIVE)
    for seg in plan["segs"]:
        names = (
            []
            if seg["parent"] is None
            else (
                [f"j_{seg['name']}"]
                if seg["jkind"] == "hinge"
                else [f"j_{seg['name']}_x", f"j_{seg['name']}_y", f"j_{seg['name']}_z"]
            )
        )
        for jn, lim, kk, dd in zip(names, seg["limits"], seg["stiff"], seg["damp"]):
            jid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT, jn)
            model.jnt_range[jid] = np.radians(lim)
            model.jnt_stiffness[jid] = kk
            model.dof_damping[model.jnt_dofadr[jid]] = dd
            model.qpos_spring[model.jnt_qposadr[jid]] = 0.0
    return model, term


def mj_to_sup_mat(xmat_mj):
    return MMAP @ np.asarray(xmat_mj).reshape(3, 3)


def extract(model, data, plan):
    """Final segment geoms (support coords) + terminal frames per segment."""
    segs_out = []
    frames = {}
    for seg in plan["segs"]:
        bid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "b_" + seg["name"])
        Fsup = mj_to_sup_mat(data.xmat[bid])
        frames[seg["name"]] = Fsup
        for gi, gg in enumerate(seg["geoms"]):

            def topoints(local):
                pm = data.xpos[bid] + data.xmat[bid].reshape(3, 3) @ np.array(local, float)
                return MMAP @ pm

            if gg["kind"] == "capsule":
                segs_out.append(
                    dict(
                        name=seg["name"] + (("_" + gg["sub"]) if "sub" in gg else ""),
                        kind="capsule",
                        p0=topoints(gg["p0l"]).tolist(),
                        p1=topoints(gg["p1l"]).tolist(),
                        radius=gg["r"],
                        mass_kg=gg["mass"],
                    )
                )
            elif gg["kind"] == "sphere":
                segs_out.append(
                    dict(
                        name=seg["name"] + (("_" + gg["sub"]) if "sub" in gg else ""),
                        kind="sphere",
                        center=topoints(gg["centerl"]).tolist(),
                        radius=gg["r"],
                        mass_kg=gg["mass"],
                    )
                )
            elif gg["kind"] == "ellipsoid":
                segs_out.append(
                    dict(
                        name=seg["name"],
                        kind="ellipsoid",
                        center=topoints(gg["centerl"]).tolist(),
                        axes=Fsup.T.tolist(),
                        size=(2 * np.array(gg["half"])).tolist(),
                        mass_kg=gg["mass"],
                    )
                )
            else:
                segs_out.append(
                    dict(
                        name=seg["name"],
                        kind="box",
                        center=topoints(gg["centerl"]).tolist(),
                        axes=Fsup.T.tolist(),
                        size=(2 * np.array(gg["half"])).tolist(),
                        mass_kg=gg["mass"],
                    )
                )
    return segs_out, frames


def simulate(plan, support, max_seconds=75.0):
    model, term = build_model(plan, support)
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)
    start_root = data.qpos[:3].copy()
    bad = [
        float(data.contact[i].dist)
        for i in range(data.ncon)
        if data.contact[i].dist < -0.02
        and (model.geom_priority[data.contact[i].geom1] >= 1 or model.geom_priority[data.contact[i].geom2] >= 1)
    ]
    if bad:
        raise Refusal("The starting pose overlaps the support, so no settle was run.")
    still = 0
    steps = 0
    maxsteps = int(max_seconds / 0.002)
    for steps in range(1, maxsteps + 1):
        mujoco.mj_step(model, data)
        if steps % 50 == 0:
            if not np.all(np.isfinite(data.qpos)):
                raise Refusal("The settle became unstable, so no pose was written.")
            dx = data.qpos[0] - start_root[0]
            dy = data.qpos[1] - start_root[1]
            if dx * dx + dy * dy > 0.35**2:
                raise Refusal("The body slides off the support during the settle, so no pose was written.")
            if float(np.max(np.abs(data.qvel))) < 0.003:
                still += 50  # rest threshold (m/s, rad/s), sustained 0.5 s
            else:
                still = 0
            if still >= 250:
                for _ in range(100):
                    mujoco.mj_step(model, data)
                    steps += 1
                break
    else:
        raise NotAtRest(
            f"The body does not come to rest within {max_seconds:g} seconds of simulated time, so no pose was written."
        )
    segs_out, frames = extract(model, data, plan)
    margins = []
    for seg in plan["segs"]:
        names = (
            []
            if seg["parent"] is None
            else (
                [f"j_{seg['name']}"]
                if seg["jkind"] == "hinge"
                else [f"j_{seg['name']}_x", f"j_{seg['name']}_y", f"j_{seg['name']}_z"]
            )
        )
        for jn, lim in zip(names, seg["limits"]):
            jid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT, jn)
            q = float(data.qpos[model.jnt_qposadr[jid]])
            margins.append(np.degrees(min(q - np.radians(lim[0]), np.radians(lim[1]) - q)))
    margin = float(min(margins)) if margins else 0.0
    if margin < -0.5:
        raise Refusal("The settle breaks a joint limit, so no pose was written.")
    sup_geoms = {i for i in range(model.ngeom) if model.geom_priority[i] >= 1}
    root_sup = MMAP @ data.qpos[:3]
    forces = [0.0, 0.0]
    f = np.empty(6)
    for i in range(data.ncon):
        c = data.contact[i]
        if c.geom1 in sup_geoms or c.geom2 in sup_geoms:
            mujoco.mj_contactForce(model, data, i, f)
            if f[0] > 0:
                lat = float((MMAP @ c.pos - root_sup) @ plan.get("left_axis", plan["lat"]))
                forces[0 if lat >= 0 else 1] += float(f[0])
    tot = sum(forces)
    return dict(
        model=model,
        data=data,
        segs=segs_out,
        frames=frames,
        steps=int(steps),
        margin=margin,
        final_speed=float(np.max(np.abs(data.qvel))) if len(data.qvel) else 0.0,
        force_share=(forces[0] / tot if tot > 0 else None),
        settle_seconds=float(steps * 0.002),
    )
