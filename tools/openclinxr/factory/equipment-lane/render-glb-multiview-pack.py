"""Render a clean 4-view TRELLIS pack from a GLB (no HUD / labels).

Views (canonical pack names):
  front.png, side.png, three_quarter_left.png, three_quarter_right.png

Usage:
  blender --background --python tools/openclinxr/factory/equipment-lane/render-glb-multiview-pack.py -- \\
    --glb path/to/model.glb --out-dir path/to/pack --resolution 1024

With --preset six_cardinal_oblique the historical radius (extent * 2.15)
wins over a --freeze-in radius, as before K1; pass the valuless
--freeze-radius-wins to let the freeze radius win instead.

claimScope: multi-view conditioning inputs for TRELLIS Metal bake.
notEvidenceFor: clinical accuracy, Quest readiness, TRELLIS quality.
"""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector


def argv_map() -> dict[str, str]:
    raw = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out: dict[str, str] = {}
    i = 0
    while i < len(raw):
        if raw[i].startswith("--"):
            # Valueless flags (--interior) read as "true" instead of eating the next token.
            if i + 1 < len(raw) and not raw[i + 1].startswith("--"):
                out[raw[i][2:]] = raw[i + 1]
                i += 2
            else:
                out[raw[i][2:]] = "true"
                i += 1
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


def mesh_bounds() -> tuple[Vector, Vector]:
    mins = Vector((math.inf, math.inf, math.inf))
    maxs = Vector((-math.inf, -math.inf, -math.inf))
    n = 0
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        # Importer helpers are not subject geometry: Blender's glTF importer
        # adds a unit Icosphere (bone custom-shape placeholder, radius 1 m at
        # the origin) that inflated every humanoid pack's bounds to ~2.7 m,
        # framing the person tiny in the top half (G2-3). Hidden objects are
        # likewise not part of the subject.
        if obj.hide_render or obj.name.startswith("Icosphere"):
            continue
        mw = obj.matrix_world
        for v in obj.data.vertices:
            w = mw @ v.co
            for i in range(3):
                mins[i] = min(mins[i], w[i])
                maxs[i] = max(maxs[i], w[i])
            n += 1
    if n == 0:
        raise RuntimeError("no mesh")
    return mins, maxs


def normalize_mesh_extent(target_center: Vector, target_extent: float) -> None:
    """Uniformly fit imported geometry to a frozen control extent and center.

    Generator backends export arbitrary coordinate scales. This render-only transform
    keeps the frozen control camera/lens meaningful without changing source GLB bytes.
    """
    mins, maxs = mesh_bounds()
    source_center = (mins + maxs) * 0.5
    source_extent = max((maxs - mins).x, (maxs - mins).y, (maxs - mins).z)
    if source_extent <= 0.0:
        raise RuntimeError("cannot normalize zero-extent mesh")
    scale = target_extent / source_extent
    transform = (
        Matrix.Translation(target_center)
        @ Matrix.Diagonal((scale, scale, scale, 1.0))
        @ Matrix.Translation(-source_center)
    )
    for obj in [candidate for candidate in bpy.data.objects if candidate.type == "MESH"]:
        obj.data.transform(obj.matrix_world)
        obj.matrix_world = Matrix.Identity(4)
        obj.data.transform(transform)
        obj.data.update()
    bpy.context.view_layer.update()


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

    # Key + fill + rim area lights
    def area(name: str, loc: Vector, energy: float, size: float) -> None:
        light_data = bpy.data.lights.new(name=name, type="AREA")
        light_data.energy = energy
        light_data.size = size
        light_obj = bpy.data.objects.new(name, light_data)
        bpy.context.collection.objects.link(light_obj)
        light_obj.location = loc
        # aim at origin
        direction = Vector((0, 0, 0.5)) - loc
        light_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    area("Key", Vector((2.5, -2.8, 2.4)), 250, 2.0)
    area("Fill", Vector((-2.2, -1.5, 1.6)), 80, 2.5)
    area("Rim", Vector((0.2, 2.5, 2.0)), 60, 1.5)


def apply_material_mode(mode: str) -> None:
    """Optionally replace imported materials for geometry-only diagnosis."""
    if mode == "source":
        return
    if mode != "clay":
        raise ValueError(f"unknown material mode: {mode}")
    material = bpy.data.materials.new("DiagnosticClay")
    material.diffuse_color = (0.42, 0.45, 0.48, 1.0)
    material.use_nodes = True
    principled = material.node_tree.nodes.get("Principled BSDF")
    if principled is None:
        raise RuntimeError("diagnostic clay material has no Principled BSDF")
    principled.inputs["Base Color"].default_value = (0.42, 0.45, 0.48, 1.0)
    principled.inputs["Metallic"].default_value = 0.0
    principled.inputs["Roughness"].default_value = 0.72
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        obj.data.materials.clear()
        obj.data.materials.append(material)


def setup_camera(center: Vector, radius: float, elev_deg: float, azim_deg: float) -> bpy.types.Object:
    cam_data = bpy.data.cameras.new("PackCam")
    cam_data.lens = 50
    cam_data.clip_start = 0.01
    cam_data.clip_end = 100.0
    cam = bpy.data.objects.new("PackCam", cam_data)
    bpy.context.collection.objects.link(cam)
    elev = math.radians(elev_deg)
    azim = math.radians(azim_deg)
    # Blender: +Y forward-ish for product shots; orbit around center
    offset = Vector(
        (
            radius * math.cos(elev) * math.sin(azim),
            -radius * math.cos(elev) * math.cos(azim),
            radius * math.sin(elev),
        )
    )
    cam.location = center + offset
    direction = center - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    return cam


def is_door_name(name: str) -> bool:
    """Whole-token door match (K2-3): `door` must be a whole name token
    (split on non-alphanumerics), so `indoor`/`outdoor`/`doorframe` never
    match while `openclinxr_door_casing_jamb_left_mesh` does."""
    return "door" in re.split(r"[^a-z0-9]+", name.lower())


def _door_bounds() -> tuple[Vector, Vector] | None:
    """Combined bounds of every visible mesh whose name carries the door.

    The view is picked from the room GLB's own data (J2-5): door leaf/casing
    objects by name, never literal room coordinates. Returns None when the
    GLB holds no door-named geometry.
    """
    door_mins = Vector((math.inf, math.inf, math.inf))
    door_maxs = Vector((-math.inf, -math.inf, -math.inf))
    found = False
    for obj in bpy.data.objects:
        if obj.type != "MESH" or obj.hide_render:
            continue
        if not is_door_name(obj.name):
            continue
        found = True
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            for i in range(3):
                door_mins[i] = min(door_mins[i], world[i])
                door_maxs[i] = max(door_maxs[i], world[i])
    if not found:
        return None
    return door_mins, door_maxs


def setup_interior_camera(mins: Vector, maxs: Vector) -> bpy.types.Object:
    """Interior camera from the room's own data (J2-5).

    Stands in the inset corner farthest from the door (eye height, ~62% of
    the room height) and looks at the door centre, low enough to keep the
    floor in frame — the learner's first view into the room, not an empty
    corner. Rooms whose GLB holds no door keep the G2-3 diagonal corner
    view. NOTE (J2-5, verified on ob_triage_room_v1): the room GLB holds
    shell + door only — its exam-table/handwash "signage" nodes are empty
    markers, so there is no bed or exam-table geometry in the file to frame;
    furniture is composed by the app's station environment at play time,
    which this path+view still API cannot reach (see J2 RESULT).
    """
    cam_data = bpy.data.cameras.new("InteriorCam")
    cam_data.lens = 35
    cam_data.clip_start = 0.01
    cam_data.clip_end = 100.0
    cam = bpy.data.objects.new("InteriorCam", cam_data)
    bpy.context.collection.objects.link(cam)
    size = maxs - mins
    door = _door_bounds()
    if door is not None:
        door_mins, door_maxs = door
        door_centre = (door_mins + door_maxs) * 0.5
        eye_z = mins.z + 0.62 * size.z
        corners = [
            Vector((mins.x + 0.10 * size.x, mins.y + 0.10 * size.y, eye_z)),
            Vector((mins.x + 0.90 * size.x, mins.y + 0.10 * size.y, eye_z)),
            Vector((mins.x + 0.10 * size.x, mins.y + 0.90 * size.y, eye_z)),
            Vector((mins.x + 0.90 * size.x, mins.y + 0.90 * size.y, eye_z)),
        ]
        cam.location = max(
            corners,
            key=lambda c: (c.x - door_centre.x) ** 2 + (c.y - door_centre.y) ** 2,
        )
        target = Vector((door_centre.x, door_centre.y, mins.z + 0.40 * size.z))
        print(json.dumps({
            "interiorCamera": {
                "mode": "door_framed",
                "camera": [round(v, 3) for v in cam.location],
                "target": [round(v, 3) for v in target],
                "doorCentre": [round(v, 3) for v in door_centre],
            }
        }))
    else:
        cam.location = Vector((mins.x + 0.12 * size.x, mins.y + 0.12 * size.y, mins.z + 0.55 * size.z))
        target = Vector((mins.x + 0.62 * size.x, mins.y + 0.62 * size.y, mins.z + 0.42 * size.z))
        print(json.dumps({
            "interiorCamera": {
                "mode": "corner_fallback_no_door",
                "camera": [round(v, 3) for v in cam.location],
                "target": [round(v, 3) for v in target],
            }
        }))
    direction = target - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    return cam


def render_view(out_path: Path, resolution: int, transparent: bool = False) -> None:
    scene = bpy.context.scene
    # Prefer EEVEE (Blender 5.1 enum is BLENDER_EEVEE; some builds expose EEVEE_NEXT).
    engines = {e.identifier for e in scene.render.bl_rna.properties["engine"].enum_items}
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
    scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    scene.render.film_transparent = transparent
    scene.render.filepath = str(out_path)
    bpy.ops.render.render(write_still=True)


def main() -> None:
    args = argv_map()
    glb = args.get("glb")
    out_dir = args.get("out-dir")
    resolution = int(args.get("resolution", "1024"))
    transparent = args.get("transparent", "false").lower() in {"1", "true", "yes"}
    if not glb or not out_dir:
        raise SystemExit("need --glb and --out-dir")
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    clear_scene()
    bpy.ops.import_scene.gltf(filepath=glb)
    material_mode = args.get("material-mode", "source")
    apply_material_mode(material_mode)
    bpy.context.view_layer.update()
    mins, maxs = mesh_bounds()
    size = maxs - mins
    center = (mins + maxs) * 0.5
    # Lift feet to z≈0 visual ground is optional; center on subject
    extent = max(size.x, size.y, size.z)
    radius = extent * 1.85
    freeze_in = args.get("freeze-in")
    freeze_out = args.get("freeze-out")
    if freeze_in:
        freeze = json.loads(Path(freeze_in).read_text(encoding="utf-8"))
        center = Vector((float(freeze["center"][0]), float(freeze["center"][1]), float(freeze["center"][2])))
        radius = float(freeze["radius"])
        normalize_extent = args.get("normalize-extent")
        if normalize_extent:
            normalize_mesh_extent(center, float(normalize_extent))
            mins, maxs = mesh_bounds()
            size = maxs - mins
            extent = max(size.x, size.y, size.z)
    if freeze_out:
        Path(freeze_out).write_text(
            json.dumps(
                {
                    "center": [center.x, center.y, center.z],
                    "radius": radius,
                    "elevDeg": 14.0,
                    "azimDeg": 40.0,
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )

    setup_world_light()

    # Azimuth: 0 = front (looking toward −Y), +azim = right, −azim = left.
    # elev: + = above horizon, − = below (underside / bottom).
    only_view = args.get("only-view")
    preset = args.get("preset", "standard4")
    if preset == "six_cardinal_oblique":
        # Operator request: top, left, right, bottom, ¾ top+left+front, ¾ bottom+right+back.
        # Slight elev on L/R keeps horizon context; bottom is steep under-look.
        views = [
            ("top.png", 88.0, 0.0),
            ("left.png", 8.0, -90.0),
            ("right.png", 8.0, 90.0),
            ("bottom.png", -78.0, 180.0),
            ("three_quarter_top_left_front.png", 42.0, -38.0),
            ("three_quarter_bottom_right_back.png", -32.0, 145.0),
        ]
        # K3 (reviews/K1 FIX 4-scope): six-cardinal packs historically used
        # extent * 2.15 even under --freeze-in (the freeze frame supplied
        # centre/extent only). K1 made the freeze radius win for every
        # freeze pack, reframing all six-cardinal packs. Restored: the
        # historical radius wins unless the caller opts in with the
        # valuless --freeze-radius-wins flag (K1 shoe sheets did).
        if not args.get("freeze-radius-wins"):
            radius = extent * 2.15  # extra room for extreme elev
    else:
        # Canonical TRELLIS pack (front / side / ¾L / ¾R)
        views = [
            ("front.png", 12.0, 0.0),
            ("side.png", 10.0, 90.0),
            ("three_quarter_left.png", 14.0, -40.0),
            ("three_quarter_right.png", 14.0, 40.0),
        ]
    # Optional interior view (rooms): --interior writes interior.png from
    # inside the bounds instead of the grey exterior block (G2-3).
    with_interior = args.get("interior", "false").lower() in {"1", "true", "yes"}
    if only_view and only_view != "interior.png":
        views = [v for v in views if v[0] == only_view]
        if not views:
            raise SystemExit(f"unknown --only-view {only_view}")
    elif only_view == "interior.png":
        views = []
        with_interior = True
    if with_interior:
        views = [*views, ("interior.png", None, None)]
    written: list[dict] = []
    for name, elev, azim in views:
        # remove previous camera
        for obj in list(bpy.data.objects):
            if obj.type == "CAMERA":
                bpy.data.objects.remove(obj, do_unlink=True)
        if elev is None:
            setup_interior_camera(mins, maxs)
        else:
            setup_camera(center, radius, elev, azim)
        path = out / name
        render_view(path, resolution, transparent=transparent)
        written.append(
            {
                "view": name,
                "path": str(path),
                "bytes": path.stat().st_size,
                "elevDeg": elev,
                "azimDeg": azim,
            }
        )
        print(json.dumps({"rendered": name, "bytes": path.stat().st_size, "elev": elev, "azim": azim}))

    report = {
        "glb": glb,
        "outDir": str(out),
        "preset": preset,
        "resolution": resolution,
        "transparent": transparent,
        "materialMode": material_mode,
        "center": [center.x, center.y, center.z],
        "extentM": extent,
        "radiusM": radius,
        "freezeRadiusWins": bool(args.get("freeze-radius-wins")),
        "views": written,
        "claimScope": "clean_multiview_pack_for_trellis_conditioning",
        "notEvidenceFor": ["clinical_accuracy", "quest_readiness", "trellis_quality"],
    }
    (out / "pack-manifest.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"ok": True, "views": len(written), "outDir": str(out)}))


if __name__ == "__main__":
    main()
