#!/usr/bin/env python3
"""q72o_compare.py -- read-only EXAK source/decoded optical join scorer (CPU only).

Joins one EXAK source eye pair (SOURCE_EYES, canvas readback crops of the
exact same seq/pose, pre-submit, no new render between readback and encode)
with the VideoToolbox-decoded .h265 Annex-B pair for the EXACT same armed
EXAK seq, via the runner-written join file (exak-result.json).

No device, no browser, no network. Identity is fail-closed: poseSeq ==
pairId on BOTH eyes, keyL == keyR == 1, single shared PTS, bytes > 0 both
eyes, both Annex-B files present with matching sha256, source PNG shas match
recorded values, all four rasters exactly 1792x1792. Any mismatch -> FAIL
verdict, non-zero exit, no same-frame claim. Fidelity metrics (per-eye RGB
MAE/max, Y-SSIM-lite, Sobel edge-contrast ratio per ROI) are REPORTED ONLY;
no pass/fail threshold is invented on lossy HEVC NV12->RGB conversion.
Provenance is kept honest: RGB deltas are expected from codec color
conversion; structure (Y-SSIM/edges) carries the fidelity signal.

Orientation gates (fail closed): straight must strictly beat vertical-flip,
horizontal-flip, swapped-eyes and R<->B color-swapped alternatives on mean-Y
abs diff, else the decoded pair may be transposed/misattributed.

Guard-pixel gate: the 1792x1792 eye crops correspond to composed rows
16..1807, so guard stamps (rows 4..11 / 1812..1819) must NEVER appear. An
exact solid-white 8x8 block at any of the 12 stamp columns in the top band
(rows 0..7) or bottom band (rows 1784..1791) of a decoded eye FAILS
(guard leak). Solid-black blocks are REPORTED ONLY (a dark Ward scene
naturally contains them; only white stamps are unambiguous leak markers).

Usage:
  python3 q72o_compare.py --source-L sL.png --source-R sR.png \\
    --decoded-L dL.png --decoded-R dR.png --join exak-result.json \\
    --out compare-report.json
  python3 q72o_compare.py --self-test   # synthetic paired sample, CPU only

Exit: 0 PASS_OPTICAL (hard gates pass, fidelity reported),
      1 FAIL (identity/raster/nonblack/orientation/guard),
      2 usage error.
"""
import argparse
import hashlib
import json
import struct
import sys
import tempfile
import zlib
from pathlib import Path

EYE = (1792, 1792)
STAMP_X0 = 12
STAMP_SQ = 8
STAMP_BITS = 12
ROIS = {
    "face-band": (0.18, 0.30, 0.82, 0.62),
    "door-right": (0.55, 0.10, 0.95, 0.75),
    "hair-top": (0.15, 0.18, 0.85, 0.42),
    "cloth-floor": (0.10, 0.62, 0.90, 0.95),
}


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def decode_png(path):
    raw = open(path, "rb").read()
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("%s: not a PNG" % path)
    pos = 8
    w = h = None
    bitd = ctyp = comp = filt = inter = None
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
        raise ValueError("%s: missing IHDR" % path)
    if bitd != 8 or ctyp not in (2, 6) or comp != 0 or filt != 0 or inter != 0:
        raise ValueError("%s: unsupported PNG (want 8-bit RGB/RGBA non-interlaced)" % path)
    ch = 3 if ctyp == 2 else 4
    stride = w * ch
    pix = zlib.decompress(bytes(idat))
    if len(pix) != h * (stride + 1):
        raise ValueError("%s: IDAT size mismatch" % path)
    out = bytearray(w * h * ch)
    prev = bytearray(stride)
    p = 0
    for y in range(h):
        f = pix[p]; p += 1
        cur = bytearray(pix[p:p + stride]); p += stride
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
            raise ValueError("%s: unknown filter %d row %d" % (path, f, y))
        out[y * stride:(y + 1) * stride] = cur
        prev = cur
    return w, h, ch, bytes(out)


def encode_png_rgb(w, h, px):
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += px[y * w * 3:(y + 1) * w * 3]
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    comp = zlib.compress(bytes(raw), 6)

    def chunk(typ, data):
        c = struct.pack(">I", len(data)) + typ + data
        return c + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", comp) + chunk(b"IEND", b""))


def lum(r, g, b):
    return 0.299 * r + 0.587 * g + 0.114 * b


def eye_ydiff(src, dec, w, h, chs, chd, mode, stride):
    """Mean |Ysrc - Ydec| under an orientation/color mapping. No full copies."""
    tot = 0.0
    n = 0
    for y in range(0, h, stride):
        for x in range(0, w, stride):
            dx, dy = x, y
            if mode == "vflip":
                dy = h - 1 - y
            elif mode == "hflip":
                dx = w - 1 - x
            o1 = (y * w + x) * chs
            o2 = (dy * w + dx) * chd
            if mode == "colorswap":
                ys = lum(src[o1], src[o1 + 1], src[o1 + 2])
                yd = lum(dec[o2 + 2], dec[o2 + 1], dec[o2])
            else:
                ys = lum(src[o1], src[o1 + 1], src[o1 + 2])
                yd = lum(dec[o2], dec[o2 + 1], dec[o2 + 2])
            tot += abs(ys - yd)
            n += 1
    return tot / n if n else float("inf")


def per_eye_rgb(src, dec, w, h, chs, chd, stride):
    n = 0
    maxa = [0, 0, 0]
    s_abs = [0, 0, 0]
    s_sgn = [0, 0, 0]
    for y in range(0, h, stride):
        for x in range(0, w, stride):
            o1 = (y * w + x) * chs
            o2 = (y * w + x) * chd
            n += 1
            for c in range(3):
                d = int(dec[o2 + c]) - int(src[o1 + c])
                ad = abs(d)
                if ad > maxa[c]:
                    maxa[c] = ad
                s_abs[c] += ad
                s_sgn[c] += d
    return {"samples": n, "maxAbsRGB": maxa,
            "maeRGB": [v / n for v in s_abs] if n else [0, 0, 0],
            "meanSignedRGB": [v / n for v in s_sgn] if n else [0, 0, 0]}


def grid_vals(px, w, h, ch, x0, x1, y0, y1, stride):
    vals = []
    for y in range(y0, y1, stride):
        for x in range(x0, x1, stride):
            o = (y * w + x) * ch
            vals.append(lum(px[o], px[o + 1], px[o + 2]))
    return vals


def ssim_lite(a, b):
    n = len(a)
    if n == 0 or len(b) != n:
        return None
    ma = sum(a) / n
    mb = sum(b) / n
    va = sum((v - ma) ** 2 for v in a) / n
    vb = sum((v - mb) ** 2 for v in b) / n
    cov = sum((a[i] - ma) * (b[i] - mb) for i in range(n)) / n
    c1 = (0.01 * 255) ** 2
    c2 = (0.03 * 255) ** 2
    return ((2 * ma * mb + c1) * (2 * cov + c2)
            / ((ma * ma + mb * mb + c1) * (va + vb + c2)))


def sobel_mean(vals, nx, ny):
    if nx < 3 or ny < 3:
        return 0.0
    tot = 0.0
    cnt = 0
    for y in range(1, ny - 1):
        for x in range(1, nx - 1):
            gx = (-vals[(y - 1) * nx + x - 1] - 2 * vals[y * nx + x - 1] - vals[(y + 1) * nx + x - 1]
                  + vals[(y - 1) * nx + x + 1] + 2 * vals[y * nx + x + 1] + vals[(y + 1) * nx + x + 1])
            gy = (-vals[(y - 1) * nx + x - 1] - 2 * vals[(y - 1) * nx + x] - vals[(y - 1) * nx + x + 1]
                  + vals[(y + 1) * nx + x - 1] + 2 * vals[(y + 1) * nx + x] + vals[(y + 1) * nx + x + 1])
            tot += (gx * gx + gy * gy) ** 0.5
            cnt += 1
    return tot / cnt if cnt else 0.0


def roi_fidelity(src, dec, w, h, chs, chd, stride):
    rep = {}
    for name, (fx0, fy0, fx1, fy1) in ROIS.items():
        x0, y0 = int(fx0 * w), int(fy0 * h)
        x1, y1 = int(fx1 * w), int(fy1 * h)
        xs = list(range(x0, x1, stride))
        ys = list(range(y0, y1, stride))
        a = grid_vals(src, w, h, chs, x0, x1, y0, y1, stride)
        b = grid_vals(dec, w, h, chd, x0, x1, y0, y1, stride)
        es = sobel_mean(a, len(xs), len(ys))
        ed = sobel_mean(b, len(xs), len(ys))
        rep[name] = {"rectFrac": [fx0, fy0, fx1, fy1], "stride": stride,
                     "samples": len(a), "ySsimLite": ssim_lite(a, b),
                     "edgeMeanSrc": es, "edgeMeanDec": ed,
                     "edgeRatioDecSrc": (ed / es) if es > 0 else None}
    return rep


def stamp_cells(w):
    """X origins of the 12 stamp columns (per-eye local coords)."""
    return [STAMP_X0 + bit * STAMP_SQ for bit in range(STAMP_BITS)]


def guard_scan(px, w, h, ch):
    """Count exact solid-white / solid-black 8x8 blocks at stamp columns in
    the top band (rows 0..7) and bottom band (rows h-8..h-1). White fails
    (unambiguous guard leak); black is reported only (dark scene)."""
    white = 0
    black = 0
    cells = []
    for x0 in stamp_cells(w):
        if x0 + STAMP_SQ > w:
            continue
        for y0 in (0, h - STAMP_SQ):
            allw = True
            allb = True
            for y in range(y0, y0 + STAMP_SQ):
                for x in range(x0, x0 + STAMP_SQ):
                    o = (y * w + x) * ch
                    r, g, b = px[o], px[o + 1], px[o + 2]
                    if not (r == 255 and g == 255 and b == 255):
                        allw = False
                    if not (r == 0 and g == 0 and b == 0):
                        allb = False
                    if not allw and not allb:
                        break
                if not allw and not allb:
                    break
            if allw:
                white += 1
                cells.append([x0, y0, "white"])
            if allb:
                black += 1
                cells.append([x0, y0, "black"])
    return white, black, cells


def score(srcL_p, srcR_p, decL_p, decR_p, join_p):
    join = json.loads(Path(join_p).read_text())
    jdir = Path(join_p).parent
    rep = {"scope": "optical-exak-source-decoded-join", "verdict": None, "checks": []}

    def check(name, ok, detail=None):
        rep["checks"].append({"name": name, "pass": bool(ok),
                              **({"detail": detail} if detail is not None else {})})
        return bool(ok)

    ok = True
    src = join.get("source", {})
    enc = join.get("encoded", {})
    ok &= check("join-has-source", isinstance(src, dict) and "poseSeq" in src, list(src.keys())[:6])
    ok &= check("join-has-encoded", isinstance(enc, dict) and "pairId" in enc, list(enc.keys())[:8])

    id_ok = True
    id_ok &= check("identity-poseSeq-pairId",
                   src.get("poseSeq") == enc.get("pairId"),
                   "src=%s enc=%s" % (src.get("poseSeq"), enc.get("pairId")))
    id_ok &= check("identity-keys-both",
                   enc.get("keyL") == 1 and enc.get("keyR") == 1,
                   "keyL=%s keyR=%s" % (enc.get("keyL"), enc.get("keyR")))
    id_ok &= check("identity-shared-pts",
                   enc.get("ptsUs") is not None and enc.get("ptsUs") == enc.get("ptsEchoUs", enc.get("ptsUs")),
                   "pts=%s" % enc.get("ptsUs"))
    id_ok &= check("identity-bytes-nonzero",
                   (enc.get("bytesL") or 0) > 0 and (enc.get("bytesR") or 0) > 0,
                   "L=%s R=%s" % (enc.get("bytesL"), enc.get("bytesR")))
    id_ok &= check("identity-exak-files-written",
                   enc.get("exakWrL") == 1 and enc.get("exakWrR") == 1,
                   "wrL=%s wrR=%s" % (enc.get("exakWrL"), enc.get("exakWrR")))
    id_ok &= check("identity-no-raw-tokens",
                   "surfaceId" not in enc and "surfaceId" not in join and "handle" not in join,
                   "raw IOSurface tokens must not be staged")
    for eye, key in (("L", "h265ShaL"), ("R", "h265ShaR")):
        p = join.get("files", {}).get(eye)
        if p and not Path(p).is_absolute():
            p = str(jdir / p)  # runner stages basenames; resolve at the join dir
        want = enc.get(key)
        got = sha256_file(p) if p and Path(p).exists() else None
        id_ok &= check("identity-h265-sha-%s" % eye, got is not None and got == want,
                       "file=%s match=%s" % (p, got == want))
    ok &= id_ok

    try:
        swL, shL, schL, spxL = decode_png(srcL_p)
        swR, shR, schR, spxR = decode_png(srcR_p)
        dwL, dhL, dchL, dpxL = decode_png(decL_p)
        dwR, dhR, dchR, dpxR = decode_png(decR_p)
    except Exception as e:
        check("png-decode", False, str(e))
        rep["verdict"] = "FAIL_PNG_DECODE"
        return rep, 1
    check("png-decode", True)
    rep["raster"] = {"srcL": [swL, shL], "srcR": [swR, shR],
                     "decL": [dwL, dhL], "decR": [dwR, dhR]}

    raster_ok = True
    for tag, dims in (("srcL", (swL, shL)), ("srcR", (swR, shR)),
                      ("decL", (dwL, dhL)), ("decR", (dwR, dhR))):
        raster_ok &= check("raster-%s-1792x1792" % tag, dims == EYE, "%dx%d" % dims)
    for eye, got_path, want in (("L", srcL_p, src.get("pngShaL")), ("R", srcR_p, src.get("pngShaR"))):
        got = sha256_file(got_path)
        raster_ok &= check("raster-source-sha-%s" % eye, got == want, "match=%s" % (got == want))
    ok &= raster_ok

    def nonblack(px):
        total = len(px)
        nz = total - px.count(0)
        step = max(1, total // 200000)
        uniq = len(set(px[::step]))
        return nz, uniq, total

    for tag, px in (("srcL", spxL), ("srcR", spxR), ("decL", dpxL), ("decR", dpxR)):
        nz, uq, tot = nonblack(px)
        rep.setdefault("nonblack", {})[tag] = {"nonzero": nz, "uniqSampled": uq}
        ok &= check("sanity-%s-nonblack" % tag, nz > tot * 0.01 and uq > 16,
                    "nz=%d uniq~%d" % (nz, uq))

    stride = 8
    orient = {}
    for eye, s, d, chs, chd in (("L", spxL, dpxL, schL, dchL),
                                ("R", spxR, dpxR, schR, dchR)):
        m = {
            "straight": eye_ydiff(s, d, EYE[0], EYE[1], chs, chd, "straight", stride),
            "vflip": eye_ydiff(s, d, EYE[0], EYE[1], chs, chd, "vflip", stride),
            "hflip": eye_ydiff(s, d, EYE[0], EYE[1], chs, chd, "hflip", stride),
            "colorswap": eye_ydiff(s, d, EYE[0], EYE[1], chs, chd, "colorswap", stride),
        }
        orient[eye] = m
    # Crossed-eyes alternative: srcL vs decR + srcR vs decL.
    cross = (eye_ydiff(spxL, dpxR, EYE[0], EYE[1], schL, dchR, "straight", stride)
             + eye_ydiff(spxR, dpxL, EYE[0], EYE[1], schR, dchL, "straight", stride)) / 2
    orient["crossedEyes"] = cross
    rep["orientationMaeY"] = orient
    for eye in ("L", "R"):
        m = orient[eye]
        alts = [m["vflip"], m["hflip"], m["colorswap"], cross]
        ok &= check("no-transpose-%s" % eye, all(m["straight"] < a for a in alts),
                    "straight=%.2f vflip=%.2f hflip=%.2f colorswap=%.2f crossed=%.2f"
                    % (m["straight"], m["vflip"], m["hflip"], m["colorswap"], cross))

    for tag, px, ch in (("srcL", spxL, schL), ("srcR", spxR, schR),
                        ("decL", dpxL, dchL), ("decR", dpxR, dchR)):
        white, black, cells = guard_scan(px, EYE[0], EYE[1], ch)
        rep.setdefault("guard", {})[tag] = {"solidWhiteCells": white,
                                            "solidBlackCells": black,
                                            "cells": cells}
        if tag.startswith("dec"):
            ok &= check("guard-no-leak-%s" % tag, white == 0, "whiteCells=%d" % white)
        else:
            ok &= check("guard-source-clean-%s" % tag, white == 0, "whiteCells=%d" % white)

    if True:  # fidelity REPORT ONLY (no gate)
        try:
            rep["perEyeRGB"] = {
                "L": per_eye_rgb(spxL, dpxL, EYE[0], EYE[1], schL, dchL, stride),
                "R": per_eye_rgb(spxR, dpxR, EYE[0], EYE[1], schR, dchR, stride)}
            rep["roi"] = {
                "L": roi_fidelity(spxL, dpxL, EYE[0], EYE[1], schL, dchL, stride),
                "R": roi_fidelity(spxR, dpxR, EYE[0], EYE[1], schR, dchR, stride)}
            rep["roiNote"] = ("APPROXIMATE fractional rects on fixed eye geometry; "
                              "Y-SSIM-lite/edges carry structure, RGB MAE is provenance-honest "
                              "(HEVC NV12->RGB conversion is lossy, bit-exact NOT expected)")
            rep["provenance"] = ("source=SOURCE_EYES canvas readback crops (exact same seq/pose, "
                                 "pre-submit, no new render between readback and encode); "
                                 "decoded=ffmpeg hevc Annex-B decode of native VT key AU; "
                                 "chroma shifts do not fail identity")
        except Exception as e:
            rep["fidelityError"] = str(e)

    if not ok:
        failed = [c["name"] for c in rep["checks"] if not c["pass"]]
        if any(n.startswith("identity-") or n == "join-has-source" or n == "join-has-encoded" for n in failed):
            rep["verdict"] = "FAIL_IDENTITY_MISMATCH"
        elif any(n.startswith("raster-") for n in failed):
            rep["verdict"] = "FAIL_RASTER"
        elif any(n.startswith("sanity-") for n in failed):
            rep["verdict"] = "FAIL_NONBLACK"
        elif any(n.startswith("no-transpose-") for n in failed):
            rep["verdict"] = "FAIL_ORIENTATION"
        elif any(n.startswith("guard-") for n in failed):
            rep["verdict"] = "FAIL_GUARD_LEAK"
        else:
            rep["verdict"] = "FAIL"
        return rep, 1
    rep["verdict"] = "PASS_OPTICAL"
    return rep, 0


def _synth_pair(tmp, mode="good"):
    # 48x32 per eye. L = ramp, R = ramp + offset. Deterministic.
    w, h = 48, 32
    px = bytearray(w * h * 3)
    for y in range(h):
        for x in range(w):
            i = (y * w + x) * 3
            px[i] = (x * 5 + 11) & 0xFF
            px[i + 1] = (y * 7 + 40) & 0xFF
            px[i + 2] = (x + y * 3) & 0xFF
    src = bytes(px)
    if mode == "good":
        dec = bytearray(src)
        for k in range(0, len(dec), 3):
            dec[k] = max(0, min(255, dec[k] + 5))
            dec[k + 1] = max(0, min(255, dec[k + 1] + (2 if (k // 3) % 2 else -2)))
        dec = bytes(dec)
        pose, pair, kL, kR, nL, nR = 1125, 1125, 1, 1, 5000, 5100
        tweak = None
    elif mode == "swapped":
        dec = bytes(src)
        pose, pair, kL, kR, nL, nR = 1125, 1125, 1, 1, 5000, 5100
        tweak = "swapLR"
    elif mode == "vflip":
        dec = bytes(src)
        pose, pair, kL, kR, nL, nR = 1125, 1125, 1, 1, 5000, 5100
        tweak = "vflip"
    elif mode == "bad-identity":
        dec = bytes(src)
        pose, pair, kL, kR, nL, nR = 1125, 1126, 1, 1, 5000, 5100
        tweak = None
    elif mode == "bad-key":
        dec = bytes(src)
        pose, pair, kL, kR, nL, nR = 1125, 1125, 1, 0, 5000, 5100
        tweak = None
    elif mode == "guard-leak":
        dec = bytearray(src)
        for y in range(0, 8):  # solid-white 8x8 at first stamp column, top band
            for x in range(STAMP_X0, STAMP_X0 + 8):
                j = (y * w + x) * 3
                dec[j] = dec[j + 1] = dec[j + 2] = 255
        dec = bytes(dec)
        pose, pair, kL, kR, nL, nR = 1125, 1125, 1, 1, 5000, 5100
        tweak = None
    elif mode == "black":
        dec = bytes(len(src))
        pose, pair, kL, kR, nL, nR = 1125, 1125, 1, 1, 5000, 5100
        tweak = None
    else:
        raise ValueError(mode)
    tw, th = EYE
    def synth_px(x, y, roff):
        r = ((x * 5 + y * 13 + 11) + roff) & 0xFF
        g = (y * 7 + x * 2 + 40) & 0xFF
        b = (x * 3 + y * 11 + x // 16 + y // 16) & 0xFF
        return r, g, b
    big = bytearray(tw * th * 3)
    for y in range(th):
        for x in range(tw):
            r, g, b = synth_px(x, y, 0)
            di = (y * tw + x) * 3
            big[di] = r; big[di + 1] = g; big[di + 2] = b
    srcB = bytes(big)
    # Decoded variant: HEVC-like luma wobble +-2 + R shift, plus mode tweaks.
    decB = bytearray(srcB)
    for k in range(0, len(decB), 3):
        decB[k] = max(0, min(255, decB[k] + 5))
        decB[k + 1] = max(0, min(255, decB[k + 1] + (2 if (k // 3) % 2 else -2)))
    if tweak == "vflip":
        rows = [decB[y * tw * 3:(y + 1) * tw * 3] for y in range(th)]
        decB = bytearray(b"".join(reversed(rows)))
    if mode == "guard-leak":
        for y in range(0, 8):
            for x in range(STAMP_X0, STAMP_X0 + 8):
                j = (y * tw + x) * 3
                decB[j] = decB[j + 1] = decB[j + 2] = 255
    if mode == "black":
        decB = bytearray(len(decB))
    decB = bytes(decB)
    spL = tmp / ("srcL-%s.png" % mode)
    spR = tmp / ("srcR-%s.png" % mode)
    dpL = tmp / ("decL-%s.png" % mode)
    dpR = tmp / ("decR-%s.png" % mode)
    # R eye: offset ramp (+60 on R channel) to catch swaps.
    def off(pxb):
        b = bytearray(pxb)
        for k in range(0, len(b), 3):
            b[k] = (b[k] + 60) & 0xFF
        return bytes(b)
    spL.write_bytes(encode_png_rgb(tw, th, srcB))
    spR.write_bytes(encode_png_rgb(tw, th, off(srcB)))
    if tweak == "swapLR":
        dpL.write_bytes(encode_png_rgb(tw, th, off(decB)))
        dpR.write_bytes(encode_png_rgb(tw, th, decB))
    else:
        dpL.write_bytes(encode_png_rgb(tw, th, decB))
        dpR.write_bytes(encode_png_rgb(tw, th, off(decB)))
    join = {"source": {"poseSeq": pose, "poseDigest": "synth",
                       "pngShaL": sha256_file(spL), "pngShaR": sha256_file(spR)},
            "encoded": {"pairId": pair, "ptsUs": 999, "ptsEchoUs": 999,
                        "keyL": kL, "keyR": kR, "bytesL": nL, "bytesR": nR,
                        "exakWrL": 1, "exakWrR": 1,
                        "h265ShaL": "synth", "h265ShaR": "synth"},
            "files": {"L": "synth", "R": "synth"}}
    jp = tmp / ("join-%s.json" % mode)
    jp.write_text(json.dumps(join))
    return str(spL), str(spR), str(dpL), str(dpR), str(jp)


def self_test():
    tmp = Path(tempfile.mkdtemp(prefix="q72o-compare-selftest-"))
    results = {}

    # NOTE: the identity-h265-sha gate needs real files. For self-test modes
    # that must PASS identity, write tiny placeholder .h265 files and point
    # the join at them with correct shas.
    for mode, want_code, want in [("good", 0, "PASS_OPTICAL"),
                                  ("swapped", 1, "FAIL_ORIENTATION"),
                                  ("vflip", 1, "FAIL_ORIENTATION"),
                                  ("bad-identity", 1, "FAIL_IDENTITY"),
                                  ("bad-key", 1, "FAIL_IDENTITY"),
                                  ("guard-leak", 1, "FAIL_GUARD"),
                                  ("black", 1, "FAIL_NONBLACK")]:
        spL, spR, dpL, dpR, jp = _synth_pair(tmp, mode=mode)
        if want_code == 0 or mode in ("swapped", "vflip", "guard-leak", "black"):
            hL = tmp / ("exak-%s-L.h265" % mode)
            hR = tmp / ("exak-%s-R.h265" % mode)
            hL.write_bytes(b"\x00\x00\x00\x01\x40\x01" * 64)
            hR.write_bytes(b"\x00\x00\x00\x01\x42\x02" * 64)
            j = json.loads(Path(jp).read_text())
            j["encoded"]["h265ShaL"] = sha256_file(hL)
            j["encoded"]["h265ShaR"] = sha256_file(hR)
            j["files"] = {"L": str(hL), "R": str(hR)}
            Path(jp).write_text(json.dumps(j))
        rep, code = score(spL, spR, dpL, dpR, jp)
        okc = (code == want_code and str(rep["verdict"]).startswith(want))
        results[mode] = {"code": code, "verdict": rep["verdict"], "want": want, "ok": okc}
        if mode == "good" and okc:
            assert rep["perEyeRGB"]["L"]["maeRGB"][0] > 0, rep["perEyeRGB"]
            for eye in ("L", "R"):
                for r in rep["roi"][eye].values():
                    assert r["ySsimLite"] is not None and r["ySsimLite"] > 0.90, rep["roi"]
        if not okc:
            raise SystemExit("self-test FAIL mode=%s got=%s/%s want=%s/%s %s"
                             % (mode, rep["verdict"], code, want,
                                want_code, json.dumps(rep["checks"])))
    print(json.dumps({"selfTest": "ok", "modes": results, "dir": str(tmp)}))
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source-L", default=None)
    ap.add_argument("--source-R", default=None)
    ap.add_argument("--decoded-L", default=None)
    ap.add_argument("--decoded-R", default=None)
    ap.add_argument("--join", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        return self_test()
    if not (ns.source_L and ns.source_R and ns.decoded_L and ns.decoded_R and ns.join and ns.out):
        ap.error("--source-L --source-R --decoded-L --decoded-R --join --out required (or --self-test)")
    rep, code = score(ns.source_L, ns.source_R, ns.decoded_L, ns.decoded_R, ns.join)
    Path(ns.out).write_text(json.dumps(rep, indent=1) + "\n")
    print("verdict=%s exit=%d" % (rep["verdict"], code))
    for c in rep["checks"]:
        print("  %s %s %s" % ("PASS" if c["pass"] else "FAIL", c["name"], c.get("detail", "")))
    return code


if __name__ == "__main__":
    sys.exit(main())
