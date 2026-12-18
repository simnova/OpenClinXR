#!/usr/bin/env python3
"""A26 sheets: native crops only, identical rectangles within each row, no resizing."""
import json, pathlib
from PIL import Image

E = pathlib.Path("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r26")
S = E / "sheets"
S.mkdir(parents=True, exist_ok=True)

def bench_entry(slug, mode, view):
    bench = json.loads((E / f"clinic-{slug}-{mode}/bench.json").read_text())
    return next(r for r in bench if r.get("kind") == "strand" and r["view"] == view)

def bbox_from_landmarks(entry, keys=None, pad=90):
    lm = entry["landmarks"]
    pts = [v for k, v in lm.items() if keys is None or k in keys]
    xs = [p["px"] for p in pts]; ys = [p["py"] for p in pts]
    x0 = max(0, int(min(xs) - pad)); x1 = min(1280, int(max(xs) + pad))
    y0 = max(0, int(min(ys) - pad)); y1 = min(1000, int(max(ys) + pad))
    return (x0, y0, x1, y1)

def crop(path, box):
    return Image.open(path).convert("RGB").crop(box)

def paste_rows(rows, out_path, gap=6):
    # rows: list of list of PIL images (same size within row)
    w = max(sum(im.width for im in row) + gap * (len(row) - 1) for row in rows)
    h = sum(row[0].height for row in rows) + gap * (len(rows) - 1)
    canvas = Image.new("RGB", (w, h), (24, 24, 24))
    y = 0
    for row in rows:
        x = 0
        for im in row:
            canvas.paste(im, (x, y))
            x += im.width + gap
        y += row[0].height + gap
    canvas.save(out_path)
    print("wrote", out_path, canvas.size)

MODES = ["legacy", "advanced", "advanced-pigment"]

# Sheet 1: nurse clinic (profile_p, rear34) x (legacy, advanced, pigment)
rows = []
for view in ["profile_p", "rear34"]:
    box = bbox_from_landmarks(bench_entry("nurse", "legacy", view), pad=110)
    rows.append([crop(E / f"clinic-nurse-{m}" / f"d0.75-{view}-strand.png", box) for m in MODES])
paste_rows(rows, S / "sheet-1-nurse-clinic.png")

# Sheet 2: robert clinic (rear34, crown) x modes
rows = []
for view in ["rear34", "crown"]:
    box = bbox_from_landmarks(bench_entry("robert", "legacy", view), pad=110)
    rows.append([crop(E / f"clinic-robert-{m}" / f"d0.75-{view}-strand.png", box) for m in MODES])
paste_rows(rows, S / "sheet-2-robert-clinic.png")

# Sheet 3: nurse matched comparison profile_p — app HDRI attempt (magenta failure
# frame as captured) / harness clinicworld / harness mask (Cycles pending at
# handback; see RESULT). Same crop rectangle (landmark bbox) for all panels.
box = bbox_from_landmarks(bench_entry("nurse", "legacy", "profile_p"), pad=110)
app_hdri = crop(E / "clinic-nurse-advanced-hdri/d0.75-profile_p-strand.png", box)
harness_png = sorted((E / "cap-advanced-env1024-nurse-clinicworld-profile_p").glob("*.png"))[0]
mask_png = sorted((E / "cap-advanced-mask-nurse-clinicworld-profile_p").glob("*.png"))[0]
cycles_panel = None
cyc = E / "cycles-clinic-nurse"
for cand in sorted(cyc.rglob("*.png")) if cyc.exists() else []:
    if "profile_p" in cand.name:
        cycles_panel = cand
        break
third = crop(cycles_panel, box) if cycles_panel else crop(mask_png, box)
paste_rows([[app_hdri, crop(harness_png, box), third]], S / "sheet-3-nurse-matched.png")
print("sheet3 third panel:", cycles_panel or mask_png)

# Sheet 4: robert matched comparison rear34 — app native advanced (disclosed
# non-HDRI fallback evidence) / harness clinicworld / mask-or-Cycles.
box = bbox_from_landmarks(bench_entry("robert", "legacy", "rear34"), pad=110)
harness_png = sorted((E / "cap-advanced-env1024-robert-clinicworld-rear34").glob("*.png"))[0]
mask_png = sorted((E / "cap-advanced-mask-robert-clinicworld-rear34").glob("*.png"))[0]
paste_rows([[crop(E / "clinic-robert-advanced/d0.75-rear34-strand.png", box),
             crop(harness_png, box), crop(mask_png, box)]], S / "sheet-4-robert-matched.png")

# Sheet 5: native detail — nurse ear/neck crops (legacy/advanced/pigment),
# robert whorl/temple/nape crops (legacy/advanced/pigment)
nurse_detail_box = bbox_from_landmarks(
    bench_entry("nurse", "legacy", "profile_p"),
    keys={"ear_top_p", "ear_bottom_p", "tragus_p", "behind_p", "crown"}, pad=70)
robert_detail_box = bbox_from_landmarks(
    bench_entry("robert", "legacy", "rear34"),
    keys={"ear_top_p", "ear_bottom_p", "behind_p", "crown"}, pad=70)
rows = [
    [crop(E / f"clinic-nurse-{m}" / "d0.75-profile_p-strand.png", nurse_detail_box) for m in MODES],
    [crop(E / f"clinic-robert-{m}" / "d0.75-rear34-strand.png", robert_detail_box) for m in MODES],
]
paste_rows(rows, S / "sheet-5-native-detail.png")

# Sheet 6: controls + motion
nurse_box = bbox_from_landmarks(bench_entry("nurse", "advanced", "profile_p"), pad=110)
robert_box = bbox_from_landmarks(bench_entry("robert", "advanced", "rear34"), pad=110)
rows = [
    [crop(E / "clinic-nurse-advanced/d0.75-profile_p-strand.png", nurse_box),
     crop(E / "clinic-nurse-advanced/d0.75-profile_p-strand-noshadow.png", nurse_box),
     crop(E / "clinic-nurse-advanced/d0.75-profile_p-strand-notrans.png", nurse_box)],
    [crop(E / "clinic-robert-advanced/d0.75-rear34-strand.png", robert_box),
     crop(E / "clinic-robert-advanced/d0.75-rear34-strand-noshadow.png", robert_box),
     crop(E / "clinic-robert-advanced/d0.75-rear34-strand-notrans.png", robert_box)],
    [crop(E / "clinic-nurse-advanced/d0.75-profile_p-strand.png", nurse_box),
     crop(E / "clinic-nurse-advanced-flexm12/d0.75-profile_p-strand.png", nurse_box),
     crop(E / "clinic-robert-advanced-flexm12/d0.75-rear34-strand.png", robert_box)],
]
paste_rows(rows, S / "sheet-6-controls-motion.png")
print("sheets done")
