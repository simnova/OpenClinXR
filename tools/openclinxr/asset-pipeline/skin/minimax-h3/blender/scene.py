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


def turnaround_scene(lit: bool = False, back: bool = False) -> None:
    """lit=False: uniform white world, no lights. lit=True: LIT suns, azimuths relative to the camera."""
    sc = bpy.context.scene
    for o in [o for o in sc.objects if o.type == "LIGHT"]:
        bpy.data.objects.remove(o, do_unlink=True)
    bg = sc.world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.15, 0.15, 0.15, 1.0) if lit else (1.0, 1.0, 1.0, 1.0)
    if lit:
        for name, az, el, strength in LIT:
            add_sun(name, direction(az + (180.0 if back else 0.0), el), strength)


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
