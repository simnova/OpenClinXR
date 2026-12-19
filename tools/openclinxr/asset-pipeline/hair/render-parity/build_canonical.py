#!/usr/bin/env python3
"""A22 S1: freeze one canonical child-centreline binary for three.js + Cycles.

Port of the shipped strand vertex reconstruction (strand-hair.ts
hairStrandPoint + hairlineDensity length override + hairProjectBody), sampled
at the LOD0 segment nodes (t = k/segments), from the SETTLED guide texture
exported by the parity capture (200 x 50 ms deterministic settle).

Canonical binary layout (little-endian, metres):
  header 128 bytes: magic "CXRC", u32 version=1, u32 childCount,
    u32 pointsPerChild, u32 segments, u32 flags (bit0 = body projection
    applied), f32 baseWidth, f32 tipWidth, f32 lod0WidthScale, f32 clump,
    f32 frizz, reserved zero to 128.
  records: childCount * pointsPerChild rows of 5 x f32:
    x, y, z  (three-space WORLD coordinates: groom point transformed by the
              strand object's browser matrixWorld, bind pose)
    radius   (physical fibre radius: 0.5 * baseWidth * lod0.widthScale *
              childWidthScale * mix(1, tipWidth, t))
    bodyOcc  (shipped hairBodyOcclusion factor ported in groom space:
              capsule surface distance + skull-relative hanging term)

Coordinate conversion for Blender: (x, y, z)_three -> (x, -z, y)_blender.

Usage:
  build_canonical.py --cxrhair F --guides-bin SETTLED_F32 \
    --export-json guides-info.json --attachment strand-hair.json \
    --glb BODY.glb --cameras cameras.json --out PREFIX [--light-dir x,y,z]
"""
import argparse, hashlib, json, math, struct, sys
from pathlib import Path
import numpy as np


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def sha1_bytes(b):
    return hashlib.sha1(b).hexdigest()


def parse_cxrhair(path):
    b = open(path, "rb").read()
    assert b[:4] == b"CXRH", "bad magic"
    ver, gc, ppc, cc, lc = struct.unpack_from("<IIIII", b, 4)
    bw, tw, clump, frizz = struct.unpack_from("<ffff", b, 24)
    off = 64
    guides = np.frombuffer(b, dtype="<f4", count=gc * ppc * 4, offset=off).reshape(gc, ppc, 4).copy()
    off += gc * ppc * 4 * 4
    ch = np.frombuffer(b, dtype=np.uint8, count=cc * 24, offset=off).reshape(cc, 24)
    g0 = np.frombuffer(ch[:, 0:2].tobytes(), dtype="<u2").copy()
    g1 = np.frombuffer(ch[:, 2:4].tobytes(), dtype="<u2").copy()
    g2 = np.frombuffer(ch[:, 4:6].tobytes(), dtype="<u2").copy()
    pad = np.frombuffer(ch[:, 6:8].tobytes(), dtype="<u2")
    w0 = np.frombuffer(ch[:, 8:12].tobytes(), dtype="<f4").astype(np.float64)
    w1 = np.frombuffer(ch[:, 12:16].tobytes(), dtype="<f4").astype(np.float64)
    seed = np.frombuffer(ch[:, 16:20].tobytes(), dtype="<u4").copy()
    ls = np.frombuffer(ch[:, 20:24].tobytes(), dtype="<f4").astype(np.float64)
    wscale = np.where(pad == 0, 1.0, pad.astype(np.float64) / 32768.0)
    off += cc * 24
    lods = []
    for l in range(lc):
        src, st, seg = struct.unpack_from("<III", b, off + l * 24)
        ws, md, dyn = struct.unpack_from("<fff", b, off + l * 24 + 12)
        lods.append({"source": src, "strands": st, "segments": seg, "widthScale": ws,
                     "maxDistance": md, "dynamics": dyn})
    off += lc * 24
    skull = None
    if off < len(b) and b[off:off + 4] == b"SKUL":
        f = lambda i: struct.unpack_from("<f", b, off + 4 + i * 4)[0]
        skull = {"centre": [f(0), f(1), f(2)], "radii": [f(3), f(4), f(5)],
                 "hairline": [f(6 + i) for i in range(16)],
                 "tint": struct.unpack_from("<f", b, off + 92)[0]}
    return {"guideCount": gc, "pointsPerGuide": ppc, "childCount": cc, "baseWidth": bw,
            "tipWidth": tw, "clump": float(clump), "frizz": float(frizz), "guides": guides,
            "g0": g0, "g1": g1, "g2": g2, "w0": w0, "w1": w1, "seed": seed,
            "lengthScale": ls, "widthScale": wscale, "lods": lods, "skull": skull,
            "sha256": hashlib.sha256(b).hexdigest(), "bytes": len(b)}


def pcg_hash(v):
    v = (v * np.uint32(747796405) + np.uint32(2891336453)).astype(np.uint32)
    word = (((v >> ((v >> np.uint32(28)) + np.uint32(4)).astype(np.uint32)) ^ v)
            * np.uint32(277803737)).astype(np.uint32)
    return ((word >> np.uint32(22)) ^ word).astype(np.uint32)


def rand01(seed, k):
    return pcg_hash((seed ^ (np.uint32(k) * np.uint32(0x9E3779B9))).astype(np.uint32)).astype(np.float64) / 4294967296.0


def hairline_density(d, idx):
    if not d["skull"]:
        return np.ones(len(idx))
    sk = d["skull"]; c = np.array(sk["centre"]); r = np.array(sk["radii"]); hl = np.array(sk["hairline"])
    g = d["guides"]
    roots = (d["w0"][idx, None] * g[d["g0"][idx], 0, :3] + d["w1"][idx, None] * g[d["g1"][idx], 0, :3]
             + (1 - d["w0"][idx] - d["w1"][idx])[:, None] * g[d["g2"][idx], 0, :3])
    unit = (roots - c) / r
    x, y, z = unit[:, 0], unit[:, 1], unit[:, 2]
    binv = (np.arctan2(x, z) + np.pi) / (2 * np.pi) * 16 - 0.5
    low = np.floor(binv).astype(int)
    line = hl[(low + 16) % 16] * (1 - binv + low) + hl[(low + 17) % 16] * (binv - low)
    # A23: np.hypot(x, y, z) is WRONG here — numpy's third positional arg is
    # the output buffer, so it computed a 2-D norm and overwrote z (which the
    # z<=0 front/back test below then read corrupted). Use the true 3-D norm,
    # preserving z, with the production `|| 1` zero guard
    # (strand-hair.ts hairlineDensity).
    norm = np.sqrt(x * x + y * y + z * z)
    norm = np.where(norm == 0.0, 1.0, norm)
    above = (y / norm - line - 0.02) / 0.16
    out = np.clip(above, 0.1, 1.0)
    return np.where(z <= 0, 1.0, out)


def validate_export_protocol(export, guides_sha1, expect_capsules=-1, expect_projection=-1, require_browser=False):
    """A27: fail closed on the A26 defect classes (flat capsules sidecar,
    sha mismatch, missing browser matrix). Returns capsulesInfo."""
    ci = (export or {}).get("capsulesInfo") or {}
    packed = ci.get("packed") or []
    assert ci, "export has no nested capsulesInfo — pass guides-clinic.json (nested), not capsules-clinic.json"
    assert len(packed) == 7 * int(ci.get("count") or 0), \
        f"capsulesInfo.packed length {len(packed)} != 7*count {ci.get('count')}"
    if "sha1" in export:
        assert guides_sha1 == export["sha1"], f"guides sha1 {guides_sha1} != export sha1 {export['sha1']} — refusing mismatched freeze"
    if expect_capsules >= 0:
        assert int(ci.get("count") or 0) == expect_capsules, \
            f"capsulesInfo.count {ci.get('count')} != expected {expect_capsules}"
    if expect_projection >= 0:
        assert int(float(ci.get("bodyProjection") or 0)) == expect_projection, \
            f"bodyProjection {ci.get('bodyProjection')} != expected {expect_projection}"
    if require_browser:
        assert ci.get("groomMatrixWorld"), "no browser groomMatrixWorld in capsulesInfo — refusing computed fallback"
    return ci


def glb_head_world_three(glb_path):
    raw = open(glb_path, "rb").read()
    ln = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20 + ln])
    def node_mat(n):
        if "matrix" in n:
            return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
        T = np.eye(4); T[:3, 3] = n.get("translation", [0, 0, 0])
        x, y, z, w = n.get("rotation", [0, 0, 0, 1])
        R = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                      [2 * (x * y + z * w), 1 - 2 * (x * x + y * y), 2 * (y * z - x * w)],
                      [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
        S = np.diag(n.get("scale", [1, 1, 1]) + [1.0])
        M = np.eye(4); M[:3, :3] = R
        return T @ M @ S
    parent = {}
    for i, n in enumerate(doc["nodes"]):
        for c in n.get("children", []):
            parent[c] = i
    heads = [i for i, n in enumerate(doc["nodes"]) if n.get("name") == "head"]
    assert heads, "no head joint"
    chain = []; cur = heads[0]
    while cur is not None:
        chain.append(cur); cur = parent.get(cur)
    M = np.eye(4)
    for idx in reversed(chain):
        M = M @ node_mat(doc["nodes"][idx])
    return M


def project_px(points_three, cam, res):
    pos = np.array(cam["position"], dtype=np.float64); tgt = np.array(cam["target"], dtype=np.float64)
    up = np.array(cam.get("up", [0, 1, 0]), dtype=np.float64)
    fwd = tgt - pos; fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, up); right /= np.linalg.norm(right)
    true_up = np.cross(right, fwd)
    vfov = math.radians(cam["vfovDeg"])
    focal_y = (res[1] / 2) / math.tan(vfov / 2)
    d = points_three - pos
    cz = d @ fwd; cx = d @ right; cy = d @ true_up
    fx = focal_y  # square pixels: focal_x == focal_y for vfov-derived focal length
    u = res[0] / 2 + fx * cx / np.maximum(cz, 1e-9)
    v = res[1] / 2 - focal_y * cy / np.maximum(cz, 1e-9)
    return np.stack([u, v], axis=1)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--cxrhair", required=True)
    ap.add_argument("--guides-bin", default="", help="settled guide f32 (guideCount*ppc*4); empty = file rest")
    ap.add_argument("--export-json", default="", help="browser guides-info json (capsules + groom matrixWorld)")
    ap.add_argument("--attachment", default="", help="strand-hair.json (candidate's, for cross-check matrix)")
    ap.add_argument("--glb", default="")
    ap.add_argument("--glb-key", default="")
    ap.add_argument("--cameras", default="")
    ap.add_argument("--out", required=True, help="output prefix (writes PREFIX.bin + PREFIX.json)")
    ap.add_argument("--require-browser-matrix", action="store_true",
                    help="A27 protocol: fail unless export capsulesInfo carries groomMatrixWorld (no computed-glb fallback) and the guides sha1 matches")
    ap.add_argument("--expect-capsules", type=int, default=-1,
                    help="A27 protocol: required capsulesInfo.count (e.g. 6 for nurse clinic)")
    ap.add_argument("--expect-projection", type=int, default=-1,
                    help="A27 protocol: required bodyProjection flag 0/1")
    args = ap.parse_args()

    d = parse_cxrhair(args.cxrhair)
    lod0 = d["lods"][0]
    assert lod0["source"] == 0, f"LOD0 source must be children (0), got {lod0['source']}"
    nstr = lod0["strands"]; segs = lod0["segments"]; npts = segs + 1
    P = d["pointsPerGuide"]
    if args.guides_bin:
        raw = np.fromfile(args.guides_bin, dtype="<f4")
        assert raw.size == d["guideCount"] * P * 4, f"guides bin {raw.size} != {d['guideCount']*P*4}"
        guides4 = raw.reshape(d["guideCount"], P, 4).astype(np.float64)
        guides = guides4[:, :, :3]
        guides_sha1 = sha1_bytes(open(args.guides_bin, "rb").read())
        guide_source = args.guides_bin
    else:
        guides4 = d["guides"].astype(np.float64)
        guides = guides4[:, :, :3]
        guides_sha1 = sha1_bytes(guides.astype("<f4").tobytes())
        guide_source = "cxrhair-file-rest"

    export = {}
    if args.export_json:
        export = json.load(open(args.export_json))
        # browser export is nested under capsulesInfo for matrix/capsules
        ci = export.get("capsulesInfo") or {}
        if "sha1" in export and guides_sha1 != export["sha1"]:
            print(f"WARN guides-bin sha1 {guides_sha1} != browser export sha1 {export['sha1']}", file=sys.stderr)
        if ci.get("guideTexHeight") not in (None, d["guideCount"]):
            print(f"WARN guideTexHeight {ci.get('guideTexHeight')} != guideCount {d['guideCount']}", file=sys.stderr)
    capsules_info = export.get("capsulesInfo") or {}
    packed = capsules_info.get("packed") or []
    body_projection = float(capsules_info.get("bodyProjection") or 0)
    # A27 protocol validation (fail closed): the browser export must be the
    # nested capsulesInfo record (guides-clinic.json), not the flat
    # capsules-clinic.json sidecar (which carries no capsulesInfo and would
    # silently disable body projection — the A26 canonical defect).
    if args.require_browser_matrix or args.expect_capsules >= 0 or args.expect_projection >= 0:
        validate_export_protocol(export, guides_sha1, args.expect_capsules,
                                 args.expect_projection, args.require_browser_matrix)
    use_capsules = body_projection >= 0.5 and len(packed) >= 7
    capsule_list = []
    if use_capsules:
        cap = np.array(packed, dtype=np.float64)
        capsule_list = [cap[i * 7:(i + 1) * 7] for i in range(len(cap) // 7)]

    idx = np.arange(nstr)
    dens = hairline_density(d, idx)
    keep_len = np.where(d["seed"][:nstr].astype(np.float64) / 4294967296.0 < dens,
                        d["lengthScale"][:nstr], 0.06)
    ts = np.linspace(0, 1, npts)

    def guide_at(gidx, s):
        # Shader hairGuideAt semantics (strand-hair.ts): fi=floor(x) BEFORE
        # clamping i0 to P-2, and f=x-fi. At the s=1 endpoint x=P-1, so
        # fi=P-1, i0=P-2, f=0 and the sample is the SECOND-LAST guide point —
        # the production renderer's actual endpoint. (The A22 port used
        # f=x-i0, returning the last point at s=1; that disagrees with the
        # runtime centreline by one guide segment at full-length tips.)
        x = np.clip(s, 0, 1) * (P - 1)
        fi = np.floor(x)
        i0 = np.minimum(fi.astype(int), P - 2); f = x - fi
        a = guides[gidx, i0]; b = guides[gidx, np.minimum(i0 + 1, P - 1)]
        return a * (1 - f)[:, None] + b * f[:, None]

    def guide_free_at(gidx, s):
        # Shader hairGuideAt4 .w channel: same endpoint semantics as guide_at above.
        x = np.clip(s, 0, 1) * (P - 1)
        fi = np.floor(x)
        i0 = np.minimum(fi.astype(int), P - 2); f = x - fi
        a = guides4[gidx, i0, 3]; b = guides4[gidx, np.minimum(i0 + 1, P - 1), 3]
        return a * (1 - f) + b * f

    seed = d["seed"][:nstr].astype(np.uint32)
    w0 = d["w0"][:nstr]; w1 = d["w1"][:nstr]; w2 = 1 - w0 - w1
    if d["frizz"] > 0:
        freq = 2 + 3 * rand01(seed, 8)
        av = np.stack([rand01(seed, 2 + a) * 2 - 1 for a in range(3)], axis=1)
        bv = np.stack([rand01(seed, 5 + a) * 2 - 1 for a in range(3)], axis=1)
        ph0 = rand01(seed, 0); ph1 = rand01(seed, 1)

    pts = np.empty((nstr, npts, 3)); rad = np.empty((nstr, npts)); free_pts = np.empty((nstr, npts))
    for j, t in enumerate(ts):
        s = t * keep_len
        p0 = guide_at(d["g0"][:nstr], s); p1 = guide_at(d["g1"][:nstr], s); p2 = guide_at(d["g2"][:nstr], s)
        free_pts[:, j] = (w0 * guide_free_at(d["g0"][:nstr], s) + w1 * guide_free_at(d["g1"][:nstr], s)
                          + w2 * guide_free_at(d["g2"][:nstr], s))
        p = w0[:, None] * p0 + w1[:, None] * p1 + w2[:, None] * p2
        p = p + (p0 - p) * (d["clump"] * t)
        if d["frizz"] > 0:
            sa = np.sin(2 * np.pi * (freq * t + ph0)); cb = np.cos(2 * np.pi * (freq * t + ph1))
            p = p + (d["frizz"] * t) * (sa[:, None] * av + cb[:, None] * bv)
        pts[:, j, :] = p
        rad[:, j] = 0.5 * d["baseWidth"] * lod0["widthScale"] * d["widthScale"][:nstr] * ((1 - t) + t * d["tipWidth"])

    groom_pts = pts.copy()
    # body projection (shader hairProjectBody, 2 passes) in groom space
    proj_max_disp = 0.0
    if use_capsules:
        flat = pts.reshape(-1, 3).copy()
        orig = flat.copy()
        for _pass in range(2):
            for cap in capsule_list:
                a = cap[0:3]; b = cap[3:6]; r = cap[6]
                ab = b - a; ab2 = float(ab @ ab)
                u = np.clip(((flat - a) @ ab) / ab2, 0, 1) if ab2 > 1e-12 else np.zeros(len(flat))
                q = a + np.outer(u, ab)
                dv = flat - q; dl = np.linalg.norm(dv, axis=1)
                inside = dl < r
                if inside.any():
                    # Shader fallback (hairProjectBody): a centreline point
                    # essentially ON the capsule axis (dl<1e-8) is pushed out
                    # along a fixed axis-perpendicular direction, not along dv.
                    tiny = inside & (dl < 1e-8)
                    if tiny.any():
                        if abs(ab[0]) < abs(ab[1]):
                            perp = np.array([0.0, -ab[2], ab[1]])
                        else:
                            perp = np.array([-ab[2], 0.0, ab[0]])
                        pl = max(float(np.linalg.norm(perp)), 1.0)
                        dv[tiny] = perp  # dl:=max(|perp|,1) below, as in the shader
                        dl = dl.copy(); dl[tiny] = pl
                    safe = np.where(dl < 1e-8, 1.0, dl)
                    flat[inside] = q[inside] + dv[inside] * (r / safe[inside])[:, None]
        # H7 weighted projection: pinned points (free 0) do not move.
        _tw = np.clip(free_pts.reshape(-1) / 0.15, 0, 1); _tw = _tw * _tw * (3 - 2 * _tw)
        flat = orig + (flat - orig) * _tw[:, None]
        proj_max_disp = float(np.linalg.norm(flat - orig, axis=1).max()) if len(flat) else 0.0
        pts = flat.reshape(pts.shape)

    # bodyOcc port (shipped hairBodyOcclusion) in groom space, from post-projection points
    body_occ = np.ones((nstr, npts))
    if capsule_list and d["skull"]:
        sk_r = np.array(d["skull"]["radii"]); sk_c = np.array(d["skull"]["centre"])
        flat = pts.reshape(-1, 3)
        nearest = np.full(len(flat), 1e9)
        for cap in capsule_list:
            a = cap[0:3]; b = cap[3:6]; r = cap[6]
            ab = b - a; ab2 = float(ab @ ab)
            u = np.clip(((flat - a) @ ab) / ab2, 0, 1) if ab2 > 1e-12 else np.zeros(len(flat))
            q = a + np.outer(u, ab)
            nearest = np.minimum(nearest, np.linalg.norm(flat - q, axis=1) - r)
        body = 0.5 + 0.5 * np.clip(nearest / 0.04, 0, 1)
        # smoothstep(0, 0.04, nearest) port
        tt = np.clip(nearest / 0.04, 0, 1); ss = tt * tt * (3 - 2 * tt)
        body = 0.5 + 0.5 * ss
        qnorm = (flat - sk_c) / sk_r
        hanging = 1.0 - np.clip((qnorm[:, 1] + 1.4) / 1.7, 0, 1)
        hanging = hanging * hanging * (3 - 2 * hanging) if False else 1.0 - (lambda t: t * t * (3 - 2 * t))(np.clip((qnorm[:, 1] + 1.4) / 1.7, 0, 1))
        body_occ = (1.0 * (1 - hanging) + body * hanging).reshape(nstr, npts)
    # groom -> world (three): browser strand matrixWorld (column-major elements)
    groom_matrix = capsules_info.get("groomMatrixWorld")
    matrix_source = "browser-strand-matrixWorld"
    if not groom_matrix:
        assert not args.require_browser_matrix, "require-browser-matrix: no groomMatrixWorld — refusing computed-glb fallback"
        # fallback: attachment headLocalToBone (row-major) conjugated with GLB head world
        assert args.attachment and args.glb and args.glb_key, "need --export-json matrix or attachment+glb"
        att = json.load(open(args.attachment))[args.glb_key]
        M_g2b = np.array(att["headLocalToBone"], dtype=np.float64).reshape(4, 4)  # row-major per file.ts transpose semantics
        M_joint = glb_head_world_three(args.glb)
        M = M_joint @ M_g2b
        groom_matrix = M.T.ravel().tolist()  # column-major elements
        matrix_source = "computed-glb+attachment"
    M_cm = np.array(groom_matrix, dtype=np.float64).reshape(4, 4, order="F")
    flat = pts.reshape(-1, 3)
    world = flat @ M_cm[:3, :3].T + M_cm[:3, 3]
    world = world.reshape(pts.shape)

    # cross-check matrix vs computed GLB+attachment when both available
    matrix_crosscheck = None
    if args.attachment and args.glb and args.glb_key and groom_matrix:
        att = json.load(open(args.attachment))[args.glb_key]
        # three: groomToBone = Matrix4().fromArray(rowMajor).transpose() => row-major matrix as stored
        M_g2b = np.array(att["headLocalToBone"], dtype=np.float64).reshape(4, 4)
        M_joint = glb_head_world_three(args.glb)
        M_alt = M_joint @ M_g2b
        alt = flat @ M_alt[:3, :3].T + M_alt[:3, 3]
        diff = np.linalg.norm(alt - world.reshape(-1, 3), axis=1)
        matrix_crosscheck = {"maxDiffM": float(diff.max()), "meanDiffM": float(diff.mean()),
                             "sampleCount": int(len(diff))}

    # landmarks: deterministic spread of children, roots+tips, reproject browser vs alt matrices
    landmarks = []
    if args.cameras and matrix_crosscheck is not None:
        cams = json.load(open(args.cameras))["cameras"]
        picks = sorted(set(int(i) for i in np.linspace(0, nstr - 1, 8)))
        alt_world = (flat @ M_alt[:3, :3].T + M_alt[:3, 3]).reshape(pts.shape)
        worst = 0.0
        for ci in picks:
            for pi in (0, npts - 1):
                pw = world[ci, pi][None, :]; pa = alt_world[ci, pi][None, :]
                for cname, cam in cams.items():
                    res = cam.get("resolution", [1280, 1000])
                    ew = project_px(pw, cam, res)[0]; ea = project_px(pa, cam, res)[0]
                    err = float(np.linalg.norm(ew - ea)); worst = max(worst, err)
                    landmarks.append({"child": int(ci), "point": int(pi), "camera": cname,
                                      "pxBrowser": [float(ew[0]), float(ew[1])],
                                      "pxAlt": [float(ea[0]), float(ea[1])], "errPx": err})
        matrix_crosscheck["landmarkWorstPx"] = worst

    assert np.isfinite(world).all() and np.isfinite(rad).all() and (rad > 0).all(), "non-finite / bad radii"
    out_bin = Path(args.out + ".bin"); out_json = Path(args.out + ".json")
    header = bytearray(128)
    struct.pack_into("<4sIIIII", header, 0, b"CXRC", 1, nstr, npts, segs, 1 if use_capsules else 0)
    struct.pack_into("<fffff", header, 24, d["baseWidth"], d["tipWidth"], lod0["widthScale"], d["clump"], d["frizz"])
    rec = np.empty((nstr, npts, 5), dtype="<f4")
    rec[:, :, 0:3] = world.astype("<f4"); rec[:, :, 3] = rad.astype("<f4"); rec[:, :, 4] = body_occ.astype("<f4")
    with open(out_bin, "wb") as f:
        f.write(bytes(header)); f.write(rec.tobytes())
    manifest = {
        "format": "CXRC v1 header128 + (xyz world-three f32, radius f32, bodyOcc f32) per point, child-major",
        "units": "metres", "coordinateConversionBlender": "(x,-z,y)",
        "childCount": nstr, "pointsPerChild": npts, "segments": segs,
        "lod0": lod0, "baseWidth": d["baseWidth"], "tipWidth": d["tipWidth"],
        "clump": d["clump"], "frizz": d["frizz"],
        "cxrhair": args.cxrhair, "cxrhairSha256": d["sha256"], "cxrhairBytes": d["bytes"],
        "guidesSource": guide_source, "guidesSha1": guides_sha1,
        "guideCount": d["guideCount"], "pointsPerGuide": P,
        "bodyProjectionApplied": bool(use_capsules), "bodyProjectionMaxDispM": proj_max_disp,
        "capsuleCount": len(capsule_list), "capsulesPacked": packed,
        "groomMatrixWorldColumnMajor": groom_matrix, "matrixSource": matrix_source,
        "matrixCrosscheck": matrix_crosscheck,
        "landmarks": landmarks,
        "radiusMinM": float(rad.min()), "radiusMaxM": float(rad.max()),
        "worldBoundsMin": [float(v) for v in world.reshape(-1, 3).min(axis=0)],
        "worldBoundsMax": [float(v) for v in world.reshape(-1, 3).max(axis=0)],
        "canonicalSha256": sha256_file(out_bin), "canonicalBytes": out_bin.stat().st_size,
        "skullPresent": d["skull"] is not None,
        "lengthOverrideFrac": float((keep_len != d["lengthScale"][:nstr]).mean()),
        "lengthOverrideCount": int((keep_len != d["lengthScale"][:nstr]).sum()),
        "keepLenSha256": hashlib.sha256(keep_len.astype("<f8").tobytes()).hexdigest(),
        "guideSampling": "shader hairGuideAt semantics: i0=min(floor(x),P-2), f=x-floor(x) (s=1 -> second-last point)",
    }
    json.dump(manifest, open(out_json, "w"), indent=1)
    print(json.dumps({k: manifest[k] for k in ("childCount", "pointsPerChild", "segments",
          "canonicalSha256", "canonicalBytes", "guidesSha1", "bodyProjectionApplied",
          "bodyProjectionMaxDispM", "matrixCrosscheck")}, indent=1))
    print(f"WROTE {out_bin} + {out_json}")


if __name__ == "__main__":
    main()
