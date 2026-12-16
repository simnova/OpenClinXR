"""Diffuse an MPFB body's skin weights across the knee, hip, elbow and armpit creases so a posed body does not pass
through itself.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/body_crease_weights.py --glb IN --out OUT \
      [--rounds REGION=N ...] [--provenance SIDE.json --output-provenance OUT.json]

MPFB's weights fall from one bone to the next within a few edge rings. Under linear blend skinning the inner side of
a bent joint then collapses: on the cast's captured poses (2026-12-16) the torso sat 5-21 mm inside the lowered upper
arm, the calf 11 mm inside the thigh at the 94 deg seated knee, and the lower belly 8-22 mm inside the seated thigh
(posed-body-self-intersection.test.ts). Each crease region is the set of body vertices with more than REGION_MIN of
their weight on the region's joints; inside it every vertex's full weight row is replaced by the mean of its welded
neighbours, ROUNDS times, so the hand-over between the two bones spreads over the region instead of a few rings.
Rounds are the defaults: knee 30, elbow 30, hip 200, armpit 200. --rounds REGION=N overrides one region for one
body; N=0 leaves that region as MPFB weighted it. Each body re-ships only the regions its own captured poses need,
because a diffused region also moves its garments (follow below) and limbs: hip=200 pulled the anxious parent's tight
jeans into a flap at the seated hip, and armpit or elbow diffusion pulls the middle of the upper arm off the arm
(cast-clothes-follow-the-body.test.ts holds it above 0.9; OB Aisha at armpit 200: 0.87).
  family partner   knee 30, hip 200, armpit 60, elbow 0 (mid upper arm 0.93)
  OB Aisha         armpit 80 only (mid upper arm 0.91)
  street man       knee 30, hip 160 (seated flank into thigh: 6.4 mm at 200, 4.0 at 160; 300: 15.7, 400: 13.9)
  anxious parent   knee 30, hip 40, elbow 10 (seated: hip 80 left 2.0 mm, 120 left 16.8 mm; elbow 20: mid arm 0.88)
The physician, the ED nurse and the peds nurse stay on MPFB weights. The idle hang's 8 deg abduction
(clinical-idle-posture-maps.ts) closes the rest of the armpit crease.
"""
import argparse
import json
import re
from pathlib import Path

import numpy as np

import garment_finish
from garment_finish import write_sidecar
from garment_refit import Surface, near, write_weights
from glb_index_io import read_glb, write_glb

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/body_crease_weights.py"
REGION_MIN = 0.02
# Body weight change (largest per bone) at which a garment vertex takes the body's weights outright.
FOLLOW_FULL = 0.02
SLIVER = 0.06
# Garment meshes that do not follow the body's crease weights (they do not cover a crease).
SKIP = ("hair", "eye", "teeth", "tongue", "brow", "lash", "_body", "declared")
REGIONS = (("knee", r"(upperleg02|lowerleg01)", 30), ("elbow", r"(upperarm02|lowerarm01)", 30),
           ("hip", r"(upperleg01|pelvis)", 200), ("armpit", r"(upperarm01|shoulder01)", 200))


def crease(doc, blob, rounds_by_region=None):
    body = next(m for m in doc["meshes"] if m.get("name", "").endswith("_body"))
    node = next(n for n in doc["nodes"] if "mesh" in n and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]
    names = [doc["nodes"][j].get("name", "").replace(".", "") for j in joints]
    s = Surface(doc, blob, body["primitives"], len(joints))
    w = s.w[s.one].copy()
    report = {}
    for name, pattern, rounds in REGIONS:
        rounds = (rounds_by_region or {}).get(name, rounds)
        cols = [i for i, n in enumerate(names) if re.match(pattern, n)]
        mask = w[:, cols].sum(1) > REGION_MIN
        before = w.copy()
        for _ in range(rounds):
            m = s.mean(w)
            w[mask] = m[mask]
        w /= w.sum(1, keepdims=True)
        report[name] = {"vertices": int(mask.sum()), "rounds": rounds, "largestWeightChange": round(float(np.abs(w - before).max()), 3)}
    out = bytearray(blob)
    full = w[s.id]
    for p, i, j in zip(body["primitives"], s.cut, s.cut[1:]):
        write_weights(doc, out, p, full[i:j])
    report["garments"] = follow(doc, blob, out, node["skin"], s, s.w[s.one], w)
    return doc, bytes(out), report


def follow(doc, blob, out, skin, s, before, after):
    """Give every garment on the body's skin the body's weight change at its nearest body surface point.

    Each garment vertex reads the body's weights at its closest point on the rest body. Where they changed by FOLLOW_FULL
    or more it takes them; where they barely changed it keeps its own plus the change. With the body alone re-weighted,
    cast_bind_check (c) measured shoulder clearance moving 10-12 mm (p95) and the parent's knee 20 mm when posed.
    """
    tri = s.id[s.tri]
    tri = tri[(tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2])]
    rest = s.p[s.one]
    # the body as stored: four influences per vertex (write_weights)
    top = np.argsort(-after, axis=1)[:, :4]
    four = np.zeros_like(after)
    np.put_along_axis(four, top, np.take_along_axis(after, top, 1), 1)
    after = four / four.sum(1, keepdims=True)
    change = after - before
    moved = {}
    for n in doc["nodes"]:
        if "mesh" not in n or n.get("skin") != skin:
            continue
        mesh = doc["meshes"][n["mesh"]]
        if any(k in mesh.get("name", "").lower() for k in SKIP):
            continue
        g = Surface(doc, blob, mesh["primitives"], before.shape[1])
        _hit, _n, _d, t, bary = near(g.p, rest[tri])
        delta = np.einsum("ij,ijk->ik", bary, change[tri[t]])
        body = np.einsum("ij,ijk->ik", bary, after[tri[t]])
        # Where the body's weights moved, the garment takes them outright (its own weights then name bones the body
        # no longer carries there, cast_bind_check (d)); elsewhere it keeps its own plus the small change.
        take = np.clip(np.abs(delta).max(1, keepdims=True) / FOLLOW_FULL, 0, 1)
        w = (1 - take) * np.clip(g.w + delta, 0, None) + take * body
        w /= np.maximum(w.sum(1, keepdims=True), 1e-12)
        # a blended vertex drops slivers of a bone it is leaving
        w[(take[:, 0] > 0)[:, None] & (w < SLIVER)] = 0
        w /= np.maximum(w.sum(1, keepdims=True), 1e-12)
        for p, i, j in zip(mesh["primitives"], g.cut, g.cut[1:]):
            write_weights(doc, out, p, w[i:j])
        moved[mesh["name"]] = round(float(np.abs(w - g.w).max()), 3)
    return moved


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--rounds", action="append", default=[], metavar="REGION=N")
    ap.add_argument("--provenance", type=Path)
    ap.add_argument("--output-provenance", type=Path)
    a = ap.parse_args()
    names = {name for name, _p, _r in REGIONS}
    overrides = {k: int(v) for k, v in (x.split("=", 1) for x in a.rounds)}
    if set(overrides) - names:
        ap.error(f"unknown region(s) {sorted(set(overrides) - names)}; regions: {sorted(names)}")
    pre = a.glb.read_bytes()
    doc, blob = read_glb(str(a.glb))
    doc, out, report = crease(doc, blob, overrides)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(a.out), doc, out)
    if a.provenance:
        garment_finish.TOOL = TOOL
        args = [x for r in a.rounds for x in ("--rounds", r)]
        write_sidecar(a.provenance, a.output_provenance or a.provenance, pre, a.out.read_bytes(), args, report,
                      why=f"body crease weights diffused: {json.dumps(report)}")
    print(a.glb.name, report)


if __name__ == "__main__":
    main()
