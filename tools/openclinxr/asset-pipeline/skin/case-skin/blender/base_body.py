"""Blender 5.3 + MPFB 2.0.18: build the case body and export mesh.npz.

Run:  blender --background --factory-startup --python base_body.py -- \
          --phenotype <phenotype.json> --out <dir>

mesh.npz holds the evaluated basemesh (macros applied, helpers kept so vertex
indices match MPFB's base.obj): vertices, vertex normals, polygon loops, loop UVs
('UVMap'), the 'body' vertex-group mask, and weights for the default-rig bones the
regions use. Height stays at MPFB's default macro (design: Non-Goals, Stature).
"""
from __future__ import annotations

import argparse
import importlib
import json
import sys
from pathlib import Path

import bpy  # type: ignore
import numpy as np

HERE = Path(__file__).resolve().parents[1]
EXPECTED_BLENDER = (5, 3, 0)
EXPECTED_MPFB = "2.0.18"


def _repo_root() -> Path:
    p = HERE
    for _ in range(8):
        if (p / "pnpm-workspace.yaml").exists():
            return p
        p = p.parent
    raise RuntimeError("repo root not found")


def _mpfb(module: str, name: str):
    for m in list(sys.modules):
        if m.endswith(module):
            return getattr(importlib.import_module(m), name)
    raise ImportError(module)


def enable_mpfb() -> str:
    if tuple(bpy.app.version) != EXPECTED_BLENDER:
        raise SystemExit(f"base_body: Blender {bpy.app.version_string}, expected 5.3.0")
    bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mpfb")
    import addon_utils  # type: ignore
    for mod in addon_utils.modules():
        if mod.__name__ == "bl_ext.user_default.mpfb":
            info = addon_utils.module_bl_info(mod)
            version = ".".join(str(v) for v in info.get("version", ()))
            break
    else:
        version = "unknown"
    if version != EXPECTED_MPFB:
        raise SystemExit(f"base_body: MPFB {version}, expected {EXPECTED_MPFB}")
    return version


def macros_from_phenotype(phenotype: dict) -> tuple[dict, dict]:
    sys.path.insert(0, str(_repo_root() / "packages/openclinxr/factory-stations/src/body_param"))
    from phenotype_macros import derive_macro_dict_from_authored_phenotype  # type: ignore
    macro, derivation = derive_macro_dict_from_authored_phenotype(phenotype)
    derivation["height"] = "default (not solved: the hm08 UV layout does not depend on stature)"
    return macro, derivation


def build_human(phenotype: dict):
    """Shared by render_skin.py: returns (basemesh, rig, macro, derivation)."""
    HS = _mpfb("mpfb.services.humanservice", "HumanService")
    macro, derivation = macros_from_phenotype(phenotype)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    basemesh = HS.create_human(macro_detail_dict=macro)
    rig = HS.add_builtin_rig(basemesh, "default")
    return basemesh, rig, macro, derivation


REGION_BONES = (
    "head", "jaw", "neck01", "neck02", "neck03",
    "lowerarm01.L", "lowerarm02.L", "wrist.L", "lowerarm01.R", "lowerarm02.R", "wrist.R",
)
FACE_BONE_PREFIXES = ("levator", "oculi", "oris", "orbicularis", "risorius", "temporalis", "special", "eye.")
HAND_BONE_PREFIXES = ("finger", "metacarpal")


def export_mesh(basemesh, out: Path) -> dict:
    mask_mods = [m for m in basemesh.modifiers if m.type == "MASK"]
    for m in mask_mods:
        m.show_viewport = False
    arm_mods = [m for m in basemesh.modifiers if m.type == "ARMATURE"]
    for m in arm_mods:
        m.show_viewport = False
    dg = bpy.context.evaluated_depsgraph_get()
    ev = basemesh.evaluated_get(dg)
    me = ev.to_mesh()
    nv = len(me.vertices)
    verts = np.empty(nv * 3, np.float64)
    me.vertices.foreach_get("co", verts)
    verts = verts.reshape(nv, 3)
    vnorm = np.empty(nv * 3, np.float64)
    me.vertex_normals.foreach_get("vector", vnorm)
    vnorm = vnorm.reshape(nv, 3)
    npoly = len(me.polygons)
    pstart = np.empty(npoly, np.int64)
    pcount = np.empty(npoly, np.int64)
    me.polygons.foreach_get("loop_start", pstart)
    me.polygons.foreach_get("loop_total", pcount)
    nl = len(me.loops)
    lvert = np.empty(nl, np.int64)
    me.loops.foreach_get("vertex_index", lvert)
    uvl = me.uv_layers["UVMap"].data
    luv = np.empty(nl * 2, np.float64)
    uvl.foreach_get("uv", luv)
    luv = luv.reshape(nl, 2)
    ev.to_mesh_clear()

    groups = {g.index: g.name for g in basemesh.vertex_groups}
    wanted = [n for n in groups.values()
              if n == "body" or n in REGION_BONES
              or n.startswith(FACE_BONE_PREFIXES) or n.startswith(HAND_BONE_PREFIXES)]
    col = {n: i for i, n in enumerate(sorted(wanted))}
    weights = np.zeros((nv, len(col)), np.float32)
    for v in basemesh.data.vertices:
        for g in v.groups:
            name = groups.get(g.group)
            if name in col:
                weights[v.index, col[name]] = g.weight
    names = np.array(sorted(wanted))
    np.savez_compressed(out / "mesh.npz", vertices=verts, vertex_normals=vnorm,
                        poly_start=pstart, poly_count=pcount, loop_vert=lvert, loop_uv=luv,
                        weights=weights, weight_names=names)
    for m in mask_mods + arm_mods:
        m.show_viewport = True
    return {"vertices": nv, "polygons": npoly, "loops": nl, "groups": len(names)}


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--phenotype", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    phenotype = json.loads(Path(a.phenotype).read_text(encoding="utf-8"))
    mpfb_version = enable_mpfb()
    basemesh, _rig, macro, derivation = build_human(phenotype)
    stats = export_mesh(basemesh, out)
    record = {"stage": "base_body", "blender": bpy.app.version_string, "mpfb": mpfb_version,
              "macro": macro, "derivation": derivation, **stats}
    (out / "base-body.json").write_text(json.dumps(record, indent=2, sort_keys=True) + "\n")
    print(json.dumps(record, sort_keys=True))


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
