"""Item 18z56 probe: shipped Kevin with vitruvian-iris-brown-r114l.png swapped into the eye image, on a scratch copy.

  python3 probe.py glb                       -> kevin-limbus.glb (census: only the eye image moves)
  python3 probe.py profile                   -> radial L* profile, r114 vs r114l brown, eye 0; tex-ab.png (x4 crop)
  python3 probe.py ab <run> <view> x0 y0 x1 y1 <out_stem>  -> <out_stem>-1x.png, -x4.png rows shipped / limbus; diff stats
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[6]
EYES = REPO / "tools/openclinxr/asset-pipeline/eyes"
sys.path.insert(0, str(EYES))
from apply_vitruvian_eye_texture import find_eye_image, read_glb, write_glb  # noqa: E402

SHIPPED = REPO / "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"
PNG = EYES / "vitruvian/vitruvian-iris-brown-r114l.png"
OLD = EYES / "vitruvian/vitruvian-iris-brown-r114.png"


def segs(doc, b):
    out = []
    for im in doc["images"]:
        v = doc["bufferViews"][im["bufferView"]]
        out.append(bytes(b[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]))
    return out


def glb():
    doc, b = read_glb(SHIPPED)
    before = segs(doc, b)
    i, _ = find_eye_image(doc)
    assert before[i] == OLD.read_bytes(), "shipped Kevin eye is not the -r114 brown"
    bv = doc["images"][i]["bufferView"]
    v = doc["bufferViews"][bv]
    s, n = v.get("byteOffset", 0), v["byteLength"]
    new = PNG.read_bytes()
    delta = len(new) - n
    b = b[:s] + new + b[s + n:]
    for j, w in enumerate(doc["bufferViews"]):
        if j == bv:
            w["byteLength"] = len(new)
        elif w.get("byteOffset", 0) > s:
            w["byteOffset"] = w.get("byteOffset", 0) + delta
    doc["buffers"][0]["byteLength"] = len(b)
    doc["images"][i]["name"] = PNG.stem
    out = HERE / "kevin-limbus.glb"
    write_glb(out, doc, b)
    d2, b2 = read_glb(out)
    after = segs(d2, b2)
    moved = [k for k in range(len(before)) if before[k] != after[k]]
    assert moved == [i] and after[i] == new, moved
    print(f"eye image {i} swapped, moved {moved}; {out} {out.stat().st_size} B")


def lstar(rgb8):
    c = rgb8.astype(float) / 255
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    y = lin @ np.array([0.2126, 0.7152, 0.0722])
    return np.where(y > 216 / 24389, 116 * np.cbrt(y) - 16, y * 24389 / 27)


def profile():
    cx, cy, R = 296.9, 723.9, 0.39 * 0.285 * 1024
    yy, xx = np.mgrid[0:1024, 0:1024] + 0.0
    d = np.hypot(xx - cx, yy - cy) / R
    ims = [np.array(Image.open(p).convert("RGB")) for p in (OLD, PNG)]
    ls = [lstar(a) for a in ims]
    print("d      r114   r114l")
    for lo in np.arange(0.80, 1.20, 0.02):
        m = (d >= lo) & (d < lo + 0.02)
        print(f"{lo:.2f}  {np.median(ls[0][m]):6.1f} {np.median(ls[1][m]):6.1f}")
    box = (int(cx - 140), int(cy - 140), int(cx + 140), int(cy + 140))
    crops = [Image.fromarray(a).crop(box) for a in ims]
    sheet = Image.new("RGB", (560 + 4, 280), (255, 255, 255))
    sheet.paste(crops[0], (0, 0)); sheet.paste(crops[1], (284, 0))
    sheet.resize((sheet.width * 2, sheet.height * 2), Image.NEAREST).save(HERE / "tex-ab.png")


def ab(run, view, x0, y0, x1, y1, stem):
    box = (int(x0), int(y0), int(x1), int(y1))
    ims = [Image.open(f"{run}/assets/{p}/{view}.png").convert("RGB").crop(box)
           for p in ("mpfb-peds-nurse-kevin", "kevin-limbus")]
    w, h = ims[0].size
    sheet = Image.new("RGB", (w, 2 * h + 2), (255, 255, 255))
    sheet.paste(ims[0], (0, 0)); sheet.paste(ims[1], (0, h + 2))
    sheet.save(f"{stem}-1x.png")
    sheet.resize((w * 4, (2 * h + 2) * 4), Image.NEAREST).save(f"{stem}-x4.png")
    a, b = (np.asarray(im).astype(int) for im in ims)
    ch = (a != b).any(-1)
    dl = lstar(b.astype(np.uint8)) - lstar(a.astype(np.uint8))
    print(f"{view}: px changed {int(ch.sum())}, mean dL* {dl[ch].mean() if ch.any() else 0:+.2f}, "
          f"min dL* {dl.min():+.2f}, max dL* {dl.max():+.2f}")
    ys, xs = np.nonzero(ch)
    if ch.any():
        print(f"changed bbox x {xs.min() + box[0]}-{xs.max() + box[0]}, y {ys.min() + box[1]}-{ys.max() + box[1]}")


if __name__ == "__main__":
    {"glb": glb, "profile": profile, "ab": ab}[sys.argv[1]](*sys.argv[2:])
