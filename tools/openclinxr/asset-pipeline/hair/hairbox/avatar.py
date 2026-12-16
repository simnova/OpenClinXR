"""Avatar intake: find the head on a humanoid .glb and fit the skull the hair grows on.

Produces a HEAD-LOCAL frame (metres, +Y up, face toward +Z, origin at the skull centre) —
the frame hair_groom.py and the .cxrhair SKUL chunk use — plus the transform that attaches
it back to the avatar (glb bind space) and to the nearest head/neck joint.

Heuristics, in order of trust:
  up     : neck/head/spine joints (lower -> higher), else the body's longest axis
  front  : feet (toes stick out forward of the ankles), else nose protrusion
  head   : everything above the top neck/head joint, else the top 13 % of the body
  skull  : axis-aligned ellipsoid fitted to the head surface above the ears
"""
import re

import numpy as np

import gltf

HEAD_WORDS = ("head", "neck", "spine", "chest", "hips", "pelvis")


def _unit(v):
    return v / (np.linalg.norm(v) + 1e-12)


def detect_up(av):
    chain = sorted(((n, M[:3, 3]) for n, M in av.joints.items()
                    if any(w in n.lower() for w in HEAD_WORDS)), key=lambda x: x[0])
    if len(chain) >= 2:
        P = np.array([p for _, p in chain])
        # Principal axis of the spine/neck joints, oriented toward the highest-named head joint.
        c = P - P.mean(axis=0)
        axis = np.linalg.svd(c, full_matrices=False)[2][0]
        heads = [p for n, p in chain if "head" in n.lower() or "neck" in n.lower()]
        ref = np.mean(heads, axis=0) if heads else P[-1]
        if np.dot(ref - P.mean(axis=0), axis) < 0:
            axis = -axis
        # Snap to the nearest world axis if close (typical exports are Y-up or Z-up).
        k = int(np.argmax(np.abs(axis)))
        if abs(axis[k]) > 0.9:
            axis = np.eye(3)[k] * np.sign(axis[k])
        return axis, "joints"
    ext = np.ptp(av.vertices, axis=0)
    k = int(np.argmax(ext))
    v = av.vertices[:, k]
    # The head end is the narrower end (feet + legs are wider than the head? no: use mass).
    upper = v > np.percentile(v, 50)
    sign = 1.0 if np.mean(v[upper]) - np.median(v) > 0 else -1.0
    return np.eye(3)[k] * sign, "extent"


def detect_front(av, up):
    h = av.vertices @ up
    lo, hi = h.min(), h.max()
    H = hi - lo
    # Horizontal basis
    a = _unit(np.cross(up, [1.0, 0, 0] if abs(up[0]) < 0.9 else [0, 1.0, 0]))
    b = np.cross(up, a)
    flat = np.stack([av.vertices @ a, av.vertices @ b], axis=1)
    sole = h < lo + 0.025 * H
    ankle = (h > lo + 0.05 * H) & (h < lo + 0.09 * H)
    if sole.sum() > 5 and ankle.sum() > 5:
        d = flat[sole].mean(axis=0) - flat[ankle].mean(axis=0)
        if np.linalg.norm(d) > 0.01 * H:
            f = _unit(d[0] * a + d[1] * b)
            return f, "feet"
    # Nose: at ~92 % height the face side sticks out furthest from the head centre.
    band = (h > lo + 0.90 * H) & (h < lo + 0.95 * H)
    if band.sum() > 10:
        fb = flat[band] - flat[band].mean(axis=0)
        k = int(np.argmax(np.linalg.norm(fb, axis=1)))
        return _unit(fb[k, 0] * a + fb[k, 1] * b), "nose"
    return _unit(b), "default"


def find_head(V, slab=0.01):
    """Slice from the top down: the head widens to its widest point, narrows to the neck,
    then the shoulders (or T-posed arms) jump outward. Head = everything above the neck."""
    top = V[:, 1].max()
    H = np.ptp(V[:, 1])
    axis_xz = np.median(V[V[:, 1] > top - 0.04 * H][:, [0, 2]], axis=0)
    dist = np.linalg.norm(V[:, [0, 2]] - axis_xz, axis=1)
    radii, ys = [], []
    y = top - slab
    while y > top - 0.30 * H:
        m = (V[:, 1] <= y + slab) & (V[:, 1] > y) & (dist < 0.16 * H)
        radii.append(np.percentile(dist[m], 90) if m.sum() >= 3 else np.nan)
        ys.append(y)
        y -= slab
    radii = np.asarray(radii)
    ys = np.asarray(ys)
    valid = np.nonzero(np.isfinite(radii))[0]
    if len(valid) < 5:
        base = top - 0.13 * H
        return (V[:, 1] > base) & (dist < 0.1 * H), base, axis_xz, "top-13%"
    r = radii.copy()
    r[~np.isfinite(r)] = np.interp(np.nonzero(~np.isfinite(r))[0], valid, radii[valid])
    i_max = int(np.argmax(r[: max(5, int(0.6 * len(r)))]))      # widest part of the head
    neck_i, best = None, r[i_max]
    for i in range(i_max + 1, len(r)):
        if r[i] < best:
            best, neck_i = r[i], i
        elif neck_i is not None and r[i] > 1.35 * best:         # shoulders / arms start
            break
    if neck_i is None:
        neck_i = min(len(r) - 1, i_max + int(0.06 * H / slab))
    base = ys[neck_i]
    head = (V[:, 1] > base) & (dist < 1.6 * r[i_max] + 0.01)
    return head, base, axis_xz, "profile"


def fit_ellipsoid_aligned(P):
    """A x^2 + B y^2 + C z^2 + D x + E y + G z = 1, axis-aligned. Solved about the points' mean:
    a head 1.6 m from the origin makes the uncentred system too ill-conditioned to solve."""
    m = P.mean(axis=0)
    P = P - m
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    M = np.stack([x * x, y * y, z * z, x, y, z], axis=1)
    coef, *_ = np.linalg.lstsq(M, np.ones(len(P)), rcond=None)
    A, B, C, D, E, G = coef
    if min(A, B, C) <= 0:
        return None
    c = np.array([-D / (2 * A), -E / (2 * B), -G / (2 * C)])
    k = 1 + A * c[0] ** 2 + B * c[1] ** 2 + C * c[2] ** 2
    r = np.sqrt(k / np.array([A, B, C]))
    return c + m, r


class Head:
    def __init__(self, **kw):
        self.__dict__.update(kw)

    def to_local(self, p_glb):
        return (p_glb @ self.R.T) - self.centre

    def to_glb(self, p_local):
        return (p_local + self.centre) @ self.R


# Mesh-part classification for real exports (MakeHuman/MPFB, VRoid, Ready Player Me, ...):
# the head must be fitted to the body alone -- not to hair cards, eyebrows, eyes or a hat.
_BODY = re.compile(r"^(base|body|human|skin|geo_body|body_?geo|.*_body|body_.*|wolf3d_body|wolf3d_head)$", re.I)
_HAIR = re.compile(r"(hair|ponytail|pony|bob|braid|afro|bun\b|wig|^(short|long)\d+$|^(short|long)_?\d+)", re.I)
_ACCESSORY = re.compile(r"(eyebrow|brow|eyelash|lash|high-poly|low-poly|^eyes?\b|eye_|teeth|tooth|tongue|hat|cap\b|"
                        r"helmet|glasses|beard|mustache|moustache)", re.I)


def fit_cranium_cap(V, axis_xz, top, joints, R):
    """Skull ellipsoid for realistic heads, fitted to the cranium cap only.

    A whole-head fit is pulled by the nose, jaw and neck. Hair grows on the vault above the eye
    line, so: centre height at the eye line (eye joints if present, else 48% of the head height
    below the top -- the vault/face proportion of adult heads), vertical radius = top - eye
    line, and a trimmed least-squares fit of the horizontal radii and depth centre to the
    vertices above the eye line (trimming drops ear tops). Returns None when the head is not
    ellipsoidal enough (cartoon or blocky heads keep the extents path)."""
    dist = np.linalg.norm(V[:, [0, 2]] - axis_xz, axis=1)
    near = dist < 0.16
    # Neck waist: narrowest row between 32 and 12 cm below the top.
    ys = np.arange(top - 0.32, top - 0.12, 0.005)
    widths = []
    for y in ys:
        m = near & (np.abs(V[:, 1] - y) < 0.004)
        widths.append(np.percentile(np.abs(V[m, 0] - axis_xz[0]), 95) if m.sum() >= 6 else np.inf)
    if not np.isfinite(widths).any():
        return None
    waist = float(ys[int(np.argmin(widths))])
    eyes = [M[:3, 3] @ R.T for n, M in joints.items() if re.match(r"^(eye|eyeball)[._ ]?(l|r|left|right)?$", n, re.I)
            or re.match(r"^(left|right)_?eye$", n, re.I)]
    eyes = [p for p in eyes if waist < p[1] < top]
    if eyes:
        y_eye, src = float(np.mean([p[1] for p in eyes])), "cap(eye joints)"
    else:
        y_eye, src = top - 0.48 * (top - waist), "cap(proportions)"
    # The canonical groom's skull centre is the brow line (its front hairline sits 0.56 radii,
    # ~5.6 cm, above it -- a real forehead). Brows are ~18% of the vault height above the eyes.
    y_eye0 = y_eye
    y_eye = y_eye + 0.18 * (top - y_eye)
    src = src.replace("cap(", "cap(brow from ")
    ry = top - y_eye
    if not 0.07 < ry < 0.20:
        return None
    # Free-centre trimmed fit first: exact for an ellipsoidal vault, and needs no face
    # proportions. Kept when its equator lands near the eye-line estimate.
    sel = near & (V[:, 1] > y_eye - 0.03)
    if sel.sum() >= 30:
        P = V[sel]
        keep = np.ones(len(P), bool)
        free = None
        for _ in range(4):
            f = fit_ellipsoid_aligned(P[keep])
            if f is None or not np.all(np.isfinite(f[1])):
                break
            e = np.linalg.norm((P - f[0]) / f[1], axis=1)
            resid = np.abs(e - 1.0)
            keep = resid < max(0.03, np.percentile(resid, 85))
            free = (f, float(np.sqrt(np.mean(resid[keep] ** 2))))
        if free is not None:
            (c0, r0), rms0 = free
            if (rms0 < 0.03 and abs(c0[1] - y_eye0) < 0.045 and abs(c0[1] + r0[1] - top) < 0.02
                    and 0.55 * r0[1] < r0[0] < 1.15 * r0[1] and 0.7 * r0[1] < r0[2] < 1.4 * r0[1]):
                return c0, r0, f"cap(free) rms {rms0:.3f}", float(c0[1])
    sel = near & (V[:, 1] > y_eye + 0.005)
    P = V[sel]
    if len(P) < 30:
        return None
    t = 1.0 - ((P[:, 1] - y_eye) / ry) ** 2
    keep = np.ones(len(P), bool)
    for _ in range(4):
        x, z = P[keep, 0], P[keep, 2]
        A = np.c_[x * x, z * z, x, z, np.ones(len(x))]
        sol, *_ = np.linalg.lstsq(A, t[keep], rcond=None)
        a, c, bx, bz, d = sol
        if a <= 0 or c <= 0:
            return None
        cx, cz = -bx / (2 * a), -bz / (2 * c)
        k = 1.0 - d + a * cx * cx + c * cz * cz          # rescale for the constant term
        if k <= 0:
            return None
        rx, rz = np.sqrt(k / a), np.sqrt(k / c)
        e = np.sqrt(((P[:, 0] - cx) / rx) ** 2 + ((P[:, 1] - y_eye) / ry) ** 2 + ((P[:, 2] - cz) / rz) ** 2)
        resid = np.abs(e - 1.0)
        keep = resid < max(0.04, np.percentile(resid, 85))
    rms = float(np.sqrt(np.mean(resid[keep] ** 2)))
    if rms > 0.08 or not (0.55 * ry < rx < 1.4 * ry and 0.7 * ry < rz < 1.8 * ry):
        return None
    return np.array([cx, y_eye, cz]), np.array([rx, ry, rz]), f"{src} rms {rms:.3f}", y_eye


def classify_parts(av):
    """Returns (body_part_names, hair_part_names, accessory_part_names)."""
    def label(p):
        n = f"{p['name']} {p.get('material') or ''}".strip()
        names = [p["name"]] + ([p["material"].split(".")[-1]] if p.get("material") else [])
        if any(_HAIR.search(x) for x in names):
            return "hair"
        if any(_ACCESSORY.search(x) for x in names):
            return "accessory"
        if any(_BODY.match(x) for x in names):
            return "body"
        return "other"
    labels = [label(p) for p in av.parts]
    body = [p["name"] for p, l in zip(av.parts, labels) if l == "body"]
    if not body:
        # No conventional name: the biggest part that reaches the top of the figure (the head).
        top = av.vertices[:, :].max(axis=0)
        cands = [(p["v1"] - p["v0"], p["name"]) for p, l in zip(av.parts, labels) if l == "other"]
        body = [max(cands)[1]] if cands else [p["name"] for p in av.parts]
        del top
    hair = [p["name"] for p, l in zip(av.parts, labels) if l == "hair"]
    acc = [p["name"] for p, l in zip(av.parts, labels) if l == "accessory"]
    return body, hair, acc


def intake(path, up=None, front=None):
    full = gltf.load(path)
    body_names, hair_names, acc_names = classify_parts(full)
    av = full.subset(lambda p: p["name"] in body_names) or full
    up_v, up_src = (np.asarray(up, float), "request") if up is not None else detect_up(av)
    up_v = _unit(up_v)
    fr_v, fr_src = (np.asarray(front, float), "request") if front is not None else detect_front(av, up_v)
    fr_v = _unit(fr_v - up_v * np.dot(fr_v, up_v))
    x_v = np.cross(up_v, fr_v)
    R = np.stack([x_v, up_v, fr_v])              # rows: avatar frame axes in glb space
    V = av.vertices @ R.T                         # avatar frame: +Y up, +Z front
    H = np.ptp(V[:, 1])

    head_mask, base_y, axis_xz, head_src = find_head(V)
    top = V[:, 1].max()
    # A neck joint is a hard floor for the head: the profile search can run down a sloped
    # neck into the torso on bodies without square shoulders.
    necks = [M[:3, 3] @ R.T for n, M in av.joints.items() if "neck" in n.lower()]
    if necks:
        # The lowest neck joint (MakeHuman has neck01..03; the top one is up under the skull).
        ny = min(p[1] for p in necks)
        if base_y < ny < top:
            base_y = ny
            dist = np.linalg.norm(V[:, [0, 2]] - axis_xz, axis=1)
            r_head = np.percentile(dist[V[:, 1] > base_y], 95)
            head_mask = (V[:, 1] > base_y) & (dist < 1.6 * r_head + 0.01)
            head_src += "+neck joint"
    hh = top - base_y
    cap = fit_cranium_cap(V, axis_xz, top, av.joints, R)
    if cap is not None:
        centre, radii, cap_src, y_eye = cap
        # Hair must never start inside the head: grow until the vault (well above the ears)
        # is inside the skull.
        crown = head_mask & (V[:, 1] > y_eye + 0.30 * radii[1])
        if crown.sum() >= 4:
            e = np.linalg.norm((V[crown] - centre) / radii, axis=1)
            grow = max(1.0, float(np.percentile(e, 99)))
            radii = radii * grow
            cap_src += f"+bound x{grow:.2f}" if grow > 1.001 else ""
        tri_head = head_mask[av.triangles].all(axis=1)
        return Head(R=R, centre=centre, radii=radii, avatar_height=H,
                    head_vertices=V[head_mask] - centre,
                    head_triangles=_reindex(av.triangles[tri_head], head_mask),
                    neck_y=base_y - centre[1], head_height=hh, body_outline=_body_outline(V, centre, base_y - centre[1], H),
                    sources=dict(up=up_src, front=fr_src, head=head_src, skull=cap_src),
                    joints={n: M for n, M in av.joints.items()},
                    parts={"body": body_names, "existing_hair": hair_names, "accessories": acc_names})
    upper = head_mask & (V[:, 1] > base_y + 0.40 * hh)      # cranium: above the ears
    fit = fit_ellipsoid_aligned(V[upper]) if upper.sum() >= 12 else None
    ok = (fit is not None and np.all(np.isfinite(fit[1])) and fit[1].max() < 0.75 * hh
          and fit[1].min() > 0.25 * hh and abs(fit[0][1] - (base_y + 0.6 * hh)) < 0.35 * hh)
    if ok:
        fit_src = "ellipsoid"
    else:
        # Low-poly / odd heads: head-proportioned ellipsoid from the cranium's extents.
        pts = V[upper] if upper.sum() >= 4 else V[head_mask]
        mid = (pts.max(axis=0) + pts.min(axis=0)) / 2
        ry = 0.5 * hh * 0.82
        c = np.array([mid[0], top - ry, mid[2]])
        r = np.array([max(np.ptp(pts[:, 0]) / 2, 0.55 * ry), ry, max(np.ptp(pts[:, 2]) / 2, 0.6 * ry)])
        fit, fit_src = (c, r), "extents"
    centre, radii = fit
    # Hair must never start inside the head: grow the skull until the cranium mesh (above
    # nose/ear level) sits inside it. Robust to stylized heads (CesiumMan is a short cylinder).
    crown = head_mask & (V[:, 1] > base_y + 0.5 * hh)
    if crown.sum() >= 4:
        e = np.linalg.norm((V[crown] - centre) / radii, axis=1)
        grow = max(1.0, float(np.percentile(e, 99)))
        radii = radii * grow
        fit_src += f"+bound x{grow:.2f}" if grow > 1.001 else ""
    # Faces sharing head vertices, for penetration / rendering checks.
    tri_head = head_mask[av.triangles].all(axis=1)
    return Head(R=R, centre=centre, radii=radii, avatar_height=H,
                head_vertices=V[head_mask] - centre,
                head_triangles=_reindex(av.triangles[tri_head], head_mask),
                neck_y=base_y - centre[1],
                head_height=hh, body_outline=_body_outline(V, centre, base_y - centre[1], H),
                sources=dict(up=up_src, front=fr_src, head=head_src, skull=fit_src),
                joints={n: M for n, M in av.joints.items()},
                parts={"body": body_names, "existing_hair": hair_names, "accessories": acc_names})


def _body_outline(V, centre, axis_y, H, dy=0.01, rows=70, sectors=16):
    """The body's outline from the neck down, in head-local metres: for each 1 cm row (from 0.7 m
    below the skull centre up to the neck) and azimuth sector, the largest horizontal distance of
    any body vertex from the skull's vertical axis (shoulders; arms further out than a shoulder
    width are ignored). Hair that flares out of the head must lie outside it."""
    y0 = -rows * dy
    d = V - centre
    h = np.hypot(d[:, 0], d[:, 2])
    keep = (d[:, 1] < axis_y) & (d[:, 1] > y0) & (h < 0.14 * H)
    i = ((d[keep, 1] - y0) / dy).astype(int)
    j = ((np.arctan2(d[keep, 0], d[keep, 2]) + np.pi) / (2 * np.pi) * sectors).astype(int) % sectors
    r = np.zeros((rows, sectors))
    np.maximum.at(r, (np.clip(i, 0, rows - 1), j), h[keep])
    return {"y0": y0, "dy": dy, "r": r.tolist()}


def _reindex(tris, mask):
    remap = -np.ones(len(mask), dtype=np.int64)
    remap[np.nonzero(mask)[0]] = np.arange(mask.sum())
    return remap[tris]
