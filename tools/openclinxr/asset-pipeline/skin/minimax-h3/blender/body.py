"""Rig and body: bone frames, deform mode, subdivision, jaw close, T-pose."""
from __future__ import annotations

import math

import bpy  # type: ignore
from mathutils import Quaternion, Vector  # type: ignore

from blender import base_body


def bone_world(rig, name: str, at: float = 0.5) -> Vector:
    b = rig.data.bones[name]
    return rig.matrix_world @ b.head_local.lerp(b.tail_local, at)


def frames(rig) -> dict:
    head = bone_world(rig, "head", 0.5)
    neck = bone_world(rig, "neck01", 0.0)
    shoulders = (bone_world(rig, "clavicle.L", 1.0) + bone_world(rig, "clavicle.R", 1.0)) / 2
    face = bone_world(rig, "head", 0.35)
    out = {
        "front": (((head + shoulders) / 2), 0.0, 8.0, 0.62),
        "three_quarter": (((head + shoulders) / 2), 35.0, 8.0, 0.62),
        "face": (face + Vector((0.0, -0.02, 0.0)), 0.0, 4.0, 0.30),
    }
    for side in ("L", "R"):
        a = bone_world(rig, f"lowerarm01.{side}", 0.0)
        hand = bone_world(rig, f"finger3-3.{side}", 1.0)
        out[f"forearm_{side}"] = ((a + hand) / 2, 0.0, 30.0, (hand - a).length * 1.25)
    out["_neck"] = (neck, 0.0, 0.0, 0.0)
    return out


def deform(basemesh, rig, mode: str) -> str:
    """lbs: MPFB's linear-blend armature as built.
    smooth: a corrective smooth after the armature, relaxing posed edge lengths toward rest."""
    arm = next(m for m in basemesh.modifiers if m.type == "ARMATURE")
    if mode == "smooth":
        # Bound at the rest pose, so it relaxes only what posing changed; unposed areas (face,
        # hands) come back exactly as built.
        cs = basemesh.modifiers.new("PoseCorrect", "CORRECTIVE_SMOOTH")
        cs.rest_source = "BIND"
        cs.smooth_type = "LENGTH_WEIGHTED"
        cs.iterations = 40
        cs.use_pin_boundary = True
        with bpy.context.temp_override(object=basemesh):
            bpy.ops.object.modifier_move_to_index(modifier=cs.name,
                                                  index=list(basemesh.modifiers).index(arm) + 1)
        rig.data.pose_position = "REST"
        bpy.context.view_layer.update()
        with bpy.context.temp_override(object=basemesh, active_object=basemesh):
            bpy.ops.object.correctivesmooth_bind(modifier=cs.name)
        rig.data.pose_position = "POSE"
    bpy.context.view_layer.update()
    return f"deform: {mode}"


def subdivide(basemesh, levels: int, uv_smooth: str | None = None) -> str:
    """MPFB's own render subdivision (as its character builder adds it). The hm08 basemesh is
    coarse (~15 mm edges, ~30 deg dihedrals over the trapezius), so a grazing sun draws Cycles
    shadow-terminator flaps on it; one render level removes them."""
    if levels:
        MS = base_body._mpfb("mpfb.services.modifierservice", "ModifierService")
        mod = MS.create_subsurf_modifier(basemesh, "Subdivision", levels=0, render_levels=levels)
        mod = mod or basemesh.modifiers["Subdivision"]
        if uv_smooth:
            mod.uv_smooth = uv_smooth
        return f"subdiv: {levels} uv_smooth {mod.uv_smooth} boundary {mod.boundary_smooth}"
    return f"subdiv: {levels}"


def jaw_close(rig, deg: float) -> str:
    """Rotate the jaw bone about world X by deg (positive raises the chin; the body faces -Y).
    The MakeHuman rest mouth is parted ~1 mm, which renders as a black slit under the key light."""
    bpy.context.view_layer.update()
    pb = rig.pose.bones["jaw"]
    m = rig.matrix_world @ pb.matrix
    tail0 = m @ Vector((0.0, pb.length, 0.0))
    q_world = Quaternion((1.0, 0.0, 0.0), math.radians(-deg))
    rot = m.to_quaternion()
    pb.rotation_mode = "QUATERNION"
    pb.rotation_quaternion = pb.rotation_quaternion @ (rot.inverted() @ q_world @ rot)
    bpy.context.view_layer.update()
    m = rig.matrix_world @ pb.matrix
    dz = (m @ Vector((0.0, pb.length, 0.0)) - tail0).z * 1000
    return f"jaw: {deg:+.2f} deg about world X, tail dz {dz:+.2f} mm"


def tpose(rig) -> list[str]:
    """Rotate upperarm01 then lowerarm01 on each side so the bone points straight out along X."""
    notes = []
    for side in ("L", "R"):
        for name in (f"upperarm01.{side}", f"lowerarm01.{side}"):
            bpy.context.view_layer.update()
            pb = rig.pose.bones[name]
            m = rig.matrix_world @ pb.matrix
            d = (m @ Vector((0.0, pb.length, 0.0)) - m.translation).normalized()
            target = Vector((1.0 if d.x > 0 else -1.0, 0.0, 0.0))
            q_world = d.rotation_difference(target)
            rot = m.to_quaternion()
            pb.rotation_mode = "QUATERNION"
            pb.rotation_quaternion = pb.rotation_quaternion @ (rot.inverted() @ q_world @ rot)
            notes.append(f"{name}: {math.degrees(d.angle(target)):.1f} deg rotated to horizontal")
    bpy.context.view_layer.update()
    return notes
