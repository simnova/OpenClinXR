"""Per-region pore depth, size and radius for render_skin --pores ($0). Exploratory.

  python3 -m ops.pore_map --run <run> --src <skin dir> --dst <skin dir>

Writes pore-map.png into the skin: R = pit depth / 1.5, G = share of the coarse (1.5x) lattice,
B = pit radius scale / 2. Regions from vertex groups and rest-pose position, smoothed over the
mesh (tzone.vertex_field) and blurred 10 texels in UV. Each facial zone differs slightly
(operator 2026-11-20). Nose tip and alae largest and densest; bridge (more than 2 cm above the tip)
small: proximal nasal skin has fewer, smaller sebaceous glands than distal (Michelson 1996) and pore
size tracks sebum output (Roh 2006). Forehead near the nose tip, cheek slightly below: enlarged
pores nose = forehead > cheek (Lee 2018, 434 images); AI pore area nose 8.96, forehead 8.82,
buccal 7.87 px^2 (Kim 2026). Chin medium, mouth area small and shallow, eyelids near-poreless,
body fine. --temple: lateral face above the eye line gets fewer, smaller, shallower pits than the
forehead; follicle density and sebum output fall centre-to-lateral (centrolateral gradient, biopsy
of forehead/cheek/chin/nose). Values graded at grazing view (t22i: 0.7/0.1/0.8 too pebbled).
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np

from lib import skinlib as L
from ops import tzone

#            depth  coarse  radius
ZONES = {"nose":     (1.15, 1.00, 1.05),
         "bridge":   (0.80, 0.20, 0.85),
         "cheek":    (1.05, 0.70, 0.95),
         "chin":     (1.10, 0.60, 1.05),
         "forehead": (1.10, 0.70, 1.00),
         "mouth":    (0.70, 0.10, 0.80),
         "face":     (0.90, 0.30, 0.90),
         "eyelid":   (0.15, 0.00, 0.60),
         "temple":   (0.50, 0.00, 0.70),
         "body":     (0.80, 0.00, 0.80)}

# --furrow-regions: square-net relief per body region (pore-regression/regional-microrelief.md).
#   strength: relative furrow depth; gel-tactile depth ranks knuckle 35.9 > finger 28.5 > dorsal hand 21.1 >
#             wrist 16.7 > upper arm 11.1 um (Padmanabha 2025); abdomen has wide plateaus (J Soc Cosmet Chem 1980s);
#             forearm and lower leg kept at the operator's round-4 level (1.0); thigh and trunk INFERRED.
#   large:    share of the large-cell net (render_skin --furrow-lines) vs the small one (--furrow-lines-small):
#             volar forearm ~1 closed polygon per mm2 (Trojahn 2015) on the big limb areas; hand, fingers,
#             wrist and foot get the small net (operator 2026-11-23: smaller in small areas like the wrist).
#   transverse: depth of the circumferential line set (default 0.5): knuckle, finger and wrist creases run
#             across the limb axis (Mapana 2024; Maiti 2020), dorsal hand lines INFERRED transverse.
#               strength large transverse
FURROW_REGIONS = {"finger":    (1.2, 0.0, 1.0),
                  "hand":      (1.0, 0.0, 1.0),
                  "forearm":   (1.0, 1.0, 0.5),
                  "upper_arm": (0.6, 1.0, 0.5),
                  "lower_leg": (1.0, 1.0, 0.5),
                  "thigh":     (0.6, 1.0, 0.5),
                  "foot":      (0.8, 0.0, 0.5),
                  "trunk":     (0.4, 1.0, 0.5)}
FURROW_STRENGTH_MAX = 1.5      # furrow-map R = strength / this

# --forearm-xl S: forearm net on its own larger cell (render_skin --furrow-lines-xl, e.g. 1.3 mm) at strength S.
#   Dorsal forearm cell INFERRED 1.0-1.5 mm (volar ~1 mm coarsened by photoexposure; regional-microrelief.md);
#   operator 2026-11-23: "can scale larger on forearm and make slightly less noticeable on forearm too".


def regions(mesh: dict, brow: float, temple: bool = False, temple_x: float = 0.0) -> dict[str, np.ndarray]:
    v, vn, w = mesh["vertices"], mesh["vertex_normals"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    g = lambda *ns: w[:, [names.index(n) for n in ns]].max(1)
    facial = [i for i, n in enumerate(names) if n in {"head", "jaw"} or n.startswith(
        ("levator", "oculi", "orbicularis", "oris", "risorius", "special"))]
    head = w[:, facial].sum(1) > 0.5          # face weight is split across these groups
    eyelid = g("orbicularis03.L", "orbicularis03.R", "orbicularis04.L", "orbicularis04.R") >= 0.3
    eye_top, eye_low = float(v[eyelid, 2].max()), float(v[eyelid, 2].min())
    front = (vn @ np.array([0.0, -1.0, 0.0])) > 0.3
    ax, z = np.abs(v[:, 0]), v[:, 2]
    oris = g("oris01", "oris03.L", "oris03.R", "oris05", "oris07.L", "oris07.R") > 0.3
    mouth_low = float(v[oris, 2].min())
    mouth = front & head & oris & ~eyelid
    nose = front & (ax < 0.022) & (z > eye_top - 0.06) & (z <= eye_top) & ~mouth & ~eyelid
    tip_z = float(v[nose][np.argmin(v[nose, 1]), 2])     # most forward nose vertex
    bridge = nose & (z > tip_z + 0.02)
    nose = nose & ~bridge
    cheek = front & head & ((ax > 0.02) & (ax < 0.065) & (z < eye_low) & (z > eye_low - 0.05)
                            | (g("risorius03.L", "risorius03.R") > 0.3)) & ~nose & ~bridge & ~mouth & ~eyelid
    chin = front & head & (z < mouth_low) & (ax < 0.045) & ~mouth
    forehead = (vn[:, 1] < 0) & head & (z > eye_top + 0.01) & (z < brow + 0.045) & (ax < 0.06)
    taken = eyelid | mouth | nose | bridge | cheek | chin | forehead
    out = {"nose": nose, "bridge": bridge, "cheek": cheek, "chin": chin, "forehead": forehead, "mouth": mouth}
    if temple:
        out["temple"] = head & ~taken & (z > eye_low) & (ax >= 0.05) & (v[:, 1] < -0.03)
        if temple_x > 0:      # lateral forehead joins the temple (lowest follicle count, Korean 1998)
            lat = forehead & (ax > temple_x)
            out["temple"] |= lat
            out["forehead"] = forehead & ~lat
        taken = taken | out["temple"]
    return {**out, "face": head & ~taken, "eyelid": eyelid, "body": ~head & ~eyelid}


def body_regions(mesh: dict) -> dict[str, np.ndarray]:
    """Vertex masks for FURROW_REGIONS on the rest (A-pose) mesh: hand and forearm from the arm bone weights; upper arm
    = within 65 mm of the elbow-to-shoulder segment (forearm axis extended 0.186 H proximally); legs by height
    (knee 0.285 H, crotch 0.47 H, ankle 0.045 H; Drillis and Contini 1966). The rest is trunk."""
    v, w = mesh["vertices"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    cols = lambda *pre: [i for i, n in enumerate(names) if n.startswith(pre)]
    finger = w[:, cols("finger")].sum(1) > 0.5
    hand = (w[:, cols("metacarpal", "wrist")].sum(1) > 0.5) & ~finger
    forearm = (w[:, cols("lowerarm")].sum(1) > 0.5) & ~finger & ~hand
    z, h = v[:, 2], float(v[:, 2].max() - v[:, 2].min())
    z = z - float(v[:, 2].min())
    upper = np.zeros(len(v), bool)
    for sgn in (1.0, -1.0):
        fa = forearm & (v[:, 0] * sgn > 0)
        p = v[fa] - v[fa].mean(0)
        ax = np.linalg.eigh(p.T @ p)[1][:, -1]
        ax = ax if ax[2] < 0 else -ax                       # points distally (down in A-pose)
        t = (v[fa] - v[fa].mean(0)) @ ax
        elbow = v[fa].mean(0) + ax * float(t.min())
        shoulder = elbow - ax * 0.186 * h
        seg = shoulder - elbow
        s_ = np.clip(((v - elbow) @ seg) / float(seg @ seg), 0, 1)
        d = np.linalg.norm(v - (elbow + s_[:, None] * seg), axis=1)
        upper |= (d < 0.065) & (v[:, 0] * sgn > 0.14)
    arm = finger | hand | forearm
    upper &= ~arm
    leg = ~arm & ~upper & (z < 0.47 * h)
    foot = leg & (z < 0.045 * h)
    lower = leg & ~foot & (z < 0.285 * h)
    thigh = leg & ~foot & ~lower
    trunk = ~arm & ~upper & ~leg
    return {"finger": finger, "hand": hand, "forearm": forearm, "upper_arm": upper, "lower_leg": lower,
            "thigh": thigh, "foot": foot, "trunk": trunk}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--radius", type=float, default=1.0, help="facial pit radius x this (recipe: sex)")
    ap.add_argument("--depth", type=float, default=1.0, help="facial pit depth x this (verdicts8: 'pores a little less deep on face')")
    ap.add_argument("--zone-iters", type=int, default=12, help="mesh-smoothing iterations of the face-zone pore map (wider = softer edge)")
    ap.add_argument("--zone-blur", type=float, default=10.0, help="UV blur (texels) of the face-zone pore map after the mesh smoothing")
    ap.add_argument("--zone-depth", help="JSON file {zone: x}: per-zone pit depth on top of --depth (verdicts9: forehead, cheek "
                                          "and chin read rougher than around the eyes, nose and mouth)")
    ap.add_argument("--coarse", type=float, default=1.0, help="facial coarse-lattice share x this, max 1 (recipe: age)")
    ap.add_argument("--temple", action="store_true", help="separate temple zone (off: temple is generic face)")
    ap.add_argument("--temple-x", type=float, default=0.0, help="with --temple: forehead beyond |x| > this (m) joins the temple")
    ap.add_argument("--glabrous", action="store_true",
                    help="also write furrow-weight.png: pore-body minus the palms (render_skin --furrow-lines/--furrow weight); "
                         "palms are glabrous, ridged skin without the rhomboid furrow net")
    ap.add_argument("--furrow-regions", action="store_true",
                    help="also write furrow-map.png (R strength / 1.5, G large-net share, B transverse-set depth; FURROW_REGIONS, "
                         "x pore-body, 0 on the palms) and ridge-weight.png (feathered palm: render_skin --ridges)")
    ap.add_argument("--forearm-xl", type=float, default=0.0,
                    help="with --furrow-regions: forearm strength (FURROW_REGIONS 1.0) and write "
                         "furrow-xl.png (forearm share of the render_skin --furrow-lines-xl net); 0 = off")
    ap.add_argument("--glabrous-mesh", action="store_true",
                    help="with --glabrous and --furrow-regions --palm-mesh: furrow-weight.png = pore-body x (1 - mesh palm field), "
                         "continuous across the palm UV seam (the UV feather ends at the seam: thumb line, item 18z20)")
    ap.add_argument("--palm-mesh", type=int, default=0,
                    help="with --furrow-regions: palm weight smoothed over the mesh this many neighbour iterations (continuous "
                         "across the palm/dorsal and hand/forearm UV seams) instead of the 24-texel UV feather; 0 = UV feather")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
    reg = regions(mesh, brow, a.temple, a.temple_x)
    zd = json.loads(Path(a.zone_depth).read_text(encoding="utf-8")) if a.zone_depth else {}
    zones = {k: z if k == "body" else (z[0] * a.depth * zd.get(k, 1.0), min(z[1] * a.coarse, 1.0), z[2] * a.radius)
             for k, z in ZONES.items()}
    used = tzone.vertex_field(mesh, np.ones(len(mesh["vertices"])), iters=0) > 0.5
    smooth = lambda f, s=10.0: np.where(used, L.gauss(f * used, s) / np.maximum(L.gauss(used.astype(np.float32), s), 1e-3), 0)
    chans = []
    for c, scale in ((0, 1.5), (1, 1.0), (2, 2.0)):
        val = sum(zones[k][c] * m.astype(np.float64) for k, m in reg.items())
        chans.append(np.clip(smooth(tzone.vertex_field(mesh, val, iters=a.zone_iters), a.zone_blur) / scale, 0, 1))
    if src.resolve() != dst.resolve():
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "pore-map.png", np.dstack(chans))
    # body weight for render_skin --pore-body-spacing (follicle-spaced lattice off the face)
    body = np.clip(smooth(tzone.vertex_field(mesh, reg["body"].astype(np.float64), iters=12)), 0, 1)
    L.write_png(dst / "pore-body.png", body)
    if a.glabrous:
        L.write_png(dst / "furrow-weight.png", body * (1 - L.feather(palm_mask_of(run).astype(np.float32), 24.0)))
    counts = {k: int(m.sum()) for k, m in reg.items()}
    if a.furrow_regions:
        pmask = palm_mask_of(run)
        palm = (np.clip(smooth(tzone.vertex_field(mesh, palm_vertices(mesh, pmask), iters=a.palm_mesh)), 0, 1) if a.palm_mesh > 0
                else L.feather(pmask.astype(np.float32), 24.0))
        breg = body_regions(mesh)
        table = {**FURROW_REGIONS, "forearm": (a.forearm_xl, *FURROW_REGIONS["forearm"][1:])} if a.forearm_xl > 0 else FURROW_REGIONS
        fmap = []
        for c, scale in ((0, FURROW_STRENGTH_MAX), (1, 1.0), (2, 1.0)):
            val = sum(table[k][c] * m.astype(np.float64) for k, m in breg.items())
            fmap.append(np.clip(smooth(tzone.vertex_field(mesh, val, iters=12)) / scale, 0, 1))
        fmap[0] = fmap[0] * body * (1 - palm)
        L.write_png(dst / "furrow-map.png", np.dstack(fmap))
        if a.forearm_xl > 0:
            L.write_png(dst / "furrow-xl.png", np.clip(smooth(tzone.vertex_field(mesh, breg["forearm"].astype(np.float64), iters=12)), 0, 1))
        L.write_png(dst / "ridge-weight.png", body * palm)
        if a.glabrous and a.glabrous_mesh and a.palm_mesh > 0:
            L.write_png(dst / "furrow-weight.png", body * (1 - palm))
        counts.update({f"furrow_{k}": int(m.sum()) for k, m in breg.items()})
    L.emit(counts)


def palm_vertices(mesh: dict, pmask: np.ndarray) -> np.ndarray:
    """Per-vertex palm share: mean over its faces of the palm mask at the face's UV centroid."""
    ps, pc, lv, uv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"], mesh["loop_uv"]
    n = pmask.shape[0]
    cen = np.array([uv[s:s + c].mean(0) for s, c in zip(ps, pc, strict=True)])
    fp = pmask[np.clip(((1 - cen[:, 1]) * n).astype(int), 0, n - 1), np.clip((cen[:, 0] * n).astype(int), 0, n - 1)] > 0.5
    face = np.repeat(np.arange(len(ps)), pc)
    num = np.bincount(lv, weights=fp[face].astype(np.float64), minlength=len(mesh["vertices"]))
    den = np.bincount(lv, minlength=len(mesh["vertices"]))
    return num / np.maximum(den, 1)


def palm_mask_of(run: Path) -> np.ndarray:
    from ops.island_lowpass import palm_mask
    return palm_mask(run)


if __name__ == "__main__":
    main()
