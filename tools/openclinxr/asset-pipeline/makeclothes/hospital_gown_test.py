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
        )]}
        upper, lower, declared = hg.garment_slots(doc)
        names = [doc["meshes"][i]["name"] for i in upper]
        self.assertEqual(len(names), 5)
        self.assertTrue(any("toigo_t_shirt" in n for n in names))
        self.assertTrue(any("lab_coat" in n for n in names))
        self.assertEqual([doc["meshes"][i]["name"] for i in lower],
                         ["makeclothes_library_female_tight_jeans_pants_mpfb_person_x_mesh",
                          "makeclothes_library_cargo_pants_mpfb_person_x_mesh"])
        self.assertEqual(declared, [7])
        all_slots = set(upper) | set(lower) | set(declared)
        for kept in (8, 9, 10, 11):
            self.assertNotIn(kept, all_slots)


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
            "skins": [{"joints": [3, 0], "inverseBindMatrices": 0}],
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
        self.assertEqual([c["target"]["node"] for c in doc["animations"][0]["channels"]], [2])

    def test_delete_refuses_a_skin_joint(self):
        doc = {"nodes": [{"mesh": 0}, {"children": [], "mesh": 0}],
               "meshes": [{"name": "body"}],
               "skins": [{"joints": [1]}], "scenes": [{"nodes": [0, 1]}]}
        with self.assertRaises(SystemExit):
            hg.delete_meshes(doc, [0])


if __name__ == "__main__":
    unittest.main()
