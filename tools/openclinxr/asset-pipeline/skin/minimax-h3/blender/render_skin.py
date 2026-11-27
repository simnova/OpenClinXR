"""Blender 5.3 + MPFB 2.0.18: render one or more skins on the case body (design step 8).

Run:  blender --background --factory-startup --python render_skin.py -- \
          --phenotype <json> --out <dir> --skin <label>=<dir-with-.mhmat> [--skin ...] \
          [--samples 128] [--res 1600] [--sss-label <label>] [--turnaround]

--turnaround (route D exemplar): arms posed horizontal (palms down), orthographic camera
front and back, no suns, uniform white world light; writes <label>-tpose_front.png and
<label>-tpose_back.png, each res x res. No garments: procedural grey briefs (hip joint
-0.07 m to +0.10 m) and, for a female phenotype, a chest band (breast bone tail +-0.06 m),
mixed into the skin shader by object-space position within |x| < 0.24 m, so the skin shows
everywhere else. (Operator 2026-11-20: minimal clothing so the exemplar shows the skin.)
--light white (tone scoring, default) | lit | both. lit: world 0.15 grey plus three suns placed
relative to each camera; --closeup adds an orthographic top-down view of the left hand and
distal forearm (wrist-to-fingertip = 0.59 of the frame, as in the H3 close-up target) (key az -40 el 30 strength 2.5, fill az +60 el 10 0.5, rim az 160 el 20
4.0) so specular, roughness and SSS show; writes <label>-tpose_<side>_lit.png.

Rig: key sun azimuth 35 deg, elevation 30 deg, strength 3; fill sun opposite, 0.6; world
0.3 grey; AgX. Cameras 85 mm: front head-and-shoulders, three-quarter (yaw 35 deg), face
close-up, forearm L, forearm R. The body wears MPFB procedural eyes and a plain grey
T-shirt (CC0 makehuman shirts01) and dark cargo pants (CC0 pants01), each lifted 4 mm off
the body by a DISPLACE modifier so no torso or leg skin pokes through. (A vertex mask from
the mhclo references was tried and opened a hole visible inside the collar.)
"""

from __future__ import annotations

import time
import argparse
import json
import sys
from pathlib import Path

import bpy  # type: ignore
from mathutils import Vector  # type: ignore

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from blender import base_body  # noqa: E402
from blender.body import bone_world, deform, frames, jaw_close, subdivide, tpose  # noqa: E402
from blender.cameras import closeup_camera, dump_screen, face_camera, place_camera, turnaround_cameras, view_camera  # noqa: E402
from blender.eyes import EYE_LOOKS, SCLERA, SCLERA_NODES, assert_same_geometry, eye_cornea, eye_geometry_hash, eye_lid_shade, eye_limbus, eye_look, eye_parallax, eye_pixel_map, eye_registration, eye_vessels, find_eyes, set_sclera  # noqa: E402
from blender.fur import body_fur, finger_mask  # noqa: E402
from blender import scene  # noqa: E402
from blender.scene import eye_catchlight, eye_key, set_region, setup_scene, turnaround_scene  # noqa: E402
from blender.shaders import PORE_ROUGH, lip_shader, pore_shader, skin_coat, skin_surface  # noqa: E402
from blender.wardrobe import dress, underwear, underwear_bands  # noqa: E402


def sheen_tint_from_base(nt, bsdf, k: float) -> None:
    """Sheen Tint = mix(white, Base Color input, k); an unlinked Base Color uses its value."""
    mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"
    mix.inputs["Factor"].default_value = k
    mix.inputs["A"].default_value = (1.0, 1.0, 1.0, 1.0)
    base = bsdf.inputs["Base Color"]
    if base.is_linked:
        nt.links.new(base.links[0].from_socket, mix.inputs["B"])
    else:
        mix.inputs["B"].default_value = base.default_value
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Sheen Tint"])


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--phenotype", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--skin", action="append", required=True)
    ap.add_argument("--samples", type=int, default=128)
    ap.add_argument("--res", type=int, default=1600)
    ap.add_argument("--sss-label")
    ap.add_argument("--turnaround", action="store_true")
    ap.add_argument("--wear", choices=["underwear"], default="underwear")
    ap.add_argument("--view", choices=["AgX", "Standard"], default="AgX")
    ap.add_argument("--closeup", action="store_true")
    ap.add_argument("--dump-closeup", help="npz: posed vertex screen xy (0..1, y up) and world normals, closeup camera")
    ap.add_argument("--dump-dir", help="dir: <camera>.npz per close-up camera (xy, normal, visible)")
    ap.add_argument("--light", choices=["white", "lit", "both"], default="white")
    ap.add_argument("--deform", choices=["lbs", "smooth"], default="lbs",
                    help="smooth: corrective smooth bound at rest; removes the T-pose trapezius fold")
    ap.add_argument("--subdiv", type=int, default=2,
                    help="render subdivision levels; 1 removes the shoulder shadow-terminator flap, 2 (default "
                         "2026-11-22) also rounds the faceted scalp/temple and helix silhouette at +4%% render "
                         "time; 1 for renders comparable with 2026-11-20..22 ones, 0 with older ones")
    ap.add_argument("--uv-smooth", choices=["NONE", "PRESERVE_CORNERS", "PRESERVE_CORNERS_AND_JUNCTIONS",
                                            "PRESERVE_CORNERS_JUNCTIONS_AND_CONCAVE", "PRESERVE_BOUNDARIES", "SMOOTH_ALL"],
                    help="Subdivision modifier UV smoothing (unset keeps Blender's default); probe for UV-seam lines")
    ap.add_argument("--eyelashes", choices=["01", "02", "03", "04", "05"], help="fit CC0 Mindfront mesh eyelashes")
    ap.add_argument("--canthus", action="store_true", help="pink conjunctiva toward the canthi and a plica on the sclera")
    ap.add_argument("--eye-look", choices=EYE_LOOKS, default="procedural",
                    help="iris: Vitruvian CC0 photo iris on the iris disc only (eye plan step 1); vitruvian: iris plus the specular split "
                         "(matte stroma, tear-film coat, iris-only bump; step 2); procedural: MPFB EnhancedEye as is")
    ap.add_argument("--eye-color", help="override the phenotype eye_color (probes)")
    ap.add_argument("--eye-iris-hue", type=float, help="photo iris Hue/Saturation offset (turns), overrides eyes.VIT_HUE / VIT_HUE_BY")
    ap.add_argument("--eye-lid-shade", action="store_true", help="eye plan step 6 (opt-in): soft upper-lid shade on the eyeball, "
                                                                 "attached to the posed lid margin (eyes.LID)")
    ap.add_argument("--eye-lid-params", help="JSON object overriding eyes.LID keys for --eye-lid-shade")
    ap.add_argument("--eye-limbus", action="store_true", help="eye plan step 4 (opt-in): narrow dark limbal ring fading to the "
                                                              "sclera (eyes.LIMBUS)")
    ap.add_argument("--eye-limbus-params", help="JSON object overriding eyes.LIMBUS keys for --eye-limbus")
    ap.add_argument("--eye-vessels", action="store_true", help="eye plan step 10 (opt-in, default off): faint conjunctival "
                                                               "vessels on the medial and lateral sclera (eyes.VESSELS)")
    ap.add_argument("--eye-vessels-params", help="JSON object overriding eyes.VESSELS keys (seed recorded in the case, D13)")
    ap.add_argument("--eye-parallax", action="store_true", help="eye plan step 8 (opt-in, needs --eye-catchlight): iris on a plane at "
                                                                "chamber depth under the corneal sphere, refracted view ray (eyes.PARALLAX)")
    ap.add_argument("--eye-parallax-params", help="JSON object overriding eyes.PARALLAX keys")
    ap.add_argument("--eye-catchlight", action="store_true",
                    help="eye plan step 3 (opt-in, not graded): corneal-sphere coat normal plus one glossy-only area light "
                         "linked to the eyes, placed per camera; skin and the scene's other lights unchanged")
    ap.add_argument("--eye-key-angle", type=float, default=0.0,
                    help="lit renders (opt-in, 0 = off): the eyes take the Key from an eye-only copy with this sun angle (rad), "
                         "softening the hard upper-lid shadow on the sclera; skin keeps the Key (item 18z89)")
    ap.add_argument("--eye-ref", help="json with the expected eye geometry hashes (verts, eval_verts, matrix_world, dimensions); "
                                      "a render whose eyeball differs exits non-zero")
    ap.add_argument("--eye-dump", action="store_true",
                    help="eye-geometry.json: iris registration (mm), IsInRange coverage; eye-map-<camera>.npz per close-up camera "
                         "(ray-cast visible-eye side, iris distance d, world |x| and z per pixel) for optimise.eye_metrics")
    ap.add_argument("--sss-weight", type=float, default=0.0,
                    help="Principled Subsurface Weight on every skin material (MAKESKIN leaves it 0; probe)")
    ap.add_argument("--sss-mfp", type=float, nargs=3, metavar=("R", "G", "B"),
                    help="with --sss-weight: Subsurface Radius in mm on every skin material (scale 0.001); unset keeps "
                         "Blender's 0.05 m scale x (1, 0.2, 0.1), which washed the face out (item 17f). Under RANDOM_WALK it is the "
                         "volume mfp (Jensen 2001 skin1 3.67 1.37 0.68 became an 8.7 mm red bleed); under RANDOM_WALK_SKIN the "
                         "diffusion length (Weyrich 2006 face mean 1.82 1.02 0.65)")
    ap.add_argument("--sss-method", choices=["RANDOM_WALK", "RANDOM_WALK_SKIN", "BURLEY"],
                    help="with --sss-weight: Principled subsurface method (unset keeps the node default RANDOM_WALK)")
    ap.add_argument("--sss-cavity", type=float, default=0.0,
                    help="with --sss-weight and --pores: Subsurface Weight x max(0, 1 + pit height x this) (0 = off)")
    ap.add_argument("--sss-ior", type=float, help="with --sss-weight: Subsurface IOR (node default 1.4)")
    ap.add_argument("--sss-aniso", type=float, help="with --sss-weight: Subsurface Anisotropy (node default 0; skin ~0.8)")
    ap.add_argument("--skin-coat", type=float, default=0.0,
                    help="T-zone sebum coat weight from tzone.png (skin-optics P6; 0 = off)")
    ap.add_argument("--skin-ior", type=float, help="base IOR on every skin material but the lips (MAKESKIN 1.45; skin 1.4, F0 0.028)")
    ap.add_argument("--skin-sheen", type=float, default=0.0,
                    help="Sheen Weight on every skin material but the lips (vellus-hair velvet, verdicts8 'toward velvety'; 0 = off)")
    ap.add_argument("--skin-sheen-rough", type=float, default=0.5, help="with --skin-sheen: Sheen Roughness")
    ap.add_argument("--skin-sheen-tint", type=float, default=0.0,
                    help="with --skin-sheen: 0 = white Sheen Tint (Blender default), 1 = the Base Color input; between mixes "
                         "(verdicts10: the white sheen read paler / less warm)")
    ap.add_argument("--skin-spec", type=float, default=None,
                    help="Specular IOR Level on every skin material but the lips (MAKESKIN 0.5; lower absorbs more, probe)")
    ap.add_argument("--skin-rough-add", type=float, default=0.0,
                    help="added to the roughness map on every skin material but the lips (0 = off)")
    ap.add_argument("--normal-strength", type=float, default=None,
                    help="override the Normal Map node strength on every skin material (probe)")
    ap.add_argument("--ear-sss", type=float, default=0.0,
                    help="Subsurface Weight on Human.ears only (thin cartilage transmits a backlight)")
    ap.add_argument("--ear-sss-mfp", type=float, nargs=3, metavar=("R", "G", "B"),
                    help="ear Subsurface Radius in mm (scale 0.001); unset keeps Blender's 0.05 m scale x (1, 0.2, 0.1). "
                         "Jensen 2001 skin1 diffuse mean free path: 3.67 1.37 0.68")
    ap.add_argument("--jaw-close", type=float, default=0.0, help="raise the jaw this many degrees (closes parted lips)")
    ap.add_argument("--mouth", action="store_true", help="fit CC0 MakeHuman teeth_base and tongue01")
    ap.add_argument("--only", help="comma-separated camera names to render (probes)")
    ap.add_argument("--palm-below", action="store_true",
                    help="--closeup adds closeup_palmbL: the palm camera with the lit suns mirrored below the horizon")
    ap.add_argument("--nape", action="store_true",
                    help="with --closeup: add closeup_neck_back, the back of the neck and skull base (0.22 m frame)")
    ap.add_argument("--region", type=int, nargs=4, metavar=("X0", "Y0", "X1", "Y1"),
                    help="Cycles render region in full-frame px, top-left origin; the image stays full size "
                         "(outside the region is black) so window coordinates are unchanged")
    ap.add_argument("--pores", type=float, default=0.0, help="gain of the object-space pore bump on skin (0 = off)")
    ap.add_argument("--pore-spacing", type=float, default=0.5, help="pore cell size, mm")
    ap.add_argument("--pore-rough", type=float, default=PORE_ROUGH, help="roughness added at a pit centre")
    ap.add_argument("--pore-depth", type=float, default=1.0, help="scale on the pore bump Distance (60 um x gain)")
    ap.add_argument("--pore-spec-occl", type=float, default=0.0, help="specular x (1 + h x this) in a pit (h = -1 at the centre; 0 = off)")
    ap.add_argument("--pore-graze", type=float, default=0.0, help="pore bump x clamp(N.V / this) (rim masking at grazing view; 0 = off)")
    ap.add_argument("--pore-cavity", type=float, default=0.0, help="albedo x (1 - this) at a pit centre (0 = off)")
    ap.add_argument("--pore-body-spacing", type=float, default=0.0,
                    help="follicle lattice cell size off the face, mm, where the skin has pore-body.png (0 = off)")
    ap.add_argument("--furrow", type=float, default=0.0,
                    help="microrelief primary polygon size off the face, mm (where the skin has pore-body.png; 0 = off)")
    ap.add_argument("--lip-detail", type=float, default=0.0,
                    help="gain of the procedural lip relief in the Human.lips shader (0 = off)")
    ap.add_argument("--furrow-lines", type=float, default=0.0, help="oriented primary line spacing, mm (0 = off)")
    ap.add_argument("--furrow-lines-small", type=float, default=0.0,
                    help="with --furrow-lines and a skin furrow-map.png (pore_map --furrow-regions): small-net spacing, mm; "
                         "--furrow-lines is then the large net; 0 = off")
    ap.add_argument("--ridges", type=float, default=0.0,
                    help="glabrous ridge period, mm, where the skin has ridge-weight.png (pore_map --furrow-regions); 0 = off")
    ap.add_argument("--ridge-depth", type=float, default=0.35, help="--ridges depth in pit units")
    ap.add_argument("--furrow-lines-xl", type=float, default=0.0,
                    help="with --furrow-lines-small: forearm net spacing, mm, where the skin has furrow-xl.png (pore_map --forearm-xl); 0 = off")
    ap.add_argument("--bare-nails", action="store_true", help="no pore shader (pits, net, ridges) on the finger- and toenail materials")
    ap.add_argument("--micro", default="", help="body microrelief height tile (micro_height.py), box-projected")
    ap.add_argument("--micro-mm", type=float, default=50.0, help="physical size of one --micro tile, mm")
    ap.add_argument("--micro-amp", type=float, default=0.0, help="--micro height std in pit units (bump Distance 60 um = 1)")
    ap.add_argument("--fur", help="auto (recipe.fur from the phenotype) or region=density,... (fur.blend regions)")
    ap.add_argument("--device", choices=["GPU", "CPU"], default="GPU")
    ap.add_argument("--fur-length", type=float, default=1.0)
    ap.add_argument("--fur-thin-q", type=float, default=75.0,
                    help="guide hot-spot cap: percentile of template root-neighbour counts within 10 mm (100 = off)")
    ap.add_argument("--fur-flatten", type=float, help="0..1: scale strand height above the posed skin by 1-k (auto: recipe.FUR_FLATTEN)")
    a = ap.parse_args(argv)
    scene.VIEW, scene.DEVICE = a.view, "CPU" if a.fur else a.device
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    root = base_body._repo_root()
    base_body.enable_mpfb()
    basemesh, rig, _m, _d = base_body.build_human(json.loads(Path(a.phenotype).read_text(encoding="utf-8")))
    phenotype = json.loads(Path(a.phenotype).read_text(encoding="utf-8"))
    if a.eye_color:
        phenotype["eye_color"] = a.eye_color
    notes = dress(basemesh, root, garments=not a.turnaround, eye_color=phenotype.get("eye_color"),
                  lashes=a.eyelashes, hair_color=phenotype.get("hair_color"), canthus=a.canthus, mouth=a.mouth)
    eyes = find_eyes()
    eye_geo = {"after_dress": eye_geometry_hash(eyes)} if eyes else {}
    if eyes:
        notes += eye_look(eyes, a.eye_look, phenotype.get("eye_color"), root, a.eye_iris_hue)
        eye_geo["after_look"] = eye_geometry_hash(eyes)
        assert_same_geometry(eye_geo["after_dress"], eye_geo["after_look"], "eye look")
    setup_scene(a.samples, a.res)
    if a.region:
        set_region(a.region, a.res)
    cams = None
    if a.turnaround:
        notes += tpose(rig)
        if a.jaw_close:
            notes.append(jaw_close(rig, a.jaw_close))
        notes.append(deform(basemesh, rig, a.deform))
        notes.append(subdivide(basemesh, a.subdiv, a.uv_smooth))
        turnaround_scene()
        cams = turnaround_cameras(basemesh)
        if a.closeup:
            cams["closeup_L"] = closeup_camera(rig)
            cams["closeup_R"] = closeup_camera(rig, "R")
            cams["closeup_palmL"] = closeup_camera(rig, "L", palm=True)
            if a.palm_below:
                cams["closeup_palmbL"] = closeup_camera(rig, "L", palm=True)
            cams["closeup_face"] = face_camera(rig)
            head = bone_world(rig, "head", 0.35) + Vector((0.0, 0.0, -0.01))
            cams["closeup_face34L"] = view_camera("closeup_face34L", head, 55.0, 0.24)
            cams["closeup_face34R"] = view_camera("closeup_face34R", head, -55.0, 0.24)
            pb = rig.pose.bones
            ua = rig.matrix_world @ ((pb["upperarm01.L"].head + pb["lowerarm01.L"].head) / 2)
            cams["closeup_uarmL"] = view_camera("closeup_uarmL", ua + Vector((0.04, 0.0, 0.0)), 0.0, 0.40)
            knees = rig.matrix_world @ ((pb["lowerleg01.L"].head + pb["lowerleg01.R"].head) / 2)
            cams["closeup_legs"] = view_camera("closeup_legs", knees + Vector((0.0, 0.0, -0.05)), 0.0, 0.95)
            cams["closeup_neck"] = view_camera("closeup_neck", bone_world(rig, "neck01", 0.5) + Vector((0.0, 0.0, -0.02)), 0.0, 0.22)
            if a.nape:
                cams["closeup_neck_back"] = view_camera("closeup_neck_back", bone_world(rig, "neck01", 1.0) + Vector((0.0, 0.0, 0.03)),
                                                         180.0, 0.22)
        if a.only:
            cams = {k: c for k, c in cams.items() if k in a.only.split(",")}
            if a.dump_dir:
                Path(a.dump_dir).mkdir(parents=True, exist_ok=True)
                for k in [k for k in cams if k.startswith("closeup")]:
                    dump_screen(basemesh, cams[k], Path(a.dump_dir) / f"{k}.npz")
            if a.dump_closeup:
                dump_screen(basemesh, cams["closeup_L"], Path(a.dump_closeup))
    if a.fur:
        from optimise import recipe
        sex = "male" if str(phenotype.get("gender_presentation", "")).endswith("_male") else "female"
        regions = (recipe.fur(sex, float(phenotype.get("age", 34))) if a.fur == "auto"
                   else {k: float(v) for k, v in (kv.split("=") for kv in a.fur.split(","))})
        if regions:
            bands = underwear_bands(rig, sex == "female") if a.turnaround else []
            style = recipe.fur_style(sex) if a.fur == "auto" else {"length": 1.0, "radius": None, "lighten": 0.0, "flatten": 0.0}
            notes.append(body_fur(basemesh, root, regions, a.fur_length * style["length"], phenotype.get("hair_color"),
                                  bands, finger_mask(rig) if a.turnaround else None, style["radius"], style["lighten"], style["flatten"] if a.fur_flatten is None else a.fur_flatten, a.fur_thin_q))
    if eyes:
        eye_geo["render_eval"] = eye_geometry_hash(eyes, evaluated=True)
        if a.eye_ref:
            ref = json.loads(Path(a.eye_ref).read_text(encoding="utf-8"))
            assert_same_geometry({**ref, "verts": ref["verts"]}, eye_geo["after_look"], "vs --eye-ref raw")
            assert_same_geometry({**ref, "verts": ref["eval_verts"]}, eye_geo["render_eval"], "vs --eye-ref evaluated")
        notes.append("eye geometry: " + json.dumps({k: v["verts"] for k, v in eye_geo.items()}) + f" matrix_world {eye_geo['after_look']['matrix_world']}"
                     f" dimensions {eye_geo['after_look']['dimensions']}")
        if a.eye_limbus:
            notes.append(eye_limbus(eyes, json.loads(a.eye_limbus_params) if a.eye_limbus_params else None))
        if a.eye_vessels:
            notes.append(eye_vessels(eyes, json.loads(a.eye_vessels_params) if a.eye_vessels_params else None))
        if a.eye_lid_shade:
            notes.append(eye_lid_shade(eyes, basemesh, json.loads(a.eye_lid_params) if a.eye_lid_params else None))
        if a.eye_catchlight:
            notes.append(eye_cornea(eyes))
            eye_geo["after_cornea"] = eye_geometry_hash(eyes)
            assert_same_geometry(eye_geo["after_dress"], eye_geo["after_cornea"], "eye cornea")
        if a.eye_parallax:
            notes.append(eye_parallax(eyes, json.loads(a.eye_parallax_params) if a.eye_parallax_params else None))
            assert_same_geometry(eye_geo["after_dress"], eye_geometry_hash(eyes), "eye parallax")
        rec_geo = {"hashes": eye_geo}
        if a.eye_dump:
            import numpy as np
            rec_geo["registration"] = eye_registration(eyes)
            for k in [k for k in (cams or {}) if k.startswith("closeup_face")]:
                m = eye_pixel_map(eyes, cams[k], a.res, a.region)
                m["fwd"] = np.array(tuple(cams[k].matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))))
                np.savez_compressed(out / f"eye-map-{k}.npz", **m)
        (out / "eye-geometry.json").write_text(json.dumps(rec_geo, indent=1) + "\n", encoding="utf-8")
    HS = base_body._mpfb("mpfb.services.humanservice", "HumanService")
    fr = {k: v for k, v in frames(rig).items() if not k.startswith("_")}
    written = []
    jobs = [(spec.split("=", 1)[0], Path(spec.split("=", 1)[1]), "MAKESKIN") for spec in a.skin]
    if a.sss_label:
        jobs.append((a.sss_label + "_sss", dict((j[0], j[1]) for j in jobs)[a.sss_label], "ENHANCED_SSS"))
    for label, skin_dir, skin_type in jobs:
        if SCLERA_NODES:
            sj = skin_dir / "sclera.json"
            sp = {**SCLERA, **(json.loads(sj.read_text()) if sj.exists() else {})}
            set_sclera(sp)
            notes.append(f"{label}: sclera {json.dumps(sp, sort_keys=True)}")
        mhmats = sorted(skin_dir.glob("*.mhmat"))
        if len(mhmats) != 1:
            raise SystemExit(f"render_skin: {skin_dir} must hold exactly one .mhmat")
        # Every skin dir names its maps albedo/normal/roughness.png; Blender reuses an image block
        # by name, so without this every later skin renders the first one's maps.
        for img in [i for i in bpy.data.images
                    if Path(bpy.path.abspath(i.filepath)).name in {"albedo.png", "normal.png", "roughness.png", "lip-fields.png", "pore-map.png", "pore-body.png", "furrow-weight.png",
                                                                "furrow-map.png", "ridge-weight.png", "furrow-xl.png", "tzone.png"}]:
            bpy.data.images.remove(img)
        HS.set_character_skin(str(mhmats[0]), basemesh, skin_type=skin_type)
        if a.sss_weight:
            for m in [m for m in basemesh.data.materials if m and m.node_tree and not m.name.endswith(".lips")]:
                for n in [n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"]:
                    n.inputs["Subsurface Weight"].default_value = a.sss_weight
                    if a.sss_mfp:
                        n.inputs["Subsurface Scale"].default_value = 0.001
                        n.inputs["Subsurface Radius"].default_value = a.sss_mfp
                    if a.sss_method:
                        n.subsurface_method = a.sss_method
                    if a.sss_ior is not None:
                        n.inputs["Subsurface IOR"].default_value = a.sss_ior
                    if a.sss_aniso is not None:
                        n.inputs["Subsurface Anisotropy"].default_value = a.sss_aniso
            notes.append(f"{label}: subsurface weight {a.sss_weight} on all skin materials but the lips"
                         + (f", radius {a.sss_mfp} mm" if a.sss_mfp else "")
                         + f", method {a.sss_method or 'default'}, ior {a.sss_ior}, aniso {a.sss_aniso}")
        if a.skin_ior is not None:
            for m in [m for m in basemesh.data.materials if m and m.node_tree and not m.name.endswith(".lips")]:
                for n in [n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"]:
                    n.inputs["IOR"].default_value = a.skin_ior
            notes.append(f"{label}: base IOR {a.skin_ior} on all skin materials but the lips")
        if a.skin_sheen:
            for m in [m for m in basemesh.data.materials if m and m.node_tree and not m.name.endswith(".lips")]:
                for n in [n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"]:
                    n.inputs["Sheen Weight"].default_value = a.skin_sheen
                    n.inputs["Sheen Roughness"].default_value = a.skin_sheen_rough
                    if a.skin_sheen_tint:
                        sheen_tint_from_base(m.node_tree, n, a.skin_sheen_tint)
            notes.append(f"{label}: sheen {a.skin_sheen}, roughness {a.skin_sheen_rough}, tint-from-base "
                         f"{a.skin_sheen_tint} on all skin materials but the lips")
        if a.skin_spec is not None or a.skin_rough_add:
            notes.append(f"{label}: " + skin_surface(basemesh, a.skin_spec, a.skin_rough_add))
        if a.skin_coat:
            notes.append(f"{label}: " + skin_coat(basemesh, skin_dir, a.skin_coat))
        if a.normal_strength is not None:
            k = 0
            for m in [m for m in basemesh.data.materials if m and m.node_tree]:
                for n in [n for n in m.node_tree.nodes if n.type == "NORMAL_MAP"]:
                    n.inputs["Strength"].default_value = a.normal_strength
                    k += 1
            notes.append(f"{label}: normal map strength {a.normal_strength} on {k} nodes")
        if a.ear_sss:
            for m in [m for m in basemesh.data.materials if m and m.node_tree and m.name.endswith(".ears")]:
                for n in [n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"]:
                    n.inputs["Subsurface Weight"].default_value = a.ear_sss
                    if a.sss_weight and a.sss_method:
                        n.subsurface_method = a.sss_method
                    if a.ear_sss_mfp:
                        n.inputs["Subsurface Scale"].default_value = 0.001
                        n.inputs["Subsurface Radius"].default_value = a.ear_sss_mfp
                    notes.append(f"{label}: {m.name} subsurface weight {a.ear_sss}, scale "
                                 f"{n.inputs['Subsurface Scale'].default_value:.4g} m, radius "
                                 f"{[round(x, 3) for x in n.inputs['Subsurface Radius'].default_value]}")
        notes.append(f"{label}: " + lip_shader(basemesh, skin_dir, a.lip_detail))
        notes.append(f"{label}: " + pore_shader(basemesh, skin_dir, a.pores, a.pore_spacing, a.pore_body_spacing, a.furrow, a.pore_cavity, a.furrow_lines,
                                                          a.pore_rough, a.pore_depth, a.pore_spec_occl, a.pore_graze,
                                                          a.micro, a.micro_mm, a.micro_amp,
                                                          a.furrow_lines_small, a.ridges, a.ridge_depth, a.furrow_lines_xl, a.bare_nails,
                                                          a.sss_cavity))
        stray = sorted({bpy.path.abspath(n.image.filepath) for m in basemesh.data.materials if m and m.use_nodes
                        for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image and n.image.filepath
                        and Path(bpy.path.abspath(n.image.filepath)).parent.resolve() != skin_dir.resolve()
                        and not (a.micro and Path(bpy.path.abspath(n.image.filepath)).resolve() == Path(a.micro).resolve())})
        if stray:
            raise SystemExit(f"render_skin: {label} bound images outside {skin_dir}: {stray}")
        unbound = [n.name for m in basemesh.data.materials if m and m.use_nodes
                   for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and (n.image is None or not n.image.has_data and not n.image.filepath)]
        if cams is not None:
            notes.append(underwear(basemesh, rig, str(phenotype.get("gender_presentation", "")).startswith("adult_female")))
            for lit in {"white": (False,), "lit": (True,), "both": (False, True)}[a.light]:
                for name, cam in cams.items():
                    turnaround_scene(lit, back=name.endswith("back"), below=name == "closeup_palmbL")
                    bpy.context.scene.camera = cam
                    if lit and a.eye_key_angle and eyes:
                        notes.append(eye_key(eyes, a.eye_key_angle))
                    if a.eye_catchlight and eyes and name.startswith("closeup_face"):
                        notes.append(eye_catchlight(eyes, cam))
                    path = out / f"{label}-{name}{'_lit' if lit else ''}.png"
                    bpy.context.scene.render.filepath = str(path)
                    t0 = time.perf_counter()
                    bpy.ops.render.render(write_still=True)
                    written.append(path.name)
                    notes.append(f"{path.name}: render {time.perf_counter() - t0:.1f} s")
            notes.append(f"{label}: {skin_type}, unbound texture nodes {unbound}")
            continue
        frames_iter = fr.items() if skin_type == "MAKESKIN" else [("front", fr["front"])]
        for name, (target, yaw, pitch, height) in frames_iter:
            place_camera(target, yaw, pitch, height)
            path = out / f"{label}-{name}.png"
            bpy.context.scene.render.filepath = str(path)
            bpy.ops.render.render(write_still=True)
            written.append(path.name)
        notes.append(f"{label}: {skin_type}, unbound texture nodes {unbound}")
        notes.append(f"{label}: images " + str(sorted({bpy.path.abspath(n.image.filepath) for m in basemesh.data.materials
                     if m and m.use_nodes for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image})))
    rec = {"stage": "render", "renders": written, "notes": notes}
    (out / "render.json").write_text(json.dumps(rec, indent=2) + "\n")
    print(json.dumps(rec))


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
