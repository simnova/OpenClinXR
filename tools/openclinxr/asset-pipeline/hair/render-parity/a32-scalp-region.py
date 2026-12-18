#!/usr/bin/env python3
"""A32 S4: candidate scalp-hair growth region from the bounds rule.

Reproduces apply_mesh_native_scalp_hair_material_region
(tools/openclinxr/asset-pipeline/anny/automate_blender.py) on REST-local skin
positions exported by the A32 browser exporter (geometry attribute = bind
local, three.js GLB space: Y-up height, +Z face front — the function's
y-height/z-depth branch). The shipped GLBs carry NO
openclinxr_mesh_native_scalp_hair_surface material (retired by
garment_ops.scalp_placeholder_retired_for whenever fitted hair exists), so
the region is recovered by re-deriving it, before any suppression question.

Independent of visible scalp pigmentation: this tool reads geometry only.
CLI:
  a32-scalp-region.py --export-dir DIR --out OUT.json [--density 0.65]
"""
import argparse, json
from pathlib import Path
import numpy as np


def classify_rest_faces(rest_pos, indices, hair_density=0.65, bounds_pos=None):
    """rest_pos (N,3) bind-local, indices (T,3). Returns (mask, diagnostics).
    bounds_pos: optional whole-body rest positions for the bounds rule when
    this mesh is one fragment of a split body (bounds must span the body)."""
    rest_pos = np.asarray(rest_pos, dtype=np.float64)
    indices = np.asarray(indices)
    bp = np.asarray(bounds_pos, dtype=np.float64) if bounds_pos is not None else rest_pos
    mins = bp.min(axis=0); maxs = bp.max(axis=0)
    min_x, max_x = mins[0], maxs[0]
    # axis choice exactly as the source (local mesh bounds)
    if (maxs[1] - mins[1]) >= (maxs[2] - mins[2]) * 0.9:
        height_axis, depth_axis = 1, 2
        min_h, height_h = mins[1], max(maxs[1] - mins[1], 0.001)
        center_d = (mins[2] + maxs[2]) * 0.5; depth_d = max(maxs[2] - mins[2], 0.001)
    else:
        height_axis, depth_axis = 2, 1
        min_h, height_h = mins[2], max(maxs[2] - mins[2], 0.001)
        center_d = (mins[1] + maxs[1]) * 0.5; depth_d = max(maxs[1] - mins[1], 0.001)
    center_x = (min_x + max_x) * 0.5; width = max(max_x - min_x, 0.001)
    d = float(hair_density)
    scalp_min_h = min_h + height_h * (0.905 - d * 0.008)
    crown_min_h = min_h + height_h * 0.935
    max_half_w = width * (0.16 + d * 0.018)
    face_band_lo = min_h + height_h * 0.82; face_band_hi = min_h + height_h * 0.93
    if depth_axis == 2:
        back_start_d = center_d - depth_d * 0.02; face_front_d = center_d
        is_back = lambda cd: cd <= back_start_d
        is_face_front = lambda cd: cd >= face_front_d
    else:
        back_start_d = center_d - depth_d * 0.02; face_front_d = center_d - depth_d * 0.18
        is_back = lambda cd: cd >= back_start_d
        is_face_front = lambda cd: cd < face_front_d

    cents = rest_pos[indices].mean(axis=1)
    ch = cents[:, height_axis]; cd = cents[:, depth_axis]
    rel_x = np.abs(cents[:, 0] - center_x)
    back = np.array([bool(x) for x in is_back(cd)])
    front = np.array([bool(x) for x in is_face_front(cd)])
    on_crown = (ch >= crown_min_h) & (rel_x <= max_half_w * 1.05)
    on_back = (ch >= scalp_min_h) & back & (rel_x <= max_half_w)
    on_side = (ch >= scalp_min_h + height_h * 0.015) & (rel_x >= max_half_w * 0.55) & (rel_x <= max_half_w * 1.05) & (~front)
    cand = on_crown | on_back | on_side
    excluded_front = front & (ch < crown_min_h) & (ch <= face_band_hi) & (ch >= face_band_lo)
    excluded_below = front & (ch < scalp_min_h)
    mask = cand & ~excluded_front & ~excluded_below
    diag = {"heightAxis": "y" if height_axis == 1 else "z", "depthAxis": "z" if depth_axis == 2 else "y",
            "boundsMin": mins.tolist(), "boundsMax": maxs.tolist(),
            "scalpMinH": float(scalp_min_h), "crownMinH": float(crown_min_h),
            "maxScalpHalfWidth": float(max_half_w), "centerX": float(center_x),
            "faceBandLo": float(face_band_lo), "faceBandHi": float(face_band_hi),
            "backStartD": float(back_start_d), "faceFrontD": float(face_front_d),
            "hairDensity": d, "nFaces": int(len(mask)),
            "nCrown": int(on_crown.sum()), "nBack": int(on_back.sum()), "nSide": int(on_side.sum()),
            "nExcludedFaceFront": int((cand & (excluded_front | excluded_below)).sum()),
            "nCandidate": int(mask.sum())}
    return mask, diag


SKIN_MATERIAL_NEEDLE = {"nurse": "mpfb_skin_ed_chest_pain_nurse", "robert": "mpfb_skin_robert"}


def find_skin_mesh(manifest, subject=None):
    """The clinic scene contains several actors; select THIS subject's body
    by its skin material name (largest 'skin' mesh would pick the nurse
    body inside Robert's export)."""
    needle = SKIN_MATERIAL_NEEDLE.get(subject, "skin") if subject else "skin"
    cands = []
    for m in manifest["meshes"]:
        if not m.get("isSkinnedMesh"):
            continue
        names = " ".join((mt.get("name") or "") for mt in m.get("materials", []))
        if needle in names:
            cands.append(m)
    assert cands, f"no skinned skin mesh ({needle!r}) in export"
    return max(cands, key=lambda m: m["triangleCount"])


def subject_skin_meshes(manifest, subject):
    needle = SKIN_MATERIAL_NEEDLE.get(subject, "skin") if subject else "skin"
    out = []
    for m in manifest["meshes"]:
        if not m.get("isSkinnedMesh"):
            continue
        if any(needle in (mt.get("name") or "") for mt in m.get("materials", [])):
            out.append(m)
    return out, needle


def subject_candidate(export_dir, manifest, subject, density=0.65):
    """Union candidate over ALL split skin fragments of one subject, with
    whole-body bounds. Returns diagnostics + posed candidate centroids."""
    import numpy as _np
    exp = Path(export_dir)
    meshes, needle = subject_skin_meshes(manifest, subject)
    assert meshes, f"no skin meshes for {subject}"
    loaded = []
    union_rest = []
    for m in meshes:
        stem = m["fileStem"]
        rest = _np.fromfile(exp / f"{stem}.rest.bin", dtype="<f4").reshape(-1, 3).astype(_np.float64)
        posed = _np.fromfile(exp / f"{stem}.posed.bin", dtype="<f4").reshape(-1, 3).astype(_np.float64)
        idx = _np.fromfile(exp / f"{stem}.idx.bin", dtype="<u4").reshape(-1, 3)
        trimat = _np.fromfile(exp / f"{stem}.trimat.bin", dtype="<i4")
        mats = m["materials"]
        skin_tri = _np.array([(0 <= int(trimat[t]) < len(mats) and needle in (mats[int(trimat[t])].get("name") or ""))
                              for t in range(idx.shape[0])])
        loaded.append((m, rest, posed, idx, skin_tri))
        union_rest.append(rest)
    bounds_pos = _np.vstack(union_rest)
    diag = None; total_cand = 0; total_skin = 0; cents = []; cand_tris = []
    agg = {"nCrown": 0, "nBack": 0, "nSide": 0, "nExcludedFaceFront": 0}
    for m, rest, posed, idx, skin_tri in loaded:
        mask, d = classify_rest_faces(rest, idx, density, bounds_pos=bounds_pos)
        mask = mask & skin_tri
        diag = d
        for k in agg:
            agg[k] += int(d[k])
        total_cand += int(mask.sum()); total_skin += int(skin_tri.sum())
        cidx = _np.where(mask)[0]
        if len(cidx):
            cents.append(posed[idx[cidx]].mean(axis=1))
            cand_tris.append(posed[idx[cidx]])
    diag = dict(diag); diag.update(agg)
    diag["nCandidateSkinOnly"] = total_cand; diag["skinTriangles"] = total_skin
    diag["skinFragments"] = len(loaded)
    posed_cents = _np.vstack(cents) if cents else _np.zeros((0, 3))
    tris = _np.vstack(cand_tris) if cand_tris else _np.zeros((0, 3, 3))
    return diag, posed_cents, [m.get("name") for m, *_ in loaded], tris


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--export-dir", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--density", type=float, default=0.65,
                    help="phenotype hair_density assumed by garment_ops.apply_scalp_hair_material_region (hm08 wire); provenance carries no per-body value for these MPFB bodies — sensitivity reported")
    ap.add_argument("--subject", choices=["nurse", "robert"], default="",
                    help="select this subject's skin mesh by material name (clinic exports contain all actors)")
    args = ap.parse_args()
    exp = Path(args.export_dir)
    man = json.load(open(exp / "export-manifest.json"))
    diag, posed_cents, frag_names, _tris = subject_candidate(exp, man, args.subject or None, args.density)
    sensitivity = {}
    for d in (0.55, 0.65, 0.75):
        dd, _, _, _ = subject_candidate(exp, man, args.subject or None, d)
        sensitivity[str(d)] = int(dd["nCandidateSkinOnly"])
    out = {"exportDir": str(exp), "subject": args.subject or None,
           "skinFragments": frag_names,
           "diagnostics": diag, "sensitivityByDensity": sensitivity,
           "posedCentroids": posed_cents.tolist(),
           "ruleSource": "automate_blender.apply_mesh_native_scalp_hair_material_region (bounds rule, y-height/z-depth branch) over the union of this subject's split skin fragments with whole-body bounds; density=garment_ops hm08 wire value 0.65, sensitivity 0.55/0.75"}
    Path(args.out).write_text(json.dumps(out) + "\n")
    print("scalp region", diag["nCandidateSkinOnly"], "skin tris", diag["skinTriangles"], "sensitivity", sensitivity)


if __name__ == "__main__":
    main()
