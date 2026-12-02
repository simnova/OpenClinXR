#!/usr/bin/env python3
"""assess-five-tap-phase.py — tiny synthetic phase visual gate for the 5-tap arm.

CPU-only, stdlib-only. No browser/GPU/device. Reads the pinned visual-lab
comparator read-only for one PNG round-trip check (no fork); all filter math
is local 1D analytic (no sealed bytes, no hardware claim).

What it models (synthetic, stated as synthetic):
  A moving shadow edge is an analytic smoothstep at x0 + shift. Two poses
  (A: edge at 32px width 3px; B: edge at 20px width 5px) x 8 fixed subpixel
  jitter windows (shifts k/8 px, k=0..7) stand in for subpixel shadow motion.
  Two 5-sample filters average the true edge over their tap offsets:
    stock5 : vogel-disk(5) positions rotated by a fixed per-window phi
             (stands in for the IGN per-pixel rotation of the stock PCF);
    fixed5 : pinned cross x^2+y^2<=1 projected to x: [-1,0,0,0,1] x radius,
             no rotation (the proposed arm). Receiver-plane slope is 0 on a
             flat floor, so planeBias is 0 here — stated, not hidden.

Metrics per pose x jitter window:
  rmsStock/rmsFixed = RMS(filtered - true moving edge) over the 64px line;
  clip check: every filtered sample in [0,1] (no out-of-range);
  edge mask: penumbra pixels where filtered in (0.05, 0.95); report mask
    sizes + IoU(stockMask, fixedMask) — the visible-edge comparison.

Gate read (report-only, no hardware inference):
  fixed5 has zero phi-variance by construction (no per-pixel rotation crawl);
  stock5 varies with phi. The report carries both variances. No claim of
  equal optical quality is made: tap count is equal (5 vs 5) but positions
  and derivatives differ.

Usage:
  python3 assess-five-tap-phase.py --out report.json
  python3 assess-five-tap-phase.py --self-test
"""
import argparse
import importlib.util
import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VISUAL_LAB = HERE.parent / "visual-lab"

N = 64
POSES = {"a": (32.0, 3.0), "b": (20.0, 5.0)}
JITTERS = [k / 8.0 for k in range(8)]
RADIUS = 1.2
FIXED_X = [-1.0, 0.0, 0.0, 0.0, 1.0]
GOLDEN = 2.399963229728653


def _load_pinned():
    path = VISUAL_LAB / "compare-shots.py"
    spec = importlib.util.spec_from_file_location("ward_compare_shots_pinned", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load pinned comparator: {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def smoothstep(x):
    t = min(1.0, max(0.0, x))
    return t * t * (3.0 - 2.0 * t)


def true_edge(x, x0, width):
    return 1.0 - smoothstep((x - x0) / width + 0.5)


def vogel_x(i, phi):
    r = math.sqrt((i + 0.5) / 5.0) * RADIUS
    return r * math.cos(i * GOLDEN + phi)


def assess():
    poses = {}
    for name, (x0, width) in POSES.items():
        windows = []
        for k, shift in enumerate(JITTERS):
            fixed_vals = []
            for px in range(N):
                v = sum(true_edge(px + o * RADIUS + shift, x0, width) for o in FIXED_X) / 5.0
                assert 0.0 <= v <= 1.0, ("fixed", px, v)
                fixed_vals.append(v)
            t = [true_edge(px + shift, x0, width) for px in range(N)]
            rms_fixed = math.sqrt(sum((v - u) ** 2 for v, u in zip(fixed_vals, t)) / N)
            fmask = {px for px, v in enumerate(fixed_vals) if 0.05 < v < 0.95}
            # stock evaluated over all 8 phis AT THIS shift: rotation crawl isolated
            stock_rms, stock_masks = [], []
            for j in range(8):
                phi = (j / 8.0) * 2.0 * math.pi
                offs = [vogel_x(i, phi) for i in range(5)]
                se, mask = 0.0, set()
                for px in range(N):
                    v = sum(true_edge(px + o + shift, x0, width) for o in offs) / 5.0
                    assert 0.0 <= v <= 1.0, ("stock", px, v)
                    se += (v - t[px]) ** 2
                    if 0.05 < v < 0.95:
                        mask.add(px)
                stock_rms.append(math.sqrt(se / N))
                stock_masks.append(mask)
            mean = sum(stock_rms) / 8
            var = sum((v - mean) ** 2 for v in stock_rms) / 8
            inter = len(fmask & stock_masks[0])
            union = len(fmask | stock_masks[0])
            windows.append({
                "shift": shift, "rmsFixed": rms_fixed,
                "rmsStockPhiMean": mean, "rmsStockPhiMin": min(stock_rms),
                "rmsStockPhiMax": max(stock_rms), "stockPhiVariance": var,
                "fixedPhiVariance": 0.0,
                "deltaFixedMinusStockMean": rms_fixed - mean,
                "clipOk": True, "fixedMaskPx": len(fmask),
                "stockMaskPxPhi0": len(stock_masks[0]),
                "maskIoUvsPhi0": (inter / union) if union else 1.0,
            })
        poses[name] = {"x0": x0, "width": width, "windows": windows}
    return {"scope": "five-tap-synthetic-phase-gate", "poses": poses,
            "note": "synthetic 1D edge only; flat-floor slope=0 so planeBias=0; "
                    "same 5-sample count, different positions — no equal-quality claim; "
                    "stock phi-variance is measured at fixed shift, fixed is 0 by construction"}


def self_test():
    cs = _load_pinned()
    w, h, n = 16, 8, 16 * 8
    px = bytearray(n * 4)
    for k in range(n):
        v = 255 if (k % w) >= w // 2 else 0
        px[k * 4:(k + 1) * 4] = bytes([v, v, v, 255])
    blob = cs.encode_png_rgba(w, h, bytes(px))
    import tempfile, os
    d = tempfile.mkdtemp(prefix="five-tap-selftest-")
    p = os.path.join(d, "edge.png")
    open(p, "wb").write(blob)
    ww, hh, ch, back = cs.decode_png(p)
    assert (ww, hh, ch) == (w, h, 4) and back == bytes(px), "png round-trip"
    assert len(FIXED_X) == 5 and sorted(FIXED_X) == [-1.0, 0.0, 0.0, 0.0, 1.0]
    assert abs(sum(vogel_x(i, 0.0) for i in range(5))) < 5.0
    rep = assess()
    for name in ("a", "b"):
        assert len(rep["poses"][name]["windows"]) == 8
        for win in rep["poses"][name]["windows"]:
            assert win["clipOk"] and 0.0 <= win["maskIoUvsPhi0"] <= 1.0
            assert win["fixedPhiVariance"] == 0.0
            assert win["stockPhiVariance"] >= 0.0
        assert any(w["stockPhiVariance"] > 0.0 for w in rep["poses"][name]["windows"])
    print(json.dumps({"selfTest": "ok", "dir": d,
                      "aWin0": rep["poses"]["a"]["windows"][0]}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=None)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        self_test()
        return 0
    if not ns.out:
        ap.error("--out required (or --self-test)")
    rep = assess()
    open(ns.out, "w").write(json.dumps(rep, indent=1) + "\n")
    for name in ("a", "b"):
        w0 = rep["poses"][name]["windows"][0]
        print(f'pose={name} win0 rmsFixed={w0["rmsFixed"]:.5f} '
              f'stockMean={w0["rmsStockPhiMean"]:.5f} iou={w0["maskIoUvsPhi0"]:.3f} '
              f'stockVar={w0["stockPhiVariance"]:.6f} fixedVar=0')
    return 0


if __name__ == "__main__":
    sys.exit(main())
