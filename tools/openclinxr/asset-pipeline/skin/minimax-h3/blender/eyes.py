"""Eyes: inner-canthus sclera shading on the MPFB eye material."""
from __future__ import annotations

# med_to, med_gain, tint: evolve t17b
SCLERA = {"med_from": 0.0180, "med_to": 0.0230, "med_gain": 0.58, "lat_from": 0.0408, "lat_to": 0.0370,
          "lat_gain": 0.30, "tint": [0.80, 0.477, 0.40], "plica_from": 0.0186, "plica_to": 0.0198,
          "plica_gain": 0.45, "plica": [0.86, 0.60, 0.56]}

SCLERA_NODES: list[dict] = []


def canthus_sclera(eyes) -> str:
    """Conjunctiva toward the canthi and the plica semilunaris on the EnhancedEye white.

    World-space |x| of the shading point drives two smoothstep tints (medial med_from -> med_to,
    lateral lat_from -> lat_to; canthus.py puts the visible medial end at |x| 18 mm) and a plica
    that fills |x| < plica_from with one soft lateral edge to plica_to (a two-sided band read as
    two parallel lines). Values: SCLERA, overridden per skin by <skin>/sclera.json (set_sclera)."""
    mw = eyes.matrix_world
    xs = [abs((mw @ v.co).x) for v in eyes.data.vertices]
    for m in eyes.data.materials:
        nt = m.node_tree
        grp = next((n for n in nt.nodes if n.type == "GROUP" and n.node_tree and n.node_tree.name == "EnhancedEye"), None)
        if grp is None or "EyeWhiteColor" not in grp.inputs:
            continue
        N = nt.nodes.new
        geo, sep = N("ShaderNodeNewGeometry"), N("ShaderNodeSeparateXYZ")
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        ax = N("ShaderNodeMath"); ax.operation = "ABSOLUTE"
        nt.links.new(sep.outputs["X"], ax.inputs[0])

        def ramp():
            r = N("ShaderNodeMapRange"); r.interpolation_type = "SMOOTHSTEP"
            nt.links.new(ax.outputs[0], r.inputs["Value"])
            return r
        med, lat, band = ramp(), ramp(), ramp()
        add = N("ShaderNodeMath"); add.operation = "ADD"; add.use_clamp = True
        nt.links.new(med.outputs["Result"], add.inputs[0]); nt.links.new(lat.outputs["Result"], add.inputs[1])
        mix = N("ShaderNodeMix"); mix.data_type = "RGBA"
        mix.inputs["A"].default_value = tuple(grp.inputs["EyeWhiteColor"].default_value)
        nt.links.new(add.outputs[0], mix.inputs["Factor"])
        mix2 = N("ShaderNodeMix"); mix2.data_type = "RGBA"
        nt.links.new(mix.outputs["Result"], mix2.inputs["A"])
        nt.links.new(band.outputs["Result"], mix2.inputs["Factor"])
        nt.links.new(mix2.outputs["Result"], grp.inputs["EyeWhiteColor"])
        SCLERA_NODES.append({"med": med, "lat": lat, "band": band, "mix": mix, "mix2": mix2})
    set_sclera(SCLERA)
    return f"canthus sclera: eye |x| {min(xs) * 1000:.1f}..{max(xs) * 1000:.1f} mm world"


def set_sclera(p: dict) -> None:
    def rng(r, a, b, lo, hi):
        r.inputs["From Min"].default_value, r.inputs["From Max"].default_value = a, b
        r.inputs["To Min"].default_value, r.inputs["To Max"].default_value = lo, hi
    for n in SCLERA_NODES:
        rng(n["med"], p["med_from"], p["med_to"], p["med_gain"], 0.0)
        rng(n["lat"], p["lat_to"], p["lat_from"], 0.0, p["lat_gain"])
        rng(n["band"], p["plica_from"], p["plica_to"], p["plica_gain"], 0.0)
        n["mix"].inputs["B"].default_value = (*p["tint"], 1.0)
        n["mix2"].inputs["B"].default_value = (*p["plica"], 1.0)
