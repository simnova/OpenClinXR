#!/usr/bin/env python3
"""A28 sheets: native 1:1 crops only (no panel resizing), labelled rows/cols.
Usage: a28-make-sheets.py EVIDENCE_DIR(r28) A27_DIR"""
import pathlib, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

E = pathlib.Path(sys.argv[1]); A = pathlib.Path(sys.argv[2])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
try:
    FONT = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 26)
    FONTS = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 20)
except Exception:
    FONT = ImageFont.load_default(); FONTS = FONT

def img(p):
    p = pathlib.Path(p); assert p.exists(), p
    return np.asarray(Image.open(p).convert("RGB"))

def sheet(name, rows):
    """rows: list of (rowlabel, list of (collabel, np array)). All panels in a row same size; rows stacked native."""
    W = max(sum(p.shape[1] for _, p in row[1]) + 30 * (len(row[1]) + 1) for row in rows)
    H = sum(max(p.shape[0] for _, p in row[1]) + 90 for row in rows) + 30
    canvas = Image.new("RGB", (W, H), (18, 18, 18))
    d = ImageDraw.Draw(canvas)
    y = 15
    for rowlabel, panels in rows:
        d.text((30, y), rowlabel, fill=(255, 255, 120), font=FONT)
        y += 40
        x = 30
        for lab, p in panels:
            d.text((x, y), lab, fill=(255, 255, 255), font=FONTS)
            canvas.paste(Image.fromarray(p), (x, y + 30))
            x += p.shape[1] + 30
        y += max(p.shape[0] for _, p in panels) + 30 + 60
    path = OUT / name
    canvas.save(path)
    print("SHEET:", path)
    return path

def crop(a, box):
    x0, x1, y0, y1 = box
    return a[y0:y1, x0:x1]

# 1 nurse encounter
np_ = lambda p: img(p)
sheet("sheet-1-nurse-encounter.png", [
    ("NURSE profile_p (1280x1000 native)", [
        ("legacy", np_(A / "clinic-nurse-legacy/d0.75-profile_p-strand.png")),
        ("A27 boosted occupancy", np_(E / "clinic-nurse-boosted/d0.75-profile_p-strand.png")),
        ("A28 resolved 4x", np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png")),
        ("A28 resolved test-melanin", np_(E / "clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png")),
    ]),
    ("NURSE rear34 unobstructed", [
        ("A27 advanced rear", np_(A / "clinic-nurse-advanced-rear/d0.75-rear34-strand.png")),
        ("A28 resolved rear34", np_(E / "clinic-nurse-resolved-rear/d0.75-rear34-strand.png")),
    ]),
])
# 2 robert encounter
sheet("sheet-2-robert-encounter.png", [
    ("ROBERT rear34", [
        ("legacy", np_(A / "clinic-robert-legacy/d0.75-rear34-strand.png")),
        ("A27 boosted", np_(E / "clinic-robert-boosted/d0.75-rear34-strand.png")),
        ("A28 resolved 4x", np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png")),
        ("A28 resolved test-melanin", np_(E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png")),
    ]),
    ("ROBERT crown", [
        ("legacy crown", np_(A / "clinic-robert-legacy/d0.75-crown-strand.png")),
        ("A28 resolved crown", np_(E / "clinic-robert-resolved/d0.75-crown-strand.png")),
    ]),
])
# 3/4 registered comparisons (common-display AgX PNGs from measure work dir)
def registered(slug, view, box, fullbox_label):
    cols = []
    for lab, tag in (("runtime clinic replay", f"{slug}-app"), ("canonical harness", f"{slug}-harness"), ("cached Cycles", f"{slug}-cycles")):
        cols.append((lab, np_(E / "work" / f"{tag}.png")))
    rows = [(f"{slug.upper()} {view} FULL (common AgX, native 1280x1000)", cols)]
    rows.append((f"{slug.upper()} DETAIL crop {box} native 1:1 (same rect all cols)",
                 [(lab, crop(p, box)) for lab, p in cols]))
    return rows

sheet("sheet-3-nurse-registered.png", registered("nurse", "profile_p", (480, 950, 180, 980), ""))
sheet("sheet-4-robert-registered.png", registered("robert", "rear34", (430, 900, 300, 760), ""))
# 5 sampling diagnosis
nbox = (480, 950, 520, 980)
sheet("sheet-5-sampling-diagnosis.png", [
    (f"NURSE hanging detail native crop {nbox}", [
        ("A27 boosted", crop(np_(E / "clinic-nurse-boosted/d0.75-profile_p-strand.png"), nbox)),
        ("true-width 1x", crop(np_(E / "clinic-nurse-truewidth/d0.75-profile_p-strand.png"), nbox)),
        ("resolved 4x", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), nbox)),
        ("resolved ambient-only", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-ambientonly.png"), nbox)),
        ("resolved direct-only", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-directonly.png"), nbox)),
    ]),
    ("ROBERT lower detail native crop (560:740,550:700)+", [
        ("A27 boosted", crop(np_(E / "clinic-robert-boosted/d0.75-rear34-strand.png"), (460, 900, 420, 780))),
        ("true-width 1x", crop(np_(E / "clinic-robert-truewidth/d0.75-rear34-strand.png"), (460, 900, 420, 780))),
        ("resolved 4x", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), (460, 900, 420, 780))),
        ("resolved test-melanin", crop(np_(E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png"), (460, 900, 420, 780))),
    ]),
])
# 6 coverage + motion
def cov_png(slug):
    cov = np.load(A / f"cycles-clinic-{slug}-a27/masks/{'profile_p' if slug=='nurse' else 'rear34'}-cov.npy")
    return (np.clip(cov, 0, 1)[:, :, None] * 255).astype(np.uint8).repeat(3, axis=2)
def halfbin_gray(cap):
    import json, glob
    f = sorted(glob.glob(str(pathlib.Path(cap) / "linear-*.halfbin")))[0]
    m = json.load(open(f.replace(".halfbin", ".json")))
    a = np.fromfile(f, dtype="<f2").reshape(m["height"], m["width"], 4).astype(np.float64)[:, :, 0]
    return (np.clip(a, 0, 1)[:, :, None] * 255).astype(np.uint8).repeat(3, axis=2), np.clip(a, 0, 1)
napp, nappcov = halfbin_gray(E / "cap-appmask-env1024-nurse-a28-clinicreplay-profile_p")
nhar, nharcov = halfbin_gray(A / "cap-advanced-mask-nurse-a27-profile_p")
ncov = cov_png("nurse")
ndiff = (np.abs(nappcov - np.load(A / "cycles-clinic-nurse-a27/masks/profile_p-cov.npy").astype(float)) * 255).astype(np.uint8)
ndiff = ndiff[:, :, None].repeat(3, axis=2)
mbox = (460, 900, 420, 780)
sheet("sheet-6-coverage-motion.png", [
    ("NURSE coverage masks (linear, native)", [
        ("app replay mask", napp), ("harness mask", nhar), ("Cycles cov", ncov), ("|app-Cycles| x255", ndiff),
    ]),
    ("ROBERT resolved neutral vs flex -12deg (native crop)", [
        ("neutral rear34", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), mbox)),
        ("flex rear34", crop(np_(E / "clinic-robert-resolved-flex/d0.75-rear34-strand.png"), mbox)),
        ("neutral crown-motion f0", crop(np_(E / "clinic-robert-resolved/motion-00.png"), mbox)),
        ("motion f3", crop(np_(E / "clinic-robert-resolved/motion-03.png"), mbox)),
    ]),
    ("NURSE resolved neutral vs flex -12deg profile (native crop)", [
        ("neutral profile", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
        ("flex profile", crop(np_(E / "clinic-nurse-resolved-flex/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
    ]),
])
