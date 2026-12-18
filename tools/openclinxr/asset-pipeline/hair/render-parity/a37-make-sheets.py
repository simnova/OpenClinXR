#!/usr/bin/env python3
"""A37 evidence sheets (max 6, native-res panels, labels from artifacts only).
Usage: a37-make-sheets.py EVIDENCE_DIR(r37) STORE_ROOT REPO_ROOT
 1 nurse clinic single10/single5/phase8/constant + matched crown/temple crops
 2 phase profiles, packed-vs-direct errors, local spectra, expanded profiles
 3 nurse studio Cycles/A35/C1/phase8 + upper/hanging crops
 4 robert studio equivalent + whorl/lower crops + photometry table
 5 nurse original/dark + held-out rear34 + repeat/resolved verification
 6 robert original/dark + nape/scalp-hidden + transport cost table
Missing panels are labelled empty boxes (never substituted).
"""
import json
import pathlib
import sys

import cv2
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image, ImageDraw, ImageFont

E = pathlib.Path(sys.argv[1])
STORE = pathlib.Path(sys.argv[2])
ROOT = pathlib.Path(sys.argv[3])
OUT = E / "sheets"
OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work" / "sheets"
WORK.mkdir(parents=True, exist_ok=True)
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
FONTB = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"


def font(sz, bold=False):
    return ImageFont.truetype(FONTB if bold else FONT, sz)


def png_img(path):
    p = pathlib.Path(path)
    if not p.exists():
        return None
    im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    if im.dtype == np.uint16:
        im = (im.astype(np.float64) / 257.0).astype(np.uint8)
    rgb = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
    return Image.fromarray(rgb[:, :, :3])


def crop(img, x0, x1, y0, y1):
    if img is None:
        return None
    return img.crop((x0, y0, x1, y1))


def panel(label, img, w=None):
    """Label bar above image; missing -> grey labelled box."""
    bar = 30
    if img is None:
        img = Image.new("RGB", (w or 320, 200), (40, 40, 44))
        label = label + " [MISSING]"
    canvas = Image.new("RGB", (img.width, img.height + bar), (12, 12, 14))
    d = ImageDraw.Draw(canvas)
    d.text((8, 6), label, fill=(255, 255, 140), font=font(19, True))
    canvas.paste(img, (0, bar))
    return canvas


def panel_scaled(label, img, scale=1):
    if img is not None and scale != 1:
        img = img.resize((img.width * scale, img.height * scale), Image.NEAREST)
        label = f"{label} x{scale}NEAREST"
    return panel(label, img)


def side_stack(panels):
    width = max(p.width for p in panels)
    height = sum(p.height for p in panels)
    canvas = Image.new("RGB", (width, height), (0, 0, 0))
    y = 0
    for p in panels:
        canvas.paste(p, (0, y))
        y += p.height
    return canvas


def stack_rows(rows):
    """rows: list of list of panel Images (each row horizontally joined)."""
    joined = []
    for row in rows:
        width = sum(p.width for p in row)
        height = max(p.height for p in row)
        canvas = Image.new("RGB", (width, height), (0, 0, 0))
        x = 0
        for p in row:
            canvas.paste(p, (x, 0))
            x += p.width
        joined.append(canvas)
    width = max(p.width for p in joined)
    height = sum(p.height for p in joined)
    canvas = Image.new("RGB", (width, height), (0, 0, 0))
    y = 0
    for p in joined:
        canvas.paste(p, (0, y))
        y += p.height
    return canvas


def text_panel(lines, width=900, fontsize=21):
    import io
    img = Image.new("RGB", (width, 60 + fontsize * 2 * len(lines)), (18, 18, 20))
    d = ImageDraw.Draw(img)
    y = 12
    for line in lines:
        d.text((10, y), str(line)[:110], fill=(235, 235, 235), font=font(fontsize))
        y += fontsize * 2
    return img


def chart_panel(fig, name):
    path = WORK / name
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)
    return png_img(path)


def load_json(p, default=None):
    p = pathlib.Path(p)
    return json.load(open(p)) if p.exists() else (default or {})


M = load_json(E / "measure-a37.json")
S = load_json(E / "measure-a37-studio.json")
T = load_json(E / "timings-a37.json")
REP = load_json(E / "phase8-reproduction-a37.json")
RES = load_json(E / "resolved-check-a37.json")
CLINIC = E / "clinic-nurse-a37"

# ---------------- Sheet 1: nurse clinic ladder ----------------
rows = []
for vid in ("single10", "single5", "phase8", "constant"):
    img = png_img(CLINIC / f"png/{vid}-combined.png")
    m = ((M.get("crownPng") or {}).get(vid) or {})
    box = m.get("box") or {}
    def fmt(v, nd=3):
        return f"{v:.{nd}f}" if isinstance(v, (int, float)) else str(v)
    label = f"{vid} P95={fmt(m.get('p95AbsRowDiff'))} bin8={fmt(m.get('bin8Amplitude'))} trough={box.get('troughRowSmoothedValidEndpoints')}"
    side = side_stack([
        panel_scaled(f"{vid} crown x540:700 y327:423", crop(img, 540, 700, 327, 423), 3),
        panel_scaled(f"{vid} temple x460:620 y340:460", crop(img, 460, 620, 340, 460), 3),
        panel_scaled(f"{vid} forehead x540:700 y423:520", crop(img, 540, 700, 423, 520), 3),
    ])
    rows.append([panel(label, img), side])
sheet1 = stack_rows(rows)
sheet1.save(OUT / "sheet-1-nurse-clinic-ladder.png")
print("sheet1", sheet1.size)

# ---------------- Sheet 2: profiles / spectra / errors ----------------
crown = M.get("crownPng") or {}
fig, axes = plt.subplots(2, 2, figsize=(16, 10))
for vid, color in (("single10", "tab:red"), ("single5", "tab:orange"), ("phase8", "tab:green"), ("constant", "tab:blue")):
    m = crown.get(vid) or {}
    rows96 = (m.get("box") or {}).get("rowMeans") or []
    if rows96:
        axes[0, 0].plot(range(327, 327 + len(rows96)), rows96, label=vid, color=color)
        axes[0, 0].set_title(f"crown row means (P95/bin8 in sheet1)")
    exp = (m.get("expanded") or {}).get("rowMeans") or []
    if exp:
        axes[0, 1].plot(range(327, 327 + len(exp)), exp, label=vid, color=color)
        axes[0, 1].set_title("expanded y327:480 row means")
    lin = ((M.get("crownLinear") or {}).get(vid) or {}).get("secondary") or {}
    lr = lin.get("rowMeans96") or []
    xs = [327 + i for i, v in enumerate(lr)]
    ys = [v if v is not None else np.nan for v in lr]
    if xs:
        axes[1, 0].plot(xs, ys, label=vid, color=color)
        axes[1, 0].set_title(f"linear RT secondary crown (phase8 P95={lin.get('p95AbsRowDiff')})")
# strip bin8 bars
labels, vals_s10, vals_p8 = [], [], []
for si in range(4):
    key = f"strip{si}_x{540 + 40 * si}_{580 + 40 * si}"
    labels.append(f"x{540 + 40 * si}")
    vals_s10.append(((crown.get("single10") or {}).get("strips") or {}).get(key, {}).get("bin8Amplitude") or 0)
    vals_p8.append(((crown.get("phase8") or {}).get("strips") or {}).get(key, {}).get("bin8Amplitude") or 0)
x = np.arange(4)
axes[1, 1].bar(x - 0.2, vals_s10, 0.4, label="single10")
axes[1, 1].bar(x + 0.2, vals_p8, 0.4, label="phase8")
axes[1, 1].axhline(0.40, color="red", ls="--", label="0.40 gate")
axes[1, 1].set_xticks(x, labels)
axes[1, 1].set_title("local strip bin8 (40px strips)")
for ax in axes.flat:
    ax.legend(fontsize=8)
    ax.grid(alpha=0.3)
chart1 = chart_panel(fig, "profiles.png")

err_lines = ["Packed vs direct eight-field (common support):"]
for ev in REP.get("evaluations", []):
    err_lines.append(f"{ev.get('label')}: n={ev.get('n')} floatL1max={max(ev.get('floatL1Rel') or [0]):.2e} halfL1max={max(ev.get('halfL1RelVsFloatDirect') or [0]):.2e}")
ctrl = REP.get("negativeControls") or {}
for name, v in ctrl.items():
    arr = v.get("l1Rel") or v.get("l1RelInDisplaySpace") or []
    err_lines.append(f"control {name}: maxL1={max(arr) if arr else None}")
lc = REP.get("linearCrown") or {}
err_lines.append(f"linear crown packed P95={lc.get('packedP95AbsRowDiff')} direct={lc.get('directEightMeanP95AbsRowDiff')}")
for slug in ("nurse", "robert"):
    rec = (((T.get("actors") or {}).get(slug) or {}).get("reconstruction") or {})
    g = rec.get("gates") or {}
    err_lines.append(f"{slug} newly-generated: n={rec.get('nPointsUsed')} floatL1max={g.get('floatL1Max')} halfL1max={g.get('halfL1Max')}")
    anch = (((T.get("actors") or {}).get(slug) or {}).get("anchor") or {})
    err_lines.append(f"{slug} anchor interior maxAbs={anch.get('maxAbsInteriorExcludingOuter5mmShell')}")
errp = text_panel(err_lines, width=1100)
sheet2 = stack_rows([[panel("A37 profiles / spectra / reconstruction errors", chart1), panel("errors (from artifacts)", errp)]])
sheet2.save(OUT / "sheet-2-phase-profiles-errors.png")
print("sheet2", sheet2.size)

# ---------------- Sheets 3/4: studio ----------------
def display_pngs(slug):
    return {
        "Cycles": E / f"work/a37studio/{slug}-cycles.png",
        "A35-harness": STORE / f"r35/work/a35measure/{slug}-harness.png",
        "C1-harness": STORE / f"r36/work/a36studio/{slug}-harness.png",
        "phase8-harness": E / f"work/a37studio/{slug}-harness.png",
        "phase8-runtime": E / f"work/a37studio/{slug}-runtime.png",
    }


REGIONS = {"nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
           "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}}
for si, slug in enumerate(("nurse", "robert"), start=3):
    disp = display_pngs(slug)
    rows = []
    for who, path in disp.items():
        img = png_img(path)
        side_panels = []
        for rn, (x0, x1, y0, y1) in REGIONS[slug].items():
            side_panels.append(panel_scaled(f"{who} {rn} x{x0}:{x1} y{y0}:{y1}", crop(img, x0, x1, y0, y1), 4))
        rows.append([panel(f"{slug} {who} full", img), side_stack(side_panels)])
    # photometry table panel
    lines = [f"{slug} G3 regions (ratioY): Cycles=1.0 ref"]
    for who in ("harnessVsCyclesStudio", "runtimeVsCyclesStudio"):
        g3 = ((S.get("G3") or {}).get(f"{slug}-{who}") or {})
        regs = g3.get("regions") or {}
        for rn, rv in regs.items():
            def _f(v, nd=5):
                return f"{v:.{nd}f}" if isinstance(v, (int, float)) else str(v)
            lines.append(f"{who.split('Vs')[0]} {rn}: ratioY={_f(rv.get('ratioY'))} disp={_f(((g3.get('regionalGates') or {}).get(rn) or {}).get('displayMedianVsCycles'), 2)}")
        ph = g3.get("denseVsCycles") or {}
        if ph.get("refMeanY"):
            lines.append(f"{who.split('Vs')[0]} aggregate ratioY={ph.get('otherMeanY') / ph['refMeanY']:.5f}")
    fg = ((S.get("fibreGradientsVsCycles") or {}).get(slug) or {})
    for who, rmap in fg.items():
        for rn, fv in rmap.items():
            def _f3(v):
                return f"{v:.3f}" if isinstance(v, (int, float)) else str(v)
            lines.append(f"{who} {rn} fibre along={_f3(fv.get('alongRatioVsRef'))} across={_f3(fv.get('acrossRatioVsRef'))}")
    rows.append([panel(f"{slug} photometry (measure-a37-studio.json)", text_panel(lines, width=1000))])
    sheet = stack_rows(rows)
    name = "sheet-3-nurse-studio.png" if slug == "nurse" else "sheet-4-robert-studio.png"
    sheet.save(OUT / name)
    print(name, sheet.size)

# ---------------- Sheet 5: nurse encounters / rear34 / repeat / resolved ----------------
def clinic_png(rel):
    return png_img(E / rel)


rows5 = []
nurse_orig = clinic_png("clinic-nurse-a37phase8/d0.75-profile_p-strand.png") or png_img(CLINIC / "png/phase8-combined.png")
nurse_dark = clinic_png("clinic-nurse-a37phase8-dark/d0.75-profile_p-strand.png")
rear = E / "clinic-nurse-a37-rear34/png"
rows5.append([
    panel("nurse original phase8 (wrapper)", nurse_orig),
    side_stack([
        panel_scaled("orig crown x540:700 y327:423", crop(nurse_orig, 540, 700, 327, 423), 3),
        panel_scaled("orig temple x460:620 y340:460", crop(nurse_orig, 460, 620, 340, 460), 3),
        panel_scaled("orig forehead x540:700 y423:520", crop(nurse_orig, 540, 700, 423, 520), 3),
    ]),
    panel("nurse exact-dark phase8 (wrapper)", nurse_dark),
    side_stack([
        panel_scaled("dark crown x540:700 y327:423", crop(nurse_dark, 540, 700, 327, 423), 3),
        panel_scaled("dark temple x460:620 y340:460", crop(nurse_dark, 460, 620, 340, 460), 3),
        panel_scaled("dark forehead x540:700 y423:520", crop(nurse_dark, 540, 700, 423, 520), 3),
    ]),
])
rows5.append([
    panel("nurse rear34 single10 (held-out)", png_img(rear / "single10-combined.png")),
    panel("nurse rear34 phase8 (held-out)", png_img(rear / "phase8-combined.png")),
])
# repeat / resolved panels as text + diff crops if present
rep_lines = [f"repeat: {json.dumps((M.get('repeatNoise') or {}), default=str)[:900]}"]
resv = RES.get("variants") or {}
for vid, rv in resv.items():
    rep_lines.append(f"resolved {vid} denseCrown: {rv.get('denseCrownDiffLevels')}")
rep_lines.append(f"ladderVsWrapper: {(RES.get('ladderVsWrapperPhase8') or {}).get('denseDiffLevels')}")
rows5.append([panel("nurse repeat + resolved verification (numbers)", text_panel(rep_lines, width=1200, fontsize=18))])
sheet5 = stack_rows(rows5)
sheet5.save(OUT / "sheet-5-nurse-encounters-rear34-resolved.png")
print("sheet5", sheet5.size)

# ---------------- Sheet 6: robert encounters + cost ----------------
rob_orig = clinic_png("clinic-robert-a37phase8/d0.75-rear34-strand.png")
rob_dark = clinic_png("clinic-robert-a37phase8-dark/d0.75-rear34-strand.png")
rob_scalp = clinic_png("clinic-robert-a37phase8-scalphidden/d0.75-rear34-strand.png")
# nape crop: lower-rear region of the rear34 frame (groove band area)
rows6 = [[
    panel("robert original phase8", rob_orig),
    side_stack([
        panel_scaled("orig nape x560:800 y560:840", crop(rob_orig, 560, 800, 560, 840), 3),
        panel_scaled("orig whorl x620:760 y380:500", crop(rob_orig, 620, 760, 380, 500), 3),
    ]),
    panel("robert exact-dark phase8", rob_dark),
    panel("robert scalp-hidden control", rob_scalp),
    side_stack([
        panel_scaled("scalphidden nape x560:800 y560:840", crop(rob_scalp, 560, 800, 560, 840), 3),
        panel_scaled("scalphidden whorl x620:760 y380:500", crop(rob_scalp, 620, 760, 380, 500), 3),
    ]),
]]
cost_lines = ["Transport CPU solve (node wall-clock, warmed median of 5):"]
for slug in ("nurse", "robert"):
    tm = (((T.get("actors") or {}).get(slug) or {}).get("timings") or {})
    for mode in ("single10", "single5", "phase8"):
        mm = tm.get(mode) or {}
        cost_lines.append(f"{slug} {mode}: medianMs={mm.get('medianMs')} meanMs={mm.get('meanMs')} texHalfBytes={mm.get('finalTextureBytesHalfRGBA')} grid={mm.get('grid')}")
enc = S.get("encounter") or {}
cost_lines.append(f"encounter: {json.dumps(enc, default=str)[:700]}")
rows6.append([panel("transport cost + encounter fractions (timings/studio artifacts)", text_panel(cost_lines, width=1250, fontsize=18))])
sheet6 = stack_rows(rows6)
sheet6.save(OUT / "sheet-6-robert-encounters-cost.png")
print("sheet6", sheet6.size)
print("SHEETS_DONE")
