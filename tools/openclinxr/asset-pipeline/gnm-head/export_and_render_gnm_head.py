#!/usr/bin/env python3
"""Build the GNM HEAD WebXR GLB and side-by-side comparison renders in Blender.

Run (Blender 5.1+):
    blender --background --factory-startup --python-exit-code 1 \
        --python export_and_render_gnm_head.py -- [options]

Inputs (defaults; override with CLI args after "--"):
  * Sample GLBs (neutral/happy/surprise, POSITION-only, same topology/order).
    These are parsed directly (JSON+binary chunks) instead of bpy GLTF import,
    because Blender's importer may merge/reorder vertices; parsing preserves the
    sample vertex order so GNM skinning weights and vertex groups line up exactly.
    The script asserts identical vertex counts and identical index buffers across
    all three samples before building anything.
  * Rig data .npz produced by extract_gnm_rig_data.py (venv python, has `gnm`):
    skinning weights, joint template positions, anatomical vertex groups.
  * Reference MPFB2 GLB for the comparison renders (imported with bpy; animation
    cleared, shape keys zeroed, declared-gown proxy hidden).

Outputs (renders dir):
  gnm_head_webxr.glb       +Y up, metres, face +Z, morphs happy+surprise, 4-bone skin
  side_by_side_neutral.png, side_by_side_expressions.png, side_by_side_three_quarter.png
  gnm_head_webxr_check.png exported GLB re-imported from disk in a fresh scene,
                           frontal, neutral morphs (renders what ships)
  blender_timing.json      measured wall-clock seconds (time.perf_counter)
  render_checks.json       projected-boxes / image-statistics verification numbers

Scale stays 1.0. Coordinate conversion glTF (x,y,z) -> Blender (x,-z,y) is a proper
rotation (det +1) so triangle winding is preserved.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

DEFAULT_SAMPLES_DIR = "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/openclinxr-gnm-trial-01/samples"
DEFAULT_RIG_DATA = "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/openclinxr-gnm-trial-01/renders/gnm_rig_data.npz"
DEFAULT_OUT_DIR = "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/openclinxr-gnm-trial-01/renders"
DEFAULT_REFERENCE_GLB = "/Volumes/files/src/openclinxr/apps/ui-xr/dist/generated-humanoids/mpfb-gown-adult-patient.glb"

# Anatomical group -> material, highest priority first. Polygon material is the
# majority label among its vertices (ties broken by this priority order).
MATERIAL_PRIORITY = ["pupils", "irises", "scleras", "eye_exteriors", "teeth", "gums", "tongue"]
MATERIAL_DEFS = {
    # name: (base color linear-ish, roughness)
    "skin": ((0.48, 0.30, 0.22), 0.60),
    "pupils": ((0.015, 0.015, 0.015), 0.20),
    "irises": ((0.16, 0.09, 0.04), 0.30),
    "scleras": ((0.88, 0.86, 0.80), 0.25),
    # eye_exteriors is a clear-cornea shell in front of the iris/pupil discs:
    # low roughness and alpha <= 0.1 (see EYE_EXTERIOR_ALPHA) so it exports as
    # glTF alphaMode BLEND instead of an opaque shell hiding the eyes.
    "eye_exteriors": ((0.80, 0.78, 0.72), 0.05),
    "teeth": ((0.86, 0.82, 0.72), 0.35),
    "gums": ((0.48, 0.22, 0.22), 0.50),
    "tongue": ((0.55, 0.26, 0.26), 0.45),
}
JOINT_NAMES = ["neck", "head", "left_eye", "right_eye"]
EYE_EXTERIOR_ALPHA = 0.08  # clear cornea: exported alphaMode BLEND, alpha <= 0.1


def blender_device_report() -> str:
    """What Blender actually used to rasterise, as reported by Blender itself."""
    try:
        import gpu

        renderer = gpu.platform.renderer_get()
        return renderer if renderer else "unavailable in background"
    except Exception:
        return "unavailable in background"


# --------------------------------------------------------------------------
# GLB parsing (no bpy import -> vertex order preserved)
# --------------------------------------------------------------------------

def parse_glb(path: str) -> tuple[dict, bytes]:
    data = Path(path).read_bytes()
    if data[:4] != b"glTF":
        raise ValueError(f"not a GLB file: {path}")
    version, _length = struct.unpack_from("<II", data, 4)
    if version != 2:
        raise ValueError(f"GLB version {version} unsupported (expected 2): {path}")
    chunk_len, chunk_type = struct.unpack_from("<I4s", data, 12)
    gltf = json.loads(data[20 : 20 + chunk_len].decode("utf-8"))
    off = 20 + chunk_len
    bin_len, bin_type = struct.unpack_from("<I4s", data, off)
    if bin_type != b"BIN\x00":
        raise ValueError(f"expected BIN chunk in {path}, got {bin_type!r}")
    return gltf, data[off + 8 : off + 8 + bin_len]


_COMP_DTYPE = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_TYPE_COUNT = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def accessor_array(gltf: dict, buf: bytes, index: int) -> np.ndarray:
    acc = gltf["accessors"][index]
    view = gltf["bufferViews"][acc["bufferView"]]
    dtype = _COMP_DTYPE[acc["componentType"]]
    ncomp = _TYPE_COUNT[acc["type"]]
    offset = int(view.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    count = int(acc["count"]) * ncomp
    arr = np.frombuffer(buf, dtype=dtype, count=count, offset=offset)
    stride = view.get("byteStride")
    elem = np.dtype(dtype).itemsize * ncomp
    if stride and int(stride) != elem:
        raw = np.frombuffer(buf, dtype=np.uint8, offset=offset)
        arr = np.lib.stride_tricks.as_strided(
            raw, shape=(int(acc["count"]), ncomp), strides=(int(stride), np.dtype(dtype).itemsize)
        ).view(dtype).reshape(int(acc["count"]), ncomp)
        return np.ascontiguousarray(arr)
    return arr.reshape(int(acc["count"]), ncomp) if ncomp > 1 else arr


def load_sample(path: str) -> tuple[np.ndarray, np.ndarray]:
    gltf, buf = parse_glb(path)
    prim = gltf["meshes"][0]["primitives"][0]
    pos = accessor_array(gltf, buf, prim["attributes"]["POSITION"]).astype(np.float64)
    idx = accessor_array(gltf, buf, prim["indices"]).astype(np.int64).reshape(-1)
    return pos, idx


def gltf_to_blender(points: np.ndarray) -> np.ndarray:
    """glTF (x,y,z) -> Blender (x,-z,y); proper rotation, preserves winding."""
    out = np.empty_like(points)
    out[:, 0] = points[:, 0]
    out[:, 1] = -points[:, 2]
    out[:, 2] = points[:, 1]
    return out


# --------------------------------------------------------------------------
# Materials / mesh build
# --------------------------------------------------------------------------

def make_material(name: str, color, roughness: float, alpha: float = 1.0) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    # Set both the Base Color alpha channel and the Principled Alpha input so
    # the glTF exporter and EEVEE agree on transparency.
    bsdf.inputs["Base Color"].default_value = (color[0], color[1], color[2], alpha)
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = alpha
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.0
    if alpha < 1.0:
        # BLENDED surface rendering -> glTF alphaMode BLEND on export.
        try:
            mat.blend_method = "BLEND"
        except Exception:
            pass
        try:
            mat.surface_render_method = "BLENDED"
        except Exception:
            pass
    return mat


def vertex_material_labels(rig: dict, nverts: int) -> list[str]:
    """Per-vertex anatomical label by priority; default 'skin'."""
    labels = ["skin"] * nverts
    for group in reversed(MATERIAL_PRIORITY):  # low priority first, high overwrites
        key = f"vg_{group}"
        if key not in rig:
            continue
        mask = np.asarray(rig[key], dtype=np.float32) > 0.5
        for i in np.nonzero(mask)[0].tolist():
            labels[i] = group
    return labels


def build_gnm_rig(samples_dir: Path, rig_path: Path):
    """Returns (mesh_obj, armature_obj, info dict)."""
    parsed = {}
    # Direct file read + GLB parse in this script (load_sample reads the file and
    # parses the JSON/binary chunks, copying POSITION/indices) -- NOT a Blender
    # import (no bpy.ops.import_scene.gltf on the samples).
    timings_parse = {}
    for name in ("neutral", "happy", "surprise"):
        ts = time.perf_counter()
        parsed[name] = load_sample(str(samples_dir / f"gnm_head_{name}.glb"))
        timings_parse[name] = time.perf_counter() - ts

    pos_n, idx_n = parsed["neutral"]
    faces_tris = idx_n.reshape(-1, 3)
    nverts = int(pos_n.shape[0])
    for name in ("happy", "surprise"):
        pos, idx = parsed[name]
        if pos.shape != pos_n.shape:
            raise RuntimeError(f"{name} vertex count {pos.shape} != neutral {pos_n.shape}")
        if idx.shape != idx_n.shape or not np.array_equal(idx, idx_n):
            raise RuntimeError(f"{name} index buffer differs from neutral (topology/order mismatch)")
    info = {
        "vertex_count": nverts,
        "triangle_count": int(faces_tris.shape[0]),
        "gnm_sample_file_read_and_parse_seconds_not_blender_import": timings_parse,
        "topology_identical_across_samples": True,
    }

    rig_npz = np.load(str(rig_path))
    rig = {k: rig_npz[k] for k in rig_npz.files}
    joints = [str(x) for x in rig["joint_names"].tolist()] if "joint_names" in rig else list(JOINT_NAMES)
    if joints != JOINT_NAMES:
        raise RuntimeError(f"unexpected joint order in rig data: {joints}")
    weights = np.asarray(rig["skinning_weights"], dtype=np.float64)  # (4, N)
    if weights.shape == (nverts, 4):
        weights = weights.T
    if weights.shape != (4, nverts):
        raise RuntimeError(f"skinning_weights shape {weights.shape} != (4, {nverts})")
    template_gltf = np.asarray(rig["template_joint_positions"], dtype=np.float64)  # (4,3) glTF
    template_blender = gltf_to_blender(template_gltf)
    info["joint_template_positions_blender"] = template_blender.tolist()

    # Prune tiny weights and renormalize per vertex.
    weights = weights.copy()
    weights[weights < 1e-4] = 0.0
    sums = weights.sum(axis=0, keepdims=True)
    sums[sums == 0] = 1.0
    weights = weights / sums

    verts_b = gltf_to_blender(pos_n)
    mesh = bpy.data.meshes.new("gnm_head_mesh")
    mesh.from_pydata(verts_b.tolist(), [], faces_tris.tolist())
    mesh.update()
    for poly in mesh.polygons:
        poly.use_smooth = True

    mesh_obj = bpy.data.objects.new("gnm_head", mesh)
    bpy.context.collection.objects.link(mesh_obj)

    # Materials by anatomical vertex group (polygon majority label).
    labels = vertex_material_labels(rig, nverts)
    mat_names = ["skin"] + [g for g in MATERIAL_PRIORITY if f"vg_{g}" in rig]
    mat_index = {n: i for i, n in enumerate(mat_names)}
    for n in mat_names:
        color, rough = MATERIAL_DEFS[n]
        alpha = EYE_EXTERIOR_ALPHA if n == "eye_exteriors" else 1.0
        mesh.materials.append(make_material(f"gnm_{n}", color, rough, alpha=alpha))
    prio = {n: len(MATERIAL_PRIORITY) - i for i, n in enumerate(MATERIAL_PRIORITY)}
    prio["skin"] = -1
    face_arr = faces_tris
    for pi, poly in enumerate(mesh.polygons):
        vs = face_arr[pi]
        counts: dict[str, int] = {}
        for v in vs.tolist():
            lab = labels[v]
            counts[lab] = counts.get(lab, 0) + 1
        best = max(counts.items(), key=lambda kv: (kv[1], prio.get(kv[0], -1)))[0]
        poly.material_index = mat_index[best]
    info["material_counts"] = {
        n: int(sum(1 for p in mesh.polygons if p.material_index == mat_index[n])) for n in mat_names
    }

    # Shape keys happy / surprise (absolute coordinates in Blender space).
    mesh_obj.shape_key_add(name="Basis")
    for sk_name in ("happy", "surprise"):
        sk = mesh_obj.shape_key_add(name=sk_name)
        coords = gltf_to_blender(parsed[sk_name][0])
        for i in range(nverts):
            sk.data[i].co = Vector(coords[i].tolist())
        sk.value = 0.0
        sk.slider_min = 0.0
        sk.slider_max = 1.0

    # Skin weights.
    for j, jname in enumerate(JOINT_NAMES):
        vg = mesh_obj.vertex_groups.new(name=jname)
        wrow = weights[j]
        idxs = np.nonzero(wrow > 0)[0]
        try:
            vg.add(idxs.tolist(), wrow[idxs].tolist(), "REPLACE")
        except Exception:
            for i in idxs.tolist():
                vg.add([i], float(wrow[i]), "REPLACE")

    # Armature: neck > head > left_eye/right_eye at template positions.
    arm_data = bpy.data.armatures.new("gnm_head_armature")
    arm_obj = bpy.data.objects.new("gnm_head_armature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    arm_obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones
    neck_p, head_p, leye_p, reye_p = [Vector(p.tolist()) for p in template_blender]
    eye_mid = (leye_p + reye_p) / 2.0
    bones = {}
    b_neck = eb.new("neck"); b_neck.head = neck_p; b_neck.tail = head_p
    bones["neck"] = b_neck
    b_head = eb.new("head"); b_head.head = head_p; b_head.tail = eye_mid + Vector((0.0, -0.02, 0.03))
    b_head.parent = b_neck
    bones["head"] = b_head
    for bname, pos in (("left_eye", leye_p), ("right_eye", reye_p)):
        b = eb.new(bname); b.head = pos; b.tail = pos + Vector((0.0, -0.04, 0.01))
        b.parent = b_head
        bones[bname] = b
    bpy.ops.object.mode_set(mode="OBJECT")

    mesh_obj.parent = arm_obj
    mod = mesh_obj.modifiers.new("Armature", "ARMATURE")
    mod.object = arm_obj
    info["bounds_blender"] = {
        "min": [float(x) for x in verts_b.min(axis=0)],
        "max": [float(x) for x in verts_b.max(axis=0)],
    }
    return mesh_obj, arm_obj, info


def export_webxr_glb(mesh_obj, arm_obj, out_path: Path) -> dict:
    bpy.ops.object.select_all(action="DESELECT")
    mesh_obj.select_set(True)
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = mesh_obj
    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_skins=True,
        export_morph=True,
        export_materials="EXPORT",
        export_animations=False,
        export_apply=False,
    )
    gltf, buf = parse_glb(str(out_path))
    skin = gltf.get("skins", [])
    prim = gltf["meshes"][0]["primitives"][0] if gltf.get("meshes") else {}
    pos_acc = gltf["accessors"][prim["attributes"]["POSITION"]] if prim else {}
    targets = prim.get("targets", []) if prim else []
    mesh0 = gltf["meshes"][0] if gltf.get("meshes") else {}
    return {
        "skin_count": len(skin),
        "joint_count": len(skin[0]["joints"]) if skin else 0,
        "joint_names": [gltf["nodes"][i].get("name") for i in skin[0]["joints"]] if skin else [],
        "morph_target_count_prim0": len(targets),
        "morph_target_names": (mesh0.get("extras", {}) or {}).get("targetNames"),
        "mesh_count": len(gltf.get("meshes", [])),
        "position_min": pos_acc.get("min"),
        "position_max": pos_acc.get("max"),
        "height_y_m": (pos_acc["max"][1] - pos_acc["min"][1]) if pos_acc.get("max") else None,
    }


# --------------------------------------------------------------------------
# Reference import + render setup
# --------------------------------------------------------------------------

def import_reference(path: str) -> list:
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new_objs = [o for o in bpy.context.scene.objects if o not in before]
    for obj in new_objs:
        # Hide gown layers (declared proxy + real garment) and stray import helpers in
        # the render scene only: the reference body is cropped below the neck by framing.
        if "gown" in obj.name or obj.name.startswith("Icosphere"):
            obj.hide_render = True
            obj.hide_set(True)
        if obj.animation_data:
            obj.animation_data_clear()
        if obj.type == "ARMATURE":
            for pb in obj.pose.bones:
                pb.location = (0.0, 0.0, 0.0)
                pb.scale = (1.0, 1.0, 1.0)
                try:
                    pb.rotation_euler = (0.0, 0.0, 0.0)
                except Exception:
                    pass
                try:
                    pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
                except Exception:
                    pass
        if obj.type == "MESH" and obj.data.shape_keys:
            for kb in obj.data.shape_keys.key_blocks[1:]:
                kb.value = 0.0
    bpy.context.view_layer.update()
    return new_objs


def world_bounding_box_from_objects(objs, z_min: float | None = None,
                                     x_abs_max: float | None = None) -> tuple[Vector, Vector]:
    lo = Vector((float("inf"),) * 3)
    hi = Vector((-float("inf"),) * 3)
    for obj in objs:
        if obj.type != "MESH":
            continue
        mw = obj.matrix_world
        for v in obj.data.vertices:
            w = mw @ v.co
            if z_min is not None and w.z < z_min:
                continue
            if x_abs_max is not None and abs(w.x) > x_abs_max:
                continue
            lo.x = min(lo.x, w.x); lo.y = min(lo.y, w.y); lo.z = min(lo.z, w.z)
            hi.x = max(hi.x, w.x); hi.y = max(hi.y, w.y); hi.z = max(hi.z, w.z)
    return lo, hi


def look_at(obj, target: Vector) -> None:
    direction = Vector(target) - obj.location
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = direction.to_track_quat("-Z", "Y")


def make_panel(name: str, src_mesh, src_arm, shape_values: dict[str, float]):
    empty = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(empty)
    arm_copy = src_arm.copy()
    arm_copy.name = f"{name}_armature"
    bpy.context.collection.objects.link(arm_copy)
    mesh_copy = src_mesh.copy()
    mesh_copy.name = name
    mesh_copy.data = src_mesh.data.copy()
    bpy.context.collection.objects.link(mesh_copy)
    arm_copy.parent = empty
    arm_copy.location = (0.0, 0.0, 0.0)
    mesh_copy.parent = arm_copy
    mesh_copy.location = (0.0, 0.0, 0.0)
    for mod in mesh_copy.modifiers:
        if mod.type == "ARMATURE":
            mod.object = arm_copy
    if mesh_copy.data.shape_keys:
        for kb in mesh_copy.data.shape_keys.key_blocks:
            if kb.name in shape_values:
                kb.value = shape_values[kb.name]
    # No render-only material swap: panel copies use the same shipped materials
    # as the export, including gnm_eye_exteriors as a clear cornea (BLEND,
    # alpha <= 0.1, low roughness), so the renders show what ships and the
    # iris/pupil discs show through the exported material itself.
    return empty, mesh_copy, arm_copy


def set_panel_visible(panel, visible: bool) -> None:
    empty, mesh_obj, arm_obj = panel
    for o in (empty, mesh_obj, arm_obj):
        o.hide_render = not visible


def box_from_bounds(bounds: dict, offset: Vector) -> tuple[Vector, Vector]:
    lo = Vector(bounds["min"]) + offset
    hi = Vector(bounds["max"]) + offset
    return lo, hi


def box_corners(lo: Vector, hi: Vector) -> list[Vector]:
    return [
        Vector((x, y, z))
        for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)
    ]


def projected_box(scene, cam, lo: Vector, hi: Vector) -> list[float]:
    pts = [world_to_camera_view(scene, cam, c) for c in box_corners(lo, hi)]
    xs = [p.x for p in pts]; ys = [p.y for p in pts]
    return [min(xs), max(xs), min(ys), max(ys)]  # x0,x1,y0,y1 (y up from bottom)


def image_stats(path: Path) -> tuple[list[int], float]:
    img = bpy.data.images.load(str(path), check_existing=False)
    w, h = int(img.size[0]), int(img.size[1])
    arr = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    bpy.data.images.remove(img)
    return [w, h], float(arr[..., :3].std())


def crop_panel(arr: np.ndarray, box: list[float]) -> np.ndarray:
    h, w = arr.shape[0], arr.shape[1]
    x0 = max(0, int(box[0] * w)); x1 = min(w, int(box[1] * w))
    y0 = max(0, int(box[2] * h)); y1 = min(h, int(box[3] * h))
    if x1 <= x0 or y1 <= y0:
        return arr[0:0, 0:0]
    return arr[y0:y1, x0:x1, :3]


def panel_diff(a: np.ndarray, b: np.ndarray) -> dict:
    hh = min(a.shape[0], b.shape[0]); ww = min(a.shape[1], b.shape[1])
    if hh == 0 or ww == 0:
        return {"mean_abs_diff": 0.0, "frac_pixels_diff_gt_0.02": 0.0}
    d = np.abs(a[:hh, :ww] - b[:hh, :ww])
    return {
        "mean_abs_diff": float(d.mean()),
        "frac_pixels_diff_gt_0.02": float((d.max(axis=2) > 0.02).mean()),
    }


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def parse_args() -> argparse.Namespace:
    argv = sys.argv[1:]
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    elif "--python" in argv:
        # No "--" separator: take everything after the script path that follows --python.
        rest = argv[argv.index("--python") + 2 :]
        argv = rest[1:] if rest else []
    else:
        argv = []
    p = argparse.ArgumentParser()
    p.add_argument("--samples-dir", default=DEFAULT_SAMPLES_DIR)
    p.add_argument("--rig-data", default=DEFAULT_RIG_DATA)
    p.add_argument("--out-dir", default=DEFAULT_OUT_DIR)
    p.add_argument("--reference-glb", default=DEFAULT_REFERENCE_GLB)
    p.add_argument("--engine", default="BLENDER_EEVEE", choices=["BLENDER_EEVEE", "CYCLES"])
    p.add_argument("--samples", type=int, default=64)
    return p.parse_args(argv)


def main() -> None:
    args = parse_args()
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    t_all = time.perf_counter()
    device_report = blender_device_report()
    timing: dict = {
        "blender_version": bpy.app.version_string,
        "engine": args.engine,
        "samples": args.samples,
        # EEVEE rasterises on the GPU; report what Blender says it used
        # (gpu.platform.renderer_get()), or "unavailable in background" if that
        # raises in background mode. Never hard-code "CPU" for EEVEE.
        "device": device_report,
        "gpu_platform_renderer": device_report,
        "device_note": (
            "gpu.platform.renderer_get() reported at script start; raises in "
            "background mode, in which case device is 'unavailable in background'."
        ),
    }
    checks: dict = {"renders": {}, "expression_panel_diffs": {}}

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    # ---- Build + export GNM ------------------------------------------------
    t_build = time.perf_counter()
    mesh_obj, arm_obj, info = build_gnm_rig(Path(args.samples_dir), Path(args.rig_data))
    timing["build_gnm_seconds"] = time.perf_counter() - t_build
    timing["gnm_sample_file_read_and_parse_seconds_not_blender_import"] = dict(
        info["gnm_sample_file_read_and_parse_seconds_not_blender_import"]
    )
    timing["gnm_sample_parse_note"] = (
        "GNM samples are read and parsed directly by this script (file read + "
        "GLB JSON/binary parse); they are not imported through Blender."
    )
    timing["gnm"] = {k: info[k] for k in ("vertex_count", "triangle_count",
                                          "topology_identical_across_samples",
                                          "material_counts", "bounds_blender")}

    t_export = time.perf_counter()
    glb_path = out_dir / "gnm_head_webxr.glb"
    export_info = export_webxr_glb(mesh_obj, arm_obj, glb_path)
    timing["export_seconds"] = time.perf_counter() - t_export
    timing["exported_glb"] = export_info
    if not (export_info["skin_count"] == 1 and export_info["joint_count"] == 4):
        raise RuntimeError(f"exported GLB skin check failed: {export_info}")
    if export_info["morph_target_count_prim0"] < 2:
        raise RuntimeError(f"exported GLB morph check failed: {export_info}")

    # ---- Reference ---------------------------------------------------------
    t_ref = time.perf_counter()
    ref_objs = import_reference(args.reference_glb)
    timing["reference_glb_blender_import_seconds"] = time.perf_counter() - t_ref
    timing["reference_objects"] = [o.name for o in ref_objs]

    # Eye line of the reference (Blender Z of eye.L at rest), for level alignment.
    eye_ref_z = 1.662377  # measured from shipped GLB inverseBindMatrices (see rig_mapping.json)
    for o in ref_objs:
        if o.type == "ARMATURE" and "eye.L" in o.pose.bones:
            wp = o.matrix_world @ o.pose.bones["eye.L"].head
            eye_ref_z = float(wp.z)
            break
    timing["reference_eye_z_blender"] = eye_ref_z

    ref_head_objs = [
        o for o in ref_objs if o.type == "MESH"
        and "declared_upper_layers" not in o.name
        and "footwear" not in o.name
        and "gown" not in o.name
    ]
    # Render scene only: crop the reference body below the neck with a straight
    # bmesh bisect_plane cut at the crop height (world Z), not a vertex-delete
    # (which leaves ragged triangles along the bottom edge). Shape keys are
    # cleared first (not needed at rest) so the bmesh edit cannot corrupt morph
    # offsets. The cut height and framing are otherwise unchanged.
    cut_z = eye_ref_z - 0.15
    timing["reference_neck_crop_z_blender"] = cut_z
    bpy.context.view_layer.update()
    for obj in ref_head_objs:
        if obj.data.shape_keys:
            obj.shape_key_clear()
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        mw = obj.matrix_world
        inv_mw = mw.inverted()
        plane_co_local = inv_mw @ Vector((0.0, 0.0, cut_z))
        plane_no_local = mw.to_3x3().transposed() @ Vector((0.0, 0.0, 1.0))
        if plane_no_local.length > 0:
            plane_no_local.normalize()
        geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
        if geom:
            # plane_no is world +Z (in local coords); clear_inner keeps the
            # positive-normal side, i.e. world Z >= cut_z, with new verts
            # exactly on the plane giving a straight bottom edge.
            bmesh.ops.bisect_plane(
                bm,
                geom=geom,
                plane_co=plane_co_local,
                plane_no=plane_no_local,
                clear_inner=True,
                clear_outer=False,
            )
        bm.to_mesh(obj.data)
        bm.free()
    bpy.context.view_layer.update()
    # Head box only: verts at/above mid-neck within the head width band (excludes the
    # wide shoulder verts that sit at neck height), so framing/spacing use head size.
    ref_lo, ref_hi = world_bounding_box_from_objects(
        ref_head_objs, z_min= eye_ref_z - 0.20, x_abs_max=0.13
    )
    timing["reference_head_box_blender"] = {
        "min": [float(x) for x in ref_lo], "max": [float(x) for x in ref_hi],
    }

    # ---- GNM panels --------------------------------------------------------
    gnm_eye_z = float([p for p in info["joint_template_positions_blender"]][2][2])
    z_offset = eye_ref_z - gnm_eye_z
    ref_width = float(ref_hi.x - ref_lo.x)
    ref_depth = float(ref_hi.y - ref_lo.y)
    gnm_bounds = info["bounds_blender"]
    gnm_width = float(gnm_bounds["max"][0] - gnm_bounds["min"][0])
    gnm_depth = float(gnm_bounds["max"][1] - gnm_bounds["min"][1])

    def proj_half(width: float, depth: float, az_deg: float) -> float:
        a = math.radians(az_deg)
        return (width / 2.0) * math.cos(a) + (depth / 2.0) * math.sin(a)

    # Panel spacing is recomputed per render (frontal vs 3/4 projection differs);
    # this frontal value is only the initial placement before the render loop.
    spacing = (ref_width + gnm_width) / 2.0 + 0.08
    timing["panel_spacing_frontal_m"] = spacing

    panels: dict[str, tuple] = {}
    shape_vals = {
        "neutral": {"happy": 0.0, "surprise": 0.0},
        "happy": {"happy": 1.0, "surprise": 0.0},
        "surprise": {"happy": 0.0, "surprise": 1.0},
    }
    for key in ("neutral", "happy", "surprise"):
        panel = make_panel(f"gnm_panel_{key}", mesh_obj, arm_obj, shape_vals[key])
        panel[0].location = (0.0, 0.0, z_offset)
        panels[key] = panel

    # Original export objects must not appear in renders (at origin).
    for o in (mesh_obj, arm_obj):
        o.hide_render = True
    bpy.context.view_layer.update()

    gnm_boxes = {}
    for key, panel in panels.items():
        off = Vector(panel[0].location)
        gnm_boxes[key] = box_from_bounds(gnm_bounds, off)

    # ---- Scene: world, lights, camera -------------------------------------
    world = bpy.data.worlds.new("studio_world")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.38, 0.38, 0.38, 1.0)
    bg.inputs["Strength"].default_value = 0.40
    scene.world = world

    scene.render.engine = args.engine
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    if args.engine == "CYCLES":
        scene.cycles.samples = args.samples
        scene.cycles.use_denoising = True
        scene.cycles.device = "CPU"
        timing["device"] = scene.cycles.device
        timing["device_note"] = "Cycles device preference set in this script."
    else:
        try:
            scene.eevee.taa_render_samples = args.samples
        except Exception:
            pass
    scene.render.resolution_percentage = 100

    cam_data = bpy.data.cameras.new("camera")
    cam_data.type = "ORTHO"
    cam_data.clip_start = 0.05
    cam_data.clip_end = 50.0
    cam = bpy.data.objects.new("camera", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    def add_light(name, energy, size, offset: Vector) -> bpy.data.objects.Object:
        ld = bpy.data.lights.new(name, "AREA")
        ld.energy = energy
        ld.shape = "RECTANGLE"
        ld.size = size
        ld.size_y = size * 0.7
        lo = bpy.data.objects.new(name, ld)
        lo.location = offset
        bpy.context.collection.objects.link(lo)
        return lo

    key_light = add_light("key", 42.0, 1.4, Vector((0, 0, 0)))
    fill_light = add_light("fill", 18.0, 1.2, Vector((0, 0, 0)))
    rim_light = add_light("rim", 55.0, 1.0, Vector((0, 0, 0)))

    # ---- Render helper -----------------------------------------------------
    render_specs = [
        {
            "name": "side_by_side_neutral",
            "subjects": ["reference", "gnm_neutral"],
            "azimuth_deg": 0.0,
            "res_x": 1800,
        },
        {
            "name": "side_by_side_expressions",
            "subjects": ["reference", "gnm_neutral", "gnm_happy", "gnm_surprise"],
            "azimuth_deg": 0.0,
            "res_x": 2400,
        },
        {
            "name": "side_by_side_three_quarter",
            "subjects": ["reference", "gnm_neutral"],
            "azimuth_deg": 35.0,
            "res_x": 1800,
        },
    ]

    def subject_box(subject: str) -> tuple[Vector, Vector]:
        if subject == "reference":
            return ref_lo, ref_hi
        return gnm_boxes[subject.replace("gnm_", "")]

    timing["renders_seconds"] = {}
    timing["resolutions"] = {}
    all_pass = True

    for spec in render_specs:
        # Per-render panel layout: spacing that keeps projected boxes disjoint at
        # this azimuth (projected centre distance = spacing*cos(az) + dy*sin(az),
        # so divide the projected-halfwidth sum by cos(az); the +0.09 numerator
        # margin also absorbs the small dy term).
        dims = {"reference": (ref_width, ref_depth), "gnm": (gnm_width, gnm_depth)}
        seq = [dims["reference"] if s == "reference" else dims["gnm"] for s in spec["subjects"]]
        az0 = math.radians(spec["azimuth_deg"])
        def needed_pair(a, b):
            if spec["azimuth_deg"] == 0.0:
                return (a[0] + b[0]) / 2.0 + 0.08
            return (proj_half(a[0], a[1], spec["azimuth_deg"])
                    + proj_half(b[0], b[1], spec["azimuth_deg"]) + 0.09) / math.cos(az0)
        spacing_spec = max([needed_pair(seq[i], seq[i + 1]) for i in range(len(seq) - 1)] + [0.30])
        gi = 0
        for s in spec["subjects"]:
            if s.startswith("gnm_"):
                gi += 1
                panels[s.replace("gnm_", "")][0].location = (gi * spacing_spec, 0.0, z_offset)
        for key, panel in panels.items():
            gnm_boxes[key] = box_from_bounds(gnm_bounds, Vector(panel[0].location))
        bpy.context.view_layer.update()

        # Visibility
        for key, panel in panels.items():
            set_panel_visible(panel, f"gnm_{key}" in spec["subjects"])
        for o in ref_objs:
            if "gown" in o.name or o.name.startswith("Icosphere"):
                o.hide_render = True
            else:
                o.hide_render = False
        bpy.context.view_layer.update()

        boxes = {s: subject_box(s) for s in spec["subjects"]}
        lo_all = Vector((min(b[0].x for b in boxes.values()),
                         min(b[0].y for b in boxes.values()),
                         min(b[0].z for b in boxes.values())))
        hi_all = Vector((max(b[1].x for b in boxes.values()),
                         max(b[1].y for b in boxes.values()),
                         max(b[1].z for b in boxes.values())))
        target = (lo_all + hi_all) / 2.0

        az = math.radians(spec["azimuth_deg"])
        dist = 4.0
        cam_dir = Vector((math.sin(az), -math.cos(az), 0.0))
        cam.location = target + cam_dir * dist
        look_at(cam, target)
        bpy.context.view_layer.update()

        # Required ortho extents from exact corner projections onto camera axes.
        m3 = cam.matrix_world.to_3x3()
        right = m3 @ Vector((1, 0, 0))
        up = m3 @ Vector((0, 1, 0))
        xs, ys = [], []
        for lo, hi in boxes.values():
            for c in box_corners(lo, hi):
                rel = c - target
                xs.append(rel.dot(right)); ys.append(rel.dot(up))
        # Camera is centred on `target`, so the view must cover the larger of the
        # two signed extremes on each axis (plus a small total margin).
        width_needed = 2.0 * max(abs(min(xs)), abs(max(xs))) + 0.07
        height_needed = 2.0 * max(abs(min(ys)), abs(max(ys))) + 0.07
        res_x = int(spec["res_x"])
        res_y = max(300, int(round(res_x * height_needed / width_needed)))
        scene.render.resolution_x = res_x
        scene.render.resolution_y = res_y
        cam_data.ortho_scale = width_needed
        bpy.context.view_layer.update()

        # Lights relative to the frame target.
        key_light.location = target + Vector((-1.3, -1.7, 1.0))
        fill_light.location = target + Vector((1.4, -1.6, 0.15))
        rim_light.location = target + Vector((0.35, 1.8, 1.15))
        for lt in (key_light, fill_light, rim_light):
            look_at(lt, target)
        bpy.context.view_layer.update()

        proj = {}
        intervals = []
        min_margin = 1.0
        for s, (lo, hi) in boxes.items():
            pb = projected_box(scene, cam, lo, hi)
            proj[s] = [round(v, 4) for v in pb]
            intervals.append((pb[0], pb[1]))
            min_margin = min(min_margin, pb[0], 1.0 - pb[1], pb[2], 1.0 - pb[3])
        intervals.sort()
        no_overlap = all(intervals[i][1] < intervals[i + 1][0] for i in range(len(intervals) - 1))
        within = min_margin >= 0.005

        out_png = out_dir / f"{spec['name']}.png"
        scene.render.filepath = str(out_png)
        t_render = time.perf_counter()
        bpy.ops.render.render(write_still=True)
        render_s = time.perf_counter() - t_render
        timing["renders_seconds"][spec["name"]] = render_s
        timing["resolutions"][spec["name"]] = [res_x, res_y]

        size, std = image_stats(out_png)
        rec_pass = bool(within and no_overlap and std > 0.005 and size[0] >= 1600)
        checks["renders"][spec["name"]] = {
            "projection_x0_x1_y0_y1": proj,
            "within_frame": within,
            "min_frame_margin": round(float(min_margin), 4),
            "no_overlap_x": no_overlap,
            "image_size": size,
            "image_rgb_std": round(float(std), 4),
            "panel_spacing_m": round(float(spacing_spec), 4),
            "pass": rec_pass,
        }
        all_pass = all_pass and rec_pass

        if spec["name"] == "side_by_side_expressions":
            img = bpy.data.images.load(str(out_png), check_existing=False)
            w, h = int(img.size[0]), int(img.size[1])
            arr = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
            bpy.data.images.remove(img)
            crops = {}
            for s in ("gnm_neutral", "gnm_happy", "gnm_surprise"):
                pb = projected_box(scene, cam, *boxes[s])
                crops[s] = crop_panel(arr, pb)
            for other in ("gnm_happy", "gnm_surprise"):
                d = panel_diff(crops["gnm_neutral"], crops[other])
                ok = d["mean_abs_diff"] > 0.0005 and d["frac_pixels_diff_gt_0.02"] > 0.002
                checks["expression_panel_diffs"][f"{other}_vs_neutral"] = {**d, "pass": bool(ok)}
                all_pass = all_pass and bool(ok)

    # ---- Exported-GLB check render: re-import from disk in a fresh scene ---
    # Frontal, neutral morphs. This renders exactly what ships (the exported
    # GLB re-imported from disk), including the clear-cornea eye_exteriors
    # material, so the eyes visible here are the eyes visible in the export.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    check_world = bpy.data.worlds.new("check_world")
    check_world.use_nodes = True
    check_bg = check_world.node_tree.nodes.get("Background")
    if check_bg:
        check_bg.inputs["Color"].default_value = (0.38, 0.38, 0.38, 1.0)
        check_bg.inputs["Strength"].default_value = 0.40
    scene.world = check_world
    scene.render.engine = args.engine
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    if args.engine == "CYCLES":
        scene.cycles.samples = args.samples
        scene.cycles.use_denoising = True
        scene.cycles.device = "CPU"
    else:
        try:
            scene.eevee.taa_render_samples = args.samples
        except Exception:
            pass
    scene.render.resolution_percentage = 100
    before_check = set(bpy.context.scene.objects)
    t_check_import = time.perf_counter()
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    timing["gnm_head_webxr_check_reimport_seconds"] = time.perf_counter() - t_check_import
    imported_check = [o for o in bpy.context.scene.objects if o not in before_check]
    for obj in imported_check:
        if obj.name.startswith("Icosphere"):
            # glTF importer helper sphere (not part of the GLB mesh): keep it
            # out of the render and out of the framing bounds below.
            obj.hide_render = True
            obj.hide_set(True)
        if obj.type == "MESH" and obj.data.shape_keys:
            for kb in obj.data.shape_keys.key_blocks[1:]:
                kb.value = 0.0
        if obj.type == "ARMATURE":
            for pb in obj.pose.bones:
                pb.location = (0.0, 0.0, 0.0)
                pb.scale = (1.0, 1.0, 1.0)
                try:
                    pb.rotation_euler = (0.0, 0.0, 0.0)
                except Exception:
                    pass
                try:
                    pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
                except Exception:
                    pass
    bpy.context.view_layer.update()
    imported_meshes = [
        o for o in imported_check
        if o.type == "MESH" and not o.name.startswith("Icosphere")
    ]
    if not imported_meshes:
        raise RuntimeError("gnm_head_webxr_check: re-imported GLB has no mesh objects")
    ck_lo, ck_hi = world_bounding_box_from_objects(imported_meshes)
    ck_target = (ck_lo + ck_hi) / 2.0
    ck_cam_data = bpy.data.cameras.new("check_camera")
    ck_cam_data.type = "ORTHO"
    ck_cam_data.sensor_fit = "HORIZONTAL"
    ck_cam_data.clip_start = 0.05
    ck_cam_data.clip_end = 50.0
    ck_cam = bpy.data.objects.new("check_camera", ck_cam_data)
    bpy.context.collection.objects.link(ck_cam)
    scene.camera = ck_cam
    ck_cam.location = ck_target + Vector((0.0, -4.0, 0.0))
    look_at(ck_cam, ck_target)
    bpy.context.view_layer.update()
    ck_m3 = ck_cam.matrix_world.to_3x3()
    ck_right = ck_m3 @ Vector((1, 0, 0))
    ck_up = ck_m3 @ Vector((0, 1, 0))
    ck_xs, ck_ys = [], []
    for c in box_corners(ck_lo, ck_hi):
        rel = c - ck_target
        ck_xs.append(rel.dot(ck_right))
        ck_ys.append(rel.dot(ck_up))
    ck_width_needed = 2.0 * max(abs(min(ck_xs)), abs(max(ck_xs))) + 0.07
    ck_height_needed = 2.0 * max(abs(min(ck_ys)), abs(max(ck_ys))) + 0.07
    ck_res_x = 1200
    ck_res_y = max(300, int(round(ck_res_x * ck_height_needed / ck_width_needed)))
    scene.render.resolution_x = ck_res_x
    scene.render.resolution_y = ck_res_y
    ck_cam_data.ortho_scale = ck_width_needed
    ck_key = add_light("check_key", 42.0, 1.4, Vector((0, 0, 0)))
    ck_fill = add_light("check_fill", 18.0, 1.2, Vector((0, 0, 0)))
    ck_rim = add_light("check_rim", 55.0, 1.0, Vector((0, 0, 0)))
    ck_key.location = ck_target + Vector((-1.3, -1.7, 1.0))
    ck_fill.location = ck_target + Vector((1.4, -1.6, 0.15))
    ck_rim.location = ck_target + Vector((0.35, 1.8, 1.15))
    for lt in (ck_key, ck_fill, ck_rim):
        look_at(lt, ck_target)
    bpy.context.view_layer.update()
    ck_pb = projected_box(scene, ck_cam, ck_lo, ck_hi)
    ck_margin = min(ck_pb[0], 1.0 - ck_pb[1], ck_pb[2], 1.0 - ck_pb[3])
    ck_within = ck_margin >= 0.005
    ck_out_png = out_dir / "gnm_head_webxr_check.png"
    scene.render.filepath = str(ck_out_png)
    t_ck_render = time.perf_counter()
    bpy.ops.render.render(write_still=True)
    timing["renders_seconds"]["gnm_head_webxr_check"] = time.perf_counter() - t_ck_render
    timing["resolutions"]["gnm_head_webxr_check"] = [ck_res_x, ck_res_y]
    ck_size, ck_std = image_stats(ck_out_png)
    ck_pass = bool(ck_within and ck_std > 0.005 and ck_size[0] >= 1000)
    checks["renders"]["gnm_head_webxr_check"] = {
        "projection_x0_x1_y0_y1": {"gnm_head_webxr": [round(v, 4) for v in ck_pb]},
        "within_frame": bool(ck_within),
        "min_frame_margin": round(float(ck_margin), 4),
        "no_overlap_x": True,
        "image_size": ck_size,
        "image_rgb_std": round(float(ck_std), 4),
        "source": "exported GLB re-imported from disk in fresh scene",
        "frontal": True,
        "neutral_morphs": True,
        "pass": ck_pass,
    }
    all_pass = all_pass and ck_pass

    checks["all_pass"] = bool(all_pass)
    checks["notes"] = (
        "Projection boxes are head bounding boxes (reference: head-region verts at/above "
        "eye_z-0.20m within |x|<=0.13m head band, gown hidden and body cropped below "
        "neck in render scene with a straight bisect plane cut; GNM: full "
        "mesh bounds at panel placement, using the same shipped materials as the "
        "export including gnm_eye_exteriors as a clear cornea (alphaMode BLEND, "
        "alpha <= 0.1) so iris/pupil discs show through the exported material; "
        "gnm_head_webxr_check is the exported GLB re-imported from disk in a fresh "
        "scene, frontal, neutral morphs) projected with "
        "world_to_camera_view. Image std is over RGB float pixels."
    )
    timing["total_in_script_seconds"] = time.perf_counter() - t_all

    (out_dir / "render_checks.json").write_text(json.dumps(checks, indent=2) + "\n", encoding="utf-8")
    (out_dir / "blender_timing.json").write_text(json.dumps(timing, indent=2) + "\n", encoding="utf-8")
    print("GNM_HEAD_TIMING " + json.dumps(timing))
    print("GNM_HEAD_CHECKS " + json.dumps(checks))
    if not all_pass:
        raise RuntimeError("one or more render checks failed; see render_checks.json")


if __name__ == "__main__":
    main()
