"""Alternative 4 check (design Round 3): bake MPFB LAYERED skin's diffuse colour to a 4096 atlas.

Run:  blender --background --factory-startup --python bake_layered.py -- \
          --phenotype <json> --mhmat <control .mhmat> --out <png>

Cycles DIFFUSE bake, colour only (no direct or indirect light), onto UVMap. Procedural bump is a
normal-map effect and is not in this albedo.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import bpy  # type: ignore

sys.path.insert(0, str(Path(__file__).resolve().parent))
import base_body  # noqa: E402


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--phenotype", required=True)
    ap.add_argument("--mhmat", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", type=int, default=4096)
    a = ap.parse_args(argv)
    base_body.enable_mpfb()
    basemesh, _, _, _ = base_body.build_human(json.loads(Path(a.phenotype).read_text()))
    HS = base_body._mpfb("mpfb.services.humanservice", "HumanService")
    HS.set_character_skin(a.mhmat, basemesh, skin_type="LAYERED")
    img = bpy.data.images.new("layered_bake", a.size, a.size, alpha=False, float_buffer=False)
    mats = [m for m in basemesh.data.materials if m and m.use_nodes]
    for m in mats:
        n = m.node_tree.nodes.new("ShaderNodeTexImage")
        n.image = img
        m.node_tree.nodes.active = n
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = 16
    sc.cycles.device = "CPU"
    bpy.ops.object.select_all(action="DESELECT")
    basemesh.select_set(True)
    bpy.context.view_layer.objects.active = basemesh
    sc.render.bake.use_pass_direct = False
    sc.render.bake.use_pass_indirect = False
    sc.render.bake.use_pass_color = True
    sc.render.bake.margin = 8
    bpy.ops.object.bake(type="DIFFUSE")
    img.filepath_raw = a.out
    img.file_format = "PNG"
    img.save()
    print(json.dumps({"stage": "bake_layered", "out": a.out, "materials": [m.name for m in mats]}))


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
