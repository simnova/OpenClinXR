#!/usr/bin/env python3
"""A30 sheets: native 1:1 crops only (no panel resizing), labelled rows/cols.
Usage: a30-make-sheets.py EVIDENCE_DIR(r30) A27_DIR A28_DIR R29_DIR STORE_ROOT
"""
import glob, json, math, pathlib, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

E = pathlib.Path(sys.argv[1]); A = pathlib.Path(sys.argv[2]); A28 = pathlib.Path(sys.argv[3]); R29 = pathlib.Path(sys.argv[4]); STORE = pathlib.Path(sys.argv[5])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work"; WORK.mkdir(parents=True, exist_ok=True)
try:
    FONT = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 26)
    FONTS = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 20)
except Exception:
    FONT = ImageFont.load_default(); FONTS = FONT

MEASURE = {}
mj = E / "measure-a30.json"
if mj.exists():
    MEASURE = json.loads(mj.read_text())
SCAT = {}
sj = E / "scattering.json"
if sj.exists():
    SCAT = json.loads(sj.read_text())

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
            if p.shape[1] < 260:
                for a, b in [("A29 harness (old integrator)", "A29 harness"), ("A30 harness (conservative)", "A30 harness"),
                             ("A30 runtime cluster replay", "A30 runtime"), ("cached Cycles (full transport)", "Cycles full"),
                             ("THREE geometric exp(-OD)", "THREE geo exp(-OD)"), ("THREE physical exp(-K*OD)", "THREE phys exp(-K*OD)"),
                             ("Cycles first-event", "Cycles first"), ("signed residual +/-0.15 linY (red Cfirst>T)", "resid Cfirst-T +/-0.15")]:
                    lab = lab.replace(a, b)
                if p.shape[1] < 200:
                    lab = lab.replace("THREE geo exp(-OD)", "geo exp(-OD)").replace("THREE phys exp(-K*OD)", "phys exp(-K*OD)").replace("resid Cfirst-T +/-0.15", "resid +/-0.15").replace("Cycles full (cached)", "Cycles full").replace("native-depth coverage (encounter mask ctl)", "native-depth cov").replace("hair-only coverage (replay appmask linear)", "hair-only cov").replace("scalp-hidden (A30)", "scalp-hidden").replace("ordinary beauty (A30)", "beauty")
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

# ---------- registered realism (common AgX display PNGs from measure work) ----------
def reg_cols(slug):
    return [
        ("A29 harness (old integrator)", np_(R29 / "work" / f"{slug}-harness.png")),
        ("A30 harness (conservative)", np_(E / "work" / f"{slug}-harness.png")),
        ("A30 runtime cluster replay", np_(E / "work" / f"{slug}-appCluster.png")),
        ("cached Cycles (full transport)", np_(E / "work" / f"{slug}-cycles.png")),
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

# ---------- scattering isolation ----------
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
# first-event linear region arrays -> common AgX display via Blender OCIO (same transform as measure)
jobs = []
first_linear = {}
for label, (slug, view, box, padded) in REGIONS.items():
    seeds = []
    for s in (0, 1):
        hi = load_exr_rgb(E / "cycles-ablation" / f"{slug}-first-event" / "beauty" / f"{label}-{view}-s{s}.exr")
        if hi.shape[0] != padded[3] - padded[2]:
            hi = hi[padded[2]:padded[3], padded[0]:padded[1]]
        seeds.append(gauss15_downsample(hi))
    arr = np.mean(seeds, axis=0)[4:-4, 4:-4]
    first_linear[label] = arr
    p = WORK / f"first-{label}.npy"; np.save(p, arr.astype(np.float32))
    jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"first-{label}.png"), "tag": f"first-{label}"})
(WORK / "first-jobs.json").write_text(json.dumps(jobs, indent=1))
B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
subprocess.run([str(B), "-b", "--factory-startup", "--python",
                str(pathlib.Path(__file__).parent / "common_display.py"),
                "--", "--jobs", str(WORK / "first-jobs.json")], check=True, capture_output=True, text=True, timeout=1200)

LUMW = np.array([0.2126, 0.7152, 0.0722])
RES_SCALE = 0.15
def residual_panel(label, slug, box):
    from_region = crop(np.load(E / "work" / f"{slug}-harness.npy").astype(np.float64), box)[:, :, :3]
    res = (first_linear[label] @ LUMW) - (from_region @ LUMW)
    imgarr = np.full(res.shape + (3,), 128.0)
    pos = np.clip(res / RES_SCALE, 0, 1); neg = np.clip(-res / RES_SCALE, 0, 1)
    imgarr[:, :, 0] = 128 + pos * 127 - neg * 40
    imgarr[:, :, 1] = 128 + pos * 40 - neg * 40
    imgarr[:, :, 2] = 128 + neg * 127 - pos * 40
    return np.clip(imgarr, 0, 255).astype(np.uint8)

scat_rows = []
for label, (slug, view, box, padded) in REGIONS.items():
    reg = SCAT.get("regions", {}).get(label, {})
    sec = reg.get("secondaryRelToCfull")
    sec_txt = f" secondary/full RGB {[round(v, 3) for v in sec]}" if sec else ""
    scat_rows.append((f"{label} {box}: residual=Cfirst-Tphys linY scale +-{RES_SCALE}", [
        ("Cycles full (cached)", crop(np_(E / "work" / f"{slug}-cycles.png"), box)),
        ("Cycles first-event", np_(WORK / f"first-{label}.png")),
        ("THREE geometric exp(-OD)", crop(np_(E / "work" / f"{slug}-harnessGeo.png"), box)),
        ("THREE physical exp(-K*OD)", crop(np_(E / "work" / f"{slug}-harness.png"), box)),
        (f"signed residual +/-{RES_SCALE} linY (red Cfirst>T)", residual_panel(label, slug, box)),
    ]))
sheet("sheet-3-scattering-isolation.png", scat_rows)

# ---------- encounters ----------
sheet("sheet-4-nurse-encounter.png", [
    ("NURSE profile_p (native 1280x1000)", [
        ("legacy", np_(A / "clinic-nurse-legacy/d0.75-profile_p-strand.png")),
        ("A29 resolved", np_(R29 / "clinic-nurse-resolved/d0.75-profile_p-strand.png")),
        ("A30 resolved", np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png")),
        ("A30 exact test-melanin", np_(E / "clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png")),
    ]),
    ("NURSE rear34 unobstructed (a27 camera)", [
        ("legacy rear", np_(A / "clinic-nurse-legacy-rear/d0.75-rear34-strand.png")),
        ("A29 resolved rear34", np_(R29 / "clinic-nurse-resolved-rear/d0.75-rear34-strand.png")),
        ("A30 resolved rear34", np_(E / "clinic-nurse-resolved-rear/d0.75-rear34-strand.png")),
        ("A30 test-melanin rear34", np_(E / "clinic-nurse-resolved-pigment/d0.75-rear34-strand.png")),
    ]),
])

def halfbin_gray(cap):
    f = sorted(glob.glob(str(pathlib.Path(cap) / "linear-*.halfbin")))[0]
    m = json.load(open(f.replace(".halfbin", ".json")))
    a = np.fromfile(f, dtype="<f2").reshape(m["height"], m["width"], 4).astype(np.float64)[:, :, 0]
    return (np.clip(a, 0, 1)[:, :, None] * 255).astype(np.uint8).repeat(3, axis=2), np.clip(a, 0, 1)

groove = (580, 720, 560, 680)
haironly, _ = halfbin_gray(E / "cap-appmask-env1024-robert-a28-clinicreplay-a30-rear34")
sheet("sheet-5-robert-encounter.png", [
    ("ROBERT rear34 (native 1280x1000)", [
        ("legacy", np_(A / "clinic-robert-legacy/d0.75-rear34-strand.png")),
        ("A29 resolved", np_(R29 / "clinic-robert-resolved/d0.75-rear34-strand.png")),
        ("A30 resolved", np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png")),
        ("A30 exact test-melanin", np_(E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png")),
    ]),
    ("ROBERT crown", [
        ("legacy crown", np_(A / "clinic-robert-legacy/d0.75-crown-strand.png")),
        ("A29 resolved crown", np_(R29 / "clinic-robert-resolved/d0.75-crown-strand.png")),
        ("A30 resolved crown", np_(E / "clinic-robert-resolved/d0.75-crown-strand.png")),
        ("A30 test-melanin crown", np_(E / "clinic-robert-resolved-pigment/d0.75-crown-strand.png")),
    ]),
    (f"ROBERT lower-groove controls crop {groove} native 1:1 (same rect)", [
        ("native-depth coverage (encounter mask ctl)", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand-mask.png"), groove)),
        ("hair-only coverage (replay appmask linear)", crop(haironly, groove)),
        ("scalp-hidden (A30)", crop(np_(E / "clinic-robert-scalphidden/d0.75-rear34-strand.png"), groove)),
        ("ordinary beauty (A30)", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), groove)),
    ]),
])

# ---------- visibility + preservation ----------
nbox = (480, 950, 520, 980)
_, ncov_app = halfbin_gray(E / "cap-appmask-env1024-nurse-a28-clinicreplay-a30-profile_p")
_, ncov_har = halfbin_gray(E / "cap-advanced-mask-nurse-a27-a30-profile_p")
ndiff = (np.abs(ncov_app - ncov_har) * 255).astype(np.uint8)[:, :, None].repeat(3, axis=2)
_, rcov_app = halfbin_gray(E / "cap-appmask-env1024-robert-a28-clinicreplay-a30-rear34")
_, rcov_har = halfbin_gray(E / "cap-advanced-mask-robert-a27-a30-rear34")
rdiff = (np.abs(rcov_app - rcov_har) * 255).astype(np.uint8)[:, :, None].repeat(3, axis=2)
mbox = (460, 900, 420, 780)
sheet("sheet-6-visibility-preservation.png", [
    (f"NURSE direct-only ablations crop {nbox} native 1:1 (direct light only)", [
        ("self+skull+body", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-directonly.png"), nbox)),
        ("self+body (no skull)", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-direct-noskull.png"), nbox)),
        ("self+skull (no body)", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-direct-nobody.png"), nbox)),
        ("self-shadow alone", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-direct-selfonly.png"), nbox)),
    ]),
    (f"NURSE incident-light visibility crop {nbox} native 1:1 (finite light extent)", [
        ("incident->point light skullxbody", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-incidentpoint.png"), nbox)),
        ("incident->directional skullxbody", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-incidentdir.png"), nbox)),
        ("incident self-shadow ->point", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand-incidentself.png"), nbox)),
    ]),
    ("registered coverage |app-harness| x255 (linear masks, native crop)", [
        ("nurse profile_p", crop(ndiff, mbox)),
        ("robert rear34", crop(rdiff, mbox)),
    ]),
    (f"NURSE neutral vs flex -12deg profile{flex_label('nurse')} (native crop)", [
        ("neutral profile", crop(np_(E / "clinic-nurse-resolved/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
        ("flex profile", crop(np_(E / "clinic-nurse-resolved-flex/d0.75-profile_p-strand.png"), (480, 950, 180, 980))),
    ]),
    (f"ROBERT neutral vs flex -12deg rear34{flex_label('robert')} (native crop)", [
        ("neutral rear34", crop(np_(E / "clinic-robert-resolved/d0.75-rear34-strand.png"), mbox)),
        ("flex rear34", crop(np_(E / "clinic-robert-resolved-flex/d0.75-rear34-strand.png"), mbox)),
    ]),
])
print("done")
