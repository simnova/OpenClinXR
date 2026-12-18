#!/usr/bin/env python3
"""A22 shoulder-band regression control (recorded baseline, not a gate).

Fixed rectangles over the lower-hair / shoulder band of the OB Aisha clinic
captures (r20, SHIPPED vs NEW), established BEFORE the next bob edit so the
A20 inward-fold / sharp-tip regression (NEW vs SHIPPED) is measurable.
Rectangles were fixed on the NEW rear34/profile_p frames (1280x1000):
  rear34:    x 430..880, y 620..780  (lower hair over the gown shoulder)
  profile_p: x 520..820, y 620..820  (trailing tips against the shoulder)
Metrics per rectangle: mean luminance, p10/p50, and the fraction of pixels
darker than 40 (fold shadow mass). A future bob candidate must report the
same rectangles; a NEW-vs-control mean shift beyond the recorded SHIPPED->
NEW delta is a flag for manual sheet review, not an automatic gate.

Usage: shoulder_band.py --r20 DIR --out OUT.json
"""
import argparse, json
from pathlib import Path
import numpy as np
from PIL import Image

RECTS = {"rear34": (430, 880, 620, 780), "profile_p": (520, 820, 620, 820)}


def band_stats(path, rect):
    x0, x1, y0, y1 = rect
    rgb = np.asarray(Image.open(path).convert("RGB")).astype(np.float64)[y0:y1, x0:x1]
    lum = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
    return {"rect": rect, "meanLum": float(lum.mean()),
            "lumP10": float(np.percentile(lum, 10)), "lumP50": float(np.percentile(lum, 50)),
            "darkFracLt40": float((lum < 40).mean())}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--r20", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = {}
    for label in ("SHIPPED", "BASE", "NEW"):
        d = Path(args.r20) / f"cap-{label}-obaisha-clinic"
        if not d.exists():
            continue
        out[label] = {}
        for view, rect in RECTS.items():
            p = d / f"d0.75-{view}-strand.png"
            if p.exists():
                out[label][view] = band_stats(p, rect)
    if "SHIPPED" in out and "NEW" in out:
        out["NEWminusSHIPPED"] = {}
        for view in RECTS:
            if view in out["SHIPPED"] and view in out["NEW"]:
                out["NEWminusSHIPPED"][view] = {
                    k: out["NEW"][view][k] - out["SHIPPED"][view][k]
                    for k in ("meanLum", "lumP10", "lumP50", "darkFracLt40")}
    json.dump(out, open(args.out, "w"), indent=1)
    print(json.dumps(out, indent=1))
    print(f"WROTE {args.out}")


if __name__ == "__main__":
    main()
