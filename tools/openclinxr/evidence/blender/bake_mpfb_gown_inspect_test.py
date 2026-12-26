"""K1 (reviews/J1 FIX 4): the legacy gown wrapper's hide-mask helpers,
restored after J1 deleted them with the cage. Behaviour on fakes (no bpy):
stale hidden polys return to skin and slots drop; head/jaw-dominant polys
leave the hide mask while spine-dominant polys stay."""

import types
import unittest

import bake_mpfb_gown_inspect as bg


class _Mat:
    def __init__(self, name):
        self.name = name


class _FakeBody:
    def __init__(self, materials, poly_mats):
        self.data = types.SimpleNamespace(
            materials=list(materials),
            polygons=[types.SimpleNamespace(material_index=i) for i in poly_mats],
        )


class ClearStaleHideTest(unittest.TestCase):
    def test_hidden_polys_return_to_skin_and_slots_drop(self):
        body = _FakeBody(
            [_Mat("mpfb_skin_x"), _Mat("openclinxr_hidden_lower_x"), _Mat("mpfb_skin_y")],
            [1, 0, 1, 2],
        )
        rep = bg._clear_stale_body_hide_materials(body)
        self.assertEqual(rep, {"clearedPolygons": 2, "droppedSlots": 1})
        # hidden slot gone; the two cleared polys now sit on the skin slot
        self.assertEqual([m.name for m in body.data.materials], ["mpfb_skin_x", "mpfb_skin_y"])
        self.assertEqual([p.material_index for p in body.data.polygons], [0, 0, 0, 1])

    def test_no_stale_hidden_materials_is_a_noop(self):
        body = _FakeBody([_Mat("mpfb_skin_x")], [0, 0])
        rep = bg._clear_stale_body_hide_materials(body)
        self.assertEqual(rep, {"clearedPolygons": 0, "droppedSlots": 0})


class _FakeHeadBody:
    """vertex_groups[0]=head, [1]=spine01; vertex i carries one group entry."""

    def __init__(self):
        self.vertex_groups = [_Mat("head"), _Mat("spine01")]
        groups = [(0, 1.0), (0, 1.0), (0, 1.0), (1, 1.0), (1, 1.0), (1, 1.0)]
        self.data = types.SimpleNamespace(
            vertices=[types.SimpleNamespace(groups=[types.SimpleNamespace(group=g, weight=w)])
                      for g, w in groups],
            polygons=[
                types.SimpleNamespace(vertices=[0, 1, 2]),  # head-dominant tri
                types.SimpleNamespace(vertices=[3, 4, 5]),  # spine-dominant tri
            ],
        )


class ClipHideMaskOffHeadJawTest(unittest.TestCase):
    def test_head_poly_leaves_mask_spine_poly_stays(self):
        import numpy as np

        mask, removed = bg._clip_hide_mask_off_head_jaw(np.array([True, True]), _FakeHeadBody())
        self.assertEqual(mask.tolist(), [False, True])
        self.assertEqual(removed, 1)

    def test_empty_mask_is_unchanged(self):
        import numpy as np

        mask, removed = bg._clip_hide_mask_off_head_jaw(np.array([False, False]), _FakeHeadBody())
        self.assertEqual(mask.tolist(), [False, False])
        self.assertEqual(removed, 0)


class IsHeadPolyTest(unittest.TestCase):
    """K4 (reviews/K3 check): _is_head_poly itself, on a fake body shaped
    like the real one (vertex_groups + per-vertex group entries). K3's
    SkinTexelHolesTest passed a hand-built protected rectangle and never
    ran the classifier."""

    def _body(self):
        groups = [_Mat("head"), _Mat("spine01"), _Mat("oris01"), _Mat("eye.L"), _Mat("neck01")]
        # verts: 0-2 head-dominant, 3-5 spine-dominant, 6-8 oris-dominant,
        # 9-11 eye-dominant, 12-14 neck-dominant, 15-17 mixed (head wins on
        # summed weights: 2 verts head 0.9 + 1 vert neck 1.0 -> head 1.8)
        per_vert = [(0, 1.0)] * 3 + [(1, 1.0)] * 3 + [(2, 1.0)] * 3 + [(3, 1.0)] * 3 + [(4, 1.0)] * 3 \
            + [(0, 0.9), (0, 0.9), (4, 1.0)]
        body = types.SimpleNamespace(
            vertex_groups=groups,
            data=types.SimpleNamespace(
                vertices=[types.SimpleNamespace(groups=[types.SimpleNamespace(group=g, weight=w)])
                          for g, w in per_vert],
                polygons=[types.SimpleNamespace(vertices=list(range(i, i + 3))) for i in range(0, 18, 3)],
            ),
        )
        return body, [g.name.lower() for g in groups]

    def test_head_oris_eye_polys_are_head_spine_neck_are_not(self):
        body, names = self._body()
        got = [bg._is_head_poly(body, p, names) for p in body.data.polygons]
        self.assertEqual(got, [True, False, True, True, False, True])

    def test_no_groups_is_false(self):
        body, _ = self._body()
        self.assertFalse(bg._is_head_poly(body, body.data.polygons[0], []))

    def test_dilated_head_raster_protects_rim_texels(self):
        # K4: a black texel just outside the lattice head raster (mouth
        # rim) is protected once the raster is dilated by 4, while a far
        # leg hole is still filled.
        import numpy as np

        px = np.zeros((24, 24, 4)); px[:, :, 3] = 1.0
        covered = np.zeros((24, 24), bool); covered[9:16, 8:15] = True
        px[covered] = (0.6, 0.4, 0.3, 1.0)
        head = np.zeros((24, 24), bool); head[11:13, 11:13] = True
        px[11, 13] = (0.0, 0.0, 0.0, 1.0)   # mouth rim texel just outside the raster
        px[9, 8] = (0.0, 0.0, 0.0, 1.0)     # leg hole, far from head raster
        bare, _ = bg._skin_texel_holes(px, covered, protected=head, dilation=8)
        self.assertTrue(bare[11, 13], "undilated raster leaves the rim texel a hole (K3 defect)")
        dilated, _ = bg._skin_texel_holes(px, covered, protected=bg._dilate_no_wrap(head, 4), dilation=8)
        self.assertFalse(dilated[11, 13], "mouth rim texel protected by the 4px dilation")
        self.assertTrue(dilated[9, 8], "leg hole still filled")


class UvTriangleInsideTest(unittest.TestCase):
    """K4: the UV raster edge tests themselves. The shipped d2 used a
    mixed origin, so the rasterised region was not the triangle (real
    legacy covered 482812 vs 557018 correct). Pin the helper against an
    independent point-in-triangle computation on seeded triangles."""

    def test_matches_independent_barycentric(self):
        import numpy as np

        rng = np.random.default_rng(41)
        for _ in range(40):
            tri = rng.uniform(0, 40, size=(3, 2))
            inside, y0, x0 = bg._uv_triangle_inside(tri, 48, 48)
            if inside.size == 0:
                continue
            # independent: barycentric signs via cross products per texel
            (ax, ay), (bx, by), (cx, cy) = tri
            want = np.zeros((48, 48), bool)
            for yy in range(48):
                for xx in range(48):
                    c0 = (bx - ax) * (yy - ay) - (xx - ax) * (by - ay)
                    c1 = (cx - bx) * (yy - by) - (xx - bx) * (cy - by)
                    c2 = (ax - cx) * (yy - cy) - (xx - cx) * (ay - cy)
                    want[yy, xx] = (c0 >= 0 and c1 >= 0 and c2 >= 0) or (c0 <= 0 and c1 <= 0 and c2 <= 0)
            got = np.zeros((48, 48), bool)
            got[y0:y0 + inside.shape[0], x0:x0 + inside.shape[1]] = inside
            self.assertTrue(np.array_equal(got, want), f"tri={tri.tolist()}")

    def test_specific_texels_of_a_sloped_triangle(self):
        import numpy as np

        # v0=(1,1) v1=(11,2) v2=(2,9): texels the slipped d2 misjudged
        # are pinned by the independent computation above; here the
        # vertices and centroid must be inside, far corners outside.
        inside, y0, x0 = bg._uv_triangle_inside(np.array([[1., 1], [11, 2], [2, 9]]), 16, 16)
        got = np.zeros((16, 16), bool)
        got[y0:y0 + inside.shape[0], x0:x0 + inside.shape[1]] = inside
        self.assertTrue(got[1, 1] and got[2, 11] and got[9, 2])
        self.assertTrue(got[4, 4])   # near centroid ((1+11+2)/3, (1+2+9)/3) = (4.7, 4)
        self.assertFalse(got[0, 0] or got[15, 15] or got[9, 11])


class SkinTexelHolesTest(unittest.TestCase):
    """K3 (reviews/K1 FIX 2): texel dilation must not wrap round the atlas
    edge, and authored-black mouth/nostril/eye texels (protected =
    rasterized from head polys) must be kept exactly as they were, while
    covered-but-unbaked black on the legs IS filled."""

    def _atlas(self):
        import numpy as np

        px = np.zeros((24, 24, 4))          # black background
        px[:, :, 3] = 1.0
        covered = np.zeros((24, 24), bool)
        covered[9:16, 8:15] = True           # one skin island, >8px from every border texel below
        px[covered] = (0.6, 0.4, 0.3, 1.0)    # skin
        px[11:13, 11:13] = (0.0, 0.0, 0.0, 1.0)  # mouth: covered, black, authored
        covered[12, 0] = True                 # island texel on the left border
        px[12, 0] = (0.6, 0.4, 0.3, 1.0)
        px[12, 2] = (0.0, 0.0, 0.0, 1.0)      # unbaked hole just outside coverage (thin-island miss)
        px[12, 23] = (0.0, 0.0, 0.0, 1.0)     # 1px across the wrap from col 0; 9px from the island
        px[9, 8] = (0.0, 0.0, 0.0, 1.0)       # covered interior unbaked hole (leg): filled
        protected = np.zeros((24, 24), bool)
        protected[10:14, 10:14] = True        # head raster around the mouth
        return px, covered, protected

    def test_protected_mouth_texels_are_not_holes(self):
        px, covered, protected = self._atlas()
        holes, black = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertTrue(black[11, 11])
        self.assertFalse(holes[11:13, 11:13].any(), "mouth texels (protected) must be kept")

    def test_covered_unbaked_leg_texels_are_holes(self):
        px, covered, protected = self._atlas()
        holes, _ = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertTrue(holes[9, 8], "covered black OUTSIDE the head raster is an unbaked hole")

    def test_dilation_does_not_wrap_the_atlas(self):
        px, covered, protected = self._atlas()
        holes, _ = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertFalse(holes[12, 23], "roll-wrap would paint the opposite border")

    def test_uncovered_black_near_coverage_is_a_hole(self):
        px, covered, protected = self._atlas()
        holes, _ = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertTrue(holes[12, 2])
        self.assertFalse(holes[0, 0], "far black background is not a hole")

    def test_fill_paints_holes_and_keeps_mouth(self):
        import numpy as np

        px, covered, protected = self._atlas()
        holes, black = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        ring = covered & ~black
        fill = np.median(px[ring][:, :3], axis=0)
        out = px.copy()
        out[holes, :3] = fill
        self.assertTrue(np.allclose(out[12, 2, :3], fill))
        self.assertTrue(np.allclose(out[9, 8, :3], fill), "leg hole must be filled")
        self.assertTrue(np.allclose(out[11, 11, :3], (0.0, 0.0, 0.0)), "mouth must stay authored black")
        self.assertTrue(np.allclose(out[12, 23, :3], (0.0, 0.0, 0.0)))


class IsHeadPolyRealMeshTest(unittest.TestCase):
    """K5: _is_head_poly on a REAL body mesh (the shipped Aisha GLB):
    a head-dominant triangle classifies head, a thigh-dominant one does
    not. The fake-body tests above pin the rule; this pins it against the
    real joint names, weights and triangles the legacy bake runs on."""

    def test_real_body_mesh_head_and_thigh_polys(self):
        import sys
        from pathlib import Path

        import numpy as np

        repo = Path(__file__).resolve().parents[4]
        makeclothes = repo / "tools/openclinxr/asset-pipeline/makeclothes"
        if str(makeclothes) not in sys.path:
            sys.path.insert(0, str(makeclothes))
        from glb_index_io import decode, read_glb

        glb = repo / "apps/ui-xr/public/generated-humanoids/mpfb-ob-patient-aisha.glb"
        doc, blob = read_glb(str(glb))
        body_mesh = next(m for m in doc["meshes"] if m.get("name", "").endswith("_body"))
        node = next(
            n for n in doc["nodes"]
            if n.get("mesh") is not None and doc["meshes"][n["mesh"]] is body_mesh
        )
        skin = doc["skins"][node["skin"]]
        joint_names = [doc["nodes"][j].get("name", "") for j in skin["joints"]]

        joints_l, weights_l, tris_l = [], [], []
        at = 0
        for prim in body_mesh["primitives"]:
            a = prim["attributes"]
            q = decode(doc, blob, a["POSITION"]).astype(float)
            tris_l.append(decode(doc, blob, prim["indices"]).reshape(-1, 3).astype(int) + at)
            at += len(q)
            joints_l.append(decode(doc, blob, a["JOINTS_0"]).astype(int))
            weights_l.append(decode(doc, blob, a["WEIGHTS_0"]).astype(float))
        joints = np.concatenate(joints_l)
        weights = np.concatenate(weights_l)
        tris = np.concatenate(tris_l)

        vertices = [
            types.SimpleNamespace(groups=[
                types.SimpleNamespace(group=int(joints[vi, k]), weight=float(weights[vi, k]))
                for k in range(4) if weights[vi, k] > 0
            ])
            for vi in range(len(joints))
        ]
        body = types.SimpleNamespace(
            data=types.SimpleNamespace(
                vertices=vertices,
                polygons=[types.SimpleNamespace(vertices=[int(x) for x in t]) for t in tris],
            )
        )
        names = [n.lower() for n in joint_names]

        def dominant(t):
            totals = {}
            for vi in t:
                for k in range(4):
                    w = float(weights[vi, k])
                    if w > 0:
                        nm = joint_names[int(joints[vi, k])].lower()
                        totals[nm] = totals.get(nm, 0.0) + w
            return max(totals, key=totals.get) if totals else ""

        head_idx = next(i for i, t in enumerate(tris) if dominant(t) in ("head", "jaw"))
        thigh_idx = next(i for i, t in enumerate(tris) if dominant(t).startswith("upperleg"))
        self.assertTrue(bg._is_head_poly(body, body.data.polygons[head_idx], names),
                        f"real head-dominant tri classified not-head (joint {dominant(tris[head_idx])})")
        self.assertFalse(bg._is_head_poly(body, body.data.polygons[thigh_idx], names),
                         f"real thigh-dominant tri classified head (joint {dominant(tris[thigh_idx])})")


if __name__ == "__main__":
    unittest.main()
