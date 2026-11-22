"""Wardrobe and attached assets: underwear bands, eyes, eyelashes, teeth, tongue, garments."""
from __future__ import annotations

import math
from pathlib import Path

from blender import base_body
from blender.assets import EYES_REL, IRIS, LASHES_REL, LASH_RGB, PANTS_REL, SHIRT_REL, TEETH_REL, TONGUE_REL
from blender.eyes import canthus_sclera
from blender.scene import plain_material


def underwear_bands(rig, female: bool) -> list:
    hip = (rig.matrix_world @ rig.data.bones["upperleg01.L"].head_local).z
    bands = [(hip - 0.07, hip + 0.10)]
    if female:
        nip = (rig.matrix_world @ rig.data.bones["breast.L"].tail_local).z
        bands.append((nip - 0.06, nip + 0.06))
    return bands


def underwear(basemesh, rig, female: bool) -> str:
    """Grey bands mixed into every skin material by object-space position: x within the torso,
    z within the briefs band (and the chest band for a female phenotype). Arms in T-pose sit
    above both bands, so no arm exclusion is needed."""
    bands = underwear_bands(rig, female)
    mixed = 0
    for mat in {m for m in basemesh.data.materials if m and m.use_nodes}:
        nt = mat.node_tree
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
        if out is None or not out.inputs["Surface"].links:
            continue
        skin = out.inputs["Surface"].links[0].from_socket
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(tc.outputs["Object"], sep.inputs[0])

        def math(op, a, b=None):
            m = nt.nodes.new("ShaderNodeMath")
            m.operation = op
            for i, v in enumerate((a, b)):
                if v is None:
                    continue
                if isinstance(v, (int, float)):
                    m.inputs[i].default_value = float(v)
                else:
                    nt.links.new(v, m.inputs[i])
            return m.outputs[0]

        band = None
        for lo, hi in bands:
            b = math("MULTIPLY", math("GREATER_THAN", sep.outputs["Z"], lo), math("LESS_THAN", sep.outputs["Z"], hi))
            band = b if band is None else math("MAXIMUM", band, b)
        fac = math("MULTIPLY", band, math("LESS_THAN", math("ABSOLUTE", sep.outputs["X"]), 0.24))
        grey = nt.nodes.new("ShaderNodeBsdfPrincipled")
        grey.inputs["Base Color"].default_value = (0.32, 0.33, 0.35, 1.0)
        grey.inputs["Roughness"].default_value = 0.8
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(fac, mix.inputs["Fac"])
        nt.links.new(skin, mix.inputs[1])
        nt.links.new(grey.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
        mixed += 1
    return f"underwear: {mixed} materials masked, bands {[(round(a, 3), round(b, 3)) for a, b in bands]}"


def dress(basemesh, root: Path, garments: bool = True, eye_color: str | None = None,
          lashes: str | None = None, hair_color: str | None = None, canthus: bool = False,
          mouth: bool = False) -> list[str]:
    HS = base_body._mpfb("mpfb.services.humanservice", "HumanService")
    notes = []
    eyes = HS.add_mhclo_asset(str(root / EYES_REL), basemesh, asset_type="Eyes",
                              material_type="PROCEDURAL_EYES")
    notes.append(f"eyes: {eyes.name if eyes else 'none'}")
    if eyes is not None and eye_color in IRIS:
        for m in eyes.data.materials:
            for n in m.node_tree.nodes:
                if n.type == "GROUP" and n.node_tree and n.node_tree.name == "EnhancedEye":
                    n.inputs["IrisMajorColor"].default_value = (*IRIS[eye_color][0], 1.0)
                    n.inputs["IrisMinorColor"].default_value = (*IRIS[eye_color][1], 1.0)
                    # limbal ring (iris section 4): MPFB's default is dark blue (0.056, 0.056, 0.117),
                    # which outlined brown irises in navy; use the minor colour at half value
                    n.inputs["IrisSection4Color"].default_value = (*(c * 0.5 for c in IRIS[eye_color][1]), 1.0)
                    notes.append(f"iris: {eye_color}")
    if eyes is not None and canthus:
        notes.append(canthus_sclera(eyes))
    if lashes:
        mhclo = root / LASHES_REL / f"mindfront_eyelashes_{lashes}" / f"mindfront_eyelashes_{lashes}.mhclo"
        la = HS.add_mhclo_asset(str(mhclo), basemesh, asset_type="Eyelashes", material_type="MAKESKIN")
        if la is None:
            raise SystemExit(f"render_skin: eyelashes {mhclo} did not load")
        la.data.materials.clear()
        la.data.materials.append(plain_material("Eyelashes", LASH_RGB.get(hair_color or "", LASH_RGB["dark_brown"]), rough=0.75))
        la.visible_shadow = False      # thick mesh strands cast a striped shadow on the sclera
        notes.append(f"eyelashes: mindfront_eyelashes_{lashes}, {len(la.data.polygons)} faces, colour {hair_color}, no shadow")
    for rel, kind in ((TEETH_REL, "Teeth"), (TONGUE_REL, "Tongue")) if mouth else ():
        o = HS.add_mhclo_asset(str(root / rel), basemesh, asset_type=kind, material_type="MAKESKIN")
        if o is None:
            raise SystemExit(f"render_skin: {kind} {rel} did not load")
        notes.append(f"{kind.lower()}: {o.name}, {len(o.data.polygons)} faces")
    for rel, colour in () if not garments else ((SHIRT_REL, (0.32, 0.33, 0.35)), (PANTS_REL, (0.10, 0.11, 0.13))):
        g = HS.add_mhclo_asset(str(root / rel), basemesh, asset_type="Clothes", material_type="MAKESKIN")
        if g is None:
            raise SystemExit(f"render_skin: garment {rel} did not load")
        g.data.materials.clear()
        g.data.materials.append(plain_material(f"Garment{len(notes)}", colour))
        # Lift the garment 4 mm off the body: the mhclo offsets leave nipples and shoulder
        # tips poking through on this phenotype.
        disp = g.modifiers.new(name="minimax_lift", type="DISPLACE")
        disp.strength = 0.004
        disp.mid_level = 0.0
        notes.append(f"garment: {g.name}")
    return notes
