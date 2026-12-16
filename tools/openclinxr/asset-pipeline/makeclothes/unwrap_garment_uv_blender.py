"""Blender side of apply_garment_fabric_maps.py: a unique (non-overlapping) UV layout for one garment.

    Blender --background --factory-startup --python unwrap_garment_uv_blender.py -- <in.npz> <out.npz>

in.npz: positions (V,3) float64 welded, triangles (T,3) int64.
out.npz: corner_uv (T,3,2) float64, blender_version str.

Smart UV Project cuts islands at an angle limit at one texel density, which gives the
surface-space fabric bake one texel per surface point; the caller packs them. The garment's sewing seams are not
taken from these islands; the bake reads them from the original UVs.
"""

import math
import sys

import bpy
import numpy as np

ANGLE_LIMIT_DEG = 66.0
ISLAND_MARGIN = 0.004


def main() -> None:
    src, dst = sys.argv[sys.argv.index("--") + 1 :][:2]
    data = np.load(src)
    positions = data["positions"]
    triangles = data["triangles"]
    mesh = bpy.data.meshes.new("garment")
    mesh.from_pydata(positions.tolist(), [], triangles.tolist())
    mesh.update()
    if len(mesh.polygons) != len(triangles):
        raise SystemExit(f"blender dropped faces: {len(mesh.polygons)} != {len(triangles)}")
    obj = bpy.data.objects.new("garment", mesh)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(ANGLE_LIMIT_DEG),
        island_margin=ISLAND_MARGIN,
        area_weight=0.0,
        correct_aspect=True,
        scale_to_bounds=False,
    )
    # Equal texel density on every island. Packing happens in apply_garment_fabric_maps.py:
    # Blender 5.1's pack_islands in background mode keeps the islands' scale and lays them in a
    # column covering ~4% of the square.
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    layer = mesh.uv_layers.active.data
    corner = np.zeros((len(triangles), 3, 2))
    for poly in mesh.polygons:
        if list(poly.vertices) != list(triangles[poly.index]):
            raise SystemExit(f"face {poly.index} vertex order changed")
        for k, loop in enumerate(poly.loop_indices):
            u, v = layer[loop].uv
            # glTF UV origin is the image's top-left.
            corner[poly.index, k] = (u, 1.0 - v)
    np.savez(dst, corner_uv=corner, blender_version=np.array(bpy.app.version_string))


main()
