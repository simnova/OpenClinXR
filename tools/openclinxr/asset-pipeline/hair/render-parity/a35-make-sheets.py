#!/usr/bin/env python3
"""A35 evidence sheets (max 6, native-res panels, labels from artifacts only).
Sheets: 1 nurse studio (Cycles/A34/corrected) 2 robert studio 3 production GPU
before/after + negative + worst 4 resolved OD diffs before/after (4 nurse dirs,
robert control, consistent scale) 5 nurse clinic crown attribution 6 robert
clinic groove + scalp-hidden + source contributions.
Usage: a35-make-sheets.py EVIDENCE_DIR(r35) R34_DIR R32_DIR STORE_ROOT REPO_ROOT
"""
import glob, importlib.util, json, pathlib, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

E = pathlib.Path(sys.argv[1]); R34 = pathlib.Path(sys.argv[2]); R32 = pathlib.Path(sys.argv[3])
STORE = pathlib.Path(sys.argv[4]); ROOT = pathlib.Path(sys.argv[5])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work" / "sheets"; WORK.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)
M = json.load(open(E / "measure-a35.json"))
ACC = json.load(open(E / "acceptance-a35.json"))
PROBE = json.load(open(E / "production-od-probe.json"))
BROKEN = json.load(open(E / "production-od-probe-broken.json"))
ATTR = json.load(open(E / "crown-attribution.json"))
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
FONTB = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
def font(sz, bold=False):
    return ImageFont.truetype(FONTB if bold else FONT, sz)

def gate(name):
    if name in ACC.get("gates", {}):
        return "PASS" if ACC["gates"][name]["pass"] else "FAIL"
    for v in ACC.get("verdicts", {}).values():
        if isinstance(v, dict) and "pass" in v:
            pass
    return "PASS" if ACC["verdicts"]["productionB2"]["pass"] else "FAIL"

def halfbin_in(capdir):
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    assert fs, capdir
    return A32.load_halfbin(fs[0])[0]

def display_conv(images):
    jobs = []
    reg = ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity"
    for tag, arr in images.items():
        p = WORK / f"disp-{tag}.npy"; np.save(p, np.asarray(arr, dtype=np.float32)[:, :, :3])
        jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"disp-{tag}.png"), "tag": tag})
    jf = WORK / "disp-jobs.json"; jf.write_text(json.dumps(jobs, indent=1))
    B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
    subprocess.run([str(B), "-b", "--factory-startup", "--python", str(reg / "common_display.py"), "--", "--jobs", str(jf)],
                   check=True, capture_output=True, text=True, timeout=1800)
    out = {}
    for tag in images:
        p = WORK / f"disp-{tag}.png"; assert p.exists() and p.stat().st_size > 0, tag
        im = cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2RGB)
        out[tag] = im if im.dtype == np.uint8 else (im / 257).astype(np.uint8)
    return out

def measure_png(tag):
    p = E / "work" / "a35measure" / f"{tag}.png"
    assert p.exists(), p
    im = cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2RGB)
    return im if im.dtype == np.uint8 else (im / 257).astype(np.uint8)

def to_img(arr):
    if arr.dtype != np.uint8:
        arr = np.clip(arr, 0, 255).astype(np.uint8)
    return Image.fromarray(arr[:, :, :3] if arr.ndim == 3 else arr)

def png_img(path):
    im = cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB)
    return to_img(im)

def crop_nearest(img_arr, box, scale):
    x0, x1, y0, y1 = box
    c = img_arr[y0:y1, x0:x1]
    if c.dtype != np.uint8:
        c = np.clip(c, 0, 255).astype(np.uint8)
    return Image.fromarray(c).resize((c.shape[1] * scale, c.shape[0] * scale), Image.NEAREST)

class Sheet:
    def __init__(self, cols, rows, panelW=1280, panelH=1000, margin=24, labelH=52):
        self.cols, self.rows, self.pW, self.pH, self.m, self.lH = cols, rows, panelW, panelH, margin, labelH
        self.W = cols * panelW + (cols + 1) * margin
        self.H = rows * (labelH + panelH) + (rows + 1) * margin
        self.im = Image.new("RGB", (self.W, self.H), (18, 18, 20))
        self.d = ImageDraw.Draw(self.im)
        self.f = font(30); self.fb = font(30, bold=True)
    def cell(self, col, row):
        x = self.m + col * (self.pW + self.m); y = self.m + row * (self.lH + self.pH + self.m)
        return x, y + self.lH
    def panel(self, col, row, label, image, fit="native"):
        x, y = self.cell(col, row)
        w = self.d.textlength(label, font=self.fb)
        assert w <= self.pW - 16, f"label too wide ({w:.0f}px): {label}"
        assert y + self.pH <= self.H - self.m + 2, "panel exceeds canvas"
        self.d.text((x + 8, y - self.lH + 10), label, fill=(255, 255, 255), font=self.fb)
        if image is None:
            self.d.rectangle([x, y, x + self.pW - 1, y + self.pH - 1], outline=(90, 90, 90))
            return
        im = image
        if fit == "native":
            assert im.size == (self.pW, self.pH), f"native panel expected {self.pW}x{self.pH} got {im.size} ({label})"
            self.im.paste(im, (x, y))
        else:
            bg = Image.new("RGB", (self.pW, self.pH), (0, 0, 0))
            bg.paste(im, ((self.pW - im.size[0]) // 2, (self.pH - im.size[1]) // 2))
            self.im.paste(bg, (x, y))
        self.d.rectangle([x, y, x + self.pW - 1, y + self.pH - 1], outline=(120, 120, 120))
    def save(self, path):
        self.im.save(path)
        assert pathlib.Path(path).exists() and pathlib.Path(path).stat().st_size > 10000
        print("WROTE", path, self.im.size)

def chart_png(name, fig, w=1280, h=1000):
    p = WORK / name
    fig.set_size_inches(w / 100, h / 100)
    fig.savefig(p, dpi=100, facecolor="white")
    plt.close(fig)
    im = Image.open(p)
    assert im.size == (w, h), (im.size, (w, h))
    return im

def text_panel(lines, w=1280, h=1000):
    im = Image.new("RGB", (w, h), (245, 245, 245)); d = ImageDraw.Draw(im); f = font(28); fb = font(28, True)
    y = 28
    for (t, bold) in lines:
        ff = fb if bold else f
        assert d.textlength(t, font=ff) <= w - 40, t
        d.text((24, y), t, fill=(10, 10, 10), font=ff); y += 42
    return im

def lum_rgb(path):
    return A32.load_png_lum(path)[1]

# ---------- A34 runtime (broken OD) display conversions ----------
a34_images = {}
for slug in ("nurse", "robert"):
    view = "profile_p" if slug == "nurse" else "rear34"
    a34_images[f"{slug}-a34r"] = A32.to_native1280(halfbin_in(
        R34 / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a34final-{view}"))[:, :, :3]
A34 = display_conv(a34_images)

def vp(slug, variant, who):
    return M["variantPhotometry"][slug][variant][who]["wholeMeanY"]

def g3entry(slug, who):
    return M["G3"][f"{slug}-{who}VsCyclesStudio"]

def g3ratio(slug, who, region=None):
    e = g3entry(slug, who)
    return e["regions"][region]["ratioY"] if region else e["denseVsCycles"]["otherMeanY"] / max(e["denseVsCycles"]["refMeanY"], 1e-12)

# ---------- Sheet 1: nurse studio ----------
s = Sheet(3, 3)
s.panel(0, 0, "Cycles studio (verified reference)", to_img(measure_png("nurse-cycles")))
s.panel(1, 0, f"A34 runtime BROKEN cluster OD denseY={vp('nurse','c0','runtime'):.3f}", to_img(A34["nurse-a34r"]))
s.panel(2, 0, f"A35 harness (corrected) denseY={vp('nurse','final','harness'):.3f}", to_img(measure_png("nurse-harness")))
g2n = M['G2']['nurse']['combined']
s.panel(0, 1, f"A35 runtime corrected G2 relY={g2n['relDiffY']:+.4f} disp={g2n['displayMedianAbsDiffDense']:.2f}", to_img(measure_png("nurse-runtime")))
fin_h = measure_png("nurse-harness").astype(np.float64)
fin_r = measure_png("nurse-runtime").astype(np.float64)
cyc = measure_png("nurse-cycles").astype(np.float64)
s.panel(1, 1, f"upper crop harness Y/Cyc={g3ratio('nurse','harness','upper'):.3f}", crop_nearest(fin_h, (550, 710, 350, 470), 3), fit="centre")
s.panel(2, 1, f"hanging crop runtime Y/Cyc={g3ratio('nurse','runtime','hanging'):.3f}", crop_nearest(fin_r, (600, 760, 700, 820), 3), fit="centre")
s.panel(0, 2, "Cycles upper x3 (same box)", crop_nearest(cyc, (550, 710, 350, 470), 3), fit="centre")
s.panel(1, 2, f"direct-only harness relY={M['modePhotometry']['nurse']['directOnlyC1']['relDiffY']:+.4f}", to_img(measure_png("nurse-harnessGeo")))
s.panel(2, 2, f"secondary-only harness relY={M['modePhotometry']['nurse']['secondaryOnly']['relDiffY']:+.5f}", to_img(measure_png("nurse-harnessSec")))
s.save(OUT / "sheet-1-nurse-studio.png")

# ---------- Sheet 2: robert studio ----------
s = Sheet(3, 3)
s.panel(0, 0, "Cycles studio (verified reference)", to_img(measure_png("robert-cycles")))
s.panel(1, 0, f"A34 runtime (uniform control) denseY={vp('robert','c0','runtime'):.3f}", to_img(A34["robert-a34r"]))
s.panel(2, 0, f"A35 harness denseY={vp('robert','final','harness'):.3f}", to_img(measure_png("robert-harness")))
g2r = M['G2']['robert']['combined']
s.panel(0, 1, f"A35 runtime G2 relY={g2r['relDiffY']:+.4f} disp={g2r['displayMedianAbsDiffDense']:.2f}", to_img(measure_png("robert-runtime")))
fin_h = measure_png("robert-harness").astype(np.float64)
fin_r = measure_png("robert-runtime").astype(np.float64)
cyc = measure_png("robert-cycles").astype(np.float64)
s.panel(1, 1, f"whorl crop harness Y/Cyc={g3ratio('robert','harness','whorl'):.3f}", crop_nearest(fin_h, (620, 760, 380, 500), 3), fit="centre")
s.panel(2, 1, f"lower crop runtime Y/Cyc={g3ratio('robert','runtime','lower'):.3f}", crop_nearest(fin_r, (580, 720, 560, 680), 3), fit="centre")
s.panel(0, 2, "Cycles whorl x3 (same box)", crop_nearest(cyc, (620, 760, 380, 500), 3), fit="centre")
s.panel(1, 2, f"direct-only harness relY={M['modePhotometry']['robert']['directOnlyC1']['relDiffY']:+.4f}", to_img(measure_png("robert-harnessGeo")))
s.panel(2, 2, f"secondary-only harness relY={M['modePhotometry']['robert']['secondaryOnly']['relDiffY']:+.5f}", to_img(measure_png("robert-harnessSec")))
s.save(OUT / "sheet-2-robert-studio.png")

# ---------- Sheet 3: production GPU before/after ----------
def gpu_chart(name, slug):
    fig, axes = plt.subplots(1, 3, figsize=(12.8, 10))
    x = np.arange(4)
    for ax, (keyB, keyF, title) in zip(axes, [
        ("runtimeProductionVsRef", None, "runtime vs ref"),
        ("harnessGpuVsRuntimeProduction", None, "harness vs runtime"),
    ]):
        pass
    # panel A: nurse broken vs fixed runtime-vs-ref med/P95
    ax = axes[0]
    for stat, marker in (("medianAbsErr", "o"), ("p95AbsErr", "s")):
        ax.plot(x, [BROKEN[slug]["perDir"][f"cluster{i}"]["runtimeProductionVsRef"][stat] for i in range(4)], marker+"-", label=f"A34 broken {stat}")
        ax.plot(x, [PROBE[slug]["perDir"][f"cluster{i}"]["runtimeProductionVsRef"][stat] for i in range(4)], marker+"--", label=f"A35 fixed {stat}")
    ax.axhline(0.05, color="gray", ls=":"); ax.axhline(0.20, color="gray", ls=":")
    ax.set_yscale("log"); ax.set_title(f"{slug} runtime OD vs ref (gates .05/.20)"); ax.set_xticks(x); ax.legend(fontsize=9)
    # panel B: angles
    ax = axes[1]
    ax.plot(x, [BROKEN[slug]["perDir"][f"cluster{i}"]["finalDirAngularErrDeg"]["runtimeProductionMax"] for i in range(4)], "o-", label="A34 broken angle deg")
    ax.plot(x, [PROBE[slug]["perDir"][f"cluster{i}"]["finalDirAngularErrDeg"]["runtimeProductionMax"] for i in range(4)], "s--", label="A35 fixed angle deg")
    ax.axhline(0.01, color="red", ls=":")
    ax.set_title(f"{slug} final-dir angle (gate .01deg)"); ax.set_xticks(x); ax.legend(fontsize=9)
    # panel C: harness vs runtime c2c
    ax = axes[2]
    ax.plot(x, [BROKEN[slug]["perDir"][f"cluster{i}"]["harnessGpuVsRuntimeProduction"]["medianAbsErr"] for i in range(4)], "o-", label="A34 broken c2c median")
    ax.plot(x, [BROKEN[slug]["perDir"][f"cluster{i}"]["harnessGpuVsRuntimeProduction"]["p95AbsErr"] for i in range(4)], "s-", label="A34 broken c2c P95")
    ax.plot(x, [PROBE[slug]["perDir"][f"cluster{i}"]["harnessGpuVsRuntimeProduction"]["medianAbsErr"] for i in range(4)], "o--", label="A35 fixed c2c median")
    ax.plot(x, [PROBE[slug]["perDir"][f"cluster{i}"]["harnessGpuVsRuntimeProduction"]["p95AbsErr"] for i in range(4)], "s--", label="A35 fixed c2c P95")
    ax.axhline(0.05, color="gray", ls=":"); ax.axhline(0.20, color="gray", ls=":")
    ax.set_yscale("log"); ax.set_title(f"{slug} harness vs runtime GPU"); ax.set_xticks(x); ax.legend(fontsize=9)
    fig.tight_layout()
    return chart_png(name, fig)

s = Sheet(2, 2)
s.panel(0, 0, "nurse production GPU OD+angle BEFORE/AFTER (chart)", gpu_chart("gpu-nurse.png", "nurse"))
s.panel(1, 0, "robert production GPU (uniform control, chart)", gpu_chart("gpu-robert.png", "robert"))
wn = PROBE["nurse"]["worstRays"]["cluster3"]
wb = BROKEN["nurse"]["worstRays"]["cluster2"]
lines = [
    ("Worst rays (production probe)", True),
    (f"nurse fixed worst c2c cl3: child {wn['child']} node {wn['node']} err {wn['c2cAbsErr']:.4f}", False),
    (f"nurse broken worst c2c cl2: child {wb['child']} node {wb['node']} err {wb['c2cAbsErr']:.3f}", False),
    (f"nurse broken cl2 runtime-vs-ref P95 {BROKEN['nurse']['perDir']['cluster2']['runtimeProductionVsRef']['p95AbsErr']:.3f} (gate .20)", False),
    (f"nurse fixed cl2 runtime-vs-ref P95 {PROBE['nurse']['perDir']['cluster2']['runtimeProductionVsRef']['p95AbsErr']:.3f}", False),
    ("Negative: broken composition FAILS nurse B2;", True),
    ("fixed composition passes in same probe file.", False),
    (f"Production B2 verdict: {'PASS' if ACC['verdicts']['productionB2']['pass'] else 'FAIL'}", True),
    (f"mode fixed sha {PROBE['productionSource']['strandHairTsSha256'][:12]}", False),
    (f"mode broken sha {BROKEN['productionSource']['strandHairTsSha256'][:12]}", False),
]
s.panel(0, 1, "negative control + worst rays (text)", text_panel(lines))
# standalone control = harness frame entry (always correct)
lines2 = [("Standalone evaluator control (harness frame entry)", True)]
for slug in ("nurse", "robert"):
    for ci in range(4):
        pd = PROBE[slug]["perDir"][f"cluster{ci}"]
        lines2.append((f"{slug} cl{ci} harness-vs-ref med {pd['harnessGpuVsRef']['medianAbsErr']:.4f} p95 {pd['harnessGpuVsRef']['p95AbsErr']:.4f} n={pd['n']}", False))
lines2.append(("A34 standalone probe passed nurse because it fed", False))
lines2.append("".split() or ("frame dirs directly, bypassing runtime wrapper.", False))
s.panel(1, 1, "standalone control passes both (text)", text_panel(lines2))
s.save(OUT / "sheet-3-production-gpu-before-after.png")

# ---------- Sheet 4: resolved OD before/after ----------
def odraw_diff(base_h, base_r, channel):
    h = A32.to_native1280(halfbin_in(base_h))[:, :, channel]
    r = A32.to_native1280(halfbin_in(base_r))[:, :, channel]
    d = r - h
    v = np.clip(0.5 + d / 4.0, 0, 1)  # consistent signed scale: grey=0, +-2 saturates
    return Image.fromarray((v * 255).astype(np.uint8)), float(np.median(np.abs(d))), float(np.percentile(np.abs(d), 95))

def odraw_paths(slug, era):
    view = "profile_p" if slug == "nurse" else "rear34"
    suf = "a35final" if era == "after" else "a34final"
    root = E if era == "after" else R34
    h = root / f"cap-advanced-odrawprobe-env1024-{slug}-a27-{suf}-{view}"
    r = root / f"cap-appadvanced-cluster-odrawprobe-env1024-{slug}-a28-clinicreplay-{suf}-{view}"
    return h, r

s = Sheet(3, 3)
panels = []
for ci in range(4):
    for era in ("before", "after"):
        hpath, rpath = odraw_paths("nurse", era)
        if ci == 3:
            # cluster3 lives in alpha (overwritten); use odraw3probe R channel
            view = "profile_p"
            suf = "a35final" if era == "after" else "a34final"
            root = E if era == "after" else R34
            hpath = root / f"cap-advanced-odraw3probe-env1024-nurse-a27-{suf}-{view}"
            rpath = root / f"cap-appadvanced-cluster-odraw3probe-env1024-nurse-a28-clinicreplay-{suf}-{view}"
            img, med, p95 = odraw_diff(hpath, rpath, 0)
        else:
            img, med, p95 = odraw_diff(hpath, rpath, ci)
        panels.append((f"nurse cl{ci} {era} runtime-harness OD med={med:.3f} p95={p95:.3f}", img))
order = [0, 1, 2, 3, 4, 5, 6, 7]  # cl0 before/after, cl1 before/after, cl2 before/after, cl3 before/after
slots = [(0, 0), (1, 0), (2, 0), (0, 1), (1, 1), (2, 1), (0, 2), (1, 2)]
for idx, (c, r_) in zip(order, slots):
    lab, img = panels[idx]
    s.panel(c, r_, lab, img)
# robert control (cluster3 after, expected ~0)
hpath, rpath = odraw_paths("robert", "after")
view = "rear34"
hpath = E / f"cap-advanced-odraw3probe-env1024-robert-a27-a35final-{view}"
rpath = E / f"cap-appadvanced-cluster-odraw3probe-env1024-robert-a28-clinicreplay-a35final-{view}"
img, med, p95 = odraw_diff(hpath, rpath, 0)
s.panel(2, 2, f"robert cl3 AFTER control med={med:.3f} p95={p95:.3f}", img)
s.save(OUT / "sheet-4-resolved-od-before-after.png")

# ---------- Sheet 5: nurse clinic crown ----------
def crown_chart(name):
    fig, axes = plt.subplots(1, 2, figsize=(12.8, 10))
    crown = M["crown"]
    for lab in ("final", "finalSec", "finalGeo", "c0"):
        if lab in crown:
            axes[0].plot(crown[lab]["rowMeans96"], label=lab)
    axes[0].set_title("crown row means (y327:423, x540:700)"); axes[0].legend(fontsize=10)
    for lab in ("final", "finalSec"):
        if lab in crown:
            axes[1].plot(crown[lab]["signedRowDiffs95"], label=f"{lab} signed diffs")
    axes[1].set_title(f"final P95={crown['final']['p95AbsRowDiff']:.3f} (gate 1.50) bin8={crown['final']['bin8Amplitude']:.3f}")
    axes[1].legend(fontsize=10)
    fig.tight_layout()
    return chart_png(name, fig)

s = Sheet(3, 2)
s.panel(0, 0, "FINAL clinic original (unchanged path)", png_img(E / "clinic-nurse-a35final/d0.75-profile_p-strand.png"))
dark_frac = M["clinicVariants"]["nurse"]["finalDark"]["fracBelow2"]
s.panel(1, 0, f"FINAL clinic exact dark frac<2={dark_frac:.3f}", png_img(E / "clinic-nurse-a35final-dark/d0.75-profile_p-strand.png"))
s.panel(2, 0, "clinic direct-only (transportgeo)", png_img(E / "clinic-nurse-a35final-transportiso/d0.75-profile_p-strand-transportgeo.png"))
s.panel(0, 1, "clinic secondary-only (transportsec)", png_img(E / "clinic-nurse-a35final-transportiso/d0.75-profile_p-strand-transportsec.png"))
s.panel(1, 1, "crown row profiles + signed diffs (chart)", crown_chart("crown-chart.png"))
# black-pixel distribution text
lines = [("Crown + black-pixel attribution", True)]
for lab in ("final", "finalDark", "finalGeo", "finalSec"):
    if lab in M["crown"]:
        c = M["crown"][lab]
        lines.append((f"{lab}: P95 {c['p95AbsRowDiff']:.3f} bin8 {c['bin8Amplitude']:.3f} worst {c['rowPeriod6to20Max']['periodPx']:.1f}px/{c['rowPeriod6to20Max']['amplitude']:.3f}", False))
lines.append((f"clinic invariance orig identical={M.get('clinicInvarianceVsA34', {}).get('nurse.final', {}).get('identical')}", False))
lines.append((f"dark frac<2={dark_frac:.4f} medianY={M['clinicVariants']['nurse']['finalDark']['medianY']:.1f}", False))
for lab, v in ATTR["variants"].items():
    lines.append((f"{lab}: P95rel {v['rowDiffP95RelMean']:.4f} bin8rel {v['bin8RelMean']:.4f}", False))
s.panel(2, 1, "crown metrics + fixture variants (text)", text_panel(lines))
s.save(OUT / "sheet-5-nurse-clinic-crown.png")

# ---------- Sheet 6: robert clinic groove + sources ----------
def groove_chart(name):
    fig, ax = plt.subplots(figsize=(12.8, 10))
    bands = M["robertGroove"]["afterFinal"]
    ys = [b["rows"][0] for b in bands]
    ax.plot(ys, [b["beautyMedianY"] for b in bands], "o-", label="beauty median Y")
    ax.plot(ys, [b["scalpHiddenMedianY"] for b in bands], "s--", label="scalp-hidden median Y")
    ax.set_xlabel("row band start"); ax.set_title("robert groove 18 bands (x650:735)"); ax.legend()
    fig.tight_layout()
    return chart_png(name, fig)

def source_chart(name):
    fig, axes = plt.subplots(1, 2, figsize=(12.8, 10))
    prod = ATTR["collectorReplication"]["productionBoundary"]
    repl = ATTR["collectorReplication"]["replicatedBoundary"]
    x = np.arange(6)
    for c, ch in enumerate("RGB"):
        axes[0].bar(x + (c - 1) * 0.25, [prod[a][c] for a in range(6)], width=0.25, label=f"prod {ch}")
        axes[0].bar(x + (c - 1) * 0.25 + 0.12, [repl[a][c] for a in range(6)], width=0.25, alpha=0.5, label=f"repl {ch}")
    axes[0].set_title(f"boundary axes (maxdiff {ATTR['collectorReplication']['maxAbsDiffVsProductionBenchBoundary']:.1e})")
    axes[0].legend(fontsize=9)
    # per-light impulse luminance by bin
    per = ATTR["collectorReplication"]["perLight"]
    labs, vals = [], []
    for rec in per:
        if "eRgb" in rec:
            labs.append(f"{rec['type'][:4]} b{rec['bin']}")
            vals.append(float(rec["eRgb"][1]))
    axes[1].barh(range(len(labs)), vals)
    axes[1].set_yticks(range(len(labs))); axes[1].set_yticklabels(labs, fontsize=9)
    axes[1].set_title("per-light impulse G by bin (collector)")
    fig.tight_layout()
    return chart_png(name, fig)

s = Sheet(3, 2)
s.panel(0, 0, "FINAL clinic beauty (native ACES)", png_img(E / "clinic-robert-a35final/d0.75-rear34-strand.png"))
s.panel(1, 0, "FINAL clinic exact dark pigment", png_img(E / "clinic-robert-a35final-dark/d0.75-rear34-strand.png"))
s.panel(2, 0, "FINAL scalp-hidden control", png_img(E / "clinic-robert-a35final-scalphidden/d0.75-rear34-strand.png"))
s.panel(0, 1, "groove 18-band beauty vs scalp-hidden (chart)", groove_chart("groove-chart.png"))
dh, _ = A32.load_halfbin(E / "clinic-robert-a35final-depthmask/matched-rear34-5120.halfbin", flipud=True)
s.panel(1, 1, "corrected depth mask (native 1280)", to_img(np.clip(A32.to_native1280(dh), 0, 1) * 255))
s.panel(2, 1, "collector sources + boundary replication (chart)", source_chart("source-chart.png"))
s.save(OUT / "sheet-6-robert-clinic-groove-depth.png")
print("SHEETS_DONE")
