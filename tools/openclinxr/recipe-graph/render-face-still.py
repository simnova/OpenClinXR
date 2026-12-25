"""Render a head-close-up still from a humanoid GLB.

Usage:
  blender --background --python render-face-still.py -- --glb actor.glb --out face.png --resolution 512

claimScope: a visual preview for recipe-graph humanoid node changes.
notEvidenceFor: clinical accuracy, Quest readiness, or avatar quality.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def argv_map() -> dict[str, str]:
    raw = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out: dict[str, str] = {}
    i = 0
    while i < len(raw):
        if raw[i].startswith("--") and i + 1 < len(raw):
            out[raw[i][2:]] = raw[i + 1]
            i += 2
        else:
            i += 1
    return out


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in list(bpy.data.meshes):
        bpy.data.meshes.remove(block)
    for block in list(bpy.data.materials):
        bpy.data.materials.remove(block)
    for block in list(bpy.data.images):
        if block.users == 0:
            bpy.data.images.remove(block)


def mesh_vertices() -> list[Vector]:
    vertices: list[Vector] = []
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        # Importer helper (unit Icosphere at the origin) is not subject geometry.
        if obj.hide_render or obj.name.startswith("Icosphere"):
            continue
        vertices.extend(obj.matrix_world @ vertex.co for vertex in obj.data.vertices)
    if not vertices:
        raise RuntimeError("no mesh")
    return vertices


def setup_world_light() -> None:
    world = bpy.data.worlds.new("Studio")
    bpy.context.scene.world = world
    world.use_nodes = True
    nodes = world.node_tree.nodes
    links = world.node_tree.links
    nodes.clear()
    bg = nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.72, 0.74, 0.76, 1.0)
    bg.inputs["Strength"].default_value = 1.0
    out = nodes.new("ShaderNodeOutputWorld")
    links.new(bg.outputs["Background"], out.inputs["Surface"])

    def area(name: str, loc: Vector, energy: float, size: float) -> None:
        light_data = bpy.data.lights.new(name=name, type="AREA")
        light_data.energy = energy
        light_data.size = size
        light_obj = bpy.data.objects.new(name, light_data)
        bpy.context.collection.objects.link(light_obj)
        light_obj.location = loc
        direction = Vector((0, 0, 0.5)) - loc
        light_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    area("Key", Vector((2.5, -2.8, 2.4)), 250, 2.0)
    area("Fill", Vector((-2.2, -1.5, 1.6)), 80, 2.5)
    area("Rim", Vector((0.2, 2.5, 2.0)), 60, 1.5)


def setup_camera(center: Vector, distance: float, azimuth_deg: float = 0.0) -> None:
    cam_data = bpy.data.cameras.new("FaceCam")
    cam_data.lens = 50
    cam_data.clip_start = 0.01
    cam_data.clip_end = 100.0
    cam = bpy.data.objects.new("FaceCam", cam_data)
    bpy.context.collection.objects.link(cam)
    elev = math.radians(5.0)
    azim = math.radians(azimuth_deg)
    # Azimuth 0: camera on -Y looking +Y, matching the pack renderer's convention.
    offset = Vector((
        distance * math.cos(elev) * math.sin(azim),
        -distance * math.cos(elev) * math.cos(azim),
        distance * math.sin(elev),
    ))
    cam.location = center + offset
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam


def render_view(out_path: Path, resolution: int) -> None:
    scene = bpy.context.scene
    engines = {entry.identifier for entry in scene.render.bl_rna.properties["engine"].enum_items}
    if "BLENDER_EEVEE_NEXT" in engines:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
    elif "BLENDER_EEVEE" in engines:
        scene.render.engine = "BLENDER_EEVEE"
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 32
    scene.render.resolution_x = resolution
    scene.render.resolution_y = resolution
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.film_transparent = False
    scene.render.filepath = str(out_path)
    bpy.ops.render.render(write_still=True)


def main() -> None:
    args = argv_map()
    glb = args.get("glb")
    out = args.get("out")
    resolution = int(args.get("resolution", "512"))
    if not glb or not out:
        raise SystemExit("need --glb and --out")
    out_path = Path(out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    clear_scene()
    bpy.ops.import_scene.gltf(filepath=glb)
    bpy.context.view_layer.update()
    vertices = mesh_vertices()
    min_z = min(vertex.z for vertex in vertices)
    max_z = max(vertex.z for vertex in vertices)
    stature = max_z - min_z
    if stature <= 0.0:
        raise RuntimeError("zero-height mesh")
    band_floor = max_z - 0.13 * stature
    band = [vertex for vertex in vertices if vertex.z >= band_floor]
    if not band:
        raise RuntimeError("empty head band")
    band_min_z = min(vertex.z for vertex in band)
    band_max_z = max(vertex.z for vertex in band)
    band_span = band_max_z - band_min_z
    if band_span <= 0.0:
        raise RuntimeError("zero-height head band")
    center = Vector((
        sum(vertex.x for vertex in band) / len(band),
        sum(vertex.y for vertex in band) / len(band),
        (band_min_z + band_max_z) * 0.5,
    ))
    # Square output with sensor_fit AUTO spans the 36 mm sensor width. Set the
    # distance so the vertical head-band span occupies approximately 70%.
    vertical_fov = 2.0 * math.atan(36.0 / (2.0 * 50.0))  # square output, sensor_fit AUTO -> 36 mm
    distance = band_span / (0.70 * 2.0 * math.tan(vertical_fov * 0.5))
    setup_world_light()
    setup_camera(center, distance, float(args.get("azimuth-deg", "0")))
    render_view(out_path, resolution)
    print(
        "FACE_FRAMING "
        f"band_z_range=[{band_min_z:.6f},{band_max_z:.6f}] "
        f"center=[{center.x:.6f},{center.y:.6f},{center.z:.6f}] "
        f"distance={distance:.6f} band_vertices={len(band)}"
    )


if __name__ == "__main__":
    main()
