#!/usr/bin/env python3
"""A23 sheets: native crops only (no resizing, no per-panel exposure).
Identical crop rectangle across every column of a row; panels are cropped
from native 1280x1000 captures and concatenated with a 24px label bar.
Columns: A22 ADVANCED / A23 THREE / A23 CYCLES (sheets 1-4).
Sheet 5 visualizes the matched LINEAR coverage arrays (three halfbin vs
Cycles cov.npy): coverage grey, |coverage difference| x3, and the
reference-dense leakage map (red = Cycles cov>=0.98 & three cov<0.5).
Sheet 6: calibration pairs (diffuse card, chrome/grey spheres), synthetic
visibility controls, and secondary live-frozen clinic captures (r22).
Usage: make_sheets.py --evidence-dir E --out-dir DIR
"""
import argparse
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

BAR = 24
BG = (24, 24, 24)
FG = (235, 235, 235)
A22 = "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r22"


def load(p):
    return Image.open(p).convert("RGB")


def panel(img, rect, label):
    crop = img.crop(rect)
    out = Image.new("RGB", (crop.width, crop.height + BAR), BG)
    out.paste(crop, (0, BAR))
    d = ImageDraw.Draw(out)
    d.text((6, 5), label, fill=FG)
    return out


def row_sheet(rows, out_path):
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


def load_halfbin(E, slug, cam, mask=False):
    kind = "advanced-mask" if mask else "advanced"
    files = list((E / f"cap-{kind}-{slug}-{cam}").glob("linear-*.halfbin"))
    assert files, slug + cam
    return np.fromfile(files[0], dtype="<f2").reshape(1000, 1280, 4).astype(np.float64)


def cov_bbox(E, slug, cam, margin=40):
    c = np.load(E / f"cycles-{slug}" / "masks" / f"{cam}-cov.npy")
    ys, xs = np.where(c > 0.5)
    return (max(int(xs.min()) - margin, 0), max(int(ys.min()) - margin, 0),
            min(int(xs.max()) + margin, 1280), min(int(ys.max()) + margin, 1000))


def cov_viz(E, slug, cam):
    """Return (threeGrey, cyclesGrey, absDiffX3, leakageMap) PIL images full-frame."""
    t = np.clip(load_halfbin(E, slug, cam, mask=True)[:, :, 0], 0, 1)
    c = np.clip(np.load(E / f"cycles-{slug}" / "masks" / f"{cam}-cov.npy").astype(np.float64), 0, 1)
    def grey(a):
        return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "L").convert("RGB")
    diff = grey(np.abs(t - c) * 3)
    leak = np.zeros((1000, 1280, 3), dtype=np.uint8)
    leak[:, :] = (c[:, :, None] * 90).astype(np.uint8)  # dim reference coverage base
    m = (c >= 0.98) & (t < 0.5)
    leak[m] = (255, 30, 30)
    ok = (c >= 0.98) & (t >= 0.5)
    leak[ok] = (235, 235, 235)
    return grey(t), grey(c), diff, Image.fromarray(leak)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence-dir", required=True)
    ap.add_argument("--out-dir", required=True)
    args = ap.parse_args()
    E = Path(args.evidence_dir); O = Path(args.out_dir); O.mkdir(parents=True, exist_ok=True)

    def a22adv(slug, cam): return f"{A22}/cap-advanced-{slug}-{cam}" + f"/advanced-{slug}-{cam}.png"
    def adv(slug, cam): return str(E / f"cap-advanced-{slug}-{cam}" / f"advanced-{slug}-{cam}.png")
    def cyc(slug, cam): return str(E / f"cycles-{slug}" / "beauty" / f"{cam}-s0.png")

    def cols(slug, cam, tag):
        return [(a22adv(slug, cam), f"A22 ADVANCED {tag}"),
                (adv(slug, cam), f"A23 THREE {tag}"),
                (cyc(slug, cam), f"A23 CYCLES {tag}")]

    r_n_rear = cov_bbox(E, "nurse", "head_rear34")
    r_n_prof = cov_bbox(E, "nurse", "profile_p")
    r_r_crown = cov_bbox(E, "robert", "crown")
    r_r_rear = cov_bbox(E, "robert", "head_rear34")

    row_sheet([
        (r_n_rear, cols("nurse", "head_rear34", "nurse head_rear34")),
        (r_n_prof, cols("nurse", "profile_p", "nurse profile_p")),
    ], O / "sheet-1-nurse-rear-profile.png")

    row_sheet([
        (r_r_crown, cols("robert", "crown", "robert crown")),
        (r_r_rear, cols("robert", "head_rear34", "robert head_rear34")),
    ], O / "sheet-2-robert-crown-rear34.png")

    row_sheet([
        ((r_n_rear[0] + 40, r_n_rear[1], min(r_n_rear[0] + 340, 1280), r_n_rear[1] + 300),
         cols("nurse", "head_rear34", "nurse crown/part")),
        ((405, 470, 740, 900), cols("nurse", "head_rear34", "nurse ear/neck")),
        ((500, 700, 850, 990), cols("nurse", "profile_p", "nurse shoulder")),
    ], O / "sheet-3-nurse-detail.png")

    row_sheet([
        ((r_r_crown[0] + 100, r_r_crown[1] + 30, min(r_r_crown[0] + 400, 1280), r_r_crown[1] + 330),
         cols("robert", "crown", "robert whorl")),
        ((520, 300, 760, 560), cols("robert", "crown", "robert reflection patches")),
        ((380, 440, 700, 680), cols("robert", "head_rear34", "robert temple")),
        ((420, 540, 860, 680), cols("robert", "head_rear34", "robert rear perimeter")),
    ], O / "sheet-4-robert-detail.png")

    # Sheet 5: linear coverage visualizations (temp full-frame PNGs, then native crops)
    viz_paths = {}
    for slug, cam in [("nurse", "head_rear34"), ("nurse", "profile_p"), ("robert", "crown"), ("robert", "head_rear34")]:
        tg, cg, df, lk = cov_viz(E, slug, cam)
        for name, im in [("three", tg), ("cycles", cg), ("diff", df), ("leak", lk)]:
            p = O / f"_cov-{slug}-{cam}-{name}.png"; im.save(p); viz_paths[(slug, cam, name)] = str(p)
    def rect_for(slug, cam):
        return {"nurse": {"head_rear34": r_n_rear, "profile_p": r_n_prof},
                "robert": {"crown": r_r_crown, "head_rear34": r_r_rear}}[slug][cam]
    rows5 = []
    for slug, cam in [("nurse", "head_rear34"), ("robert", "crown"), ("nurse", "profile_p"), ("robert", "head_rear34")]:
        rows5.append((rect_for(slug, cam), [
            (viz_paths[(slug, cam, "three")], f"THREE linear cov {slug} {cam}"),
            (viz_paths[(slug, cam, "cycles")], f"CYCLES linear cov {slug} {cam}"),
            (viz_paths[(slug, cam, "diff")], f"|three-cycles| x3 {slug} {cam}"),
            (viz_paths[(slug, cam, "leak")], f"dense-ref leakage (red) {slug} {cam}"),
        ]))
    row_sheet(rows5, O / "sheet-5-linear-coverage.png")
    for p in viz_paths.values():
        Path(p).unlink()

    # Sheet 6: calibration pairs + synthetic + clinic secondaries
    FULL = (0, 0, 1280, 1000)
    synth = str(E / "cap-advanced-mask-synthetic-nurse-head_rear34" / "advanced-mask-synthetic-nurse-head_rear34.png")
    row_sheet([
        (FULL, [(str(E / "cap-calib-card-nurse-head_rear34" / "calib-card-nurse-head_rear34.png"), "CALIB diffuse card THREE (AgX)"),
                (str(E / "calib-cycles" / "card.png"), "CALIB diffuse card CYCLES (AgX)")]),
        (FULL, [(str(E / "cap-calib-spheres-nurse-head_rear34" / "calib-spheres-nurse-head_rear34.png"), "CALIB chrome/grey spheres THREE"),
                (str(E / "calib-cycles" / "spheres.png"), "CALIB chrome/grey spheres CYCLES")]),
        ((60, 170, 1080, 610), [(synth, "SYNTHETIC fibres THREE linear-cov mask (display)"),
                                (str(E / "cap-advanced-mask-synthetic-reverse-nurse-head_rear34" / "advanced-mask-synthetic-reverse-nurse-head_rear34.png"), "SYNTHETIC reverse-order (identical)")]),
        (FULL, [(str(E / "clinic-nurse" / "d0.75-profile_p-strand.png"), "CLINIC nurse profile_p live-frozen FRESH (unchanged app)"),
                (str(E / "clinic-robert" / "d0.75-rear34-strand.png"), "CLINIC robert rear34 elevated live-frozen FRESH")]),
    ], O / "sheet-6-calibration-synthetic-clinic.png")
    print("ALL_SHEETS_DONE")


if __name__ == "__main__":
    main()
