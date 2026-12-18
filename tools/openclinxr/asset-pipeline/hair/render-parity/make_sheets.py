#!/usr/bin/env python3
"""A22 sheets: native crops only (no resizing, no per-panel exposure).
Identical crop rectangle across every column of a row; panels are cropped
from the native 1280x1000 captures and concatenated with a 24px label bar.
Usage: make_sheets.py --evidence-dir E --out-dir DIR
"""
import argparse
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

BAR = 24
BG = (24, 24, 24)
FG = (235, 235, 235)


def load(p):
    return Image.open(p).convert("RGB")


def cov_bbox_rect(mask_path, margin=50, fixed=None):
    if fixed:
        return fixed
    m = np.asarray(Image.open(mask_path).convert("L")) > 128
    ys, xs = np.where(m)
    x0 = max(int(xs.min()) - margin, 0); x1 = min(int(xs.max()) + margin, 1280)
    y0 = max(int(ys.min()) - margin, 0); y1 = min(int(ys.max()) + margin, 1000)
    return (x0, y0, x1, y1)


def panel(img, rect, label):
    crop = img.crop(rect)
    out = Image.new("RGB", (crop.width, crop.height + BAR), BG)
    out.paste(crop, (0, BAR))
    d = ImageDraw.Draw(out)
    d.text((6, 5), label, fill=FG)
    return out


def row_sheet(rows, out_path):
    """rows: list of (rect, [(image_path,label),...]) with equal rects per row."""
    widths = []
    total_h = 0
    rendered = []
    for rect, cols in rows:
        ps = [panel(load(p), rect, lab) for p, lab in cols]
        w = sum(p.width for p in ps)
        h = max(p.height for p in ps)
        widths.append(w)
        rendered.append((ps, w, h))
        total_h += h
    W = max(widths)
    sheet = Image.new("RGB", (W, total_h), BG)
    y = 0
    for ps, w, h in rendered:
        x = 0
        for p in ps:
            sheet.paste(p, (x, y))
            x += p.width
        y += h
    sheet.save(out_path)
    print(f"WROTE {out_path} {sheet.size}")


def diff_image(a_path, b_path, rect, gain=2.0):
    # Full-frame difference; the row panel applies the shared crop rect.
    a = np.asarray(load(a_path)).astype(np.float64)
    b = np.asarray(load(b_path)).astype(np.float64)
    d = np.clip(np.abs(a - b) * gain, 0, 255).astype(np.uint8)
    return Image.fromarray(d)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence-dir", required=True)
    ap.add_argument("--out-dir", required=True)
    args = ap.parse_args()
    E = Path(args.evidence_dir); O = Path(args.out_dir); O.mkdir(parents=True, exist_ok=True)

    def leg(slug, cam): return str(E / f"cap-legacy-{slug}-{cam}" / f"legacy-{slug}-{cam}.png")
    def adv(slug, cam): return str(E / f"cap-advanced-{slug}-{cam}" / f"advanced-{slug}-{cam}.png")
    def cyc(slug, cam): return str(E / f"cycles-{slug}" / "beauty" / f"{cam}-s0.png")
    def advm(slug, cam): return str(E / f"cap-advanced-mask-{slug}-{cam}" / f"advanced-mask-{slug}-{cam}.png")
    def cov(slug, cam): return str(E / f"cycles-{slug}" / "masks" / f"{cam}-cov.png")

    # Sheet 1: nurse rear34 + profile, LEGACY / ADVANCED / CYCLES
    r_rear = cov_bbox_rect(cov("nurse", "head_rear34"))
    r_prof = cov_bbox_rect(cov("nurse", "profile_p"))
    row_sheet([
        (r_rear, [(leg("nurse", "head_rear34"), "LEGACY nurse head_rear34"),
                 (adv("nurse", "head_rear34"), "ADVANCED nurse head_rear34"),
                 (cyc("nurse", "head_rear34"), "CYCLES nurse head_rear34")]),
        (r_prof, [(leg("nurse", "profile_p"), "LEGACY nurse profile_p"),
                 (adv("nurse", "profile_p"), "ADVANCED nurse profile_p"),
                 (cyc("nurse", "profile_p"), "CYCLES nurse profile_p")]),
    ], O / "sheet-1-nurse-rear-profile.png")

    # Sheet 2: robert crown + rear34
    r_crown = cov_bbox_rect(cov("robert", "crown"))
    r_r34 = cov_bbox_rect(cov("robert", "head_rear34"))
    row_sheet([
        (r_crown, [(leg("robert", "crown"), "LEGACY robert crown"),
                   (adv("robert", "crown"), "ADVANCED robert crown"),
                   (cyc("robert", "crown"), "CYCLES robert crown")]),
        (r_r34, [(leg("robert", "head_rear34"), "LEGACY robert head_rear34"),
                 (adv("robert", "head_rear34"), "ADVANCED robert head_rear34"),
                 (cyc("robert", "head_rear34"), "CYCLES robert head_rear34")]),
    ], O / "sheet-2-robert-crown-rear34.png")

    # Sheet 3: nurse detail crops (crown/part from rear34, shoulder/silhouette from profile)
    d_crown = (r_rear[0] + 60, r_rear[1] + 10, r_rear[0] + 360, r_rear[1] + 310)
    d_shoulder = (r_prof[0] + 180, r_prof[1] + 420, r_prof[0] + 480, r_prof[1] + 720)
    row_sheet([
        (d_crown, [(leg("nurse", "head_rear34"), "LEGACY nurse crown/part detail"),
                   (adv("nurse", "head_rear34"), "ADVANCED nurse crown/part detail"),
                   (cyc("nurse", "head_rear34"), "CYCLES nurse crown/part detail")]),
        (d_shoulder, [(leg("nurse", "profile_p"), "LEGACY nurse shoulder detail"),
                      (adv("nurse", "profile_p"), "ADVANCED nurse shoulder detail"),
                      (cyc("nurse", "profile_p"), "CYCLES nurse shoulder detail")]),
    ], O / "sheet-3-nurse-detail.png")

    # Sheet 4: robert whorl / fibre / rear texture details
    d_whorl = (r_crown[0] + 120, r_crown[1] + 40, r_crown[0] + 420, r_crown[1] + 340)
    d_rear = (r_r34[0] + 80, r_r34[1] + 120, r_r34[0] + 400, r_r34[1] + 440)
    row_sheet([
        (d_whorl, [(leg("robert", "crown"), "LEGACY robert whorl detail"),
                   (adv("robert", "crown"), "ADVANCED robert whorl detail"),
                   (cyc("robert", "crown"), "CYCLES robert whorl detail")]),
        (d_rear, [(leg("robert", "head_rear34"), "LEGACY robert rear texture"),
                  (adv("robert", "head_rear34"), "ADVANCED robert rear texture"),
                  (cyc("robert", "head_rear34"), "CYCLES robert rear texture")]),
    ], O / "sheet-4-robert-detail.png")

    # Sheet 5: ablations + masks + difference (nurse rear34 primary, robert crown)
    def noshadow(slug, cam): return str(E / f"cap-advanced-noshadow-{slug}-{cam}" / f"advanced-noshadow-{slug}-{cam}.png")
    def notrans(slug, cam): return str(E / f"cap-advanced-notrans-{slug}-{cam}" / f"advanced-notrans-{slug}-{cam}.png")
    tmp = O / "_diff-nurse.png"; diff_image(adv("nurse", "head_rear34"), cyc("nurse", "head_rear34"), r_rear).save(tmp)
    tmp2 = O / "_diff-robert.png"; diff_image(adv("robert", "crown"), cyc("robert", "crown"), r_crown).save(tmp2)
    row_sheet([
        (r_rear, [(adv("nurse", "head_rear34"), "ADVANCED nurse rear34"),
                  (noshadow("nurse", "head_rear34"), "ADV NO-SELF-SHADOW nurse rear34"),
                  (notrans("nurse", "head_rear34"), "ADV NO-TRANSMISSION nurse rear34"),
                  (cyc("nurse", "head_rear34"), "CYCLES nurse rear34")]),
        (r_crown, [(adv("robert", "crown"), "ADVANCED robert crown"),
                   (noshadow("robert", "crown"), "ADV NO-SELF-SHADOW robert crown"),
                   (notrans("robert", "crown"), "ADV NO-TRANSMISSION robert crown"),
                   (cyc("robert", "crown"), "CYCLES robert crown")]),
        (r_rear, [(advm("nurse", "head_rear34"), "ADV MASK nurse rear34"),
                  (cov("nurse", "head_rear34"), "CYCLES COV MASK nurse rear34"),
                  (str(tmp), "|ADV-CYCLES| x2 nurse rear34"),
                  (leg("nurse", "head_rear34"), "LEGACY nurse rear34 (ref)")]),
    ], O / "sheet-5-ablations-masks-diff.png")
    tmp.unlink(); tmp2.unlink()

    # Sheet 6: secondary live-frozen clinic controls + OB shoulder control pair
    R20 = "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r20"
    row_sheet([
        ((330, 250, 950, 950), [(str(E / "clinic-nurse" / "d0.75-rear34-strand.png"), "CLINIC nurse rear34 (live-frozen, new-N)"),
                                (str(E / "clinic-nurse" / "d0.75-profile_p-strand.png"), "CLINIC nurse profile_p (live-frozen, new-N)")]),
        ((330, 250, 950, 950), [(str(E / "clinic-robert" / "d0.75-rear34-strand.png"), "CLINIC robert rear34 adj3 (live-frozen, new-R)"),
                                (f"{R20}/cap-NEW-obaisha-clinic/d0.75-rear34-strand.png", "OB Aisha NEW rear34 (r20 control)")]),
        ((430, 620, 880, 800), [(f"{R20}/cap-SHIPPED-obaisha-clinic/d0.75-rear34-strand.png", "OB shoulder band SHIPPED rear34"),
                                (f"{R20}/cap-NEW-obaisha-clinic/d0.75-rear34-strand.png", "OB shoulder band NEW rear34")]),
    ], O / "sheet-6-clinic-controls.png")
    print("ALL_SHEETS_DONE")


if __name__ == "__main__":
    main()
