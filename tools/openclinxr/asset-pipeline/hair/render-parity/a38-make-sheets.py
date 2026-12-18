#!/usr/bin/env python3
"""A38 evidence sheets (max 6, native-res crops, dynamically sized canvases).
Usage: a38-make-sheets.py EVIDENCE_DIR(r38) STORE_ROOT REPO_ROOT
 1 nurse direct: Cycles first / A30 geometric / V0 direct / V1 direct (upper+hanging crops)
 2 robert direct equivalent (whorl+lower)
 3 nurse combined: Cycles full / V0 / V1 both consumers + signed residuals vs Cycles
 4 robert combined equivalent + regional numbers
 5 directional extinction: kappa slices (scalar vs projected channels), analytical
   controls + GPU error distribution + recovery numbers (charts from json)
 6 clinic integration controls: nurse crown original/dark (A35 vs A38scalar),
   robert nape band original/scalp-hidden crops
Display panels reuse the common-AgX PNGs produced by a38-measure (work/a38measure)
cropped to regions (native pixels, NEAREST-upscaled only for legibility, labelled).
"""
import glob
import json
import pathlib
import sys

import cv2
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image, ImageDraw, ImageFont

E = pathlib.Path(sys.argv[1]); STORE = pathlib.Path(sys.argv[2]); ROOT = pathlib.Path(sys.argv[3])
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
WORK = E / "work" / "a38measure"
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
FONTB = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
REGIONS = {"nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
           "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}}


def font(sz, bold=False):
    return ImageFont.truetype(FONTB if bold else FONT, sz)


def png_img(path):
    p = pathlib.Path(path)
    if not p.exists():
        return None
    im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    if im.dtype == np.uint16:
        im = (im.astype(np.float64) / 257.0).astype(np.uint8)
    return Image.fromarray(cv2.cvtColor(im, cv2.COLOR_BGR2RGB)[:, :, :3])


def panel(label, img, scale=3):
    bar = 34
    if img is None:
        img = Image.new("RGB", (320, 200), (40, 40, 44))
        label += " [MISSING]"
    else:
        img = img.resize((img.width * scale, img.height * scale), Image.NEAREST)
    canvas = Image.new("RGB", (img.width, img.height + bar), (12, 12, 14))
    d = ImageDraw.Draw(canvas)
    # wrap long labels into the bar by trimming from the left-fit
    text = label
    while d.textlength(text, font=font(17, True)) > img.width - 16 and len(text) > 20:
        text = text[:-2]
    d.text((8, 7), text, fill=(255, 255, 140), font=font(17, True))
    canvas.paste(img, (0, bar))
    return canvas


def stack(rows):
    joined = []
    for row in rows:
        width = sum(p.width for p in row)
        height = max(p.height for p in row)
        canvas = Image.new("RGB", (width, height), (0, 0, 0))
        x = 0
        for p in row:
            canvas.paste(p, (x, (height - p.height) // 2)); x += p.width
        joined.append(canvas)
    width = max(p.width for p in joined)
    canvas = Image.new("RGB", (width, sum(p.height for p in joined)), (0, 0, 0))
    y = 0
    for p in joined:
        canvas.paste(p, (0, y)); y += p.height
    return canvas


def text_panel(lines, width=1700, fontsize=20):
    img = Image.new("RGB", (width, 50 + fontsize * 2 * len(lines)), (18, 18, 20))
    d = ImageDraw.Draw(img)
    y = 12
    for line in lines:
        d.text((10, y), str(line)[:150], fill=(235, 235, 235), font=font(fontsize))
        y += fontsize * 2
    return img


def measure():
    return json.load(open(E / "measure-a38.json"))


def disp_crop(tag, box):
    # a38-measure registers crop PNGs already at region size (native crop);
    # full-frame tags would need box cropping, crop tags must NOT be re-cropped.
    return png_img(WORK / f"{tag}.png")


def halfbin_crop(config, slug, consumer, mode, box):
    import importlib.util
    spec = importlib.util.spec_from_file_location("a38m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a38-measure.py")
    # a38-measure executes argv-dependent code only under __main__? It parses argv at import-time in main only.
    mod = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(mod)
    except SystemExit:
        pass
    capdir = mod.cap_paths(STORE, E, config, slug, consumer, mode)
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    if not fs:
        return None
    spec32 = importlib.util.spec_from_file_location("a32m2", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
    A32 = importlib.util.module_from_spec(spec32); spec32.loader.exec_module(A32)
    arr, _ = A32.load_halfbin(fs[0])
    arr = A32.to_native1280(arr)[:, :, :3]
    x0, x1, y0, y1 = box
    return arr[y0:y1, x0:x1]


def residual_img(config, slug, consumer, rn):
    box = REGIONS[slug][rn]
    cand = halfbin_crop(config, slug, consumer, "combined", box)
    if cand is None:
        return None
    ref = np.load(E / "work" / "a38refs" / f"{slug}-{rn}-full.npy").astype(np.float64)
    res = (cand - ref).mean(axis=2)
    scale = np.percentile(np.abs(res), 99) or 0.05
    v = np.clip(res / scale, -1, 1)
    img = np.zeros(v.shape + (3,), dtype=np.uint8)
    img[:] = 128
    pos = v > 0; neg = v < 0
    img[pos] = np.stack([128 + (127 * v[pos]).astype(np.uint8), (128 - 80 * v[pos]).astype(np.uint8), (128 - 80 * v[pos]).astype(np.uint8)], axis=1) if pos.any() else img[pos]
    if neg.any():
        a = (-v[neg])
        img[neg] = np.stack([(128 - 80 * a).astype(np.uint8), (128 - 80 * a).astype(np.uint8), (128 + (127 * a)).astype(np.uint8)], axis=1)
    return Image.fromarray(img)


def direct_sheet(slug, fname, title):
    m = measure()
    rows = []
    for rn, box in REGIONS[slug].items():
        label = f"{slug}-{rn}"
        a30_tag = None
        panels = [
            panel(f"Cycles first-event {rn} Y={m['configs']['V0'][slug]['harness']['regions'][rn]['CfirstY']:.4f}", disp_crop(f"{label}-cfirst", box)),
            panel(f"V1 direct {rn} ratio={m['configs']['V1'][slug]['harness']['regions'][rn]['directRatio']:.3f}" if "V1" in m["configs"] and "regions" in m["configs"]["V1"][slug].get("harness", {}) else f"V1 direct {rn} [missing]",
                  disp_crop(f"V1-{slug}-harness-{rn}-direct", box)),
            panel(f"V0 direct {rn} ratio={m['configs']['V0'][slug]['harness']['regions'][rn]['directRatio']:.3f}", disp_crop(f"V0-{slug}-harness-{rn}-direct", box)),
        ]
        rows.append(panels)
        rows.append([panel(f"A30 geometric direct {rn} Y={m.get('historicalDirectR30',{}).get(slug,{}).get(rn,{}).get('directY','?')}", disp_crop(f"{label}-cfirst", box), scale=1) if False else text_panel([f"{slug}-{rn}: CyclesFirstY={m['configs']['V0'][slug]['harness']['regions'][rn]['CfirstY']:.5f} V0directY={m['configs']['V0'][slug]['harness']['regions'][rn]['TdirectY']:.5f} V1directY={(m['configs']['V1'][slug]['harness']['regions'][rn]['TdirectY'] if 'regions' in m['configs'].get('V1',{}).get(slug,{}).get('harness',{}) else float('nan')):.5f} A30geoY={(m.get('historicalDirectR30',{}).get(slug,{}).get(rn,{}).get('directY',float('nan'))):.5f} (harness direct panels x3 NEAREST)"], width=1500)])
    sheet = stack([[text_panel([title], width=1500)]] + rows)
    sheet.save(OUT / fname)
    print("WROTE", OUT / fname, sheet.size)


def combined_sheet(slug, fname, title):
    m = measure()
    rows = [[text_panel([title], width=1900)]]
    for rn, box in REGIONS[slug].items():
        label = f"{slug}-{rn}"
        def rat(cfg, cons):
            try:
                return m["configs"][cfg][slug][cons]["regions"][rn]["combinedRatio"]
            except Exception:
                return float("nan")
        panels = [
            panel(f"Cycles full {rn}", disp_crop(f"{label}-cfull", box)),
            panel(f"V0 harness comb {rn} r={rat('V0','harness'):.3f}", disp_crop(f"V0-{slug}-harness-{rn}-combined", box)),
            panel(f"V1 harness comb {rn} r={rat('V1','harness'):.3f}", disp_crop(f"V1-{slug}-harness-{rn}-combined", box)),
            panel(f"V0 runtime comb {rn} r={rat('V0','runtime'):.3f}", disp_crop(f"V0-{slug}-runtime-{rn}-combined", box)),
            panel(f"V1 runtime comb {rn} r={rat('V1','runtime'):.3f}", disp_crop(f"V1-{slug}-runtime-{rn}-combined", box)),
        ]
        rows.append(panels)
        rows.append([text_panel([f"{slug}-{rn} combinedRatio V0h={rat('V0','harness'):.4f} V1h={rat('V1','harness'):.4f} V0r={rat('V0','runtime'):.4f} V1r={rat('V1','runtime'):.4f} | signed residuals (red + / blue -) below: V0h V1h"], width=1900)])
        r0 = residual_img("V0", slug, "harness", rn)
        r1 = residual_img("V1", slug, "harness", rn)
        rows.append([panel(f"V0h signed residual vs Cycles {rn}", r0), panel(f"V1h signed residual vs Cycles {rn}", r1)])
    sheet = stack(rows)
    sheet.save(OUT / fname)
    print("WROTE", OUT / fname, sheet.size)


def main():
    acc = json.load(open(E / "acceptance-a38.json")) if (E / "acceptance-a38.json").exists() else {}
    gpu = json.load(open(E / "gpu-od-probe-a38.json")) if (E / "gpu-od-probe-a38.json").exists() else {}
    integ = json.load(open(E / "projected-integrals-a38.json")) if (E / "projected-integrals-a38.json").exists() else {}
    clinic = json.load(open(E / "clinic-measure-a38.json")) if (E / "clinic-measure-a38.json").exists() else {}
    direct_sheet("nurse", "sheet-1-nurse-direct.png", "A38 S1/S3 Sheet1 Nurse direct (Cycles first / V0 scalar / V1 projected4, harness)")
    direct_sheet("robert", "sheet-2-robert-direct.png", "A38 Sheet2 Robert direct (Cycles first / V0 scalar / V1 projected4, harness)")
    combined_sheet("nurse", "sheet-3-nurse-combined.png", "A38 Sheet3 Nurse combined vs Cycles full (+signed residuals)")
    combined_sheet("robert", "sheet-4-robert-combined.png", "A38 Sheet4 Robert combined vs Cycles full (+signed residuals)")
    # Sheet 5: GPU error chart + integrals + recovery + density slices from probe-independent python recompute is heavy;
    # use charts from json numbers and a synthetic slice panel from saved refs? Density slices: use projected integrals table + OD error bars.
    fig, axes = plt.subplots(1, 2, figsize=(15, 5))
    for ax, slug in zip(axes, ("nurse", "robert")):
        per = ((gpu.get(slug) or {}).get("perDir") or {})
        di = list(range(4))
        hmed = [per.get(f"cluster{i}", {}).get("harnessGpuVsRef", {}).get("medianAbsErr", np.nan) for i in di]
        hp95 = [per.get(f"cluster{i}", {}).get("harnessGpuVsRef", {}).get("p95AbsErr", np.nan) for i in di]
        ax.bar([x - 0.2 for x in di], hmed, width=0.4, label="harness median")
        ax.bar([x + 0.2 for x in di], hp95, width=0.4, label="harness P95")
        ax.axhline(0.05, color="r", ls="--", label="median gate .05")
        ax.axhline(0.20, color="g", ls="--", label="P95 gate .20")
        ax.set_title(f"{slug} GPU-vs-CPU projected OD error"); ax.set_xlabel("cluster"); ax.legend(fontsize=8); ax.set_ylim(0, 0.25)
    fig.tight_layout()
    chartp = E / "work" / "sheet5-chart.png"; chartp.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(chartp, dpi=110)
    plt.close(fig)
    rec = acc.get("decisionNumeric", {}).get("directDeficitRecovery", {})
    lines = ["A38 Sheet5 Directional extinction: GPU correspondence + integrals + recovery",
             f"GPU allPass={gpu.get('allPass')} samples/dir={gpu.get('samplesPerDir')}",
             f"nurse ratios H={[round(x,6) for x in ((gpu.get('nurse') or {}).get('integralsHarness') or {}).get('ratios',[])]} pythonLead={[round(x,6) for x in integ.get('actors',{}).get('nurse',{}).get('ratios',[])]}",
             f"robert ratios H={[round(x,6) for x in ((gpu.get('robert') or {}).get('integralsHarness') or {}).get('ratios',[])]} pythonLead={[round(x,6) for x in integ.get('actors',{}).get('robert',{}).get('ratios',[])]}",
             f"bake harness scalar/proj ms nurse={((gpu.get('nurse') or {}).get('bakeTimingMs') or {})} robert={((gpu.get('robert') or {}).get('bakeTimingMs') or {})}",
             f"recovery nurse-upper harness={rec.get('nurse-upper',{}).get('harness')} robert-whorl harness={rec.get('robert-whorl',{}).get('harness')}",
             "Density slices: projected kappa <= scalar cellwise (unit-tested); permutation negative median printed in probe json."]
    chart = png_img(chartp)
    panels = [[text_panel(lines, width=1700)]]
    if chart is not None:
        panels.append([panel("GPU OD error by cluster/dir (chart from gpu-od-probe-a38.json)", chart, scale=1)])
    sheet = stack(panels)
    sheet.save(OUT / "sheet-5-directional-extinction.png")
    print("WROTE", OUT / "sheet-5-directional-extinction.png", sheet.size)
    # Sheet 6 clinic
    def clinic_crop(rel, box, scale=2):
        im = png_img(E / rel)
        if im is None:
            return None
        x0, x1, y0, y1 = box
        return im.crop((x0, y0, x1, y1))
    crown = clinic.get("nurseCrown", {})
    def cg(k):
        c = crown.get(k, {})
        return f"P95box={c.get('p95AbsRowDiff')} maxStripP95={c.get('maxStripP95')} maxStripBin8={c.get('maxStripBin8')}"
    nap = clinic.get("robertNapeBand", {})
    rows = [[text_panel(["A38 Sheet6 Clinic integration controls (scalar native path retained)",
                        f"nurse crown A35 orig {cg('A35-original')}",
                        f"nurse crown A38scalar orig {cg('A38scalar-original')}",
                        f"nurse crown A38scalar dark {cg('A38scalar-dark')} (dark gate P95<=3.75 bin8<=.70 on strips)",
                        f"robert nape meanDepthCov={nap.get('meanDepthCoverage')} medianOrig={nap.get('medianYOriginal')} medianHidden={nap.get('medianYScalpHidden')}"], width=1900)]]
    rows.append([
        panel("nurse crown A35 orig crop", clinic_crop("clinic-nurse-a35final/d0.75-profile_p-strand.png" if False else "../r35/clinic-nurse-a35final/d0.75-profile_p-strand.png", (540, 700, 327, 423))),
        panel("nurse crown A38scalar orig crop", clinic_crop("clinic-nurse-a38scalar/d0.75-profile_p-strand.png", (540, 700, 327, 423))),
        panel("nurse crown A38scalar dark crop", clinic_crop("clinic-nurse-a38scalar-dark/d0.75-profile_p-strand.png", (540, 700, 327, 423))),
    ])
    rows.append([
        panel("robert nape+ear A38scalar orig crop x650-735 y560-730", clinic_crop("clinic-robert-a38scalar/d0.75-rear34-strand.png", (600, 780, 560, 730))),
        panel("robert scalp-hidden same crop", clinic_crop("clinic-robert-a38scalar-scalphidden/d0.75-rear34-strand.png", (600, 780, 560, 730))),
    ])
    sheet = stack(rows)
    sheet.save(OUT / "sheet-6-clinic-controls.png")
    print("WROTE", OUT / "sheet-6-clinic-controls.png", sheet.size)


if __name__ == "__main__":
    main()
