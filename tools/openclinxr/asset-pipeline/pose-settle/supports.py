"""Beds, stretchers, exam tables and chairs: surfaces, rails, seats."""

import numpy as np
from geometry import FOAM_PAD_SINK_MM, PILLOW_SINK_MAX_FRACTION, PILLOW_SINK_MAX_MM, PILLOW_TAPER_M, UP, _tri_components


SUPPORTS = {  # head axis in support GLB frame (factory-stations room_layout/coordinates.ts), chair: backrest end
    "bed": dict(head=np.array([1.0, 0, 0]), head_name="+x", solref=[0.025, 1]),
    "stretcher": dict(head=np.array([0.0, 0, -1]), head_name="-z", solref=[0.010, 1]),
    "exam_table": dict(head=np.array([-1.0, 0, 0]), head_name="-x", solref=[0.015, 1]),
    "chair": dict(head=np.array([0.0, 0, -1]), head_name="-z", solref=[0.006, 1]),
}


class Support:
    def __init__(self, tris, kind):
        self.kind = kind
        self.tris = tris
        V = tris.reshape(-1, 3)
        self.min = V.min(0)
        self.max = V.max(0)
        self.ground = float(self.min[1])
        pitch = 0.02
        x0, x1 = self.min[0] - pitch, self.max[0] + pitch
        z0, z1 = self.min[2] - pitch, self.max[2] + pitch
        self.xs = np.arange(x0, x1 + pitch * 0.5, pitch)
        self.zs = np.arange(z0, z1 + pitch * 0.5, pitch)
        H = np.full((len(self.zs), len(self.xs)), np.nan)
        for t in tris:
            den = (t[1, 0] - t[0, 0]) * (t[2, 2] - t[0, 2]) - (t[2, 0] - t[0, 0]) * (t[1, 2] - t[0, 2])
            if abs(den) < 1e-10:
                continue
            ix = np.where((self.xs >= t[:, 0].min()) & (self.xs <= t[:, 0].max()))[0]
            iz = np.where((self.zs >= t[:, 2].min()) & (self.zs <= t[:, 2].max()))[0]
            if len(ix) == 0 or len(iz) == 0:
                continue
            X, Z = np.meshgrid(self.xs[ix], self.zs[iz])
            dx, dz = X - t[0, 0], Z - t[0, 2]
            u = (dx * (t[2, 2] - t[0, 2]) - (t[2, 0] - t[0, 0]) * dz) / den
            v = ((t[1, 0] - t[0, 0]) * dz - dx * (t[1, 2] - t[0, 2])) / den
            inside = (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9)
            if not inside.any():
                continue
            Y = t[0, 1] + u * (t[1, 1] - t[0, 1]) + v * (t[2, 1] - t[0, 1])
            sub = H[np.ix_(iz, ix)]
            m = inside & (np.isnan(sub) | (Y > sub))
            sub[m] = Y[m]
            H[np.ix_(iz, ix)] = sub
        self.H = H
        self.covered = ~np.isnan(H)
        vals = H[self.covered]
        self.deck = float(np.median(vals))
        hmin = float(vals.min())
        Hf = np.where(self.covered, H, hmin)
        pad = np.pad(Hf, 1, mode="edge")
        med = np.median(
            np.stack([pad[i : i + Hf.shape[0], j : j + Hf.shape[1]] for i in range(3) for j in range(3)]), axis=0
        )
        self.H = np.where(self.covered & (np.abs(H - med) > 0.04), med, Hf)  # drop thin rail/headboard spikes only
        self._buckets()
        self._lying()

    def _buckets(self):
        self.pitch_b = 0.06
        self.buckets = {}
        lo = self.min[[0, 2]]
        for i, t in enumerate(self.tris):
            a = np.floor((t[:, [0, 2]].min(0) - lo) / self.pitch_b).astype(int)
            b = np.floor((t[:, [0, 2]].max(0) - lo) / self.pitch_b).astype(int)
            for ix in range(a[0], b[0] + 1):
                for iz in range(a[1], b[1] + 1):
                    self.buckets.setdefault((ix, iz), []).append(i)
        self.blo = lo

    def surface_y(self, pts):
        pts = np.asarray(pts, float)
        out = np.full(len(pts), np.nan)
        cells = np.floor((pts[:, [0, 2]] - self.blo) / self.pitch_b).astype(int)
        for c in np.unique(cells, axis=0):
            sel = np.where((cells == c).all(1))[0]
            tids = self.buckets.get(tuple(c), [])
            if not tids:
                continue
            T = self.tris[tids]
            a, b, cc = T[:, 0], T[:, 1], T[:, 2]
            den = (b[:, 0] - a[:, 0]) * (cc[:, 2] - a[:, 2]) - (cc[:, 0] - a[:, 0]) * (b[:, 2] - a[:, 2])
            ok_t = np.abs(den) > 1e-10
            T, a, b, cc, den = T[ok_t], a[ok_t], b[ok_t], cc[ok_t], den[ok_t]
            if len(T) == 0:
                continue
            dx = pts[sel][:, 0:1] - a[None, :, 0]
            dz = pts[sel][:, 2:3] - a[None, :, 2]  # (n, tri)
            u = (dx * (cc[:, 2] - a[:, 2])[None, :] - (cc[:, 0] - a[:, 0])[None, :] * dz) / den[None, :]
            v = ((b[:, 0] - a[:, 0])[None, :] * dz - dx * (b[:, 2] - a[:, 2])[None, :]) / den[None, :]
            inside = (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9)
            Y = a[None, :, 1] + u * (b[:, 1] - a[:, 1])[None, :] + v * (cc[:, 1] - a[:, 1])[None, :]
            Y = np.where(inside, Y, -np.inf)
            mx = Y.max(1)
            good = np.isfinite(mx)
            out[sel[good]] = mx[good]
        return out

    def sample(self, x, z):
        fx = (x - self.xs[0]) / (self.xs[1] - self.xs[0])
        fz = (z - self.zs[0]) / (self.zs[1] - self.zs[0])
        ix = int(np.clip(np.floor(fx), 0, len(self.xs) - 2))
        iz = int(np.clip(np.floor(fz), 0, len(self.zs) - 2))
        if not self.covered[iz, ix] and not self.covered[iz + 1, ix + 1]:
            return self.ground
        tx = float(np.clip(fx - ix, 0, 1))
        tz = float(np.clip(fz - iz, 0, 1))
        H = self.H
        return float(
            (H[iz, ix] * (1 - tx) + H[iz, ix + 1] * tx) * (1 - tz)
            + (H[iz + 1, ix] * (1 - tx) + H[iz + 1, ix + 1] * tx) * tz
        )

    def _lying(self):
        H = self.H
        mask = self.covered & (H >= self.deck - 0.06) & (H <= self.deck + 0.35)
        zz, xx = np.where(mask)
        pts = np.stack([self.xs[xx], np.zeros(len(xx)), self.zs[zz]], 1)
        self.lying_mask = mask
        self.lying_pts = pts
        self.rect_xz = (
            (
                float(np.percentile(self.xs[xx], 1)),
                float(np.percentile(self.xs[xx], 99)),
                float(np.percentile(self.zs[zz], 1)),
                float(np.percentile(self.zs[zz], 99)),
            )
            if len(xx)
            else (self.xs[0], self.xs[-1], self.zs[0], self.zs[-1])
        )
        self.flat_top = float(np.percentile(H[mask], 12)) if mask.any() else self.deck
        self.pillow_centre = None
        self.obstacles = []

    def lenlat_rect(self, hl, lat):
        c = self.lying_pts
        L = c @ hl
        W = c @ lat
        return (
            float(np.percentile(L, 2)),
            float(np.percentile(L, 98)),
            float(np.percentile(W, 2)),
            float(np.percentile(W, 98)),
        )

    def pillow(self, hl, lat):
        L = self.lying_pts @ hl
        W = self.lying_pts @ lat
        l0, l1, w0, w1 = self.lenlat_rect(hl, lat)
        wc = (w0 + w1) / 2
        m = (
            (self.H[self.lying_mask] > self.flat_top + 0.035)
            & (L > l0 + 0.55 * (l1 - l0))
            & (np.abs(W - wc) < 0.35 * (w1 - w0))
        )
        return float(np.median(L[m])) if m.sum() >= 20 else None

    def pillow_info(self, hl, lat):
        """The head-end raised part (bed pillow, exam-table raised section) from the real mesh:
        thickness (median top over the raised cells minus the mattress level just footward of
        it), footprint in (hl, lat), and the bounded sink a head may press it in by. None when
        the support is flat at the head end (stretcher pad). Cached per (hl, lat)."""
        key = (tuple(np.round(hl, 6)), tuple(np.round(lat, 6)))
        cache = getattr(self, "_pillow_info_cache", None)
        if cache is None:
            cache = self._pillow_info_cache = {}
        if key in cache:
            return cache[key]
        info = self._pillow_info(hl, lat)
        cache[key] = info
        return info

    def _pillow_info(self, hl, lat):
        L = self.lying_pts @ hl
        W = self.lying_pts @ lat
        H = self.H[self.lying_mask]
        l0, l1, w0, w1 = self.lenlat_rect(hl, lat)
        wc = (w0 + w1) / 2
        m = (
            (H > self.flat_top + 0.035)
            & (L > l0 + 0.55 * (l1 - l0))
            & (np.abs(W - wc) < 0.35 * (w1 - w0))
        )
        if m.sum() < 20:
            return None
        edge = self.pillow_edge(hl, lat)
        if edge is None:
            return None
        band = np.abs(W - wc) < 0.35 * (w1 - w0)
        near = band & (L > edge - 0.30) & (L < edge - 0.04)
        mattress_level = float(np.median(H[near])) if near.sum() >= 20 else float(self.flat_top)
        top_level = float(np.median(H[m]))
        thickness = top_level - mattress_level
        if thickness < 0.02:
            return None
        # Bed pillow: soft sink bound. Exam raised section: it is a foam pad, so the
        # existing foam-pad sink limit applies instead of the pillow bound.
        sink_cap = PILLOW_SINK_MAX_MM if self.kind == "bed" else FOAM_PAD_SINK_MM
        return dict(
            thickness_mm=float(thickness * 1000),
            sink_mm=float(min(sink_cap, PILLOW_SINK_MAX_FRACTION * thickness * 1000)),
            mattress_level=mattress_level,
            top_level=top_level,
            foot_edge=float(edge),
            head_end=float(np.percentile(L[m], 97)),
            lat_lo=float(np.percentile(W[m], 2)),
            lat_hi=float(np.percentile(W[m], 98)),
            lat_centre=float(wc),
        )

    def sink_at(self, pts, hl, lat, info):
        """Pillow sink (m) at each point: full sink_mm inside the footprint, tapering to 0 over
        PILLOW_TAPER_M at every footprint edge. Zero everywhere when there is no pillow."""
        pts = np.asarray(pts, float)
        if info is None or len(pts) == 0:
            return np.zeros(len(pts))
        L = pts @ hl
        W = pts @ lat

        def ramp(v, lo, hi):
            return np.clip((v - lo) / max(hi - lo, 1e-9), 0.0, 1.0)

        t = PILLOW_TAPER_M
        f = (
            ramp(L, info["foot_edge"] - t, info["foot_edge"] + t)
            * (1.0 - ramp(L, info["head_end"] - t, info["head_end"] + t))
            * ramp(W, info["lat_lo"] - t, info["lat_lo"] + t)
            * (1.0 - ramp(W, info["lat_hi"] - t, info["lat_hi"] + t))
        )
        # smoothstep the linear ramps so the pressed surface has no kink at the taper ends
        f = f * f * (3 - 2 * f)
        return (info["sink_mm"] / 1000.0) * f

    def mattress_surface_y(self, pts, hl, lat, info, surf=None):
        """Support surface with the pillow footprint replaced by the mattress level under it:
        what shoulders and upper back must actually reach."""
        pts = np.asarray(pts, float)
        if surf is None:
            surf = self.surface_y(pts)
        if info is None or len(pts) == 0:
            return surf
        L = pts @ hl
        over = (L >= info["foot_edge"] - PILLOW_TAPER_M) & (L <= info["head_end"] + PILLOW_TAPER_M)
        W = pts @ lat
        over &= (W >= info["lat_lo"] - PILLOW_TAPER_M) & (W <= info["lat_hi"] + PILLOW_TAPER_M)
        return np.where(over, info["mattress_level"], surf)

    def pressed_surface_y(self, pts, hl, lat, info, surf=None):
        """Support surface as the settle sees it: the pillow pressed in by its bounded sink."""
        pts = np.asarray(pts, float)
        if surf is None:
            surf = self.surface_y(pts)
        if info is None or len(pts) == 0:
            return surf
        return surf - self.sink_at(pts, hl, lat, info)

    def pillow_edge(self, hl, lat):
        L = self.lying_pts @ hl
        W = self.lying_pts @ lat
        l0, l1, w0, w1 = self.lenlat_rect(hl, lat)
        wc = (w0 + w1) / 2
        m = (
            (self.H[self.lying_mask] > self.flat_top + 0.012)
            & (L > l0 + 0.45 * (l1 - l0))
            & (np.abs(W - wc) < 0.35 * (w1 - w0))
        )
        return float(np.percentile(L[m], 3)) if m.sum() >= 20 else None

    def backrest_panel(self, hl, lat):
        """Front face of the backrest from its real triangles: (face_hl, lat_lo, lat_hi, y_lo, y_hi)."""
        ctr = self.tris.mean(1)
        l0 = self.lenlat_rect(hl, lat)[0]
        L = ctr @ hl
        nrm = np.cross(self.tris[:, 1] - self.tris[:, 0], self.tris[:, 2] - self.tris[:, 0])
        nl = np.maximum(np.linalg.norm(nrm, axis=1), 1e-12)
        m = (np.abs(nrm[:, 1] / nl) < 0.7) & ((nrm @ hl) / nl > 0.5) & (ctr[:, 1] > self.deck + 0.1) & (L < l0 + 0.1)
        if m.sum() < 3:
            return (float(l0), -1e9, 1e9, float(self.deck), 1e9)
        V = self.tris[m].reshape(-1, 3)
        return (
            float(np.percentile(V @ hl, 95)),
            float((V @ lat).min()),
            float((V @ lat).max()),
            float(V[:, 1].min()),
            float(V[:, 1].max()),
        )

    def backrest_face(self, hl, lat):
        return self.backrest_panel(hl, lat)[0]

    def rail_candidates(self, hl, lat):
        """Triangle indices of rails/boards above the deck (same selection as fitted obstacles, no pillow window)."""
        ctr = self.tris.mean(1)
        ix = np.clip(np.searchsorted(self.xs, ctr[:, 0]) - 1, 0, len(self.xs) - 2)
        iz = np.clip(np.searchsorted(self.zs, ctr[:, 2]) - 1, 0, len(self.zs) - 2)
        hg = self.H[iz, ix]
        nrm = np.cross(self.tris[:, 1] - self.tris[:, 0], self.tris[:, 2] - self.tris[:, 0])
        nl = np.maximum(np.linalg.norm(nrm, axis=1), 1e-12)
        ny = np.abs(nrm[:, 1] / nl)
        above = ctr[:, 1] - hg
        in_rect = (
            (ctr[:, 0] >= self.rect_xz[0] - 0.02)
            & (ctr[:, 0] <= self.rect_xz[1] + 0.02)
            & (ctr[:, 2] >= self.rect_xz[2] - 0.02)
            & (ctr[:, 2] <= self.rect_xz[3] + 0.02)
        )
        return np.where(
            (ctr[:, 1] > self.deck + 0.045)
            & (((ny >= 0.6) & (above > 0.05)) | ((ny < 0.6) & ((above > -0.02) | ~in_rect)))
        )[0]

    def rail_tris(self, hl, lat):
        tris = self.tris[self.rail_candidates(hl, lat)]
        info = self.pillow_info(hl, lat)
        if info is None or len(tris) == 0:
            return tris
        # Pillow surface triangles are the soft support, not rails: an arm or head pressed
        # into the undeformed pillow edge is a bounded sink (checked separately), not a
        # rail crossing. Vertical plates standing in the footprint are not pillow surface
        # either, but the footprint band test below only excludes tris whose centres lie
        # inside the pillow volume band; plates above the pillow top stay caught.
        cen = tris.mean(1)
        L = cen @ hl
        W = cen @ lat
        inside = (
            (L >= info["foot_edge"] - 0.06)
            & (L <= info["head_end"] + 0.06)
            & (W >= info["lat_lo"] - 0.06)
            & (W <= info["lat_hi"] + 0.06)
            & (cen[:, 1] >= info["mattress_level"] - 0.10)
            & (cen[:, 1] <= info["top_level"] + 0.10)
        )
        # Drop whole components that are mostly pillow (its remaining side/bottom tris
        # would otherwise form a partial shell whose ray parity reads head verts inside).
        keep = []
        for comp in _tri_components(tris):
            if float(np.mean(inside[comp])) <= 0.3:
                keep.append(comp)
        if not keep:
            return np.zeros((0, 3, 3))
        return tris[np.concatenate(keep)]

    def seat_box(self, hl, lat):
        """Closed box of the seat plate from its real top/front triangles: (tris, top_y, front_hl, face_hl)."""
        sy = self.flat_top
        top = np.all(np.abs(self.tris[:, :, 1] - sy) < 0.006, axis=1)
        if top.sum() == 0:
            return np.zeros((0, 3, 3)), sy, 0.0, 0.0
        V = self.tris[top].reshape(-1, 3)
        front = float((V @ hl).max())
        face = self.backrest_face(hl, lat)
        fr = np.all(np.abs(np.einsum("ijk,k->ij", self.tris, hl) - front) < 0.006, axis=1) & (
            self.tris.mean(1)[:, 1] > sy - 0.12
        )
        yb = float(self.tris[fr][:, :, 1].min()) if fr.any() else sy - 0.09
        lo = np.array([float((V @ lat).min()), yb, float((V @ hl).min())])
        hi = np.array([float((V @ lat).max()), sy, front])
        P = {}
        for a_name, a_v in (("l0", lo[0]), ("l1", hi[0])):
            for b_name, b_v in (("y0", lo[1]), ("y1", hi[1])):
                for c_name, c_v in (("h0", lo[2]), ("h1", hi[2])):
                    P[(a_name, b_name, c_name)] = np.array([a_v, b_v, c_v])

        def to_sup(p_llu):
            return hl * p_llu[2] + lat * p_llu[0] + UP * p_llu[1]

        faces = [
            (("l0", "y0", "h0"), ("l0", "y1", "h0"), ("l1", "y1", "h0"), ("l1", "y0", "h0")),
            (("l0", "y0", "h1"), ("l1", "y0", "h1"), ("l1", "y1", "h1"), ("l0", "y1", "h1")),
            (("l0", "y0", "h0"), ("l1", "y0", "h0"), ("l1", "y0", "h1"), ("l0", "y0", "h1")),
            (("l0", "y1", "h0"), ("l0", "y1", "h1"), ("l1", "y1", "h1"), ("l1", "y1", "h0")),
            (("l0", "y0", "h0"), ("l0", "y0", "h1"), ("l0", "y1", "h1"), ("l0", "y1", "h0")),
            (("l1", "y0", "h0"), ("l1", "y1", "h0"), ("l1", "y1", "h1"), ("l1", "y0", "h1")),
        ]
        tris = []
        for f in faces:
            q = [to_sup(P[k]) for k in f]
            tris += [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
        return np.array(tris, float), sy, front, face

    def finish_obstacles(self, hl, lat):
        # Real rails/boards above the height field (pillow/mattress/raised section match the field, so they stay out).
        cand = self.rail_candidates(hl, lat)
        self.obstacles = []
        if len(cand) == 0:
            return
        pts = []
        for t in self.tris[cand]:
            e = max(
                float(np.linalg.norm(t[1] - t[0])),
                float(np.linalg.norm(t[2] - t[0])),
                float(np.linalg.norm(t[2] - t[1])),
            )
            n = int(np.clip(np.ceil(e / 0.04), 1, 24))
            for i in range(n + 1):
                for j in range(n + 1 - i):
                    pts.append(t[0] + (i / n) * (t[1] - t[0]) + (j / n) * (t[2] - t[0]))
        P = np.array(pts)
        LLU = np.stack([P @ hl, P @ lat, P[:, 1]], 1)
        pe = self.pillow_edge(hl, lat)
        if pe is not None:
            l0p, l1p, w0p, w1p = self.lenlat_rect(hl, lat)
            wcp = (w0p + w1p) / 2
            keep = ~(
                (LLU[:, 0] > pe - 0.03)
                & (LLU[:, 0] < pe + 0.5)
                & (np.abs(LLU[:, 1] - wcp) < 0.38 * (w1p - w0p))
                & (LLU[:, 2] < self.flat_top + 0.14)
                & (LLU[:, 2] > self.deck - 0.02)
            )
            P, LLU = P[keep], LLU[keep]
            if len(P) == 0:
                return
        leaves = []

        def split(idx):
            Q = LLU[idx]
            ext = Q.max(0) - Q.min(0)
            if ext.max() <= 0.11:
                leaves.append(idx)
                return
            ax = int(ext.argmax())
            mid = 0.5 * (Q[:, ax].min() + Q[:, ax].max())
            a, b = idx[Q[:, ax] < mid], idx[Q[:, ax] >= mid]
            if len(a) < 4 or len(b) < 4:
                leaves.append(idx)
                return
            split(a)
            split(b)

        split(np.arange(len(P)))
        axes = [hl, lat, UP]
        for idx in leaves:
            Q = LLU[idx]
            lo, hi = Q.min(0), Q.max(0)
            ext, c = hi - lo, (lo + hi) / 2
            cen = hl * c[0] + lat * c[1] + UP * c[2]
            srt = np.sort(ext)
            if len(idx) >= 20 and ext.max() > 2.0 * srt[1] and srt[1] < 0.06:
                axv = axes[int(ext.argmax())]
                rel = P[idx] - cen
                d = rel - np.outer(rel @ axv, axv)
                r = float(np.clip(np.percentile(np.linalg.norm(d, axis=1), 97), 0.008, 0.04))
                hl2 = max(ext.max() / 2 - r * 0.6, 0.01)
                self.obstacles.append(dict(kind="capsule", p0=(cen - axv * hl2), p1=(cen + axv * hl2), radius=r))
            else:
                half = (
                    np.abs(hl) * max(ext[0] / 2, 0.008)
                    + np.abs(lat) * max(ext[1] / 2, 0.008)
                    + np.abs(UP) * max(ext[2] / 2, 0.008)
                )
                self.obstacles.append(dict(kind="box", center=cen, half=half))
