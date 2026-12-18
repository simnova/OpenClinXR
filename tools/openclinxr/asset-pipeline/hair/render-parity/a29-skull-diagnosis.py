#!/usr/bin/env python3
"""A29 S3 diagnosis: per-light skull/body visibility in the nurse hanging
band (profile_p, x 590:800, rows 600:839 in 30px bands), over the frozen
clinic guides. CPU geometry only (no rendering): for sampled strand points
projected into each band, compute per clinic light the analytic skull
ellipsoid visibility and the body-capsule visibility (numeric closest
approach, independent of the shader's segment-segment solver), medians per
band. Identifies which lights drive the A28 skull-exit luminance step.

Usage: a29-skull-diagnosis.py STORE_ROOT REPO_ROOT OUT.json
"""
import json, math, pathlib, struct, sys
import numpy as np

STORE = pathlib.Path(sys.argv[1]); ROOT = pathlib.Path(sys.argv[2]); OUT = pathlib.Path(sys.argv[3])
R27 = STORE / "r27"

def parse_cxrhair(p):
    buf = pathlib.Path(p).read_bytes()
    u32 = lambda o: struct.unpack_from("<I", buf, o)[0]
    f32 = lambda o: struct.unpack_from("<f", buf, o)[0]
    gc, pp, cc, lc = u32(8), u32(12), u32(16), u32(20)
    hdr = dict(guideCount=gc, pointsPerGuide=pp, childCount=cc, lodCount=lc,
               baseWidth=f32(24), tipWidth=f32(28), clump=f32(32), frizz=f32(36),
               boundsMin=[f32(40), f32(44), f32(48)], boundsMax=[f32(52), f32(56), f32(60)])
    off = 64
    guides = np.frombuffer(buf, dtype="<f4", count=gc * pp * 4, offset=off).reshape(gc, pp, 4).copy()
    off += gc * pp * 16
    children = []
    for _ in range(cc):
        g0, g1, g2, wp = struct.unpack_from("<HHHH", buf, off)
        w0, w1, seed, ls = struct.unpack_from("<ffIf", buf, off + 8)
        children.append((g0, g1, g2, wp, w0, w1, seed, ls)); off += 24
    lods = []
    for _ in range(lc):
        src, st, seg = struct.unpack_from("<III", buf, off)
        ws = f32(off + 12); lods.append((src, st, seg, ws)); off += 24
    skull = None
    if off < len(buf):
        assert buf[off:off+4] == b"SKUL", buf[off:off+4]
        vals = struct.unpack_from("<22f", buf, off + 4)
        skull = dict(centre=list(vals[0:3]), radii=list(vals[3:6]), hairline=list(vals[6:22]),
                     tint=struct.unpack_from("<f", buf, off + 92)[0])
    return hdr, guides, children, lods, skull

def pcg(v):
    v = (v * 747796405 + 2891336453) & 0xFFFFFFFF
    word = ((((v >> ((v >> 28) + 4)) ^ v) & 0xFFFFFFFF) * 277803737) & 0xFFFFFFFF
    return ((word >> 22) ^ word) & 0xFFFFFFFF

def rand01(seed, k):
    return pcg((seed ^ ((k * 0x9E3779B9) & 0xFFFFFFFF)) & 0xFFFFFFFF) / 4294967296.0

def guide_at(data_guides, pp, g, s):
    x = min(max(s, 0.0), 1.0) * (pp - 1)
    i = min(int(math.floor(x)), pp - 2); f = x - i
    a = data_guides[g, i, :3]; b = data_guides[g, i + 1, :3]
    return a * (1 - f) + b * f

def child_point(hdr, guides, ch, t, frozen):
    g0, g1, g2, wp, w0, w1, seed, ls = ch
    pp = hdr["pointsPerGuide"]
    s = t * ls
    gp = [guide_at(frozen, pp, g, s) for g in (g0, g1, g2)]
    w2 = 1.0 - w0 - w1
    p = w0 * gp[0] + w1 * gp[1] + w2 * gp[2]
    p = p + (gp[0] - p) * (hdr["clump"] * t)
    if hdr["frizz"] > 0:
        freq = 2 + 3 * rand01(seed, 8)
        sa = math.sin(2 * math.pi * (freq * t + rand01(seed, 0)))
        cb = math.cos(2 * math.pi * (freq * t + rand01(seed, 1)))
        amp = hdr["frizz"] * t
        av = np.array([rand01(seed, 2 + a) * 2 - 1 for a in range(3)])
        bv = np.array([rand01(seed, 5 + a) * 2 - 1 for a in range(3)])
        p = p + amp * (sa * av + cb * bv)
    return p

def project_body(p, packed, enabled):
    if not enabled:
        return p
    out = np.array(p, dtype=float)
    for _ in range(2):
        for i in range(min(6, len(packed) // 7)):
            a = np.array(packed[i*7:i*7+3]); b = np.array(packed[i*7+3:i*7+6]); r = packed[i*7+6]
            ab = b - a; ab2 = float(ab @ ab)
            u = min(max(float((out - a) @ ab) / ab2, 0.0), 1.0) if ab2 > 1e-12 else 0.0
            q = a + ab * u; d = out - q; dl = float(np.linalg.norm(d))
            if dl < r:
                if dl < 1e-8:
                    d = np.array([0.0, -ab[2], ab[1]]) if abs(ab[0]) < abs(ab[1]) else np.array([-ab[2], 0.0, ab[0]])
                    dl = max(float(np.linalg.norm(d)), 1.0)
                out = q + d * (r / dl)
    return out

def quat_to_R(q):
    x, y, z, w = q
    return np.array([
        [1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
        [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)],
        [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])

def smooth01(x):
    t = min(max(x, 0.0), 1.0); return t * t * (3 - 2 * t)

def skull_vis(p_groom, dir_groom, skull):
    c = np.array(skull["centre"]); r = np.array(skull["radii"])
    q = (p_groom - c) / r; d = dir_groom / r
    a = float(d @ d); b = float(q @ d)
    if a <= 1e-12 or b >= 0: return 1.0
    closest = q + d * (-b / a)
    closest_len = float(np.linalg.norm(closest))
    clearance = (closest_len - 1.0) * float(np.min(r))
    return smooth01((clearance + 0.0035) / (2 * 0.0035))

def capsule_vis(p, direction, packed, max_dist=3.0):
    vis = 1.0
    ss = np.linspace(0, 1, 65)
    for i in range(min(6, len(packed) // 7)):
        a = np.array(packed[i*7:i*7+3], dtype=float); b = np.array(packed[i*7+3:i*7+6], dtype=float); r = packed[i*7+6]
        best = None
        for s in ss:
            sp = a + (b - a) * s
            t = min(max(float((sp - p) @ direction), 0.0), max_dist)
            rp = p + direction * t
            dist = float(np.linalg.norm(rp - sp))
            if best is None or dist < best[0]: best = (dist, t)
        dist, t = best
        if t <= 0.004: continue
        vis = min(vis, smooth01((dist - r + 0.0035) / (2 * 0.0035)))
    return vis

hdr, guides_rest, children, lods, skull = parse_cxrhair(STORE / "r20/new-N/hair.cxrhair")
clinic = json.loads((R27 / "clinic-nurse-advanced/guides-clinic.json").read_text())
cap = clinic["capsulesInfo"]; packed = cap["packed"]; groom_m = np.array(cap["groomMatrixWorld"]).reshape(4, 4, order="F")
frozen_bin = (R27 / "clinic-nurse-advanced/guides-clinic.bin").read_bytes()
pp = hdr["pointsPerGuide"]
frozen = np.frombuffer(frozen_bin, dtype="<f4").reshape(-1, pp, 4)
cam = json.loads((STORE / "r20/clinic-camera-nurse.json").read_text())["profile_p"]
cam_pos = np.array(cam["position"]); cam_R = quat_to_R(cam["quaternion"])
groom_R = groom_m[:3, :3]; groom_R_inv = np.linalg.inv(groom_R)
lights_doc = json.loads((STORE / "r28/clinic-nurse-resolved/lights.json").read_text())
lights = []
for L in lights_doc["lights"]:
    if L["type"] == "HemisphereLight": continue
    lights.append(L)

W0, H0, FOV = 1280, 1000, cam["fov"]
focal = (H0 / 2) / math.tan(math.radians(FOV) / 2)
bands = [(600 + 30 * k, 630 + 30 * k) for k in range(8)]
samples = {b: [] for b in range(len(bands))}
proj_enabled = cap["bodyProjection"] == 1
for c in range(0, hdr["childCount"], 53):
    ch = children[c]
    for t in (0.2, 0.4, 0.6, 0.8, 1.0):
        p_g = child_point(hdr, guides_rest, ch, t, frozen)
        p_g = project_body(p_g, packed, proj_enabled)
        p_w = groom_m[:3, :3] @ p_g + groom_m[:3, 3]
        v = cam_R.T @ (p_w - cam_pos)
        if v[2] >= -0.02: continue
        px = W0 / 2 + focal * v[0] / (-v[2]) * (W0 / H0) / (W0 / H0)  # aspect handled below
        # three: NDC x = (proj[0][0] * vx)/(-vz), proj[0][0] = 1/(tan(fov/2)*aspect)
        aspect = W0 / H0
        px = W0 / 2 + (W0 / 2) * (v[0] / (-v[2])) / (math.tan(math.radians(FOV) / 2) * aspect)
        py = H0 / 2 - (H0 / 2) * (v[1] / (-v[2])) / math.tan(math.radians(FOV) / 2)
        if not (590 <= px < 800): continue
        for bi, (y0, y1) in enumerate(bands):
            if y0 <= py < y1:
                samples[bi].append((p_g, p_w, px, py)); break

def light_dir_world(L, p_w):
    if L["type"] == "DirectionalLight":
        d = np.array(L["worldPosition"]) - np.array(L["targetPosition"])
    else:
        d = np.array(L["worldPosition"]) - p_w
    n = float(np.linalg.norm(d))
    return d / n if n > 0 else d

out = {"bands": [], "lights": [{"name": L.get("name") or L["type"], "type": L["type"], "intensity": L["intensity"]} for L in lights],
       "skull": skull, "bodyProjection": cap["bodyProjection"]}
for bi, (y0, y1) in enumerate(bands):
    pts = samples[bi]
    row = {"rows": [y0, y1], "nPoints": len(pts), "perLight": []}
    for L in lights:
        sv, cv, bv = [], [], []
        for p_g, p_w, px_, py_ in pts:
            dw = light_dir_world(L, p_w)
            dg = groom_R_inv @ dw; dg = dg / np.linalg.norm(dg)
            maxd = float(np.linalg.norm(np.array(L["worldPosition"]) - p_w)) if L["type"] == "PointLight" else 3.0
            s = skull_vis(p_g, dg, skull); c = capsule_vis(p_g, dg, packed, maxd)
            sv.append(s); cv.append(c); bv.append(s * c)
        med = lambda a: float(np.median(a)) if a else None
        mean = lambda a: float(np.mean(a)) if a else None
        frac1 = lambda a: float(np.mean(np.array(a) > 0.5)) if a else None
        row["perLight"].append({"skullVisMedian": med(sv), "skullVisMean": mean(sv), "skullVisFracOpen": frac1(sv),
                                "bodyVisMedian": med(cv), "bodyVisMean": mean(cv),
                                "combinedMedian": med(bv), "combinedMean": mean(bv)})
    # Validation: CPU skull visibility along the view ray vs the A28 shader
    # skullmap capture (debug 6) sampled at the same projected points.
    try:
        import cv2
        sm = cv2.imread(str(STORE / "r28/clinic-nurse-resolved/d0.75-profile_p-strand-skullmap.png"), cv2.IMREAD_GRAYSCALE)
        cpu_v, pix_v = [], []
        for p_g, p_w, px_, py_ in pts:
            dv_w = cam_pos - p_w; dv_w = dv_w / np.linalg.norm(dv_w)
            dv_g = groom_R_inv @ dv_w; dv_g = dv_g / np.linalg.norm(dv_g)
            cpu_v.append(skull_vis(p_g, dv_g, skull))
            pix_v.append(float(sm[int(round(py_)), int(round(px_))]) / 255.0)
        if cpu_v:
            row["skullmapValidation"] = {"n": len(cpu_v), "cpuMedian": float(np.median(cpu_v)),
                                         "pixelMedian": float(np.median(pix_v)),
                                         "medianAbsDiff": float(np.median(np.abs(np.array(cpu_v) - np.array(pix_v))))}
    except Exception as e:
        row["skullmapValidation"] = {"error": str(e)}
    out["bands"].append(row)
    print(f"rows {y0}-{y1} n={len(pts)} " + " ".join(
        f"L{i}:skull{row['perLight'][i]['skullVisMedian'] if row['perLight'][i]['skullVisMedian'] is None else round(row['perLight'][i]['skullVisMedian'],2)}/body{row['perLight'][i]['bodyVisMedian'] if row['perLight'][i]['bodyVisMedian'] is None else round(row['perLight'][i]['bodyVisMedian'],2)}"
        for i in range(len(lights))))
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(out, indent=1) + "\n")
print("WROTE", OUT)
