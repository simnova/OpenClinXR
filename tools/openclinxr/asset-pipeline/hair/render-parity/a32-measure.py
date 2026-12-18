#!/usr/bin/env python3
"""A32 Stage A measurement (fresh captures only — no r30/r31 mask reuse).

Usage: a32-measure.py EVIDENCE_DIR(r32) A27_DIR REPO_ROOT STORE_ROOT [--gate]

Stage A gate per actor (draft-v5 §4A / astra-r31 G2):
  landmark RMS <= 1 native px; harness-vs-runtime coverage phase <= 1 px;
  coverage IoU(0.5) >= 0.98; fractional coverage MAE <= 0.025 (full frame).
With --gate the process exits nonzero if any actor fails. All loaders fail
closed on missing/empty/non-finite artifacts.
"""
import glob, hashlib, importlib.util, json, math, pathlib, struct, subprocess, sys
import cv2
import numpy as np

LUMW = np.array([0.2126, 0.7152, 0.0722])


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def need(p, label, art=None):
    p = pathlib.Path(p)
    assert p.exists() and p.stat().st_size > 0, f"MISSING artifact {label}: {p}"
    if art is not None:
        art[label] = {"path": str(p), "sha256": sha(p), "bytes": p.stat().st_size}
    return p


def gauss15_downsample(hi, scale=4):
    hi = np.asarray(hi, dtype=np.float64)
    H, W = hi.shape[:2]
    assert H % scale == 0 and W % scale == 0, f"downsample dims {hi.shape} scale {scale}"
    Hn, Wn = H // scale, W // scale
    R = int(math.ceil(0.75 * scale))
    taps = []
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = math.hypot(dx, dy) / scale
            if dn > 0.75:
                continue
            taps.append((dx, dy, math.exp(-0.5 * (dn / 0.37) ** 2)))
    wsum = sum(w for _, _, w in taps)
    out = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
    for dx, dy, w in taps:
        acc = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
        for oy in (0, 1):
            for ox in (0, 1):
                ys = np.clip(4 * np.arange(Hn) + 1 + dy + oy, 0, H - 1)
                xs = np.clip(4 * np.arange(Wn) + 1 + dx + ox, 0, W - 1)
                acc += 0.25 * hi[np.ix_(ys, xs)]
        out += (w / wsum) * acc
    return out


def lum(rgb):
    return rgb @ LUMW


def y_of(rgb_mean):
    return float(np.asarray(rgb_mean) @ LUMW)


def load_halfbin(path, art=None, label=None, flipud=False):
    p = need(path, label or str(path), art)
    cand = [str(p) + ".json", str(p).replace(".halfbin", ".json")]
    meta_p = next((c for c in cand if pathlib.Path(c).exists()), cand[0])
    meta = json.load(open(meta_p))
    w, h = int(meta["width"]), int(meta["height"])
    a = np.fromfile(p, dtype="<f2").reshape(h, w, 4).astype(np.float64)
    assert np.isfinite(a).all(), f"non-finite halfbin {p}"
    if flipud:
        a = np.flipud(a).copy()
    return a, meta


def to_native1280(a, flipud_already=False):
    """Lab linear frames are 1280; matched RT frames are 5120 bottom-origin."""
    if a.shape[0] == 4000 and a.shape[1] == 5120:
        return gauss15_downsample(a, 4)
    assert a.shape[0] == 1000 and a.shape[1] == 1280, f"unexpected frame shape {a.shape}"
    return a


def load_exr(path, art=None, label=None):
    p = need(path, label or str(path), art)
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    assert img is not None, f"unreadable EXR {p}"
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    a = img.astype(np.float64)
    assert np.isfinite(a).all(), f"non-finite in {p}"
    return a


def load_png_lum(path):
    p = pathlib.Path(path)
    assert p.exists() and p.stat().st_size > 0, f"MISSING png {p}"
    im = cv2.imread(str(p)).astype(np.float64)[:, :, ::-1]
    return lum(im), im


def phase_correlation(a, b):
    A = np.fft.rfft2(a - a.mean()); B = np.fft.rfft2(b - b.mean())
    R = A * np.conj(B); R /= np.maximum(np.abs(R), 1e-12)
    corr = np.fft.irfft2(R, s=a.shape)
    iy, ix = np.unravel_index(np.argmax(corr), corr.shape)

    def subpix(c, i, axis_len):
        im = c[(i - 1) % axis_len]; i0 = c[i]; ip = c[(i + 1) % axis_len]
        den = (im - 2 * i0 + ip)
        return 0.5 * (im - ip) / den if den != 0 else 0.0

    dy = subpix(corr[:, ix], iy, corr.shape[0]); dx = subpix(corr[iy, :], ix, corr.shape[1])
    return {"dy": float(iy + dy if iy <= corr.shape[0] // 2 else iy + dy - corr.shape[0]),
            "dx": float(ix + dx if ix <= corr.shape[1] // 2 else ix + dx - corr.shape[1])}


def coverage_metrics(ma, mb, la="a", lb="b"):
    ma = np.clip(np.asarray(ma, float), 0, 1); mb = np.clip(np.asarray(mb, float), 0, 1)
    assert ma.shape == mb.shape and np.isfinite(ma).all() and np.isfinite(mb).all()
    a05 = ma >= 0.5; b05 = mb >= 0.5
    inter = int((a05 & b05).sum()); union = int((a05 | b05).sum())
    return {"iou05": float(inter / max(1, union)), "mae": float(np.abs(ma - mb).mean()),
            "intersectionPx": inter, "unionPx": union,
            f"{la}px": int(a05.sum()), f"{lb}px": int(b05.sum())}


def landmark_rms(app_px, can_px, ids=None):
    app_px = np.asarray(app_px, float); can_px = np.asarray(can_px, float)
    assert app_px.shape == can_px.shape and app_px.ndim == 2 and app_px.shape[1] == 2
    assert np.isfinite(app_px).all() and np.isfinite(can_px).all()
    e = np.linalg.norm(app_px - can_px, axis=1)
    worst = np.argsort(e)[::-1][:5]
    return {"rmsPx": float(np.sqrt((e ** 2).mean())), "meanPx": float(e.mean()),
            "maxPx": float(e.max()), "n": int(len(e)),
            "worst5": [{"index": int(i), "errPx": float(e[i]),
                        "id": (ids[i] if ids is not None and i < len(ids) else None)} for i in worst]}


def identity_pass(ident):
    return bool(ident.get("guidesShaMatch") and ident.get("densityProvenanceMatch")
                and ident.get("groomMaxAbsDiff") is not None and ident["groomMaxAbsDiff"] < 1e-6
                and ident.get("capsuleCount") == 6
                and ident.get("bodyProjection") == ident.get("expectedProjection")
                and ident.get("capsulesMaxAbsDiff") is not None and ident["capsulesMaxAbsDiff"] < 1e-5)


def gate_evaluate(reg):
    """reg: per-actor registration dict. Returns (pass, reasons list)."""
    reasons = []
    lm = reg.get("landmarksIndependent", {})
    rms = lm.get("rmsPx")
    if rms is None or not np.isfinite(rms) or rms > 1.0:
        reasons.append(f"landmark RMS {rms} > 1px")
    ph = reg.get("phaseHarnessVsRuntime", {})
    pd = math.hypot(ph.get("dx", 99), ph.get("dy", 99))
    if pd > 1.0:
        reasons.append(f"coverage phase displacement {pd:.3f}px > 1px")
    cov = reg.get("coverageHarnessVsRuntime", {})
    if cov.get("iou05", 0) < 0.98:
        reasons.append(f"coverage IoU {cov.get('iou05')} < 0.98")
    if cov.get("mae", 9) > 0.025:
        reasons.append(f"coverage MAE {cov.get('mae')} > 0.025")
    if not reg.get("identity", {}).get("pass", False):
        reasons.append("guide/density/groom identity FAIL")
    return (len(reasons) == 0), reasons


def dense_photometry(ref, other, cov_ref, cov_other, thresh=0.98):
    ref = np.asarray(ref, float); other = np.asarray(other, float)
    m = (cov_ref >= thresh) & (cov_other >= thresh)
    n = int(m.sum())
    if n == 0:
        return {"n": 0}
    refL = lum(ref)[m]; othL = lum(other)[m]
    rgb = {}
    for c, ch in enumerate("RGB"):
        rm = float(ref[m][:, c].mean()); om = float(other[m][:, c].mean())
        rgb[ch] = {"refMean": rm, "otherMean": om, "relErr": float((om - rm) / max(rm, 1e-12))}
    return {"n": n, "refMeanY": float(refL.mean()), "otherMeanY": float(othL.mean()),
            "relDiffY": float((othL.mean() - refL.mean()) / max(refL.mean(), 1e-12)), "rgb": rgb,
            "refMedianY": float(np.median(refL)), "otherMedianY": float(np.median(othL))}


def parse_canonical(path):
    b = open(path, "rb").read()
    assert b[:4] == b"CXRC" and struct.unpack_from("<I", b, 4)[0] == 1, "bad canonical"
    cc, npts, segs, flags = struct.unpack_from("<IIII", b, 8)
    assert len(b) == 128 + cc * npts * 5 * 4, f"canonical size {len(b)}"
    rec = np.frombuffer(b, dtype="<f4", offset=128).reshape(cc, npts, 5).copy()
    return {"childCount": cc, "pointsPerChild": npts, "xyz": rec[:, :, 0:3].astype(np.float64),
            "radius": rec[:, :, 3].astype(np.float64), "flags": flags}


def project_points(pts_three, cam_rec, W=1280, H=1000):
    pos = np.array(cam_rec["position"], float); tgt = np.array(cam_rec["centre"], float); up = np.array(cam_rec["Y"], float)
    fwd = tgt - pos; fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, up); right /= np.linalg.norm(right)
    tu = np.cross(right, fwd)
    focal = (H / 2.0) / math.tan(math.radians(float(cam_rec["fov"])) / 2.0)
    d = np.asarray(pts_three, float) - pos
    cz = d @ fwd; cx = d @ right; cy = d @ tu
    out = np.stack([W / 2 + focal * cx / cz, H / 2 - focal * cy / cz], axis=1)
    return out, cz


def canon_point(rec_xyz, child, t):
    npts = rec_xyz.shape[1]
    x = t * (npts - 1)
    j0 = int(math.floor(x)); j1 = min(j0 + 1, npts - 1); f = x - j0
    return rec_xyz[child, j0] * (1 - f) + rec_xyz[child, j1] * f


def main():
    gate_only_fail = "--gate" in sys.argv
    argv = [a for a in sys.argv[1:] if a != "--gate"]
    E, A27, ROOT, STORE = (pathlib.Path(argv[0]), pathlib.Path(argv[1]), pathlib.Path(argv[2]), pathlib.Path(argv[3]))
    WORK = E / "work"; WORK.mkdir(parents=True, exist_ok=True)
    ART = {}
    result = {"artifacts": ART}

    SLUGS = {
        "nurse": {"view": "profile_p",
                  "harnessComb": E / "cap-advanced-a31combined-env1024-nurse-a27-a32-profile_p",
                  "harnessMask": E / "cap-advanced-mask-nurse-a27-a32-profile_p",
                  "runtimeComb": E / "cap-appadvanced-cluster-a31combined-env1024-nurse-a28-clinicreplay-a32-profile_p",
                  "runtimeMask": E / "cap-appmask-env1024-nurse-a28-clinicreplay-a32-profile_p",
                  "canonBin": A27 / "canonical-clinic-nurse-a27.bin",
                  "frozenCam": A27 / "clinic-camera-nurse-a27.json",
                  "landmarksApp": E / "clinic-nurse-a32/landmarks-app-profile_p.json",
                  "exportDir": E / "clinic-nurse-a32/a32-export-profile_p",
                  "nativeBeauty": E / "clinic-nurse-a32/d0.75-profile_p-strand.png",
                  "nativeDepthDir": E / "clinic-nurse-a32-depthmask",
                  "cyclesIso": E / "cycles-clinic-isolation-nurse-a32",
                  "cyclesRef": E / "cycles-clinic-reference-nurse-a32"},
        "robert": {"view": "rear34",
                   "harnessComb": E / "cap-advanced-a31combined-env1024-robert-a27-a32-rear34",
                   "harnessMask": E / "cap-advanced-mask-robert-a27-a32-rear34",
                   "runtimeComb": E / "cap-appadvanced-cluster-a31combined-env1024-robert-a28-clinicreplay-a32-rear34",
                   "runtimeMask": E / "cap-appmask-env1024-robert-a28-clinicreplay-a32-rear34",
                   "canonBin": A27 / "canonical-clinic-robert-a27.bin",
                   "frozenCam": STORE / "r21/clinic-camera-robert-adj3.json",
                   "landmarksApp": E / "clinic-robert-a32/landmarks-app-rear34.json",
                   "exportDir": E / "clinic-robert-a32/a32-export-rear34",
                   "nativeBeauty": E / "clinic-robert-a32/d0.75-rear34-strand.png",
                   "nativeDepthDir": E / "clinic-robert-a32-depthmask",
                   "cyclesIso": E / "cycles-clinic-isolation-robert-a32",
                   "cyclesRef": E / "cycles-clinic-reference-robert-a32",
                   "scalpHidden": E / "clinic-robert-a32-scalphidden/d0.75-rear34-strand.png"},
    }

    def halfbin_in(capdir, label, **kw):
        fs = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
        assert fs, f"no linear halfbin in {capdir} ({label})"
        return load_halfbin(fs[0], ART, label, **kw)

    arrays = {}
    for slug, s in SLUGS.items():
        a = {}
        a["harnessComb"], _ = halfbin_in(s["harnessComb"], f"{slug}-harnessComb")
        a["harnessComb"] = to_native1280(a["harnessComb"])
        a["runtimeComb"], _ = halfbin_in(s["runtimeComb"], f"{slug}-runtimeComb")
        a["runtimeComb"] = to_native1280(a["runtimeComb"])
        hm, _ = halfbin_in(s["harnessMask"], f"{slug}-harnessMask")
        a["harnessMask"] = np.clip(to_native1280(hm)[:, :, 0], 0, 1)
        rm, _ = halfbin_in(s["runtimeMask"], f"{slug}-runtimeMask")
        a["runtimeMask"] = np.clip(to_native1280(rm)[:, :, 0], 0, 1)
        # Cycles studio (A27 cache, verified; never overwritten by A32)
        spec = importlib.util.spec_from_file_location("reference_cache", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
        rc = importlib.util.module_from_spec(spec); spec.loader.exec_module(rc)
        record = rc.build_record(str(STORE), slug, s["view"])
        entry = rc.lookup(str(STORE / "reference-cache"), record)
        ART[f"{slug}-cyclesStudio-cacheKey"] = {"key": entry["key"], "seeds": [x["path"] for x in entry["seeds"]]}
        seeds = [load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
        a["cyclesStudio"] = gauss15_downsample(sum(seeds) / len(seeds), 4)
        a["cyclesStudioCov"] = np.clip(np.load(need(entry["coveragePath"], f"{slug}-cyclesStudioCov", ART)).astype(np.float64), 0, 1)
        # Cycles clinic conditions (5120 border stitched EXR -> Gaussian 1280)
        for key, cdirkey in (("cyclesIso", "cyclesIso"), ("cyclesRef", "cyclesRef")):
            cdir = s[cdirkey]
            exr = need(cdir / "beauty" / f"{s['view']}-s0.exr", f"{slug}-{key}-exr", ART)
            a[key] = gauss15_downsample(load_exr(exr)[:, :, :3], 4)
            covp = need(cdir / "masks" / f"{s['view']}-cov.npy", f"{slug}-{key}-cov", ART)
            a[key + "Cov"] = np.clip(np.load(covp).astype(np.float64), 0, 1)
            manp = need(cdir / "manifest.json", f"{slug}-{key}-manifest", ART)
            a[key + "Manifest"] = json.load(open(manp))
        # Native encounter depth mask (5120 matched RT, bottom-origin rows)
        ddir = s["nativeDepthDir"]
        dh, dmeta = load_halfbin(ddir / f"matched-{s['view']}-5120.halfbin", ART, f"{slug}-nativeDepth", flipud=True)
        need(ddir / f"matched-{s['view']}-5120.halfbin.json", f"{slug}-nativeDepthMeta", ART)
        assert dmeta.get("depthMask") is True, f"native depth meta not depthMask: {dmeta.get('depthMask')}"
        a["nativeDepthCov"] = np.clip(to_native1280(dh)[:, :, 0], 0, 1)
        arrays[slug] = a
        for k in ("harnessMask", "runtimeMask", "cyclesIsoCov", "cyclesRefCov", "nativeDepthCov", "cyclesStudioCov"):
            np.save(WORK / f"{slug}-{k}.npy", a[k].astype(np.float32))
        print(slug, "loaded", {k: v.shape for k, v in a.items() if hasattr(v, "shape")})

    # ---------- registration per actor ----------
    reg_all = {}
    gate_ok_all = True
    for slug, s in SLUGS.items():
        a = arrays[slug]
        evp = sorted(glob.glob(str(s["runtimeComb"] / "*evidence.json")))
        assert evp, f"runtime evidence missing {slug}"
        ev = json.load(open(evp[0]))
        draw = ev.get("appAdvancedHairDraw") or {}
        guides = json.load(open(A27 / f"clinic-{slug}-advanced/guides-clinic.json"))
        capinfo = guides["capsulesInfo"]
        livep = sorted(glob.glob(str(s["runtimeComb"] / "guides-*.json")))
        assert livep, f"runtime guides json missing {slug}"
        live = json.load(open(livep[0]))
        groom_t = np.array(draw.get("groomMatrixWorld") or [], dtype=float)
        groom_c = np.array(capinfo["groomMatrixWorld"], dtype=float)
        packed_draw = []
        for x, y in zip(draw.get("capsulesA") or [], draw.get("capsulesB") or []):
            packed_draw += [x[0], x[1], x[2], y[0], y[1], y[2], x[3]]
        sdiag = draw.get("strandDiagnostics") or {}
        ident = {
            "liveGuidesSha1": live.get("sha1"), "clinicGuidesSha1": guides["sha1"],
            "guidesShaMatch": live.get("sha1") == guides["sha1"],
            "drawnGuideSha1": sdiag.get("guideSha1"), "densityGuideSha1": sdiag.get("densityGuideSha1"),
            "densityProvenanceMatch": bool(sdiag.get("guideSha1")) and sdiag.get("guideSha1") == sdiag.get("densityGuideSha1") == guides["sha1"],
            "densityRevision": sdiag.get("densityRevision"), "densityGuideRevision": sdiag.get("densityGuideRevision"),
            "guideRevision": sdiag.get("guideRevision"), "frozenGuides": sdiag.get("frozenGuides"),
            "childCountDrawn": draw.get("childCount"), "capsuleCount": draw.get("uBodyCapsuleCount"),
            "bodyProjection": draw.get("uBodyProjection"),
            "groomMaxAbsDiff": float(np.max(np.abs(groom_t - groom_c))) if groom_t.size == 16 else None,
            "capsulesMaxAbsDiff": float(np.max(np.abs(np.array(packed_draw) - np.array(capinfo["packed"])))) if len(packed_draw) == len(capinfo["packed"]) else None,
            "expectedProjection": 1 if slug == "nurse" else 0,
            "transportMode": sdiag.get("transportMode"),
        }
        ident["pass"] = identity_pass(ident)
        # landmarks: existing checker (canonical vs app-geometry) + independent projection
        lm_path = need(s["landmarksApp"], f"{slug}-landmarksApp", ART)
        out = subprocess.run([sys.executable, str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a27-check-landmarks.py"),
                              str(s["canonBin"]), str(s["frozenCam"]), str(lm_path), s["view"]],
                             capture_output=True, text=True)
        try:
            lm_check = json.loads(out.stdout)
        except Exception:
            lm_check = {"error": (out.stdout + out.stderr)[-800:], "returncode": out.returncode}
        can = parse_canonical(s["canonBin"])
        cam_rec = json.load(open(s["frozenCam"]))[s["view"]]
        lm_app = json.load(open(lm_path))
        app_px, can_px, ids = [], [], []
        for ch in lm_app["children"]:
            for key, t in (("root", 0.0), ("mid", 0.5), ("tip", 1.0)):
                app_px.append(ch[key]["px1280"])
                pt, _ = project_points(canon_point(can["xyz"], ch["child"], t)[None, :], cam_rec)
                can_px.append(pt[0]); ids.append(f"{ch['child']}:{key}")
        lm_ind = landmark_rms(np.array(app_px), np.array(can_px), ids)
        # Blender-imported coordinates use the identical (x,-z,y) conversion and
        # the cycles manifest hairVerify first-point readback (recorded in S2);
        # independent projection above therefore covers canonical coordinates.
        phase = phase_correlation(a["harnessMask"], a["runtimeMask"])
        covm = coverage_metrics(a["runtimeMask"], a["harnessMask"], "runtime", "harness")
        reg = {"identity": ident, "landmarksChecker": lm_check, "landmarksIndependent": lm_ind,
               "phaseHarnessVsRuntime": phase, "coverageHarnessVsRuntime": covm,
               "phaseDisplacementPx": float(math.hypot(phase["dx"], phase["dy"]))}
        ok, reasons = gate_evaluate(reg)
        reg["gatePass"] = ok; reg["gateReasons"] = reasons
        gate_ok_all = gate_ok_all and ok
        reg_all[slug] = reg
        print(slug, "GATE", ok, reasons, "RMS", round(lm_ind["rmsPx"], 4), "IoU", round(covm["iou05"], 5), "MAE", covm["mae"])
    result["registration"] = reg_all
    result["stageAGatePass"] = gate_ok_all

    # ---------- display conversion (common AgX) ----------
    jobs = []

    def register(tag, arr):
        p = WORK / f"{tag}.npy"; np.save(p, np.asarray(arr, dtype=np.float32)[:, :, :3])
        jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})

    for slug in SLUGS:
        a = arrays[slug]
        for key in ("harnessComb", "runtimeComb", "cyclesStudio", "cyclesIso", "cyclesRef"):
            register(f"{slug}-{key}", a[key])
    (WORK / "common-jobs-a32.json").write_text(json.dumps(jobs, indent=1))
    B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
    subprocess.run([str(B), "-b", "--factory-startup", "--python",
                    str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/common_display.py"),
                    "--", "--jobs", str(WORK / "common-jobs-a32.json")], check=True, capture_output=True, text=True, timeout=1800)

    def display_png(tag):
        p = WORK / f"{tag}.png"; assert p.exists(), p
        img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
        arr = img.astype(np.float64)
        if img.dtype == np.uint16:
            arr = arr / 257.0
        return arr[:, :, [2, 1, 0]] if arr.ndim == 3 and arr.shape[2] >= 3 else arr

    def display_median_diff(ta, tb, mask):
        x = display_png(ta); y = display_png(tb)
        d = np.abs(x - y).mean(axis=2) if x.ndim == 3 else np.abs(x - y)
        return float(np.median(d[mask])) if mask is not None and np.any(mask) else None

    # ---------- G2 / G3 photometry on FRESH dense coverage ----------
    result["G2"] = {}; result["G3diagnostic"] = {}
    for slug in SLUGS:
        a = arrays[slug]
        dense = (a["harnessMask"] >= 0.98) & (a["runtimeMask"] >= 0.98)
        result["G2"][slug] = {
            "densePx": int(dense.sum()),
            "combined": dense_photometry(a["harnessComb"][:, :, :3], a["runtimeComb"][:, :, :3], a["harnessMask"], a["runtimeMask"]),
            "displayMedianAbsDiffDense": display_median_diff(f"{slug}-harnessComb", f"{slug}-runtimeComb", dense)}
        for who, covkey, arrkey, tag in (("harness", "harnessMask", "harnessComb", "harnessComb"),
                                         ("runtime", "runtimeMask", "runtimeComb", "runtimeComb")):
            cov = a[covkey]
            dense3 = (a["cyclesStudioCov"] >= 0.98) & (cov >= 0.98)
            result["G3diagnostic"][f"{slug}-{who}VsCyclesStudio"] = {
                "coverageVsCycles": coverage_metrics(cov, a["cyclesStudioCov"], who, "cycles"),
                "denseVsCycles": dense_photometry(a["cyclesStudio"][:, :, :3], a[arrkey][:, :, :3], a["cyclesStudioCov"], cov),
                "displayMedianAbsDiffDense": display_median_diff(f"{slug}-cyclesStudio", f"{slug}-{tag}", dense3),
                "g3CoverageThresholdsMet": bool(coverage_metrics(cov, a["cyclesStudioCov"])["iou05"] >= 0.95 and coverage_metrics(cov, a["cyclesStudioCov"])["mae"] <= 0.05)}

    # ---------- clinic photometry + occlusion participation ----------
    result["clinic"] = {}
    for slug, s in SLUGS.items():
        a = arrays[slug]
        Lb, _ = load_png_lum(need(s["nativeBeauty"], f"{slug}-nativeBeauty", ART))
        covd = a["nativeDepthCov"]
        dense = covd >= 0.98; occ = covd >= 0.5
        clin = {
            "nativeBeautyMedianLumDense": float(np.median(Lb[dense])) if dense.any() else None,
            "nativeBeautyFracAbove205Dense": float((Lb[dense] > 205).mean()) if dense.any() else None,
            "nativeBeautyMedianLumOcc": float(np.median(Lb[occ])) if occ.any() else None,
            "nativeBeautyFracAbove205Occ": float((Lb[occ] > 205).mean()) if occ.any() else None,
            "densePx": int(dense.sum()), "occPx": int(occ.sum()),
            "cyclesIsoVsRefCoverage": coverage_metrics(a["cyclesIsoCov"], a["cyclesRefCov"], "iso", "ref"),
            "nativeDepthVsCyclesRefCoverage": coverage_metrics(covd, a["cyclesRefCov"], "native", "cyclesRef"),
            "nativeDepthVsCyclesIsoCoverage": coverage_metrics(covd, a["cyclesIsoCov"], "native", "cyclesIso"),
            "isoRefPhotometryMutualDense": dense_photometry(a["cyclesIso"][:, :, :3], a["cyclesRef"][:, :, :3], a["cyclesIsoCov"], a["cyclesRefCov"]),
            "pixelsLostIsoToRef": int(((a["cyclesIsoCov"] >= 0.5) & (a["cyclesRefCov"] < 0.5)).sum()),
            "pixelsLostFracOfIso": float(((a["cyclesIsoCov"] >= 0.5) & (a["cyclesRefCov"] < 0.5)).sum() / max(1, int((a["cyclesIsoCov"] >= 0.5).sum()))),
            "cyclesTimingsSeconds": (a["cyclesIsoManifest"].get("timingsSeconds"), a["cyclesRefManifest"].get("timingsSeconds")),
            "cyclesSamples": (a["cyclesIsoManifest"].get("samples"), a["cyclesRefManifest"].get("samples")),
        }
        result["clinic"][slug] = clin
        print(slug, "clinic lostFrac", round(clin["pixelsLostFracOfIso"], 4), "nativeVsRef IoU", round(clin["nativeDepthVsCyclesRefCoverage"]["iou05"], 4))

    # ---------- Robert groove: every 5-row band y610:700 x650:735 ----------
    rs = SLUGS["robert"]; ra = arrays["robert"]
    Lb, _ = load_png_lum(rs["nativeBeauty"])
    Lh, _ = load_png_lum(need(rs["scalpHidden"], "robert-scalpHidden", ART))
    bands = []
    for y0 in range(610, 700, 5):
        y1 = y0 + 5
        sub_b = Lb[y0:y1, 650:735]; sub_h = Lh[y0:y1, 650:735]
        ch = ra["runtimeMask"][y0:y1, 650:735]; cd = ra["nativeDepthCov"][y0:y1, 650:735]
        bands.append({"rows": [y0, y1 - 1],
                      "beautyMedianY": float(np.median(sub_b)), "scalpHiddenMedianY": float(np.median(sub_h)),
                      "scalpRecoveryLevels": float(np.median(sub_h) - np.median(sub_b)),
                      "hairOnlyCoverageMean": float(ch.mean()), "sceneDepthCoverageMean": float(cd.mean()),
                      "hairOnlyFracBelow05": float((ch < 0.5).mean()), "sceneDepthFracBelow05": float((cd < 0.5).mean())})
    result["robertGrooveFiveRow"] = bands
    print("groove control/trough", bands[0], bands[10])

    # ---------- light audit: export effective vs naive + r31 collector ----------
    result["lightAudit"] = {}
    for slug, s in SLUGS.items():
        eman = json.load(open(need(s["exportDir"] / "export-manifest.json", f"{slug}-exportManifest", ART)))
        naive = eman["lights"]["naive"]; eff = eman["lights"]["effective"]
        def keyfn(l):
            wp = tuple(round(float(x), 6) for x in l.get("worldPosition", []))
            return (l.get("type"), l.get("name"), round(float(l.get("intensity", 0)), 9), wp)
        nk = {keyfn(l) for l in naive}; ek = {keyfn(l) for l in eff}
        r31p = STORE / f"r31/clinic-{slug}-resolved/lights.json"
        r31 = json.load(open(need(r31p, f"{slug}-r31lightsCollector", ART))) if r31p.exists() else {}
        result["lightAudit"][slug] = {
            "naiveCount": len(naive), "effectiveCount": len(eff),
            "onlyNaive": [str(k) for k in sorted(nk - ek)], "onlyEffective": [str(k) for k in sorted(ek - nk)],
            "effectiveTypes": [l.get("type") for l in eff],
            "r31CollectorCount": len(r31.get("lights", [])),
            "r31CollectorMissingFields": ["groundColor", "distance", "decay", "angle", "penumbra", "ancestorVisible", "layersTestCamera", "targetWorldPosition"],
            "hasSpot": any(l.get("type") == "SpotLight" for l in eff),
            "hemisphere": [l for l in eff if l.get("type") == "HemisphereLight"],
            "exportManifestSha256": ART[f"{slug}-exportManifest"]["sha256"]}

    # ---------- S4 scalp growth region (Robert primary) ----------
    spec = importlib.util.spec_from_file_location("a32_scalp", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-scalp-region.py")
    scalp_mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(scalp_mod)
    result["scalpGrowth"] = {}
    for slug, s in SLUGS.items():
        eman = json.load(open(s["exportDir"] / "export-manifest.json"))
        expd = s["exportDir"]
        diag, posed_cents, frag_names, cand_tris = scalp_mod.subject_candidate(expd, eman, slug, 0.65)
        sens = {}
        for d in (0.55, 0.65, 0.75):
            dd, _, _, _ = scalp_mod.subject_candidate(expd, eman, slug, d)
            sens[str(d)] = int(dd["nCandidateSkinOnly"])
        cand = np.arange(len(posed_cents))
        cam_rec = json.load(open(s["frozenCam"]))[s["view"]]
        # Projection metrics use only camera-facing candidate faces (far-side
        # faces projecting through the head would falsely extend the mask
        # below the near hairline). The 3D candidate count is unchanged.
        if len(cand_tris):
            _e1 = cand_tris[:, 1] - cand_tris[:, 0]; _e2 = cand_tris[:, 2] - cand_tris[:, 0]
            _n = np.cross(_e1, _e2); _nl = np.linalg.norm(_n, axis=1); _nl[_nl == 0] = 1.0
            _n = _n / _nl[:, None]
            _pos = np.array(cam_rec["position"], float); _tgt = np.array(cam_rec["centre"], float)
            _fwd = _tgt - _pos; _fwd = _fwd / np.linalg.norm(_fwd)
            facing = (_n @ _fwd) < 0
        else:
            facing = np.zeros(0, dtype=bool)
        diag["facingCandidateFaces"] = int(facing.sum())
        cand_px, cand_cz = project_points(posed_cents[facing] if len(facing) else posed_cents[:0], cam_rec)
        inframe = (cand_px[:, 0] >= 0) & (cand_px[:, 0] < 1280) & (cand_px[:, 1] >= 0) & (cand_px[:, 1] < 1000) & (cand_cz > 0)
        cand_px = cand_px[inframe]
        np.save(WORK / f"{slug}-scalpCandidatePx.npy", cand_px.astype(np.float32))
        # rasterise candidate triangles (filled) as the projected candidate region;
        # centroid points alone would understate area (sparse dilation).
        rast = np.zeros((1000, 1280), np.uint8)
        if len(cand_tris):
            tri_px, tri_cz = project_points(cand_tris.reshape(-1, 3), cam_rec)
            tri_px = tri_px.reshape(-1, 3, 2); tri_cz = tri_cz.reshape(-1, 3)
            for tri, czs, is_facing in zip(tri_px, tri_cz, facing):
                if np.any(czs <= 0) or not is_facing:
                    continue
                cv2.fillPoly(rast, [np.round(tri).astype(np.int32)], 1)
        cand_mask = rast > 0
        np.save(WORK / f"{slug}-scalpCandidateMask.npy", cand_mask.astype(np.float32))
        # canonical roots projected
        can = parse_canonical(s["canonBin"])
        roots_px, roots_cz = project_points(can["xyz"][:, 0, :], cam_rec)
        np.save(WORK / f"{slug}-rootsPx.npy", roots_px.astype(np.float32))
        rin = (roots_px[:, 0] >= 0) & (roots_px[:, 0] < 1280) & (roots_px[:, 1] >= 0) & (roots_px[:, 1] < 1000) & (roots_cz > 0)
        roots_in = roots_px[rin]
        xi = np.clip(np.round(roots_in[:, 0]).astype(int), 0, 1279); yi = np.clip(np.round(roots_in[:, 1]).astype(int), 0, 999)
        roots_inside = int(cand_mask[yi, xi].sum())
        covd = arrays[slug]["nativeDepthCov"]
        # ear-surround + nape subregions by candidate-mask geometry (documented):
        ys, xs = np.where(cand_mask)
        entry = {"skinFragments": frag_names, "diagnostics": diag, "sensitivityByDensity": sens,
                 "candidateFaces": int(len(cand)), "candidateProjectedPx": int(len(cand_px)),
                 "candidateMaskPx": int(cand_mask.sum()), "candidateRaster": "filled posed CAMERA-FACING candidate triangles (far-side faces excluded from projection metrics; 3D candidate unchanged)",
                 "rootsInFrame": int(rin.sum()), "rootsInsideCandidateMask": roots_inside,
                 "rootsInsideFrac": float(roots_inside / max(1, int(rin.sum()))),
                 "sceneDepthCoverageMeanOnCandidate": float(covd[cand_mask].mean()) if cand_mask.any() else None,
                 "candidatePxBelow05Frac": float((covd[cand_mask] < 0.5).mean()) if cand_mask.any() else None,
                 "candidateBboxPx": [int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())] if len(xs) else None}
        if slug == "robert":
            box = (slice(610, 700), slice(650, 735))
            cm = cand_mask[box]
            ch_roots = roots_in[(roots_in[:, 0] >= 650) & (roots_in[:, 0] < 735) & (roots_in[:, 1] >= 610) & (roots_in[:, 1] < 700)]
            entry["napeBand"] = {"candidatePx": int(cm.sum()), "candidateCoverageMeanDepth": float(covd[box][cm].mean()) if cm.any() else None,
                                 "rootsInBox": int(len(ch_roots)),
                                 "rootsInBoxInsideCandidate": int(cm[np.clip(np.round(ch_roots[:, 1] - 610).astype(int), 0, 89), np.clip(np.round(ch_roots[:, 0] - 650).astype(int), 0, 84)].sum()) if len(ch_roots) else 0}
            # ear surrounds: left/right outer fifths of the candidate bbox in the ear row band
            if len(xs):
                x0, x1, y0b, y1b = entry["candidateBboxPx"]
                mx = x0 + (x1 - x0) // 2
                for nm, xm in (("earLeftProxy", (0, mx)), ("earRightProxy", (mx, 1280))):
                    sub = np.zeros_like(cand_mask); sub[:, xm[0]:xm[1]] = cand_mask[:, xm[0]:xm[1]]
                    entry[nm] = {"candidatePx": int(sub.sum()),
                                 "coverageMeanDepth": float(covd[sub].mean()) if sub.any() else None,
                                 "fracBelow05": float((covd[sub] < 0.5).mean()) if sub.any() else None}
        result["scalpGrowth"][slug] = entry
        print(slug, "scalp candFaces", entry["candidateFaces"], "rootsInsideFrac", round(entry["rootsInsideFrac"], 4))

    result["artifacts"] = ART
    (E / "measure-a32.json").write_text(json.dumps(result, indent=1) + "\n")
    print("WROTE", E / "measure-a32.json", "stageAGatePass", gate_ok_all)
    if gate_only_fail and not gate_ok_all:
        print("STAGE A GATE FAIL — exiting nonzero")
        sys.exit(1)


if __name__ == "__main__":
    main()
