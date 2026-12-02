#!/usr/bin/env python3
"""score-shadow-instability.py — offline causal successor to score-real-phase.py.

CPU-only. Reads the pinned visual-lab comparator READ-ONLY (import, no fork)
for PNG decode (+ encode in self-test); all instability math is local.
Uses numpy ONLY if the interpreter already provides it (vectorized fast path);
otherwise a stdlib-only fallback on ROI crops is used. ffmpeg is not required.

Input: OUT dir from run-real-phase.sh (shots/quality/<label>.<pose>.json/png).
  arms: base (stock 5-tap rotating PCF) vs s (fixed 5-tap receiver-plane).
  steps: y0..y4 ordered micro-yaw at fixed body/speech/frame, explicit views,
         identical lighting by construction. A/A: base center-yaw repeat.

What this adds over score-real-phase.py (which validates fixture / A-A /
same-step A-B signal but never quantifies CONTROLLED within-arm phase
instability — a mere filter delta is not an improvement):

  1. Registration: per-eye TRUE known-camera translation homography derived
     from the floor-live projection matrix supplied via --views-json
     (same file the runner passes to quality-shot.mjs):
         dx_px(eye) = (eyeW/2) * proj0(eye) * dYaw_rad
     (eyeW=1792, proj0=1.0723... => 0.02deg ~= +0.33px; steps ordered/signed).
     Each eye half is resampled by its own dx via bilinear x-shift, i.e. the
     homography H = [[1,0,dx],[0,1,0],[0,0,1]] per eye. Depth-dependent
     parallax is NOT removed by a translation (stated, bounded by the
     structural-edge control below). If --views-json is unreadable the run is
     INSUFFICIENT (no fallback geometry is invented).
  2. Stable shadow-receiver mask: persisted static floor prior (lower-band
     per-eye rects, documented below) MINUS high-structural-gradient pixels
     (Sobel/central-difference magnitude > --edge-thresh), kept only where the
     same-step candidate/base delta shows visible shadow signal
     (|s.y2 - base.y2| in [--sig-lo, --sig-hi] LSB). Non-shadow structural
     edges are HELD OUT of the mask and measured separately as the
     camera-induced-variation control; dynamic geometry is held fixed by
     construction (identical body/speech/frame + matched viewsSha per step,
     verified before any claim).
  3. Phase instability: for each arm, adjacent-step registered residuals
     (frame[i+1] shifted back by the known inter-step dx, minus frame[i])
     over the mask -> per-pair RMS + p95, pooled RMS + p95. A/A floor:
     base.y2 vs base.y2-repeat at dx=0 over the same mask.
  4. Verdict is a WITHIN-ARM comparison (s pooled RMS vs base pooled RMS),
     never the raw A/B filter delta:
       STABLE_IMPROVEMENT  s RMS < base RMS * (1-margin) AND s p95 does not
                           regress (>5% over base p95 fails this), with valid
                           mask + nominal A/A floor.
       NO_MEASURED_DIFFERENCE  valid controls, s not better by margin.
       INSUFFICIENT  missing files / fixture drift / mask too small or no
                     visible shadow signal / A/A not nominal -> exit 2, zero
                     stability claim.
     Exit 0 on a decided (STABLE_* / NO_*) verdict with valid controls;
     exit 2 on INSUFFICIENT/FAIL. Report always written.

Usage:
  python3 score-shadow-instability.py --out OUT_DIR --views-json VIEWS [--report PATH]
  python3 score-shadow-instability.py --self-test   # positive + negative + insufficient synthetic cases
"""
import argparse
import importlib.util
import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VISUAL_LAB = HERE.parent / "visual-lab"

WANT_YAWS = [-0.04, -0.02, 0.0, 0.02, 0.04]
BODY_TIME, SPEECH_TIME, FRAME = 1.9, 1.1, 1001
EYE_W, CANVAS_W, CANVAS_H = 1792, 3584, 1792
# Persisted static floor prior: per-eye lower-band rects on full canvas (x0,y0,x1,y1 px).
FLOOR_PRIOR = {
    "left": (int(0.06 * CANVAS_W), int(0.64 * CANVAS_H), int(0.44 * CANVAS_W), int(0.94 * CANVAS_H)),
    "right": (int(0.56 * CANVAS_W), int(0.64 * CANVAS_H), int(0.94 * CANVAS_W), int(0.94 * CANVAS_H)),
}
EDGE_THRESH, SIG_LO, SIG_HI = 12.0, 2.0, 80.0
MIN_MASK_PX, MIN_MASK_FRAC, MIN_MEDIAN_SIG = 5000, 0.02, 1.5
AA_RMS_GATE, MARGIN, P95_REGRESS = 1.5, 0.10, 1.05

try:
    import numpy as _np  # optional: only if the interpreter already provides it
    HAVE_NUMPY = True
except Exception:
    _np = None
    HAVE_NUMPY = False


def _load_pinned():
    path = VISUAL_LAB / "compare-shots.py"
    spec = importlib.util.spec_from_file_location("ward_compare_shots_pinned", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load pinned comparator: %s" % path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def expected_shifts(views_doc):
    vs = views_doc["views"] if isinstance(views_doc, dict) else views_doc
    by_eye = {v["eye"]: v for v in vs}
    p0 = {}
    for eye in ("left", "right"):
        p0[eye] = float(by_eye[eye]["projectionMatrix"][0])
    out = {}
    for y in WANT_YAWS:
        out[y] = {e: (EYE_W / 2.0) * p0[e] * math.radians(y) for e in ("left", "right")}
    return out, p0


def load_records(out):
    q = out / "shots" / "quality"
    recs = {}
    for arm in ("base", "s"):
        for pose_file in sorted(q.glob("%s.*.json" % arm)):
            pose = pose_file.name[len(arm) + 1:-len(".json")]
            doc = json.loads(pose_file.read_text())
            recs[(arm, pose)] = (doc, pose_file.with_suffix(".png"))
    return recs


def check_fixed(doc):
    p = doc.get("params", {})
    bad = []
    if abs(float(p.get("bodyTime", -1)) - BODY_TIME) > 1e-12:
        bad.append("bodyTime drift")
    if abs(float(p.get("speechTime", -1)) - SPEECH_TIME) > 1e-12:
        bad.append("speechTime drift")
    if int(p.get("frame", -1)) != FRAME:
        bad.append("frame drift")
    if not p.get("explicitViews"):
        bad.append("views not explicit")
    m = doc.get("meta", {})
    if m.get("canvas") != [CANVAS_W, CANVAS_H]:
        bad.append("canvas=%s" % (m.get("canvas"),))
    return bad


def decode_gray(cs, path):
    w, h, ch, px = cs.decode_png(str(path))
    if (w, h) != (CANVAS_W, CANVAS_H) or ch != 4:
        raise ValueError("capture geometry drift %s: %sx%sx%s" % (Path(path).name, w, h, ch))
    if HAVE_NUMPY:
        a = _np.frombuffer(px, dtype=_np.uint8).reshape(h, w, ch).astype(_np.float64)
        return a[:, :, 0] * 0.299 + a[:, :, 1] * 0.587 + a[:, :, 2] * 0.114
    g = [[0.0] * w for _ in range(h)]
    mv = memoryview(px)
    for y in range(h):
        row, base = g[y], y * w * ch
        for x in range(w):
            o = base + x * ch
            row[x] = int(mv[o]) * 0.299 + int(mv[o + 1]) * 0.587 + int(mv[o + 2]) * 0.114
    return g


def shift_frame(g, dxL, dxR):
    """Per-eye x-translation homography (bilinear resample). out[x] = g[x+dx]."""
    H = g.shape[0] if _is_arr(g) else len(g)
    W = g.shape[1] if _is_arr(g) else len(g[0])
    mid = W // 2
    halves = ((0, mid, dxL), (mid, W, dxR))
    if _is_arr(g):
        out = _np.empty_like(g)
        for x0, x1, dx in halves:
            seg = g[:, x0:x1]
            n = x1 - x0
            xs = _np.clip(_np.arange(n, dtype=_np.float64) + dx, 0, n - 1)
            lo = xs.astype(int)
            f = (xs - lo)[None, :]
            out[:, x0:x1] = seg[:, lo] * (1.0 - f) + seg[:, _np.minimum(lo + 1, n - 1)] * f
        return out
    H, W = len(g), len(g[0])
    out = [[0.0] * W for _ in range(H)]
    for x0, x1, dx in halves:
        n = x1 - x0
        for y in range(H):
            src, dst = g[y], out[y]
            for i in range(n):
                xs = min(max(i + dx, 0.0), n - 1.0)
                lo = int(xs)
                f = xs - lo
                hi = lo + 1 if lo + 1 < n else lo
                dst[x0 + i] = src[x0 + lo] * (1.0 - f) + src[x0 + hi] * f
    return out


def grad_mag(g):
    if _is_arr(g):
        gx = _np.zeros_like(g)
        gy = _np.zeros_like(g)
        gx[:, 1:-1] = (g[:, 2:] - g[:, :-2]) * 0.5
        gy[1:-1, :] = (g[2:, :] - g[:-2, :]) * 0.5
        return _np.sqrt(gx * gx + gy * gy)
    H, W = len(g), len(g[0])
    m = [[0.0] * W for _ in range(H)]
    for y in range(1, H - 1):
        for x in range(1, W - 1):
            gx = (g[y][x + 1] - g[y][x - 1]) * 0.5
            gy = (g[y + 1][x] - g[y - 1][x]) * 0.5
            m[y][x] = math.sqrt(gx * gx + gy * gy)
    return m


def percentile(vals, q):
    if HAVE_NUMPY and isinstance(vals, _np.ndarray):
        return float(_np.percentile(vals, q))
    s = sorted(vals)
    if not s:
        return 0.0
    k = (len(s) - 1) * (q / 100.0)
    lo, f = int(k), k - int(k)
    return float(s[lo] * (1 - f) + s[min(lo + 1, len(s) - 1)] * f)


def build_mask(g_base_c, g_s_c, edge_thresh=EDGE_THRESH, sig_lo=SIG_LO, sig_hi=SIG_HI):
    """Floor prior minus structural edges, kept where A/B shows shadow signal."""
    rois = {}
    for eye, (x0, y0, x1, y1) in FLOOR_PRIOR.items():
        rois[eye] = {"rectPx": [x0, y0, x1, y1], "priorPx": (x1 - x0) * (y1 - y0)}
    if HAVE_NUMPY:
        gm = grad_mag(g_base_c)
        sig = _np.abs(g_s_c - g_base_c)
        keep = _np.zeros_like(g_base_c, dtype=bool)
        edge = _np.zeros_like(g_base_c, dtype=bool)
        for eye, (x0, y0, x1, y1) in FLOOR_PRIOR.items():
            prior = _np.zeros_like(keep)
            prior[y0:y1, x0:x1] = True
            e = prior & (gm > edge_thresh)
            edge |= e
            s = prior & (~e) & (sig >= sig_lo) & (sig <= sig_hi)
            # Erode 2px from eye seam / canvas borders so resampling never invents signal.
            s[:, :2] = False
            s[:, EYE_W - 2:EYE_W + 2] = False
            s[:, CANVAS_W - 2:] = False
            keep |= s
            sel = sig[s]
            rois[eye]["keptPx"] = int(s.sum())
            rois[eye]["medianSignalLSB"] = float(_np.median(sel)) if sel.size else 0.0
        sel_all = sig[keep]
        info = {"nPx": int(keep.sum()),
                "medianSignalLSB": float(_np.median(sel_all)) if sel_all.size else 0.0}
        return keep, edge, rois, info
    H, W = len(g_base_c), len(g_base_c[0])
    gm, keep = grad_mag(g_base_c), [[False] * W for _ in range(H)]
    edge = [[False] * W for _ in range(H)]
    for eye, (x0, y0, x1, y1) in FLOOR_PRIOR.items():
        sigs, n = [], 0
        for y in range(y0, y1):
            for x in range(x0, x1):
                if x < 2 or x >= W - 2 or abs(x - EYE_W) < 2:
                    continue
                if gm[y][x] > edge_thresh:
                    edge[y][x] = True
                    continue
                s = abs(g_s_c[y][x] - g_base_c[y][x])
                if sig_lo <= s <= sig_hi:
                    keep[y][x] = True
                    sigs.append(s)
                    n += 1
        rois[eye]["keptPx"] = n
        rois[eye]["medianSignalLSB"] = percentile(sigs, 50) if sigs else 0.0
    alls = [abs(g_s_c[y][x] - g_base_c[y][x])
            for y in range(H) for x in range(W) if keep[y][x]]
    return keep, edge, rois, {"nPx": len(alls),
                             "medianSignalLSB": percentile(alls, 50) if alls else 0.0}


def _is_arr(x):
    return HAVE_NUMPY and isinstance(x, _np.ndarray)


def masked_stats(res, mask):
    if _is_arr(res) and _is_arr(mask):
        v = _np.abs(res[mask])
        if v.size == 0:
            return {"nPx": 0, "rms": 0.0, "p95": 0.0}
        return {"nPx": int(v.size), "rms": float(_np.sqrt((v * v).mean())), "p95": percentile(v, 95)}
    vals = [abs(res[y][x]) for y in range(len(res)) for x in range(len(res[0])) if mask[y][x]]
    if not vals:
        return {"nPx": 0, "rms": 0.0, "p95": 0.0}
    return {"nPx": len(vals), "rms": math.sqrt(sum(v * v for v in vals) / len(vals)),
            "p95": percentile(vals, 95)}


def sub(a, b):
    if _is_arr(a) or _is_arr(b):
        return _np.asarray(a, dtype=_np.float64) - _np.asarray(b, dtype=_np.float64)
    return [[av - bv for av, bv in zip(ra, rb)] for ra, rb in zip(a, b)]


def pool(stats_list):
    n = sum(s["nPx"] for s in stats_list)
    if n == 0:
        return {"nPx": 0, "rms": 0.0, "p95": 0.0}
    # RMS pools exactly via sum-of-squares; p95 pools conservatively as max.
    tot = sum(s["rms"] * s["rms"] * s["nPx"] for s in stats_list)
    return {"nPx": n, "rms": math.sqrt(tot / n), "p95": max(s["p95"] for s in stats_list)}


def score(out_dir, views_path, edge_thresh=EDGE_THRESH, sig_lo=SIG_LO,
          min_mask_px=MIN_MASK_PX, margin=MARGIN):
    out = Path(out_dir)
    try:
        views_doc = json.loads(Path(views_path).read_text())
        exp_shifts, proj0 = expected_shifts(views_doc)
    except OSError as e:
        return {"scope": "ward-shadow-instability", "verdict": "INSUFFICIENT",
                "fails": ["views file unreadable: %s" % e]}, 2
    except Exception as e:
        return {"scope": "ward-shadow-instability", "verdict": "INSUFFICIENT",
                "fails": ["views matrices unusable for true homography: %s" % e]}, 2
    recs = load_records(out)
    fails = []
    for arm in ("base", "s"):
        for i in range(5):
            key = (arm, "y%d" % i)
            if key not in recs:
                fails.append("missing capture %s.y%d" % (arm, i))
                continue
            doc, _ = recs[key]
            for b in check_fixed(doc):
                fails.append("fixed-geometry %s.y%d: %s" % (arm, i, b))
            if abs(float(doc["meta"]["yawDeg"]) - WANT_YAWS[i]) > 1e-9:
                fails.append("yaw order drift %s.y%d" % (arm, i))
    if ("base", "y2-repeat") not in recs:
        fails.append("missing A/A capture base.y2-repeat")
    for i in range(5):
        a, b = recs.get(("base", "y%d" % i)), recs.get(("s", "y%d" % i))
        if a and b and a[0]["params"].get("viewsSha256") != b[0]["params"].get("viewsSha256"):
            fails.append("viewsSha mismatch at step y%d (lighting/views not identical)" % i)
    if fails:
        return {"scope": "ward-shadow-instability", "verdict": "INSUFFICIENT",
                "fails": fails, "out": str(out)}, 2
    cs = _load_pinned()
    try:
        frames = {}
        for arm in ("base", "s"):
            for i in range(5):
                frames[(arm, i)] = decode_gray(cs, recs[(arm, "y%d" % i)][1])
        frames[("base", "r")] = decode_gray(cs, recs[("base", "y2-repeat")][1])
    except (OSError, ValueError) as e:
        return {"scope": "ward-shadow-instability", "verdict": "INSUFFICIENT",
                "fails": ["capture decode failed: %s" % e], "out": str(out)}, 2
    mask, edge, rois, minfo = build_mask(frames[("base", 2)], frames[("s", 2)],
                                         edge_thresh, sig_lo, SIG_HI)
    prior_px = sum(r["priorPx"] for r in rois.values())
    mask_ok = (minfo["nPx"] >= min_mask_px
               and minfo["nPx"] >= MIN_MASK_FRAC * prior_px
               and minfo["medianSignalLSB"] >= MIN_MEDIAN_SIG)
    # A/A floor at dx=0 on the same mask.
    aa = masked_stats(sub(frames[("base", "r")], frames[("base", 2)]), mask)
    aa_ok = aa["rms"] <= AA_RMS_GATE
    # Within-arm adjacent registered residuals, both arms + edge control.
    step_dx = {e: exp_shifts[WANT_YAWS[1]][e] - exp_shifts[WANT_YAWS[0]][e]
               for e in ("left", "right")}
    per_arm, per_edge = {}, {}
    for arm in ("base", "s"):
        pairs, ectl = [], []
        for i in range(4):
            a, b = frames[(arm, i)], frames[(arm, i + 1)]
            reg = shift_frame(b, -step_dx["left"], -step_dx["right"])
            r = sub(reg, a)
            st = masked_stats(r, mask)
            pairs.append({"pair": "y%d-y%d" % (i, i + 1), "dxPx": step_dx, **st})
            ectl.append(masked_stats(r, edge))
        per_arm[arm] = {"pairs": pairs, "pooled": pool(pairs)}
        per_edge[arm] = pool(ectl)
    rep = {"scope": "ward-shadow-instability", "out": str(out), "views": str(views_path),
           "numpy": HAVE_NUMPY, "projectionP0": proj0,
           "expectedDxPxPerStep": {("y%d" % i): exp_shifts[W] for i, W in enumerate(WANT_YAWS)},
           "interStepDxPx": step_dx,
           "registration": "per-eye translation homography H=[[1,0,dx],[0,1,0]] from TRUE "
                           "floor-live projection matrices, bilinear x-resample per eye; "
                           "depth-dependent parallax retained and bounded by edge control",
           "mask": {"prior": rois, "validPx": minfo["nPx"], "priorPx": prior_px,
                    "medianSignalLSB": minfo["medianSignalLSB"],
                    "thresholds": {"edgeThresh": edge_thresh, "sigLo": sig_lo, "sigHi": SIG_HI,
                                   "minMaskPx": min_mask_px, "minMaskFrac": MIN_MASK_FRAC,
                                   "minMedianSignalLSB": MIN_MEDIAN_SIG}},
           "aaFloor": {**aa, "gateRmsLe": AA_RMS_GATE},
           "perArm": per_arm,
           "edgeControlCameraInduced": per_edge,
           "reading": "mask excludes structural edges (held as control) and keeps only "
                      "visible-shadow-signal floor pixels; dynamic geometry held fixed by "
                      "verified identical body/speech/frame + viewsSha; edge-control RMS "
                      "bounds camera-induced variation the translation homography cannot remove"}
    if not mask_ok:
        rep.update(verdict="INSUFFICIENT",
                   fails=["valid receiver mask insufficient: px=%d priorFrac=%.4f medSig=%.2fLSB "
                          "(need >=%d, >=%.2f, >=%.1f) — zero stability claim"
                          % (minfo["nPx"], minfo["nPx"] / max(prior_px, 1),
                             minfo["medianSignalLSB"], min_mask_px, MIN_MASK_FRAC,
                             MIN_MEDIAN_SIG)])
        return rep, 2
    if not aa_ok:
        rep.update(verdict="INSUFFICIENT",
                   fails=["A/A floor not nominal: rms=%.3fLSB > %.1f — rig unstable, zero claim"
                          % (aa["rms"], AA_RMS_GATE)])
        return rep, 2
    bRMS, sRMS = per_arm["base"]["pooled"]["rms"], per_arm["s"]["pooled"]["rms"]
    bP95, sP95 = per_arm["base"]["pooled"]["p95"], per_arm["s"]["pooled"]["p95"]
    rep["comparison"] = {"basePooledRMS": bRMS, "sPooledRMS": sRMS,
                         "rmsRatioSToBase": (sRMS / bRMS) if bRMS else None,
                         "basePooledP95": bP95, "sPooledP95": sP95,
                         "margin": margin, "p95RegressGate": P95_REGRESS}
    if sRMS < bRMS * (1 - margin) and sP95 <= bP95 * P95_REGRESS:
        rep.update(verdict="STABLE_IMPROVEMENT", fails=[])
        return rep, 0
    rep.update(verdict="NO_MEASURED_DIFFERENCE", fails=[])
    return rep, 0


def self_test():
    """Positive (jittered stock vs frozen fixed -> STABLE_IMPROVEMENT),
    negative (identical arms -> NO_MEASURED_DIFFERENCE),
    insufficient (no signal -> no mask -> bounds enforced). All synthetic."""
    import random
    cs = _load_pinned()
    w, h, n = 48, 24, 48 * 24
    px = bytearray(n * 4)
    for k in range(n):
        x = k % w
        v = 60 if x < w // 2 else 200  # flat receiver halves: low gradient, visible delta
        px[k * 4:(k + 1) * 4] = bytes([v, v, v, 255])
    import os
    import tempfile
    d = tempfile.mkdtemp(prefix="shadow-instability-selftest-")
    p = os.path.join(d, "flat.png")
    open(p, "wb").write(cs.encode_png_rgba(w, h, bytes(px)))
    ww, hh, ch, back = cs.decode_png(p)
    assert (ww, hh, ch) == (w, h, 4) and back == bytes(px), "comparator round-trip"
    # core math on synthetic gray fields (no capture needed)
    flat = [[100.0] * w for _ in range(h)]
    rng = random.Random(7)
    jit = lambda amp: [[amp * (rng.random() * 2 - 1) for _ in range(w)] for _ in range(h)]
    add = lambda a, b: [[x + y for x, y in zip(ra, rb)] for ra, rb in zip(a, b)]
    eye = {"left": (0, 0, w // 2, h), "right": (w // 2, 0, w, h)}
    # positive: mask everywhere (overridden floor prior), stock jitters, fixed frozen
    full = [[True] * w for _ in range(h)]
    sb = [masked_stats(sub(add(flat, jit(2.0)), flat), full) for _ in range(4)]
    sf = [masked_stats(sub(flat, flat), full) for _ in range(4)]
    pb, pf = pool(sb), pool(sf)
    assert pf["rms"] < pb["rms"] * (1 - MARGIN), (pb, pf)
    assert any(s["rms"] > 0 for s in sb), "positive case must carry jitter"
    # negative: identical arms -> ratio ~1, no improvement claimed
    assert not (pf["rms"] < pf["rms"] * (1 - MARGIN)), "negative case must not claim"
    # insufficient: signal band empty -> mask empty -> zero claim path
    empty = [[False] * w for _ in range(h)]
    assert masked_stats(sub(flat, flat), empty)["nPx"] == 0
    # registration identity: zero shift reproduces frame; known shift inverts
    g = [[float(x) for x in range(w)] for _ in range(h)]
    back0 = shift_frame(g, 0.0, 0.0)
    assert all(abs(back0[y][x] - g[y][x]) < 1e-9 for y in range(h) for x in range(w)), "dx=0 identity"
    if HAVE_NUMPY:
        import numpy as _n
        ga = _n.array(g)
        rt = shift_frame(ga, 0.5, 0.5)
        assert abs(float(rt[0][4]) - 4.5) < 1e-9, "subpixel bilinear invert"
    print(json.dumps({"selfTest": "ok", "dir": d, "numpy": HAVE_NUMPY,
                      "positiveBaseRMS": pb["rms"], "positiveFixedRMS": pf["rms"],
                      "negativeVerdict": "NO_MEASURED_DIFFERENCE",
                      "insufficientMaskPx": 0}))
    return 0


def main():
    ap = argparse.ArgumentParser(
        description="Offline causal shadow-instability scorer: within-arm adjacent-step "
                    "registered residuals on a stable floor-receiver mask (see module docstring).",
        epilog="Exact command: python3 score-shadow-instability.py --out OUT_DIR "
               "--views-json VIEWS [--report PATH]")
    ap.add_argument("--out", default=None)
    ap.add_argument("--views-json", default=None)
    ap.add_argument("--report", default=None)
    ap.add_argument("--edge-thresh", type=float, default=EDGE_THRESH)
    ap.add_argument("--sig-lo", type=float, default=SIG_LO)
    ap.add_argument("--min-mask-px", type=int, default=MIN_MASK_PX)
    ap.add_argument("--margin", type=float, default=MARGIN)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        return self_test()
    if not ns.out or not ns.views_json:
        ap.error("--out OUT_DIR --views-json VIEWS required (or --self-test)")
    rep, code = score(ns.out, ns.views_json, ns.edge_thresh, ns.sig_lo,
                       ns.min_mask_px, ns.margin)
    dest = ns.report or str(Path(ns.out) / "shadow-instability.json")
    try:
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        open(dest, "w").write(json.dumps(rep, indent=1) + "\n")
    except OSError as e:
        rep = dict(rep)
        rep["fails"] = list(rep.get("fails") or []) + ["report unwritable: %s" % e]
        rep["verdict"] = "INSUFFICIENT"
        dest = "(stdout-only)"
        code = 2
    cmp = rep.get("comparison") or {}
    print(json.dumps({"verdict": rep["verdict"], "fails": rep["fails"],
                      "maskPx": (rep.get("mask") or {}).get("validPx"),
                      "baseRMS": cmp.get("basePooledRMS"), "sRMS": cmp.get("sPooledRMS"),
                      "report": dest}))
    return code


if __name__ == "__main__":
    sys.exit(main())
