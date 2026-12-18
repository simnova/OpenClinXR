#!/usr/bin/env python3
"""A32 S4 provenance probe (Blender --python): which materials does the shipped
GLB actually carry on its skin mesh — is the painted scalp placeholder present
or retired by the fitted-hair rule? Usage:
  Blender -b --factory-startup --python a32-probe-glb-materials.py -- GLB OUT.json
"""
import json, sys
from pathlib import Path
import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
glb, out_path = argv[0], argv[1]
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete(use_global=False)
bpy.ops.import_scene.gltf(filepath=glb)
meshes = []
for o in bpy.data.objects:
    if o.type != "MESH":
        continue
    mats = [s.material.name if s.material else None for s in o.material_slots]
    poly_by_mat = {}
    for p in o.data.polygons:
        name = mats[p.material_index] if p.material_index < len(mats) else None
        poly_by_mat[name] = poly_by_mat.get(name, 0) + 1
    meshes.append({"name": o.name, "verts": len(o.data.vertices), "polys": len(o.data.polygons),
                   "materials": mats, "polysByMaterial": {str(k): v for k, v in poly_by_mat.items()}})
scalp_present = any("scalp_hair_surface" in (m or "") or "mesh_native_scalp" in (m or "")
                    for mes in meshes for m in mes["materials"])
report = {"glb": glb, "scalpPlaceholderMaterialPresent": scalp_present,
          "allMaterials": [m.name for m in bpy.data.materials], "meshes": meshes}
Path(out_path).write_text(json.dumps(report, indent=1) + "\n")
print(f"SCALP_PLACEHOLDER_PRESENT {scalp_present} meshes={len(meshes)} -> {out_path}", flush=True)
