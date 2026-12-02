#!/usr/bin/env python3
"""pupil-guard.py — stdlib-only clipped/washed pupil probe (realism-ibl/).

Decodes two Chrome toDataURL PNGs (8-bit RGB/RGBA non-interlaced, same codec
as visual-lab/compare-shots.py) and reports, for each fixed fractional rect in
--pins fixedSamplePoints: pixel count, mean luma (Rec.709 on sRGB bytes),
frac<=3 (near-black) and frac>=252 (near-white clipped).

Usage:
  python3 pupil-guard.py --a base.pose.png --b ibl.pose.png --out report.json
  python3 pupil-guard.py --self-test   # CPU-only synthetic check

No thresholds, no pass/fail: exit 0 with JSON. The runner triages:
pupil/face rects carry the localized IBL delta; cloth-floor must sit near the
repeat floor (unmodified rest).
"""
import argparse
import json
import struct
import sys
import zlib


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
        raise ValueError(f"{path}: unsupported PNG (want 8-bit RGB/RGBA non-interlaced)")
    ch = 3 if ctyp == 2 else 4
    stride = w * ch
    pix = zlib.decompress(bytes(idat))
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
            raise ValueError(f"{path}: unknown filter {f}")
        out[y * stride:(y + 1) * stride] = cur
        prev = cur
    return w, h, ch, bytes(out)


def rect_stats(px, w, h, ch, rect):
    x0, y0 = max(0, int(rect[0] * w)), max(0, int(rect[1] * h))
    x1, y1 = min(w, int(rect[2] * w)), min(h, int(rect[3] * h))
    n = (x1 - x0) * (y1 - y0)
    if n <= 0:
        raise ValueError(f"empty rect {rect}")
    s = 0.0
    lo = hi = 0
    for y in range(y0, y1):
        base = y * w * ch
        for x in range(x0, x1):
            o = base + x * ch
            r, g, b = px[o], px[o + 1], px[o + 2]
            lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
            s += lum
            mx = r if r >= g and r >= b else (g if g >= b else b)
            mn = r if r <= g and r <= b else (g if g <= b else b)
            if mx <= 3:
                lo += 1
            if mn >= 252:
                hi += 1
    return {
        "rectFrac": list(rect),
        "rectPx": [x0, y0, x1, y1],
        "pixels": n,
        "meanLuma": s / n,
        "fracNearBlack": lo / n,
        "fracNearWhiteClipped": hi / n,
    }


def probe(path, rects):
    w, h, ch, px = decode_png(path)
    return {
        "geometry": {"width": w, "height": h, "channels": ch},
        "rects": {name: rect_stats(px, w, h, ch, r) for name, r in rects.items()},
    }


def self_test():
    import os
    import tempfile
    w, h = 16, 8
    ch = 4
    stride = w * ch
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            v = 0 if x < w // 2 else 255
            raw += bytes([v, v, v, 255])
    comp = zlib.compress(bytes(raw), 6)

    def chunk(typ, data):
        c = struct.pack(">I", len(data)) + typ + data
        return c + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)

    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
           + chunk(b"IDAT", comp) + chunk(b"IEND", b""))
    d = tempfile.mkdtemp(prefix="ibl-pupil-selftest-")
    p = os.path.join(d, "half.png")
    open(p, "wb").write(png)
    rep = probe(p, {"left": [0.0, 0.0, 0.5, 1.0], "right": [0.5, 0.0, 1.0, 1.0]})
    assert abs(rep["rects"]["left"]["meanLuma"] - 0.0) < 1e-9, rep
    assert abs(rep["rects"]["right"]["meanLuma"] - 255.0) < 1e-9, rep
    assert rep["rects"]["left"]["fracNearBlack"] == 1.0, rep
    assert rep["rects"]["right"]["fracNearWhiteClipped"] == 1.0, rep
    print(json.dumps({"selfTest": "ok", "dir": d}))


RECT_DEFAULTS = {
    "pupilLeft": [0.30, 0.40, 0.38, 0.50],
    "pupilRight": [0.80, 0.40, 0.88, 0.50],
    "faceBand": [0.18, 0.30, 0.82, 0.62],
    "clothFloor": [0.10, 0.62, 0.90, 0.95],
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--a", default=None)
    ap.add_argument("--b", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--rects", default=None, help="JSON file overriding fixed rects (default: pins)")
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        self_test()
        return 0
    if not ns.a or not ns.b or not ns.out:
        ap.error("--a --b --out required (or --self-test)")
    rects = dict(RECT_DEFAULTS)
    if ns.rects:
        doc = json.load(open(ns.rects))
        fp = doc.get("fixedSamplePoints", doc)
        for k in list(rects):
            if k in fp:
                rects[k] = fp[k]
    ra, rb = probe(ns.a, rects), probe(ns.b, rects)
    if ra["geometry"] != rb["geometry"]:
        raise ValueError(f"geometry mismatch: {ra['geometry']} vs {rb['geometry']}")
    rep = {
        "scope": "ibl-pupil-guard",
        "a": ns.a,
        "b": ns.b,
        "geometry": ra["geometry"],
        "delta": {
            name: {
                "dMeanLuma": rb["rects"][name]["meanLuma"] - ra["rects"][name]["meanLuma"],
                "a": ra["rects"][name],
                "b": rb["rects"][name],
            }
            for name in rects
        },
        "triage": "pupilLeft/pupilRight/faceBand carry localized IBL change (no near-white pupil wash expected); clothFloor must sit at the repeat floor",
    }
    open(ns.out, "w").write(json.dumps(rep, indent=1) + "\n")
    for name in ("pupilLeft", "pupilRight", "faceBand", "clothFloor"):
        d = rep["delta"][name]
        print(f"{name}: dLuma={d['dMeanLuma']:+.2f} a={d['a']['meanLuma']:.1f} b={d['b']['meanLuma']:.1f} "
              f"clipB={d['b']['fracNearWhiteClipped']:.4f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
