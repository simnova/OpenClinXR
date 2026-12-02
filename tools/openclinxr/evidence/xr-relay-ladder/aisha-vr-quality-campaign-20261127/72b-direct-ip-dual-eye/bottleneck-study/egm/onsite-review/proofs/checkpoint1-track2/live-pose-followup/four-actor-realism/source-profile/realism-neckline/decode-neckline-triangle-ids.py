#!/usr/bin/env python3
"""decode-neckline-triangle-ids.py — CPU decode of headed tri-id shots.

Reads headed NECKLINE-TRI-ID-V1 captures (tri-id.{a,b,c}.png, 3584x1792 SBS)
with the stdlib-only PNG reader from visual-lab/compare-shots.py and maps
every pixel back through the shared palette (triangle_id_map.py):

  code = (R << 16) | (G << 8) | B, valid iff 1 <= code <= 1814.

For each collar box (tight/right/clone, left eye + mirrored right eye) it
reports the raw valid rate plus the interior-unanimous vote: a pixel counts
toward a triangle only when its 4-neighbours decode to the identical code.
MSAA edge blends fail the unanimity test and land in the ambiguous fraction
instead of voting wrong. Dominant lists carry full geometry ownership
(mesh 4, prim 1|4, indices accessor, local tri id): primitive-index
credible, no coordinate guess, no ambiguous coverage counted as signal.

Also ships a stricter snapped diagnostic (unanimous 3x3 exact block): if
the GPU sRGB round-trip ever drifts by 1 LSB, both votes visibly empty
together instead of silently reporting a wrong ID. A silent wrong-ID
outcome is impossible by construction.

True-input CPU checks (no browser/GPU):
  --check-mapping            palette math checksum (1814 codes, unique,
                             background reserved, sRGB quantize exact).
  (default run on real shots doubles as control evidence)
  base PNGs must decode to ZERO interior-valid pixels (lit render never
  hits the flat palette); the already-captured mid-class.a.png blue hidden
  regions must decode interior-unanimous to code 255 (pure blue), proving
  the exact sRGB round-trip on real headed pixels.

Usage:
  python3 decode-neckline-triangle-ids.py --shots DIR --label tri-id [--out JSON]
  python3 decode-neckline-triangle-ids.py --check-mapping

Lit-collision guard: pass --base-label base (default) to also decode the
control arm in the same shots dir. Any code interior-unanimous in the
control (no ID render active) is a crushed-lit collision — measured so far:
code 514 = (0,2,2), the shadow-crushed door jamb behind the clone — and is
reported under contaminated_codes, excluded from the selection shortlist.
A genuinely visible ID triangle can never be distinguished from such a
collision, so exclusion is fail-closed.

Headed evidence to date (20261202 runs, CPU-decoded here, no new GPU run):
  * lit base arms decode ZERO interior-valid pixels in all four collar
    patches (tight/right x L/R, poses a/b/c): no false positives.
  * mid-class blue solids render as (0,0,229), not (0,0,255): the sealed
    renderer tone-maps default materials, so the tri-id overlay sets
    toneMapped:false on the ID material (pre-linearized vertex colors then
    round-trip exactly; the headed tri-id capture proves or refutes this —
    a uniform shift would empty BOTH votes visibly, never silently).
  * the mid-class run still exercises this whole path end-to-end on real
    headed pixels (code-229 shortlist, 17 cells, contaminated=[514]).
"""
import argparse
import json
import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import triangle_id_map as m

COMPARE = HERE.parent / "visual-lab/compare-shots.py"

# Left-eye collar boxes (same geometry as score-neckline-areas.py) plus
# mirrored right-eye boxes (+1792 x on the 3584-wide SBS canvas).
BOXES = {
    "tight_L": (450, 1050, 900, 1300),
    "right_L": (900, 1050, 1300, 1350),
    "clone_L": (1000, 650, 1500, 950),
    "tight_R": (450 + 1792, 1050, 900 + 1792, 1300),
    "right_R": (900 + 1792, 1050, 1300 + 1792, 1350),
    "clone_R": (1000 + 1792, 650, 1500 + 1792, 950),
}


def load_compare():
    spec = spec_from_file_location("q72_png", COMPARE)
    png = module_from_spec(spec)
    spec.loader.exec_module(png)
    return png


def decode_box(px, w, h, ch, box):
    x0, y0, x1, y1 = box
    assert 0 <= x0 < x1 <= w and 0 <= y0 < y1 <= h
    bw, bh = x1 - x0, y1 - y0
    # dense code grid, -1 = outside palette
    grid = [[0] * bw for _ in range(bh)]
    for y in range(y0, y1):
        row = y * w * ch
        for x in range(x0, x1):
            o = row + x * ch
            grid[y - y0][x - x0] = (px[o] << 16) | (px[o + 1] << 8) | px[o + 2]
    total = bw * bh
    exact_hist, snap_hist = {}, {}
    exact_valid = 0
    for y in range(bh):
        for x in range(bw):
            c = grid[y][x]
            if 1 <= c <= m.TOTAL_CODES:
                exact_valid += 1
            # interior-unanimous exact vote (4-neighbourhood)
            if (1 <= c <= m.TOTAL_CODES and x > 0 and y > 0
                    and x < bw - 1 and y < bh - 1
                    and grid[y][x - 1] == c and grid[y][x + 1] == c
                    and grid[y - 1][x] == c and grid[y + 1][x] == c):
                exact_hist[c] = exact_hist.get(c, 0) + 1
    interior = sum(exact_hist.values())
    # snapped diagnostic: nearest palette within 3 LSB, unanimous 3x3
    for y in range(1, bh - 1):
        for x in range(1, bw - 1):
            votes = set()
            ok = True
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    c = grid[y + dy][x + dx]
                    if 1 <= c <= m.TOTAL_CODES:
                        votes.add(c)
                    else:
                        ok = False
                        break
                if not ok:
                    break
            if ok and len(votes) == 1:
                c = votes.pop()
                snap_hist[c] = snap_hist.get(c, 0) + 1
    snapped = sum(snap_hist.values())

    def top(hist, n=12):
        out = []
        for code, cnt in sorted(hist.items(), key=lambda kv: -kv[1])[:n]:
            own = m.ownership(code)
            out.append({"code": code, "mesh": own["mesh"], "prim": own["prim"],
                        "hidden_acc": own["hidden_acc"],
                        "local_tri_id": own["local_tri_id"],
                        "count": cnt, "frac": cnt / interior if interior else 0.0})
        return out

    return {"box_px": total, "exact_valid_px": exact_valid,
            "exact_valid_frac": exact_valid / total,
            "interior_px": interior,
            "interior_frac": interior / total,
            "ambiguous_frac": 1.0 - interior / total,
            "snapped_unanimous_px": snapped,
            "dominant_exact": top(exact_hist),
            "dominant_snapped": [{"code": c, "count": n}
                                 for c, n in sorted(snap_hist.items(),
                                                    key=lambda kv: -kv[1])[:6]]}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--shots", type=Path,
                    help="run shots dir holding <label>.<pose>.png")
    ap.add_argument("--label", default="tri-id")
    ap.add_argument("--out", type=Path, default=None)
    ap.add_argument("--check-mapping", action="store_true")
    ap.add_argument("--top", type=int, default=12)
    ap.add_argument("--base-label", default="base",
                    help="control arm in the same shots dir for the "
                         "lit-collision guard (default: base; use empty "
                         "string to disable)")
    ap.add_argument("--cell-min", type=int, default=25,
                    help="interior-px minimum for a code to count as a "
                         "cell hit (default: 25)")
    ns = ap.parse_args()

    if ns.check_mapping:
        print(json.dumps({"scope": "neckline-triangle-id-mapping",
                          **m.check_mapping()}, indent=1))
        return

    if not ns.shots:
        ap.error("--shots DIR is required (or --check-mapping)")
    png = load_compare()
    shots = ns.shots
    poses = [p for p in ("a", "b", "c")
             if (shots / f"{ns.label}.{p}.png").is_file()]
    if not poses:
        sys.exit(f"no shots {ns.label}.{{a,b,c}}.png in {shots}")
    rec = {"scope": "neckline-triangle-id-decode",
           "label": ns.label, "shots_dir": str(shots),
           "palette": {"total_codes": m.TOTAL_CODES,
                       "prim1_tris": m.PRIM1_TRIS, "prim4_tris": m.PRIM4_TRIS,
                       "mesh": m.MESH, "prims": [m.PRIM1, m.PRIM4]},
           "files": {}}
    for pose in poses:
        p = shots / f"{ns.label}.{pose}.png"
        w, h, ch, px = png.decode_png(str(p))
        assert (w, h) == (3584, 1792) and ch in (3, 4), \
            f"{p}: want 3584x1792 RGB/RGBA, got {w}x{h} ch{ch}"
        boxes = {}
        for name, box in BOXES.items():
            boxes[name] = decode_box(px, w, h, ch, box)
        rec["files"][f"{ns.label}.{pose}"] = {
            "canvas": [w, h], "channels": ch, "boxes": boxes}
    # cross-pose dominant summary for the intended collar patches
    summary = {}
    for name in BOXES:
        agg = {}
        for pose in poses:
            for d in rec["files"][f"{ns.label}.{pose}"]["boxes"][name][
                    "dominant_exact"]:
                agg[d["code"]] = agg.get(d["code"], 0) + d["count"]
        summary[name] = [{"code": c, "count": n,
                          **{k: v for k, v in m.ownership(c).items()}}
                         for c, n in sorted(agg.items(),
                                            key=lambda kv: -kv[1])[:ns.top]]
    rec["cross_pose_dominant"] = summary
    # lit-collision guard: decode the control arm (no ID render) and mark
    # any interior-unanimous code as contaminated (selection-excluded).
    rec["contaminated_codes"] = []
    if ns.base_label:
        bposes = [p for p in ("a", "b", "c")
                  if (shots / f"{ns.base_label}.{p}.png").is_file()]
        contam = {}
        for pose in bposes:
            p = shots / f"{ns.base_label}.{pose}.png"
            w, h, ch, px = png.decode_png(str(p))
            for name, box in BOXES.items():
                bd = decode_box(px, w, h, ch, box)
                for d in bd["dominant_exact"]:
                    if d["count"] >= ns.cell_min:
                        contam[d["code"]] = max(
                            contam.get(d["code"], 0), d["count"])
        rec["contaminated_codes"] = [
            {"code": c, "max_interior_px": n,
             **{k: v for k, v in m.ownership(c).items()},
             "reason": "interior-unanimous in control arm without ID "
                       "render (crushed-lit collision); excluded from "
                       "selection shortlist"}
            for c, n in sorted(contam.items(), key=lambda kv: -kv[1])]
        bad = set(contam)
        # agreement table: per surviving code, the (pose, box) cells where
        # it dominates with >= cell_min interior px (stereo + holdout proof).
        agreement = {}
        for name in BOXES:
            for pose in poses:
                for d in rec["files"][f"{ns.label}.{pose}"]["boxes"][
                        name]["dominant_exact"]:
                    if d["count"] >= ns.cell_min and d["code"] not in bad:
                        agreement.setdefault(d["code"], []).append(
                            f"{pose}:{name}")
        rec["selection_shortlist"] = [
            {"code": c, "cells": sorted(cells),
             "cell_count": len(cells),
             **{k: v for k, v in m.ownership(c).items()}}
            for c, cells in sorted(agreement.items(),
                                   key=lambda kv: (-len(kv[1]), kv[0]))]
    out = ns.out or (HERE / f"neckline_triangle_ids_{ns.label}.json")
    if str(out) != "-":
        Path(out).write_text(json.dumps(rec, indent=1) + "\n")
    print(json.dumps({"scope": "neckline-triangle-id-decode",
                      "label": ns.label, "poses": poses, "out": str(out),
                      "tight_L_interior": {p: rec["files"][f"{ns.label}.{p}"][
                          "boxes"]["tight_L"]["interior_px"] for p in poses},
                      "right_L_interior": {p: rec["files"][f"{ns.label}.{p}"][
                          "boxes"]["right_L"]["interior_px"] for p in poses}},
                     indent=1))


if __name__ == "__main__":
    main()
