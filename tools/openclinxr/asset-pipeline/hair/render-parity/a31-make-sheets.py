#!/usr/bin/env python3
"""A31 sheets: native 1:1 crops, canvas bounds computed from actual panel
placements (every panel asserted inside the canvas — A30 clipped rows).
Usage: a31-make-sheets.py EVIDENCE_DIR(r31) A27_DIR A28_DIR R30_DIR STORE_ROOT
"""
import glob, json, math, pathlib, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

E = pathlib.Path(sys.argv[1]); A = pathlib.Path(sys.argv[2]); A28 = pathlib.Path(sys.argv[3]); R30 = pathlib.Path(sys.argv[4]); STORE = pathlib.Path(sys.argv[5])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work"; WORK.mkdir(parents=True, exist_ok=True)
try:
    FONT = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 26)
    FONTS = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 20)
    FONTS_S = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 16)
except Exception:
    FONT = ImageFont.load_default(); FONTS = FONT; FONTS_S = FONT

MEASURE = {}
mj = E / "measure-a31.json"
if mj.exists():
    MEASURE = json.loads(mj.read_text())
TD = {}
tj = E / "transport-diagnostic.json"
if tj.exists():
    TD = json.loads(tj.read_text())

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
    # Lay out first, then size the canvas from the placements (A31 fix).
    placements = []  # (x, y, panel, label, rowlabel)
    y = 30
    for rowlabel, panels in rows:
        placements.append(("rowlabel", 30, y, rowlabel))
        y += 42
        x = 30
        maxh = 0
        for lab, p in panels:
            placements.append(("panel", x, y, p, lab))
            maxh = max(maxh, p.shape[0])
            x += p.shape[1] + 30
        y += 34 + maxh + 26
    W = 30
    H = 30
    for it in placements:
        if it[0] == "panel":
            _, px, py, p, _lab = it
            W = max(W, px + p.shape[1] + 30)
            H = max(H, py + 34 + p.shape[0] + 30)
    canvas = Image.new("RGB", (W, H), (18, 18, 18))
    d = ImageDraw.Draw(canvas)
    for it in placements:
        if it[0] == "rowlabel":
            _, px, py, txt = it
            d.text((px, py), txt, fill=(255, 255, 120), font=FONT)
        else:
            _, px, py, p, lab = it
            assert px + p.shape[1] + 30 <= W and py + 34 + p.shape[0] + 30 <= H, "panel escapes canvas"
            fnt = FONTS if p.shape[1] >= 200 else FONTS_S
            d.text((px, py + 4), lab, fill=(255, 255, 255), font=fnt)
            canvas.paste(Image.fromarray(p), (px, py + 34))
    path = OUT / name
    canvas.save(path)
    print("SHEET:", path, canvas.size)
    return path

def crop(a, box):
    x0, x1, y0, y1 = box
    return a[y0:y1, x0:x1]

np_ = img

# ---------- registered realism ----------
def reg_cols(slug):
    return [
        ("A30 harness fwd", np_(R30 / "work" / f"{slug}-harness.png")),
        ("A31 harness combined", np_(E / "work" / f"{slug}-harnessComb.png")),
        ("A31 runtime combined", np_(E / "work" / f"{slug}-appComb.png")),
        ("Cycles full (cached)", np_(E / "work" / f"{slug}-cycles.png")),
    ]

nurse_cols = reg_cols("nurse")
sheet("sheet-1-nurse-registered-realism.png", [
    ("NURSE profile_p FULL (common AgX, native 1280x1000, same frozen geometry)", nurse_cols),
    ("NURSE upper mass x550:710 y350:470 native 1:1", [(l, crop(p, (550, 710, 350, 470))) for l, p in nurse_cols]),
    ("NURSE hanging mass x600:760 y700:820 native 1:1", [(l, crop(p, (600, 760, 700, 820))) for l, p in nurse_cols]),
    ("NURSE face/shoulder x380:760 y560:860 native 1:1", [(l, crop(p, (380, 760, 560, 860))) for l, p in nurse_cols]),
])

robert_cols = reg_cols("robert")
sheet("sheet-2-robert-registered-realism.png", [
    ("ROBERT rear34 FULL (common AgX, native 1280x1000)", robert_cols),
    ("ROBERT whorl x620:760 y380:500 native 1:1", [(l, crop(p, (620, 760, 380, 500))) for l, p in robert_cols]),
    ("ROBERT lower groove x580:720 y560:680 native 1:1", [(l, crop(p, (580, 720, 560, 680))) for l, p in robert_cols]),
    ("ROBERT perimeter/ear x500:850 y300:750 native 1:1", [(l, crop(p, (500, 850, 300, 750))) for l, p in robert_cols]),
])

# ---------- transport decomposition ----------
def gauss15_downsample(hi, scale=4):
    H, W = hi.shape[:2]
    Hn, Wn = H // scale, W // scale
    R = int(math.ceil(0.75 * scale)); taps = []
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = math.hypot(dx, dy) / scale
            if dn > 0.75: continue
            taps.append((dx, dy, math.exp(-0.5 * (dn / 0.37) ** 2)))
    wsum = sum(w for _, _, w in taps)
    out = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
    for dx, dy, w in taps:
        acc = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
        for oy in (0, 1):
            for ox in (0, 1):
                ys = np.clip(4 * np.arange(Hn) + 1 + dy + oy, 0, H - 1)
                xs = np.clip(4 * np.arange(Wn) + 1 + dx + ox, 0, W - 1)
                acc += 0.25 * hi[np.ix_(ys, xs)]
        out += (w / wsum) * acc
    return out

def load_exr_rgb(path):
    im = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert im is not None, path
    if im.ndim == 3 and im.shape[2] >= 3:
        im = im[:, :, [2, 1, 0] + list(range(3, im.shape[2]))]
    return im.astype(np.float64)[:, :, :3]

REGIONS = {
    "nurse-upper": ("nurse", "profile_p", (550, 710, 350, 470), (2184, 2856, 1384, 1896)),
    "nurse-hanging": ("nurse", "profile_p", (600, 760, 700, 820), (2384, 3056, 2784, 3296)),
    "robert-whorl": ("robert", "rear34", (620, 760, 380, 500), (2464, 3056, 1504, 2016)),
    "robert-lower": ("robert", "rear34", (580, 720, 560, 680), (2304, 2896, 2224, 2736)),
}
jobs = []
decomp_linear = {}
for label, (slug, view, box, padded) in REGIONS.items():
    # Cycles first-event (r30 ablation EXRs, same crops as A30)
    seeds = []
    for s in (0, 1):
        hi = load_exr_rgb(R30 / "cycles-ablation" / f"{slug}-first-event" / "beauty" / f"{label}-{view}-s{s}.exr")
        if hi.shape[0] != padded[3] - padded[2]:
            hi = hi[padded[2]:padded[3], padded[0]:padded[1]]
        seeds.append(gauss15_downsample(hi))
    first = np.mean(seeds, axis=0)[4:-4, 4:-4]
    # Cycles full from the verified A27 cache seeds, same padded crop path
    full_seeds = []
    for s in (0, 1):
        hi = load_exr_rgb(A / f"cycles-clinic-{slug}-a27" / "beauty" / f"{view}-s{s}.exr")
        hi = hi[padded[2]:padded[3], padded[0]:padded[1]]
        full_seeds.append(gauss15_downsample(hi))
    full = np.mean(full_seeds, axis=0)[4:-4, 4:-4]
    # A30 full crop used [4:-4] trimming after downsample of the padded rect;
    # shapes must match the native box.
    assert first.shape[:2] == (box[3] - box[2], box[1] - box[0]), (label, first.shape, box)
    assert full.shape[:2] == first.shape[:2], (label, full.shape, first.shape)
    secondary = np.clip(full - first, 0, None)
    decomp_linear[label] = (first, secondary, full)
    for tag, arr in ((f"first-{label}", first), (f"sec-{label}", secondary)):
        p = WORK / f"{tag}.npy"; np.save(p, arr.astype(np.float32))
        jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})
(WORK / "decomp-jobs.json").write_text(json.dumps(jobs, indent=1))
B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
subprocess.run([str(B), "-b", "--factory-startup", "--python",
                str(pathlib.Path(__file__).parent / "common_display.py"),
                "--", "--jobs", str(WORK / "decomp-jobs.json")], check=True, capture_output=True, text=True, timeout=1200)

decomp_rows = []
for label, (slug, view, box, padded) in REGIONS.items():
    reg = MEASURE.get("regions", {}).get(label, {})
    hc = reg.get("consumers", {}).get("harness", {})
    txt = ""
    if hc:
        txt = f" geoY {hc.get('geoY', 0):.3f} secY {hc.get('secY', 0):.3f} combY {hc.get('combY', 0):.3f} CfullY {reg.get('CfullY', 0):.3f}"
    decomp_rows.append((f"{label} {box} (common AgX){txt}", [
        ("Cycles first", np_(WORK / f"first-{label}.png")),
        ("THREE direct geo", crop(np_(E / "work" / f"{slug}-harnessGeo.png"), box)),
        ("Cycles secondary", np_(WORK / f"sec-{label}.png")),
        ("THREE secondary", crop(np_(E / "work" / f"{slug}-harnessSec.png"), box)),
        ("THREE combined", crop(np_(E / "work" / f"{slug}-harnessComb.png"), box)),
        ("Cycles full", crop(np_(E / "work" / f"{slug}-cycles.png"), box)),
    ]))
sheet("sheet-3-transport-decomposition.png", decomp_rows)

# ---------- encounters ----------
sheet("sheet-4-nurse-encounter.png", [
    ("NURSE profile_p (native 1280x1000)", [
        ("legacy", np_(A / "clinic-nurse-legacy/d0.75-profile_p-strand.png")),
        ("A30 resolved", np_(R30 / "clinic-nurse-resolved/d0.75-profile_p-strand.png")),
        ("A31 resolved", np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png")),
        ("A31 exact test-melanin", np_(E / "clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png")),
    ]),
    ("NURSE rear34 unobstructed (a27 camera)", [
        ("legacy rear", np_(A / "clinic-nurse-legacy-rear/d0.75-rear34-strand.png")),
        ("A30 resolved rear34", np_(R30 / "clinic-nurse-resolved-rear/d0.75-rear34-strand.png")),
        ("A31 resolved rear34", np_(E / "clinic-nurse-resolved-rear/d0.75-rear34-strand.png")),
        ("A31 test-melanin rear34", np_(E / "clinic-nurse-resolved-pigment/d0.75-rear34-strand.png")),
    ]),
    ("NURSE face crop x380:640 y420:700 (profile)", [
        ("legacy", crop(np_(A / "clinic-nurse-legacy/d0.75-profile_p-strand.png"), (380, 640, 420, 700))),
        ("A30 resolved", crop(np_(R30 / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), (380, 640, 420, 700))),
        ("A31 resolved", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), (380, 640, 420, 700))),
        ("A31 test-melanin", crop(np_(E / "clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png"), (380, 640, 420, 700))),
    ]),
])

def halfbin_gray(cap):
    f = sorted(glob.glob(str(pathlib.Path(cap) / "linear-*.halfbin")))[0]
    m = json.load(open(f.replace(".halfbin", ".json")))
    a = np.fromfile(f, dtype="<f2").reshape(m["height"], m["width"], 4).astype(np.float64)[:, :, 0]
    return (np.clip(a, 0, 1)[:, :, None] * 255).astype(np.uint8).repeat(3, axis=2), np.clip(a, 0, 1)

groove = (580, 720, 560, 680)
narrow = (650, 735, 610, 700)
haironly, _ = halfbin_gray(R30 / "cap-appmask-env1024-robert-a28-clinicreplay-a30-rear34")
sheet("sheet-5-robert-encounter.png", [
    ("ROBERT rear34 (native 1280x1000)", [
        ("legacy", np_(A / "clinic-robert-legacy/d0.75-rear34-strand.png")),
        ("A30 resolved", np_(R30 / "clinic-robert-resolved/d0.75-rear34-strand.png")),
        ("A31 resolved", np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png")),
        ("A31 exact test-melanin", np_(E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png")),
    ]),
    ("ROBERT crown", [
        ("legacy crown", np_(A / "clinic-robert-legacy/d0.75-crown-strand.png")),
        ("A30 resolved crown", np_(R30 / "clinic-robert-resolved/d0.75-crown-strand.png")),
        ("A31 resolved crown", np_(E / "clinic-robert-resolved/d0.75-crown-strand.png")),
        ("A31 test-melanin crown", np_(E / "clinic-robert-resolved-pigment/d0.75-crown-strand.png")),
    ]),
    (f"ROBERT lower-groove controls crop {groove} native 1:1 (same rect)", [
        ("native-depth coverage (encounter mask ctl)", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand-mask.png"), groove)),
        ("hair-only coverage (replay appmask linear)", crop(haironly, groove)),
        ("scalp-hidden (A31)", crop(np_(E / "clinic-robert-scalphidden/d0.75-rear34-strand.png"), groove)),
        ("ordinary beauty (A31)", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), groove)),
    ]),
    (f"ROBERT narrow groove x650:735 y610:700 native 1:1 five-row defect retained", [
        ("hair-only cov", crop(haironly, narrow)),
        ("scalp-hidden", crop(np_(E / "clinic-robert-scalphidden/d0.75-rear34-strand.png"), narrow)),
        ("ordinary beauty", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), narrow)),
    ]),
])

# ---------- field + preservation ----------
def convergence_chart():
    # Bar chart panel: cumulative secondary mean Y by order count (both actors).
    Wc, Hc = 760, 340
    im = Image.new("RGB", (Wc, Hc), (24, 24, 24))
    d = ImageDraw.Draw(im)
    d.text((16, 10), "DO secondary mean Y vs orders (transport diagnostic)", fill=(255, 255, 255), font=FONTS_S)
    actors = TD.get("actors", {})
    series = []
    for slug in ("nurse", "robert"):
        runs = actors.get(slug, {}).get("runs", {})
        pts = []
        for k in ("orders1", "orders2", "orders4", "orders8"):
            if k in runs: pts.append((int(k.replace("orders", "")), runs[k]["indirectMeanY"]))
        series.append((slug, pts))
    ymax = max((max(v for _, v in pts) if pts else 0) for _, pts in series) or 1
    orders_x = [1, 2, 4, 8]
    colors = {"nurse": (255, 180, 80), "robert": (120, 200, 255)}
    for si, (slug, pts) in enumerate(series):
        vals = dict(pts)
        for i, o in enumerate(orders_x):
            if o not in vals: continue
            x = 90 + i * 170 + si * 38
            hbar = int(vals[o] / ymax * 230)
            d.rectangle([x, 300 - hbar, x + 30, 300], fill=colors[slug])
            d.text((x - 4, 282 - hbar), f"{vals[o]:.3f}", fill=colors[slug], font=FONTS_S)
            if si == 0: d.text((x + 8, 306), f"o{o}", fill=(255, 255, 255), font=FONTS_S)
    d.text((90, 322), "nurse orange / robert blue; production uses 12 orders both", fill=(200, 200, 200), font=FONTS_S)
    return np.asarray(im)

_, ncov_app = halfbin_gray(R30 / "cap-appmask-env1024-nurse-a28-clinicreplay-a30-profile_p")
_, ncov_har = halfbin_gray(R30 / "cap-advanced-mask-nurse-a27-a30-profile_p")
ndiff = (np.abs(ncov_app - ncov_har) * 255).astype(np.uint8)[:, :, None].repeat(3, axis=2)
_, rcov_app = halfbin_gray(R30 / "cap-appmask-env1024-robert-a28-clinicreplay-a30-rear34")
_, rcov_har = halfbin_gray(R30 / "cap-advanced-mask-robert-a27-a30-rear34")
rdiff = (np.abs(rcov_app - rcov_har) * 255).astype(np.uint8)[:, :, None].repeat(3, axis=2)
mbox = (460, 900, 420, 780)
rows6 = [
    ("DO order convergence (diagnostic CPU field, mean secondary radiance Y over grid)", [
        ("convergence bars", convergence_chart()),
        ("nurse coverage |app-harness|", crop(ndiff, mbox)),
        ("robert coverage |app-harness|", crop(rdiff, mbox)),
    ]),
    (f"NURSE neutral vs flex -12deg profile{flex_label('nurse')} (native crop)", [
        ("neutral profile", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
        ("flex profile", crop(np_(E / "clinic-nurse-resolved-flex/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
    ]),
    (f"ROBERT neutral vs flex -12deg rear34{flex_label('robert')} (native crop)", [
        ("neutral rear34", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), mbox)),
        ("flex rear34", crop(np_(E / "clinic-robert-resolved-flex/d0.75-rear34-strand.png"), mbox)),
    ]),
    ("facial preservation |A31 beauty - scalp-hidden| x8 (skin domain evidence)", [
        ("nurse absdiff", crop(np_(E / "work/nurse-skinabsdiff-x8.png"), (380, 660, 400, 700))),
        ("robert absdiff", crop(np_(E / "work/robert-skinabsdiff-x8.png"), (430, 650, 520, 720))),
    ]),
]
# Optional GPU OD-probe panels when probe captures exist.
probe_h = E / "cap-advanced-odprobe-env1024-nurse-a27-a31-profile_p"
probe_r = E / "cap-appadvanced-cluster-odprobe-env1024-nurse-a28-clinicreplay-a31-profile_p"
if probe_h.exists() and probe_r.exists():
    try:
        hg, _ = halfbin_gray(probe_h)
        rg, _ = halfbin_gray(probe_r)
        rows6.insert(0, ("GPU OD probe along view (linear halfbin grey 1-exp(-OD*0.35), nurse profile crop)", [
            ("harness OD", crop(hg, mbox)),
            ("runtime OD", crop(rg, mbox)),
            ("|diff| x255", crop(np.abs(hg.astype(int) - rg.astype(int)).astype(np.uint8), mbox)),
        ]))
    except Exception as ex:
        print("odprobe panel skipped:", ex)
sheet("sheet-6-field-and-preservation.png", rows6)
print("done")
