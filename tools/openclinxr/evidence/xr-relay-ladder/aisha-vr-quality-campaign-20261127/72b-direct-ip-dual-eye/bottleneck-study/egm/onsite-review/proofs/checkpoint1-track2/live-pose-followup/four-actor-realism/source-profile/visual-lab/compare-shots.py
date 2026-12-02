#!/usr/bin/env python3
"""compare-shots.py — stdlib-only static screenshot A/B comparison (visual-lab/).

Decodes two Chrome toDataURL PNGs (8-bit RGB/RGBA, non-interlaced) with zlib
+ manual unfiltering — no Pillow, no numpy — then reports exact pixel metrics:

  full frame: pixels_total, bytes_differ, pixels_differ (any channel),
    frac_differ, per-channel maxAbs / MAE / meanSigned (bias) / frac>1/2/3 LSB
    exact 256-bin abs-diff histograms per channel (p95/p99 derived, no bins lost)
  ROI: same metric subset for approximate fractional rects (face-ish center
    band per eye, door right-side, hair top band), registered to the fixed
    1792x1792 eye geometry and LABELED APPROXIMATE. World-anchor refinement
    is coordinator follow-up, not claimed here.

No thresholds, no pass/fail invention: exit 0 always with a JSON report plus
a one-line verdict of BIT_EXACT (0 differing pixels) or the measured deltas.
The run-quality-ab.sh wrapper applies the gating rule (bit-exact iff the
repeat-baseline pair itself is bit-exact; otherwise variant deltas are
reported against the measured noise floor).

Usage:
  python3 compare-shots.py --a A.png --b B.png --out report.json [--self-test]
  python3 compare-shots.py --self-test   # CPU-only codec round-trip check
"""
import argparse
import hashlib
import json
import struct
import sys
import zlib

# Approximate fractional ROIs on the FULL canvas (x0,y0,x1,y1 as fractions).
# Canvas is normal SBS: left eye x in [0,0.5), right eye x in [0.5,1).
# Four actors span the room; these rects are documented approximations for
# directional triage only (face/door/hair "as feasible"), NOT world anchors.
ROIS = {
    # center band of each eye ~ actor cluster / face height
    "face-band": (0.18, 0.30, 0.82, 0.62),
    # right portion of the room ~ door / reveal head area
    "door-right": (0.55, 0.10, 0.95, 0.75),
    # upper band ~ hair / bangs height
    "hair-top": (0.15, 0.18, 0.85, 0.42),
    # lower band ~ cloth / chair control (expected-stable reference)
    "cloth-floor": (0.10, 0.62, 0.90, 0.95),
}


def decode_png(path):
    raw = open(path, "rb").read()
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path}: not a PNG")
    pos, w, h, bitd, ctyp, comp, filt, inter = 8, None, None, None, None, None, None, None
    idat = bytearray()
    while pos + 8 <= len(raw):
        (ln,) = struct.unpack(">I", raw[pos:pos + 4])
        typ = raw[pos + 4:pos + 8]
        data = raw[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if typ == b"IHDR":
            w, h, bitd, ctyp, comp, filt, inter = struct.unpack(">IIBBBBB", data)
        elif typ == b"IDAT":
            idat += data
        elif typ == b"IEND":
            break
    if w is None:
        raise ValueError(f"{path}: missing IHDR")
    if bitd != 8 or ctyp not in (2, 6) or comp != 0 or filt != 0 or inter != 0:
        raise ValueError(f"{path}: unsupported PNG (want 8-bit RGB/RGBA non-interlaced, got bitd={bitd} ctyp={ctyp} inter={inter})")
    ch = 3 if ctyp == 2 else 4
    stride = w * ch
    pix = zlib.decompress(bytes(idat))
    if len(pix) != h * (stride + 1):
        raise ValueError(f"{path}: IDAT size mismatch ({len(pix)} vs {h * (stride + 1)})")
    out = bytearray(w * h * ch)
    prev = bytearray(stride)
    p = 0
    for y in range(h):
        f = pix[p]
        p += 1
        cur = bytearray(pix[p:p + stride])
        p += stride
        if f == 1:
            for i in range(ch, stride):
                cur[i] = (cur[i] + cur[i - ch]) & 0xFF
        elif f == 2:
            for i in range(stride):
                cur[i] = (cur[i] + prev[i]) & 0xFF
        elif f == 3:
            for i in range(stride):
                a = cur[i - ch] if i >= ch else 0
                cur[i] = (cur[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif f == 4:
            for i in range(stride):
                a = cur[i - ch] if i >= ch else 0
                b = prev[i]
                c = prev[i - ch] if i >= ch else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                cur[i] = (cur[i] + pr) & 0xFF
        elif f != 0:
            raise ValueError(f"{path}: unknown filter {f} at row {y}")
        out[y * stride:(y + 1) * stride] = cur
        prev = cur
    return w, h, ch, bytes(out)


def encode_png_rgba(w, h, px):
    """Minimal encoder for --self-test only (filter 0, one IDAT)."""
    ch = 4
    stride = w * ch
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += px[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    comp = zlib.compress(bytes(raw), 6)

    def chunk(typ, data):
        c = struct.pack(">I", len(data)) + typ + data
        return c + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", comp) + chunk(b"IEND", b""))


def channel_stats(a, b, ch, idx):
    n = len(a) // ch
    maxa, s_abs, s_sgn = 0, 0, 0
    hist = [0] * 256
    over = [0, 0, 0]  # >1, >2, >3 LSB
    av = memoryview(a)
    bv = memoryview(b)
    for k in range(n):
        d = int(bv[k * ch + idx]) - int(av[k * ch + idx])
        ad = abs(d)
        if ad > maxa:
            maxa = ad
        s_abs += ad
        s_sgn += d
        hist[ad] += 1
        if ad > 1:
            over[0] += 1
        if ad > 2:
            over[1] += 1
        if ad > 3:
            over[2] += 1
    return {
        "maxAbs": maxa,
        "mae": s_abs / n,
        "meanSigned": s_sgn / n,
        "fracGt1LSB": over[0] / n,
        "fracGt2LSB": over[1] / n,
        "fracGt3LSB": over[2] / n,
        "absHist256": hist,
    }


def full_metrics(a, b, w, h, ch):
    n = w * h
    pix_diff = 0
    byte_diff = 0
    for k in range(n * ch):
        if a[k] != b[k]:
            byte_diff += 1
    # pixel-level: any channel differs
    if ch == 4:
        for k in range(n):
            o = k * 4
            if a[o] != b[o] or a[o + 1] != b[o + 1] or a[o + 2] != b[o + 2] or a[o + 3] != b[o + 3]:
                pix_diff += 1
    else:
        for k in range(n):
            o = k * 3
            if a[o] != b[o] or a[o + 1] != b[o + 1] or a[o + 2] != b[o + 2]:
                pix_diff += 1
    names = ["R", "G", "B", "A"] if ch == 4 else ["R", "G", "B"]
    per = {names[i]: channel_stats(a, b, ch, i) for i in range(ch)}
    return {
        "pixelsTotal": n,
        "bytesDiffer": byte_diff,
        "pixelsDiffer": pix_diff,
        "fracDiffer": pix_diff / n,
        "perChannel": per,
    }


def roi_metrics(a, b, w, h, ch, rect):
    x0, y0, x1, y1 = (int(rect[0] * w), int(rect[1] * h), int(rect[2] * w), int(rect[3] * h))
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(w, x1), min(h, y1)
    sub_a = bytearray()
    sub_b = bytearray()
    stride = w * ch
    for y in range(y0, y1):
        sub_a += a[y * stride + x0 * ch:y * stride + x1 * ch]
        sub_b += b[y * stride + x0 * ch:y * stride + x1 * ch]
    n = (x1 - x0) * (y1 - y0)
    if n <= 0:
        raise ValueError(f"empty ROI {rect}")
    pix_diff = 0
    s_abs = 0
    s_sgn = [0, 0, 0]
    maxa = 0
    for k in range(n):
        ds = [int(sub_b[k * ch + c]) - int(sub_a[k * ch + c]) for c in range(min(ch, 3))]
        ad = max(abs(d) for d in ds)
        if ad > 0:
            pix_diff += 1
        if ad > maxa:
            maxa = ad
        s_abs += sum(abs(d) for d in ds) / len(ds)
        for c in range(len(ds)):
            s_sgn[c] += ds[c]
    return {
        "rectFrac": list(rect),
        "rectPx": [x0, y0, x1, y1],
        "pixelsTotal": n,
        "pixelsDiffer": pix_diff,
        "fracDiffer": pix_diff / n,
        "maxAbsRGB": maxa,
        "maeRGB": s_abs / n,
        "meanSignedRGB": [v / n for v in s_sgn],
    }


def compare(a_path, b_path):
    wa, ha, cha, pa = decode_png(a_path)
    wb, hb, chb, pb = decode_png(b_path)
    if (wa, ha, cha) != (wb, hb, chb):
        raise ValueError(f"geometry mismatch: {wa}x{ha}x{cha} vs {wb}x{hb}x{chb}")
    rep = {
        "scope": "ward-static-quality-compare",
        "a": a_path,
        "b": b_path,
        "geometry": {"width": wa, "height": hb, "channels": cha},
        "sha256": {"a": hashlib.sha256(pa).hexdigest(), "b": hashlib.sha256(pb).hexdigest()},
        "full": full_metrics(pa, pb, wa, ha, cha),
        "roi": {name: roi_metrics(pa, pb, wa, ha, cha, r) for name, r in ROIS.items()},
        "roiNote": "APPROXIMATE fractional rects on fixed 1792 SBS geometry, not world anchors",
    }
    rep["verdict"] = "BIT_EXACT" if rep["full"]["pixelsDiffer"] == 0 else "MEASURED_DELTA"
    return rep


def self_test():
    import os
    import tempfile
    w, h = 37, 23  # odd sizes stress filters/strides
    n = w * h
    px_a = bytearray(n * 4)
    px_b = bytearray(n * 4)
    for k in range(n):
        x, y = k % w, k // w
        px_a[k * 4:(k + 1) * 4] = bytes([(x * 7) & 0xFF, (y * 11) & 0xFF, ((x + y) * 13) & 0xFF, 255])
        px_b[k * 4:(k + 1) * 4] = bytes([(x * 7 + (1 if x == 5 else 0)) & 0xFF, (y * 11) & 0xFF,
                                         ((x + y) * 13 + (3 if y == 9 else 0)) & 0xFF, 255])
    d = tempfile.mkdtemp(prefix="visual-lab-selftest-")
    pa, pb = os.path.join(d, "a.png"), os.path.join(d, "b.png")
    open(pa, "wb").write(encode_png_rgba(w, h, bytes(px_a)))
    open(pb, "wb").write(encode_png_rgba(w, h, bytes(px_b)))
    rep_same = compare(pa, pa)
    assert rep_same["verdict"] == "BIT_EXACT", rep_same
    rep = compare(pa, pb)
    assert rep["verdict"] == "MEASURED_DELTA", rep
    # injected deltas: column x==5 differs by 1 in R (h pixels), row y==9 differs by 3 in B (w pixels)
    assert rep["full"]["perChannel"]["R"]["maxAbs"] == 1, rep["full"]["perChannel"]["R"]
    assert rep["full"]["perChannel"]["B"]["maxAbs"] == 3, rep["full"]["perChannel"]["B"]
    assert rep["full"]["perChannel"]["G"]["maxAbs"] == 0, rep["full"]["perChannel"]["G"]
    assert rep["full"]["pixelsDiffer"] == h + w - 1, rep["full"]["pixelsDiffer"]  # (5,9) overlaps
    assert rep["full"]["perChannel"]["R"]["absHist256"][1] == h, rep["full"]["perChannel"]["R"]["absHist256"][:4]
    print(json.dumps({"selfTest": "ok", "pixelsDiffer": rep["full"]["pixelsDiffer"], "dir": d}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--a", default=None)
    ap.add_argument("--b", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        self_test()
        return 0
    if not ns.a or not ns.b or not ns.out:
        ap.error("--a --b --out required (or --self-test)")
    rep = compare(ns.a, ns.b)
    open(ns.out, "w").write(json.dumps(rep, indent=1) + "\n")
    f = rep["full"]
    print(f'verdict={rep["verdict"]} pixelsDiffer={f["pixelsDiffer"]}/{f["pixelsTotal"]} '
          f'Rmax={f["perChannel"]["R"]["maxAbs"]} Gmax={f["perChannel"]["G"]["maxAbs"]} '
          f'Bmax={f["perChannel"]["B"]["maxAbs"]}')
    return 0


if __name__ == "__main__":
    sys.exit(main())
