"""Item 18z78: the materializer's eye material leaves the glTF exporter at iris_palette.EYE_ROUGHNESS.

  /Applications/Blender-5.3.app/Contents/MacOS/Blender --background --factory-startup \
    --python redit/p18z78/export_check.py

Builds a sphere with materialize_mpfb_humanoid_candidate.make_eye_material (the call the bake makes
for mat_makeclothes_library_eyes_<subject>) and a control with make_material_from_mhmat, both from
the repo's vitruvian hazel.mhmat, exports one GLB each, and prints the exported roughnessFactor.
"""

import importlib.util
import json
import struct
import sys
import tempfile
from pathlib import Path

import bpy

REPO = Path(__file__).resolve().parents[7]
MAT = REPO / "tools/openclinxr/evidence/blender/materialize_mpfb_humanoid_candidate.py"
MHMAT = REPO / "tools/openclinxr/asset-pipeline/eyes/vitruvian/hazel.mhmat"

spec = importlib.util.spec_from_file_location("materializer", MAT)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
sys.path.insert(0, str(REPO / "tools/openclinxr/asset-pipeline/anny"))
from iris_palette import EYE_ROUGHNESS  # noqa: E402


def export_roughness(make, name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_uv_sphere_add()
    obj = bpy.context.active_object
    obj.data.materials.append(make(MHMAT, name))
    out = Path(tempfile.mkdtemp()) / f"{name}.glb"
    bpy.ops.export_scene.gltf(filepath=str(out), export_format="GLB")
    b = out.read_bytes()
    jlen = struct.unpack("<I", b[12:16])[0]
    doc = json.loads(b[20:20 + jlen])
    (mat,) = [x for x in doc["materials"] if x["name"] == name]
    return mat["pbrMetallicRoughness"].get("roughnessFactor", 1.0)


eye = export_roughness(m.make_eye_material, "mat_makeclothes_library_eyes_p18z78")
ctl = export_roughness(m.make_material_from_mhmat, "mat_control_p18z78")
print(f"P18Z78 eye roughnessFactor {eye} control {ctl} EYE_ROUGHNESS {EYE_ROUGHNESS}")
ok = abs(eye - EYE_ROUGHNESS) < 1e-6 and abs(ctl - 0.5) < 1e-6
print("P18Z78 " + ("OK" if ok else "FAIL"))
sys.exit(0 if ok else 1)
