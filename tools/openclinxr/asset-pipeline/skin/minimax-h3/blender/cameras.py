"""Cameras: turnaround, closeups, named views, the orthographic face camera, screen-space vertex dump."""
from __future__ import annotations

from pathlib import Path

import bpy  # type: ignore
from mathutils import Vector  # type: ignore

from blender.assets import LENS, SENSOR
from blender.body import bone_world
from blender.scene import direction


def turnaround_cameras(basemesh) -> dict:
    pts = [basemesh.matrix_world @ v.co for v in basemesh.data.vertices]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    centre = (lo + hi) / 2
    scale = max(hi.x - lo.x, hi.z - lo.z) * 1.06
    out = {}
    for name, y in (("tpose_front", -1.0), ("tpose_back", 1.0)):
        data = bpy.data.cameras.new(name)
        data.type = "ORTHO"
        data.ortho_scale = scale
        data.clip_start = 0.01
        cam = bpy.data.objects.new(name, data)
        bpy.context.scene.collection.objects.link(cam)
        cam.location = centre + Vector((0.0, 4.0 * y, 0.0))
        cam.rotation_euler = Vector((0.0, -y, 0.0)).to_track_quat("-Z", "Y").to_euler()
        out[name] = cam
    return out


def closeup_camera(rig, res: int, side: str = "L", palm: bool = False):
    wrist = rig.matrix_world @ rig.pose.bones[f"wrist.{side}"].head      # posed (T-pose), not rest
    tip = rig.matrix_world @ rig.pose.bones[f"finger3-3.{side}"].tail
    name = f"closeup_{'palm' if palm else ''}{side}"
    data = bpy.data.cameras.new(name)
    data.type = "ORTHO"
    data.ortho_scale = (tip - wrist).length / 0.59
    data.clip_start = 0.01
    cam = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(cam)
    centre = wrist + (tip - wrist) * 0.15
    up = -1.0 if palm else 1.0
    cam.location = centre + Vector((0.0, 0.0, up))
    cam.rotation_euler = Vector((0.0, 0.0, -up)).to_track_quat("-Z", "Y").to_euler()
    return cam


def view_camera(name: str, centre, yaw: float, scale: float):
    """Orthographic camera on `centre`, yaw degrees around Z from the front (+ toward the actor's left)."""
    data = bpy.data.cameras.new(name)
    data.type = "ORTHO"
    data.ortho_scale = scale
    data.clip_start = 0.01
    cam = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(cam)
    d = direction(yaw, 0.0)
    cam.location = centre + d * 2.0
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    return cam


def face_camera(rig):
    """Orthographic front view of the face, 0.22 m frame (chin to hairline)."""
    data = bpy.data.cameras.new("closeup_face")
    data.type = "ORTHO"
    data.ortho_scale = 0.22
    data.clip_start = 0.01
    cam = bpy.data.objects.new("closeup_face", data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = bone_world(rig, "head", 0.35) + Vector((0.0, -2.0, -0.01))
    cam.rotation_euler = Vector((0.0, 1.0, 0.0)).to_track_quat("-Z", "Y").to_euler()
    return cam


def dump_screen(basemesh, cam, path: Path) -> None:
    import numpy as np
    from bpy_extras.object_utils import world_to_camera_view  # type: ignore
    off = [m for m in basemesh.modifiers if m.type not in ("ARMATURE", "CORRECTIVE_SMOOTH") and m.show_viewport]
    for m in off:   # keep helper vertices so indices match mesh.npz
        m.show_viewport = False
    bpy.context.view_layer.update()
    ev = basemesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    mw = ev.matrix_world
    sc = bpy.context.scene
    pos = [mw @ v.co for v in me.vertices]
    xy = np.array([tuple(world_to_camera_view(sc, cam, q))[:2] for q in pos])
    nrm = np.array([tuple((mw.to_3x3() @ v.normal).normalized()) for v in me.vertices])
    ev.to_mesh_clear()
    for m in off:
        m.show_viewport = True
    bpy.context.view_layer.update()
    # visible: nothing rendered lies between the vertex (lifted 2 mm) and the camera
    fwd = (cam.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized()
    dg = bpy.context.evaluated_depsgraph_get()
    vis = np.array([not sc.ray_cast(dg, q - fwd * 0.002, -fwd)[0] for q in pos])
    np.savez_compressed(path, xy=xy, normal=nrm, visible=vis, toward=-np.array(tuple(fwd)))


def place_camera(target: Vector, yaw: float, pitch: float, height: float):
    cam = bpy.data.objects.get("GradeCam")
    if cam is None:
        data = bpy.data.cameras.new("GradeCam")
        data.lens = LENS
        data.sensor_width = SENSOR
        data.sensor_fit = "VERTICAL"
        data.sensor_height = SENSOR
        data.clip_start = 0.01
        cam = bpy.data.objects.new("GradeCam", data)
        bpy.context.scene.collection.objects.link(cam)
    dist = height * LENS / SENSOR
    d = direction(yaw, pitch)
    cam.location = target + d * dist
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
