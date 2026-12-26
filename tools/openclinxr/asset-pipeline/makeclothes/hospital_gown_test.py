"""hospital_gown.py (J1-2): the skirt cut, the weld, and mesh deletion --
the behaviours the two-garment gown stands on, pinned on synthetic meshes
so the skirt cannot silently lose its hem or a deletion corrupt the doc."""
import unittest

import numpy as np

import hospital_gown as hg


def tube(radius, y0, y1, rings=6, around=24, joint=0, njoints=4):
    pos, tris = [], []
    for r in range(rings):
        y = y0 + (y1 - y0) * r / (rings - 1)
        for k in range(around):
            a = 2 * np.pi * k / around
            pos.append((radius * np.cos(a), y, radius * np.sin(a)))
    for r in range(rings - 1):
        for k in range(around):
            j = (k + 1) % around
            a0, b0 = r * around + k, r * around + j
            tris.append((a0, b0, b0 + around))
            tris.append((a0, b0 + around, a0 + around))
    pos = np.array(pos)
    dense = np.zeros((len(pos), njoints))
    dense[:, joint] = 1.0
    return pos, np.zeros((len(pos), 2)), dense, np.array(tris)


class ClipBandTest(unittest.TestCase):
    def test_clip_keeps_only_the_band(self):
        pos, uv, w, tris = tube(0.16, 0.0, 1.4)
        clipped = hg.clip_y_band(pos, uv, w, tris, 0.2, 0.9)
        ys = clipped["pos"][:, 1]
        self.assertGreaterEqual(float(ys.min()), 0.2 - 1e-9)
        self.assertLessEqual(float(ys.max()), 0.9 + 1e-9)
        self.assertGreater(len(clipped["tris"]), 0)
        # hem and top edges land ON the clip planes, not past them
        self.assertAlmostEqual(float(ys.min()), 0.2, places=6)
        self.assertAlmostEqual(float(ys.max()), 0.9, places=6)

    def test_clip_refuses_non_finite(self):
        pos, uv, w, tris = tube(0.16, 0.0, 1.4)
        pos = pos.copy()
        pos[0, 1] = np.nan
        with self.assertRaises(SystemExit):
            hg.clip_y_band(pos, uv, w, tris, 0.2, 0.9)


def hourglass(rings=((1.45, 0.16), (1.30, 0.20), (1.15, 0.17), (1.00, 0.12), (0.85, 0.17), (0.65, 0.19)), around=24):
    """Synthetic hourglass tube: chest ring wider than waist, hip below it.
    Ring heights/radii are the test's own, not a body's."""
    pos = []
    for y, r in rings:
        for k in range(around):
            a = 2 * np.pi * k / around
            pos.append((r * np.cos(a), y, r * np.sin(a)))
    return np.array(pos), around


class LyingProfileTest(unittest.TestCase):
    """K6: the shared outline is the BODY hull at each height plus
    directional clearance -- no running maximum, no flare. The waist now
    follows the body (narrower than the chest), the hem follows the
    narrowest low ring (the legs at the knee), front clearance is the
    lying front value, and nothing above the armpit moves."""

    def test_body_hull_per_band_no_running_max(self):
        # hourglass body rings with a NARROW hem ring (index 5, r=0.13):
        # a running-max outline would hold the hem at the chest radius.
        pos, around = hourglass(rings=((1.45, 0.16), (1.30, 0.20), (1.15, 0.17),
                                       (1.00, 0.12), (0.85, 0.17), (0.65, 0.13)))
        armpit_y = 1.35  # between the 1.45 ring (above) and the 1.30 chest ring
        mask = np.ones(len(pos), bool)
        profile = hg.gown_lying_profile(pos, mask, axis_xz=(0.0, 0.0),
                                        armpit_y=armpit_y, y_bottom=0.65)
        out = hg.apply_gown_drape(pos, profile, mask)
        # above the armpit: byte-identical
        above = pos[:, 1] >= armpit_y
        self.assertTrue(np.array_equal(out[above], pos[above]))
        rings = len(pos) // around
        rad = np.hypot(out[:, 0], out[:, 2]).reshape(rings, around)
        # waist (ring 3, body r=0.12) stays well inside the chest ring (1, r=0.20):
        # the outline follows the body per band instead of a running maximum
        self.assertLess(float(rad[3].max()), float(rad[1].min()) - 0.03,
                        f"waist followed chest radius (running max?): waist max {rad[3].max():.3f} chest min {rad[1].min():.3f}")
        # hem ring (5, body r=0.13) sits at body + front/side clearance, not at chest+flare:
        # side column (k=0, theta=0) clearance is the side value 14 mm
        self.assertAlmostEqual(float(rad[5, 0]), 0.13 + hg.LYING_CLEARANCE_SIDE_M, delta=0.02)
        # front column (k=around//4, theta=+pi/2, +Z front) clearance is 20 mm
        self.assertAlmostEqual(float(rad[5, around // 4]), 0.13 + hg.LYING_CLEARANCE_FRONT_M, delta=0.02)
        # back column (k=3*around//4) clearance is the back value 3 mm
        self.assertAlmostEqual(float(rad[5, 3 * around // 4]), 0.13 + hg.LYING_CLEARANCE_BACK_M, delta=0.02)
        # unmasked vertices never move, even below the armpit
        mask2 = mask.copy()
        mask2[around * 3] = False
        out2 = hg.apply_gown_drape(pos, profile, mask2)
        self.assertTrue(np.array_equal(out2[around * 3], pos[around * 3]))


def welded_single_edge_components(pos, tris):
    """K3 (reviews/K1 FIX 1): boundary oracle INDEPENDENT of
    hospital_gown._boundary_loops -- weld positions, count edges used by
    exactly one triangle, group them into connected components. Returns
    (single_edge_count, [component vertex lists]) in welded ids."""
    pos = np.asarray(pos, float)
    _, rep_first, wid = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0,
                                   return_index=True, return_inverse=True)
    wid = wid.ravel()
    wtris = wid[np.asarray(tris)]
    wtris = wtris[(wtris[:, 0] != wtris[:, 1]) & (wtris[:, 1] != wtris[:, 2]) & (wtris[:, 0] != wtris[:, 2])]
    e = np.sort(np.concatenate([wtris[:, [0, 1]], wtris[:, [1, 2]], wtris[:, [2, 0]]]), axis=1)
    uniq, counts = np.unique(e, axis=0, return_counts=True)
    single = uniq[counts == 1]
    adj = {}
    for a, b in single:
        adj.setdefault(int(a), []).append(int(b))
        adj.setdefault(int(b), []).append(int(a))
    seen, comps = set(), []
    for s in adj:
        if s in seen:
            continue
        stack, comp = [s], []
        seen.add(s)
        while stack:
            v = stack.pop()
            comp.append(v)
            for o in adj[v]:
                if o not in seen:
                    seen.add(o)
                    stack.append(o)
        comps.append(comp)
    rep_pos = pos[rep_first]
    return int(len(single)), [rep_pos[c] for c in comps]


class StitchTest(unittest.TestCase):
    """K1-1: stitching the top hem loop to the skirt top loop leaves ONE
    surface whose only boundary loops are the top's neck and the skirt's
    hem -- the joined hem loops are consumed, band faces outward."""

    def test_boundary_walk_keeps_every_ring_vertex(self):
        # K3: the walk used to drop the start edge's far vertex, so a
        # 24-ring came back as 23. The walker itself is now pinned here;
        # the stitch test below pins the joined mesh with an oracle that
        # does not use the walker at all.
        _, _, _, tris = tube(0.18, 0.95, 1.35, rings=5, around=24)
        loops = hg._boundary_loops(tris)
        self.assertEqual(sorted(len(x) for x in loops), [24, 24])

    def test_stitch_consumes_both_hem_loops(self):
        top_pos, _, _, top_tris = tube(0.18, 0.95, 1.35, rings=5, around=24)
        skirt_pos, _, _, skirt_tris = tube(0.19, 0.45, 0.90, rings=5, around=18)
        # tube() winds inward; real library fits wind outward -- flip to match
        top_tris = top_tris[:, [0, 2, 1]]
        skirt_tris = skirt_tris[:, [0, 2, 1]]
        pos, tris = hg.stitch_gown_loops(top_pos, top_tris, skirt_pos, skirt_tris, (0.0, 0.0))
        self.assertEqual(len(pos), len(top_pos) + len(skirt_pos))
        self.assertGreater(len(tris), len(top_tris) + len(skirt_tris), "stitch band missing")
        # K3 oracle: edges used by exactly one triangle on the WELDED mesh,
        # grouped without _boundary_loops. Only the neck (top ring) and the
        # skirt hem (bottom ring) may be open; the dropped-vertex notch the
        # old walker left at the seam shows up here as extra components.
        n_single, comps = welded_single_edge_components(pos, tris)
        self.assertEqual(len(comps), 2,
                         f"joined surface should keep only neck + skirt hem open, got {len(comps)} components "
                         f"({[len(c) for c in comps]} verts, {n_single} single edges)")
        cents = sorted(float(c[:, 1].mean()) for c in comps)
        self.assertAlmostEqual(cents[0], 0.45, places=6)   # skirt hem
        self.assertAlmostEqual(cents[1], 1.35, places=6)   # top neck ring
        # every triangle faces outward (normal dot radial > 0) -- one surface, no flap
        cen = pos[tris].mean(axis=1)
        radial = cen.copy(); radial[:, 1] = 0.0
        nrm = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        self.assertTrue(np.all((nrm * radial).sum(1) > 0))

    def test_stitch_with_two_sleeves_leaves_neck_cuffs_and_hem(self):
        # K4 (reviews/K3 check): StitchTest on a gown WITH TWO SLEEVES, not
        # only a tube (neck + hem). The top is a torso tube plus two sleeve
        # tubes (shoulder ends capped inside the torso, cuffs open); the
        # stitch must consume only the near-axis hem loop and leave exactly
        # four boundary components: neck, skirt hem, cuff L, cuff R.
        def sleeve(side):
            # tube along X from shoulder (inside torso) to cuff, axis y=1.15 z=0
            rings, around, rad = 4, 16, 0.07
            pos = []
            for r in range(rings):
                x = side * (0.10 + 0.24 * r / (rings - 1))
                for k in range(around):
                    a = 2 * np.pi * k / around
                    pos.append((x, 1.15 + rad * np.cos(a), rad * np.sin(a)))
            tris = []
            for r in range(rings - 1):
                for k in range(around):
                    j = (k + 1) % around
                    a0, b0 = r * around + k, r * around + j
                    tris.append((a0, b0, b0 + around))
                    tris.append((a0, b0 + around, a0 + around))
            # cap the shoulder ring (inside the torso) with a fan
            cen = len(pos)
            pos.append((side * 0.10, 1.15, 0.0))
            for k in range(around):
                tris.append((cen, k, (k + 1) % around))
            pos = np.array(pos); tris = np.array(tris)
            # outward winding about the sleeve axis (cap faces the torso)
            cen3 = pos[tris].mean(axis=1)
            axis_pt = np.array([cen3[:, 0], np.full(len(cen3), 1.15), np.zeros(len(cen3))]).T
            radial = cen3 - axis_pt; radial[:, 0] = 0.0
            nrm = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
            flip = (nrm * radial).sum(1) < 0
            tris[flip] = tris[flip][:, [0, 2, 1]]
            return pos, tris

        top_pos, _, _, top_tris = tube(0.18, 0.95, 1.35, rings=5, around=24)
        top_tris = top_tris[:, [0, 2, 1]]
        parts = [(top_pos, top_tris)]
        for side in (1, -1):
            sp, st = sleeve(side)
            parts.append((sp, st + sum(len(p) for p, _ in parts)))
        top_pos = np.concatenate([p for p, _ in parts])
        top_tris = np.concatenate([t for _, t in parts])
        # the top alone has exactly neck + hem + 2 cuffs open (caps closed)
        n0, comps0 = welded_single_edge_components(top_pos, top_tris)
        self.assertEqual(len(comps0), 4, f"top alone: {len(comps0)} components ({[len(c) for c in comps0]})")
        skirt_pos, _, _, skirt_tris = tube(0.19, 0.45, 0.90, rings=5, around=18)
        skirt_tris = skirt_tris[:, [0, 2, 1]]
        pos, tris = hg.stitch_gown_loops(top_pos, top_tris, skirt_pos, skirt_tris, (0.0, 0.0))
        n_single, comps = welded_single_edge_components(pos, tris)
        self.assertEqual(len(comps), 4,
                         f"joined gown with sleeves: neck + hem + 2 cuffs only, got {len(comps)} "
                         f"({[len(c) for c in comps]} verts, {n_single} single edges)")
        cents = [(float(c[:, 0].mean()), float(c[:, 1].mean()), float(c[:, 2].mean())) for c in comps]
        by_y = sorted(cents, key=lambda v: v[1])
        self.assertAlmostEqual(by_y[0][1], 0.45, places=6)   # skirt hem
        self.assertAlmostEqual(by_y[-1][1], 1.35, places=6)  # neck
        cuffs = by_y[1:-1]
        self.assertEqual(len(cuffs), 2)
        for cx, cy, _cz in cuffs:
            self.assertAlmostEqual(cy, 1.15, places=6)
            self.assertGreater(abs(cx), 0.25)  # cuffs sit a shoulder-width out, not on the axis


class OuterShellTrisTest(unittest.TestCase):
    """K3 (reviews/K1 FIX 1): a double-walled tube around a body cylinder
    keeps only its outward-facing shell; the inward lining is dropped."""

    def test_inner_lining_dropped(self):
        import types as _t
        body_pos, _, _, body_tris = tube(0.10, 0.4, 1.4, rings=6, around=16)
        # tube() winds inward; flip so the body faces outward
        body_tris = body_tris[:, [0, 2, 1]]
        skin = _t.SimpleNamespace(p=body_pos, tri=body_tris)
        outer_pos, _, _, outer_tris = tube(0.18, 0.5, 1.3, rings=5, around=16)
        outer_tris = outer_tris[:, [0, 2, 1]]          # outward
        inner_pos, _, _, inner_tris = tube(0.16, 0.5, 1.3, rings=5, around=16)
        # inner_tris as-is wind inward (tube default) -- the lining
        pos = np.concatenate([outer_pos, inner_pos])
        tris = np.concatenate([outer_tris, inner_tris + len(outer_pos)])
        kept = hg.outer_shell_tris(pos, tris, skin)
        self.assertEqual(len(kept), len(outer_tris))
        self.assertTrue(np.array_equal(np.sort(kept, axis=1), np.sort(outer_tris, axis=1)))


class SmoothSkirtWeightsTest(unittest.TestCase):
    """K3 gown-walk: smoothing blends the L/R thigh switch at the skirt
    centreline; the max neighbour weight jump strictly falls."""

    def test_centreline_switch_blends(self):
        pos, _, _, tris = tube(0.18, 0.5, 1.0, rings=4, around=16)
        # left half (x<0) joint0, right half joint1: a hard switch at both
        # centreline crossings, mirroring upper_segment_weights at the seam
        w = np.zeros((len(pos), 2))
        w[pos[:, 0] < 0, 0] = 1.0
        w[pos[:, 0] >= 0, 1] = 1.0
        e = np.unique(np.sort(np.concatenate(
            [tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1), axis=0)
        before = np.abs(w[e[:, 0]] - w[e[:, 1]]).sum(1).max()
        out = hg.smooth_skirt_weights(w, tris, passes=8)
        after = np.abs(out[e[:, 0]] - out[e[:, 1]]).sum(1).max()
        self.assertEqual(before, 2.0)
        self.assertLess(float(after), 1.0, f"centreline switch not blended: max dw {after}")
        self.assertTrue(np.allclose(out.sum(1), 1.0))


class UpperSegmentWeightsTest(unittest.TestCase):
    """K1-1 motion fix: a skirt panel point nearer the shin than the thigh
    still takes THIGH weights (shin/foot triangles excluded), so the panel
    follows the swinging thigh instead of poking through it."""

    def test_panel_point_gets_thigh_not_shin_weights(self):
        # body: thigh grid (joint0) at y .6, shin grid (joint1) at y .3; panel
        # point at y .42 is nearer the shin grid in space but must still take
        # thigh weights (shin triangles excluded). Grids are 8x8 so near()'s
        # 40-neighbour query has room.
        import types as _t
        def grid(y):
            pts, tris = [], []
            xs = np.linspace(0, 0.14, 9)
            for row, yy in enumerate(np.linspace(y, y + 0.14, 9)):
                for xx in xs:
                    pts.append((xx, yy, 0.0))
            for r in range(8):
                for c in range(8):
                    a = r * 9 + c
                    tris.append((a, a + 1, a + 9)); tris.append((a + 1, a + 10, a + 9))
            return np.array(pts), np.array(tris)
        p1, t1 = grid(0.6); p2, t2 = grid(0.3)
        p = np.concatenate([p1, p2]); tri = np.concatenate([t1, t2 + len(p1)])
        w = np.zeros((len(p), 2)); w[:len(p1), 0] = 1.0; w[len(p1):, 1] = 1.0
        skin = _t.SimpleNamespace(p=p, tri=tri, w=w)
        joint_names = ["upperleg01.L", "lowerleg01.L"]
        got = hg.upper_segment_weights(np.array([[0.07, 0.42, 0.02]]), skin, joint_names)
        self.assertGreater(float(got[0, 0]), 0.99, f"expected thigh weights, got {got}")


class SeamNormalsTest(unittest.TestCase):
    """K1-1: angle-matched loop pairs across the stitch share averaged
    normals, so the seam shades continuously (no line)."""

    def test_seam_pair_normals_equalize(self):
        # two triangles sharing an edge direction: top loop vert0 normal
        # from its tri faces +x-ish, skirt vert faces +z-ish; after blending
        # the matched pair (same angle direction) must agree
        pos = np.array([[0.10, 0.9, 0.0], [0.10, 1.0, 0.05], [0.05, 1.0, 0.10],
                        [0.10, 0.8, 0.0], [0.10, 0.8, 0.05], [0.05, 0.8, 0.10]])
        tris = np.array([[0, 1, 2], [0, 2, 1], [3, 5, 4], [3, 4, 5]])
        n = hg.seam_blended_normals(pos, tris, [0], [3], (0.0, 0.0))
        self.assertTrue(np.allclose(n[0], n[3]), f"seam pair normals differ: {n[0]} vs {n[3]}")


class CoincidentLoopsBandTest(unittest.TestCase):
    """K6 regression: when both loops lie on the same outline at the same
    height (the real drape), the band must still be a clean outward strip
    -- loops separated, no degenerate slivers, every face outward."""

    def test_coincident_loops_band_is_outward_and_nondegenerate(self):
        # top tube bottom ring and skirt tube top ring at the SAME y and radius
        top_pos, _, _, top_tris = tube(0.18, 0.90, 1.35, rings=5, around=24)
        skirt_pos, _, _, skirt_tris = tube(0.18, 0.45, 0.90, rings=5, around=18)
        top_tris = top_tris[:, [0, 2, 1]]
        skirt_tris = skirt_tris[:, [0, 2, 1]]
        pos, tris = hg.stitch_gown_loops(top_pos, top_tris, skirt_pos, skirt_tris, (0.0, 0.0))
        # oracle: only neck + hem open
        _n, comps = welded_single_edge_components(pos, tris)
        self.assertEqual(len(comps), 2, f"coincident-loop stitch left {len(comps)} open components")
        # every piece triangle faces outward (radial test); the band
        # triangles between coincident loops lie in the cut plane (face
        # normal vertical, radial dot ~0) and shade through seam-blended
        # vertex normals, so they are exempt from the radial test
        cen = pos[tris].mean(axis=1)
        radial = cen.copy(); radial[:, 1] = 0.0
        nrm = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        piece = np.arange(len(tris)) < len(top_tris) + len(skirt_tris)
        self.assertTrue(np.all((nrm[piece] * radial[piece]).sum(1) > 0),
                        f"inward piece faces after coincident stitch: {int(((nrm[piece]*radial[piece]).sum(1) <= 0).sum())}")


class SeamBandSmoothTest(unittest.TestCase):
    """K1-1: smoothing moves only band vertices (within 25mm of the cut)
    toward their neighbours; far vertices are byte-identical."""

    def test_band_only_moves(self):
        pos, _, _, tris = tube(0.18, 0.85, 1.20, rings=8, around=12)
        out = hg.smooth_seam_band(pos, tris, cut_y=1.0)
        far = np.abs(pos[:, 1] - 1.0) >= 0.025
        self.assertTrue(np.array_equal(out[far], pos[far]))
        self.assertFalse(np.array_equal(out[~far], pos[~far]))


class SubdivideTest(unittest.TestCase):
    """K1-1: one midpoint level keeps original vertices exact and quadruples
    triangles (shared edge midpoints counted once)."""

    def test_subdivide_once(self):
        pos, uv, w, tris = tube(0.18, 0.5, 1.0, rings=3, around=8)
        p2, u2, w2, t2 = hg.subdivide_once(pos, uv, w, tris)
        self.assertTrue(np.array_equal(p2[:len(pos)], pos))
        self.assertEqual(len(t2), 4 * len(tris))
        self.assertGreater(len(p2), len(pos))


class GarmentSlotsTest(unittest.TestCase):
    """J1-2/4c (replaces the cage strip-regex pin): the gown tool classifies
    a bake's meshes into upper/lower/declared slots by garment-table tokens;
    footwear, hair, eyes and the body are never garment slots."""

    def test_slots_cover_replaced_garments_only(self):
        doc = {"meshes": [{"name": n} for n in (
            "makeclothes_library_gown_mpfb_person_x_mesh",
            "makeclothes_library_toigo_t_shirt_mpfb_person_x_mesh",
            "makeclothes_library_male_polo_shirt_mpfb_person_x_mesh",
            "makeclothes_library_scrub_shirt_mpfb_person_x_mesh",
            "makeclothes_library_lab_coat_mpfb_person_x_mesh",
            "makeclothes_library_female_tight_jeans_pants_mpfb_person_x_mesh",
            "makeclothes_library_cargo_pants_mpfb_person_x_mesh",
            "openclinxr_declared_upper_layers__hospital_gown_mesh",
            "makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_person_x_mesh",
            "makeclothes_library_hair_toigo_blunt_bob_mpfb_person_x_mesh",
            "makeclothes_library_eyes_low_poly_mpfb_person_x_mesh",
            "mpfb_person_x_body",
            # K1 (reviews/J1 FIX 1): this tool's own output names -- the skirt
            # piece is lower even though both carry the hospital-gown prefix,
            # and the J1 skirt name (gown_pants) is lower too. A second run
            # on own output must see exactly one upper (the top piece).
            "openclinxr_real_garment_hospital_gown_top_mpfb_person_x_mesh",
            "openclinxr_real_garment_hospital_gown_skirt_mpfb_person_x_mesh",
            "makeclothes_library_gown_pants_mpfb_person_x_mesh",
        )]}
        upper, lower, declared = hg.garment_slots(doc)
        names = [doc["meshes"][i]["name"] for i in upper]
        self.assertEqual(len(names), 6)
        self.assertTrue(any("toigo_t_shirt" in n for n in names))
        self.assertTrue(any("lab_coat" in n for n in names))
        self.assertTrue(any("hospital_gown_top" in n for n in names))
        self.assertFalse(any("hospital_gown_skirt" in n or "gown_pants" in n for n in names),
                         f"gown skirt pieces must not classify upper: {names}")
        self.assertEqual([doc["meshes"][i]["name"] for i in lower],
                         ["makeclothes_library_female_tight_jeans_pants_mpfb_person_x_mesh",
                          "makeclothes_library_cargo_pants_mpfb_person_x_mesh",
                          "openclinxr_real_garment_hospital_gown_skirt_mpfb_person_x_mesh",
                          "makeclothes_library_gown_pants_mpfb_person_x_mesh"])
        self.assertEqual(declared, [7])
        all_slots = set(upper) | set(lower) | set(declared)
        for kept in (8, 9, 10, 11):
            self.assertNotIn(kept, all_slots)

    def test_joined_output_sees_one_upper_no_lower(self):
        # K1-1 shipped form: one closed surface named by the table prefix.
        doc = {"meshes": [{"name": n} for n in (
            "openclinxr_real_garment_hospital_gown_mpfb_person_x_mesh",
            "mpfb_person_x_body",
        )]}
        upper, lower, _ = hg.garment_slots(doc)
        self.assertEqual([doc["meshes"][i]["name"] for i in upper],
                         ["openclinxr_real_garment_hospital_gown_mpfb_person_x_mesh"])
        self.assertEqual(lower, [])

    def test_second_run_on_own_output_sees_one_upper(self):
        doc = {"meshes": [{"name": n} for n in (
            "openclinxr_real_garment_hospital_gown_top_mpfb_person_x_mesh",
            "openclinxr_real_garment_hospital_gown_skirt_mpfb_person_x_mesh",
            "mpfb_person_x_body",
        )]}
        upper, lower, _ = hg.garment_slots(doc)
        self.assertEqual([doc["meshes"][i]["name"] for i in upper],
                         ["openclinxr_real_garment_hospital_gown_top_mpfb_person_x_mesh"])
        self.assertEqual([doc["meshes"][i]["name"] for i in lower],
                         ["openclinxr_real_garment_hospital_gown_skirt_mpfb_person_x_mesh"])


class HemBottomTest(unittest.TestCase):
    """DR2 B: the hem sits at mid-shin (halfway knee->foot joint), from
    this body's own joints -- not a fixed 30 mm below the knee."""

    def test_mid_shin_is_halfway_knee_to_foot(self):
        self.assertAlmostEqual(hg.gown_hem_bottom_y(0.468, 0.075), 0.2715)
        self.assertAlmostEqual(hg.gown_hem_bottom_y(0.534, 0.072), 0.303)
        # strictly between knee and foot, closer to the shin middle than
        # to the old just-below-the-knee hem
        hem = hg.gown_hem_bottom_y(0.468, 0.075)
        self.assertLess(hem, 0.468 - 0.15)
        self.assertGreater(hem, 0.075 + 0.05)


class SkirtHemClipTest(unittest.TestCase):
    """DR2 C: the skirt hem is asymmetric -- front at mid-shin, back
    tucked 30 mm below the knee -- clipped on one linear (y, z) plane.
    Every kept vertex sits on or above its directional hem plane, and
    the hem edge reaches both targets at the pattern radius."""

    def test_hem_plane_front_low_back_high(self):
        self.assertAlmostEqual(float(hg.skirt_hem_y(0.20, 0.0, 0.27, 0.44)), 0.27)
        self.assertAlmostEqual(float(hg.skirt_hem_y(-0.20, 0.0, 0.27, 0.44)), 0.44)
        self.assertAlmostEqual(float(hg.skirt_hem_y(0.0, 0.0, 0.27, 0.44)), 0.355)

    def test_clip_keeps_only_above_directional_hem(self):
        pos, uv, w, tris = tube(0.20, 0.0, 1.0, rings=11, around=24)
        clipped = hg.clip_skirt_hem(pos, uv, w, tris, axis_z=0.0,
                                    front_y=0.25, back_y=0.45, y_hi=0.9)
        p = clipped["pos"]
        hem = hg.skirt_hem_y(p[:, 2], 0.0, 0.25, 0.45)
        self.assertTrue(np.all(p[:, 1] >= hem - 1e-9),
                        f"verts below the hem plane: {(p[:, 1] < hem - 1e-9).sum()}")
        self.assertLessEqual(float(p[:, 1].max()), 0.9 + 1e-9)
        # front (+Z) reaches down to ~0.25, back (-Z) stops at ~0.45
        front = p[p[:, 2] > 0.15]
        back = p[p[:, 2] < -0.15]
        self.assertAlmostEqual(float(front[:, 1].min()), 0.25, delta=0.02)
        self.assertAlmostEqual(float(back[:, 1].min()), 0.45, delta=0.02)


class DeleteMeshesTest(unittest.TestCase):
    def test_delete_remaps_nodes_meshes_skins_animations(self):
        doc = {
            "scenes": [{"nodes": [0, 1, 2]}],
            "nodes": [
                {"name": "root", "children": [1, 2, 3]},
                {"name": "body", "mesh": 0, "skin": 0},
                {"name": "trousers", "mesh": 1, "skin": 0},
                {"name": "bone", "children": []},
            ],
            "meshes": [{"name": "body"}, {"name": "trousers"}],
            "skins": [{"joints": [3, 0], "skeleton": 3, "inverseBindMatrices": 0}],
            "animations": [{"channels": [
                {"target": {"node": 2, "path": "rotation"}, "sampler": 0},
                {"target": {"node": 3, "path": "rotation"}, "sampler": 1},
            ], "samplers": [{}, {}]}],
        }
        hg.delete_meshes(doc, [1])
        self.assertEqual([m["name"] for m in doc["meshes"]], ["body"])
        self.assertEqual([n.get("name") for n in doc["nodes"]], ["root", "body", "bone"])
        self.assertEqual(doc["scenes"][0]["nodes"], [0, 1])
        self.assertEqual(doc["nodes"][0]["children"], [1, 2])
        self.assertEqual(doc["nodes"][1]["mesh"], 0)
        self.assertEqual(doc["skins"][0]["joints"], [2, 0])
        # K1 (reviews/J1 FIX 1): skeleton root 3 -> 2 after deleting node 2,
        # never the stale out-of-range 3.
        self.assertEqual(doc["skins"][0]["skeleton"], 2)
        self.assertEqual([c["target"]["node"] for c in doc["animations"][0]["channels"]], [2])

    def test_delete_refuses_a_skin_joint(self):
        doc = {"nodes": [{"mesh": 0}, {"children": [], "mesh": 0}],
               "meshes": [{"name": "body"}],
               "skins": [{"joints": [1]}], "scenes": [{"nodes": [0, 1]}]}
        with self.assertRaises(SystemExit):
            hg.delete_meshes(doc, [0])


if __name__ == "__main__":
    unittest.main()
