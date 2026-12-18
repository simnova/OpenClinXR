#!/usr/bin/env python3
"""A27 sheets (max 6, native PNG crops, labelled panels, consistent crops within a comparison)."""
import pathlib, sys
import cv2
import numpy as np

E = pathlib.Path(sys.argv[1])
P = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17")
OUT = E / "sheets"; OUT.mkdir(parents=True, exist_ok=True)
PW = 620

def load(p):
    im = cv2.imread(str(p))
    assert im is not None, p
    return im

def panel(img, label, crop=None):
    if crop:
        x0, y0, x1, y1 = crop
        img = img[y0:y1, x0:x1]
    h, w = img.shape[:2]
    nh = int(round(PW * h / w))
    img = cv2.resize(img, (PW, nh), interpolation=cv2.INTER_AREA)
    strip = np.zeros((34, PW, 3), np.uint8)
    cv2.putText(strip, label[:72], (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (255, 255, 255), 2, cv2.LINE_AA)
    return np.vstack([strip, img])

def sheet(name, rows):
    # rows: list of list of panel arrays (same row panels padded to same height with black)
    row_imgs = []
    for row in rows:
        mh = max(p.shape[0] for p in row)
        cells = [np.vstack([p, np.zeros((mh - p.shape[0], PW, 3), np.uint8)]) for p in row]
        row_imgs.append(np.hstack(cells))
    W = max(r.shape[1] for r in row_imgs)
    H = sum(r.shape[0] for r in row_imgs)
    canvas = np.zeros((H, W, 3), np.uint8)
    y = 0
    for r in row_imgs:
        canvas[y:y + r.shape[0], :r.shape[1]] = r
        y += r.shape[0]
    out = OUT / name
    cv2.imwrite(str(out), canvas)
    print("SHEET:", out)

def mask_img(halfbin_path, thresh_title=""):
    import json as _j
    meta = _j.load(open(str(halfbin_path).replace(".halfbin", ".json")))
    a = np.fromfile(halfbin_path, dtype="<f2").reshape(meta["height"], meta["width"], 4).astype(np.float32)
    g = np.clip(a[:, :, 0], 0, 1)
    return (g * 255).astype(np.uint8), g

NURSE_CROP = (360, 230, 990, 990)
REAR_CROP = (300, 200, 1050, 990)
ROB_CROP = (260, 210, 940, 780)
CROWN_CROP = (180, 130, 1100, 870)

# Sheet 1 — nurse native clinic (legacy / A26 advanced / A27 advanced / A27 test melanin)
sheet("sheet-1-nurse-clinic.png", [
    [panel(load(E / "clinic-nurse-legacy/d0.75-profile_p-strand.png"), "legacy profile_p", NURSE_CROP),
     panel(load(P / "r26/clinic-nurse-advanced/d0.75-profile_p-strand.png"), "A26 advanced profile_p", NURSE_CROP),
     panel(load(E / "clinic-nurse-advanced-final/d0.75-profile_p-strand.png"), "A27 advanced profile_p", NURSE_CROP),
     panel(load(E / "clinic-nurse-advanced-pigment5/d0.75-profile_p-strand.png"), "A27 test melanin profile_p", NURSE_CROP)],
    [panel(load(E / "clinic-nurse-legacy-rear/d0.75-rear34-strand.png"), "legacy rear34 (A27 mirror cam)", REAR_CROP),
     panel(load(P / "r26/clinic-nurse-advanced/d0.75-rear34-strand.png"), "A26 rear34 saved cam = bay wall", REAR_CROP),
     panel(load(E / "clinic-nurse-advanced-rear/d0.75-rear34-strand.png"), "A27 advanced rear34 (A27 cam)", REAR_CROP),
     panel(load(E / "clinic-nurse-advanced-pigment-rear/d0.75-rear34-strand.png"), "A27 test melanin rear34", REAR_CROP)],
])

# Sheet 2 — robert native clinic
sheet("sheet-2-robert-clinic.png", [
    [panel(load(E / "clinic-robert-legacy/d0.75-rear34-strand.png"), "legacy rear34", ROB_CROP),
     panel(load(P / "r26/clinic-robert-advanced/d0.75-rear34-strand.png"), "A26 advanced rear34", ROB_CROP),
     panel(load(E / "clinic-robert-advanced-final/d0.75-rear34-strand.png"), "A27 advanced rear34", ROB_CROP),
     panel(load(E / "clinic-robert-advanced-pigment-final/d0.75-rear34-strand.png"), "A27 test melanin rear34", ROB_CROP)],
    [panel(load(E / "clinic-robert-legacy/d0.75-crown-strand.png"), "legacy crown", CROWN_CROP),
     panel(load(P / "r26/clinic-robert-advanced/d0.75-crown-strand.png"), "A26 advanced crown", CROWN_CROP),
     panel(load(E / "clinic-robert-advanced-final/d0.75-crown-strand.png"), "A27 advanced crown", CROWN_CROP),
     panel(load(E / "clinic-robert-advanced-pigment-final/d0.75-crown-strand.png"), "A27 test melanin crown", CROWN_CROP)],
])

def disp(tag):
    return load(E / "work" / f"{tag}.png")

# Sheet 3 — nurse controlled (app lab / harness lab / Cycles clinic, common AgX)
sheet("sheet-3-nurse-matched.png", [
    [panel(disp("nurse-appLab"), "app branch (lab, HDRI SSAA)", (340, 230, 1010, 990)),
     panel(disp("nurse-harnessLab"), "shared harness (lab canonical)", (340, 230, 1010, 990)),
     panel(disp("nurse-cyclesClinic"), "Cycles (clinic canonical, cross-frame)", (340, 230, 1010, 990))],
    [panel(disp("nurse-appLab"), "app crown", (430, 250, 900, 560)),
     panel(disp("nurse-harnessLab"), "harness crown", (430, 250, 900, 560)),
     panel(disp("nurse-cyclesClinic"), "Cycles crown", (430, 250, 900, 560))],
    [panel(disp("nurse-appLab"), "app neck+hanging", (500, 600, 960, 990)),
     panel(disp("nurse-harnessLab"), "harness neck+hanging", (500, 600, 960, 990)),
     panel(disp("nurse-cyclesClinic"), "Cycles neck+hanging", (500, 600, 960, 990))],
])

# Sheet 4 — robert controlled
sheet("sheet-4-robert-matched.png", [
    [panel(disp("robert-appLab"), "app branch (lab, HDRI SSAA)", ROB_CROP),
     panel(disp("robert-harnessLab"), "shared harness (lab canonical)", ROB_CROP),
     panel(disp("robert-cyclesClinic"), "Cycles (clinic canonical, cross-frame)", ROB_CROP)],
    [panel(disp("robert-appLab"), "app whorl", (520, 320, 900, 700)),
     panel(disp("robert-harnessLab"), "harness whorl", (520, 320, 900, 700)),
     panel(disp("robert-cyclesClinic"), "Cycles whorl", (520, 320, 900, 700))],
    [panel(disp("robert-appLab"), "app nape", (420, 520, 920, 790)),
     panel(disp("robert-harnessLab"), "harness nape", (420, 520, 920, 790)),
     panel(disp("robert-cyclesClinic"), "Cycles nape", (420, 520, 920, 790))],
])

# Sheet 5 — visibility diagnosis (final-code control sessions)
def ctl_panels(base, view, crop):
    names = [("", "full"), ("-noskull", "skull-off"), ("-noshadow", "hair-shadow-off"),
             ("-ambientonly", "ambient-only"), ("-reflectiononly", "reflection-only"), ("-ambvis", "avg-vis map"), ("-odmap", "OD map")]
    return [panel(load(E / base / f"d0.75-{view}-strand{suf}.png"), f"{view} {lab}", crop) for suf, lab in names]

sheet("sheet-5-visibility.png", [
    ctl_panels("clinic-nurse-advanced-controls", "profile_p", NURSE_CROP),
    ctl_panels("clinic-robert-advanced-controls", "rear34", ROB_CROP),
])

# Sheet 6 — coverage + motion + dark detail
def mask_panel(path, label, crop):
    g8, _ = mask_img(path)
    return panel(cv2.cvtColor(g8, cv2.COLOR_GRAY2BGR), label, crop)

def npy_panel(path, label, crop):
    g = np.load(path).astype(np.float32)
    g8 = (np.clip(g, 0, 1) * 255).astype(np.uint8)
    return panel(cv2.cvtColor(g8, cv2.COLOR_GRAY2BGR), label, crop)

appm_n, appm_ng = mask_img(E / "cap-appmask-nurse-a27-profile_p/linear-appmask-nurse-a27-profile_p.halfbin")
harm_n, harm_ng = mask_img(E / "cap-advanced-mask-nurse-a27-lab-profile_p/linear-advanced-mask-nurse-a27-lab-profile_p.halfbin")
diff_n = (np.clip(np.abs(appm_ng - harm_ng) * 4, 0, 1) * 255).astype(np.uint8)
mcrop = (340, 230, 1010, 990)
sheet("sheet-6-coverage-motion.png", [
    [panel(cv2.cvtColor(appm_n, cv2.COLOR_GRAY2BGR), "nurse app mask (lab)", mcrop),
     panel(cv2.cvtColor(harm_n, cv2.COLOR_GRAY2BGR), "nurse harness mask (lab)", mcrop),
     panel(cv2.cvtColor(diff_n, cv2.COLOR_GRAY2BGR), "nurse |app-harness| x4", mcrop),
     npy_panel(E / "cycles-clinic-nurse-a27/masks/profile_p-cov.npy", "nurse Cycles coverage", mcrop)],
    [panel(load(E / "clinic-nurse-advanced-pigment5/d0.75-profile_p-strand.png"), "nurse dark pigment detail", (500, 600, 960, 990)),
     panel(load(E / "clinic-robert-advanced-pigment-final/d0.75-rear34-strand.png"), "robert dark pigment detail", (420, 300, 920, 780)),
     panel(load(E / "clinic-nurse-advanced-flexm12/d0.75-profile_p-strand.png"), "nurse flex -12deg", NURSE_CROP),
     panel(load(E / "clinic-robert-advanced-flexm12/d0.75-rear34-strand.png"), "robert flex -12deg", ROB_CROP)],
])
print("SHEETS_DONE")
