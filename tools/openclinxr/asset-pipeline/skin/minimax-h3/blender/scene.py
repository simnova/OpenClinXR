"""Scene setup: colour management, Cycles device, render region, sun rigs (lit and turnaround)."""
from __future__ import annotations

import math

import bpy  # type: ignore
from mathutils import Vector  # type: ignore

from blender.assets import KEY_AZ, KEY_EL


VIEW = "AgX"

DEVICE = "GPU"   # CPU whenever --fur: Metal hung in ShaderCache::load_kernel (0% CPU, killed at 19 min) on closeup_uarmL   # --view Standard for comparison with an sRGB target image


def direction(az_deg: float, el_deg: float) -> Vector:
    az, el = math.radians(az_deg), math.radians(el_deg)
    return Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))


def add_sun(name: str, toward: Vector, strength: float) -> None:
    data = bpy.data.lights.new(name, "SUN")
    data.energy = strength
    data.angle = math.radians(2.0)
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = toward.to_track_quat("Z", "Y").to_euler()


def plain_material(name: str, rgb, rough=0.8):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    return m


LIT = (("Key", -40.0, 30.0, 2.5), ("Fill", 60.0, 10.0, 0.5), ("Rim", 160.0, 20.0, 4.0))


def turnaround_scene(lit: bool = False, back: bool = False, below: bool = False) -> None:
    """lit=False: uniform white world, no lights. lit=True: LIT suns, azimuths relative to the camera.
    below=True mirrors the sun elevations under the horizon (an upward-facing palm camera)."""
    sc = bpy.context.scene
    for o in [o for o in sc.objects if o.type == "LIGHT"]:
        bpy.data.objects.remove(o, do_unlink=True)
    bg = sc.world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.15, 0.15, 0.15, 1.0) if lit else (1.0, 1.0, 1.0, 1.0)
    if lit:
        for name, az, el, strength in LIT:
            add_sun(name, direction(az + (180.0 if back else 0.0), -el if below else el), strength)


def set_region(box: list[int], res: int) -> None:
    x0, y0, x1, y1 = (min(max(v, 0), res) for v in box)
    r = bpy.context.scene.render
    r.use_border, r.use_crop_to_border = True, False
    r.border_min_x, r.border_max_x = x0 / res, x1 / res
    r.border_min_y, r.border_max_y = 1 - y1 / res, 1 - y0 / res


def setup_scene(samples: int, res: int) -> None:
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.seed = 0
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        if DEVICE == "CPU":
            raise RuntimeError("CPU requested")
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        sc.cycles.device = "GPU"
    except Exception:  # noqa: BLE001
        sc.cycles.device = "CPU"
    sc.render.resolution_x = res
    sc.render.resolution_y = res
    sc.render.film_transparent = False
    sc.view_settings.view_transform = VIEW
    world = bpy.data.worlds.new("Grey") if sc.world is None else sc.world
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.3, 0.3, 0.3, 1.0)
    bg.inputs["Strength"].default_value = 1.0
    add_sun("Key", direction(KEY_AZ, KEY_EL), 3.0)
    add_sun("Fill", direction(KEY_AZ + 180.0, KEY_EL), 0.6)


def eye_key(eyes, angle: float) -> str:
    """Eye-only key: the scene's Key sun stops lighting the eyes (receiver link EXCLUDE) and a copy of it with
    sun angle `angle` (rad) lights only the eyes, so the low-poly upper lid casts a soft, lid-following shadow on
    the sclera instead of a hard straight edge. Skin keeps the Key as is. Call after the scene's lights."""
    sc = bpy.context.scene
    key = sc.objects.get("Key")
    if key is None:
        raise SystemExit("eye_key: the scene has no Key sun")
    coll = bpy.data.collections.get("EyeKeyReceivers")
    if coll is None:
        coll = bpy.data.collections.new("EyeKeyReceivers")
        coll.objects.link(eyes)
    key.light_linking.receiver_collection = coll
    coll.collection_objects[0].light_linking.link_state = "EXCLUDE"   # the one entry: eyes
    only = bpy.data.collections.get("EyeKeyOnly")
    if only is None:
        only = bpy.data.collections.new("EyeKeyOnly")
        only.objects.link(eyes)
    # the soft sun's glint on the corneal coat is an 11-degree blur above the catchlight: diffuse from the soft
    # copy, glossy from a copy at the Key's own angle
    for name, ang, glossy in (("EyeKey", angle, False), ("EyeKeyGloss", key.data.angle, True)):
        data = key.data.copy()
        data.name, data.angle = name, ang
        obj = bpy.data.objects.new(name, data)
        sc.collection.objects.link(obj)
        obj.rotation_euler = key.rotation_euler.copy()
        obj.visible_glossy, obj.visible_diffuse, obj.visible_transmission = glossy, not glossy, not glossy
        obj.light_linking.receiver_collection = only
    return (f"eye key: Key excludes {eyes.name}; EyeKey {key.data.energy} W/m2 sun angle {angle} rad diffuse+transmission, "
            f"EyeKeyGloss angle {key.data.angle:.4f} rad glossy, both on {eyes.name} only")


def eye_catchlight(eyes, cam) -> str:
    """One area light (SOFTBOX), glossy rays only, light-linked to the eye object, invisible to the
    camera. Placed per camera so the mirror reflection of its centre off the corneal sphere of the
    actor's right eye lands at PositionWithinIris target_d in the screen direction target_screen
    (right, up), the same side in both eyes as a single window. Call after eye_cornea and after the
    scene's lights."""
    import numpy as np

    from blender.eyes import _CORNEA, SOFTBOX, UV_CENTRES, _uv_to_world, _uv_tris, iris_uv
    sc = bpy.context.scene
    coll = bpy.data.collections.get("EyeCatchlightReceivers")
    if coll is None:
        coll = bpy.data.collections.new("EyeCatchlightReceivers")
        coll.objects.link(eyes)
    ev = eyes.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    P, U = _uv_tris(me, ev.matrix_world)
    ev.to_mesh_clear()
    rot = cam.matrix_world.to_3x3()
    w = np.array(tuple(rot @ Vector((SOFTBOX["target_screen"][0], SOFTBOX["target_screen"][1], 0.0)).normalized()))
    r = SOFTBOX["target_d"] * iris_uv(eyes)
    cu = UV_CENTRES[0]
    apex = _uv_to_world(P, U, cu)
    ring = [_uv_to_world(P, U, (cu[0] + r * np.cos(t), cu[1] + r * np.sin(t))) for t in np.linspace(0, 2 * np.pi, 72, endpoint=False)]
    pt = max((q for q in ring if q is not None), key=lambda q: float((q - apex) @ w))
    side = "L" if pt[0] > 0 else "R"
    n = pt - _CORNEA[side]["C"]
    n /= np.linalg.norm(n)
    v = -np.array(tuple(cam.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))))
    ldir = 2 * (n @ v) * n - v
    data = bpy.data.lights.new("EyeSoftbox", "AREA")
    data.shape = "RECTANGLE"
    data.size, data.size_y = SOFTBOX["size"]
    data.energy = SOFTBOX["power"]
    obj = bpy.data.objects.new("EyeSoftbox", data)
    sc.collection.objects.link(obj)
    obj.location = Vector(tuple(pt + ldir * SOFTBOX["distance"]))
    obj.rotation_euler = Vector(tuple(-ldir)).to_track_quat("-Z", "Y").to_euler()
    obj.visible_camera = obj.visible_diffuse = obj.visible_transmission = obj.visible_volume_scatter = False
    obj.light_linking.receiver_collection = coll
    return (f"eye catchlight {cam.name}: area {SOFTBOX['size']} m, {SOFTBOX['power']} W, glossy only, linked to {eyes.name}; "
            f"target {side} eye d {SOFTBOX['target_d']} toward screen {SOFTBOX['target_screen']}, light dir {np.round(ldir, 3).tolist()}")
