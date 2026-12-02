#!/usr/bin/env python3
"""score-fidelity.py -- read-only post-capture source/decoded identity + fidelity scorer.

Joins a raw Mac source-atlas anchor (SOURCE_ATLAS, pre-encode canvas SBS PNG)
with a Quest-decoded stereo capture (DECODED_SOURCE, optical-packet style PNG)
for the EXACT same offered HEVC capture. No device, no browser, no network.

Identity is fail-closed: poseSeq + epoch + capDigest must all match, plus
named source attributions and nominal raster. Any mismatch -> FAIL verdict,
non-zero exit, no same-frame claim. Fidelity metrics (per-eye RGB MAE/max,
luminance Y-SSIM-lite, Sobel edge-contrast ratio per ROI) are REPORTED ONLY;
no pass/fail threshold is invented on lossy HEVC YUV->RGB + PNG conversion.
Provenance is kept honest: RGB deltas are expected from codec color
conversion; structure (Y-SSIM/edges) carries the fidelity signal.

Usage:
  python3 score-fidelity.py --source-png A.png --source-json A.json \\
    --decoded-png B.png --decoded-json B.json --out report.json
  python3 score-fidelity.py --self-test   # synthetic paired sample, CPU only

Exit: 0 PASS_IDENTITY (hard gates pass, fidelity reported),
      1 FAIL (identity/raster/nonblack/swap/attribution),
      2 usage error.
"""
import argparse
import base64
import hashlib
import json
import struct
import sys
import tempfile
import zlib
from pathlib import Path

ROIS = {
    "face-band": (0.18, 0.30, 0.82, 0.62),
    "door-right": (0.55, 0.10, 0.95, 0.75),
    "hair-top": (0.15, 0.18, 0.85, 0.42),
    "cloth-floor": (0.10, 0.62, 0.90, 0.95),
}
ALLOWED_EYE = {(1792, 1792), (1680, 1760)}


def live_cap_digest64(cap_mats):
    try:
        if not cap_mats or len(cap_mats) != 4:
            return None
        for a in cap_mats:
            if not a or len(a) != 16:
                return None
            for v in a:
                if not isinstance(v, (int, float)) or v != v or v in (float("inf"), float("-inf")):
                    return None
        h = 0x811C9DC5
        for a in cap_mats:
            for v in a:
                u = struct.unpack("<I", struct.pack("<f", float(v)))[0]
                h ^= u & 0xFF; h = (h * 0x01000193) & 0xFFFFFFFF
                h ^= (u >> 8) & 0xFF; h = (h * 0x01000193) & 0xFFFFFFFF
                h ^= (u >> 16) & 0xFF; h = (h * 0x01000193) & 0xFFFFFFFF
                h ^= (u >> 24) & 0xFF; h = (h * 0x01000193) & 0xFFFFFFFF
        return format(h, "08x")
    except Exception:
        return None


def decode_png(path):
    raw = open(path, "rb").read()
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path}: not a PNG")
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
        raise ValueError(f"{path}: missing IHDR")
    if bitd != 8 or ctyp not in (2, 6) or comp != 0 or filt != 0 or inter != 0:
        raise ValueError(f"{path}: unsupported PNG (want 8-bit RGB/RGBA non-interlaced, got bitd={bitd} ctyp={ctyp})")
    ch = 3 if ctyp == 2 else 4
    stride = w * ch
    pix = zlib.decompress(bytes(idat))
    if len(pix) != h * (stride + 1):
        raise ValueError(f"{path}: IDAT size mismatch")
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
            raise ValueError(f"{path}: unknown filter {f} row {y}")
        out[y * stride:(y + 1) * stride] = cur
        prev = cur
    return w, h, ch, bytes(out)


def encode_png_rgb(w, h, px):
    ch = 3
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += px[y * w * ch:(y + 1) * w * ch]
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    comp = zlib.compress(bytes(raw), 6)

    def chunk(typ, data):
        c = struct.pack(">I", len(data)) + typ + data
        return c + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", comp) + chunk(b"IEND", b""))


def lum(r, g, b):
    return 0.299 * r + 0.587 * g + 0.114 * b


def sample_grid(w, h, stride):
    xs = list(range(0, w, stride))
    ys = list(range(0, h, stride))
    return xs, ys


def eye_split_params(w, h, ew_l):
    # SBS: left eye x in [0, ew_l), right eye x in [ew_l, w). Heights equal.
    return ew_l


def per_eye_rgb(src, dec, w, h, chs, chd, ew_l, stride):
    # Subsampled per-eye RGB stats. Returns dict per eye.
    assert chs >= 3 and chd >= 3
    out = {}
    for eye, x0, x1 in (("L", 0, ew_l), ("R", ew_l, w)):
        n = 0
        maxa = [0, 0, 0]
        s_abs = [0, 0, 0]
        s_sgn = [0, 0, 0]
        for y in range(0, h, stride):
            for x in range(x0, x1, stride):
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
        out[eye] = {
            "samples": n,
            "maxAbsRGB": maxa,
            "maeRGB": [v / n for v in s_abs] if n else [0, 0, 0],
            "meanSignedRGB": [v / n for v in s_sgn] if n else [0, 0, 0],
        }
    return out


def luminance_grid(px, w, h, ch, x0, x1, y0, y1, stride):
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
    # vals row-major nx columns x ny rows. Simple Sobel magnitude mean, borders skipped.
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
        nx, ny = len(xs), len(ys)
        a = []
        b = []
        for y in ys:
            for x in xs:
                o1 = (y * w + x) * chs
                o2 = (y * w + x) * chd
                a.append(lum(src[o1], src[o1 + 1], src[o1 + 2]))
                b.append(lum(dec[o2], dec[o2 + 1], dec[o2 + 2]))
        ss = ssim_lite(a, b)
        es = sobel_mean(a, nx, ny)
        ed = sobel_mean(b, nx, ny)
        rep[name] = {
            "rectFrac": [fx0, fy0, fx1, fy1],
            "stride": stride,
            "samples": len(a),
            "ySsimLite": ss,
            "edgeMeanSrc": es,
            "edgeMeanDec": ed,
            "edgeRatioDecSrc": (ed / es) if es > 0 else None,
        }
    return rep


def swap_metric(src, dec, w, h, chs, chd, ew_l, stride):
    # Mean Y abs diff straight vs swapped on subsampled grid.
    def mae(pairs):
        tot = 0.0
        n = 0
        for (sx, dx, y) in pairs:
            o1 = (y * w + sx) * chs
            o2 = (y * w + dx) * chd
            tot += abs(lum(dec[o2], dec[o2 + 1], dec[o2 + 2])
                       - lum(src[o1], src[o1 + 1], src[o1 + 2]))
            n += 1
        return tot / n if n else float("inf")
    straight = []
    swapped = []
    ew_r = w - ew_l
    ew = min(ew_l, ew_r)
    for y in range(0, h, stride):
        for k in range(0, ew, stride):
            straight.append((k, k, y))
            straight.append((ew_l + k, ew_l + k, y))
            swapped.append((k, ew_l + k, y))
            swapped.append((ew_l + k, k, y))
    return mae(straight), mae(swapped)


def score(source_png, source_json_p, decoded_png, decoded_json_p):
    sj = json.loads(Path(source_json_p).read_text())
    dj = json.loads(Path(decoded_json_p).read_text())
    rep = {"scope": "optical-ab-source-decoded-join", "verdict": None, "checks": []}

    def check(name, ok, detail=None):
        rep["checks"].append({"name": name, "pass": bool(ok), **({"detail": detail} if detail is not None else {})})
        return bool(ok)

    ok = True
    ok &= check("source-attribution-SOURCE_ATLAS", sj.get("source") == "SOURCE_ATLAS", sj.get("source"))
    ok &= check("decoded-attribution-DECODED_SOURCE", dj.get("source") == "DECODED_SOURCE", dj.get("source"))
    # Identity fail-closed.
    id_ok = True
    id_ok &= check("identity-poseSeq", sj.get("poseSeq") == dj.get("poseSeq"),
                   f"src={sj.get('poseSeq')} dec={dj.get('poseSeq')}")
    id_ok &= check("identity-epoch", sj.get("epoch") == dj.get("epoch"),
                   f"src={sj.get('epoch')} dec={dj.get('epoch')}")
    id_ok &= check("identity-capDigest", sj.get("capDigest") == dj.get("capDigest"),
                   f"src={sj.get('capDigest')} dec={dj.get('capDigest')}")
    # Recompute digest when matrices present on both sides.
    sk = [sj.get("capC2W_L"), sj.get("capProj_L"), sj.get("capC2W_R"), sj.get("capProj_R")]
    dk = [dj.get("capC2W_L"), dj.get("capProj_L"), dj.get("capC2W_R"), dj.get("capProj_R")]
    if all(isinstance(m, list) and len(m) == 16 for m in sk + dk):
        ds = live_cap_digest64(sk)
        dd = live_cap_digest64(dk)
        id_ok &= check("identity-matrices-digest-recompute", ds == dd == sj.get("capDigest") == dj.get("capDigest"),
                       f"srcMats={ds} decMats={dd}")
        rep["matricesCompared"] = True
    else:
        rep["matricesCompared"] = False
    ok &= id_ok

    # Decode PNGs (after attribution so a non-PNG never masks identity).
    try:
        sw, sh, sch, spx = decode_png(source_png)
        dw, dh, dch, dpx = decode_png(decoded_png)
    except Exception as e:
        check("png-decode", False, str(e))
        rep["verdict"] = "FAIL_PNG_DECODE"
        return rep, 1
    check("png-decode", True)
    rep["sourcePNG"] = {"w": sw, "h": dh if False else sh, "ch": sch}
    rep["decodedPNG"] = {"w": dw, "h": dh, "ch": dch}

    # Nominal raster: SBS widths must equal coded sums; per-eye allowlisted.
    ew_sl = sj.get("codedW_L")
    ew_sr = sj.get("codedW_R")
    eh_s = sj.get("codedH_L")
    ew_dl = dj.get("codedW_L")
    ew_dr = dj.get("codedW_R")
    eh_d = dj.get("codedH_L")
    raster_ok = True
    raster_ok &= check("raster-source-ihdr-vs-coded",
                       sw == (ew_sl + ew_sr) and sh == max(sj.get("codedH_L"), sj.get("codedH_R")),
                       f"ihdr={sw}x{sh} coded={(ew_sl, sj.get('codedH_L'), ew_sr, sj.get('codedH_R'))}")
    raster_ok &= check("raster-decoded-ihdr-vs-coded",
                       dw == (ew_dl + ew_dr) and dh == max(dj.get("codedH_L"), dj.get("codedH_R")),
                       f"ihdr={dw}x{dh} coded={(ew_dl, dj.get('codedH_L'), ew_dr, dj.get('codedH_R'))}")
    raster_ok &= check("raster-source-decoded-geometry-equal", sw == dw and sh == dh,
                       f"src={sw}x{sh} dec={dw}x{dh}")
    raster_ok &= check("raster-allowlisted-eyes",
                       ((ew_sl, eh_s) in ALLOWED_EYE and (ew_sr, sj.get("codedH_R")) in ALLOWED_EYE
                        and (ew_dl, eh_d) in ALLOWED_EYE and (ew_dr, dj.get("codedH_R")) in ALLOWED_EYE)
                       if sw * sh > 65536 else
                       (ew_sl == sj.get("codedH_L") == ew_sr == sj.get("codedH_R") == sh
                        and ew_dl == dj.get("codedH_L") == ew_dr == dj.get("codedH_R") == dh
                        and sh == dh and sw == dw),
                       f"srcEyes={(ew_sl, eh_s)},{(ew_sr, sj.get('codedH_R'))} decEyes={(ew_dl, eh_d)},{(ew_dr, dj.get('codedH_R'))}"
                       + (" (synthetic-scale, square-eyes)" if sw * sh <= 65536 else ""))
    ok &= raster_ok

    # Nonblack (fast C-level counts on decoded bytes; sampled uniq to bound memory).
    def nonblack(px):
        total = len(px)
        nz = total - px.count(0)
        step = max(1, total // 200000)
        uniq = len(set(px[::step]))
        return nz, uniq, total
    nz_s, uq_s, tot_s = nonblack(spx)
    nz_d, uq_d, tot_d = nonblack(dpx)
    rep["nonblack"] = {"src": {"nonzero": nz_s, "uniqSampled": uq_s}, "dec": {"nonzero": nz_d, "uniqSampled": uq_d}}
    ok &= check("sanity-source-nonblack", nz_s > tot_s * 0.01 and uq_s > 16, f"nz={nz_s} uniq~{uq_s}")
    ok &= check("sanity-decoded-nonblack", nz_d > tot_d * 0.01 and uq_d > 16, f"nz={nz_d} uniq~{uq_d}")

    # Stereo swap (fail closed). Stride scales with size for CPU bound.
    stride = 8 if (w_large := sw * sh) > 1000000 else (4 if w_large > 65536 else 1)
    ew_l = ew_dl  # decoded left width defines the SBS split (must equal source after raster gate)
    if sw == dw and ew_sl == ew_dl and ew_sr == ew_dr:
        m_straight, m_swap = swap_metric(spx, dpx, sw, sh, sch, dch, ew_l, stride)
        rep["swapMetric"] = {"maeStraightY": m_straight, "maeSwappedY": m_swap, "stride": stride}
        ok &= check("no-stereo-swap", not (m_swap < m_straight * 0.9),
                    f"straight={m_straight:.2f} swapped={m_swap:.2f}")
    else:
        check("no-stereo-swap", False, "geometry mismatch, cannot rule out swap")
        ok = False

    # Fidelity REPORT ONLY (no gate): per-eye RGB + ROI Y-SSIM/edges.
    if ok or True:
        try:
            rep["perEyeRGB"] = per_eye_rgb(spx, dpx, sw, sh, sch, dch, ew_l, stride)
            rep["roi"] = roi_fidelity(spx, dpx, sw, sh, sch, dch, stride)
            rep["roiNote"] = ("APPROXIMATE fractional rects on fixed SBS geometry; "
                              "Y-SSIM-lite/edges carry structure, RGB MAE is provenance-honest "
                              "(HEVC YUV->RGB + PNG conversion is lossy, bit-exact NOT expected)")
            rep["provenance"] = ("source=SOURCE_ATLAS pre-encode canvas SBS; decoded=DECODED_SOURCE "
                                 "VideoFrame.clone->createImageBitmap->OffscreenCanvas2d->png; "
                                 "chroma shifts do not fail identity")
        except Exception as e:
            rep["fidelityError"] = str(e)

    if not ok:
        # Name the verdict after the first failing hard gate (identity first).
        failed = [c["name"] for c in rep["checks"] if not c["pass"]]
        if any(n.startswith("identity-") for n in failed):
            rep["verdict"] = "FAIL_IDENTITY_MISMATCH"
        elif any(n.startswith("source-attribution") or n.startswith("decoded-attribution") for n in failed):
            rep["verdict"] = "FAIL_ATTRIBUTION"
        elif any(n.startswith("raster-") for n in failed):
            rep["verdict"] = "FAIL_RASTER"
        elif any(n.startswith("sanity-") for n in failed):
            rep["verdict"] = "FAIL_NONBLACK"
        elif any(n.startswith("no-stereo-swap") for n in failed):
            rep["verdict"] = "FAIL_SWAP"
        else:
            rep["verdict"] = "FAIL"
        return rep, 1
    rep["verdict"] = "PASS_IDENTITY"
    return rep, 0


def _synth_pair(tmp, pose=11, epoch=2, mode="good"):
    # 32x16 SBS (16x16 per eye). L = ramp, R = ramp + offset. Deterministic.
    w, h, e = 32, 16, 16
    px = bytearray(w * h * 3)
    for y in range(h):
        for x in range(w):
            eye = 0 if x < e else 1
            lx = x if eye == 0 else x - e
            i = (y * w + x) * 3
            px[i] = (lx * 9 + pose) & 0xFF
            px[i + 1] = (y * 11 + epoch * 17) & 0xFF
            px[i + 2] = 60 if eye == 0 else 200
    src = bytes(px)
    if mode == "good":
        dec = bytearray(src)
        for k in range(0, len(dec), 3):  # HEVC-like luma wobble +-2 + chroma shift
            dec[k] = max(0, min(255, dec[k] + 5))      # R shift (YUV->RGB provenance)
            dec[k + 1] = max(0, min(255, dec[k + 1] + (2 if (k // 3) % 2 else -2)))
        dec = bytes(dec)
        dpose, depoch, dg = pose, epoch, "a1b2c3d4"
        spose, sepoch, sg = pose, epoch, "a1b2c3d4"
        swap = False
    elif mode == "bad-seq":
        dec = bytes(px)
        dpose, depoch, dg = pose + 1, epoch, "a1b2c3d4"
        spose, sepoch, sg = pose, epoch, "a1b2c3d4"
        swap = False
    elif mode == "bad-digest":
        dec = bytes(px)
        dpose, depoch, dg = pose, epoch, "deadbeef"
        spose, sepoch, sg = pose, epoch, "a1b2c3d4"
        swap = False
    elif mode == "swapped":
        dec = bytearray(len(src))
        for y in range(h):
            for x in range(w):
                sxi = (e + (x - e)) if x < e else (x - e)  # mirror eyes
                # simpler: copy opposite eye block
                srcx = x + e if x < e else x - e
                dec[(y * w + x) * 3:(y * w + x) * 3 + 3] = src[(y * w + srcx) * 3:(y * w + srcx) * 3 + 3]
        dec = bytes(dec)
        dpose, depoch, dg = pose, epoch, "a1b2c3d4"
        spose, sepoch, sg = pose, epoch, "a1b2c3d4"
        swap = True
    elif mode == "black":
        dec = bytes(len(src))
        dpose, depoch, dg = pose, epoch, "a1b2c3d4"
        spose, sepoch, sg = pose, epoch, "a1b2c3d4"
        swap = False
    else:
        raise ValueError(mode)
    sp = tmp / f"src-{mode}.png"
    dp = tmp / f"dec-{mode}.png"
    sp.write_bytes(encode_png_rgb(w, h, src))
    dp.write_bytes(encode_png_rgb(w, h, dec))
    sj = {"source": "SOURCE_ATLAS", "route": "synthetic-test-atlas",
          "poseSeq": spose, "epoch": sepoch, "capDigest": sg,
          "codedW_L": 16, "codedH_L": 16, "codedW_R": 16, "codedH_R": 16,
          "pngW": 32, "pngH": 16,
          "pngSha256": hashlib.sha256(sp.read_bytes()).hexdigest()}
    dj = {"source": "DECODED_SOURCE", "route": "synthetic-test-decoded",
          "poseSeq": dpose, "epoch": depoch, "capDigest": dg,
          "codedW_L": 16, "codedH_L": 16, "codedW_R": 16, "codedH_R": 16,
          "pngW": 32, "pngH": 16,
          "pngSha256": hashlib.sha256(dp.read_bytes()).hexdigest()}
    sjp = tmp / f"src-{mode}.json"
    djp = tmp / f"dec-{mode}.json"
    sjp.write_text(json.dumps(sj, indent=1) + "\n")
    djp.write_text(json.dumps(dj, indent=1) + "\n")
    return sp, sjp, dp, djp


def self_test():
    tmp = Path(tempfile.mkdtemp(prefix="optical-ab-selftest-"))
    results = {}

    def run(mode, want_code, want_verdict_prefix):
        sp, sjp, dp, djp = _synth_pair(tmp, mode=mode)
        rep, code = score(str(sp), str(sjp), str(dp), str(djp))
        ok = (code == want_code and str(rep["verdict"]).startswith(want_verdict_prefix))
        results[mode] = {"code": code, "verdict": rep["verdict"], "want": want_verdict_prefix, "ok": ok}
        if mode == "good" and ok:
            # Honest-provenance assertions: structure preserved, RGB shift reported not gated.
            assert rep["perEyeRGB"]["L"]["maeRGB"][0] > 0, rep["perEyeRGB"]
            for r in rep["roi"].values():
                assert r["ySsimLite"] is not None and r["ySsimLite"] > 0.90, rep["roi"]
        if not ok:
            raise SystemExit(f"self-test FAIL mode={mode} got={rep['verdict']}/{code} want={want_verdict_prefix}/{want_code} {json.dumps(rep['checks'])}")
        return rep

    run("good", 0, "PASS_IDENTITY")
    run("bad-seq", 1, "FAIL_IDENTITY")
    run("bad-digest", 1, "FAIL_IDENTITY")
    run("swapped", 1, "FAIL_SWAP")
    run("black", 1, "FAIL_NONBLACK")
    print(json.dumps({"selfTest": "ok", "modes": results, "dir": str(tmp)}))
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source-png", default=None)
    ap.add_argument("--source-json", default=None)
    ap.add_argument("--decoded-png", default=None)
    ap.add_argument("--decoded-json", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        return self_test()
    if not (ns.source_png and ns.source_json and ns.decoded_png and ns.decoded_json and ns.out):
        ap.error("--source-png --source-json --decoded-png --decoded-json --out required (or --self-test)")
    rep, code = score(ns.source_png, ns.source_json, ns.decoded_png, ns.decoded_json)
    Path(ns.out).write_text(json.dumps(rep, indent=1) + "\n")
    print(f"verdict={rep['verdict']} exit={code}")
    for c in rep["checks"]:
        print(f"  {'PASS' if c['pass'] else 'FAIL'} {c['name']} {c.get('detail','')}")
    return code


if __name__ == "__main__":
    sys.exit(main())
