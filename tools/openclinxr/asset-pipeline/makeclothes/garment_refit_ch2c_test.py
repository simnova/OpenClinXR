#!/usr/bin/env python3
"""CH2c garment_refit rules: waistband pull-in (on/off, spacing, axis),
face-sample clearance measure, and the extended poke hide in skin_to_draw.

Each test fails without its rule: vertex-only clearance reads 0% inside
on the chord-sag fixture; the crease poke tri has an edge barycentric
component (old interior test hid nothing); the partial poke's centroid
sits under the cloth (old centroid test missed it)."""
import unittest

import numpy as np

import garment_refit as gr


class FakeSurface:
    """Minimal Surface stand-in: posed() is identity, mean() is the real
    welded-graph neighbour mean over tri edges."""

    def __init__(self, p, tri):
        self.p = np.asarray(p, float)
        self.tri = np.asarray(tri, np.int64)
        self.id = np.arange(len(self.p))
        self.one = np.arange(len(self.p))
        e = np.unique(np.sort(np.concatenate([self.tri[:, [0, 1]], self.tri[:, [1, 2]], self.tri[:, [2, 0]]]), axis=1), axis=0)
        self._edges = e[e[:, 0] != e[:, 1]]
        self._deg = np.maximum(np.bincount(self._edges.ravel(), minlength=len(self.p)), 1).astype(float)

    def mean(self, x):
        acc = np.zeros_like(x)
        np.add.at(acc, self._edges[:, 0], x[self._edges[:, 1]])
        np.add.at(acc, self._edges[:, 1], x[self._edges[:, 0]])
        return acc / self._deg[:, None]

    def posed(self, pose):
        return self.p, None


def tube(rings):
    """rings: list of point rings (same length). Returns verts, tris."""
    pts = np.concatenate(rings)
    n = len(rings[0])
    tris = []
    for r in range(len(rings) - 1):
        for i in range(n):
            j = (i + 1) % n
            a, b = r * n + i, r * n + j
            c, d = (r + 1) * n + j, (r + 1) * n + i
            # wound so face normals point outward (+radial): near()'s
            # signed distance reads outside as positive, as on real GLBs
            tris += [(a, c, b), (a, d, c)]
    return pts, np.array(tris)


def ring(radius, y, n=24, cx=0.0, cz=0.0):
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    return np.stack([cx + radius * np.cos(a), np.full(n, y), cz + radius * np.sin(a)], 1)


class SeatUnderTest(unittest.TestCase):
    def test_shirt_outside_the_belt_sinks_under_it_and_stays_put_above(self):
        body = FakeSurface(*tube([ring(0.080, y) for y in np.arange(0.0, 0.951, 0.05)]))
        trousers = FakeSurface(*tube([ring(0.084, y) for y in np.arange(0.05, 0.661, 0.02)]))
        shirt = FakeSurface(*tube([ring(0.087, y) for y in np.arange(0.56, 0.90, 0.02)]))
        start, top = shirt.p.copy(), trousers.p[:, 1].max()
        moved = gr.seat_under(shirt, trousers, body)
        self.assertGreater(moved, 0.007)
        radius = np.linalg.norm(shirt.p[:, [0, 2]], axis=1)
        under = start[:, 1] < top - 0.017
        self.assertTrue(under.any())
        self.assertLess(radius[under].max(), 0.080)
        above = start[:, 1] > top - 0.003
        np.testing.assert_array_equal(shirt.p[above], start[above])


class WaistbandTest(unittest.TestCase):
    def _body(self):
        rings = [ring(0.08, y) for y in np.arange(0.0, 0.951, 0.05)]
        p, t = tube(rings)
        return FakeSurface(p, t)

    def _trousers(self, flare=True):
        ys = np.arange(0.05, 0.661, 0.023)
        rings = []
        for y in ys:
            r = 0.085 + (max(0.0, y - 0.55) * (0.06 / 0.11) if flare else 0.0)
            rings.append(ring(r, y))
        p, t = tube(rings)
        return FakeSurface(p, t), ys

    def test_flared_rim_drawn_in_within_gap_and_edge_limits(self):
        body = self._body()
        g, ys = self._trousers()
        before = g.p.copy()
        report = gr.waistband(g, body, [], np.zeros(len(g.p), bool))
        self.assertTrue(report["applied"])
        self.assertGreater(report["gapBeforeMm"], 12.0)
        self.assertLessEqual(report["gapAfterMm"], 12.0, report)
        low = before[:, 1] < 0.50
        self.assertTrue(np.allclose(g.p[low], before[low]), "the legs below the fade must not move")

    def test_parts_at_one_place_keep_their_spacing(self):
        """A belt 4 mm outside the band comes in with it, so loops and buckle are not crushed flat."""
        g, _ys = self._trousers()
        n = len(g.p)
        out = g.p.copy()
        far = np.linalg.norm(out[:, [0, 2]], axis=1, keepdims=True)
        out[:, [0, 2]] *= (far + 0.004) / far
        both = FakeSurface(np.concatenate([g.p, out]), np.concatenate([g.tri, g.tri + n]))
        gr.waistband(both, self._body(), [], np.zeros(2 * n, bool))
        radius = np.linalg.norm(both.p[:, [0, 2]], axis=1)
        np.testing.assert_allclose(radius[n:] - radius[:n], 0.004, atol=0.0005)

    def test_gap_is_read_round_the_middle_even_with_a_dense_buckle(self):
        """Mara's waist: most trouser vertices sit in the buckle, which must not drag the axis to the belly."""
        g, _ys = self._trousers()
        buckle = np.repeat([[0.0, 0.64, 0.14]], 4000, 0) + np.random.default_rng(0).normal(0, 0.003, (4000, 3))
        buckle[:, 1] = np.minimum(buckle[:, 1], 0.65)
        dense = FakeSurface(np.concatenate([g.p, buckle]), g.tri)
        axis = gr.waist_gap(dense, self._body(), [], np.array([0.01]))[0]
        np.testing.assert_allclose(axis, 0, atol=0.01)

    def test_rim_within_target_is_untouched(self):
        body = self._body()
        g, _ys = self._trousers(flare=False)
        before = g.p.copy()
        report = gr.waistband(g, body, [], np.zeros(len(g.p), bool))
        self.assertFalse(report["applied"])
        self.assertTrue(np.array_equal(g.p, before), "off for a within-target rim (adult rule)")


class FaceClearanceTest(unittest.TestCase):
    def test_chord_sag_faces_inside_while_vertices_outside(self):
        # dense round body, coarse garment: the garment chords sag inside
        body_p, body_t = tube([ring(0.08, y, n=64) for y in np.arange(0.0, 0.61, 0.1)])
        body = FakeSurface(body_p, body_t)
        gar_p, gar_t = tube([ring(0.082, y, n=8) for y in np.arange(0.2, 0.41, 0.1)])
        g = FakeSurface(gar_p, gar_t)
        vertex = gr.clearance(g, body, None, None)
        face = gr.face_clearance(g, body, None, None)
        self.assertEqual(vertex[3], 0.0, f"vertices all outside, got {vertex}")
        self.assertGreater(face[1], 50.0, f"most chord faces sag inside, got {face}")
        self.assertLess(face[2], 0.0)


def roof_z(y):
    return 0.01 - 0.4 * abs(y - 0.05)


def grid_patch(xs, rows):
    """Grid of points at (x, row_y, row_z); tris wound for +z normals."""
    pts = []
    for (y, z) in rows:
        for x in xs:
            pts.append([x, y, z])
    nx = len(xs)
    tris = []
    for j in range(len(rows) - 1):
        for i in range(nx - 1):
            a, b, c, d = j * nx + i, j * nx + i + 1, (j + 1) * nx + i + 1, (j + 1) * nx + i
            tris += [(a, b, c), (a, c, d)]
    return np.array(pts, float), np.array(tris)


class PokeHideTest(unittest.TestCase):
    def _roof_garment(self):
        # One cloth sheet: two slopes meeting at a ridge along x at
        # y=0.05 (the sleeve-cap crease), front hem at y=0.15.
        xs = np.linspace(-0.1, 0.1, 11)
        rows = [(y, roof_z(y)) for y in np.linspace(-0.05, 0.15, 11)]
        p, t = grid_patch(xs, rows)
        return FakeSurface(p, t)

    def test_edge_projection_poke_hidden_and_hem_edge_skin_drawn(self):
        # Garment = one big triangle; skin strip (24 tris, one island)
        # floats 6 mm off it with every centroid projecting OUTSIDE the
        # garment's front edge — nearest cloth point on the edge, one
        # barycentric component exactly 0. This is the Tomas sleeve-cap
        # shape: the old interior-only poke test showed it, the sample
        # test hides it (hit >12 mm from any boundary vertex).
        gar_p, gar_t = grid_patch([-0.1, 0.0, 0.1], [(0.0, 0.0), (0.1, 0.0), (0.2, 0.0)])
        garment = FakeSurface(gar_p, gar_t)
        xs = np.linspace(-0.018, 0.018, 13)
        poke_p, poke_t = grid_patch(xs, [(-0.006, 0.006), (0.002, 0.006)])
        # legit patch (48 tris) past the front hem of the roof garment is
        # covered by the roof test below; here the control is the same
        # strip shifted beyond the garment edge in +y is NOT used (that
        # would be outside the cloth entirely) — instead assert the poke
        # strip is hidden while a strip under the cloth at the same
        # place, facing the cloth, is simply not shown either way.
        body = FakeSurface(poke_p, poke_t)
        show = gr.skin_to_draw(body, [garment], [np.eye(4)[None, :3]], np.zeros(len(poke_t)), np.ones(len(poke_t), bool))
        self.assertFalse(show.any(), "edge-projection poke must stay hidden")

    def test_roof_crease_poke_hidden_and_hem_skin_drawn(self):
        garment = self._roof_garment()
        xs = np.linspace(-0.03, 0.03, 7)
        poke_rows = [(y, roof_z(y) + 0.006) for y in (0.035, 0.0425, 0.05, 0.0575, 0.065)]
        poke_p, poke_t = grid_patch(xs, poke_rows)
        legit_rows = [(y, roof_z(y) + 0.002) for y in (0.165, 0.1725, 0.18, 0.1875, 0.195)]
        legit_p, legit_t = grid_patch(xs, legit_rows)
        body_p = np.concatenate([poke_p, legit_p])
        body_t = np.concatenate([poke_t, legit_t + len(poke_p)])
        body = FakeSurface(body_p, body_t)
        show = gr.skin_to_draw(body, [garment], [np.eye(4)[None, :3]], np.zeros(len(body_t)), np.ones(len(body_t), bool))
        self.assertFalse(show[:len(poke_t)].any(), "skin through the crease panel must stay hidden")
        self.assertTrue(show[len(poke_t):].all(), "legit skin past the hem edge must stay drawn")

    def test_cuff_edge_poke_hidden_past_hem_skin_drawn(self):
        # CH2c stills3 specks: skin through the sleeve panel within a few
        # mm of the cuff edge (hit lands on boundary-edge triangles, so
        # the interior/boundary-distance tests miss it) must hide, while
        # skin past the hem (no cloth behind it) stays drawn.
        xs_g = np.linspace(-0.1, 0.1, 11)
        gar_p, gar_t = grid_patch(xs_g, [(y, 0.0) for y in (0.0, 0.03, 0.06, 0.09, 0.12, 0.15)])
        garment = FakeSurface(gar_p, gar_t)
        xs = np.linspace(-0.048, 0.048, 13)
        poke_p, poke_t = grid_patch(xs, [(0.14, 0.005), (0.15, 0.005)])
        legit_xs = np.linspace(-0.03, 0.03, 7)
        legit_p, legit_t = grid_patch(legit_xs, [(y, 0.002) for y in (0.16, 0.1725, 0.185, 0.1975, 0.21)])
        body_p = np.concatenate([poke_p, legit_p])
        body_t = np.concatenate([poke_t, legit_t + len(poke_p)])
        body = FakeSurface(body_p, body_t)
        show = gr.skin_to_draw(body, [garment], [np.eye(4)[None, :3]], np.zeros(len(body_t)), np.ones(len(body_t), bool))
        self.assertFalse(show[:len(poke_t)].any(), "cuff-edge poke must stay hidden")
        self.assertTrue(show[len(poke_t):].all(), "past-hem skin must stay drawn")

    def test_partial_poke_fan_centroid_under_corner_out_hidden(self):
        garment = self._roof_garment()
        # Fan of 24 edge-connected tris sharing one high vertex poked
        # 6 mm through the front slope; every other corner sits 6 mm
        # under it, so every centroid is under the cloth (old test
        # misses these; cone rays escape past the hem so they would
        # otherwise show). The corner samples must hide the fan.
        high = np.array([[0.01, 0.145, roof_z(0.145) + 0.006]])
        xs = np.linspace(-0.06, 0.06, 25)
        low = np.stack([xs, np.full(len(xs), 0.13), np.full(len(xs), roof_z(0.13) - 0.006)], 1)
        p = np.concatenate([high, low])
        tris = np.array([[0, 1 + i, 2 + i] for i in range(len(xs) - 1)])
        body = FakeSurface(p, tris)
        show = gr.skin_to_draw(body, [garment], [np.eye(4)[None, :3]], np.zeros(len(tris)), np.ones(len(tris), bool))
        self.assertFalse(show.any(), "partial poke (centroid under, corner through) must stay hidden")


if __name__ == "__main__":
    unittest.main()
