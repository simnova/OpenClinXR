#!/usr/bin/env python3
"""
#480 L4 — bake a first-party clinical gown onto the current MPFB patient.

Loads the tracked isolated-subject precedent `mpfb-viseme-inspect.glb` (D3/D4, 137-joint
MPFB rail, jaw + eyes + face targets) and invokes the PROVEN Anny-rail gown builder
`automate_blender.apply_role_clothing_material_regions` with
`phenotype.garmentLayers = ["hospital_gown"]` ON AN MPFB MESH — the rail-trap clause (2)
forbids copying the 23-joint Anny gowned body.

The gown builder authors geometry in body-local Y-up (height on Y). The shipped GLB is
glTF Y-up, and Blender's glTF importer converts it to Z-up local data (height on Z). So the
body is copied and rotated -90 deg about X directly in mesh data (bmesh), the gown kind is
invoked on the copy (so the builder's painting/footwear side effects touch only the
discardable copy, not the shipped body surface), and the produced gown + declaration meshes
are rotated back +90 deg about X, re-parented to the real body, and the builder's
Anny-rail footwear slippers are discarded (the MPFB body already wears fitted toigo flats).

REGENERATION PATH (SS6r): Blender-only, on the existing shipped base GLB. It does NOT run
`orchestrate_character` (which, without the `anny` package, silently emits ~0.8 MB stubs).
The existing garment station supplies material and declaration provenance. A regular clinical-gown
cage replaces its damaged surface-derived shell, with body-section fitting and anatomically
restricted weight transfer. It has a below-hip skirt and short sleeves; it is first-party geometry.

Run:
  blender --background --python tools/openclinxr/evidence/blender/bake_mpfb_gown_inspect.py -- \
      --input-glb apps/ui-xr/public/generated-humanoids/mpfb-viseme-inspect.glb \
      --output-glb apps/ui-xr/public/generated-humanoids/mpfb-gown-inspect.glb
"""

import argparse
import json
import math
import pathlib
import re
import subprocess
import sys
import tempfile

import bpy
from mathutils import Matrix

REPO_ROOT = pathlib.Path(__file__).resolve().parents[4]

RLQ_CLIP_NAME = "openclinxr_role_patient_guard_withdraw_rlq"
MATERIALIZER = "tools/openclinxr/evidence/materialize-guard-withdraw-clip.ts"


def _glb_animation_names(glb_path: pathlib.Path) -> list:
    """Read animation names from a GLB JSON chunk without Blender."""
    data = glb_path.read_bytes()
    if data[:4] != b"glTF":
        raise RuntimeError(f"not a GLB: {glb_path}")
    json_len = int.from_bytes(data[12:16], "little")
    gltf = json.loads(data[20:20 + json_len].decode("utf-8"))
    return [a.get("name") for a in gltf.get("animations", [])]


def rematerialize_rlq_clip(exported_glb: pathlib.Path, report_path: pathlib.Path | None = None, provenance_path: pathlib.Path | None = None, provenance_root: pathlib.Path | None = None) -> dict | None:
    """Re-run the RLQ materializer over a Blender-exported GLB (pure postprocess).

    Skips exports that carry no RLQ-named clip (actors without an existing/required
    RLQ response are preserved untouched). Otherwise the materializer disposes the
    same-name clip (a possible idle duplicate from the glTF round-trip) and
    re-injects the genuine 9-channel rotation-only flinch, preserving all other GLB
    payload. Backup and default report live in a unique job-local temp dir, never in
    the public generated-humanoids tree. Raises on failure without touching
    provenance (fail closed before any acceptance bookkeeping)."""
    if RLQ_CLIP_NAME not in _glb_animation_names(exported_glb):
        print(f"RLQ_SKIP no {RLQ_CLIP_NAME!r} clip in {exported_glb}; preserving actor untouched")
        return None
    job_dir = pathlib.Path(tempfile.mkdtemp(prefix="rlq-rematerialize-"))
    backup = job_dir / (exported_glb.stem + ".pre-rlq.bak.glb")
    report = report_path if report_path is not None else job_dir / (exported_glb.stem + ".rlq-rematerialize-report.json")
    tool = REPO_ROOT / MATERIALIZER
    cmd = ["pnpm", "exec", "tsx", str(tool), "--glb", str(exported_glb),
         "--out", str(exported_glb), "--backup", str(backup),
         "--report", str(report)]
    if provenance_path is not None:
        cmd += ["--provenance", str(provenance_path)]
    if provenance_root is not None:
        cmd += ["--provenance-root", str(provenance_root)]
    proc = subprocess.run(
        cmd,
        cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=300,
    )
    print(proc.stdout)
    if proc.returncode != 0:
        raise RuntimeError(f"RLQ rematerialization failed: {proc.stderr[-2000:]}")
    print(f"RLQ_REPORT {report}")
    return json.loads(report.read_text())

_ANNY_DIR = REPO_ROOT / "tools/openclinxr/asset-pipeline/anny"
if str(_ANNY_DIR) not in sys.path:
    sys.path.insert(0, str(_ANNY_DIR))

from automate_blender import (  # noqa: E402
    apply_role_clothing_material_regions,
)

GEN = REPO_ROOT / "apps/ui-xr/public/generated-humanoids"

# #487: a gowned body never wears trousers. The source MPFB inspect GLB already carries
# makeclothes_library_cargo_pants as a separate mesh object; it passes through the export
# untouched unless removed. Classify on name AND a vertex floor, never name alone — the
# 3-vertex declaration markers must never count as a garment.
LOWER_GARMENT_RE = re.compile(r"(cargo_pants|_pants|trouser)", re.IGNORECASE)
# The viseme input wears a fitted casual T-shirt under the gown region. The new draped
# cage stands 18-25 mm off the body and is slimmer than the old conformal wrap, so the
# retained shirt pokes past the gown at the chest/shoulders (D5-after still). A hospital
# gown is the patient's upper layer; #746 removed the same REDUNDANT_TSHIRT_NODE from
# the adult gown asset for the same intersection. Name AND vertex floor, never name alone.
UPPER_REDUNDANT_RE = re.compile(r"(toigo_t_shirt|_t_shirt|library_gown|polo|sweater|scrub_shirt|lab_coat)", re.IGNORECASE)
MIN_REAL_GARMENT_VERTS = 100


def _strip_lower_garments(body):
    """Remove any real lower garment from the imported scene before the gown is baked.

    The gown builder operates on a copy of the body surface only and never touches the
    pre-existing cargo_pants object, so it survives to export and pokes through the skirt
    (#485: +16.6 mm on 56% of thigh-band vertices)."""
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH" or o is body:
            continue
        if len(o.data.vertices) < MIN_REAL_GARMENT_VERTS:
            continue
        if not LOWER_GARMENT_RE.search(o.name):
            continue
        print(f"STRIP_LOWER_GARMENT {o.name!r} verts={len(o.data.vertices)}")
        bpy.data.objects.remove(o, do_unlink=True)


def _strip_redundant_upper_garments(body):
    """Remove the retained upper garment(s) the input wears under the gown region.

    Same phase as _strip_lower_garments (before the `before` snapshot, so the builder
    and the kept/discard split never see it). The builder operates on a body-surface
    copy and never touches these objects, so without this strip they survive to export
    and poke through the slimmer draped cage (#746 precedent on the adult gown asset).
    F3b-4: any adult input -- a casual top, a library dress (crudegown), a polo,
    sweater, scrub shirt or lab coat is replaced by the hospital gown; footwear,
    hair, eyes, teeth and brows are not upper garments and stay.
    """
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH" or o is body:
            continue
        if len(o.data.vertices) < MIN_REAL_GARMENT_VERTS:
            continue
        if not UPPER_REDUNDANT_RE.search(o.name):
            continue
        print(f"STRIP_REDUNDANT_UPPER {o.name!r} verts={len(o.data.vertices)}")
        bpy.data.objects.remove(o, do_unlink=True)


def _strip_existing_gown():
    """Remove a gown the INPUT already carries before the builder re-bakes one.

    The regeneration path runs `--input-glb` on a previously gowned asset (the #684
    shape: input == the shipped cast asset), and the builder emits a NEW gown mesh. The
    input's gown object is not in the builder's `created` set, so without this strip it
    survives to export and the GLB carries two overlapping hospital gowns — the old
    conformal shell (3419 verts, normal-dot ~0.99) and the new draped one, which
    confounds every normal-dot contract on the shipped asset (#686).

    The OBJECTS are removed here; the orphaned MESH DATA blocks must be purged too,
    or Blender auto-renames the rebuilt gown to `..._mesh.001` and the canonical
    mesh name (openclinxr_real_garment_peds_upper_v1_mesh) that the shipped-asset
    instruments read disappears (#714)."""
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH":
            continue
        if "real_garment" not in o.name.lower():
            continue
        print(f"STRIP_EXISTING_GOWN {o.name!r} verts={len(o.data.vertices)}")
        bpy.data.objects.remove(o, do_unlink=True)
    for m in list(bpy.data.meshes):
        if "real_garment" not in m.name.lower():
            continue
        print(f"PURGE_GOWN_MESH_DATA {m.name!r} verts={len(m.vertices)}")
        bpy.data.meshes.remove(m, do_unlink=True)


def _find_body():
    # The body is the *_body mesh (the eyes/gaze helper is *_body_mesh.low-poly). Name-based,
    # not vertex-count: the fitted toigo flats shoe imports at 115k verts, more than the body.
    for o in bpy.context.scene.objects:
        if o.type == "MESH" and o.name.endswith("_body"):
            return o
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("no mesh objects after import")
    return max(meshes, key=lambda o: len(o.data.materials))


def _find_armature():
    for o in bpy.context.scene.objects:
        if o.type == "ARMATURE":
            return o
    raise RuntimeError("no armature after import")


def _rotate_mesh_data(obj, rx_rad):
    """Rotate the mesh data vertices about local X (bakes into the data, bypasses object
    transform / parenting / armature-modifier interference)."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.rotate(bm, verts=bm.verts, matrix=Matrix.Rotation(rx_rad, 4, "X"))
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def _weld_by_position(obj, dist=0.0001):
    """Merge coincident vertices. The shipped MPFB body is split by glTF material seams
    (8 material regions exported as non-welded primitives -> 99 face-adjacency components);
    the Anny gown builder's chest-seed flood-fill assumes a single connected body surface.
    Welding the coincident seam verts restores the canonical 13,380-vert single surface."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def _local_bounds(o):
    xs = [v.co.x for v in o.data.vertices]
    ys = [v.co.y for v in o.data.vertices]
    zs = [v.co.z for v in o.data.vertices]
    return (
        round(min(xs), 3), round(max(xs), 3),
        round(min(ys), 3), round(max(ys), 3),
        round(min(zs), 3), round(max(zs), 3),
    )


def _new_objects_after(before_names):
    return [o for o in bpy.context.scene.objects if o.name not in before_names]


# --- F3c-1: anatomy-derived cage measurements (pure functions over plain rows) ---
# Rows are (x, y, z, weights) with weights an iterable of (group_name, weight)
# or a {name: weight} dict, in the builder's Y-up body-copy frame. Every number
# the cage used as an absolute (ring heights 0.56..1.44, shoulder cap
# 1.36..1.50, scoop 1.3834, sleeve x-stations 0.22..0.395 centred z=0) was
# measured on the shipped aisha body (height 1.6659 m, neck-dominant minY
# 1.3829). Invented adults differ: probe (store f3c/probe) neck01 centroids
# aisha 1.429 / F24 1.427 / F41 1.459 / M67 1.524, and the arm axis drifts to
# z +0.10..0.19 at the cuff. Offsets below are the shipped body's values
# expressed relative to THIS body's landmarks, scaled by height/1.6659.
_CALIBRATION_HEIGHT = 1.6659


def _row_weights(row):
    w = row[3]
    return w.items() if isinstance(w, dict) else w


def gown_anatomy(rows):
    rows = list(rows)
    ys = [float(r[1]) for r in rows]
    height = max(ys) - min(ys)
    scale = height / 1.6659 if height > 0 else 1.0  # shipped calibration body height (probe)

    def centroid(pred):
        sx = sy = sz = sw = 0.0
        for r in rows:
            wsum = sum(float(w) for name, w in _row_weights(r) if pred(name))
            if wsum <= 0:
                continue
            sx += float(r[0]) * wsum; sy += float(r[1]) * wsum; sz += float(r[2]) * wsum; sw += wsum
        if sw <= 0:
            return None
        return (sx / sw, sy / sw, sz / sw)

    def named(*names):
        return lambda n: n in names

    neck = centroid(named("neck01", "neck02", "neck03"))
    neck_y = neck[1] if neck else min(ys) + 0.858 * height
    clav = centroid(named("clavicle.L", "clavicle.R"))
    shoulder_y = clav[1] if clav else neck_y - 0.063 * scale
    spine02 = centroid(named("spine02"))
    spine03 = centroid(named("spine03"))
    spine05 = centroid(named("spine05"))
    upperleg = centroid(named("upperleg01.L", "upperleg01.R"))
    spine03_y = spine03[1] if spine03 else neck_y - 0.367 * scale
    # neck-dominant rows (the neck surface itself): its base is the scoop line
    neck_dom = [r for r in rows
                if _row_weights(r) and max(_row_weights(r), key=lambda kv: kv[1])[0].startswith("neck")]
    neck_min_y = min(float(r[1]) for r in neck_dom) if neck_dom else neck_y - 0.045 * scale
    neck_half_x = max((abs(float(r[0])) for r in neck_dom), default=0.0985 * scale)
    out = {
        "height": height, "scale": scale,
        "neck_y": neck_y, "shoulder_y": shoulder_y,
        "spine02_y": spine02[1] if spine02 else spine03_y + 0.122 * scale,
        "spine03_y": spine03_y,
        "spine05_y": spine05[1] if spine05 else spine03_y - 0.239 * scale,
        "upperleg_y": upperleg[1] if upperleg else min(ys) + 0.472 * height,
        "neck_min_y": neck_min_y, "neck_half_x": neck_half_x,
    }
    for side in ("L", "R"):
        s = centroid(named(f"upperarm01.{side}", f"clavicle.{side}", f"shoulder01.{side}"))
        e = centroid(named(f"lowerarm01.{side}"))
        out[f"shoulder_{side}"] = s
        out[f"elbow_{side}"] = e
    return out


def gown_ring_anchor_ys(anatomy):
    """Torso ring heights: shipped offsets from this body's landmarks."""
    s = anatomy["scale"]
    return [
        anatomy["upperleg_y"] - 0.226 * s,   # hem, mid-thigh (was 0.56)
        anatomy["upperleg_y"] - 0.086 * s,   # low skirt (was 0.70)
        anatomy["spine05_y"] + 0.057 * s,    # hip (was 0.88)
        anatomy["spine03_y"] - 0.012 * s,    # waist (was 1.05)
        anatomy["spine02_y"] + 0.036 * s,    # chest (was 1.22)
        anatomy["shoulder_y"] + 0.013 * s,   # shoulder (was 1.38)
        anatomy["neck_y"] + 0.011 * s,       # neck base top ring (was 1.44)
    ]


def sleeve_axis_points(shoulder, elbow, t0=0.0):
    """Short-sleeve stations along the shoulder->elbow axis from t0 (where the
    arm exits the torso tube, minus a small inboard margin) to 55% of the way
    to the elbow (a short exam sleeve), six stations."""
    ts = [t0 + (0.55 - t0) * k / 5 for k in range(6)]
    return [
        (t, tuple(shoulder[i] + t * (elbow[i] - shoulder[i]) for i in range(3)))
        for t in ts
    ]


def sleeve_ring_radii(band_points, centre, axis_dir, ease):
    """Enclosing ellipse radii for one sleeve ring in the plane perp to the arm
    axis, centred on the axis point (never z=0). Returns (ru, rv, u, v, centre)."""
    ax = tuple(float(c) for c in axis_dir)
    helper = (1.0, 0.0, 0.0) if abs(ax[0]) < 0.9 else (0.0, 1.0, 0.0)
    # u = normalize(cross(axis, helper)); v = cross(axis, u)
    ux = ax[1] * helper[2] - ax[2] * helper[1]
    uy = ax[2] * helper[0] - ax[0] * helper[2]
    uz = ax[0] * helper[1] - ax[1] * helper[0]
    un = math.sqrt(ux * ux + uy * uy + uz * uz) or 1.0
    u = (ux / un, uy / un, uz / un)
    v = (ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0])
    ru = rv = 0.0
    pts = []
    for p in band_points:
        d = tuple(float(p[i]) - float(centre[i]) for i in range(3))
        du = sum(d[i] * u[i] for i in range(3))
        dv = sum(d[i] * v[i] for i in range(3))
        pts.append((du, dv))
        ru = max(ru, abs(du)); rv = max(rv, abs(dv))
    ru += ease; rv += ease
    scale = 1.0
    for du, dv in pts:
        scale = max(scale, math.hypot(du / ru, dv / rv))
    return (ru * scale, rv * scale, u, v, centre)


def _replace_with_clean_clinical_gown(garment, body_copy, armature):
    """Replace the damaged subdivided body shell with a small, regular clinical-gown cage.

    The prior surface-derived mesh repeatedly subdivided glTF seam-split triangles, producing the
    visible shard field even when its decorative fold displacement was disabled. This topology is
    authored from regular cross-section rings, then receives weights from the same fitted patient
    body. It deliberately keeps the existing first-party material and avoids external garment bytes.
    """
    source_materials = list(garment.data.materials)
    group_names = {group.index: group.name for group in body_copy.vertex_groups}

    def anatomical_weights(vertex, sleeve=False, shoulder=False):
        def permitted(name):
            if shoulder:
                return name.startswith(("spine", "neck", "shoulder", "clavicle", "upperarm01"))
            # Non-sleeve torso set must include the breast bones: measured 2026-11-03
            # (raycast ground truth on gown-rebake6: 501/90 skin-first rays at torso
            # front, x +/-0.13, z 1.17-1.28; defect-box body verts dominant-grouped
            # spine02 77 / breast.L 18 / breast.R 16) the section() rings fit only
            # spine/pelvis/upperleg/neck-weighted verts, so the chest cage hugged the
            # ribcage +18 mm ease while breast-weighted surface projects further and
            # poked through the shell. Including breast.* grows the chest rings to
            # enclose the full anatomical section and gives the chest cage verts
            # breast-bone weights in the spatial transfer below.
            return ("arm" in name or "clavicle" in name or "shoulder" in name) if sleeve else (
                name.startswith(("spine", "pelvis", "upperleg", "neck", "breast")))
        return [(group_names[entry.group], float(entry.weight)) for entry in vertex.groups
                if entry.group in group_names and permitted(group_names[entry.group]) and entry.weight > 1e-6]

    torso_sources = [vertex for vertex in body_copy.data.vertices
                     if sum(weight for _, weight in anatomical_weights(vertex)) > 0.5]
    arm_sources = [vertex for vertex in body_copy.data.vertices
                   if sum(weight for _, weight in anatomical_weights(vertex, True)) > 0.5]
    shoulder_sources = [vertex for vertex in body_copy.data.vertices
                        if sum(weight for name, weight in anatomical_weights(vertex, shoulder=True)
                               if name.startswith(("shoulder", "clavicle", "upperarm01"))) > 0.2]

    # F3c-1: this body's measured landmarks (see gown_anatomy). The shipped
    # constants 1.36/1.50 (shoulder cap), 1.05 (ease switch), 1.36 (section
    # source switch) and the ring anchors below were all aisha's heights;
    # M67's neck sits at 1.524, F24's shoulder at 1.361.
    _rows = [(float(v.co.x), float(v.co.y), float(v.co.z),
              [(group_names[e.group], float(e.weight)) for e in v.groups
               if e.group in group_names and float(e.weight) > 1e-6])
             for v in body_copy.data.vertices]
    _anatomy = gown_anatomy(_rows)
    _scale = _anatomy["scale"]
    print(f"GOWN_ANATOMY height={_anatomy['height']:.4f} scale={_scale:.4f} "
          f"neckY={_anatomy['neck_y']:.4f} shoulderY={_anatomy['shoulder_y']:.4f} "
          f"neckMinY={_anatomy['neck_min_y']:.4f} upperlegY={_anatomy['upperleg_y']:.4f}")

    def shoulder_cap(position):
        # First-hit diagnostic locates the exposed deltoid at y=1.416–1.446, |x|=.147–.188
        # on the shipped body (shoulderY 1.367 there; cap was 1.36..1.50, |x|>=0.11).
        # Only this collar/shoulder region may inherit proximal upper-arm weights; the mid-torso
        # must still reject the distant T-pose arms that caused the original inflated cage.
        return (_anatomy["shoulder_y"] - 0.007 * _scale <= float(position.y)
                <= _anatomy["neck_y"] + 0.070 * _scale
                and abs(float(position.x)) >= 0.11 * _scale)

    def section_raw(y):
        # Raw per-ring section fit (no smoothing, no enclosure yet): centroid +
        # centroid-relative extents over the anatomical band. Returns the fit and
        # the band itself so the loft smoother below can re-enforce enclosure.
        sources = torso_sources + shoulder_sources if y >= _anatomy["shoulder_y"] - 0.035 else torso_sources
        band = [vertex.co for vertex in sources if abs(float(vertex.co.y) - y) <= 0.035]
        if not band:
            raise RuntimeError(f"no anatomical body section at gown height {y}")
        # Fit the torso rather than a T-pose arm-span. The skirt gets modest ease over both thighs.
        # st-gowninsp R5: centre the fit on the section centroid. The aisha trunk section sits
        # forward of z=0 (cz +0.05..+0.09, bust/belly mass; E/drape-diag.json finding), so an
        # origin-centred ellipse with rz set by the FRONT extent left the BACK of the shell
        # 10-18 cm off the back surface (224/347 trunk OOB on back-Z, garment-surface-derived
        # 0.822). Centroid-relative extents keep the same ease schedule and the same
        # enclose-every-sample guarantee, now measured in the centred frame.
        ease = 0.025 if y < _anatomy["spine03_y"] else 0.018
        cx = sum(float(p.x) for p in band) / len(band)
        cz = sum(float(p.z) for p in band) / len(band)
        rx = max(abs(float(p.x) - cx) for p in band) + ease
        rz = max(abs(float(p.z) - cz) for p in band) + ease
        return (cx, cz, rx, rz), band

    def section(y, fallback_x, fallback_z):
        # Kept for the call sites below: raw fit + enclosure, unsmoothed. The
        # ring construction uses the smoothed loft instead (see below).
        (cx, cz, rx, rz), band = section_raw(y)
        # Independent x/z extrema do not define an enclosing ellipse: a thigh's diagonal surface
        # can lie outside both-axis-fitted radii. Enclose every anatomical section sample.
        scale = max(1.0, max(math.hypot((float(p.x) - cx) / rx, (float(p.z) - cz) / rz) for p in band))
        return rx * scale, rz * scale, cx, cz

    # Top ring at the BASE OF THE NECK (st-gowninsp R3): the 1.49 authoring put
    # the collar 46 mm above the 3bdf74d4b neckline (1.4392, between neck01
    # 1.4136 and neck02 1.4489) and hid 377 chin/jaw/neck faces under it
    # (E/chin-diag.json). 0.025 sampling from 0.56 lands the top ring at 1.435.
    # F3c-1: anchor heights are THIS body's landmark offsets (gown_ring_anchor_ys);
    # the fallback radii are the shipped anchors' and only seed the interpolation.
    _anchor_fallbacks = [(0.29, 0.18), (0.29, 0.18), (0.28, 0.18), (0.26, 0.17),
                         (0.27, 0.18), (0.29, 0.18), (0.10, 0.09)]
    ring_anchors = [(y, fx, fz) for y, (fx, fz)
                    in zip(gown_ring_anchor_ys(_anatomy), _anchor_fallbacks)]
    # Twenty-five millimetre vertical sampling and 64 angular samples keep the silhouette smooth
    # and make every below-hip band a real closed loop rather than a sparsely sampled polygon.
    ring_spec = []
    ring_y = ring_anchors[0][0]
    while ring_y <= ring_anchors[-1][0] + 1e-6:
        upper = next((row for row in ring_anchors if row[0] >= ring_y), ring_anchors[-1])
        upper_index = ring_anchors.index(upper)
        lower = ring_anchors[max(0, upper_index - 1)]
        span = max(1e-6, upper[0] - lower[0])
        t = min(1.0, max(0.0, (ring_y - lower[0]) / span))
        ring_spec.append((
            ring_y,
            lower[1] + (upper[1] - lower[1]) * t,
            lower[2] + (upper[2] - lower[2]) * t,
        ))
        ring_y += 0.025
    segments = 82
    verts = []
    faces = []
    rings = []
    fitted = []  # R5: per-ring (y, cx, cz, rx, rz) for the centre-aware wall strips below
    # R5b loft smoothing: independent per-ring fits jitter ring-to-ring (up to 28 mm
    # in cz over one 25 mm step from band-sampling noise), and the zigzag reads as
    # sharp dihedral edges (#750: 4.39% vs 3.47% ceiling on the unsmoothed cage).
    # Smooth (cx, cz, rx, rz) with a centred 5-tap mean, then re-enforce the
    # enclose-every-sample guarantee per ring in the smoothed frame. Still pure
    # ring construction from the same bands — no post-hoc shrink, no inspector
    # targeting. Deterministic: fixed window, fixed vertex order, clamped ends.
    _raw = []
    for y, fx, fz in ring_spec:
        _fit, _band = section_raw(y)
        _raw.append(((y, fx, fz), _fit, _band))
    _sm = []
    for _k in range(len(_raw)):
        _lo, _hi = max(0, _k - 2), min(len(_raw), _k + 3)
        _win = [w[1] for w in _raw[_lo:_hi]]
        _sm.append(tuple(sum(_r[_j] for _r in _win) / len(_win) for _j in range(4)))
    for (_meta, _fit0, _band), (_cx, _cz, _rx, _rz) in zip(_raw, _sm):
        _y = _meta[0]
        _scale = max(1.0, max(math.hypot((float(_p.x) - _cx) / _rx, (float(_p.z) - _cz) / _rz)
                             for _p in _band))
        _rx, _rz = _rx * _scale, _rz * _scale
        fitted.append((_y, _cx, _cz, _rx, _rz))
    print(f"CAGE_LOFT rings={len(fitted)} "
          f"czRange=({min(f[2] for f in fitted):.4f},{max(f[2] for f in fitted):.4f})")
    for y, cx, cz, rx, rz in fitted:
        ring = []
        for i in range(segments):
            angle = 2.0 * math.pi * i / segments
            ring.append(len(verts))
            verts.append((cx + rx * math.cos(angle), y, cz + rz * math.sin(angle)))
        rings.append(ring)
    print(f"CAGE_CENTRED rings={len(rings)} "
          f"czRange=({min(f[2] for f in fitted):.4f},{max(f[2] for f in fitted):.4f})")
    for a, b in zip(rings, rings[1:]):
        for i in range(segments):
            j = (i + 1) % segments
            faces.append((a[i], a[j], b[j], b[i]))
    torso_vertex_count = len(verts)

    # st-gowninsp R4 front scoop, F3c-1 measured on this body: the scoop
    # midline is the neck-dominant surface base (aisha 1.3829 -> the old
    # constant 1.3834 with +0.5 mm), half-width 0.81x and floor 0.30x this
    # body's neck half-width (aisha 0.0985 -> 0.08 / 0.03). Cap the top-ring
    # front on a lateral parabola, second ring just below (R4 rationale kept).
    _SCOOP_MID_Y = _anatomy["neck_min_y"] + 0.0005
    _SCOOP_HALF_X = 0.81 * _anatomy["neck_half_x"]
    _SCOOP_FLOOR_X = 0.30 * _anatomy["neck_half_x"]
    for _scoop_ring, _scoop_mid in ((rings[-1], _SCOOP_MID_Y), (rings[-2], _SCOOP_MID_Y - 0.004)):
        for _vi in _scoop_ring:
            _x, _y, _z = verts[_vi]
            if _z <= 0:
                continue
            _ax = abs(_x)
            if _ax >= _SCOOP_HALF_X:
                continue
            if _ax <= _SCOOP_FLOOR_X:
                _cap = _scoop_mid
            else:
                _t = ((_ax - _SCOOP_FLOOR_X) / (_SCOOP_HALF_X - _SCOOP_FLOOR_X)) ** 2
                _cap = _scoop_mid + _t * (_y - _scoop_mid)
            if _cap < _y:
                verts[_vi] = (_x, _cap, _z)
    print(f"SCOOP_NECKLINE midY={_SCOOP_MID_Y:.4f} halfX={_SCOOP_HALF_X:.4f}")

    # Short exam sleeves along each arm's measured axis (F3c-1). The old code
    # ringed fixed x stations (0.22..0.395) centred z=0 -- the arm centre
    # drifts to z +0.10..0.19 at the cuff (probe), so those rings were giant
    # offset ovals (the bell sleeves with jagged cuffs) -- and stitched the
    # sleeve root to the torso with a nearest-anchor bridge band plus
    # gusset/patch fans, which read as the rectangular pieces on the upper
    # back and moved with torso weights under the shoulder pose (bind c).
    # Now each sleeve is a tube on the shoulder->elbow axis starting ON the
    # shoulder point inside the torso wall: it emerges through the torso
    # surface at the deltoid with no bridge, no gussets, no patch tris.
    # Radii enclose each station's arm band, then 3-tap smoothing keeps the
    # cuff from jagging ring-to-ring.
    for _side_name in ("L", "R"):
        _S = _anatomy[f"shoulder_{_side_name}"]
        _E = _anatomy[f"elbow_{_side_name}"]
        if _S is None or _E is None:
            raise RuntimeError(f"gown sleeve axis missing for {_side_name}: shoulder={_S} elbow={_E}")
        _axis = tuple(float(_E[i]) - float(_S[i]) for i in range(3))
        _an = math.sqrt(sum(c * c for c in _axis))
        if _an <= 0:
            raise RuntimeError(f"gown sleeve axis degenerate for {_side_name}")
        _axis = tuple(c / _an for c in _axis)
        # F3c-1 attempt B: start the sleeve where the arm axis EXITS the torso
        # tube (attempt A started on the shoulder point: its proximal ring
        # spanned the torso side below the shoulder, weighted pure-arm over
        # torso-weighted body -- bind c p95 33 mm pre-refit). Exit = first t
        # whose axis point lies outside the fitted torso ellipse at its height
        # (3 consecutive samples), minus a 0.05 inboard margin.
        def _inside_torso(_p):
            _y = float(_p[1])
            _fx = _fy = None
            for _row in fitted:
                if _row[0] <= _y:
                    _fx = _row
                if _fy is None and _row[0] >= _y:
                    _fy = _row
            if _fx is None or _fy is None:
                return False
            _span = max(1e-9, _fy[0] - _fx[0])
            _tt = min(1.0, max(0.0, (_y - _fx[0]) / _span)) if _fy[0] > _fx[0] else 0.0
            _cx = _fx[1] + (_fy[1] - _fx[1]) * _tt
            _cz = _fx[2] + (_fy[2] - _fx[2]) * _tt
            _rx = _fx[3] + (_fy[3] - _fx[3]) * _tt
            _rz = _fx[4] + (_fy[4] - _fx[4]) * _tt
            return ((float(_p[0]) - _cx) / _rx) ** 2 + ((float(_p[2]) - _cz) / _rz) ** 2 <= 1.0

        _t_cross = 0.55
        _run = 0
        _t = 0.0
        while _t <= 0.80:
            _p = tuple(float(_S[i]) + _t * (float(_E[i]) - float(_S[i])) for i in range(3))
            if not _inside_torso(_p):
                _run += 1
                if _run >= 3:
                    _t_cross = _t - 0.02 * 2
                    break
            else:
                _run = 0
            _t += 0.02
        _t0 = max(0.0, min(0.45, _t_cross - 0.12))
        print(f"SLEEVE_EXIT {_side_name} tCross={_t_cross:.3f} t0={_t0:.3f}")
        _stations = sleeve_axis_points(_S, _E, _t0)
        _fits = []
        for _t, _centre in _stations:
            _band = [v.co for v in arm_sources
                     if abs(sum((float(v.co[i]) - _centre[i]) * _axis[i] for i in range(3))) <= 0.02]
            _fits.append(sleeve_ring_radii(_band, _centre, _axis, 0.018) if _band else None)
        for _i, _f in enumerate(_fits):
            if _f is None:
                _near = min((j for j, g in enumerate(_fits) if g is not None),
                            key=lambda j: abs(j - _i), default=None)
                if _near is None:
                    raise RuntimeError(f"no anatomical arm section for {_side_name} sleeve")
                _rf = _fits[_near]
                _fits[_i] = (_rf[0], _rf[1], _rf[2], _rf[3], _stations[_i][1])
        _smooth = []
        for _i, _f in enumerate(_fits):
            _win = [_fits[j] for j in range(max(0, _i - 1), min(len(_fits), _i + 2))]
            _smooth.append((sum(g[0] for g in _win) / len(_win),
                            sum(g[1] for g in _win) / len(_win), _f[2], _f[3], _f[4]))

        print(f"SLEEVE_AXIS {_side_name} shoulder={tuple(round(c, 4) for c in _S)} "
              f"elbow={tuple(round(c, 4) for c in _E)} "
              f"radii={[(round(g[0], 4), round(g[1], 4)) for g in _smooth]}")
        sleeve_rings = []
        for _ru, _rv, _u, _v, _centre in _smooth:
            ring = []
            for i in range(24):
                _ang = 2.0 * math.pi * i / 24
                ring.append(len(verts))
                verts.append(tuple(float(_centre[k]) + _ru * math.cos(_ang) * _u[k]
                                   + _rv * math.sin(_ang) * _v[k] for k in range(3)))
            sleeve_rings.append(ring)
        for a, b in zip(sleeve_rings, sleeve_rings[1:]):
            for i in range(24):
                j = (i + 1) % 24
                face = (a[i], a[j], b[j], b[i])
                faces.append(tuple(reversed(face)) if float(_S[0]) < 0 else face)

    # Bake-log verification (informational): boundary-edge total and the
    # front-midline neckline (must read the scoop height above). The sleeve
    # tubes are open at both ends by construction (proximal ring inside the
    # torso tube, cuff open) and the torso tube at hem/neckline.
    _post_use: dict[tuple[int, int], int] = {}
    for _f in faces:
        _n = len(_f)
        for _k in range(_n):
            _e = (min(_f[_k], _f[(_k + 1) % _n]), max(_f[_k], _f[(_k + 1) % _n]))
            _post_use[_e] = _post_use.get(_e, 0) + 1
    _post_lips = [_e for _e, _c in _post_use.items() if _c == 1]
    _front_ys = [verts[_vi][1] for _vi in rings[-1] if abs(verts[_vi][0]) < 0.025 and verts[_vi][2] > 0]
    print(f"VERIFY_GOWN frontNecklineY={max(_front_ys):.4f} boundaryTotal={len(_post_lips)}")

    mesh = bpy.data.meshes.new("openclinxr_real_garment_hospital_gown_mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update(calc_edges=True)
    mesh["sourceRecipe"] = "tools/openclinxr/evidence/blender/bake_mpfb_gown_inspect.py#regular-clinical-gown-cage"
    mesh["garmentClass"] = "gown"
    mesh["licence"] = "first-party OpenClinXR procedural geometry"
    mesh["torsoVertexCount"] = torso_vertex_count
    mesh["weightingMethod"] = "anatomical-region-restricted-nearest-body; normalized; no neutral fallback"
    mesh["shoulderSeamMethod"] = "sleeve tubes on the measured shoulder->elbow axis overlap the torso tube; no bridge band, gussets or patch tris (F3c-1)"
    mesh["shoulderCapRegion"] = {"yMin": round(_anatomy["shoulder_y"] - 0.007 * _scale, 4),
                                  "yMax": round(_anatomy["neck_y"] + 0.070 * _scale, 4),
                                  "absXMin": round(0.11 * _scale, 4)}
    mesh["bodyAnatomy"] = json.dumps(
        {k: (round(v, 4) if isinstance(v, float) else v) for k, v in _anatomy.items()
         if k in ("height", "scale", "neck_y", "shoulder_y", "neck_min_y", "neck_half_x", "upperleg_y")})
    for material in source_materials:
        mesh.materials.append(material)
    old_mesh = garment.data
    garment.data = mesh
    garment.name = "openclinxr_real_garment_from_phenotype_hospital_gown"
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    # The regular cage has no source-vertex correspondence. A bounded spatial transfer silently
    # left 292 vertices unweighted and assigned torso sides to arms. Search the full anatomically
    # appropriate source set; fail rather than exporting a neutral-bone fallback.
    from mathutils.kdtree import KDTree
    while garment.vertex_groups:
        garment.vertex_groups.remove(garment.vertex_groups[0])
    trees = []
    for sources in (torso_sources, arm_sources, shoulder_sources):
        tree = KDTree(len(sources))
        for index, vertex in enumerate(sources):
            tree.insert(vertex.co, index)
        tree.balance()
        trees.append(tree)
    # F3c-1 attempt B: sleeve verts take the FULL weights of the nearest body
    # vertex (the surface they actually cover -- deltoid/armpit mixes included),
    # not the nearest arm-source's arm-only set. A sleeve vert weighted pure
    # upperarm over spine-weighted armpit body tears away from that body under
    # the shoulder pose (attempt A: 25-38 mm at the proximal ring).
    _body_tree = KDTree(len(body_copy.data.vertices))
    for _bi, _bv in enumerate(body_copy.data.vertices):
        _body_tree.insert(_bv.co, _bi)
    _body_tree.balance()
    skin_rows = {}
    for index, vertex in enumerate(mesh.vertices):
        # F3c-1: no bridge/patch vertices exist any more -- torso verts take
        # torso (or shoulder-cap) weights, sleeve verts take arm weights, each
        # from its nearest anatomical source. The old bridge blends carried
        # torso weights onto the sleeve root, which is what bind check c
        # measured moving 10.8 mm at the shoulder on F24.
        sleeve = index >= torso_vertex_count
        shoulder = not sleeve and shoulder_cap(vertex.co)
        # Torso verts near the shoulder segment (the armpit band the bind
        # check's shoulder region judges) also take nearest-body weights:
        # spine-only weights there tear away from the arm-rotating armpit
        # surface (M67 pre-refit p95 19.4mm, worst verts spine01/spine02).
        _near_shoulder_seg = False
        if not sleeve:
            _side = "L" if float(vertex.co.x) >= 0 else "R"
            _S = _anatomy[f"shoulder_{_side}"]
            _E = _anatomy[f"elbow_{_side}"]
            if _S is not None and _E is not None:
                _ab = tuple(float(_E[i]) - float(_S[i]) for i in range(3))
                _ap = tuple(float(vertex.co[i]) - float(_S[i]) for i in range(3))
                _den = sum(c * c for c in _ab)
                _tt = min(1.0, max(0.0, sum(_ap[i] * _ab[i] for i in range(3)) / _den)) if _den > 0 else 0.0
                _dd = math.sqrt(sum((_ap[i] - _tt * _ab[i]) ** 2 for i in range(3)))
                _near_shoulder_seg = _dd < 0.11 * _scale
        if sleeve or _near_shoulder_seg:
            _, _nb, _ = _body_tree.find(vertex.co)
            _src = body_copy.data.vertices[_nb]
            _all = [(group_names[e.group], float(e.weight)) for e in _src.groups
                    if e.group in group_names and float(e.weight) > 1e-6]
            if not _all:
                raise RuntimeError(f"gown sleeve vertex {index} has no body weight source")
            weights = sorted(_all, key=lambda row: -row[1])[:4]
        else:
            source_index = 2 if shoulder else 0
            sources = (torso_sources, arm_sources, shoulder_sources)[source_index]
            _, nearest_index, _ = trees[source_index].find(vertex.co)
            weights = sorted(anatomical_weights(sources[nearest_index], sleeve, shoulder), key=lambda row: -row[1])[:4]
        total = sum(weight for _, weight in weights)
        if total <= 0:
            raise RuntimeError(f"gown vertex {index} has no anatomical weight")
        skin_rows[index] = {name: weight / total for name, weight in weights}
    for index, weights in skin_rows.items():
        for name, weight in weights.items():
            group = garment.vertex_groups.get(name) or garment.vertex_groups.new(name=name)
            group.add([index], weight, "REPLACE")
    if old_mesh.users == 0:
        bpy.data.meshes.remove(old_mesh)
    print(
        f"CLEAN_CLINICAL_GOWN verts={len(mesh.vertices)} faces={len(mesh.polygons)} "
        f"rings={len(rings)} sleeves=2"
    )


HIDDEN_MAT_PREFIX = "openclinxr_hidden_"


def _clear_stale_body_hide_materials(body):
    """Return stale alpha-MASK polys to skin so the shell-driven re-hide starts clean.

    The body arrives from mpfb-viseme-inspect.glb carrying hide assignments sized for
    the OLD footprint (jeans-era lower + conformal-wrap upper). The new draped cage
    covers a different footprint, so the stale mask both hides skin the gown no longer
    covers (legs below the hem) and is measured against the wrong shell. Every polygon
    carrying an openclinxr_hidden_* material is reassigned to the mpfb_skin_* slot;
    hidden slots are then dropped and surviving indices remapped. Painted lower-region
    polys are never hidden-material polys (paint and hide are separate slots), so the
    #73/#124 lower-paint counterweights are untouched — verified by the open-front
    counterweight clause after the bake.
    """
    skin_idx = next(
        (i for i, m in enumerate(body.data.materials) if m is not None and m.name.startswith("mpfb_skin")),
        None,
    )
    if skin_idx is None:
        raise RuntimeError("no mpfb_skin_* material slot on the imported body")
    hidden = {m.name for m in body.data.materials if m is not None and m.name.startswith(HIDDEN_MAT_PREFIX)}
    if not hidden:
        print("CLEAR_STALE_HIDE no stale hidden materials")
        return {"clearedPolygons": 0, "droppedSlots": 0}
    cleared = 0
    for poly in body.data.polygons:
        mat = body.data.materials[poly.material_index]
        if mat is not None and mat.name in hidden:
            poly.material_index = skin_idx
            cleared += 1
    kept = [m for m in body.data.materials if m is None or not m.name.startswith(HIDDEN_MAT_PREFIX)]
    remap = {}
    new_index = 0
    for old_index, m in enumerate(body.data.materials):
        if m is None or not m.name.startswith(HIDDEN_MAT_PREFIX):
            remap[old_index] = new_index
            new_index += 1
    dropped = len(body.data.materials) - len(kept)
    body.data.materials.clear()
    for m in kept:
        body.data.materials.append(m)
    for poly in body.data.polygons:
        poly.material_index = remap[poly.material_index]
    print(f"CLEAR_STALE_HIDE cleared={cleared} droppedSlots={dropped}")
    return {"clearedPolygons": cleared, "droppedSlots": dropped}


def _clip_hide_mask_off_head_jaw(tri_mask, body):
    """st-gowninsp R3 — a gown never covers the head or jaw: zero the mask for any
    body polygon whose dominant vertex-group is head or jaw.

    clip_hide_mask_below_joint only rescues polys with a vert ABOVE the head joint,
    but the chin/jaw sit BELOW it (measured: jaw faces at Y 1.434-1.473, head joint
    1.5146), so a collar riding to the mouth hid 289 head/jaw faces with headClipped=0
    (E/chin-diag.json). Bone-weighted, never a height fraction: per-poly dominant
    deform group, exactly like the footprint/head clips (fan-triangulated mask,
    whole-polygon granularity to match apply_body_hide_material_region).
    """
    import numpy as _np

    mask = _np.asarray(tri_mask, dtype=bool).copy()
    if not mask.any():
        return mask, 0
    if not body.vertex_groups:
        raise RuntimeError("head/jaw guard needs body vertex groups")
    removed = 0
    tri_i = 0
    for poly in body.data.polygons:
        n_tri = max(len(poly.vertices) - 2, 1)
        if not mask[tri_i:tri_i + n_tri].any():
            tri_i += n_tri
            continue
        totals: dict[str, float] = {}
        for vi in poly.vertices:
            for entry in body.data.vertices[vi].groups:
                name = body.vertex_groups[entry.group].name
                totals[name] = totals.get(name, 0.0) + float(entry.weight)
        dominant = max(totals, key=totals.get) if totals else ""
        if dominant.lower() in ("head", "jaw"):
            mask[tri_i:tri_i + n_tri] = False
            removed += 1
        tri_i += n_tri
    return mask, removed


def _rehide_body_under_gown(body, gown, armature):
    """Paint a fresh body-part-hiding mask driven by the NEW gown shell.

    Wired, not authored (D1): the proven materialize chain — garment_coverage.
    body_hide_mask (signed clearance < HIDE_EPSILON_M against the garment surface;
    faces with no garment within reach are NOT hidden) + garment_ops.
    scope_hide_mask_away_from_hands (#295) + clip_hide_mask_to_garment_footprint
    (#326, 1.5 mm slack, inside the 2 mm gate) + clip_hide_mask_below_joint (#334)
    + _clip_hide_mask_off_head_jaw (st-gowninsp R3: dominant-group head/jaw polys
    never hide — the chin sits below the head joint so #334 cannot rescue it)
    + apply_body_hide_material_region (alpha-0 slot "gown"). The issue-341
    poke/sliver refinements are shirt-specific (sub-mm conformal fits); the draped
    cage stands 18-25 mm off the body, so no coincident class exists to refine.

    Frame: the imported body, gown (re-parented with identity inverse) and armature
    are all at identity, so local coords ARE world coords (same convention the clips
    assume). Fail closed otherwise — a wrong-frame mask is worse than none.
    """
    import numpy as _np

    _MAKECLOTHES_DIR = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
    _BODY_PARAM_DIR = REPO_ROOT / "packages/openclinxr/factory-stations/src/body_param"
    for _p in (str(_MAKECLOTHES_DIR), str(_BODY_PARAM_DIR)):
        if _p not in sys.path:
            sys.path.insert(0, _p)
    from garment_coverage import HIDE_EPSILON_M, body_hide_mask  # noqa: E402
    from garment_ops import (  # noqa: E402
        apply_body_hide_material_region,
        clip_hide_mask_below_joint,
        clip_hide_mask_to_garment_footprint,
        scope_hide_mask_away_from_hands,
    )

    for _o in (body, gown, armature):
        _mw = _o.matrix_world
        for _r in range(4):
            for _c in range(4):
                _want = 1.0 if _r == _c else 0.0
                if abs(_mw[_r][_c] - _want) > 1e-6:
                    raise RuntimeError(
                        f"gown re-hide needs identity transform: {_o.name} "
                        f"matrix_world[{_r}][{_c}]={_mw[_r][_c]}"
                    )

    def _triangulate(obj):
        # Fan triangulation mirroring materialize _triangulate_numpy: the coverage
        # predicate consumes triangles, and apply_body_hide_material_region maps the
        # mask back in polygon fan order, so both must agree.
        verts = _np.array([tuple(v.co) for v in obj.data.vertices], dtype=float)
        faces: list[tuple[int, int, int]] = []
        for _p in obj.data.polygons:
            _iv = list(_p.vertices)
            if len(_iv) == 3:
                faces.append((_iv[0], _iv[1], _iv[2]))
            else:
                for _i in range(1, len(_iv) - 1):
                    faces.append((_iv[0], _iv[_i], _iv[_i + 1]))
        return verts, _np.array(faces, dtype=_np.int64)

    _body_verts, _body_faces = _triangulate(body)
    _gown_verts, _gown_faces = _triangulate(gown)
    _gmin = _gown_verts.min(axis=0)
    _gmax = _gown_verts.max(axis=0)
    _gb = {"min": [float(_v) for _v in _gmin], "max": [float(_v) for _v in _gmax]}
    _info = body_hide_mask(
        _body_verts,
        _body_faces,
        _gown_verts,
        _gown_faces,
        float(_gmin[2]),
        float(_gmax[2]),
        hide_epsilon_m=HIDE_EPSILON_M,
        height_axis=2,
    )
    _mask = _info.pop("hideMask")
    _mask, _hands = scope_hide_mask_away_from_hands(body, _mask, armature)
    _mask, _footprint = clip_hide_mask_to_garment_footprint(_mask, body, _gb)
    _pose_head = armature.pose.bones.get("head")
    if _pose_head is None:
        raise RuntimeError("head bone missing from the MPFB standard rig")
    _head_z = float((armature.matrix_world @ _pose_head.matrix).translation.z)
    _mask, _headcut = clip_hide_mask_below_joint(_mask, body, _head_z)
    _mask, _facecut = _clip_hide_mask_off_head_jaw(_mask, body)
    _rep = apply_body_hide_material_region(body, _mask, slot="gown")
    print(
        f"GOWN_REHIDE regionFaces={_info.get('regionFaceCount')} "
        f"rawHidden={_info.get('hiddenFaceCount')} handsUnhidden={_hands} "
        f"footprintClipped={_footprint} headClipped={_headcut} faceCut={_facecut} applied={_rep.get('appliedPolygonCount')} "
        f"slot={_rep.get('hiddenMaterialName')} epsilonM={HIDE_EPSILON_M}"
    )
    return _rep


# Black definition shared with the proven atlas hole fill
# (tools/openclinxr/evidence/blender/inpaint_skin_atlas_throat.py SKIN_MIN_MAXC):
# texels darker than this are atlas background or unbaked voids, never skin.
SKIN_HOLE_BLACK_MAXC = 16 / 255


def _restore_unbaked_skin_texels(body):
    """Fill unbaked-black texels under the body's skin-primitive UVs with the texture's own skin median.

    The viseme input bakes its skin albedo while the jeans-era lower + old-wrap upper faces are
    hidden, leaving black (unbaked) holes in the leg/pelvis islands. The gown re-hide unhides the
    legs, exposing those holes as black skin in every runtime (three.js samples the same texels
    EEVEE does). The old shipped full-leg albedos belong to an older body generation (3219 vs
    7598 verts, different UV layouts), so no shipped source can be position-copied; the fill is
    the median of the texture's own covered non-black texels — the same principle as the proven
    inpaint_skin_atlas_throat hole fill (black = max(R,G,B) < 16, neighbor-skin median, never
    invented detail; the normal map still carries pore detail). Deterministic: median of a fixed
    texel set. No geometry, material assignment, or hidden-region semantics change; hidden faces
    stay hidden (their discarded texels are filled identically and harmlessly).
    """
    import numpy as _np

    skin_idx = next(
        (i for i, m in enumerate(body.data.materials) if m is not None and m.name.startswith("mpfb_skin")),
        None,
    )
    if skin_idx is None:
        raise RuntimeError("no mpfb_skin_* material slot on the imported body")
    mat = body.data.materials[skin_idx]
    if mat.use_nodes is False or mat.node_tree is None:
        raise RuntimeError("skin material has no node tree")
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        raise RuntimeError("skin material has no Principled node")
    base_links = bsdf.inputs["Base Color"].links
    if not base_links or base_links[0].from_node.type != "TEX_IMAGE":
        raise RuntimeError("skin Base Color is not image-driven")
    img = base_links[0].from_node.image
    if img is None:
        raise RuntimeError("skin Base Color image missing")
    w, h = int(img.size[0]), int(img.size[1])
    if w <= 0 or h <= 0:
        raise RuntimeError(f"skin image has no pixels: {img.name}")
    # foreach_get/foreach_set exchange float32 buffers (float64 raises
    # "incorrect sequence item type"); compute in float64 on a copy.
    raw = _np.zeros(w * h * 4, dtype=_np.float32)
    img.pixels.foreach_get(raw)
    px = raw.astype(_np.float64).reshape(h, w, 4)
    uv_layer = body.data.uv_layers.active or (body.data.uv_layers[0] if body.data.uv_layers else None)
    if uv_layer is None:
        raise RuntimeError("body mesh has no UV layer")
    covered = _np.zeros((h, w), dtype=bool)
    # UVs are 0..1; rasterize in PIXEL space (a prior round mixed frames and
    # covered zero texels, silently filling nothing — fail closed on that).
    for poly in body.data.polygons:
        if poly.material_index != skin_idx:
            continue
        lu = _np.array([uv_layer.data[li].uv[:] for li in poly.loop_indices], dtype=_np.float64)
        lu[:, 0] *= w
        lu[:, 1] *= h
        for _i in range(1, len(lu) - 1):
            tri = lu[[0, _i, _i + 1]]
            xs = tri[:, 0]
            ys = tri[:, 1]
            x0 = max(0, int(_np.floor(xs.min())))
            x1 = min(w - 1, int(_np.ceil(xs.max())))
            y0 = max(0, int(_np.floor(ys.min())))
            y1 = min(h - 1, int(_np.ceil(ys.max())))
            if x1 < x0 or y1 < y0:
                continue
            gx, gy = _np.meshgrid(_np.arange(x0, x1 + 1), _np.arange(y0, y1 + 1))
            # Barycentric edge signs (consistent winding => same sign inside).
            d1 = (gy - tri[1, 1]) * (tri[2, 0] - tri[1, 0]) - (gx - tri[1, 0]) * (tri[2, 1] - tri[1, 1])
            d2 = (gy - tri[2, 1]) * (tri[0, 0] - tri[2, 0]) - (gx - tri[2, 0]) * (tri[0, 1] - tri[2, 1])
            d0 = (gy - tri[0, 1]) * (tri[1, 0] - tri[0, 0]) - (gx - tri[0, 0]) * (tri[1, 1] - tri[0, 1])
            inside = ((d0 >= 0) & (d1 >= 0) & (d2 >= 0)) | ((d0 <= 0) & (d1 <= 0) & (d2 <= 0))
            covered[y0 : y1 + 1, x0 : x1 + 1] |= inside
    black = px[:, :, :3].max(axis=2) < SKIN_HOLE_BLACK_MAXC
    holes = black & covered
    hole_n = int(holes.sum())
    covered_n = int(covered.sum())
    print(
        f"SKIN_TEXEL_DEBUG image={img.name} {w}x{h} skinPolys="
        f"{sum(1 for p in body.data.polygons if p.material_index == skin_idx)} "
        f"covered={covered_n} black={int(black.sum())} holes={hole_n}"
    )
    if covered_n == 0:
        raise RuntimeError("skin UV rasterization covered zero texels; refusing a vacuous fill")
    if hole_n == 0:
        print("SKIN_TEXEL_RESTORE holes=0 (atlas already complete)")
        return {"holesFilled": 0}
    ring = covered & ~black
    ring_n = int(ring.sum())
    if ring_n == 0:
        raise RuntimeError("no covered non-black skin texels to sample the fill from")
    fill = _np.median(px[ring][:, :3].astype(_np.float64), axis=0)
    if float(fill.max()) < SKIN_HOLE_BLACK_MAXC:
        raise RuntimeError("skin fill median is near-black; refusing to write black as fill")
    px[holes, :3] = fill
    img.pixels.foreach_set(px.reshape(-1).astype(_np.float32))
    img.update()
    print(
        f"SKIN_TEXEL_RESTORE holes={hole_n} ringTexels={ring_n} "
        f"fillRGB=({fill[0]:.3f},{fill[1]:.3f},{fill[2]:.3f}) image={img.name} {w}x{h}"
    )
    return {"holesFilled": hole_n, "ringTexels": ring_n, "fillRGB": [float(v) for v in fill]}


def main() -> None:
    ap = argparse.ArgumentParser(description="#480 bake MPFB gown inspect GLB")
    ap.add_argument("--input-glb", default=str(GEN / "mpfb-viseme-inspect.glb"))
    ap.add_argument("--output-glb", default=str(GEN / "mpfb-gown-inspect.glb"))
    ap.add_argument("--rlq-report", default=str(GEN / "bake-rlq-rematerialize-report.json"))
    ap.add_argument("--rlq-provenance", default="")
    # F3b-4: the builder's phenotype (painted copy only; the gown shell itself
    # is fit to the input body) defaults to the shipped values so the legacy
    # regeneration is byte-identical, and an invented adult passes its own.
    ap.add_argument("--skin-tone", default="warm_medium")
    ap.add_argument("--hair-color", default="brown")
    ap.add_argument("--eye-color", default="brown")
    args = ap.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:])

    bpy.ops.wm.read_factory_settings(use_empty=True)
    for o in list(bpy.context.scene.objects):
        bpy.data.objects.remove(o, do_unlink=True)

    bpy.ops.import_scene.gltf(filepath=str(REPO_ROOT / args.input_glb))
    bpy.context.view_layer.update()

    body = _find_body()
    armature = _find_armature()
    print(f"IMPORTED body={body.name!r} verts={len(body.data.vertices)} armature={armature.name!r}")
    print(f"BODY_LOCAL x={_local_bounds(body)}")

    _strip_lower_garments(body)
    _strip_redundant_upper_garments(body)
    _strip_existing_gown()
    bpy.context.view_layer.update()

    before = {o.name for o in bpy.context.scene.objects}

    # Clean, unparented Y-up body copy. The builder reads local Y as height; the real body
    # stays untouched (Z-up, shipped skin/hide materials intact). No parent, no armature
    # modifier, no shape keys: bmesh from_mesh/to_mesh inside the builder drops/corrupts
    # shape keys, and a parented+modifier copy defeats direct vertex rotation.
    body_copy = body.copy()
    body_copy.data = body.data.copy()
    bpy.context.collection.objects.link(body_copy)
    body_copy.name = f"{body.name}__gown_bake_copy"
    body_copy.data.name = f"{body.name}__gown_bake_copy"
    body_copy.parent = None
    body_copy.matrix_parent_inverse = Matrix.Identity(4)
    body_copy.modifiers.clear()
    if body_copy.data.shape_keys is not None:
        body_copy.shape_key_clear()
    _rotate_mesh_data(body_copy, -math.pi / 2.0)
    _weld_by_position(body_copy)
    bpy.context.view_layer.update()
    print(f"BODY_COPY_YUP x={_local_bounds(body_copy)} verts={len(body_copy.data.vertices)}")

    # Invoke the existing gown kind on the MPFB body copy — the D1 wiring point. The swept
    # #200 parameter set (0.42 sleeve, 0.32 hem) and the locked gown colour are the
    # builder's own; nothing is re-swept or re-authored here.
    phenotype = {
        "garmentLayers": ["hospital_gown"],
        "clothing_style": "clinical_exam_hospital_gown_chest_pain",
        "clothing_color": "soft_blue",
        "fabricPalette": "hospital_gown_blue_pattern",
        "role_visual_cue": "ed_chest_pain_patient",
        "skin_tone": args.skin_tone,
        "hair_color": args.hair_color,
        "eye_color": args.eye_color,
    }
    result = apply_role_clothing_material_regions(body_copy, "patient", phenotype, armature)
    bpy.context.view_layer.update()
    print("GOWN_BUILDER_RESULT " + json.dumps({k: result.get(k) for k in (
        "realGarmentLayers", "declaredUpperGarmentLayers", "declaredUpperGarmentLayerCount",
        "lowerFaceCount", "armFaceCount", "skippedTorsoPaintBecauseRealGarment",
    ) if k in result}, default=str))

    for obj in _new_objects_after(before):
        if obj.type == "MESH" and "real_garment_from_phenotype_hospital_gown" in obj.name:
            _replace_with_clean_clinical_gown(obj, body_copy, armature)
            break

    created = _new_objects_after(before)
    print(f"CREATED_OBJECTS {[o.name for o in created]}")

    # Keep only the gown shell + declaration micro-tri. Rotate them back to Z-up local data
    # and re-home onto the real body + real rig. The Anny-rail footwear slippers and the
    # discardable painted body copy are dropped (the MPFB body already wears toigo flats).
    kept = []
    discard = []
    for obj in created:
        if obj.type != "MESH":
            continue
        name = obj.name.lower()
        if "real_garment" in name or "declared_upper_layers" in name:
            _rotate_mesh_data(obj, math.pi / 2.0)
            obj.parent = body
            obj.matrix_parent_inverse = Matrix.Identity(4)
            # Re-point the armature modifier to the real rig (belt-and-braces; it already
            # points there because the real armature was passed as arm_obj).
            for mod in obj.modifiers:
                if mod.type == "ARMATURE":
                    mod.object = armature
            kept.append(obj)
        else:
            discard.append(obj)

    # Re-parent first, THEN delete the discarded copies (deleting a parent while children
    # still reference it raises a StructRNA ReferenceError).
    for obj in discard:
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.context.view_layer.update()

    for obj in kept:
        print(f"KEPT {obj.name!r} x={_local_bounds(obj)}")

    # The stale viseme-input hide mask is sized for the old footprint (jeans-era
    # lower, conformal-wrap upper, T-shirt). Clear it and re-drive the mask from
    # the new draped shell, or legs stay masked below the hem and the chest keeps
    # the old wrap's hide assignment. Runs on the FINAL parented shell pre-export.
    gown_obj = next(
        (o for o in kept if o.type == "MESH" and "real_garment_from_phenotype_hospital_gown" in o.name),
        None,
    )
    if gown_obj is None:
        raise RuntimeError("gown shell missing before re-hide")
    _clear_stale_body_hide_materials(body)
    bpy.context.view_layer.update()
    _rehide_body_under_gown(body, gown_obj, armature)
    bpy.context.view_layer.update()

    # The re-hide unhides the legs, exposing unbaked-black holes the viseme input
    # carries in its skin albedo (baked while those faces were hidden). Fill them
    # from the texture's own skin before export, or every runtime shows black legs.
    _restore_unbaked_skin_texels(body)
    bpy.context.view_layer.update()

    bpy.ops.object.select_all(action="SELECT")
    out = REPO_ROOT / args.output_glb
    out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(out),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_skins=True,
        export_morph=True,
        export_texcoords=True,
        export_normals=True,
        export_extras=True,
    )
    print(f"EXPORTED {out} {out.stat().st_size} bytes")
    rlq_provenance = pathlib.Path(args.rlq_provenance) if args.rlq_provenance else None
    rlq_report = rematerialize_rlq_clip(out, REPO_ROOT / args.rlq_report if args.rlq_report else None, rlq_provenance)
    if rlq_report is not None:
        print(f"RLQ_REMATERIALIZED {json.dumps({k: rlq_report.get(k) for k in ('animationName', 'appliedNodeCount', 'appliedNodes')}, default=str)}")


if __name__ == "__main__":
    main()
