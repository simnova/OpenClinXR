#!/usr/bin/env python3
"""A29 sheets: native 1:1 crops only (no panel resizing), labelled rows/cols.
Usage: a29-make-sheets.py EVIDENCE_DIR(r29) A27_DIR A28_DIR"""
import json, pathlib, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

E = pathlib.Path(sys.argv[1]); A = pathlib.Path(sys.argv[2]); A28 = pathlib.Path(sys.argv[3])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
try:
    FONT = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 26)
    FONTS = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 20)
except Exception:
    FONT = ImageFont.load_default(); FONTS = FONT

MEASURE = {}
mj = E / "measure-a29.json"
if mj.exists():
    MEASURE = json.loads(mj.read_text())

def flex_label(slug):
    m = MEASURE.get("motion", {}).get(f"{slug}Flex", {})
    ang = m.get("flexAngleDegDrawTime"); rel = m.get("headRelAngleNeutralVsFlexDeg")
    parts = []
    if ang is not None: parts.append(f"draw-time {ang}deg")
    if rel is not None: parts.append(f"neutral-vs-flex {rel:.1f}deg")
    return (" flex " + ", ".join(parts)) if parts else ""

def img(p):
    p = pathlib.Path(p); assert p.exists(), p
    return np.asarray(Image.open(p).convert("RGB"))

def sheet(name, rows):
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

np_ = img
# 1 nurse encounter
sheet("sheet-1-nurse-encounter.png", [
    ("NURSE profile_p (1280x1000 native)", [
        ("legacy", np_(A / "clinic-nurse-legacy/d0.75-profile_p-strand.png")),
        ("A28 resolved 4x (regressed)", np_(A28 / "clinic-nurse-resolved/d0.75-profile_p-strand.png")),
        ("A29 resolved 4x corrected", np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png")),
        ("A29 exact test-melanin", np_(E / "clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png")),
    ]),
    ("NURSE rear34 unobstructed (a27 camera)", [
        ("legacy rear", np_(A / "clinic-nurse-legacy-rear/d0.75-rear34-strand.png")),
        ("A28 resolved rear34", np_(A28 / "clinic-nurse-resolved-rear/d0.75-rear34-strand.png")),
        ("A29 resolved rear34", np_(E / "clinic-nurse-resolved-rear/d0.75-rear34-strand.png")),
        ("A29 test-melanin rear34", np_(E / "clinic-nurse-resolved-pigment/d0.75-rear34-strand.png")),
    ]),
])
# 2 robert encounter
sheet("sheet-2-robert-encounter.png", [
    ("ROBERT rear34 (complete ear + nape)", [
        ("legacy", np_(A / "clinic-robert-legacy/d0.75-rear34-strand.png")),
        ("A28 resolved 4x (regressed)", np_(A28 / "clinic-robert-resolved/d0.75-rear34-strand.png")),
        ("A29 resolved 4x corrected", np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png")),
        ("A29 exact test-melanin", np_(E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png")),
    ]),
    ("ROBERT crown", [
        ("legacy crown", np_(A / "clinic-robert-legacy/d0.75-crown-strand.png")),
        ("A28 resolved crown", np_(A28 / "clinic-robert-resolved/d0.75-crown-strand.png")),
        ("A29 resolved crown", np_(E / "clinic-robert-resolved/d0.75-crown-strand.png")),
        ("A29 test-melanin crown", np_(E / "clinic-robert-resolved-pigment/d0.75-crown-strand.png")),
    ]),
])
# 3 scalp regression (face/ear crops, same rect every column)
def scalp_row(slug, view, box):
    stem = f"d0.75-{view}-strand.png"
    return (f"{slug.upper()} {view} scalp regression crop {box} native 1:1", [
        ("A28 resolved (regressed)", crop(np_(A28 / f"clinic-{slug}-resolved/{stem}"), box)),
        ("A29 scalp-hidden control", crop(np_(E / f"clinic-{slug}-scalphidden/{stem}"), box)),
        ("A29 scalp-only", crop(np_(E / f"clinic-{slug}-scalponly/{stem}"), box)),
        ("A29 corrected", crop(np_(E / f"clinic-{slug}-resolved/{stem}"), box)),
        ("|corrected-hidden| lum x8", crop(np_(E / "work" / f"{slug}-skinabsdiff-x8.png"), box)),
    ])
sheet("sheet-3-scalp-regression.png", [
    scalp_row("nurse", "profile_p", (340, 680, 400, 700)),
    scalp_row("robert", "rear34", (420, 640, 500, 780)),
])
# 4 registered realism (common AgX display PNGs from measure work dir)
def registered_rows(slug, view, box):
    cols = []
    for lab, tag in (("A28 runtime replay", f"{slug}-appA28"), ("A29 runtime replay", f"{slug}-app"),
                     ("shared canonical harness", f"{slug}-harness"), ("cached Cycles", f"{slug}-cycles")):
        cols.append((lab, np_(E / "work" / f"{tag}.png")))
    return [
        (f"{slug.upper()} {view} FULL (common AgX, native 1280x1000, same frozen geometry)", cols),
        (f"{slug.upper()} DETAIL crop {box} native 1:1 (same rect all cols)",
         [(lab, crop(p, box)) for lab, p in cols]),
    ]
sheet("sheet-4-registered-realism.png",
      registered_rows("nurse", "profile_p", (480, 950, 180, 980)) +
      registered_rows("robert", "rear34", (430, 900, 300, 760)))
# 5 visibility diagnosis
nbox = (480, 950, 520, 980)
rbox = (460, 900, 420, 780)
sheet("sheet-5-visibility-diagnosis.png", [
    (f"NURSE hanging/skull-exit crop {nbox} native 1:1", [
        ("A28 full (before)", crop(np_(A28 / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), nbox)),
        ("A29 full (after)", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), nbox)),
        ("A29 direct-only", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-directonly.png"), nbox)),
        ("A29 transmission-only", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-transmissiononly.png"), nbox)),
        ("A29 noskull+body", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-noskull.png"), nbox)),
        ("A29 skullxbody map", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-skullbody.png"), nbox)),
    ]),
    (f"ROBERT dark-pigment crop {rbox} native 1:1", [
        ("A29 test-melanin", crop(np_(E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png"), rbox)),
        ("A29 pigment noshadow", crop(np_(E / "clinic-robert-resolved-pigment/d0.75-rear34-strand-noshadow.png"), rbox)),
        ("A29 original pigment", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), rbox)),
        ("A29 strand mask control", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand-mask.png"), rbox)),
    ]),
])
# 6 motion + coverage
def cov_png(slug):
    cov = np.load(A / f"cycles-clinic-{slug}-a27/masks/{'profile_p' if slug=='nurse' else 'rear34'}-cov.npy")
    return (np.clip(cov, 0, 1)[:, :, None] * 255).astype(np.uint8).repeat(3, axis=2)
def halfbin_gray(cap):
    import json, glob
    f = sorted(glob.glob(str(pathlib.Path(cap) / "linear-*.halfbin")))[0]
    m = json.load(open(f.replace(".halfbin", ".json")))
    a = np.fromfile(f, dtype="<f2").reshape(m["height"], m["width"], 4).astype(np.float64)[:, :, 0]
    return (np.clip(a, 0, 1)[:, :, None] * 255).astype(np.uint8).repeat(3, axis=2), np.clip(a, 0, 1)
napp, nappcov = halfbin_gray(E / "cap-appmask-env1024-nurse-a28-clinicreplay-a29-profile_p")
nhar, nharcov = halfbin_gray(A / "cap-advanced-mask-nurse-a27-profile_p")
ndiff = (np.abs(nappcov - nharcov) * 255).astype(np.uint8)[:, :, None].repeat(3, axis=2)
mbox = (460, 900, 420, 780)
sheet("sheet-6-motion-coverage.png", [
    (f"NURSE neutral vs flex -12deg profile{flex_label('nurse')} (native crop)", [
        ("neutral profile", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
        ("flex profile", crop(np_(E / "clinic-nurse-resolved-flex/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
    ]),
    (f"ROBERT neutral vs flex -12deg rear34{flex_label('robert')} (native crop)", [
        ("neutral rear34", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), mbox)),
        ("flex rear34", crop(np_(E / "clinic-robert-resolved-flex/d0.75-rear34-strand.png"), mbox)),
        ("camera -12mm", crop(np_(E / "clinic-robert-resolved/motion-00.png"), mbox)),
        ("camera 0mm", crop(np_(E / "clinic-robert-resolved/motion-02.png"), mbox)),
        ("camera +12mm", crop(np_(E / "clinic-robert-resolved/motion-04.png"), mbox)),
    ]),
    ("NURSE coverage masks (linear, native crop)", [
        ("A29 app mask", crop(napp, mbox)),
        ("harness mask", crop(nhar, mbox)),
        ("|app-harness| x255", crop(ndiff, mbox)),
        ("Cycles cov", crop(cov_png("nurse"), mbox)),
    ]),
])
print("done")
