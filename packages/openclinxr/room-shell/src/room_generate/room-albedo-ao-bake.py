#!/usr/bin/env python3
"""
Room albedo+AO bake for shipped environment GLBs (issue-345, MADR 0056 item 1; #537).

Every shipped room carried zero textured materials and zero lights (measured
2026-08-12: infinigen-ed-exam-bay.glb 440 tris / 3 mats / 0 textured;
ed-exam-bay-shell.glb 492 tris / 15 mats / 0 textured). This is the
highest-leverage MADR 0056 item and it has a PROVEN path in this repo:

  #343 established that Blender 5.1's glTF exporter does NOT bake a procedural
  node tree (flat [1,1,1,1] on export), while an explicit Cycles bake DOES
  produce a baseColorTexture that survives export. Mechanism used here: bake to
  a packed image, wire Image Texture -> BSDF Base Color, export GLB.

Bake target: albedo with ambient occlusion folded in. The room is a closed
shell, so the bake light is placed INSIDE it. #537: a single AREA light 25 cm
below the ceiling left walls/floor near-black (shipped wall meanL 13.0, floor
1.7) while the ceiling sat at 254.8 — placement/distribution defect, not a
missing wattage knob. Remedy: a mid-room POINT fill (hits walls + floor) plus
a dimmer near-ceiling AREA key (keeps soft penumbra without owning the budget).

Re-bake of an already-baked GLB must restore a bright Base Color before the
COLOR pass — otherwise DIFFUSE multiplies the cave mud by the new lighting and
stays dark. Prior openclinxr_room_bake_* links are disconnected for the bake.

#641: floor meshes ship a collapsed ACTIVE UV layer (peds-fever: 30/48 zero-area
triangles) so the bake writes almost nothing — black floors in all 14 rooms.
`ensure_uv` now prefers an existing non-degenerate layer, removes degenerate
layers (the exporter writes layer ORDER, not active-first), and floor surfaces
bake at 4096 (the largest surface; 1024 compresses to ~30 KB and 2048 to ~81 KB,
both below the shipped-bank detail floor). Walls/ceiling keep the caller's
--resolution.

Per-material meanL is measured on the baked image BEFORE glTF export and
written to --means-log (#537 clause 1). Docstring 0.95/0.87 are a disputed
historical probe, not a bake target.

Deterministic: same input GLB + fixed parameters -> same output. No LLM in the
path (D1). No light nodes ship in the GLB (probe lights deleted before
export). Triangle count is untouched — the bake only replaces material colours.

Usage (inside Blender 5.1 headless):
  blender --background --python room-albedo-ao-bake.py -- \\
    --input <room.glb> --output <baked.glb> [--resolution 1024] \\
    [--means-log <path>] [--room-name <file.glb>] [--device auto|metal|cpu]

Cycles device (default auto): Metal when a METAL Cycles device exists, CPU
otherwise. Explicit metal fails closed when no METAL device exists; the
pattern mirrors room-occlusion-bake.py setup_scene (per-process Blender
preferences only, no global mutation).

Exit 0 on success; non-zero with a printed error on any bake failure (the input
GLB is never modified in place).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
from typing import Dict, List, Optional, Tuple

import bpy
from mathutils import Vector

_BLENDER_DUP_SUFFIX = re.compile(r"\.\d+$")

# Track bake-image names allocated in THIS run so two materials sharing a base name
# (e.g. `shader_plaster.010` walls + `shader_plaster.030` ceiling) do not collide on
# the stripped name — the second bake would overwrite the first and the first material
# would export without a baseColorTexture (measured 2026-08-28 on the ED re-bake).
_BAKE_IMAGE_NAMES_USED: set = set()

# lighting_design rig consumer: lighting-rig.py writes this report schema;
# the bake accepts the RIG JSON (not the report) via --rig-json.
LIGHTING_RIG_SCHEMA_VERSION = "openclinxr.lighting-rig.v1"

RIG_BLENDER_TYPE = {"point": "POINT", "area": "AREA", "directional": "SUN"}


def link_bake_object(obj) -> None:
    """Link a bake-created object so the render includes it.

    bpy.context.collection is the context collection at open_mainfile time,
    which may not be in the view layer — objects linked there render nothing
    (measured: probe card linked that way reports `in view layer: False` and
    moves 0 pixels). The active layer collection's collection is always in the
    view layer. Fail closed: raise if the link still leaves the object outside
    the view layer.

    S1 measured root cause (2026-09-27, Blender 5.1.1, ward-finish-chain
    seed-205 extract path): the link itself always succeeded — neither
    clear_scene() nor the glTF import leaves the active layer collection
    excluded (diagnostic dump shows exclude=False throughout and the object
    present in the collection right after link). The guard fired because
    `view_layer.objects` is stale immediately after
    `collection.objects.link()` until `view_layer.update()` runs: membership
    reads False with no update and True after it on the same linked object.
    So sync the view layer before the membership check. The check itself is
    load-bearing — do not remove or loosen it.
    """
    bpy.context.view_layer.active_layer_collection.collection.objects.link(obj)
    bpy.context.view_layer.update()
    if obj.name not in bpy.context.view_layer.objects:
        raise RuntimeError(f"bake object {obj.name!r} not in view layer after link")

# Indoor comfort cap enforced on rig energies before use as bake probe lights.
RIG_MAX_ENERGY = 500.0


def load_lighting_rig(path: str) -> List[Dict[str, object]]:
    """Load rig lights from a lighting_design rig JSON (validated, fail closed)."""
    with open(path, "r", encoding="utf8") as fh:
        rig = json.load(fh)
    if not isinstance(rig, dict) or rig.get("schemaVersion") != LIGHTING_RIG_SCHEMA_VERSION:
        raise ValueError(f"unsupported lighting rig schema in {path}")
    lights = rig.get("lights")
    if not isinstance(lights, list) or len(lights) == 0:
        raise ValueError(f"lighting rig has no lights: {path}")
    out: List[Dict[str, object]] = []
    for light in lights:
        if not isinstance(light, dict):
            raise ValueError("rig light must be an object")
        kind = str(light.get("type"))
        if kind not in RIG_BLENDER_TYPE:
            raise ValueError(f"unknown rig light type {kind!r}")
        pos = light.get("position")
        if not isinstance(pos, list) or len(pos) != 3 or not all(isinstance(v, (int, float)) for v in pos):
            raise ValueError(f"rig light {light.get('name')!r} has bad position")
        energy = light.get("energy")
        if not isinstance(energy, (int, float)) or not (0 < float(energy) <= RIG_MAX_ENERGY):
            raise ValueError(f"rig light {light.get('name')!r} energy {energy!r} outside indoor range")
        out.append(light)
    return out


def place_rig_probe_lights(rig_lights: List[Dict[str, object]]) -> None:
    """Probe lights from the lighting_design rig (deleted before export)."""
    for entry in rig_lights:
        name = f"openclinxr_room_bake_rig_{entry.get('name')}"
        blender_type = RIG_BLENDER_TYPE[str(entry.get("type"))]
        data = bpy.data.lights.new(name, type=blender_type)
        obj = bpy.data.objects.new(name, data)
        link_bake_object(obj)
        pos = entry["position"]
        assert isinstance(pos, list)
        obj.location = (float(pos[0]), float(pos[1]), float(pos[2]))
        if blender_type == "SUN":
            target = entry.get("target")
            if isinstance(target, list) and len(target) == 3:
                dx = float(target[0]) - float(pos[0])
                dy = float(target[1]) - float(pos[1])
                dz = float(target[2]) - float(pos[2])
                obj.rotation_euler = (
                    math.atan2(math.hypot(dx, dy), -dz) if dz != 0 else 0.0,
                    0.0,
                    math.atan2(dy, dx) - math.pi / 2.0,
                )
        size = entry.get("size")
        if blender_type == "AREA" and isinstance(size, (int, float)) and float(size) > 0:
            data.size = float(size)
            data.size_y = float(size)
        data.energy = float(entry["energy"])
    print(f"[room-bake] probe lights from lighting rig: {len(rig_lights)}")


# Finish-pipeline flat materials (room_clinic_finish compose.py paints these
# flat: walls stay flat while only ceiling/floor/door/troffer carry texture).
# A DIFFUSE bake over the flat wall bakes room lighting into the albedo and
# the runtime light then darkens it twice; the vinyl cove and T-bar flats
# bake to near-black in their shadow slots while the reference reads flat
# medium/light gray. These materials keep their flat Base Color: no bake
# image, no texture link. Gated on the exact finish-pipeline material name
# so the shared bank pipeline (shader_plaster etc.) is unaffected.
FINISH_FLAT_SKIP_MATERIALS = ("openclinxr_finish_wall", "openclinxr_finish_cove", "openclinxr_finish_tbar",
                                "openclinxr_finish_tbar_edge", "openclinxr_finish_troffer_frame")
# Shell skirting ships a pinned matte vinyl grey (shell_bake_skirting: flat
# Base Color scalar, no albedo image). The lit DIFFUSE rebake below would bake
# shading into that flat -- the same defect class the finish flats skip for
# (measured: bake lighting turns vinyl-cove flats near-black) -- so it skips
# the same way and the calibrated grey ships untouched (AO still applies).
SHELL_FLAT_SKIP_MATERIALS = ("shell_bake_skirting",)
# Textured shell-bake materials (shell_bake_wall/floor/trim/ceiling/other:
# every shell_bake_* role EXCEPT the flat skirting above) ship a COLOR-only
# baked albedo image wired as Base Color by bake_shell_materials.py. The lit
# DIFFUSE re-bake below must not touch them: with --restore-albedo defaulting
# True, restore_bright_albedo() disconnects the COLOR-only albedo image and
# the pass then bakes DIRECT+INDIRECT+COLOR over a flat, which (a) discards
# Infinigen's wall/floor/trim/ceiling textures entirely and (b) folds the hot
# bake rig into the albedo so the runtime lights it a second time (measured
# 2026-09-29 on the uncalibrated chain: wall box 226.8 vs v2 ref 203.6).
# They skip the bake op the way the flats do and keep their COLOR image
# wired. Contact AO still comes from the separate room-occlusion-bake.py
# pass, whose own skip list covers only shell_bake_skirting, so these
# materials keep their AO wiring there. Prefix-gated (not name-listed) so a
# new textured shell role is safe by default; the shared bank pipeline
# (shader_plaster etc.) never carries this prefix and is unaffected.
SHELL_BAKE_PREFIX = "shell_bake_"


def bake_image_name_for_material(mat: bpy.types.Material, surface: str = "") -> str:
    """One albedo image per material, tagged with the surface role.

    Urgent-care walls and the ceiling are both `shader_plaster` and previously
    reused one `openclinxr_room_bake_shader_plaster` image, so the wall slot
    overwrote the ceiling. The `surface_<role>_` token is what the harness
    scorer reads before the plaster/ceiling name rule.
    """
    base = _BLENDER_DUP_SUFFIX.sub("", mat.name)
    role = surface if surface in ("wall", "floor", "ceiling") else "other"
    candidate = f"openclinxr_room_bake_surface_{role}_{base}"
    if candidate in _BAKE_IMAGE_NAMES_USED:
        candidate = f"openclinxr_room_bake_surface_{role}_{mat.name}"
    _BAKE_IMAGE_NAMES_USED.add(candidate)
    return candidate


def _argv_after_double_dash() -> List[str]:
    if "--" in sys.argv:
        return sys.argv[sys.argv.index("--") + 1 :]
    return sys.argv[1:]


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    for block in (bpy.data.materials, bpy.data.images, bpy.data.meshes, bpy.data.lights):
        for item in list(block):
            try:
                block.remove(item)
            except Exception:
                pass


def scene_bbox() -> Dict[str, float]:
    """World-space AABB over all mesh objects (Z-up room: floor z=minZ, ceiling z=maxZ)."""
    mins = [math.inf] * 3
    maxs = [-math.inf] * 3
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mx = obj.matrix_world
        for corner in obj.bound_box:
            w = mx @ Vector(corner)
            for i in range(3):
                mins[i] = min(mins[i], w[i])
                maxs[i] = max(maxs[i], w[i])
    return {
        "minX": mins[0], "minY": mins[1], "minZ": mins[2],
        "maxX": maxs[0], "maxY": maxs[1], "maxZ": maxs[2],
    }


def find_bsdf(mat: bpy.types.Material):
    tree = mat.node_tree
    if tree is None:
        return None
    for node in tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    return None


def non_degenerate_uv_fraction(mesh: bpy.types.Mesh) -> float:
    """Fraction of loop triangles with non-zero UV area on the ACTIVE layer.

    Cycles DIFFUSE bake writes nothing to degenerate UV triangles, so a layer
    whose triangles have zero UV area bakes black. #641 measured the shipped
    floor layer at 30/48 degenerate (median UV area 0) while walls (0/48)
    baked bright — the bake is only as good as the layer it writes into.
    """
    layer = mesh.uv_layers.active
    if layer is None:
        return 0.0
    mesh.calc_loop_triangles()
    total = 0
    ok = 0
    for tri in mesh.loop_triangles:
        uvs = [layer.data[l].uv for l in tri.loops]
        area = abs(
            (uvs[1][0] - uvs[0][0]) * (uvs[2][1] - uvs[0][1])
            - (uvs[1][1] - uvs[0][1]) * (uvs[2][0] - uvs[0][0])
        )
        total += 1
        if area > 1e-6:
            ok += 1
    return ok / total if total else 0.0


def uv_layers_referenced_by_materials(mesh_obj: bpy.types.Object) -> set:
    """UV layer names wired into the object's materials via UV Map nodes.

    The S2 shell bake samples albedo through ALB_<role> and normal/roughness
    through the shared BAKE_UV atlas with explicit UV Map links; the glTF
    import preserves those links (UV Map nodes survive the round trip, layer
    names do not). Deleting such a layer orphans the image baked for it:
    measured on the seed-205 ward bake, the wall/trim BAKE_UV islands are
    majority-degenerate slivers, so the <0.5 rule below deleted the layer and
    normal/roughness collapsed onto the albedo UV set (dark faceted walls,
    chrome-streaked trim at runtime). Referenced layers are never deleted.
    Raw procedural materials (the #641 floors) carry no UV Map nodes, so the
    #641 prune behaviour is unchanged for them.
    """
    names = set()
    try:
        mats = mesh_obj.data.materials
    except Exception:
        return names
    return referenced_by_material_list(list(mats))


def referenced_by_material_list(mats) -> set:
    """Subset of `referenced` collection working on a material list."""
    names = set()
    for mat in mats:
        if mat is None or not mat.use_nodes or mat.node_tree is None:
            continue
        for node in mat.node_tree.nodes:
            try:
                if node.type == "UVMAP" and node.uv_map:
                    names.add(node.uv_map)
                elif node.type == "NORMAL_MAP" and node.uv_map:
                    names.add(node.uv_map)
            except Exception:
                continue
    return names


def box_project_active(mesh_obj: bpy.types.Object) -> None:
    """Box-project the mesh's ACTIVE UV layer (deterministic settings).

    Cube instead of Smart UV Project, same defect class as the S2 shell
    bake: smart-project's packer collapses large flat faces to zero UV area
    on ward-shell geometry (measured seed 205: 94% of wall+trim loop-tris
    degenerate under smart, 8% under cube), and a collapsed rebake layer
    bakes nothing. Planar projection along each face's dominant axis cannot
    collapse a flat quad. Pure function of face geometry, no RNG."""
    bpy.ops.object.select_all(action="DESELECT")
    mesh_obj.select_set(True)
    bpy.context.view_layer.objects.active = mesh_obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    try:
        bpy.ops.uv.cube_project(cube_size=1.0, correct_aspect=True,
                                clip_to_bounds=False, scale_to_bounds=True)
    except TypeError:
        bpy.ops.uv.cube_project()
    bpy.ops.object.mode_set(mode="OBJECT")


# Bake-layout layer appended when no surviving layer is healthy enough to
# bake into. One fixed name so every mesh needing it agrees: a material
# shared across meshes gets a single UV Map link, which resolves per mesh.
REBAKE_UV_LAYER = "ALB_rebake"


def ensure_uv(mesh_obj: bpy.types.Object) -> str:
    """Bake-ready UVs: returns the name of the layer to bake into.

    #641: floor meshes shipped a collapsed active layer (peds-fever floor:
    32/56 verts at one point, 30/48 triangles zero-area) so the bake wrote
    almost nothing and the floor base-colour map came out black in all 14
    rooms. The mesh carried a full, non-degenerate second layer that the bake
    never used. Prefer an existing non-degenerate layer; REMOVE degenerate
    layers (the glTF exporter writes layer ORDER, not active-first, so a
    collapsed layer would still ship as TEXCOORD_0 and the runtime would keep
    sampling the black corner); box-project only when nothing survives.

    Layers referenced by material UV Map nodes (the S2 shell wiring) are
    never removed even when degenerate: the images baked for them stay
    valid. When nothing healthy survives, a fresh full-coverage layer is
    APPENDED (never deleting the referenced ones) and the bake goes there;
    the baked albedo is linked explicitly (see wire_textures_to_base_color),
    so layer order/active juggling cannot misroute it.
    """
    mesh = mesh_obj.data
    if mesh.uv_layers and len(mesh.uv_layers) > 0:
        referenced = uv_layers_referenced_by_materials(mesh_obj)
        for layer in list(mesh.uv_layers):
            mesh.uv_layers.active = layer
            if layer.name not in referenced and non_degenerate_uv_fraction(mesh) < 0.5:
                mesh.uv_layers.remove(layer)
        if mesh.uv_layers:
            mesh.uv_layers.active = mesh.uv_layers[0]
            if non_degenerate_uv_fraction(mesh) >= 0.5:
                return mesh.uv_layers[0].name
            if REBAKE_UV_LAYER not in [u.name for u in mesh.uv_layers]:
                mesh.uv_layers.new(name=REBAKE_UV_LAYER)
            mesh.uv_layers.active = mesh.uv_layers[REBAKE_UV_LAYER]
            box_project_active(mesh_obj)
            return REBAKE_UV_LAYER
    else:
        box_project_active(mesh_obj)
        return mesh.uv_layers.active.name


# Bake-layout layer choice per mesh (object name -> layer name), recorded by
# ensure_uv; per material (material name -> layer name), agreed in
# bake_materials. A material shared across meshes gets ONE UV Map link, which
# resolves per mesh by name -- so every mesh behind one material must agree.
BAKE_LAYER_BY_MESH: Dict[str, str] = {}
BAKE_LAYER_BY_MATERIAL: Dict[str, str] = {}


def agree_bake_layer_for_material(mat_name: str, mesh_names: List[str]) -> str | None:
    """One bake-layout layer name for every mesh carrying this material.

    Reads back the ensure_uv choices (pure function of each mesh's layers)
    and gives outliers a fresh layer under the agreed name, so the single
    UV Map link wire_textures_to_base_color adds resolves everywhere.
    In practice S2 role materials agree already (a role's meshes share one
    layout history); this is the fail-closed fallback. Returns the agreed
    name, or None when no mesh survived.
    """
    choices: Dict[str, str] = {}
    for mesh_name in mesh_names:
        if mesh_name in BAKE_LAYER_BY_MESH:
            choices[mesh_name] = BAKE_LAYER_BY_MESH[mesh_name]
    if not choices:
        return None
    counts: Dict[str, int] = {}
    for name in choices.values():
        counts[name] = counts.get(name, 0) + 1
    agreed = sorted(counts, key=lambda n: (-counts[n], n))[0]
    for mesh_name, name in choices.items():
        obj = bpy.data.objects.get(mesh_name)
        if obj is None or obj.type != "MESH":
            continue
        mesh = obj.data
        if name != agreed:
            existing = mesh.uv_layers.get(agreed)
            if existing is None:
                # Fresh layer carrying the agreed name: the material's single
                # UV Map link resolves per mesh by name. Only freshly created
                # layers are unwrapped -- never touch an existing layer's
                # content (it may back a referenced S2 atlas image).
                mesh.uv_layers.new(name=agreed)
                mesh.uv_layers.active = mesh.uv_layers[agreed]
                box_project_active(obj)
            else:
                mesh.uv_layers.active = existing
                referenced_here = referenced_by_material_list(list(mesh.materials))
                if non_degenerate_uv_fraction(mesh) < 0.5 and agreed not in referenced_here:
                    # Stale degenerate shell: drop and recreate so every mesh
                    # behind this material ends up with the same layer COUNT
                    # (a 2-layer mesh sharing a material with 3-layer meshes
                    # makes the exporter emit a duplicate material).
                    mesh.uv_layers.remove(existing)
                    mesh.uv_layers.new(name=agreed)
                    mesh.uv_layers.active = mesh.uv_layers[agreed]
                    box_project_active(obj)
                else:
                    print(f"[room-bake] WARN {mesh_name}: material {mat_name} bakes into "
                          f"existing layer {agreed} (ensure_uv chose {name})")
                    mesh.uv_layers.active = mesh.uv_layers[agreed]
        else:
            mesh.uv_layers.active = mesh.uv_layers[agreed]
        BAKE_LAYER_BY_MESH[mesh_name] = agreed
    # Uniform layer shape per material: drop unreferenced non-agreed layers
    # (their content is superseded by the rebake; normal/roughness live on
    # referenced layers, which are kept). A 2-layer mesh sharing a material
    # with 3-layer meshes otherwise makes the exporter emit a duplicate
    # material (measured: shell_bake_trim.001 on the casing alone).
    for mesh_name in choices:
        obj = bpy.data.objects.get(mesh_name)
        if obj is None or obj.type != "MESH":
            continue
        mesh = obj.data
        referenced_here = referenced_by_material_list(list(mesh.materials))
        for layer in list(mesh.uv_layers):
            if layer.name != agreed and layer.name not in referenced_here:
                mesh.uv_layers.remove(layer)
        mesh.uv_layers.active = mesh.uv_layers[agreed]
    BAKE_LAYER_BY_MATERIAL[mat_name] = agreed
    return agreed


def role_from_object_names(mesh_names: List[str]) -> str:
    """Infinigen node names (`bedroom_0/0.wall`) outrank a shared plaster material."""
    joined = " ".join(mesh_names).lower()
    if ".floor" in joined or "/floor" in joined:
        return "floor"
    if ".ceiling" in joined or "/ceiling" in joined:
        return "ceiling"
    if ".wall" in joined or "/wall" in joined:
        return "wall"
    return ""


def classify_surface(mat_name: str, mesh_names: List[str]) -> str:
    """wall | floor | ceiling | other — object role first, then material name."""
    role = role_from_object_names(mesh_names)
    if role:
        return role
    n = mat_name.lower()
    joined = " ".join(mesh_names).lower()
    if "plaster" in n or "ceiling" in n or "ceiling" in joined:
        return "ceiling"
    if "square_tile" in n or "floor" in n or "floor" in joined:
        return "floor"
    if (
        "hexagon" in n
        or "wall" in n
        or "marble" in n
        or "ceramic" in n
        or "wall" in joined
    ):
        return "wall"
    return "other"


def albedo_for_surface(surface: str) -> Tuple[float, float, float, float]:
    """Bright restored albedo for re-bake COLOR pass (prior bake maps are cave energy).

    Floor atlases often cover <1% of the image (black clear padding dominates the
    overall mean). Use a near-white floor albedo so a well-lit re-bake can still
    clear the directional floor gate on overall meanL.
    """
    if surface == "ceiling":
        return (0.94, 0.94, 0.92, 1.0)
    if surface == "floor":
        return (0.96, 0.95, 0.93, 1.0)
    if surface == "wall":
        return (0.90, 0.88, 0.84, 1.0)
    return (0.85, 0.85, 0.85, 1.0)


def restore_bright_albedo(mat: bpy.types.Material, surface: str) -> None:
    """Disconnect prior openclinxr_room_bake_* from Base Color; set bright factor.

    Re-baking COLOR through the shipped cave maps multiplies mud by lighting and
    cannot lift walls/floors (#537 refused loader-side amplify for the same reason).
    """
    if not mat.use_nodes or mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = find_bsdf(mat)
    if bsdf is None:
        return
    for link in list(bsdf.inputs["Base Color"].links):
        from_node = link.from_node
        nt.links.remove(link)
        if from_node and from_node.type == "TEX_IMAGE":
            img = from_node.image
            if img and img.name.startswith("openclinxr_room_bake_"):
                # Leave the node; bake target may reuse a fresh image of the same name.
                pass
    bsdf.inputs["Base Color"].default_value = albedo_for_surface(surface)


def resolve_albedo_device(requested: str, available_types: List[str]) -> str:
    """Pure backend selection for the albedo Cycles bake (no Blender dependency).

    Explicit `metal` fails closed when no METAL device exists (silently falling
    back to CPU would misreport the device the bake ran on); `auto` chooses
    Metal when available and CPU otherwise; anything else is rejected. The
    Blender-touching setup_scene() below applies the returned choice, so this
    function is unit-testable without Blender (stub bpy/mathutils and import).
    """
    if requested == "metal":
        if "METAL" not in available_types:
            raise RuntimeError("room albedo bake --device metal: no METAL Cycles device found")
        return "metal"
    if requested == "cpu":
        return "cpu"
    if requested == "auto":
        return "metal" if "METAL" in available_types else "cpu"
    raise RuntimeError(f"room albedo bake --device must be auto|metal|cpu (got {requested!r})")


def setup_scene(
    bbox: Dict[str, float],
    light_rig: str,
    rig_json: str = "",
    energy_mul: float = 1.0,
    samples: int = 32,
    floor_energy_mul: float | None = None,
    wall_contrast: float = 0.0,
    device: str = "auto",
) -> None:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    # Cycles device (same fail-closed pattern as room-occlusion-bake.py
    # setup_scene and bake_shell_materials.setup_bake_scene: silently falling
    # back to CPU would misreport the device this bake ran on). `auto` (the
    # default) chooses Metal when a METAL device exists and CPU otherwise, so
    # unchanged callers get the supported local GPU on compatible Macs and a
    # true CPU fallback elsewhere. Per-process Blender preferences only: the
    # background process exits after the bake, so no global Blender prefs or
    # environment are mutated.
    prefs = bpy.context.preferences.addons["cycles"].preferences
    if device in ("metal", "auto"):
        try:
            prefs.compute_device_type = "METAL"
            prefs.get_devices()
            available_types = [d.type for d in prefs.devices]
        except Exception:
            # Cycles builds without a METAL enum entry (e.g. Linux CUDA/OPTIX
            # builds) cannot probe Metal at all: explicit metal still fails
            # closed below; auto falls back to CPU.
            available_types = []
        chosen = resolve_albedo_device(device, available_types)
        if chosen == "metal":
            metal = [d for d in prefs.devices if d.type == "METAL"]
            for d in prefs.devices:
                d.use = d.type == "METAL"
            scene.cycles.device = "GPU"
            suffix = "->metal" if device == "auto" else ""
            print(f"[room-bake] device={device}{suffix} ({len(metal)} Metal device(s) enabled)")
        else:
            scene.cycles.device = "CPU"
            print("[room-bake] device=auto->cpu (no METAL Cycles device found)")
    elif device == "cpu":
        scene.cycles.device = "CPU"
    else:
        raise RuntimeError(f"room albedo bake --device must be auto|metal|cpu (got {device!r})")
    scene.cycles.samples = samples
    if hasattr(scene.cycles, "use_denoising"):
        scene.cycles.use_denoising = False
    scene.render.bake.margin = 4
    scene.render.bake.use_clear = True

    # World fill (low — interior lights are the key).
    world = bpy.data.worlds.get("World") or bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    bg = next((n for n in world.node_tree.nodes if n.type == "BACKGROUND"), None)
    if bg is None:
        bg = world.node_tree.nodes.new("ShaderNodeBackground")
        world.node_tree.links.new(
            bg.outputs["Background"],
            world.node_tree.nodes["World Output"].inputs["Surface"],
        )
    bg.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    bg.inputs["Strength"].default_value = 0.12

    span_x = bbox["maxX"] - bbox["minX"]
    span_y = bbox["maxY"] - bbox["minY"]
    span_z = max(0.5, bbox["maxZ"] - bbox["minZ"])
    span = max(1.0, min(span_x, span_y))
    cx = (bbox["minX"] + bbox["maxX"]) / 2.0
    cy = (bbox["minY"] + bbox["maxY"]) / 2.0
    cz = (bbox["minZ"] + bbox["maxZ"]) / 2.0
    energy_scale = (6.4 / span) * energy_mul

    if light_rig == "rig":
        # lighting_design consumer: probe lights come from the rig JSON
        # instead of hardcoded placement. Deleted before export like all
        # probe lights. Empty rig_json refuses (fail closed, no fallback).
        if not rig_json:
            raise ValueError("--light-rig rig requires --rig-json <rig.json>")
        place_rig_probe_lights(load_lighting_rig(rig_json))
        return

    if light_rig == "legacy":
        # Pre-#537: single AREA 25 cm below ceiling — control/falsifier path.
        key_data = bpy.data.lights.new("openclinxr_room_bake_key", type="AREA")
        key = bpy.data.objects.new("openclinxr_room_bake_key", key_data)
        link_bake_object(key)
        key.location = (cx, cy, bbox["maxZ"] - 0.25)
        key.rotation_euler = (0.0, 0.0, 0.0)
        key_data.size = 0.45 * span
        key_data.size_y = 0.45 * span
        key_data.energy = 110.0 * energy_scale
        print(f"[room-bake] light-rig=legacy key at z={bbox['maxZ'] - 0.25:.3f} energy={key_data.energy:.1f}")
        return

    # #537 distributed: two mid-room AREA softboxes (down + up), not a ceiling-
    # hugging key. Same total-order wattage as legacy (110 * scale) split across
    # the pair — placement/distribution, not an amplitude crank on the old lamp
    # (that path clips the ceiling before the floor lifts — clause 4).
    soft = 0.85 * span
    down_data = bpy.data.lights.new("openclinxr_room_bake_fill", type="AREA")
    down = bpy.data.objects.new("openclinxr_room_bake_fill", down_data)
    link_bake_object(down)
    down.location = (cx, cy, cz)
    down.rotation_euler = (0.0, 0.0, 0.0)  # emit −Z (toward floor)
    down_data.size = soft
    down_data.size_y = soft
    # Floor/walls are UV-sparse; they need strong mid-room irradiance. Ceiling
    # already saturates under a modest upward key — keep upE low (clause 4).
    # energy_mul scales the downward and wall lights only. The upward ceiling
    # key stays at full strength so the ceiling does not fall while the walls
    # and floor come off the clip and pick up shading.
    floor_mul = energy_mul if floor_energy_mul is None else floor_energy_mul
    floor_scale = (6.4 / span) * floor_mul
    down_data.energy = 220.0 * floor_scale

    up_data = bpy.data.lights.new("openclinxr_room_bake_key", type="AREA")
    up = bpy.data.objects.new("openclinxr_room_bake_key", up_data)
    link_bake_object(up)
    up.location = (cx, cy, cz)
    up.rotation_euler = (math.pi, 0.0, 0.0)  # emit +Z (toward ceiling)
    up_data.size = soft
    up_data.size_y = soft
    up_data.energy = 18.0 * (6.4 / span)

    # Four vertical wall washes — AREA emitters facing +X/−X/+Y/−Y so wall
    # shells receive direct light the down-softbox only grazes.
    wall_e = 80.0 * energy_scale
    wall_size = 0.55 * span_z
    # Opposite washes at (1+c) and (1-c) so the wall atlas gains a gradient
    # without changing the average wall energy.
    wall_factors = (
        1.0 + wall_contrast,
        1.0 - wall_contrast,
        1.0 + wall_contrast,
        1.0 - wall_contrast,
    )
    for (name, loc, rot), factor in zip(
        (
            ("openclinxr_room_bake_wall_px", (bbox["maxX"] - 0.2, cy, cz), (0.0, math.pi / 2.0, 0.0)),
            ("openclinxr_room_bake_wall_nx", (bbox["minX"] + 0.2, cy, cz), (0.0, -math.pi / 2.0, 0.0)),
            ("openclinxr_room_bake_wall_py", (cx, bbox["maxY"] - 0.2, cz), (-math.pi / 2.0, 0.0, 0.0)),
            ("openclinxr_room_bake_wall_ny", (cx, bbox["minY"] + 0.2, cz), (math.pi / 2.0, 0.0, 0.0)),
        ),
        wall_factors,
    ):
        wd = bpy.data.lights.new(name, type="AREA")
        wo = bpy.data.objects.new(name, wd)
        link_bake_object(wo)
        wo.location = loc
        wo.rotation_euler = rot
        wd.size = wall_size
        wd.size_y = soft * 0.7
        wd.energy = wall_e * factor

    print(
        f"[room-bake] light-rig=distributed softboxes@({cx:.2f},{cy:.2f},{cz:.2f}) "
        f"downE={down_data.energy:.1f} upE={up_data.energy:.1f} wallE={wall_e:.1f} "
        f"wallContrast={wall_contrast:.2f} size={soft:.2f}"
    )


def image_mean_l(img: bpy.types.Image) -> float:
    """Mean luminance 0..255 over baked pixels (RGB)."""
    pixels = list(img.pixels)  # flat RGBA float 0..1
    n = img.size[0] * img.size[1]
    if n <= 0:
        return 0.0
    acc = 0.0
    for i in range(n):
        r = pixels[i * 4]
        g = pixels[i * 4 + 1]
        b = pixels[i * 4 + 2]
        acc += 0.299 * r + 0.587 * g + 0.114 * b
    return (acc / n) * 255.0


def bake_materials(resolution: int, restore_albedo: bool) -> Dict[str, Dict[str, object]]:
    """Bake DIFFUSE (direct+indirect+colour) per material to a packed image.

    #issue-env-multimat: a mesh object can carry MORE THAN ONE material slot (a wall
    with a window/door reveal is a second material on the SAME `.wall` mesh, not a
    second object). Grouping by `mats[0]` only — the prior behaviour — silently drops
    every other slot from `by_mat`, so that material's node tree never gets an image
    texture node and Blender's bake operator has nothing to write into for it. Blender
    says so on stdout: `No active and selected image texture node found in material
    "shader_plaster.024" (1) for object "bedroom_0/0.wall"`. The skipped material then
    exports at its default baseColorFactor (1,1,1,1) with no baseColorTexture — a flat
    white patch on an otherwise-textured wall. Measured 2026-09-16 on the shipped
    infinigen-urgent-care-clinic.glb: `shader_plaster.024` (469 of the wall's 864
    vertices — more than half the wall) shipped with hasBaseColorTexture=false while
    its sibling slot `shader_plaster.013` baked normally. Iterate every material slot
    on the object, not just the first, so every slot a mesh actually uses gets baked.
    """
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    for o in objs:
        BAKE_LAYER_BY_MESH[o.name] = ensure_uv(o)

    by_mat: Dict[str, List[bpy.types.Object]] = {}
    for obj in objs:
        mats = [m for m in obj.data.materials if m is not None]
        for mat in mats:
            by_mat.setdefault(mat.name, []).append(obj)

    results: Dict[str, Dict[str, object]] = {}
    for mat_name, objs_ in by_mat.items():
        mat = bpy.data.materials[mat_name]
        if not mat.use_nodes or mat.node_tree is None:
            mat.use_nodes = True
        mesh_names = [o.name for o in objs_]
        if mat_name in FINISH_FLAT_SKIP_MATERIALS or mat_name in SHELL_FLAT_SKIP_MATERIALS:
            kind = "finish" if mat_name in FINISH_FLAT_SKIP_MATERIALS else "shell"
            bsdf = find_bsdf(mat)
            flat = bsdf.inputs["Base Color"].default_value[:] if bsdf is not None else (0.9, 0.9, 0.88, 1.0)
            mean_l = (0.299 * flat[0] + 0.587 * flat[1] + 0.114 * flat[2]) * 255.0
            results[mat_name] = {
                "image": "",
                "resolution": 0,
                "meshes": len(objs_),
                "surface": "wall",
                "meanL": mean_l,
                "meshNames": mesh_names,
                "skipped": True,
                "skipReason": f"{kind}-flat-wall",
            }
            print(f"[room-bake] skipped {mat_name} ({kind} flat wall, {len(objs_)} mesh(es)) meanL={mean_l:.2f}")
            continue
        if mat_name.startswith(SHELL_BAKE_PREFIX):
            # Textured shell-bake role (see SHELL_BAKE_PREFIX): keep the
            # COLOR-only albedo image wired as Base Color, skip the lit
            # re-bake entirely (no restore, no bake op, no rewire). Fail
            # closed when the expected Base Color image link is missing --
            # silently shipping an untextured shell would be a worse defect
            # than stopping the chain.
            bsdf = find_bsdf(mat)
            alb_name = ""
            if bsdf is not None:
                for link in list(bsdf.inputs["Base Color"].links):
                    from_node = link.from_node
                    if from_node is not None and from_node.type == "TEX_IMAGE":
                        img = from_node.image
                        if img is not None:
                            alb_name = img.name
                            break
            if not alb_name:
                raise RuntimeError(
                    f"material {mat_name} carries the shell-bake prefix but has "
                    "no Base Color image link to keep"
                )
            surface = classify_surface(mat_name, mesh_names)
            alb_img = bpy.data.images.get(alb_name)
            mean_l = image_mean_l(alb_img) if alb_img is not None else 0.0
            results[mat_name] = {
                "image": alb_name,
                "resolution": alb_img.size[0] if alb_img is not None else 0,
                "meshes": len(objs_),
                "surface": surface,
                "meanL": mean_l,
                "meshNames": mesh_names,
                "skipped": True,
                "skipReason": "shell-textured-albedo",
            }
            print(f"[room-bake] skipped {mat_name} (shell textured albedo {alb_name}, {len(objs_)} mesh(es)) meanL={mean_l:.2f}")
            continue
        surface = classify_surface(mat_name, mesh_names)
        img_name = bake_image_name_for_material(mat, surface)
        # One bake-layout layer per material (explicit UV Map link below, so
        # later layer appends/active juggling cannot misroute the albedo).
        agree_bake_layer_for_material(mat_name, mesh_names)
        if restore_albedo:
            restore_bright_albedo(mat, surface)

        nt = mat.node_tree
        bsdf = find_bsdf(mat)
        if bsdf is None:
            raise RuntimeError(f"material {mat_name} has no Principled BSDF to bake")

        # Always allocate a fresh bake target so COLOR does not sample a cleared buffer
        # of the same image that was the prior albedo.
        if img_name in bpy.data.images:
            old = bpy.data.images[img_name]
            bpy.data.images.remove(old)
        # #641: floors are the largest surface and now occupy the full UV square
        # (the collapsed layer is gone). At 1024 the bright floor bake compresses
        # to ~30 KB — below the shipped-bank detail floor of 100 KB, and too
        # little texel budget for the room's largest surface. Measured on the
        # bank: floors at 2048 land at ~81 KB (sd 90-120), still under the
        # detail floor; 4096 clears it on the smallest-content room measured
        # (ed-exam-bay: 308,400 B, sd 120.9). Floor surfaces bake at 4096;
        # walls/ceiling keep the caller's resolution. max() so a higher
        # --resolution is honoured.
        res = max(resolution, 4096) if surface == "floor" else resolution
        img = bpy.data.images.new(
            img_name, width=res, height=res, alpha=True, float_buffer=False
        )
        img.colorspace_settings.name = "sRGB"

        img_tex = None
        for node in nt.nodes:
            if node.type == "TEX_IMAGE" and node.image and node.image.name == img_name:
                img_tex = node
                break
        if img_tex is None:
            img_tex = nt.nodes.new("ShaderNodeTexImage")
        img_tex.image = img
        img_tex.select = True
        nt.nodes.active = img_tex

        bpy.ops.object.select_all(action="DESELECT")
        for obj in objs_:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objs_[0]

        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT", "COLOR"}, use_clear=True)
        img.pack()

        mean_l = image_mean_l(img)
        results[mat_name] = {
            "image": img_name,
            "resolution": res,
            "meshes": len(objs_),
            "surface": surface,
            "meanL": mean_l,
            "meshNames": mesh_names,
        }
        print(
            f"[room-bake] baked {mat_name} -> {img_name} "
            f"({res}x{res}) on {len(objs_)} mesh(es) "
            f"surface={surface} meanL={mean_l:.2f}"
        )
    return results


def wire_textures_to_base_color() -> None:
    for mat in bpy.data.materials:
        if not mat.use_nodes or mat.node_tree is None:
            continue
        nt = mat.node_tree
        bsdf = find_bsdf(mat)
        if bsdf is None:
            continue
        preferred = None
        fallback = None
        for node in nt.nodes:
            if node.type != "TEX_IMAGE" or node.image is None:
                continue
            name = node.image.name
            if not name.startswith("openclinxr_room_bake_"):
                continue
            if "surface_" in name:
                preferred = node
            elif fallback is None:
                fallback = node
        img_tex = preferred or fallback
        if img_tex is None:
            continue
        for link in list(bsdf.inputs["Base Color"].links):
            nt.links.remove(link)
        nt.links.new(img_tex.outputs["Color"], bsdf.inputs["Base Color"])
        # Explicit UV Map link to the agreed bake layer ("Fixed" mapping at
        # export, like the AO pass): a bare Vector samples the ACTIVE layer,
        # so any later append/restore-active would silently remap the albedo
        # onto the wrong UV set (measured: S2 normal/roughness collapsed to
        # the albedo set and walls rendered dark and faceted).
        layer_name = BAKE_LAYER_BY_MATERIAL.get(mat.name)
        if layer_name:
            uv_map = None
            for node in nt.nodes:
                if node.type == "UVMAP" and node.uv_map == layer_name:
                    uv_map = node
                    break
            if uv_map is None:
                uv_map = nt.nodes.new("ShaderNodeUVMap")
                uv_map.uv_map = layer_name
            for link in list(img_tex.inputs["Vector"].links):
                nt.links.remove(link)
            nt.links.new(uv_map.outputs["UV"], img_tex.inputs["Vector"])


def write_means_log(
    path: str,
    room_name: str,
    results: Dict[str, Dict[str, object]],
) -> None:
    """Emit per-material meanL measured on baked images before glTF export."""
    # Prefer one row per canonical surface (wall/floor/ceiling); keep first match.
    by_surface: Dict[str, Dict[str, object]] = {}
    extras: List[Dict[str, object]] = []
    for mat_name, meta in results.items():
        surface = str(meta.get("surface") or "other")
        row = {
            "surface": surface,
            "material": mat_name,
            "texture": str(meta.get("image") or ""),
            "meanL": float(meta.get("meanL") or 0.0),
        }
        if surface in ("wall", "floor", "ceiling") and surface not in by_surface:
            by_surface[surface] = row
        else:
            extras.append(row)
    rows = [by_surface[s] for s in ("wall", "floor", "ceiling") if s in by_surface]
    rows.extend(extras)
    payload = {
        "room": room_name,
        "loggedBeforeExport": True,
        "rows": rows,
    }
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "w", encoding="utf8") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")
    print(f"[room-bake] means log -> {path} ({len(rows)} row(s))")


def remove_probe_lights() -> None:
    prefixes = (
        "openclinxr_room_bake_key",
        "openclinxr_room_bake_fill",
        "openclinxr_room_bake_wall_",
        "openclinxr_room_bake_rig_",
    )
    for obj in list(bpy.data.objects):
        if any(obj.name.startswith(p) for p in prefixes):
            bpy.data.objects.remove(obj, do_unlink=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--resolution", type=int, default=1024)
    ap.add_argument(
        "--means-log",
        default="",
        help="Write per-material meanL JSON before export (issue #537)",
    )
    ap.add_argument(
        "--room-name",
        default="",
        help="Room basename recorded in means log (default: input basename)",
    )
    ap.add_argument(
        "--light-rig",
        choices=("legacy", "distributed", "rig"),
        default="distributed",
        help="legacy=pre-#537 ceiling AREA only; distributed=#537 fill+key; rig=lighting_design rig JSON",
    )
    ap.add_argument(
        "--rig-json",
        default="",
        help="lighting_design rig JSON (required with --light-rig rig)",
    )
    ap.add_argument(
        "--energy-scale",
        type=float,
        default=1.0,
        help="Multiply probe-light energy. Below 1 unclips a flat white bake so occupied texels can vary.",
    )

    def positive_samples(value: str) -> int:
        try:
            parsed = int(value)
        except ValueError as exc:
            raise argparse.ArgumentTypeError("--samples must be a positive integer") from exc
        if parsed < 1:
            raise argparse.ArgumentTypeError("--samples must be a positive integer")
        return parsed

    ap.add_argument(
        "--samples",
        type=positive_samples,
        default=32,
        help="Cycles samples (default 32). Higher costs a full rebake.",
    )
    ap.add_argument(
        "--floor-energy-scale",
        type=float,
        default=None,
        help="Downward softbox multiplier. Defaults to --energy-scale.",
    )

    def unit_contrast(value: str) -> float:
        try:
            parsed = float(value)
        except ValueError as exc:
            raise argparse.ArgumentTypeError("--wall-contrast must be in [0, 1)") from exc
        if parsed < 0.0 or parsed >= 1.0:
            raise argparse.ArgumentTypeError("--wall-contrast must be in [0, 1)")
        return parsed

    ap.add_argument(
        "--wall-contrast",
        type=unit_contrast,
        default=0.0,
        help="Split opposite wall washes by this fraction (0 = even).",
    )
    ap.add_argument(
        "--restore-albedo",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Disconnect prior bake maps and set bright Base Color before COLOR bake",
    )
    ap.add_argument(
        "--device",
        choices=("auto", "metal", "cpu"),
        default="auto",
        help="Cycles device for the DIFFUSE bake (default auto: Metal when a "
        "METAL device exists, else CPU; metal is fail-closed when no METAL "
        "device exists)",
    )
    args = ap.parse_args(_argv_after_double_dash())

    if not os.path.exists(args.input):
        raise SystemExit(f"input GLB not found: {args.input}")

    clear_scene()
    bpy.ops.import_scene.gltf(filepath=args.input)

    bbox = scene_bbox()
    if args.floor_energy_scale is not None and args.floor_energy_scale <= 0:
        raise SystemExit("--floor-energy-scale must be a positive number")
    setup_scene(
        bbox,
        args.light_rig,
        args.rig_json,
        args.energy_scale,
        args.samples,
        args.floor_energy_scale,
        args.wall_contrast,
        args.device,
    )
    results = bake_materials(args.resolution, args.restore_albedo)
    wire_textures_to_base_color()

    room_name = args.room_name or os.path.basename(args.input)
    means_log = args.means_log
    if means_log:
        write_means_log(means_log, room_name, results)

    remove_probe_lights()

    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=args.output, export_format="GLB", export_animations=False)
    print(f"[room-bake] exported {args.output}")


if __name__ == "__main__":
    main()
