#!/usr/bin/env python3
"""A33 evidence sheets (max 6, native-res panels, asserted label bounds).
Usage: a33-make-sheets.py EVIDENCE_DIR(r33) R32_DIR STORE_ROOT REPO_ROOT
"""
import glob, importlib.util, json, math, pathlib, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

E = pathlib.Path(sys.argv[1]); R32 = pathlib.Path(sys.argv[2]); STORE = pathlib.Path(sys.argv[3]); ROOT = pathlib.Path(sys.argv[4])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work" / "sheets"; WORK.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)
M = json.load(open(E / "measure-a33.json"))
ODD = json.load(open(E / "od-diagnostic.json"))
SLAB = json.load(open(E / "slab-probe.json"))
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
FONTB = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
def font(sz, bold=False):
    return ImageFont.truetype(FONTB if bold else FONT, sz)

def halfbin_in(capdir):
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    assert fs, capdir
    return A32.load_halfbin(fs[0])[0]

def display_conv(images):
    """images: dict tag->linear RGB array. Returns dict tag->display PNG path (1280)."""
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

def load_variant_display(slug):
    view = "profile_p" if slug == "nurse" else "rear34"
    caps = {
        "b0h": R32 / f"cap-advanced-a31combined-env1024-{slug}-a27-a32-{view}",
        "b0r": R32 / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a32-{view}",
        "b1h": E / f"cap-advanced-a31combined-env1024-{slug}-a27-a33b1-{view}",
        "b1r": E / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a33b1-{view}",
    }
    images = {f"{slug}-{k}": A32.to_native1280(halfbin_in(v))[:, :, :3] for k, v in caps.items()}
    # cycles studio
    spec_rc = importlib.util.spec_from_file_location("reference_cache", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
    rc = importlib.util.module_from_spec(spec_rc); spec_rc.loader.exec_module(rc)
    entry = rc.lookup(str(STORE / "reference-cache"), rc.build_record(str(STORE), slug, view))
    seeds = [A32.load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
    images[f"{slug}-cycles"] = A32.gauss15_downsample(sum(seeds) / len(seeds), 4)
    # final from measure display PNGs if present else convert
    fin = {}
    for who, tag in (("harness", "hComb"), ("runtime", "rComb")):
        p = E / "work" / "a33measure" / f"{slug}-{who}.png"
        if p.exists():
            im = cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2RGB)
            fin[f"{slug}-final{who[0]}"] = im if im.dtype == np.uint8 else (im / 257).astype(np.uint8)
    disp = display_conv(images)
    disp.update(fin)
    return disp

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
        # label bounds assert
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
        else:  # centre at native crop pixels on black
            bg = Image.new("RGB", (self.pW, self.pH), (0, 0, 0))
            bg.paste(im, ((self.pW - im.size[0]) // 2, (self.pH - im.size[1]) // 2))
            self.im.paste(bg, (x, y))
        self.d.rectangle([x, y, x + self.pW - 1, y + self.pH - 1], outline=(120, 120, 120))
    def save(self, path):
        assert all(p.exists() and p.stat().st_size > 0 for p in [pathlib.Path(path).parent])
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

def lum_png_arr(path):
    L, rgb = A32.load_png_lum(path)
    return rgb

# ---------- display images ----------
disp_n = load_variant_display("nurse")
disp_r = load_variant_display("robert")
def vp(slug, variant, who):
    return M["variantPhotometry"][slug][variant][who]["wholeMeanY"]

# ---------- Sheet 1: nurse studio ----------
s = Sheet(3, 3)
s.panel(0, 0, f"Cycles studio (reference)", to_img(disp_n["nurse-cycles"]))
s.panel(1, 0, f"B0 harness  denseY={vp('nurse','b0','harness'):.3f}", to_img(disp_n["nurse-b0h"]))
s.panel(2, 0, f"B0 runtime  denseY={vp('nurse','b0','runtime'):.3f}", to_img(disp_n["nurse-b0r"]))
s.panel(0, 1, f"B1 traversal-only harness  Y={vp('nurse','b1','harness'):.3f}", to_img(disp_n["nurse-b1h"]))
s.panel(1, 1, f"B1 traversal-only runtime  Y={vp('nurse','b1','runtime'):.3f}", to_img(disp_n["nurse-b1r"]))
s.panel(2, 1, f"FINAL harness  Y={vp('nurse','final','harness'):.3f}", to_img(disp_n["nurse-finalh"]))
s.panel(0, 2, f"FINAL runtime  Y={vp('nurse','final','runtime'):.3f}", to_img(disp_n["nurse-finalr"]))
fin_n = disp_n["nurse-finalh"].astype(np.float64)
s.panel(1, 2, "FINAL harness crown crop x4 NEAREST (540:700,327:423)", crop_nearest(fin_n, (540, 700, 327, 423), 4), fit="centre")
b0_n = disp_n["nurse-b0h"].astype(np.float64)
s.panel(2, 2, "B0 harness crown crop x4 NEAREST (same box)", crop_nearest(b0_n, (540, 700, 327, 423), 4), fit="centre")
s.save(OUT / "sheet-1-nurse-studio-b0-b1-final.png")

# ---------- Sheet 2: robert studio ----------
s = Sheet(3, 3)
s.panel(0, 0, "Cycles studio (reference)", to_img(disp_r["robert-cycles"]))
s.panel(1, 0, f"B0 harness  denseY={vp('robert','b0','harness'):.3f}", to_img(disp_r["robert-b0h"]))
s.panel(2, 0, f"B0 runtime  denseY={vp('robert','b0','runtime'):.3f}", to_img(disp_r["robert-b0r"]))
s.panel(0, 1, f"B1 traversal-only harness  Y={vp('robert','b1','harness'):.3f}", to_img(disp_r["robert-b1h"]))
s.panel(1, 1, f"B1 traversal-only runtime  Y={vp('robert','b1','runtime'):.3f}", to_img(disp_r["robert-b1r"]))
s.panel(2, 1, f"FINAL harness  Y={vp('robert','final','harness'):.3f}", to_img(disp_r["robert-finalh"]))
s.panel(0, 2, f"FINAL runtime  Y={vp('robert','final','runtime'):.3f}", to_img(disp_r["robert-finalr"]))
fin_r = disp_r["robert-finalh"].astype(np.float64)
s.panel(1, 2, "FINAL harness whorl crop x4 NEAREST (620:760,380:500)", crop_nearest(fin_r, (620, 760, 380, 500), 4), fit="centre")
s.panel(2, 2, "Cycles whorl crop x4 NEAREST (same box)", crop_nearest(disp_r["robert-cycles"].astype(np.float64), (620, 760, 380, 500), 4), fit="centre")
s.save(OUT / "sheet-2-robert-studio-b0-b1-final.png")

# ---------- charts ----------
def crown_chart(name):
    fig, axes = plt.subplots(2, 1, figsize=(12.32, 9.52))
    for label, col in (("a32Orig", "#444444"), ("b1", "#d4820a"), ("final", "#1a7a1a"), ("finalDark", "#7a1a1a")):
        L, _ = A32.load_png_lum(pathlib.Path({
            "a32Orig": R32 / "clinic-nurse-a32/d0.75-profile_p-strand.png",
            "b1": E / "clinic-nurse-a33b1/d0.75-profile_p-strand.png",
            "final": E / "clinic-nurse-a33final/d0.75-profile_p-strand.png",
            "finalDark": E / "clinic-nurse-a33final-dark/d0.75-profile_p-strand.png"}[label]))
        reg = L[327:423, 540:700]
        d = np.diff(reg.mean(axis=1))
        axes[0].plot(d, label=label, color=col, lw=1.1)
    axes[0].set_title("Nurse crown: consecutive row-mean differences d (95 values)")
    axes[0].set_xlabel("row difference index"); axes[0].set_ylabel("display Y diff (0-255)")
    axes[0].grid(True, alpha=0.3); axes[0].legend(loc="upper right", fontsize=10)
    labels = ["a32Orig", "b1", "final", "finalDark", "a31Dark", "b1Dark"]
    p95 = [M["crown"][l]["p95AbsRowDiff"] for l in labels]
    bin8 = [M["crown"][l]["bin8Amplitude"] for l in labels]
    x = np.arange(len(labels))
    axes[1].bar(x - 0.2, p95, 0.4, label="P95 |d| (limits: orig 1.50, dark 3.75)")
    axes[1].bar(x + 0.2, bin8, 0.4, label="bin-8 amplitude (limits: orig 0.40, dark 0.70)")
    axes[1].set_xticks(x); axes[1].set_xticklabels(labels, fontsize=10)
    axes[1].set_title("Crown gates per variant")
    axes[1].set_ylabel("display levels"); axes[1].grid(True, alpha=0.3, axis="y"); axes[1].legend(fontsize=10)
    fig.tight_layout()
    return chart_png(name, fig)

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

def od_chart(name):
    fig, axes = plt.subplots(2, 2, figsize=(12.32, 9.52))
    for ax, slug in zip(axes[0], ("nurse", "robert")):
        dirs = [f"cluster{i}" for i in range(4)]
        med = [ODD[slug]["perDir"][d]["harnessSharedVsCanonicalFine32"]["medianAbsErr"] for d in dirs]
        p95 = [ODD[slug]["perDir"][d]["harnessSharedVsCanonicalFine32"]["p95AbsErr"] for d in dirs]
        b0 = [ODD[slug]["perDir"][d]["b0VsCanonicalFine32"]["medianAbsErr"] for d in dirs]
        x = np.arange(4)
        ax.bar(x - 0.25, med, 0.25, label="shared median (harness)")
        ax.bar(x, p95, 0.25, label="shared P95 (harness)")
        ax.bar(x + 0.25, b0, 0.25, label="B0 nearest median")
        ax.axhline(0.05, color="red", ls="--", lw=1.2, label="median gate 0.05")
        ax.axhline(0.20, color="darkred", ls=":", lw=1.2, label="P95 gate 0.20")
        ax.set_xticks(x); ax.set_xticklabels(dirs, fontsize=9)
        ax.set_title(f"{slug}: shared(harness) vs fine h/32")
        ax.set_ylabel("abs OD error"); ax.grid(True, alpha=0.3, axis="y"); ax.legend(fontsize=8)
        ax.set_yscale("log")
    for ax, slug in zip(axes[1], ("nurse", "robert")):
        dirs = [f"cluster{i}" for i in range(4)]
        med = [ODD[slug]["perDir"][d]["runtimeSharedVsRuntimeFine32"]["medianAbsErr"] for d in dirs]
        p95 = [ODD[slug]["perDir"][d]["runtimeSharedVsRuntimeFine32"]["p95AbsErr"] for d in dirs]
        c2c = [ODD[slug]["perDir"][d]["consumerToConsumerRuntimeSharedVsHarnessShared"]["medianAbsErr"] for d in dirs]
        x = np.arange(4)
        ax.bar(x - 0.25, med, 0.25, label="runtime shared median")
        ax.bar(x, p95, 0.25, label="runtime shared P95")
        ax.bar(x + 0.25, c2c, 0.25, label="consumer-to-consumer median (field-frame)")
        ax.axhline(0.05, color="red", ls="--", lw=1.2, label="median gate 0.05")
        ax.axhline(0.20, color="darkred", ls=":", lw=1.2, label="P95 gate 0.20")
        ax.set_xticks(x); ax.set_xticklabels(dirs, fontsize=9)
        ax.set_title(f"{slug}: runtime-field shared vs its fine h/32")
        ax.set_ylabel("abs OD error"); ax.grid(True, alpha=0.3, axis="y"); ax.legend(fontsize=8)
        ax.set_yscale("log")
    fig.tight_layout()
    return chart_png(name, fig)

def slab_chart(name):
    fig, ax = plt.subplots(figsize=(12.32, 9.52))
    for axname in ("+X", "-X", "+Y", "-Y", "+Z", "-Z"):
        cells = SLAB["axes"][axname]["cells"]
        j = [c["jFromFace"] for c in cells]
        exp6 = [c["expectedSixDirectionMean"] for c in cells]
        meas = [c["measuredSixDirectionMean"] for c in cells]
        ax.plot(j, exp6, "o-", label=f"expected {axname}")
        ax.plot(j, meas, "x--", label=f"measured {axname}")
    ax.set_xlabel("cell j from illuminated face"); ax.set_ylabel("six-direction mean radiance")
    ax.set_title(f"B1 slab (kappa=100, h=0.01): max abs err {SLAB['globalMaxAbsErr']:.2e} (gate 1e-5), energy imbalance <=1e-15")
    ax.grid(True, alpha=0.3); ax.legend(fontsize=9, ncol=3)
    fig.tight_layout()
    return chart_png(name, fig)

# ---------- Sheet 3: nurse clinic ----------
s = Sheet(3, 3)
s.panel(0, 0, "FINAL clinic original pigment (native ACES)", png_img(E / "clinic-nurse-a33final/d0.75-profile_p-strand.png"))
s.panel(1, 0, "FINAL clinic exact dark pigment", png_img(E / "clinic-nurse-a33final-dark/d0.75-profile_p-strand.png"))
s.panel(2, 0, "B0 clinic original (A32 control)", png_img(R32 / "clinic-nurse-a32/d0.75-profile_p-strand.png"))
arr_final = lum_png_arr(E / "clinic-nurse-a33final/d0.75-profile_p-strand.png")
arr_dark = lum_png_arr(E / "clinic-nurse-a33final-dark/d0.75-profile_p-strand.png")
arr_b0 = lum_png_arr(R32 / "clinic-nurse-a32/d0.75-profile_p-strand.png")
s.panel(0, 1, "FINAL crown x3 NEAREST orig (540:700,327:423)", crop_nearest(arr_final, (540, 700, 327, 423), 3), fit="centre")
s.panel(1, 1, "FINAL crown x3 NEAREST dark (same box)", crop_nearest(arr_dark, (540, 700, 327, 423), 3), fit="centre")
s.panel(2, 1, "B0 crown x3 NEAREST orig (same box)", crop_nearest(arr_b0, (540, 700, 327, 423), 3), fit="centre")
s.panel(0, 2, "Crown row-diffs + gate bars (see sheet 6 spectra detail)", crown_chart("crown-chart.png"))
s.panel(1, 2, "B1 clinic original (traversal only)", png_img(E / "clinic-nurse-a33b1/d0.75-profile_p-strand.png"))
s.panel(2, 2, "FINAL secondary-only (transportsec)", png_img(E / "clinic-nurse-a33final-transportiso/d0.75-profile_p-strand-transportsec.png"))
s.save(OUT / "sheet-3-nurse-clinic-crown.png")

# ---------- Sheet 4: robert clinic + groove ----------
s = Sheet(3, 3)
s.panel(0, 0, "FINAL clinic beauty (native ACES)", png_img(E / "clinic-robert-a33final/d0.75-rear34-strand.png"))
s.panel(1, 0, "FINAL scalp-hidden control", png_img(E / "clinic-robert-a33final-scalphidden/d0.75-rear34-strand.png"))
# depth masks as grey images (downsampled linear at native 1280 via gauss in measure work? load halfbin)
from numpy import clip as nclip
def mask_img(path_halfbin):
    a = A32.load_halfbin(path_halfbin)[0]
    a = A32.to_native1280(a)[:, :, 0]
    return Image.fromarray((nclip(a, 0, 1) * 255).astype(np.uint8))
s.panel(2, 0, "FINAL corrected depth mask (grey=coverage)", mask_img(E / "clinic-robert-a33final-depthmask/matched-rear34-5120.halfbin"))
s.panel(0, 1, "A32 old depth mask (control, flawed swap)", mask_img(R32 / "clinic-robert-a32-depthmask/matched-rear34-5120.halfbin"))
# diff final-old amplified around 0.5
newm = A32.to_native1280(A32.load_halfbin(E / "clinic-robert-a33final-depthmask/matched-rear34-5120.halfbin")[0])[:, :, 0]
oldm = A32.to_native1280(A32.load_halfbin(R32 / "clinic-robert-a32-depthmask/matched-rear34-5120.halfbin")[0])[:, :, 0]
diff = nclip(0.5 + (newm - oldm) * 8, 0, 1)
s.panel(1, 1, "Corrected minus A32-old depth diff (0.5=no change, x8)", Image.fromarray((diff * 255).astype(np.uint8)))
arr_r = lum_png_arr(E / "clinic-robert-a33final/d0.75-rear34-strand.png")
s.panel(2, 1, "FINAL nape/groove crop x6 NEAREST (650:735,610:700)", crop_nearest(arr_r, (650, 735, 610, 700), 6), fit="centre")
s.panel(0, 2, "Groove 18-band coverage + brightness (before/after)", groove_chart("groove-chart.png"))
s.panel(1, 2, "FINAL dark-pigment? n/a robert orig (B1 clinic)", png_img(E / "clinic-robert-a33b1/d0.75-rear34-strand.png"))
s.panel(2, 2, "B0 clinic beauty (A32 control)", png_img(R32 / "clinic-robert-a32/d0.75-rear34-strand.png"))
s.save(OUT / "sheet-4-robert-clinic-groove-depth.png")

# ---------- Sheet 5: OD + slab ----------
s = Sheet(3, 3)
s.panel(0, 0, "B1 slab verification (6 axes, tau=1)", slab_chart("slab-chart.png"))
s.panel(1, 0, "OD integration errors vs fine h/32 (log scale)", od_chart("od-chart.png"))
def od_img(capdir, chan=0):
    a = halfbin_in(capdir)
    a = A32.to_native1280(a)[:, :, chan]
    v = np.sqrt(nclip(a, 0, None) / 25.0)
    return Image.fromarray((nclip(v, 0, 1) * 255).astype(np.uint8))
s.panel(2, 0, "GPU raw OD nurse cluster0 harness (sqrt scale, /5)", od_img(E / "cap-advanced-odrawprobe-env1024-nurse-a27-a33final-profile_p", 0))
s.panel(0, 1, "GPU raw OD nurse cluster0 runtime (sqrt scale, /5)", od_img(E / "cap-appadvanced-cluster-odrawprobe-env1024-nurse-a28-clinicreplay-a33final-profile_p", 0))
def od_err_img(slug):
    view = "profile_p" if slug == "nurse" else "rear34"
    h = A32.to_native1280(halfbin_in(E / f"cap-advanced-odrawprobe-env1024-{slug}-a27-a33final-{view}"))[:, :, 0]
    r = A32.to_native1280(halfbin_in(E / f"cap-appadvanced-cluster-odrawprobe-env1024-{slug}-a28-clinicreplay-a33final-{view}"))[:, :, 0]
    v = nclip(np.abs(r - h) / 5.0, 0, 1)
    return Image.fromarray((v * 255).astype(np.uint8))
s.panel(1, 1, "GPU OD |harness-runtime| nurse cluster0 (/5)", od_err_img("nurse"))
s.panel(2, 1, "GPU raw OD robert cluster0 harness (sqrt scale)", od_img(E / "cap-advanced-odrawprobe-env1024-robert-a27-a33final-rear34", 0))
s.panel(0, 2, "GPU OD |harness-runtime| robert cluster0 (/2)", Image.fromarray((nclip(np.abs(A32.to_native1280(halfbin_in(E / "cap-appadvanced-cluster-odrawprobe-env1024-robert-a28-clinicreplay-a33final-rear34"))[:, :, 0] - A32.to_native1280(halfbin_in(E / "cap-advanced-odrawprobe-env1024-robert-a27-a33final-rear34"))[:, :, 0]) / 2.0, 0, 1) * 255).astype(np.uint8)))
# text panels via matplotlib-free PIL
def text_panel(lines, w=1280, h=1000):
    im = Image.new("RGB", (w, h), (245, 245, 245)); d = ImageDraw.Draw(im); f = font(30); fb = font(30, True)
    y = 30
    for i, (t, bold) in enumerate(lines):
        ff = fb if bold else f
        assert d.textlength(t, font=ff) <= w - 40, t
        d.text((24, y), t, fill=(10, 10, 10), font=ff); y += 44
    return im
diag = ODD
s.panel(1, 2, "OD gate summary (CPU evaluator vs fine)", text_panel([
    ("B2 gate: median<=0.05 P95<=0.20 vs h/32", True),
    (f"nurse harness shared med={max(diag['nurse']['perDir'][f'cluster{i}']['harnessSharedVsCanonicalFine32']['medianAbsErr'] for i in range(4)):.3f} max", False),
    (f"nurse harness shared P95={max(diag['nurse']['perDir'][f'cluster{i}']['harnessSharedVsCanonicalFine32']['p95AbsErr'] for i in range(4)):.3f} max", False),
    (f"nurse runtime shared med={max(diag['nurse']['perDir'][f'cluster{i}']['runtimeSharedVsRuntimeFine32']['medianAbsErr'] for i in range(4)):.3f} max", False),
    (f"nurse runtime shared P95={max(diag['nurse']['perDir'][f'cluster{i}']['runtimeSharedVsRuntimeFine32']['p95AbsErr'] for i in range(4)):.3f} max", False),
    (f"robert harness shared med={max(diag['robert']['perDir'][f'cluster{i}']['harnessSharedVsCanonicalFine32']['medianAbsErr'] for i in range(4)):.3f} max", False),
    (f"robert harness shared P95={max(diag['robert']['perDir'][f'cluster{i}']['harnessSharedVsCanonicalFine32']['p95AbsErr'] for i in range(4)):.3f} max", False),
    (f"robert runtime shared med={max(diag['robert']['perDir'][f'cluster{i}']['runtimeSharedVsRuntimeFine32']['medianAbsErr'] for i in range(4)):.3f} max", False),
    (f"robert runtime shared P95={max(diag['robert']['perDir'][f'cluster{i}']['runtimeSharedVsRuntimeFine32']['p95AbsErr'] for i in range(4)):.3f} max", False),
    ("integral diff runtime/canonical = 0.0000%", False),
    ("escaped deposits = 0 both fields", False),
    ("truncated rays = 0 (shared, all dirs)", False),
    ("n>=24,616 positions per dir sampled", False),
]))
s.panel(2, 2, "GPU raw c2c medians (per-pixel, dense)", text_panel([
    ("GPU harness vs runtime, median |diff|", True),
] + [(f"{slug} cluster{i}: {M['rawOdProbes'][slug]['perDir'][f'cluster{i}']['medianAbsErrGpuC2C']:.3f} (P95 {M['rawOdProbes'][slug]['perDir'][f'cluster{i}']['p95AbsErrGpuC2C']:.2f})", False) for slug in ("nurse", "robert") for i in range(4)] + [
    ("CPU c2c (field-frame) nurse med ~0.75-0.91", False),
    ("robert med ~0.15-0.18 (see RESULT)", False),
]))
s.save(OUT / "sheet-5-od-slab-verification.png")

# ---------- Sheet 6: spectra detail + isolation + registration + demo ----------
s = Sheet(3, 3)
# FFT detailed chart
fig, axes = plt.subplots(1, 2, figsize=(12.32, 9.52))
for ax, labels, title in ((axes[0], ["a32Orig", "b1", "final"], "Row spectrum amplitudes (period 6-20px)"),
                          (axes[1], ["a31Dark", "b1Dark", "finalDark"], "Row spectrum amplitudes, dark")):
    for lab in labels:
        sp = M["crown"][lab]["rowSpectrum"]
        ks = sorted(int(k) for k in sp.keys())
        ax.plot([95 / k for k in ks], [sp[str(k)] for k in ks], "o-", label=lab, lw=1.2)
    ax.set_xlabel("period (px)"); ax.set_ylabel("2|rfft(d)[k]|/95"); ax.set_title(title)
    ax.grid(True, alpha=0.3); ax.legend(fontsize=10); ax.invert_xaxis()
fig.tight_layout()
s.panel(0, 0, "Crown row spectra by variant (bin8 period 11.9px)", chart_png("fft-chart.png", fig))
s.panel(1, 0, "FINAL direct-only crown x3 (transportgeo)", crop_nearest(lum_png_arr(E / "clinic-nurse-a33final-transportiso/d0.75-profile_p-strand-transportgeo.png"), (540, 700, 327, 423), 3), fit="centre")
s.panel(2, 0, "FINAL secondary-only crown x3 (transportsec)", crop_nearest(lum_png_arr(E / "clinic-nurse-a33final-transportiso/d0.75-profile_p-strand-transportsec.png"), (540, 700, 327, 423), 3), fit="centre")
# registration mask diff nurse
hm = A32.to_native1280(halfbin_in(E / "cap-advanced-mask-nurse-a27-a33final-profile_p"))[:, :, 0]
rm = A32.to_native1280(halfbin_in(E / "cap-appmask-env1024-nurse-a28-clinicreplay-a33final-profile_p"))[:, :, 0]
s.panel(0, 1, "Registration: |harness-runtime| mask diff nurse (x8)", Image.fromarray((nclip(np.abs(hm - rm) * 8, 0, 1) * 255).astype(np.uint8)))
# depth demo crop
demo_a = A32.load_halfbin(E / "clinic-nurse-a33final-depthdemo/matched-profile_p-5120.halfbin", flipud=True)[0]
demo1280 = A32.gauss15_downsample(demo_a, 4)[:, :, 0]
demo_img = Image.fromarray((nclip(demo1280, 0, 1) * 255).astype(np.uint8)).convert("RGB")
# draw boxes (1280 coords) on a copy then crop region x300-900,y200-520 at x2
boxes = M["depthDemo"]["boxes1280"]
dd = demo_img.copy(); dr = ImageDraw.Draw(dd)
for key, col in (("transparent", (255, 60, 60)), ("opaque", (60, 255, 60)), ("hiddenSlotMesh", (60, 120, 255))):
    b = boxes[key]; dr.rectangle([b["x0"], b["y0"], b["x1"], b["y1"]], outline=col, width=4)
crop = dd.crop((300, 200, 900, 520)).resize((1200, 640), Image.NEAREST)
s.panel(1, 1, "Depth demo: quads on corrected mask (crop x2)", crop, fit="centre")
s.panel(2, 1, "Gate summary (see RESULT)", text_panel([
    ("A33 gates", True),
    (f"Registration nurse RMS {M['registration']['nurse']['landmarksIndependent']['rmsPx']:.3f}px PASS", False),
    (f"Registration robert RMS {M['registration']['robert']['landmarksIndependent']['rmsPx']:.3f}px PASS", False),
    ("B1 slab max err 4.0e-9 PASS", False),
    ("B2 OD gates PASS (CPU vs fine)", False),
    ("Crown orig PASS  dark PASS", False),
    ("G2 photometry FAIL both (see RESULT)", False),
    ("G3 nurse runtime FAIL (ratio .793)", False),
    ("G3 other three PASS", False),
    ("Depth demo: transp 1.0 opaque 0.0", False),
    ("hidden-slot 0.999 visible-slot 0.013", False),
]))
s.panel(0, 2, "FINAL clinic original full frame (repeat ref)", png_img(E / "clinic-nurse-a33final/d0.75-profile_p-strand.png"))
s.panel(1, 2, "B1 clinic dark crown x3 (lattice retained)", crop_nearest(lum_png_arr(E / "clinic-nurse-a33b1-dark/d0.75-profile_p-strand.png"), (540, 700, 327, 423), 3), fit="centre")
s.panel(2, 2, "A31 dark crown x3 control (same box)", crop_nearest(lum_png_arr(STORE / "r31/clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png"), (540, 700, 327, 423), 3), fit="centre")
s.save(OUT / "sheet-6-crown-spectra-registration-demo.png")

print("SHEETS_DONE", len(list(OUT.glob("*.png"))))
for p in sorted(OUT.glob("*.png")):
    print("SHEET:", p.resolve())
