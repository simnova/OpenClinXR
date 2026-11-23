"""Skin shaders on Human.body: lip detail and procedural pores (cells, furrows, lines)."""
from __future__ import annotations

from math import pi as PI
from pathlib import Path

import bpy  # type: ignore


def lip_shader(basemesh, skin_dir: Path, gain: float) -> str:
    """Resolution-independent lip relief in MPFB's Human.lips material. The atlas gives the lips
    ~4 texels/mm (2.5 render px per texel at a 2560 face close-up), so baked lines render soft.
    UV x runs across the lip on the hm08 face island: vertical lines = noise stretched along x.
    Height = lines (depth-modulated) + micro relief, masked by lip-fields.png R (vermilion) when
    the skin has one; drives a bump after MPFB's normal map and a roughness offset."""
    mat = next((m for m in basemesh.data.materials if m and m.name.endswith(".lips")), None)
    if mat is None or gain <= 0:
        return "lip shader: off"
    nt = mat.node_tree
    N, Lk = nt.nodes, nt.links
    uv = N.new("ShaderNodeTexCoord")

    def noise(sx, sy, detail, rough, distort, offset):
        mp = N.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (sx, sy, 1.0)
        mp.inputs["Location"].default_value = (offset, offset * 0.37, 0.0)
        Lk.new(uv.outputs["UV"], mp.inputs["Vector"])
        nz = N.new("ShaderNodeTexNoise")
        nz.inputs["Scale"].default_value = 1.0
        nz.inputs["Detail"].default_value = detail
        nz.inputs["Roughness"].default_value = rough
        nz.inputs["Distortion"].default_value = distort
        Lk.new(mp.outputs["Vector"], nz.inputs["Vector"])
        return nz.outputs["Fac"]

    def math(op, a, b):
        m = N.new("ShaderNodeMath")
        m.operation = op
        for i, x in enumerate((a, b)):
            if isinstance(x, (int, float)):
                m.inputs[i].default_value = x
            else:
                Lk.new(x, m.inputs[i])
        return m.outputs[0]

    lines = math("SUBTRACT", noise(200.0, 1000.0, 2.0, 0.5, 0.4, 3.1), 0.5)       # ~1 mm spacing
    depth = noise(260.0, 260.0, 1.0, 0.5, 0.0, 7.7)                              # groove depth varies
    micro = math("SUBTRACT", noise(2600.0, 2600.0, 2.0, 0.5, 0.0, 1.3), 0.5)     # fine relief
    h = math("ADD", math("MULTIPLY", lines, math("MULTIPLY", depth, 2.0)), math("MULTIPLY", micro, 0.2))
    fields = skin_dir / "lip-fields.png"
    if fields.exists():
        img = N.new("ShaderNodeTexImage")
        img.image = bpy.data.images.load(str(fields))
        img.image.colorspace_settings.name = "Non-Color"
        sep = N.new("ShaderNodeSeparateColor")
        Lk.new(img.outputs["Color"], sep.inputs["Color"])
        h = math("MULTIPLY", h, sep.outputs["Red"])
    bump = N.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = min(1.0, gain)
    bump.inputs["Distance"].default_value = 0.0004 * gain
    Lk.new(h, bump.inputs["Height"])
    Lk.new(N["bumpmap"].outputs["Normal"], bump.inputs["Normal"])
    bsdf = N["Principled BSDF"]
    Lk.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    r = math("ADD", N["roughnessmapTexture"].outputs["Color"], math("MULTIPLY", h, -0.12 * gain))
    Lk.new(r, bsdf.inputs["Roughness"])
    return f"lip shader: gain {gain}, mask {'lip-fields' if fields.exists() else 'material'}"


PORE_ROUGH = 0.08   # roughness added at a pit centre (h = -1); 0.2 read as matte spots on the shiny nose

PORE_RADIUS = 0.5   # pit radius as a fraction of the Voronoi cell; smaller reads as dark specks

# body microrelief (half-width mm, depth in pit units; bump Distance 60 um = 1): adult volar forearm
# ~1.0 closed polygon per mm2 (Trojahn 2015, Skin Res Technol); primary lines 30-100 um deep,
# secondary 5-40 um (PMC9838641). Secondary cells at half the primary size.
FURROW_PRIMARY = (0.08, 0.6)

FURROW_SECONDARY = (0.05, 0.25)

# oriented primary lines (--furrow-lines): long near-straight furrows in 3 sets, two crossing at +-30 deg
# to the limb axis (world X in T-pose) and a weaker circumferential set, forming rhomboids. (dir, depth scale)
LINE_SETS = (((0.5, 0.612, 0.612), 1.0), ((-0.5, 0.612, 0.612), 1.0), ((1.0, 0.0, 0.0), 0.5))

# glabrous ridges (--ridges): fingerpad ridge period 0.458 mm (Cornuault 2015), height ~100 um; kept subtle (operator:
# blend the palm with the handprint). Depth in pit units; ridges run across the hand axis (world X in T-pose), the
# phase warped by low-frequency noise so they flow and loop like dermatoglyphic fields.
RIDGE_DEPTH = 0.35
RIDGE_WARP = (14.0, 6.0)    # (cycles of phase warp, noise feature size mm)


def pore_shader(basemesh, skin_dir: Path, gain: float, spacing_mm: float, body_mm: float = 0.0,
                furrow_mm: float = 0.0, cavity: float = 0.0, lines_mm: float = 0.0,
                rough: float = PORE_ROUGH, depth: float = 1.0, spec_occl: float = 0.0, graze: float = 0.0,
                micro: str = "", micro_mm: float = 50.0, micro_amp: float = 0.0,
                lines_small_mm: float = 0.0, ridge_mm: float = 0.0, ridge_depth: float = RIDGE_DEPTH,
                lines_xl_mm: float = 0.0, bare_nails: bool = False, sss_cavity: float = 0.0) -> str:
    """Pores at one physical scale on every skin material (lips excluded). The atlas resolves
    0.15-0.6 mm detail only on the face (0.16-0.24 mm/texel); arms, torso and legs sit at
    0.32-0.54 mm/texel, so their pores cannot live in the maps. Two object-space Voronoi (F1)
    lattices, --pore-spacing mm and 1.5x that; each cell's pit radius varies with its random
    colour (0.6..1.4 x PORE_RADIUS). With pore-map.png in the skin (pore_map.py), R x 1.5 scales
    the pit depth, G picks the coarse lattice and B x 2 scales the pit radius; without it, depth 1
    on the fine lattice. bare_nails: the finger- and toenail materials get no pore shader (operator 2026-11-23:
    "no mesh should be on fingernails"). sss_cavity k: a nonzero unlinked Subsurface Weight w becomes w x max(0, 1 + h x k),
    so a pit (h -1 at its centre) scatters less and keeps its diffuse shading (skin-optics plan P3)."""
    if gain <= 0:
        return "pore shader: off"
    pmap = skin_dir / "pore-map.png"
    done = []
    skip = (".lips", ".fingernails", ".toenails") if bare_nails else (".lips",)
    for mat in {m for m in basemesh.data.materials if m and m.use_nodes and not m.name.endswith(skip)}:
        nt = mat.node_tree
        N, Lk = nt.nodes, nt.links
        if "bumpmap" not in N or "Principled BSDF" not in N:
            continue
        tc = N.new("ShaderNodeTexCoord")

        def math(op, x, y):
            m = N.new("ShaderNodeMath")
            m.operation = op
            for k, val in enumerate((x, y)):
                if isinstance(val, (int, float)):
                    m.inputs[k].default_value = val
                else:
                    Lk.new(val, m.inputs[k])
            return m.outputs[0]

        pm = None
        if pmap.exists():
            img = N.new("ShaderNodeTexImage")
            img.image = bpy.data.images.get(pmap.name) or bpy.data.images.load(str(pmap))
            img.image.colorspace_settings.name = "Non-Color"
            pm = N.new("ShaderNodeSeparateColor")
            Lk.new(img.outputs["Color"], pm.inputs["Color"])

        def pits(mm, frac=PORE_RADIUS):
            vor = N.new("ShaderNodeTexVoronoi")
            vor.feature = "F1"
            vor.inputs["Scale"].default_value = 1000.0 / mm
            vor.inputs["Randomness"].default_value = 0.9
            Lk.new(tc.outputs["Object"], vor.inputs["Vector"])
            sep = N.new("ShaderNodeSeparateColor")
            Lk.new(vor.outputs["Color"], sep.inputs["Color"])
            radius = math("ADD", math("MULTIPLY", sep.outputs["Red"], 0.8 * frac), 0.6 * frac)
            if pm is not None:
                radius = math("MULTIPLY", radius, math("MULTIPLY", pm.outputs["Blue"], 2.0))
            ramp = N.new("ShaderNodeMapRange")
            ramp.interpolation_type = "SMOOTHERSTEP"
            ramp.inputs["From Min"].default_value = 0.0
            Lk.new(radius, ramp.inputs["From Max"])
            ramp.inputs["To Min"].default_value = 0.0
            ramp.inputs["To Max"].default_value = 1.0
            Lk.new(vor.outputs["Distance"], ramp.inputs["Value"])
            return math("SUBTRACT", ramp.outputs["Result"], 1.0)       # 0 on skin, -1 at a pit centre

        def furrows(mm, half_w_mm, depth, seed):
            # microrelief furrow network: Voronoi cell edges, 4D with a seed so cells do not share the pit lattice
            vor = N.new("ShaderNodeTexVoronoi")
            vor.voronoi_dimensions = "4D"
            vor.feature = "DISTANCE_TO_EDGE"
            vor.inputs["Scale"].default_value = 1000.0 / mm
            vor.inputs["Randomness"].default_value = 1.0
            vor.inputs["W"].default_value = seed
            Lk.new(tc.outputs["Object"], vor.inputs["Vector"])
            ramp = N.new("ShaderNodeMapRange")
            ramp.interpolation_type = "SMOOTHERSTEP"
            ramp.inputs["From Min"].default_value = 0.0
            ramp.inputs["From Max"].default_value = half_w_mm / mm
            ramp.inputs["To Min"].default_value = -depth
            ramp.inputs["To Max"].default_value = 0.0
            Lk.new(vor.outputs["Distance"], ramp.inputs["Value"])
            return ramp.outputs["Result"]                               # 0 on a plateau, -depth in a furrow

        def lines(mm, half_w_mm, depth, d, seed):
            # parallel furrows: distance to the nearest level of p.d at mm spacing, wobbled by noise,
            # depth varied per line by a second noise
            dot = N.new("ShaderNodeVectorMath")
            dot.operation = "DOT_PRODUCT"
            Lk.new(tc.outputs["Object"], dot.inputs[0])
            dot.inputs[1].default_value = d
            wob = N.new("ShaderNodeTexNoise")
            wob.noise_dimensions = "4D"
            wob.inputs["Scale"].default_value = 1000.0 / (6 * mm)
            wob.inputs["W"].default_value = seed
            Lk.new(tc.outputs["Object"], wob.inputs["Vector"])
            u = math("ADD", math("MULTIPLY", dot.outputs["Value"], 1000.0 / mm), math("MULTIPLY", wob.outputs["Fac"], 1.5))
            dist = math("SUBTRACT", 0.5, math("ABSOLUTE", math("SUBTRACT", math("FRACT", u, 0.0), 0.5), 0.0))
            ramp = N.new("ShaderNodeMapRange")
            ramp.interpolation_type = "SMOOTHERSTEP"
            ramp.inputs["From Min"].default_value = 0.0
            ramp.inputs["From Max"].default_value = half_w_mm / mm
            ramp.inputs["To Min"].default_value = -1.0
            ramp.inputs["To Max"].default_value = 0.0
            Lk.new(dist, ramp.inputs["Value"])
            var = N.new("ShaderNodeTexNoise")
            var.noise_dimensions = "4D"
            var.inputs["Scale"].default_value = 1000.0 / (3 * mm)
            var.inputs["W"].default_value = seed + 11.0
            Lk.new(tc.outputs["Object"], var.inputs["Vector"])
            amp = math("MULTIPLY", math("ADD", math("MULTIPLY", var.outputs["Fac"], 1.4), 0.3), depth)
            return math("MULTIPLY", ramp.outputs["Result"], amp)

        fine, coarse = pits(spacing_mm), pits(1.5 * spacing_mm)
        if pm is not None:
            mix = N.new("ShaderNodeMix")
            mix.data_type = "FLOAT"
            Lk.new(pm.outputs["Green"], mix.inputs["Factor"])
            Lk.new(fine, mix.inputs["A"])
            Lk.new(coarse, mix.inputs["B"])
            h = math("MULTIPLY", mix.outputs["Result"], math("MULTIPLY", pm.outputs["Red"], 1.5))
        else:
            h = fine
        bmap = skin_dir / "pore-body.png"
        hb = None
        if (body_mm > 0 or furrow_mm > 0 or lines_mm > 0) and bmap.exists():
            # follicle-spaced lattice off the face: same pit size in mm as the fine lattice, lower density;
            # body_mm 0 keeps the face lattices there and the relief below is added on top (pore-regression r4)
            bimg = N.new("ShaderNodeTexImage")
            bimg.image = bpy.data.images.get(bmap.name) or bpy.data.images.load(str(bmap))
            bimg.image.colorspace_settings.name = "Non-Color"
            sparse = pits(body_mm, PORE_RADIUS * spacing_mm / body_mm) if body_mm > 0 else 0.0
            if furrow_mm > 0:
                for cell, half_w, f_depth, seed in ((furrow_mm, *FURROW_PRIMARY, 3.7),
                                                  (0.5 * furrow_mm, *FURROW_SECONDARY, 8.1)):
                    sparse = math("MINIMUM", sparse, furrows(cell, half_w, f_depth, seed))
            fmap = skin_dir / "furrow-map.png"
            regional = lines_mm > 0 and lines_small_mm > 0 and body_mm <= 0 and fmap.exists()
            if regional:
                # pore_map --furrow-regions: R strength / 1.5, G large-net share, B circumferential-set depth.
                # Two nets at fixed spacings, blended by G (a spatially varying spacing would chirp the line phase).
                rimg = N.new("ShaderNodeTexImage")
                rimg.image = bpy.data.images.get(fmap.name) or bpy.data.images.load(str(fmap))
                rimg.image.colorspace_settings.name = "Non-Color"
                fsep = N.new("ShaderNodeSeparateColor")
                Lk.new(rimg.outputs["Color"], fsep.inputs["Color"])
                nets = []
                for mm, base in ((lines_small_mm, 5.3), (lines_mm, 41.9)):
                    net = 0.0
                    for k, (d, scale) in enumerate(LINE_SETS):
                        dep = (math("MULTIPLY", fsep.outputs["Blue"], FURROW_PRIMARY[1]) if d == (1.0, 0.0, 0.0)
                               else FURROW_PRIMARY[1] * scale)
                        net = math("MINIMUM", net, lines(mm, FURROW_PRIMARY[0], dep, d, base + 7 * k))
                    nets.append(net)
                nmix = N.new("ShaderNodeMix")
                nmix.data_type = "FLOAT"
                Lk.new(fsep.outputs["Green"], nmix.inputs["Factor"])
                Lk.new(nets[0], nmix.inputs["A"])
                Lk.new(nets[1], nmix.inputs["B"])
                net = nmix.outputs["Result"]
                xmap = skin_dir / "furrow-xl.png"
                if lines_xl_mm > 0 and xmap.exists():
                    # pore_map --forearm-xl: the forearm's own larger net, blended in by furrow-xl.png
                    ximg = N.new("ShaderNodeTexImage")
                    ximg.image = bpy.data.images.get(xmap.name) or bpy.data.images.load(str(xmap))
                    ximg.image.colorspace_settings.name = "Non-Color"
                    xl = 0.0
                    for k, (d, scale) in enumerate(LINE_SETS):
                        dep = (math("MULTIPLY", fsep.outputs["Blue"], FURROW_PRIMARY[1]) if d == (1.0, 0.0, 0.0)
                               else FURROW_PRIMARY[1] * scale)
                        xl = math("MINIMUM", xl, lines(lines_xl_mm, FURROW_PRIMARY[0], dep, d, 77.7 + 7 * k))
                    xmix = N.new("ShaderNodeMix")
                    xmix.data_type = "FLOAT"
                    Lk.new(ximg.outputs["Color"], xmix.inputs["Factor"])
                    Lk.new(net, xmix.inputs["A"])
                    Lk.new(xl, xmix.inputs["B"])
                    net = xmix.outputs["Result"]
                sparse = math("MULTIPLY", net, math("MULTIPLY", fsep.outputs["Red"], 1.5))
            elif lines_mm > 0:
                for k, (d, scale) in enumerate(LINE_SETS):
                    sparse = math("MINIMUM", sparse, lines(lines_mm, FURROW_PRIMARY[0], FURROW_PRIMARY[1] * scale, d, 5.3 + 7 * k))
            micro_h = None
            if micro and micro_amp > 0:
                # tiled microrelief height (micro_height.py), box-projected in object space at micro_mm per tile;
                # std micro_amp pit units; drives the bump height only (no cavity/roughness/spec terms), body only via pore-body.png
                mimg = N.new("ShaderNodeTexImage")
                mimg.image = bpy.data.images.get(Path(micro).name) or bpy.data.images.load(str(micro))
                mimg.image.colorspace_settings.name = "Non-Color"
                mimg.projection, mimg.projection_blend = "BOX", 0.3
                sc = N.new("ShaderNodeVectorMath")
                sc.operation = "SCALE"
                Lk.new(tc.outputs["Object"], sc.inputs[0])
                sc.inputs["Scale"].default_value = 1000.0 / micro_mm
                Lk.new(sc.outputs["Vector"], mimg.inputs["Vector"])
                micro_h = math("MULTIPLY", math("SUBTRACT", mimg.outputs["Color"], 0.5), 8.0 * micro_amp)
            if pm is not None:
                sparse = math("MULTIPLY", sparse, math("MULTIPLY", pm.outputs["Red"], 1.5))
            wmap = skin_dir / "furrow-weight.png"
            if body_mm <= 0 and wmap.exists() and not regional:     # pore_map --glabrous: no furrow net on the palms
                fimg = N.new("ShaderNodeTexImage")
                fimg.image = bpy.data.images.get(wmap.name) or bpy.data.images.load(str(wmap))
                fimg.image.colorspace_settings.name = "Non-Color"
                sparse = math("MULTIPLY", sparse, fimg.outputs["Color"])
            gmap = skin_dir / "ridge-weight.png"
            if body_mm <= 0 and ridge_mm > 0 and gmap.exists():
                # pore_map --furrow-regions: palm and finger pads get ridges in place of the net; follicle pits halved
                # there (glabrous skin has no hair follicles, only sweat pores on the ridge crests)
                gimg = N.new("ShaderNodeTexImage")
                gimg.image = bpy.data.images.get(gmap.name) or bpy.data.images.load(str(gmap))
                gimg.image.colorspace_settings.name = "Non-Color"
                gw = gimg.outputs["Color"]
                h = math("MULTIPLY", h, math("SUBTRACT", 1.0, math("MULTIPLY", gw, 0.5)))
                dot = N.new("ShaderNodeVectorMath")
                dot.operation = "DOT_PRODUCT"
                Lk.new(tc.outputs["Object"], dot.inputs[0])
                dot.inputs[1].default_value = (1.0, 0.0, 0.0)
                wob = N.new("ShaderNodeTexNoise")
                wob.noise_dimensions = "4D"
                wob.inputs["Scale"].default_value = 1000.0 / RIDGE_WARP[1]
                wob.inputs["W"].default_value = 71.3
                Lk.new(tc.outputs["Object"], wob.inputs["Vector"])
                ph = math("ADD", math("MULTIPLY", dot.outputs["Value"], 2000.0 * PI / ridge_mm),
                          math("MULTIPLY", wob.outputs["Fac"], 2 * PI * RIDGE_WARP[0]))
                ridge = math("MULTIPLY", math("SUBTRACT", math("MULTIPLY", math("COSINE", ph, 0.0), 0.5), 0.5), ridge_depth)
                sparse = math("MINIMUM", sparse, math("MULTIPLY", ridge, gw))
            if body_mm <= 0:
                sparse = math("MINIMUM", h, sparse)
            bmix = N.new("ShaderNodeMix")
            bmix.data_type = "FLOAT"
            Lk.new(bimg.outputs["Color"], bmix.inputs["Factor"])
            Lk.new(h, bmix.inputs["A"])
            Lk.new(sparse, bmix.inputs["B"])
            h = bmix.outputs["Result"]
            if micro_h is not None:
                hb = math("ADD", h, math("MULTIPLY", micro_h, bimg.outputs["Color"]))
        bump = N.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = min(1.0, gain)
        if graze > 0:   # bump has no masking: at grazing view a pit hides behind its rim; fade the bump by N.V / graze
            geo = N.new("ShaderNodeNewGeometry")
            ndv = N.new("ShaderNodeVectorMath")
            ndv.operation = "DOT_PRODUCT"
            Lk.new(geo.outputs["Normal"], ndv.inputs[0])
            Lk.new(geo.outputs["Incoming"], ndv.inputs[1])
            fade = math("MULTIPLY", ndv.outputs["Value"], 1.0 / graze)
            fade.node.use_clamp = True
            Lk.new(math("MULTIPLY", fade, min(1.0, gain)), bump.inputs["Strength"])
        bump.inputs["Distance"].default_value = 0.00006 * gain * depth
        Lk.new(hb if hb is not None else h, bump.inputs["Height"])
        bsdf = N["Principled BSDF"]
        prev = bsdf.inputs["Normal"].links[0].from_socket if bsdf.inputs["Normal"].is_linked else N["bumpmap"].outputs["Normal"]
        Lk.new(prev, bump.inputs["Normal"])
        Lk.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        if cavity > 0 and bsdf.inputs["Base Color"].is_linked:   # bump has no self-occlusion: darken the pit floor
            mixc = N.new("ShaderNodeMix")
            mixc.data_type = "RGBA"
            mixc.blend_type = "MULTIPLY"
            mixc.inputs["Factor"].default_value = 1.0
            Lk.new(bsdf.inputs["Base Color"].links[0].from_socket, mixc.inputs["A"])
            c = math("ADD", math("MULTIPLY", h, cavity), 1.0)
            comb = N.new("ShaderNodeCombineColor")
            for ch in ("Red", "Green", "Blue"):
                Lk.new(c, comb.inputs[ch])
            Lk.new(comb.outputs["Color"], mixc.inputs["B"])
            Lk.new(mixc.outputs["Result"], bsdf.inputs["Base Color"])
        sw = bsdf.inputs["Subsurface Weight"]
        if sss_cavity > 0 and not sw.is_linked and sw.default_value > 0:   # pits scatter less: keep their diffuse shading
            Lk.new(math("MULTIPLY", sw.default_value, math("MAXIMUM", math("ADD", math("MULTIPLY", h, sss_cavity), 1.0), 0.0)), sw)
        if bsdf.inputs["Roughness"].is_linked:      # pits hold sebum and shade: rougher, no sparkle
            r_src = bsdf.inputs["Roughness"].links[0].from_socket
            Lk.new(math("SUBTRACT", r_src, math("MULTIPLY", h, rough)), bsdf.inputs["Roughness"])
        if spec_occl > 0:     # bump has no self-shadowing: the lit pit wall sparkles; occlude its specular
            sock = bsdf.inputs["Specular IOR Level"]
            src = sock.links[0].from_socket if sock.is_linked else sock.default_value
            Lk.new(math("MULTIPLY", src, math("MAXIMUM", math("ADD", math("MULTIPLY", h, spec_occl), 1.0), 0.0)), sock)
        done.append(mat.name)
    return (f"pore shader: gain {gain}, spacing {spacing_mm} mm, body spacing {body_mm} mm, furrow cell {furrow_mm} mm, lines {lines_mm} mm, "
            f"{f'lines small {lines_small_mm} mm (furrow-map), ' if lines_small_mm > 0 else ''}{f'lines xl {lines_xl_mm} mm, ' if lines_xl_mm > 0 else ''}"
            f"{'bare nails, ' if bare_nails else ''}{f'ridges {ridge_mm} mm x {ridge_depth}, ' if ridge_mm > 0 else ''}"
            f"{f'sss cavity {sss_cavity}, ' if sss_cavity > 0 else ''}cavity {cavity}, map {'pore-map' if pmap.exists() else 'none'}, body map {(skin_dir / 'pore-body.png').exists()}, "
            f"materials {sorted(done)}")


def skin_coat(basemesh, skin_dir: Path, weight: float, ior: float = 1.4, rough_scale: float = 0.75,
              spec_scale: float = 0.5, rough_up: float = 1.15) -> str:
    """Two-lobe T-zone specular (skin-optics plan P6): a sharp sebum coat over a broader matte base, masked by
    tzone.png (ops/tzone.py). Inside the mask m: Coat Weight = weight x m, Coat IOR ior, Coat Roughness = base
    roughness x rough_scale; base Specular IOR Level x (1 - (1 - spec_scale) m) and base Roughness x
    (1 + (rough_up - 1) m), clamped, so total normal-incidence reflectance stays about constant. Lips excluded.
    Call before pore_shader, which wraps the sockets it finds linked."""
    mpath = skin_dir / "tzone.png"
    if weight <= 0 or not mpath.exists():
        return f"skin coat: off ({'no tzone.png' if weight > 0 else 'weight 0'})"
    done = []
    for mat in {m for m in basemesh.data.materials if m and m.use_nodes and not m.name.endswith(".lips")}:
        N, Lk = mat.node_tree.nodes, mat.node_tree.links
        bsdf = N.get("Principled BSDF")
        if bsdf is None:
            continue

        def math(op, x, y, clamp=False):
            m = N.new("ShaderNodeMath")
            m.operation, m.use_clamp = op, clamp
            for k, val in enumerate((x, y)):
                if isinstance(val, (int, float)):
                    m.inputs[k].default_value = val
                else:
                    Lk.new(val, m.inputs[k])
            return m.outputs[0]

        img = N.new("ShaderNodeTexImage")
        img.image = bpy.data.images.get(mpath.name) or bpy.data.images.load(str(mpath))
        img.image.colorspace_settings.name = "Non-Color"
        msk = img.outputs["Color"]
        r_in, s_in = bsdf.inputs["Roughness"], bsdf.inputs["Specular IOR Level"]
        r_src = r_in.links[0].from_socket if r_in.is_linked else r_in.default_value
        s_src = s_in.links[0].from_socket if s_in.is_linked else s_in.default_value
        Lk.new(math("MULTIPLY", msk, weight, True), bsdf.inputs["Coat Weight"])
        bsdf.inputs["Coat IOR"].default_value = ior
        Lk.new(math("MULTIPLY", r_src, rough_scale, True), bsdf.inputs["Coat Roughness"])
        Lk.new(math("MULTIPLY", s_src, math("ADD", math("MULTIPLY", msk, spec_scale - 1.0), 1.0)), s_in)
        Lk.new(math("MULTIPLY", r_src, math("ADD", math("MULTIPLY", msk, rough_up - 1.0), 1.0), True), r_in)
        done.append(mat.name)
    return (f"skin coat: weight {weight}, ior {ior}, coat rough x{rough_scale}, base spec x{spec_scale} and rough x{rough_up} "
            f"inside tzone.png, materials {sorted(done)}")


def skin_surface(basemesh, spec: float | None, rough_add: float) -> str:
    """Probe knobs for how much light the skin reflects (operator 2026-11-23: absorb rather than reflect): Specular IOR
    Level set to `spec` (scaled by spec / 0.5 where a map drives it) and `rough_add` added to the roughness, on every
    skin material but the lips. Call before pore_shader, which wraps the sockets it finds linked."""
    done = []
    for mat in {m for m in basemesh.data.materials if m and m.use_nodes and not m.name.endswith(".lips")}:
        N, Lk = mat.node_tree.nodes, mat.node_tree.links
        bsdf = N.get("Principled BSDF")
        if bsdf is None:
            continue
        for sock, val, op in ((bsdf.inputs["Specular IOR Level"], spec, "spec"), (bsdf.inputs["Roughness"], rough_add, "rough")):
            if val is None or (op == "rough" and val == 0):
                continue
            if not sock.is_linked:
                sock.default_value = val if op == "spec" else min(1.0, sock.default_value + val)
                continue
            m = N.new("ShaderNodeMath")
            m.operation, m.use_clamp = ("MULTIPLY", False) if op == "spec" else ("ADD", True)
            Lk.new(sock.links[0].from_socket, m.inputs[0])
            m.inputs[1].default_value = val / 0.5 if op == "spec" else val
            Lk.new(m.outputs[0], sock)
        done.append(mat.name)
    return f"skin surface: specular {spec}, roughness +{rough_add}, materials {sorted(done)}"
