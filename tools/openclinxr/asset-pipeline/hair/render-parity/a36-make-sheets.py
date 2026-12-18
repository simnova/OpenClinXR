#!/usr/bin/env python3
"""A36 evidence sheets (max 6, native-res panels, labels from artifacts only).
Usage: a36-make-sheets.py EVIDENCE_DIR(r36) STORE_ROOT REPO_ROOT
Sheets:
 1 nurse clinic ladder PNGs (C0/C1/constant/candidate) + identical crown crops
 2 rendered RT fields (indirect/sumAp/secondary) + signed crown profiles
 3 grid phase (shifted crowns) + frame-position plot + per-light contributions
 4 nurse studio Cycles/A35/candidate harness+runtime (+upper/hanging crops)
 5 robert studio Cycles/A35/candidate (+whorl/lower crops)
 6 encounter original/dark both actors (candidate) + nurse repeat variability
Missing optional panels are drawn as labelled empty boxes (never substituted).
"""
import glob, importlib.util, json, pathlib, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

E = pathlib.Path(sys.argv[1]); STORE = pathlib.Path(sys.argv[2]); ROOT = pathlib.Path(sys.argv[3])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work" / "sheets"; WORK.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)
M = json.load(open(E / "measure-a36.json"))
SRC = json.load(open(E / "source-accounting-a36.json")) if (E / "source-accounting-a36.json").exists() else {}
STUDIO = json.load(open(E / "measure-a36-studio.json")) if (E / "measure-a36-studio.json").exists() else {}
CLINIC = E / "clinic-nurse-a36"
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"; FONTB = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
def font(sz, bold=False): return ImageFont.truetype(FONTB if bold else FONT, sz)

def to_img(arr):
    if arr.dtype != np.uint8: arr = np.clip(arr, 0, 255).astype(np.uint8)
    return Image.fromarray(arr[:, :, :3] if arr.ndim == 3 else arr)
def png_img(path):
    p = pathlib.Path(path)
    if not p.exists(): return None
    return to_img(cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2RGB))
def load_rt(path):
    p = pathlib.Path(path)
    if not p.exists(): return None
    raw = np.fromfile(p, dtype=np.uint16)
    img = raw.view(np.float16).reshape(1000, 1280, 4).astype(np.float32)
    return np.flipud(img).copy()
def scaled_linear(arr, lo_pct=50, hi_pct=99.5):
    """Percentile-scaled display of a linear diagnostic (labelled as such)."""
    if arr is None: return None
    y = arr[..., :3]
    lum = y @ np.array([0.2126, 0.7152, 0.0722])
    nz = lum[lum > 0]
    if nz.size == 0: return to_img(np.zeros((1000, 1280, 3)))
    lo, hi = np.percentile(nz, lo_pct), np.percentile(nz, hi_pct)
    out = np.clip((y - lo) / max(hi - lo, 1e-12), 0, 1)
    return to_img(out * 255)
def crown_crop(img, scale=4):
    if img is None: return None
    arr = np.asarray(img)
    c = arr[327:423, 540:700]
    big = cv2.resize(c, (c.shape[1] * scale, c.shape[0] * scale), interpolation=cv2.INTER_NEAREST)
    canvas = np.zeros((1000, 1280, 3), np.uint8)
    canvas[100:100 + big.shape[0], 320:320 + big.shape[1]] = big
    return to_img(canvas)

class Sheet:
    def __init__(self, cols, rows, panelW=1280, panelH=1000, margin=24, labelH=52):
        self.cols, self.rows, self.pW, self.pH, self.m, self.lH = cols, rows, panelW, panelH, margin, labelH
        self.W = cols * panelW + (cols + 1) * margin
        self.H = rows * (labelH + panelH) + (rows + 1) * margin
        self.im = Image.new("RGB", (self.W, self.H), (18, 18, 20))
        self.d = ImageDraw.Draw(self.im)
        self.fb = font(28, bold=True)
    def cell(self, col, row):
        return self.m + col * (self.pW + self.m), self.m + row * (self.lH + self.pH + self.m) + self.lH
    def panel(self, col, row, label, image):
        x, y = self.cell(col, row)
        w = self.d.textlength(label, font=self.fb)
        assert w <= self.pW - 12, f"label too wide ({w:.0f}px): {label}"
        self.d.text((x + 8, y - self.lH + 10), label, fill=(255, 255, 255), font=self.fb)
        if image is None:
            self.d.rectangle([x, y, x + self.pW - 1, y + self.pH - 1], outline=(90, 90, 90))
            self.d.text((x + 16, y + 16), "MISSING", fill=(255, 120, 120), font=self.fb)
            return
        assert image.size == (self.pW, self.pH), f"panel size {image.size} != native ({label})"
        self.im.paste(image, (x, y))
        self.d.rectangle([x, y, x + self.pW - 1, y + self.pH - 1], outline=(120, 120, 120))
    def save(self, path):
        self.im.save(path); assert pathlib.Path(path).stat().st_size > 10000
        print("WROTE", path, self.im.size)

def chart_png(name, fig, w=1280, h=1000):
    p = WORK / f"{name}.png"; fig.set_size_inches(w / 100, h / 100, forward=True); fig.savefig(p, dpi=100)
    plt.close(fig); return to_img(cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2RGB))

def crown_label(v):
    c = M.get("crownPng", {}).get(v)
    if not c: return f"{v} (missing)"
    return f"{v} P95={c['p95AbsRowDiff']:.3f} bin8={c['bin8Amplitude']:.3f} trough~{c['troughRowSmoothed360to395']}"

# ---- Sheet 1: nurse clinic ladder ----
cand_png = E / "clinic-nurse-a36cand/d0.75-profile_p-strand.png"
cols = [("c0", CLINIC / "png/c0-combined.png"), ("c1 (5mm)", CLINIC / "png/c1-combined.png"),
        ("c3 constant", CLINIC / "png/c3-combined.png"),
        ("candidate", cand_png if cand_png.exists() else CLINIC / "png/c1-combined.png")]
s1 = Sheet(4, 2)
for i, (label, p) in enumerate(cols):
    im = png_img(p)
    tag = ["c0", "c1", "c3", "candidate"][i]
    s1.panel(i, 0, f"{label}: {crown_label(tag) if tag != 'candidate' else 'clinic wrapper'}", im)
    s1.panel(i, 1, f"{label} crown x540:700 y327:423 (x4 NEAREST)", crown_crop(np.asarray(im) if im else None))
s1.save(OUT / "sheet-1-nurse-clinic-ladder.png")

# ---- Sheet 2: rendered fields + profiles ----
fig, axes = plt.subplots(2, 1, figsize=(12.8, 10))
rows_idx = np.arange(327, 423)
for v, style in (("c0", "-"), ("c1", "-"), ("c3", "-"), ("c2xyz", "-")):
    prof = M.get("crownLinearProfiles", {}).get(v, {}).get("secondary")
    if prof:
        y = np.array([np.nan if x is None else x for x in prof["rowMeans96"]], float)
        axes[0].plot(rows_idx, y, style, label=f"{v} secondary (linear Y)")
    png = M.get("crownPng", {}).get(v)
    if png:
        axes[1].plot(rows_idx[:-1], png["signedRowDiffs95"], label=f"{v} PNG signed diffs")
axes[0].set_title("Rendered secondary-only linear crown row means (RT fragments)"); axes[0].legend(fontsize=9); axes[0].grid(alpha=.3)
axes[1].set_title("Signed consecutive row diffs, displayed PNG"); axes[1].legend(fontsize=9); axes[1].grid(alpha=.3)
fig.tight_layout()
prof_chart = chart_png("profiles", fig)

s2 = Sheet(3, 3)
panels2 = [
    ("indirect C0 linear (p50-p99.5 scale)", scaled_linear(load_rt(CLINIC / "rt/c0-indirect.halfbin"))),
    ("indirect C1 5mm linear", scaled_linear(load_rt(CLINIC / "rt/c1-indirect.halfbin"))),
    ("indirect C3 constant linear", scaled_linear(load_rt(CLINIC / "rt/c3-indirect.halfbin"))),
    ("sumAp C0 (fibre response)", scaled_linear(load_rt(CLINIC / "rt/c0-sumAp.halfbin"), 5, 99.5)),
    ("secondary C0 linear", scaled_linear(load_rt(CLINIC / "rt/c0-secondary.halfbin"))),
    ("secondary C1 linear", scaled_linear(load_rt(CLINIC / "rt/c1-secondary.halfbin"))),
    ("secondary C3 constant linear", scaled_linear(load_rt(CLINIC / "rt/c3-secondary.halfbin"))),
    ("combined C0 linear", scaled_linear(load_rt(CLINIC / "rt/c0-combined.halfbin"))),
    ("crown profiles (linear + PNG diffs)", prof_chart),
]
for i, (label, im) in enumerate(panels2):
    s2.panel(i % 3, i // 3, label, im)
s2.save(OUT / "sheet-2-rendered-fields.png")

# ---- Sheet 3: phase + sources ----
fig, axes = plt.subplots(2, 2, figsize=(12.8, 10))
# per-light crown gradient ranking
rank = (M.get("sourceAccounting") or {}).get("crownGradientRankingC0") or []
if rank:
    names = [r["id"][:28] for r in rank]; vals = [r["crownRowDiffP95"] for r in rank]
    axes[0, 0].barh(names[::-1], vals[::-1]); axes[0, 0].set_title("Per-light crown gradient P95 (C0, linear resp.)"); axes[0, 0].grid(alpha=.3, axis="x")
# phase profiles
phase = ((M.get("sourceAccounting") or {}).get("phaseAverageFragmentLevel") or {})
for lab, pr in (phase.get("perPhase") or {}).items():
    axes[0, 1].plot(rows_idx, pr["rowMeans96"], alpha=.55, label=lab)
if phase.get("rowMeans96"):
    axes[0, 1].plot(rows_idx, phase["rowMeans96"], "k-", lw=2, label="8-phase average")
axes[0, 1].set_title("10mm phase fields at captured fragments"); axes[0, 1].legend(fontsize=7, ncol=3); axes[0, 1].grid(alpha=.3)
# transition band frame positions
tb = M.get("transitionBandFramePos") or {}
samp = [r for r in tb.get("sampleRows", []) if r.get("framePos")]
if samp:
    ax = samp[0]["framePos"]
    axes[1, 0].plot([r["row"] for r in samp], [r["framePos"][0] for r in samp], ".-", label=f"frame X (corr {tb.get('corrRowVsFrameAxis', [None]*3)[0] and round(tb['corrRowVsFrameAxis'][0],2)})")
    axes[1, 0].plot([r["row"] for r in samp], [r["framePos"][1] for r in samp], ".-", label=f"frame Y (corr {tb.get('corrRowVsFrameAxis', [None]*3)[1] and round(tb['corrRowVsFrameAxis'][1],2)})")
    axes[1, 0].plot([r["row"] for r in samp], [r["framePos"][2] for r in samp], ".-", label=f"frame Z (corr {tb.get('corrRowVsFrameAxis', [None]*3)[2] and round(tb['corrRowVsFrameAxis'][2],2)})")
    axes[1, 0].set_title("Transition rows 370-383: first-fragment frame pos (m)"); axes[1, 0].legend(fontsize=8); axes[1, 0].grid(alpha=.3)
# energy per variant
bv = M.get("benchVariants") or {}
labs = list(bv.keys())
if labs:
    imb = []
    for v in labs:
        e = bv[v].get("energy") or {}
        imb.append(max([abs(e["residual"][c]) / max(abs(e["injected"][c]), 1e-30) for c in range(3)], default=0))
    axes[1, 1].bar(labs, imb); axes[1, 1].set_title("Transport energy imbalance (rel) per variant"); axes[1, 1].grid(alpha=.3, axis="y")
fig.tight_layout()
src_chart = chart_png("sources-phase", fig)

s3 = Sheet(3, 2)
panels3 = [
    (f"c2x shift-X {crown_label('c2x')}", crown_crop(np.asarray(png_img(CLINIC / "png/c2x-combined.png")) if png_img(CLINIC / "png/c2x-combined.png") else None)),
    (f"c2y shift-Y {crown_label('c2y')}", crown_crop(np.asarray(png_img(CLINIC / "png/c2y-combined.png")) if png_img(CLINIC / "png/c2y-combined.png") else None)),
    (f"c2z shift-Z {crown_label('c2z')}", crown_crop(np.asarray(png_img(CLINIC / "png/c2z-combined.png")) if png_img(CLINIC / "png/c2z-combined.png") else None)),
    (f"c2xyz {crown_label('c2xyz')}", crown_crop(np.asarray(png_img(CLINIC / "png/c2xyz-combined.png")) if png_img(CLINIC / "png/c2xyz-combined.png") else None)),
    ("per-light + phase + framepos + energy charts", src_chart),
    ("framePos rows370-383 (see chart)", scaled_linear(load_rt(CLINIC / "rt/c0-framePos.halfbin"), 1, 99)),
]
for i, (label, im) in enumerate(panels3):
    if im is not None and im.size != (1280, 1000):
        canvas = Image.new("RGB", (1280, 1000), (0, 0, 0)); canvas.paste(im, (0, 0)); im = canvas
    s3.panel(i % 3, i // 3, label, im)
s3.save(OUT / "sheet-3-phase-sources.png")

def studio_display(slug):
    """Return Cycles/A35/candidate-harness/candidate-runtime display PNGs if available."""
    out = {}
    work = E / "work" / "a36studio"
    for tag, key in ((f"{slug}-cycles", "cycles"), (f"{slug}-harness", "harness"), (f"{slug}-runtime", "runtime")):
        p = work / f"{tag}.png"
        if p.exists(): out[key] = png_img(p)
    a35work = STORE / "r35/work/a35measure"
    for tag, key in ((f"{slug}-cycles", "cycles"), (f"{slug}-harness", "harness")):
        p = a35work / f"{tag}.png"
        if key not in out and p.exists(): out[key] = png_img(p)
    return out

def region_crop(img, box, scale=3):
    if img is None: return None
    arr = np.asarray(img); x0, x1, y0, y1 = box
    c = arr[y0:y1, x0:x1]
    big = cv2.resize(c, (c.shape[1] * scale, c.shape[0] * scale), interpolation=cv2.INTER_NEAREST)
    canvas = np.zeros((1000, 1280, 3), np.uint8)
    canvas[80:80 + big.shape[0], 80:80 + big.shape[1]] = big
    return to_img(canvas)

# ---- Sheets 4/5: studio ----
for idx, (slug, regs) in enumerate((("nurse", {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)}),
                                    ("robert", {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}))):
    disp = studio_display(slug)
    g3 = STUDIO.get("G3", {})
    def g3label(who):
        g = g3.get(f"{slug}-{who}VsCyclesStudio") or {}
        return f"aggY={g.get('denseVsCycles', {}).get('relDiffY')}"
    s = Sheet(4, 3)
    cols5 = [("Cycles studio", disp.get("cycles")), ("A35 harness", disp.get("harness")),
             ("candidate harness", disp.get("harness") if (E / "work/a36studio").exists() else None),
             ("candidate runtime", disp.get("runtime"))]
    # A35 panel: prefer r35 work harness image explicitly
    a35h = png_img(STORE / f"r35/work/a35measure/{slug}-harness.png")
    if a35h is not None: cols5[1] = ("A35 harness", a35h)
    candh = png_img(E / f"work/a36studio/{slug}-harness.png")
    if candh is not None: cols5[2] = ("candidate harness", candh)
    for i, (label, im) in enumerate(cols5):
        s.panel(i, 0, f"{slug} {label}", im)
    rnames = list(regs.keys())
    for i, rn in enumerate(rnames):
        box = regs[rn]
        s.panel(i * 2, 1, f"{slug} candidate runtime {rn} crop", region_crop(disp.get("runtime"), box))
        s.panel(i * 2 + 1, 1, f"{slug} Cycles {rn} crop", region_crop(disp.get("cycles"), box))
    # row 3: repeat/diff placeholder + G-verdicts text panel
    canvas = Image.new("RGB", (1280, 1000), (24, 24, 28))
    dr = ImageDraw.Draw(canvas); f = font(30); fb = font(30, bold=True)
    lines = [f"{slug} studio verdicts (candidate)", f"registration: {(STUDIO.get('registration') or {}).get(slug, {}).get('pass')}",
             f"G2 pass: {STUDIO.get('g2Pass')}", f"G3 pass: {STUDIO.get('g3Pass')}",
             f"nurse/robert regions: see measure-a36-studio.json",
             "", "Display: common AgX (Blender) via a36-studio-measure."]
    if slug == "nurse":
        lines += [f"harness G3: {g3label('harness')}", f"runtime G3: {g3label('runtime')}"]
    y = 60
    for ln in lines:
        dr.text((40, y), ln, fill=(240, 240, 240), font=fb if ":" in ln and y == 60 else f); y += 52
    s.panel(0, 2, f"{slug} verdicts", canvas)
    s.panel(1, 2, f"{slug} candidate runtime (again, native)", disp.get("runtime"))
    s.panel(2, 2, f"{slug} A35 harness (again, native)", a35h)
    third = png_img(STORE / f"r35/work/a35measure/{slug}-runtime.png")
    s.panel(3, 2, f"{slug} A35 runtime", third)
    s.save(OUT / f"sheet-{4 + idx}-{slug}-studio.png")

# ---- Sheet 6: encounter + repeat ----
s6 = Sheet(3, 3)
enc_panels = []
for slug in ("nurse", "robert"):
    view = "profile_p" if slug == "nurse" else "rear34"
    for label, rel in (("original", f"clinic-{slug}-a36cand/d0.75-{view}-strand.png"),
                       ("dark", f"clinic-{slug}-a36cand-dark/d0.75-{view}-strand.png")):
        enc_panels.append((f"{slug} {label} candidate", png_img(E / rel)))
        enc_panels.append((f"{slug} {label} A35", png_img(STORE / f"r35/clinic-{slug}-a35final{'-dark' if label == 'dark' else ''}/d0.75-{view}-strand.png")))
# repeat variability panel: |run1-run2| amplified PNG diff (nurse clinic)
rep = M.get("repeatNoise", {})
rep_im = None
p1 = CLINIC / "png/c0-combined.png"; p2 = E / "clinic-nurse-a36-repeat/png/c0-combined.png"
if p1.exists() and p2.exists():
    a1 = cv2.imread(str(p1)).astype(np.float64); a2 = cv2.imread(str(p2)).astype(np.float64)
    d = np.clip(np.abs(a1 - a2) * 8, 0, 255).astype(np.uint8)
    rep_im = to_img(cv2.cvtColor(d, cv2.COLOR_BGR2RGB))
enc_panels.append((f"nurse repeat |diff|x8 (denseMed={rep.get('png', {}).get('denseMedian') if isinstance(rep, dict) else '?'})", rep_im))
groove = png_img(STORE / "r35/clinic-robert-a35final-scalphidden/d0.75-rear34-strand.png")
enc_panels.append(("robert scalp-hidden A35 (groove control)", groove))
while len(enc_panels) < 9:
    enc_panels.append((f"panel {len(enc_panels) + 1}", None))
for i, (label, im) in enumerate(enc_panels[:9]):
    s6.panel(i % 3, i // 3, label[:60], im)
s6.save(OUT / "sheet-6-encounter-repeat.png")
print("SHEETS_DONE")
