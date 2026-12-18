#!/usr/bin/env python3
"""A32 sheets (max 6, native 1:1 crops). Canvas bounds are computed from
actual panel placements and every label/panel is asserted inside (A31 fix).
Usage: a32-make-sheets.py EVIDENCE_DIR(r32) STORE_ROOT
"""
import json, pathlib, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

E = pathlib.Path(sys.argv[1]); STORE = pathlib.Path(sys.argv[2])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work"
try:
    FONT = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 26)
    FONTS = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 20)
    FONTS_S = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 16)
except Exception:
    FONT = ImageFont.load_default(); FONTS = FONT; FONTS_S = FONT

MEASURE = json.loads((E / "measure-a32.json").read_text())


def img(p):
    p = pathlib.Path(p); assert p.exists(), p
    return np.asarray(Image.open(p).convert("RGB"))


def sheet(name, rows):
    placements = []
    y = 30
    for rowlabel, panels in rows:
        placements.append(("rowlabel", 30, y, rowlabel, None))
        y += 42
        x = 30; maxh = 0
        for lab, p in panels:
            placements.append(("panel", x, y, p, lab))
            maxh = max(maxh, p.shape[0]); x += p.shape[1] + 30
        y += 34 + maxh + 26
    W = H = 60
    for kind, px, py, p, lab in placements:
        if kind == "panel":
            W = max(W, px + p.shape[1] + 30); H = max(H, py + 34 + p.shape[0] + 30)
        else:
            W = max(W, px + 30 + int(ImageDraw.Draw(Image.new("RGB", (8, 8))).textlength(p, font=FONT)))
    canvas = Image.new("RGB", (W, H), (18, 18, 18))
    d = ImageDraw.Draw(canvas)
    for kind, px, py, p, lab in placements:
        if kind == "rowlabel":
            assert px + d.textlength(p, font=FONT) + 30 <= W, f"rowlabel escapes canvas: {p[:60]}"
            d.text((px, py), p, fill=(255, 255, 120), font=FONT)
        else:
            assert px + p.shape[1] + 30 <= W and py + 34 + p.shape[0] + 30 <= H, "panel escapes canvas"
            fnt = FONTS if p.shape[1] >= 200 else FONTS_S
            assert d.textlength(lab, font=fnt) <= p.shape[1] + 30, f"panel label too wide: {lab}"
            d.text((px, py + 4), lab, fill=(255, 255, 255), font=fnt)
            canvas.paste(Image.fromarray(p), (px, py + 34))
    path = OUT / name
    canvas.save(path)
    print("SHEET:", path, canvas.size)
    return path


def crop(a, box):
    x0, x1, y0, y1 = box
    return a[y0:y1, x0:x1]


def mask_img(cov):
    return np.clip(cov * 255, 0, 255).astype(np.uint8)


def diff_img(a, b, gain=8):
    return np.clip(np.abs(a - b) * 255 * gain, 0, 255).astype(np.uint8)


def gray3(g):
    return np.repeat(g[:, :, None], 3, axis=2)


def load_cov(slug, key):
    return np.load(WORK / f"{slug}-{key}.npy").astype(np.float64)


# ---------- 1/2 studio registered + fresh registration overlays ----------
def studio_sheet(slug, view_label, crops):
    cols = [("harness AgX", img(WORK / f"{slug}-harnessComb.png")),
            ("runtime AgX", img(WORK / f"{slug}-runtimeComb.png")),
            ("Cycles AgX", img(WORK / f"{slug}-cyclesStudio.png"))]
    rows = [(f"{view_label} FULL common AgX native1280 (fresh masks)", cols)]
    for lab, box in crops:
        rows.append((lab, [(l, crop(p, box)) for l, p in cols]))
    hm = load_cov(slug, "harnessMask"); rm = load_cov(slug, "runtimeMask")
    reg = MEASURE["registration"][slug]
    rms = reg["landmarksIndependent"]["rmsPx"]
    rows.append((f"FRESH REGISTRATION overlay |harness-runtime cov| x8 (landmark RMS {rms:.3f}px, IoU {reg['coverageHarnessVsRuntime']['iou05']:.4f})",
                 [("maskDiff x8", gray3(diff_img(hm, rm))),
                  ("harnessMask", gray3(mask_img(hm))),
                  ("runtimeMask", gray3(mask_img(rm)))]))
    return rows


sheet("sheet-1-nurse-studio-registration.png", studio_sheet("nurse", "NURSE profile_p", [
    ("NURSE upper x550:710 y350:470", (550, 710, 350, 470)),
    ("NURSE hanging x600:760 y700:820", (600, 760, 700, 820)),
    ("NURSE face/shoulder x380:760 y560:860", (380, 760, 560, 860))]))

sheet("sheet-2-robert-studio-registration.png", studio_sheet("robert", "ROBERT rear34", [
    ("ROBERT whorl x620:760 y380:500", (620, 760, 380, 500)),
    ("ROBERT lower x580:720 y560:680", (580, 720, 560, 680)),
    ("ROBERT perimeter x500:850 y300:750", (500, 850, 300, 750))]))

# ---------- 3/4 clinic conditions ----------
def clinic_sheet(slug, view_label, crops):
    cols = [("native ACES", img(E / f"clinic-{slug}-a32" / f"d0.75-{'profile_p' if slug=='nurse' else 'rear34'}-strand.png")),
            ("CycIso AgX", img(WORK / f"{slug}-cyclesIso.png")),
            ("CycRef AgX", img(WORK / f"{slug}-cyclesRef.png"))]
    rows = [(f"{view_label} clinic conditions (native preserved; Cycles pair same AgX)", cols)]
    for lab, box in crops:
        rows.append((lab, [(l, crop(p, box)) for l, p in cols]))
    iso = load_cov(slug, "cyclesIsoCov"); ref = load_cov(slug, "cyclesRefCov"); nat = load_cov(slug, "nativeDepthCov")
    lost = ((iso >= 0.5) & (ref < 0.5))
    lost_img = gray3(mask_img(ref))
    lost_img[lost] = (255, 0, 0)
    cl = MEASURE["clinic"][slug]
    rows.append((f"OCCLUSION lost iso->ref {cl['pixelsLostFracOfIso']:.3f} red (native-vs-ref IoU {cl['nativeDepthVsCyclesRefCoverage']['iou05']:.3f})",
                 [("pixels lost to opaque", lost_img),
                  ("nativeDepthCov", gray3(mask_img(nat))),
                  ("|native-cyclesRef| x8", gray3(diff_img(nat, ref)))]))
    return rows


sheet("sheet-3-nurse-clinic-conditions.png", clinic_sheet("nurse", "NURSE profile_p", [
    ("NURSE face/shoulder x380:760 y560:860", (380, 760, 560, 860)),
    ("NURSE hanging x600:760 y700:820", (600, 760, 700, 820))]))

sheet("sheet-4-robert-clinic-conditions.png", clinic_sheet("robert", "ROBERT rear34", [
    ("ROBERT crown/whorl x620:760 y380:500", (620, 760, 380, 500)),
    ("ROBERT nape x560:860 y550:750", (560, 860, 550, 750)),
    ("ROBERT left ear x440:640 y500:720", (440, 640, 500, 720))]))

# ---------- 5 fresh masks + groove ----------
def groove_chart():
    bands = MEASURE["robertGrooveFiveRow"]
    Wc, Hc = 760, 300
    canvas = np.full((Hc, Wc, 3), 24, np.uint8)
    xs = np.linspace(40, Wc - 20, len(bands))
    def line(vals, color, vmin, vmax):
        pts = []
        for x, v in zip(xs, vals):
            y = Hc - 40 - (v - vmin) / max(1e-9, vmax - vmin) * (Hc - 90)
            pts.append([int(x), int(y)])
        cv2.polylines(canvas, [np.array(pts)], False, color, 2)
    line([b["beautyMedianY"] for b in bands], (255, 220, 80), 120, 230)
    line([b["scalpHiddenMedianY"] for b in bands], (255, 255, 255), 120, 230)
    line([b["sceneDepthCoverageMean"] * 200 + 120 for b in bands], (80, 200, 255), 120, 230)
    im = Image.fromarray(canvas); d = ImageDraw.Draw(im)
    d.text((40, 8), "groove bands y610:700 (5-row): beauty yellow, hidden white, depthCov blue(scaled)", fill=(255, 255, 255), font=FONTS_S)
    d.text((40, Hc - 28), "rows 610->699 left to right; trough at rows 660-664", fill=(255, 255, 255), font=FONTS_S)
    return np.asarray(im)


hm_r = load_cov("robert", "harnessMask"); rm_r = load_cov("robert", "runtimeMask")
iso_r = load_cov("robert", "cyclesIsoCov"); ref_r = load_cov("robert", "cyclesRefCov"); nat_r = load_cov("robert", "nativeDepthCov")
rows5 = [
    ("FRESH FRACTIONAL MASKS robert rear34 (linear coverage, gray=coverage)", [
        ("harnessMask", gray3(mask_img(hm_r))), ("runtimeMask", gray3(mask_img(rm_r))),
        ("cyclesIsoCov", gray3(mask_img(iso_r)))]),
    ("ROBERT depth masks + differences (native rows)", [
        ("cyclesRefCov", gray3(mask_img(ref_r))), ("nativeDepthCov", gray3(mask_img(nat_r))),
        ("|nat-ref| x8", gray3(diff_img(nat_r, ref_r)))]),
    ("ROBERT groove controls: five-row bands x650:735 y610:700 (chart)", [
        ("grooveChart", groove_chart())])]
sheet("sheet-5-fresh-masks-groove.png", rows5)

# ---------- 6 growth boundary overlays ----------
beauty = img(E / "clinic-robert-a32/d0.75-rear34-strand.png")
cand_px = np.load(WORK / "robert-scalpCandidatePx.npy")
roots_px = np.load(WORK / "robert-rootsPx.npy")

def overlay(base, box=None):
    im = base.copy()
    # candidate growth points green, canonical roots (every 13th) red
    sel = cand_px[np.arange(len(cand_px))]
    for x, y in sel:
        xi, yi = int(round(x)), int(round(y))
        if 0 <= xi < im.shape[1] and 0 <= yi < im.shape[0]:
            im[yi, xi] = (0, 255, 0)
    for x, y in roots_px[::13]:
        xi, yi = int(round(x)), int(round(y))
        if 0 <= xi < im.shape[1] and 0 <= yi < im.shape[0]:
            im[yi, xi] = (255, 60, 60)
    return im

ov = overlay(beauty)
sg = MEASURE["scalpGrowth"]["robert"]
lab6 = (f"ROBERT growth candidate green / canonical roots red "
        f"(candFaces {sg['candidateFaces']}, rootsInside {sg['rootsInsideFrac']:.3f})")
rows6 = [
    (lab6 + " FULL", [("beauty+overlay", ov)]),
    ("ear surround left x440:640 y500:720 (far ear occluded in rear34)", [
        ("earL overlay", crop(ov, (440, 640, 500, 720))), ("earL beauty", crop(beauty, (440, 640, 500, 720)))]),
    ("nape x560:860 y550:750 overlay + uncovered (depthCov<0.5 tinted on beauty)", [
        ("nape overlay", crop(ov, (560, 860, 550, 750)))]),
]
# uncovered panel: beauty darkened where candidate region has low depth coverage
unc = beauty.copy()
cmask = np.load(WORK / "robert-scalpCandidateMask.npy") > 0.5
low = cmask & (nat_r < 0.5)
unc[low] = (255, 0, 255)
rows6.append(("candidate region with depthCov<0.5 magenta (uncovered)", [("uncovered", unc)]))
sheet("sheet-6-robert-growth-boundary.png", rows6)
print("SHEETS_DONE")
