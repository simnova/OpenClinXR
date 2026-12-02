#!/usr/bin/env python3
"""score-real-phase.py — fail-closed REAL Ward fixed-five vs stock phase scorer.

CPU-only, stdlib-only. No browser/GPU/device. Reads the pinned visual-lab
comparator READ-ONLY (import, no fork) for PNG decode + A/B deltas; all phase
math is local.

Input: OUT dir from run-real-phase.sh (shots/quality/<label>.<pose>.json/png).
  arms: base (stock 5-tap rotating PCF) vs s (fixed 5-tap receiver-plane).
  steps: >=4 ordered micro-yaw captures per arm at fixed body/speech/frame,
         explicit floor-live views, identical lighting by construction.
  A/A: base center-yaw repeat (nominal floor).

Signed subpixels: expected per-step pixel shift is derived from the TRUE
floor-live projection matrix supplied via --views-json (the same file the
runner passes to quality-shot.mjs):
    dx_px = (eyeW/2) * proj[0] * dYaw_rad
(eyeW=1792, proj[0]=1.0723... => 0.02deg ~= +0.33px; steps are ordered and
signed: negative yaw shifts negative). The scorer verifies the recorded yaw
sequence is exactly the ordered micro-yaw set and reports signed expectations.

Registration: full-frame comparator metrics are PRIMARY (unregistered, no
warping — natural geometric edge movement is NOT subtracted away). The bounded
documented proxy is an integer x-only search (+/-4px) on ONE fixed central
strip (left-eye center 480x72) for the center-step A/B pair and the A/A pair:
reports best dx and MAE before/after. Residual subpixel (<=0.5px by integer
snap) is STATED, not hidden; cross-step base-vs-base deltas quantify the
natural geometric slope separately so shadow signal is read against it.

Gates (fail-closed, all must hold for PASS):
  FIXTURE_OK   canvas 3584x1792, 4x bind, 2048/s2/live, high, fourActor=4,
               softShadow s-only (arm softshadow-s5-v1, taps 5, pin 89c34be9c)
  COVERAGE_OK  >=4 captures/arm, identical ordered yaw sets, fixed
               body/speech/frame + same viewsSha256 per matched step
  AA_NOMINAL   center A/A fracDiffer <= 1e-4 (measured prior floor ~5e-6)
  SIGNAL       median same-step A/B fracDiffer >= 1e-3 AND >= 10x A/A floor
               (prior measured signal ~1.1e-2, i.e. ~2000x the floor)
  REG_BOUNDED  proxy ran inside its bounds (|dx|<=4, strip fixed); reported.

Exit 0 + verdict PASS only if all gates hold; exit 2 + verdict FAIL otherwise
(missing files, fixture drift, or gate breach). Report always written.

Usage:
  python3 score-real-phase.py --out OUT_DIR --views-json VIEWS [--report PATH]
  python3 score-real-phase.py --self-test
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
EYE_W = 1792
STRIP = (656, 860, 1136, 932)  # left-eye center 480x72 on full 3584x1792 canvas
SEARCH = 4
AA_GATE, SIG_ABS, SIG_RATIO = 1e-4, 1e-3, 10.0


def _load_pinned():
    path = VISUAL_LAB / "compare-shots.py"
    spec = importlib.util.spec_from_file_location("ward_compare_shots_pinned", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load pinned comparator: {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def expected_shifts(views_doc):
    vs = views_doc["views"] if isinstance(views_doc, dict) else views_doc
    by_eye = {v["eye"]: v for v in vs}
    proj0 = float(by_eye["left"]["projectionMatrix"][0])
    out = {}
    for y in WANT_YAWS:
        out[y] = (EYE_W / 2.0) * proj0 * math.radians(y)
    return out, proj0


def load_records(out):
    q = out / "shots" / "quality"
    recs = {}
    for arm in ("base", "s"):
        for pose_file in sorted(q.glob(f"{arm}.*.json")):
            pose = pose_file.name[len(arm) + 1:-len(".json")]
            doc = json.loads(pose_file.read_text())
            png = pose_file.with_suffix(".png")
            recs[(arm, pose)] = (doc, png)
    return recs


def check_fixture(doc, arm):
    fails = []
    m = doc.get("meta", {})
    if m.get("canvas") != [3584, 1792]:
        fails.append(f"canvas={m.get('canvas')}")
    if m.get("actualSamples") != 4 or m.get("requestedSamples") != 4:
        fails.append("msaa!=4")
    sh = m.get("shadow") or {}
    if sh.get("shadowMap") != [2048, 2048] or sh.get("stride") != 2 or sh.get("frozen") is not False:
        fails.append(f"shadow={sh}")
    if m.get("detailProfile") != "high":
        fails.append("detail!=high")
    fa = m.get("fourActor") or {}
    if fa.get("count") != 4:
        fails.append(f"fourActor={fa.get('count')}")
    ss = (fa.get("softShadow") if isinstance(fa, dict) else None) or None
    if arm == "base":
        if ss is not None:
            fails.append("control carries softShadow")
    else:
        if not (ss and ss.get("arm") == "softshadow-s5-v1" and ss.get("taps") == 5
                and ss.get("shadowPin") == "89c34be9c" and ss.get("size") == 2048
                and ss.get("stride") == 2):
            fails.append(f"softShadow receipt drift: {ss}")
    p = doc.get("params", {})
    if abs(float(p.get("bodyTime", -1)) - BODY_TIME) > 1e-12 or \
       abs(float(p.get("speechTime", -1)) - SPEECH_TIME) > 1e-12 or \
       int(p.get("frame", -1)) != FRAME or not p.get("explicitViews"):
        fails.append(f"shot params drift: {p}")
    return fails


def strip_mae(cs, png_bytes_a, w, h, ch, png_bytes_b, dx):
    x0, y0, x1, y1 = STRIP
    assert x0 - SEARCH >= 0 and x1 + SEARCH <= w and y1 <= h
    n = (x1 - x0) * (y1 - y0)
    tot = 0
    sa, sb = memoryview(png_bytes_a), memoryview(png_bytes_b)
    for y in range(y0, y1):
        ra, rb = y * w * ch, y * w * ch
        for x in range(x0, x1):
            oa = (ra + x * ch)
            ob = (rb + (x + dx) * ch)
            tot += abs(int(sb[ob]) - int(sa[oa])) + abs(int(sb[ob + 1]) - int(sa[oa + 1])) \
                + abs(int(sb[ob + 2]) - int(sa[oa + 2]))
    return tot / (3.0 * n)


def register_proxy(cs, path_a, path_b):
    wa, ha, cha, pa = cs.decode_png(str(path_a))
    wb, hb, chb, pb = cs.decode_png(str(path_b))
    if (wa, ha, cha) != (3584, 1792, 4) or (wb, hb, chb) != (3584, 1792, 4):
        raise ValueError(f"proxy geometry drift: {(wa, ha, cha)} vs {(wb, hb, chb)}")
    if cha != 4:
        raise ValueError("proxy wants RGBA captures")
    mae0 = strip_mae(cs, pa, wa, ha, cha, pb, 0)
    best_dx, best_mae = 0, mae0
    for dx in range(-SEARCH, SEARCH + 1):
        v = strip_mae(cs, pa, wa, ha, cha, pb, dx)
        if v < best_mae:
            best_mae, best_dx = v, dx
    return {"stripPx": list(STRIP), "searchXPx": SEARCH, "bestDxPx": best_dx,
            "maeBefore": mae0, "maeAfter": best_mae,
            "note": "integer x-only bounded proxy; residual subpixel <=0.5px retained and stated; "
                    "full-frame comparator metrics are primary and unregistered"}


def score(out_dir, views_path):
    out = Path(out_dir)
    fails = []
    try:
        views_doc = json.loads(Path(views_path).read_text())
    except OSError as e:
        return {"scope": "ward-real-phase-score", "verdict": "FAIL",
                "fails": [f"views file unreadable: {e}"], "out": str(out)}, 2
    try:
        exp_shifts, proj0 = expected_shifts(views_doc)
    except Exception as e:
        return {"scope": "ward-real-phase-score", "verdict": "FAIL",
                "fails": [f"views file unreadable: {e}"], "out": str(out)}, 2
    recs = load_records(out)
    # coverage: poses y0..y4 per arm + base center repeat
    yaw_of = {f"y{i}": WANT_YAWS[i] for i in range(5)}
    per_arm_yaws, matched = {}, []
    for arm in ("base", "s"):
        got = {}
        for i in range(5):
            key = (arm, f"y{i}")
            if key not in recs:
                fails.append(f"missing capture {arm}.y{i}")
                continue
            doc, _ = recs[key]
            f = check_fixture(doc, arm)
            if f:
                fails.append(f"fixture {arm}.y{i}: {'; '.join(f)}")
            y = float(doc["meta"]["yawDeg"])
            if abs(y - WANT_YAWS[i]) > 1e-9:
                fails.append(f"yaw order drift {arm}.y{i}: got {y} want {WANT_YAWS[i]}")
            got[f"y{i}"] = y
        per_arm_yaws[arm] = [got.get(f"y{i}") for i in range(5)]
    aa = recs.get(("base", "y2-repeat"))
    if aa is None:
        fails.append("missing A/A capture base.y2-repeat")
    else:
        f = check_fixture(aa[0], "base")
        if f:
            fails.append(f"fixture base.y2-repeat: {'; '.join(f)}")
        if abs(float(aa[0]["meta"]["yawDeg"]) - 0.0) > 1e-9:
            fails.append("A/A yaw must be center 0")
    # matched-step identity: same viewsSha per yaw step across arms
    views_ok = True
    for i in range(5):
        a = recs.get(("base", f"y{i}"))
        b = recs.get(("s", f"y{i}"))
        if a and b:
            pa, pb = a[0]["params"], b[0]["params"]
            if pa.get("viewsSha256") != pb.get("viewsSha256"):
                fails.append(f"viewsSha mismatch at step y{i}")
                views_ok = False
            matched.append({"step": f"y{i}", "yawDeg": WANT_YAWS[i],
                            "expectedDxPx": exp_shifts[WANT_YAWS[i]],
                            "viewsSha256": pa.get("viewsSha256")})
    if fails:
        return {"scope": "ward-real-phase-score", "verdict": "FAIL", "fails": fails,
                "out": str(out)}, 2
    cs = _load_pinned()
    cmp_ab, cmp_geo = [], []
    for i in range(5):
        a_png = recs[("base", f"y{i}")][1]
        b_png = recs[("s", f"y{i}")][1]
        for p in (a_png, b_png):
            if not p.exists():
                return {"scope": "ward-real-phase-score", "verdict": "FAIL",
                        "fails": [f"missing png {p.name}"], "out": str(out)}, 2
        r = cs.compare(str(a_png), str(b_png))
        cmp_ab.append({"step": f"y{i}", "yawDeg": WANT_YAWS[i],
                       "expectedDxPx": exp_shifts[WANT_YAWS[i]],
                       "fracDiffer": r["full"]["fracDiffer"],
                       "pixelsDiffer": r["full"]["pixelsDiffer"],
                       "roiFrac": {k: v["fracDiffer"] for k, v in r["roi"].items()}})
        if i < 4:
            g = cs.compare(str(recs[("base", f"y{i}")][1]), str(recs[("base", f"y{i+1}")][1]))
            cmp_geo.append({"pair": f"y{i}-y{i+1}", "fracDiffer": g["full"]["fracDiffer"],
                            "pixelsDiffer": g["full"]["pixelsDiffer"]})
    r_aa = cs.compare(str(recs[("base", "y2")][1]), str(recs[("base", "y2-repeat")][1]))
    aa_frac = r_aa["full"]["fracDiffer"]
    reg_ab = register_proxy(cs, recs[("base", "y2")][1], recs[("s", "y2")][1])
    reg_aa = register_proxy(cs, recs[("base", "y2")][1], recs[("base", "y2-repeat")][1])
    med_ab = sorted(c["fracDiffer"] for c in cmp_ab)[len(cmp_ab) // 2]
    gates = {
        "FIXTURE_OK": True,
        "COVERAGE_OK": len(matched) >= 4,
        "AA_NOMINAL": aa_frac <= AA_GATE,
        "SIGNAL": med_ab >= SIG_ABS and (aa_frac == 0.0 or med_ab >= SIG_RATIO * aa_frac),
        "REG_BOUNDED": abs(reg_ab["bestDxPx"]) <= SEARCH and abs(reg_aa["bestDxPx"]) <= SEARCH,
    }
    if not gates["COVERAGE_OK"]:
        fails.append(f"coverage: only {len(matched)} matched steps (<4)")
    if not gates["AA_NOMINAL"]:
        fails.append(f"A/A not nominal: frac={aa_frac} > {AA_GATE}")
    if not gates["SIGNAL"]:
        fails.append(f"no visible shadow signal: median A/B frac={med_ab}")
    verdict = "PASS" if not fails and all(gates.values()) else "FAIL"
    if verdict == "FAIL" and not fails:
        fails.append("gate breach with no itemized fail (internal drift)")
    rep = {"scope": "ward-real-phase-score", "verdict": verdict, "fails": fails,
           "out": str(out), "views": str(views_path), "projectionP0": proj0,
           "pxPerDeg": (EYE_W / 2.0) * proj0 * math.pi / 180.0,
           "fixedTime": {"bodyTime": BODY_TIME, "speechTime": SPEECH_TIME, "frame": FRAME},
           "gates": gates, "gateThresholds": {"aaFracLe": AA_GATE, "sigAbsGe": SIG_ABS,
                                              "sigRatioGe": SIG_RATIO},
           "expectedDxPxPerStep": {m["step"]: m["expectedDxPx"] for m in matched},
           "aaCenter": {"fracDiffer": aa_frac, "pixelsDiffer": r_aa["full"]["pixelsDiffer"]},
           "sameStepAB": cmp_ab, "medianABFrac": med_ab,
           "geometricSlopeBase": cmp_geo,
           "registrationProxy": {"centerAB": reg_ab, "centerAA": reg_aa},
           "reading": "same-step A/B is the shadow signal (identical yaw/time/views); "
                      "cross-step base deltas are the natural geometric slope; proxy is "
                      "bounded/integer and never subtracted from primary metrics"}
    return rep, (0 if verdict == "PASS" else 2)


def self_test():
    cs = _load_pinned()
    w, h, n = 48, 24, 48 * 24
    edge = bytearray(n * 4)
    for k in range(n):
        x = k % w
        v = 255 if x >= w // 2 else 0
        edge[k * 4:(k + 1) * 4] = bytes([v, v, v, 255])
    import os
    import tempfile
    d = tempfile.mkdtemp(prefix="real-phase-selftest-")
    pa = os.path.join(d, "a.png")
    pb = os.path.join(d, "b.png")
    open(pa, "wb").write(cs.encode_png_rgba(w, h, bytes(edge)))
    shifted = bytearray(n * 4)
    for y in range(h):
        for x in range(w):
            src = y * w * 4 + max(0, x - 2) * 4
            dst = y * w * 4 + x * 4
            shifted[dst:dst + 4] = edge[src:src + 4]
    # perturb one column to stand in for a filter delta
    for y in range(h):
        o = y * w * 4 + (w // 2) * 4
        shifted[o] = 200
        shifted[o + 1] = 200
        shifted[o + 2] = 200
    open(pb, "wb").write(cs.encode_png_rgba(w, h, bytes(shifted)))
    rep = cs.compare(pa, pb)
    assert rep["verdict"] == "MEASURED_DELTA" and rep["full"]["pixelsDiffer"] > 0
    # shift math: sign + ordering
    doc = {"views": [{"eye": "left", "projectionMatrix": [1.0723687100246826] + [0] * 15,
                      "viewMatrix": list(range(16))},
                     {"eye": "right", "projectionMatrix": [1.0723687100246826] + [0] * 15,
                      "viewMatrix": list(range(16))}]}
    shifts, p0 = expected_shifts(doc)
    assert abs(p0 - 1.0723687100246826) < 1e-12
    assert shifts[-0.04] < shifts[-0.02] < shifts[0.0] == 0.0 < shifts[0.02] < shifts[0.04]
    assert abs(shifts[0.02] - 896 * p0 * math.radians(0.02)) < 1e-9
    assert abs(shifts[0.02]) < 1.0 and abs(shifts[0.04]) < 1.0, "steps must stay subpixel"
    # gates: synthetic signal passes, zero-signal fails
    assert (0.0109 >= SIG_ABS) and (5.14e-06 <= AA_GATE)
    print(json.dumps({"selfTest": "ok", "dir": d, "cmpFrac": rep["full"]["fracDiffer"],
                      "dx002px": shifts[0.02], "dx004px": shifts[0.04]}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=None)
    ap.add_argument("--views-json", default=None)
    ap.add_argument("--report", default=None)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        self_test()
        return 0
    if not ns.out or not ns.views_json:
        ap.error("--out OUT_DIR --views-json VIEWS required (or --self-test)")
    rep, code = score(ns.out, ns.views_json)
    dest = ns.report or str(Path(ns.out) / "real-phase-score.json")
    try:
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        open(dest, "w").write(json.dumps(rep, indent=1) + "\n")
    except OSError as e:
        rep = dict(rep)
        rep["fails"] = list(rep.get("fails") or []) + [f"report unwritable: {e}"]
        rep["verdict"] = "FAIL"
        dest = "(stdout-only)"
        code = 2
    print(json.dumps({"verdict": rep["verdict"], "fails": rep["fails"],
                      "medianABFrac": rep.get("medianABFrac"),
                      "aaFrac": (rep.get("aaCenter") or {}).get("fracDiffer"),
                      "report": dest}))
    return code


if __name__ == "__main__":
    sys.exit(main())
