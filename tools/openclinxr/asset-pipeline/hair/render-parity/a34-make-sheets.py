#!/usr/bin/env python3
"""A34 evidence sheets (max 6, native-res panels, asserted label bounds).
Verdicts on labels are derived from machine-readable artifacts only
(measure-a34.json, acceptance-a34.json, gpu-od-probe.json) — no hardcoded
gate summaries. Depth-mask panels use flipud=True (bottom-origin halfbin),
matching beauty orientation (the A33 sheet-4 inversion is corrected here).
Usage: a34-make-sheets.py EVIDENCE_DIR(r34) R33_DIR R32_DIR STORE_ROOT REPO_ROOT
"""
import glob, importlib.util, json, pathlib, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

E = pathlib.Path(sys.argv[1]); R33 = pathlib.Path(sys.argv[2]); R32 = pathlib.Path(sys.argv[3])
STORE = pathlib.Path(sys.argv[4]); ROOT = pathlib.Path(sys.argv[5])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work" / "sheets"; WORK.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)
M = json.load(open(E / "measure-a34.json"))
ACC = json.load(open(E / "acceptance-a34.json"))
GPU = json.load(open(E / "gpu-od-probe.json"))
SLAB = json.load(open(E / "slab-probe.json"))
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
FONTB = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
def font(sz, bold=False):
    return ImageFont.truetype(FONTB if bold else FONT, sz)

def gate(name):
    return "PASS" if ACC["gates"][name]["pass"] else "FAIL"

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
        im = cv2.imread(str(p)); im = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
        if im.dtype == np.uint16:
            im = (im / 257).astype(np.uint8)
        out[tag] = im
    return out

def measure_png(tag):
    p = E / "work" / "a34measure" / f"{tag}.png"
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
    im = Image.new("RGB", (w, h), (245, 245, 245)); d = ImageDraw.Draw(im); f = font(30); fb = font(30, True)
    y = 30
    for (t, bold) in lines:
        ff = fb if bold else f
        assert d.textlength(t, font=ff) <= w - 40, t
        d.text((24, y), t, fill=(10, 10, 10), font=ff); y += 44
    return im

def lum_rgb(path):
    return A32.load_png_lum(path)[1]

# ---------- C0 (A33) display conversions ----------
c0_images = {}
for slug in ("nurse", "robert"):
    view = "profile_p" if slug == "nurse" else "rear34"
    c0_images[f"{slug}-c0h"] = A32.to_native1280(halfbin_in(
        R33 / f"cap-advanced-a31combined-env1024-{slug}-a27-a33final-{view}"))[:, :, :3]
    c0_images[f"{slug}-c0r"] = A32.to_native1280(halfbin_in(
        R33 / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a33final-{view}"))[:, :, :3]
C0 = display_conv(c0_images)

def vp(slug, variant, who):
    return M["variantPhotometry"][slug][variant][who]["wholeMeanY"]

def g3ratio(slug, who, region=None):
    e = ACC["g3ReportedSeparately"][f"{slug}-{who}VsCyclesStudio"]
    return e["regions"][region]["ratioY"] if region else e["ratioY"]

# ---------- Sheet 1: nurse studio ----------
s = Sheet(3, 3)
s.panel(0, 0, "Cycles studio (verified reference)", to_img(measure_png("nurse-cycles")))
s.panel(1, 0, f"C0=A33 harness denseY={vp('nurse','c0','harness'):.3f}", to_img(C0["nurse-c0h"]))
s.panel(2, 0, f"C0=A33 runtime denseY={vp('nurse','c0','runtime'):.3f}", to_img(C0["nurse-c0r"]))
s.panel(0, 1, f"C1 direct-only harness (frame OD) relY={M['modePhotometry']['nurse']['directOnlyC1']['relDiffY']:+.4f}", to_img(measure_png("nurse-harnessGeo")))
g2n = f"G2 {gate('g2.nurse')} relY={M['G2']['nurse']['combined']['relDiffY']:+.4f} disp={M['G2']['nurse']['combined']['displayMedianAbsDiffDense']:.2f}"
s.panel(1, 1, f"FINAL harness denseY={vp('nurse','final','harness'):.3f} {g2n}", to_img(measure_png("nurse-harness")))
s.panel(2, 1, f"FINAL runtime denseY={vp('nurse','final','runtime'):.3f} G3agg {g3ratio('nurse','runtime'):.3f}", to_img(measure_png("nurse-runtime")))
fin_h = measure_png("nurse-harness").astype(np.float64)
fin_r = measure_png("nurse-runtime").astype(np.float64)
cyc = measure_png("nurse-cycles").astype(np.float64)
s.panel(0, 2, f"FINAL harness upper x3 (550:710,350:470) Y/Cyc={g3ratio('nurse','harness','upper'):.3f}", crop_nearest(fin_h, (550, 710, 350, 470), 3), fit="centre")
s.panel(1, 2, "Cycles upper x3 (same box)", crop_nearest(cyc, (550, 710, 350, 470), 3), fit="centre")
s.panel(2, 2, f"FINAL runtime hanging x3 (600:760,700:820) Y/Cyc={g3ratio('nurse','runtime','hanging'):.3f}", crop_nearest(fin_r, (600, 760, 700, 820), 3), fit="centre")
s.save(OUT / "sheet-1-nurse-studio.png")

# ---------- Sheet 2: robert studio ----------
s = Sheet(3, 3)
s.panel(0, 0, "Cycles studio (verified reference)", to_img(measure_png("robert-cycles")))
s.panel(1, 0, f"C0=A33 harness denseY={vp('robert','c0','harness'):.3f}", to_img(C0["robert-c0h"]))
s.panel(2, 0, f"C0=A33 runtime denseY={vp('robert','c0','runtime'):.3f}", to_img(C0["robert-c0r"]))
s.panel(0, 1, f"C1 direct-only harness relY={M['modePhotometry']['robert']['directOnlyC1']['relDiffY']:+.4f}", to_img(measure_png("robert-harnessGeo")))
g2r = f"G2 {gate('g2.robert')} relY={M['G2']['robert']['combined']['relDiffY']:+.4f} disp={M['G2']['robert']['combined']['displayMedianAbsDiffDense']:.2f}"
s.panel(1, 1, f"FINAL harness denseY={vp('robert','final','harness'):.3f} {g2r}", to_img(measure_png("robert-harness")))
s.panel(2, 1, f"FINAL runtime denseY={vp('robert','final','runtime'):.3f} G3agg {g3ratio('robert','runtime'):.3f}", to_img(measure_png("robert-runtime")))
fin_h = measure_png("robert-harness").astype(np.float64)
fin_r = measure_png("robert-runtime").astype(np.float64)
cyc = measure_png("robert-cycles").astype(np.float64)
s.panel(0, 2, f"FINAL harness whorl x3 (620:760,380:500) Y/Cyc={g3ratio('robert','harness','whorl'):.3f}", crop_nearest(fin_h, (620, 760, 380, 500), 3), fit="centre")
s.panel(1, 2, "Cycles whorl x3 (same box)", crop_nearest(cyc, (620, 760, 380, 500), 3), fit="centre")
s.panel(2, 2, f"FINAL runtime lower x3 (580:720,560:680) Y/Cyc={g3ratio('robert','runtime','lower'):.3f}", crop_nearest(fin_r, (580, 720, 560, 680), 3), fit="centre")
s.save(OUT / "sheet-2-robert-studio.png")

# ---------- Sheet 3: direct / secondary / combined + signed residuals ----------
def residual_img(slug, who):
    view = "profile_p" if slug == "nurse" else "rear34"
    base = E / f"cap-advanced-a31geometric-env1024-{slug}-a27-a34final-{view}" if who == "harness" else \
        E / f"cap-appadvanced-cluster-a31geometric-env1024-{slug}-a28-clinicreplay-a34final-{view}"
    baseS = E / f"cap-advanced-a31secondary-env1024-{slug}-a27-a34final-{view}" if who == "harness" else \
        E / f"cap-appadvanced-cluster-a31secondary-env1024-{slug}-a28-clinicreplay-a34final-{view}"
    baseC = E / f"cap-advanced-a31combined-env1024-{slug}-a27-a34final-{view}" if who == "harness" else \
        E / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a34final-{view}"
    g = A32.to_native1280(halfbin_in(base))[:, :, :3]
    sec = A32.to_native1280(halfbin_in(baseS))[:, :, :3]
    comb = A32.to_native1280(halfbin_in(baseC))[:, :, :3]
    d = comb - (g + sec)
    v = np.clip(0.5 + d * 4.0, 0, 1)
    return Image.fromarray((v * 255).astype(np.uint8))

s = Sheet(3, 3)
for row, slug in enumerate(("nurse", "robert")):
    s.panel(0, row, f"{slug} harness DIRECT-only (C1) relYvsRuntime={M['modePhotometry'][slug]['directOnlyC1']['relDiffY']:+.4f}", to_img(measure_png(f"{slug}-harnessGeo")))
    s.panel(1, row, f"{slug} harness SECONDARY-only relY={M['modePhotometry'][slug]['secondaryOnly']['relDiffY']:+.5f}", to_img(measure_png(f"{slug}-harnessSec")))
    s.panel(2, row, f"{slug} harness COMBINED (final) {gate('g2.'+slug)}", to_img(measure_png(f"{slug}-harness")))
add_n = M["modePhotometry"]["nurse"]["additiveReconstruction"]["harness"]["Y"]["relDiff"]
add_r = M["modePhotometry"]["robert"]["additiveReconstruction"]["runtime"]["Y"]["relDiff"]
s.panel(0, 2, f"nurse harness comb-(geo+sec) signed resid (x4, grey=.5) addY={add_n:+.2e}", residual_img("nurse", "harness"))
s.panel(1, 2, f"robert runtime comb-(geo+sec) signed resid addY={add_r:+.2e}", residual_img("robert", "runtime"))
# harness-vs-runtime combined signed residual (nurse)
def c2c_resid(slug):
    view = "profile_p" if slug == "nurse" else "rear34"
    h = A32.to_native1280(halfbin_in(E / f"cap-advanced-a31combined-env1024-{slug}-a27-a34final-{view}"))[:, :, :3]
    r = A32.to_native1280(halfbin_in(E / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a34final-{view}"))[:, :, :3]
    v = np.clip(0.5 + (r - h) * 4.0, 0, 1)
    return Image.fromarray((v * 255).astype(np.uint8))
s.panel(2, 2, f"nurse runtime-harness combined signed resid (x4) G2disp={M['G2']['nurse']['combined']['displayMedianAbsDiffDense']:.2f}", c2c_resid("nurse"))
s.save(OUT / "sheet-3-direct-secondary-combined.png")

# ---------- Sheet 4: density + GPU OD + resolved OD + worst rays + slab ----------
def density_slice(slug, who):
    meta = json.load(open(E / "density-slices" / "meta.json"))[f"{slug}-{who}"]
    g = meta["grid"]
    kap = np.fromfile(meta["file"], dtype=np.float32).reshape(g["nz"], g["ny"], g["nx"])
    zi = g["nz"] // 2
    sl = kap[zi]
    fig, ax = plt.subplots(figsize=(12.32, 9.52))
    im = ax.imshow(np.log1p(sl), origin="lower", aspect="equal", cmap="viridis",
                   extent=[g["min"][0] * 1000, (g["min"][0] + g["nx"] * g["cell"]) * 1000,
                           g["min"][1] * 1000, (g["min"][1] + g["ny"] * g["cell"]) * 1000])
    ax.set_xlabel("frame x (mm)"); ax.set_ylabel("frame y (mm)")
    zmm = (g["min"][2] + zi * g["cell"]) * 1000
    ax.set_title(f"{slug} {who} kappa slice z={zmm:.0f}mm (log1p, 1/m) grid {g['nx']}x{g['ny']}x{g['nz']} cell {g['cell']*1000:.0f}mm")
    cb = fig.colorbar(im, ax=ax, shrink=0.85)
    cb.set_label("log1p(kappa [1/m])")
    fig.tight_layout()
    return chart_png(f"density-{slug}-{who}.png", fig)

def gpu_chart(name):
    fig, axes = plt.subplots(2, 1, figsize=(12.32, 9.52))
    for ax, slug in zip(axes, ("nurse", "robert")):
        x = np.arange(4)
        for off, key, lab in ((-0.27, "harnessGpuVsRef", "harness GPU vs ref"),
                              (0.0, "runtimeGpuVsRef", "runtime GPU vs ref"),
                              (0.27, "harnessGpuVsRuntimeGpu", "harness vs runtime GPU")):
            med = [GPU[slug]["perDir"][f"cluster{i}"][key]["medianAbsErr"] for i in range(4)]
            p95 = [GPU[slug]["perDir"][f"cluster{i}"][key]["p95AbsErr"] for i in range(4)]
            ax.bar(x + off, med, 0.2, label=f"{lab} median")
            ax.bar(x + off, p95, 0.2, alpha=0.45, label=f"{lab} P95")
        ax.axhline(0.05, color="red", ls="--", lw=1.2, label="median gate 0.05")
        ax.axhline(0.20, color="darkred", ls=":", lw=1.2, label="P95 gate 0.20")
        ax.set_xticks(x); ax.set_xticklabels([f"cluster{i}" for i in range(4)], fontsize=11)
        ax.set_yscale("log"); ax.set_ylim(1e-5, 1.0)
        ax.set_title(f"{slug}: matched GPU OD vs independent reference (n=12,800/dir)")
        ax.set_ylabel("abs OD error"); ax.grid(True, alpha=0.3, axis="y"); ax.legend(fontsize=9, ncol=2)
    fig.tight_layout()
    return chart_png(name, fig)

def od_img(capdir, chan=0):
    a = A32.to_native1280(halfbin_in(capdir))[:, :, chan]
    v = np.sqrt(np.clip(a, 0, None) / 25.0)
    return Image.fromarray((np.clip(v, 0, 1) * 255).astype(np.uint8))

def od_err_img(slug):
    view = "profile_p" if slug == "nurse" else "rear34"
    h = A32.to_native1280(halfbin_in(E / f"cap-advanced-odrawprobe-env1024-{slug}-a27-a34final-{view}"))[:, :, 0]
    r = A32.to_native1280(halfbin_in(E / f"cap-appadvanced-cluster-odrawprobe-env1024-{slug}-a28-clinicreplay-a34final-{view}"))[:, :, 0]
    v = np.clip(np.abs(r - h) / 5.0, 0, 1)
    return Image.fromarray((v * 255).astype(np.uint8))

s = Sheet(3, 3)
s.panel(0, 0, "nurse harness frame density slice (log kappa)", density_slice("nurse", "harness"))
s.panel(1, 0, "nurse runtime frame density slice (same slice)", density_slice("nurse", "runtime"))
s.panel(2, 0, f"matched GPU OD gates {gate('b2gpu.nurse.cluster0.harnessVsRef')}/{gate('b2gpu.nurse.cluster0.harnessVsRuntime')} (chart)", gpu_chart("gpu-chart.png"))
s.panel(0, 1, "resolved GPU OD nurse cluster0 harness (sqrt/5)", od_img(E / "cap-advanced-odrawprobe-env1024-nurse-a27-a34final-profile_p", 0))
s.panel(1, 1, f"resolved |OD diff| nurse cl0 med={M['rawOdProbes']['nurse']['perDir']['cluster0']['medianAbsErrGpuC2C']:.3f}", od_err_img("nurse"))
s.panel(2, 1, f"resolved |OD diff| robert cl0 med={M['rawOdProbes']['robert']['perDir']['cluster0']['medianAbsErrGpuC2C']:.3f}", od_err_img("robert"))
worst_lines = [("worst matched rays (GPU c2c)", True)]
for slug in ("nurse", "robert"):
    for ci in range(4):
        w = GPU[slug]["worstRays"][f"cluster{ci}"]
        worst_lines.append((f"{slug} cl{ci} child{w['child']} node{w['node']} err={w['c2cAbsErr']:.3f}", False))
        worst_lines.append((f"  H={w['harnessGpuOd']:.2f} R={w['runtimeGpuOd']:.2f} refH={w['harnessRefOd']:.2f}", False))
worst_lines.append((f"slab max err {SLAB['globalMaxAbsErr']:.1e} (gate 1e-5) {gate('fixtures.constant')}", False))
s.panel(0, 2, "worst-ray evidence + slab preservation", text_panel(worst_lines))
s.panel(1, 2, "robert harness frame density slice (log kappa)", density_slice("robert", "harness"))
s.panel(2, 2, "robert runtime frame density slice (same slice)", density_slice("robert", "runtime"))
s.save(OUT / "sheet-4-density-gpu-od.png")

# ---------- Sheet 5: nurse clinic orig/dark + crown + spectra + black ----------
def crown_chart(name):
    fig, axes = plt.subplots(2, 1, figsize=(12.32, 9.52))
    for label, col in (("a32Orig", "#444444"), ("c0", "#d4820a"), ("final", "#1a7a1a"), ("finalDark", "#7a1a1a")):
        path = {"a32Orig": R32 / "clinic-nurse-a32/d0.75-profile_p-strand.png",
                "c0": R33 / "clinic-nurse-a33final/d0.75-profile_p-strand.png",
                "final": E / "clinic-nurse-a34final/d0.75-profile_p-strand.png",
                "finalDark": E / "clinic-nurse-a34final-dark/d0.75-profile_p-strand.png"}[label]
        L, _ = A32.load_png_lum(path)
        d = np.diff(L[327:423, 540:700].mean(axis=1))
        axes[0].plot(d, label=label, color=col, lw=1.1)
    axes[0].set_title("Nurse crown row-mean differences d (95 values, x540:700 y327:423)")
    axes[0].set_xlabel("row difference index"); axes[0].set_ylabel("display Y diff (0-255)")
    axes[0].grid(True, alpha=0.3); axes[0].legend(loc="upper right", fontsize=10)
    labels = ["a32Orig", "c0", "final", "c0Dark", "finalDark", "a31Dark"]
    p95 = [M["crown"][l]["p95AbsRowDiff"] for l in labels]
    bin8 = [M["crown"][l]["bin8Amplitude"] for l in labels]
    x = np.arange(len(labels))
    axes[1].bar(x - 0.2, p95, 0.4, label="P95 |d| (limits orig 1.50 dark 3.75)")
    axes[1].bar(x + 0.2, bin8, 0.4, label="bin-8 amplitude (limits orig 0.40 dark 0.70)")
    axes[1].axhline(1.50, color="red", ls="--", lw=1.1)
    axes[1].set_xticks(x); axes[1].set_xticklabels(labels, fontsize=10)
    axes[1].set_title(f"crown gates per variant (orig {gate('crown.original')}, dark {gate('crown.dark')})")
    axes[1].set_ylabel("display levels"); axes[1].grid(True, alpha=0.3, axis="y"); axes[1].legend(fontsize=10)
    fig.tight_layout()
    return chart_png(name, fig)

def black_chart(name):
    # Dense domain from corrected depth mask (bottom-origin -> flipud).
    dh, _ = A32.load_halfbin(E / "clinic-nurse-a34final-depthmask/matched-profile_p-5120.halfbin", flipud=True)
    depth = np.clip(A32.to_native1280(dh)[:, :, 0], 0, 1)
    dom = depth >= 0.98
    fig, ax = plt.subplots(figsize=(12.32, 9.52))
    for label, path in (("final orig", E / "clinic-nurse-a34final/d0.75-profile_p-strand.png"),
                        ("final dark", E / "clinic-nurse-a34final-dark/d0.75-profile_p-strand.png")):
        L, _ = A32.load_png_lum(path)
        ax.hist(L[dom], bins=np.arange(0, 257, 4), alpha=0.55, label=label, density=True)
    ax.set_xlabel("displayed Y (0-255)"); ax.set_ylabel("density (dense depth domain)")
    bo = ACC["clinicDenseBlackWhite"]["nurse.final"]["fracBelow2"]
    bd = ACC["clinicDenseBlackWhite"]["nurse.finalDark"]["fracBelow2"]
    ax.set_title(f"nurse clinic displayed Y on corrected-dense domain: frac<2 orig={bo:.4f} dark={bd:.4f}")
    ax.set_xlim(0, 255); ax.grid(True, alpha=0.3, axis="y"); ax.legend(fontsize=12)
    ax.axvline(2, color="red", ls="--", lw=1.2, label="Y=2")
    fig.tight_layout()
    return chart_png(name, fig)

s = Sheet(3, 3)
s.panel(0, 0, "FINAL clinic original pigment", png_img(E / "clinic-nurse-a34final/d0.75-profile_p-strand.png"))
s.panel(1, 0, f"FINAL clinic exact dark (frac<2={ACC['clinicDenseBlackWhite']['nurse.finalDark']['fracBelow2']:.3f})", png_img(E / "clinic-nurse-a34final-dark/d0.75-profile_p-strand.png"))
s.panel(2, 0, "C0=A33 clinic original (control)", png_img(R33 / "clinic-nurse-a33final/d0.75-profile_p-strand.png"))
arr_o = lum_rgb(E / "clinic-nurse-a34final/d0.75-profile_p-strand.png").astype(np.float64)
arr_d = lum_rgb(E / "clinic-nurse-a34final-dark/d0.75-profile_p-strand.png").astype(np.float64)
arr_c0 = lum_rgb(R33 / "clinic-nurse-a33final/d0.75-profile_p-strand.png").astype(np.float64)
cg = M["crownGate"]["original"]
s.panel(0, 1, f"FINAL crown x3 orig P95={cg['p95']:.2f} (lim {cg['p95Limit']}) {gate('crown.original')}", crop_nearest(arr_o, (540, 700, 327, 423), 3), fit="centre")
cgd = M["crownGate"]["dark"]
s.panel(1, 1, f"FINAL crown x3 dark P95={cgd['p95']:.2f} (lim {cgd['p95Limit']}) {gate('crown.dark')}", crop_nearest(arr_d, (540, 700, 327, 423), 3), fit="centre")
s.panel(2, 1, "C0 crown x3 orig (same box)", crop_nearest(arr_c0, (540, 700, 327, 423), 3), fit="centre")
s.panel(0, 2, "crown row-diffs + gate bars (from measure)", crown_chart("crown-chart.png"))
s.panel(1, 2, "displayed-Y distribution on corrected-dense domain", black_chart("black-chart.png"))
s.panel(2, 2, "clinic medians (corrected dense domain)", text_panel([
    ("nurse clinic median Y", True),
    (f"orig final={M['clinicVariants']['nurse']['final']['medianY']:.1f} C0={M['clinicVariants']['nurse']['c0']['medianY']:.1f}", False),
    (f"dark final={M['clinicVariants']['nurse']['finalDark']['medianY']:.1f} frac<2={ACC['clinicDenseBlackWhite']['nurse.finalDark']['fracBelow2']:.4f}", False),
    (f"orig frac>205={M['clinicVariants']['nurse']['final']['fracAbove205']:.3f}", False),
    (f"crown orig P95={cg['p95']:.3f} bin8={cg['bin8']:.3f} {gate('crown.original')}", False),
    (f"crown dark P95={cgd['p95']:.3f} bin8={cgd['bin8']:.3f} {gate('crown.dark')}", False),
    (f"direct-only crown P95={M['crown']['finalGeo']['p95AbsRowDiff']:.3f}", False),
    (f"secondary-only crown P95={M['crown']['finalSec']['p95AbsRowDiff']:.3f}", False),
]))
s.save(OUT / "sheet-5-nurse-clinic-crown.png")

# ---------- Sheet 6: robert clinic + groove + correctly oriented depth ----------
def depth_mask_img(slug):
    # CORRECT orientation: halfbin is bottom-origin -> flipud (A33 sheet bug).
    view = "profile_p" if slug == "nurse" else "rear34"
    a = A32.load_halfbin(E / f"clinic-{slug}-a34final-depthmask/matched-{view}-5120.halfbin", flipud=True)[0]
    a = A32.to_native1280(a)[:, :, 0]
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))

def groove_chart(name):
    fig, axes = plt.subplots(1, 2, figsize=(12.32, 9.52))
    before = M["robertGroove"]["beforeA32"]; after = M["robertGroove"]["afterFinal"]
    ys = [b["rows"][0] for b in after]
    axes[0].plot(ys, [b["hairOnlyCoverageMean"] for b in before], "o-", label="hair-only cov A32")
    axes[0].plot(ys, [b["hairOnlyCoverageMean"] for b in after], "s-", label="hair-only cov FINAL")
    axes[0].plot(ys, [b["correctedDepthCoverageMean"] for b in after], "^-", label="corrected depth cov FINAL")
    axes[0].set_xlabel("band start row y (x650:735)"); axes[0].set_ylabel("mean coverage")
    axes[0].set_title("Robert groove coverage (18 bands)"); axes[0].grid(True, alpha=0.3); axes[0].legend(fontsize=10)
    axes[0].set_ylim(0.55, 1.0)
    axes[1].plot(ys, [b["beautyMedianY"] for b in before], "o-", label="beauty median A32")
    axes[1].plot(ys, [b["beautyMedianY"] for b in after], "s-", label="beauty median FINAL")
    axes[1].plot(ys, [b["scalpHiddenMedianY"] for b in after], "^-", label="scalp-hidden FINAL")
    axes[1].set_xlabel("band start row y (x650:735)"); axes[1].set_ylabel("median display Y")
    axes[1].set_title("Robert groove brightness"); axes[1].grid(True, alpha=0.3); axes[1].legend(fontsize=10)
    fig.tight_layout()
    return chart_png(name, fig)

s = Sheet(3, 3)
s.panel(0, 0, "FINAL clinic beauty (native ACES)", png_img(E / "clinic-robert-a34final/d0.75-rear34-strand.png"))
s.panel(1, 0, "FINAL clinic exact dark pigment", png_img(E / "clinic-robert-a34final-dark/d0.75-rear34-strand.png"))
s.panel(2, 0, "FINAL scalp-hidden control", png_img(E / "clinic-robert-a34final-scalphidden/d0.75-rear34-strand.png"))
s.panel(0, 1, "corrected depth mask (flipud: beauty-aligned)", depth_mask_img("robert"))
arr_r = lum_rgb(E / "clinic-robert-a34final/d0.75-rear34-strand.png").astype(np.float64)
arr_h = lum_rgb(E / "clinic-robert-a34final-scalphidden/d0.75-rear34-strand.png").astype(np.float64)
s.panel(1, 1, "FINAL nape/groove crop x6 (650:735,610:700)", crop_nearest(arr_r, (650, 735, 610, 700), 6), fit="centre")
s.panel(2, 1, "scalp-hidden groove crop x6 (same box)", crop_nearest(arr_h, (650, 735, 610, 700), 6), fit="centre")
s.panel(0, 2, "groove 18-band coverage + brightness", groove_chart("groove-chart.png"))
after = M["robertGroove"]["afterFinal"]
b1 = after[0]; b11 = after[10]
s.panel(1, 2, "groove trough numbers (from measure)", text_panel([
    ("Robert groove x650:735", True),
    (f"band610 cov={b1['hairOnlyCoverageMean']:.3f} Y={b1['beautyMedianY']:.1f}", False),
    (f"band660 cov={b11['hairOnlyCoverageMean']:.3f} Y={b11['beautyMedianY']:.1f} scalpHid={b11['scalpHiddenMedianY']:.1f}", False),
    (f"depth-cov band660={b11['correctedDepthCoverageMean']:.3f}", False),
    (f"clinic orig median={M['clinicVariants']['robert']['final']['medianY']:.1f} frac>205={M['clinicVariants']['robert']['final']['fracAbove205']:.3f}", False),
    (f"clinic dark median={M['clinicVariants']['robert']['finalDark']['medianY']:.1f}", False),
    ("trough unchanged by transport (Stage D)", False),
]))
c0r = lum_rgb(R33 / "clinic-robert-a33final/d0.75-rear34-strand.png").astype(np.float64)
s.panel(2, 2, "C0=A33 clinic beauty (control)", crop_nearest(c0r, (650, 735, 610, 700), 6), fit="centre")
s.save(OUT / "sheet-6-robert-clinic-groove-depth.png")

print("SHEETS_DONE", len(list(OUT.glob("*.png"))))
for p in sorted(OUT.glob("*.png")):
    print("SHEET:", p.resolve())
