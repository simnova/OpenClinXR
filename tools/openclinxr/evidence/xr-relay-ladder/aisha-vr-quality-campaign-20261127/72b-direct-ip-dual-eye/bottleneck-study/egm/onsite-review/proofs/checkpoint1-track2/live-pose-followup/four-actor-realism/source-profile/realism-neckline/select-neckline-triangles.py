#!/usr/bin/env python3
"""select-neckline-triangles.py — per-pixel AND selection of causal hidden triangles.

Reads the frozen headed captures read-only and intersects, per pixel, at the
fixed poses/eyes:

  purple(base.a|b|c) AND blue(mid-class.a|b|c) AND exact-code(tri-id.a|b|c)

inside the six fixed collar boxes (tight/right/clone x L/R eyes, same
geometry as score-neckline-areas.py / decode-neckline-triangle-ids.py):

  * purple  = the fixed ROI gate predicate from score-neckline-areas.py
              (95<r<185, 55<g<130, 85<b<165, r-g>15, r-b<55) on the stock
              lit base arm — the visible artifact itself;
  * blue    = exact (0,0,229) on the mid-class arm — the tone-mapped hidden
              solid (measured: blue regions render exactly (0,0,229), never
              spread; MSAA edges excluded by exact match);
  * code    = tri-id pixel decoding to 1..1814 (triangle_id_map.py palette)
              with the interior-unanimous 4-neighbour guard from
              decode-neckline-triangle-ids.py (MSAA edge blends never vote).

A code is selected iff it carries >= 50 interior-unanimous AND pixels across
>= 3 distinct (pose, box) cells. The tail below that line (max single-cell
support <= 23 px, i.e. single-MSAA-block scale) is reported as excluded.
Code 514 (measured crushed-lit door-jamb collision from the true-input
control) is fail-closed excluded and asserted to carry zero AND pixels.

Custody (fail-closed): every consumed shot JSON must agree on one viewsSha256,
per-pose body/speech/yaw/frame must match across arms, canvas must be
3584x1792 with actualSamples 4, and base/mid/tri arms must pin the stock actor
sha. Any drift exits non-zero naming the needed artifact (no selection file
is written).

Usage:
  python3 select-neckline-triangles.py \\
      --base-run runs/neckline-20261202T072106Z-9940 \\
      --tri-run runs/neckline-20261202T074931Z-42066 \\
      --out neckline_triangle_ids_selected_AND.json

Writes the builder-ready {"selected_codes": [...]} doc plus custody rationale.
CPU-only. Never mutates inputs.
"""

import argparse
import json
import sys
from collections import Counter, defaultdict
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import triangle_id_map as m

COMPARE = HERE.parent / "visual-lab/compare-shots.py"

BOXES = {
    "tight_L": (450, 1050, 900, 1300),
    "right_L": (900, 1050, 1300, 1350),
    "clone_L": (1000, 650, 1500, 950),
    "tight_R": (450 + 1792, 1050, 900 + 1792, 1300),
    "right_R": (900 + 1792, 1050, 1300 + 1792, 1350),
    "clone_R": (1000 + 1792, 650, 1500 + 1792, 950),
}

POSES = ("a", "b", "c")

# Measured crushed-lit collision: interior-unanimous in the no-ID control arm
# (true-input control in run-neckline-ab.sh preflight). Fail-closed excluded.
CONTAMINATED = (514,)

# Selection line: >= 50 interior-unanimous AND px across >= 3 cells.
AND_MIN_TOTAL = 50
AND_MIN_CELLS = 3


def is_purple(r, g, b):
    """Fixed ROI gate predicate, verbatim from score-neckline-areas.py."""
    return (95 < r < 185 and 55 < g < 130 and 85 < b < 165
            and r - g > 15 and r - b < 55)


def is_blue(r, g, b):
    """Tone-mapped hidden solid: measured exact (0,0,229), never spread."""
    return r == 0 and g == 0 and b == 229


def load_png_mod():
    spec = spec_from_file_location("q72_png", COMPARE)
    png = module_from_spec(spec)
    spec.loader.exec_module(png)
    return png


def fail(msg):
    sys.exit(f"select-neckline-triangles: FAIL-CLOSED {msg}")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--base-run", type=Path, required=True,
                    help="run dir holding base.{a,b,c}.png + mid-class.{a,b,c}.png + shots/*.json")
    ap.add_argument("--tri-run", type=Path, required=True,
                    help="run dir holding tri-id.{a,b,c}.png + shots/*.json")
    ap.add_argument("--out", type=Path, required=True)
    ns = ap.parse_args()

    png = load_png_mod()

    # ---- custody: same actual views/time/frame before any mask intersection.
    meta = {}
    for pose in POSES:
        docs = {}
        for arm, rundir in (("base", ns.base_run), ("mid-class", ns.base_run),
                            ("tri-id", ns.tri_run)):
            p = rundir / "shots" / f"{arm}.{pose}.json"
            if not p.is_file():
                fail(f"missing shot metadata {p} — need the exact "
                     f"comparable per-pixel source before intersection")
            docs[arm] = json.loads(p.read_text())
        views = {a: d["params"]["viewsSha256"] for a, d in docs.items()}
        if len(set(views.values())) != 1:
            fail(f"views drift at pose {pose}: {views}")
        keys = ("bodyTime", "speechTime", "yawDeg", "frame")
        params = {a: [docs[a]["params"][k] for k in keys] for a in docs}
        if len({tuple(v) for v in params.values()}) != 1:
            fail(f"pose/time/frame drift at pose {pose}: {params}")
        for a, d in docs.items():
            if d["meta"]["canvas"] != [3584, 1792]:
                fail(f"canvas drift {a}.{pose}: {d['meta']['canvas']}")
            if d["meta"]["actualSamples"] != 4:
                fail(f"MSAA bind drift {a}.{pose}: {d['meta'].get('actualSamples')}")
            if d["meta"].get("detailProfile") != "high":
                fail(f"detail drift {a}.{pose}")
            if d["meta"].get("actorSha256") != m.STOCK_ACTOR_SHA256:
                fail(f"actor drift {a}.{pose}: {d['meta'].get('actorSha256')}")
        meta[pose] = {"viewsSha256": views["base"], "params": params["base"]}
    if len({meta[p]["viewsSha256"] for p in POSES}) != 1:
        fail(f"views drift across poses: "
             f"{[(p, meta[p]['viewsSha256']) for p in POSES]}")

    # ---- per-pixel AND at fixed a/b/c, both eyes + c clone.
    cache = {}

    def load(run, arm, pose):
        key = (str(run), arm, pose)
        if key not in cache:
            cache[key] = png.decode_png(str(run / "shots" / f"{arm}.{pose}.png"))
        return cache[key]

    and_total = Counter()
    and_cells = defaultdict(set)
    and_per_cell = defaultdict(Counter)
    blue_px = purple_px = 0
    for pose in POSES:
        bw, bh, bch, bpx = load(ns.base_run, "base", pose)
        mw, mh, mch, mpx = load(ns.base_run, "mid-class", pose)
        tw, th, tch, tpx = load(ns.tri_run, "tri-id", pose)
        assert (bw, bh) == (mw, mh) == (tw, th) == (3584, 1792)
        assert bch in (3, 4) and mch in (3, 4) and tch in (3, 4)
        for name, (x0, y0, x1, y1) in BOXES.items():
            for y in range(y0, y1):
                for x in range(x0, x1):
                    bo = (y * bw + x) * bch
                    if not is_purple(bpx[bo], bpx[bo + 1], bpx[bo + 2]):
                        continue
                    purple_px += 1
                    mo = (y * mw + x) * mch
                    if not is_blue(mpx[mo], mpx[mo + 1], mpx[mo + 2]):
                        continue
                    blue_px += 1
                    to = (y * tw + x) * tch
                    code = ((tpx[to] << 16) | (tpx[to + 1] << 8) | tpx[to + 2])
                    if not 1 <= code <= m.TOTAL_CODES:
                        continue
                    if x <= x0 or y <= y0 or x >= x1 - 1 or y >= y1 - 1:
                        continue
                    unanimous = True
                    for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        oo = ((y + dy) * tw + (x + dx)) * tch
                        if (((tpx[oo] << 16) | (tpx[oo + 1] << 8)
                                | tpx[oo + 2]) != code):
                            unanimous = False
                            break
                    if not unanimous:
                        continue
                    and_total[code] += 1
                    and_cells[code].add(f"{pose}:{name}")
                    and_per_cell[code][f"{pose}:{name}"] += 1

    for bad in CONTAMINATED:
        if and_total.get(bad, 0):
            fail(f"contaminated code {bad} carries {and_total[bad]} AND px — "
                 f"lit-collision guard tripped, refusing selection")
        m.ownership(bad)  # palette membership sanity

    selected = sorted(
        c for c in and_total
        if and_total[c] >= AND_MIN_TOTAL and len(and_cells[c]) >= AND_MIN_CELLS
        and c not in CONTAMINATED)
    if not selected:
        fail("empty selection (no code clears the AND line) — refusing to "
             "emit a file; needed artifact: comparable per-pixel source with "
             "purple+blue+code agreement")
    for c in selected:
        m.ownership(c)

    excluded = sorted(set(and_total) - set(selected) - set(CONTAMINATED))
    per_code = {}
    for c in sorted(and_total):
        own = m.ownership(c)
        cells = dict(sorted(and_per_cell[c].items()))
        eyes = sorted({cell.split(":")[1].split("_")[1] for cell in cells})
        poses = sorted({cell.split(":")[0] for cell in cells})
        per_code[str(c)] = {
            "and_px": and_total[c], "cell_count": len(cells),
            "cells": cells, "eyes": eyes, "poses": poses,
            "selected": c in selected,
            **{k: v for k, v in own.items()},
        }

    doc = {
        "scope": "neckline-triangle-AND-selection",
        "selected_codes": selected,
        "derive_handler": "select-neckline-triangles.py per-pixel AND "
                         "(purple base + blue mid-class + exact tri-id, "
                         "interior-unanimous; palette/ownership via "
                         "triangle_id_map.py; no coordinate bounds, no "
                         "decode-shortlist reuse)",
        "rule": {"and_min_total_px": AND_MIN_TOTAL,
                 "and_min_cells": AND_MIN_CELLS,
                 "contaminated_excluded": list(CONTAMINATED)},
        "custody": {
            "base_run": str(ns.base_run),
            "tri_run": str(ns.tri_run),
            "viewsSha256": meta["a"]["viewsSha256"],
            "poses": {p: meta[p]["params"] for p in POSES},
            "canvas": [3584, 1792], "actualSamples": 4,
            "actor_sha256": m.STOCK_ACTOR_SHA256,
            "purple_px_in_boxes": purple_px,
            "purple_and_blue_px_in_boxes": blue_px,
            "and_px_total": sum(and_total.values()),
            "codes_with_and_support": len(and_total),
        },
        "per_code": per_code,
        "excluded_tail": {
            str(c): {"and_px": and_total[c],
                     "cell_count": len(and_cells[c]),
                     "reason": "below AND line (<50 total px or <3 cells; "
                               "single-block-scale, not causal-grade)"}
            for c in excluded},
        "stock_actor_sha256": m.STOCK_ACTOR_SHA256,
    }
    ns.out.write_text(json.dumps(doc, indent=1) + "\n")
    print(json.dumps({
        "scope": "neckline-triangle-AND-selection",
        "out": str(ns.out),
        "selected_codes": selected,
        "n_selected": len(selected),
        "and_px_covered": sum(and_total[c] for c in selected),
        "and_px_total": sum(and_total.values()),
        "views": meta["a"]["viewsSha256"][:12],
    }, indent=1))


if __name__ == "__main__":
    main()
