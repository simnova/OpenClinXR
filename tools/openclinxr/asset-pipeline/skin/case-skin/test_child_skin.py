#!/usr/bin/env python3
"""child-skin tests: refusal, synthetic mask/flat checks, shipped GLB contract.

Run:  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/test_child_skin.py -v
(same style as test_case_skin.py: every test is a TestCase method.)
"""
from __future__ import annotations

import hashlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import child_skin as CS  # noqa: E402
import embed_skin_glb as EMBED  # noqa: E402

SHIPPED = Path("apps/ui-xr/public/generated-humanoids/mpfb-peds-patient-child.glb")
SHIPPED_SIDECAR = Path("apps/ui-xr/public/generated-humanoids/mpfb-peds-patient-child.provenance.json")
MAYA_PHENOTYPE = {"age": 8, "skin_tone": "warm_light_child", "gender_presentation": "child",
                  "hair_color": "light_brown", "flush": 0.05, "age_wrinkle": 0.04}


def run_cli(argv: list[str]) -> None:
    saved = sys.argv
    sys.argv = ["child_skin.py", *argv]
    try:
        CS.main()
    finally:
        sys.argv = saved


def synth_doc() -> tuple[dict, bytes]:
    """Minimal in-memory GLB doc: 5x5 head-weighted grid plus one garment tri above the left half."""
    gx, gy = np.meshgrid(np.linspace(-0.05, 0.05, 5), np.linspace(1.0, 1.2, 5))
    pos = np.stack([gx.ravel(), gy.ravel(), np.zeros(25)], 1).astype(np.float32)
    nrm = np.tile([0.0, 0.0, 1.0], (25, 1)).astype(np.float32)
    uv = np.stack([(gx.ravel() + 0.05) / 0.1, (gy.ravel() - 1.0) / 0.2], 1).astype(np.float32)
    tris = []
    for j in range(4):
        for i in range(4):
            a, b, c, d = j * 5 + i, j * 5 + i + 1, (j + 1) * 5 + i, (j + 1) * 5 + i + 1
            tris += [(a, b, c), (b, d, c)]
    idx = np.array(tris, np.uint16).ravel()
    joints = np.zeros((25, 4), np.uint8)
    weights = np.zeros((25, 4), np.float32)
    weights[:, 0] = 1.0
    gpos = np.array([[0.05, 1.0, 0.01], [0.05, 1.2, 0.01], [-0.02, 1.2, 0.01]], np.float32)
    bindata = pos.tobytes() + nrm.tobytes() + uv.tobytes() + joints.tobytes() \
        + weights.tobytes() + idx.tobytes() + gpos.tobytes() + np.array([0, 1, 2], np.uint16).tobytes()
    off = 0

    def bv(n: int) -> dict:
        nonlocal off
        v = {"buffer": 0, "byteOffset": off, "byteLength": n}
        off += n
        return v

    views = [bv(pos.nbytes), bv(nrm.nbytes), bv(uv.nbytes), bv(joints.nbytes),
             bv(weights.nbytes), bv(idx.nbytes), bv(gpos.nbytes), bv(6)]
    doc = {
        "materials": [{"name": "mpfb_skin_test",
                       "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}],
        "textures": [{"source": 0, "sampler": 0}],
        "images": [{"name": "skin-albedo", "mimeType": "image/png", "bufferView": 8}],
        "samplers": [{}],
        "meshes": [
            {"name": "mpfb_test_body", "primitives": [{"material": 0, "indices": 5,
                                                      "attributes": {"POSITION": 0, "NORMAL": 1,
                                                                     "TEXCOORD_0": 2, "JOINTS_0": 3,
                                                                     "WEIGHTS_0": 4}}]},
            {"name": "makeclothes_library_cargo_pants_test_mesh",
             "primitives": [{"indices": 7, "attributes": {"POSITION": 6}}]}],
        "nodes": [{"name": "head"}, {"name": "neck01"}],
        "skins": [{"joints": [0, 1]}],
        "bufferViews": views + [{"buffer": 0, "byteOffset": off, "byteLength": 4}],
        "buffers": [{"byteLength": off + 4}],
        "accessors": [
            {"type": "VEC3", "componentType": 5126, "count": 25, "bufferView": 0},
            {"type": "VEC3", "componentType": 5126, "count": 25, "bufferView": 1},
            {"type": "VEC2", "componentType": 5126, "count": 25, "bufferView": 2},
            {"type": "VEC4", "componentType": 5121, "count": 25, "bufferView": 3},
            {"type": "VEC4", "componentType": 5126, "count": 25, "bufferView": 4},
            {"type": "SCALAR", "componentType": 5123, "count": 96, "bufferView": 5},
            {"type": "VEC3", "componentType": 5126, "count": 3, "bufferView": 6},
            {"type": "SCALAR", "componentType": 5123, "count": 3, "bufferView": 7},
        ],
        "animations": [],
    }
    return doc, bindata


class ChildSkinTest(unittest.TestCase):
    def test_refuses_other_names_and_writes_nothing(self):
        for base in ("mpfb-peds-nurse-kevin", "mpfb-peds-parent-aisha",
                     "mpfb-clinical-nurse-adult", "mpfb-street-adult-male"):
            with tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp) / "out.glb"
                with self.assertRaises(SystemExit, msg=base):
                    run_cli(["--glb", str(Path(tmp) / f"{base}.glb"), "--out", str(out)])
                self.assertFalse(out.exists(), f"refusal wrote {base}")

    def test_refuses_single_provenance_flag(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit):
                run_cli(["--glb", str(SHIPPED), "--out", str(Path(tmp) / "o.glb"),
                         "--provenance", str(SHIPPED_SIDECAR)])

    def test_ray_covered_synthetic(self):
        pos = np.array([[0.0, 0.0, 0.0], [5.0, 5.0, 5.0]])
        nrm = np.array([[0.0, 0.0, 1.0], [0.0, 0.0, 1.0]])
        tris = np.array([[[-0.01, -0.01, 0.01], [0.01, -0.01, 0.01], [0.0, 0.01, 0.01]]])
        hit = CS.ray_covered(pos, nrm, tris)
        self.assertEqual(hit.tolist(), [True, False])

    def test_weld_and_smooth_ring(self):
        wids = CS.weld_ids(np.array([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]))
        self.assertEqual(wids[0], wids[1])
        self.assertNotEqual(wids[0], wids[2])
        eu = np.array([[wids[0], wids[2]]])
        deg = np.array([1, 1])
        out = CS.smooth_on_mesh(np.array([1.0, 1.0, 0.0]), wids, eu, deg, 1)
        self.assertGreater(out[2], 0.0)
        self.assertLess(out[2], 1.0)

    def test_flat_outside_mask_synthetic(self):
        doc, bind = synth_doc()
        f = CS.compute_fields(doc, bind)
        self.assertGreater(int(f["cand"].sum()), 0)
        u8, W, island, mask, ring = CS.build_albedo(f)
        self.assertTrue(mask.any())
        flat = ~(mask | ring)
        self.assertTrue(flat.any())
        np.testing.assert_array_equal(
            np.unique(u8[flat].reshape(-1, 3), axis=0), np.array([list(CS.BASE_RGB)], np.uint8))
        self.assertGreater(float(u8[mask].astype(float).std()), 0.0)
        again, *_ = CS.build_albedo(f)
        np.testing.assert_array_equal(u8, again)

    def test_split_skin_primitives_merge_to_one_surface(self):
        """A body split into two skin primitives over one vertex set gives the single-primitive fields."""
        doc, bind = synth_doc()
        whole = CS.compute_fields(doc, bind)
        split = json.loads(json.dumps(doc))
        n = len(split["accessors"])
        split["accessors"] += [
            {"type": "SCALAR", "componentType": 5123, "count": 48, "bufferView": 5},
            {"type": "SCALAR", "componentType": 5123, "count": 48, "bufferView": 5, "byteOffset": 96}]
        p0 = split["meshes"][0]["primitives"][0]
        split["meshes"][0]["primitives"] = [dict(p0, indices=n), dict(p0, indices=n + 1)]
        self.assertEqual(len(CS.body_prim(split)[1]), 2)
        parts = CS.compute_fields(split, bind)
        np.testing.assert_array_equal(parts["idx"], whole["idx"])
        np.testing.assert_array_equal(parts["w"], whole["w"])
        np.testing.assert_array_equal(parts["lab"], whole["lab"])

    def test_shipped_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "mpfb-peds-patient-child.glb"
            guide = Path(tmp) / "guide"
            sidecar = Path(tmp) / "child.provenance.json"
            run_cli(["--glb", str(SHIPPED), "--out", str(out),
                     "--guide", str(guide),
                     "--provenance", str(SHIPPED_SIDECAR),
                     "--output-provenance", str(sidecar)])
            self.assertTrue(out.is_file())
            before, before_bin = EMBED.read_glb(SHIPPED)
            after, after_bin = EMBED.read_glb(out)
            for k in ("accessors", "meshes", "animations"):
                self.assertEqual(json.dumps(after.get(k), sort_keys=True),
                                 json.dumps(before.get(k), sort_keys=True), f"{k} changed")
            _, _, before_mid = CS.body_prim(before)
            _, _, after_mid = CS.body_prim(after)
            self.assertEqual(before_mid, after_mid)
            for i, m in enumerate(after.get("materials", [])):
                if i != after_mid:
                    self.assertEqual(m, before["materials"][i], f"material {i} changed")
            mat = EMBED.skin_material(after)
            self.assertAlmostEqual(mat["pbrMetallicRoughness"]["roughnessFactor"], CS.ROUGHNESS)
            self.assertEqual(mat["pbrMetallicRoughness"].get("metallicFactor"), 0.0)
            self.assertNotIn("normalTexture", mat)
            self.assertNotIn("metallicRoughnessTexture", mat.get("pbrMetallicRoughness", {}))
            shade = mat["extensions"]["OPENCLINXR_skin_shade"]
            self.assertEqual(shade["detailNormalStrength"], 0)
            self.assertEqual(shade["bodyDetailNormalStrength"], 0)
            self.assertIn("curvatureTexture", shade)
            tex = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
            img = after["images"][after["textures"][tex]["source"]]
            raw = EMBED.view_bytes(after, after_bin, img["bufferView"])
            im = Image.open(io.BytesIO(raw))
            self.assertEqual((im.size, im.mode), ((CS.SIZE, CS.SIZE), "RGB"))
            skin_src = before["textures"][before["materials"][before_mid][
                "pbrMetallicRoughness"]["baseColorTexture"]["index"]]["source"]
            for i, im2 in enumerate(before["images"]):
                if im2.get("bufferView") is None or i == skin_src:
                    continue
                self.assertEqual(EMBED.view_bytes(after, after_bin,
                                                 after["images"][i]["bufferView"]),
                                 EMBED.view_bytes(before, before_bin, im2["bufferView"]),
                                 f"image {i} changed")
            # map-level determinism: rebuilding gives the same PNG bytes
            f = CS.compute_fields(before, before_bin)
            u8b, W, island, mask, ring = CS.build_albedo(f)
            self.assertEqual(EMBED.png_bytes(Image.fromarray(u8b)), raw)
            u8 = np.asarray(im)
            np.testing.assert_array_equal(u8, u8b)
            # the rerun agrees with the skin already shipped: skin-only merge differs on
            # 4247 texels by <= 2 levels; merging the hidden primitives too differs on 105039
            shipped_raw = EMBED.view_bytes(before, before_bin, before["images"][skin_src]["bufferView"])
            shipped = np.asarray(Image.open(io.BytesIO(shipped_raw)).convert("RGB")).astype(int)
            gap = np.abs(shipped - u8b.astype(int)).max(-1)
            self.assertLessEqual(int(gap.max()), 2)
            self.assertLess(int((gap > 0).sum()), 0.005 * gap.size)
            flat = ~(mask | ring)
            np.testing.assert_array_equal(
                np.unique(u8[flat].reshape(-1, 3), axis=0), np.array([list(CS.BASE_RGB)], np.uint8))
            self.assertGreater(float(u8[mask].astype(float).std()), 0.0)
            # colour lands where the mesh reads it: lips red, chin and forehead not
            uv, pos = f["uv"], f["pos"]
            seen = CS.L.to_lab(u8[(uv[:, 1] * CS.SIZE).astype(int).clip(0, CS.SIZE - 1),
                                  (uv[:, 0] * CS.SIZE).astype(int).clip(0, CS.SIZE - 1)] / 255.0)
            red = (seen[:, 1] > CS.CHILD_BASE_LAB[1] + 8) & (f["w"] > 0.5)
            self.assertGreater(int(red.sum()), 20)
            self.assertLess(float(np.linalg.norm(pos[red] - f["mouth"], axis=1).max()), 0.035)
            # guide holds only the grey exposed-weight image
            files = sorted(guide.iterdir())
            self.assertEqual([p.name for p in files], ["exposed-weight.png"])
            with Image.open(files[0]) as g:
                self.assertEqual(g.mode, "L")
            # sidecar nests the old lineage verbatim with the child key
            sc = json.loads(sidecar.read_text())
            old = SHIPPED_SIDECAR.read_text()
            key_at = old.index('"byteLineage"')
            start = old.rindex("\n", 0, key_at)
            _, end = json.JSONDecoder().raw_decode(old, key_at + len('"byteLineage": '))
            self.assertIn(old[start:end], sidecar.read_text())
            argv = sc["byteLineage"]["derivationArgv"]
            self.assertIn("{pre}", argv)
            self.assertIn("{out}", argv)
            self.assertEqual(sc["byteLineage"]["reproduction"], "byte-identical to the shipped file")
            self.assertEqual(sc["byteLineage"]["license"], "CC0")
            self.assertEqual(sc["byteLineage"]["cc0Sources"], [])
            self.assertEqual(sc["childSkin"]["caseId"], "peds_asthma_parent_anxiety_v1")
            self.assertEqual(sc["childSkin"]["actorId"], "patient_maya_johnson_v1")
            self.assertEqual(sc["outputBytes"], out.stat().st_size)
            self.assertEqual(sc["outputSha256"], hashlib.sha256(out.read_bytes()).hexdigest())
            # same input gives the same output bytes
            out2 = Path(tmp) / "second.glb"
            run_cli(["--glb", str(SHIPPED), "--out", str(out2)])
            self.assertEqual(out2.read_bytes(), out.read_bytes())
            # running on its own output gives those same bytes
            named = Path(tmp) / "mpfb-peds-patient-child.glb"
            named.write_bytes(out.read_bytes())
            out3 = Path(tmp) / "third.glb"
            run_cli(["--glb", str(named), "--out", str(out3)])
            self.assertEqual(out3.read_bytes(), out.read_bytes())

    # --- CH3: the case drives age, sex, tone, flush and hair -------------

    def ph(self, **kw):
        base = {"age": 10, "skin_tone": "warm_light", "gender_presentation": "female_child"}
        return {**base, **kw}

    def test_age_limits_5_6_17_18_and_text_null(self):
        for bad in (5, 5.99, 0, 18, 40, "8", "ten", None, True, float("nan"), float("inf")):
            with self.assertRaises(SystemExit, msg=f"age {bad!r}"):
                CS.params_from_phenotype(self.ph(age=bad))
        with self.assertRaises(SystemExit, msg="age key missing"):
            CS.params_from_phenotype({"skin_tone": "warm_light"})
        for good in (6, 6.0, 10, 17, 17.5):
            self.assertEqual(CS.params_from_phenotype(self.ph(age=good)).age, float(good))

    def test_age_refusal_names_the_class(self):
        with self.assertRaises(SystemExit) as cm:
            CS.params_from_phenotype(self.ph(age=5))
        self.assertIn("under_6", str(cm.exception))
        with self.assertRaises(SystemExit) as cm:
            CS.params_from_phenotype(self.ph(age=18))
        self.assertIn("adult", str(cm.exception))
        with self.assertRaises(SystemExit) as cm:
            CS.params_from_phenotype(self.ph(age="8"))
        self.assertIn("invalid", str(cm.exception))

    def test_tone_anchors_from_the_adult_route(self):
        self.assertEqual(CS.tone_lab_for("warm_light"), ("warm_light", (66.0, 14.6, 24.7)))
        self.assertEqual(CS.tone_lab_for("warm_medium"), ("warm_medium", (49.26, 13.89, 19.44)))
        self.assertEqual(CS.tone_lab_for("medium_warm"), ("warm_medium", (49.26, 13.89, 19.44)))
        self.assertEqual(CS.tone_lab_for("deep_warm"), ("deep_warm", (20.22, 12.01, 12.66)))
        # warm_light_child: no tone_anchors_Lab row exists; the chosen child
        # value is the documented anchor and keeps Maya byte-identical.
        self.assertEqual(CS.tone_lab_for("warm_light_child"), ("warm_light_child", (70.0, 12.5, 21.0)))

    def test_unknown_or_missing_tone_refuses_plainly(self):
        for bad in ("purple", "warm_light_child2", "", None, 42):
            with self.assertRaises(SystemExit, msg=f"tone {bad!r}") as cm:
                CS.tone_lab_for(bad)
            self.assertIn("no tone anchor", str(cm.exception))

    def test_sex_comes_from_the_case(self):
        self.assertEqual(CS.params_from_phenotype(self.ph()).sex, "female")
        self.assertEqual(CS.params_from_phenotype(
            self.ph(gender_presentation="male_child")).sex, "male")
        self.assertEqual(CS.params_from_phenotype(self.ph(sex="male")).sex, "male")
        self.assertIsNone(CS.params_from_phenotype(
            self.ph(gender_presentation="child")).sex)

    def test_flush_is_honoured_like_the_adult_layers(self):
        doc, bind = synth_doc()
        lo = CS.compute_fields(doc, bind, CS.params_from_phenotype(self.ph(flush=0.05)))
        hi = CS.compute_fields(doc, bind, CS.params_from_phenotype(self.ph(flush=0.6)))
        at = int(np.argmax(hi["cheek_g"]))
        self.assertGreater(float(hi["cheek_g"][at]), 0.0)
        self.assertGreater(float(hi["lab"][at, 1]), float(lo["lab"][at, 1]))
        # Absent flush defaults to 0.0, as in the adult layers weight rule.
        self.assertEqual(CS.params_from_phenotype(self.ph()).flush, 0.0)
        with self.assertRaises(SystemExit):
            CS.params_from_phenotype(self.ph(flush="high"))

    def test_age_wrinkle_is_ignored_no_wrinkles_at_any_age(self):
        self.assertNotIn("wrinkle", CS.SkinParams._fields)
        a = CS.params_from_phenotype(self.ph(age=15, age_wrinkle=0.0))
        b = CS.params_from_phenotype(self.ph(age=15, age_wrinkle=0.9))
        self.assertEqual(a, b)

    def test_teen_terms_only_from_13_and_no_sex_term(self):
        doc, bind = synth_doc()
        eight = CS.compute_fields(doc, bind, CS.params_from_phenotype(self.ph(age=8)))
        six = CS.compute_fields(doc, bind, CS.params_from_phenotype(self.ph(age=6)))
        twelve = CS.compute_fields(doc, bind, CS.params_from_phenotype(self.ph(age=12)))
        np.testing.assert_array_equal(six["lab"], eight["lab"])
        np.testing.assert_array_equal(twelve["lab"], eight["lab"])
        fifteen = CS.compute_fields(doc, bind, CS.params_from_phenotype(self.ph(age=15)))
        self.assertGreater(float(np.abs(fifteen["lab"] - eight["lab"]).max()), 0.0)
        self.assertEqual(fifteen["params"].teen, 0.6)
        # No stubble (or any sex term): male and female 16s compute identical lab.
        male = CS.compute_fields(doc, bind, CS.params_from_phenotype(
            self.ph(age=16, gender_presentation="male_child")))
        female = CS.compute_fields(doc, bind, CS.params_from_phenotype(
            self.ph(age=16, gender_presentation="female_child")))
        self.assertEqual((male["params"].sex, female["params"].sex), ("male", "female"))
        np.testing.assert_array_equal(male["lab"], female["lab"])

    def test_marked_garment_meshes_cover_but_tight_jeans_do_not(self):
        for name in ("makeclothes_library_straight_leg_jeans_pants_mesh",
                     "makeclothes_library_classic_jeans_pants_mesh",
                     "makeclothes_library_fisherman_sweater_mesh"):
            doc, bind = synth_doc()
            doc["meshes"][1]["name"] = name
            f = CS.compute_fields(doc, bind)  # must not refuse: garment found
            self.assertTrue(bool(f["covered"].any()), name)
        # Maya's own jeans mesh name matches no tag (pre-CH3 behaviour kept,
        # so her output is unchanged); a GLB with only that garment refuses.
        doc, bind = synth_doc()
        doc["meshes"][1]["name"] = "makeclothes_library_female_tight_jeans_pants_mesh"
        with self.assertRaises(SystemExit):
            CS.compute_fields(doc, bind)

    def test_hidden_material_is_never_painted(self):
        with self.assertRaises(SystemExit) as cm:
            CS.assert_paintable_material({"name": "openclinxr_hidden_upper_body_mesh"})
        self.assertIn("_hidden_", str(cm.exception))
        CS.assert_paintable_material({"name": "mpfb_skin_child"})  # no raise

    def test_maya_case_phenotype_gives_the_same_file_as_no_phenotype(self):
        # That this skin still matches the shipped one is checked in test_shipped_end_to_end, within 2 colour levels:
        # a file hash differs between macOS and Linux.
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "maya.glb"
            run_cli(["--glb", str(SHIPPED), "--out", str(out)])
            # Her case phenotype (incl. age_wrinkle 0.04) gives the same bytes.
            ph_path = Path(tmp) / "maya.json"
            ph_path.write_text(json.dumps(
                {"caseId": "peds_asthma_parent_anxiety_v1",
                 "actorId": "patient_maya_johnson_v1", "phenotype": MAYA_PHENOTYPE}))
            out2 = Path(tmp) / "maya2.glb"
            run_cli(["--glb", str(SHIPPED), "--out", str(out2), "--phenotype", str(ph_path)])
            self.assertEqual(out2.read_bytes(), out.read_bytes())
            # _hidden_ materials are kept exactly as they are.
            before, _ = EMBED.read_glb(SHIPPED)
            after, _ = EMBED.read_glb(out)
            for i, m in enumerate(after["materials"]):
                if "_hidden_" in (m.get("name") or ""):
                    self.assertEqual(m, before["materials"][i], f"hidden material {i} changed")

    def test_any_child_basename_with_phenotype_and_tone_applies(self):
        with tempfile.TemporaryDirectory() as tmp:
            glb = Path(tmp) / "ch2-girl6-mara-primary.glb"
            glb.write_bytes(SHIPPED.read_bytes())
            # Without a phenotype the legacy name rule still refuses it.
            with self.assertRaises(SystemExit):
                run_cli(["--glb", str(glb), "--out", str(Path(tmp) / "nope.glb")])
            ph_path = Path(tmp) / "mara.json"
            ph_path.write_text(json.dumps(
                {"caseId": "ch2-proof", "actorId": "ch2-girl6-mara",
                 "phenotype": {"age": 6, "skin_tone": "deep_warm",
                               "gender_presentation": "female_child", "hair_color": "black"}}))
            out = Path(tmp) / "out.glb"
            run_cli(["--glb", str(glb), "--out", str(out), "--phenotype", str(ph_path)])
            self.assertTrue(out.is_file())
            doc, bind = EMBED.read_glb(out)
            _, _, midx = CS.body_prim(doc)
            tex = doc["materials"][midx]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
            im = np.asarray(Image.open(io.BytesIO(
                EMBED.view_bytes(doc, bind, doc["images"][doc["textures"][tex]["source"]]["bufferView"]))))
            deep_rgb = np.array(CS.BASE_RGB_FOR((20.22, 12.01, 12.66)), np.uint8)
            # Flat texels outside the exposed mask carry the case tone, not Maya's.
            self.assertTrue(bool((im.reshape(-1, 3) == deep_rgb).all(axis=1).any()))
            self.assertFalse(bool((im.reshape(-1, 3) == CS.BASE_U8).all(axis=1).all()))

    def test_torso_and_hips_carry_plain_tone_only(self):
        """Skin under clothes is judged from numbers: torso/hip texels are
        the flat base tone (no anatomical detail), as on shipped Maya."""
        doc, bind = EMBED.read_glb(SHIPPED)
        f = CS.compute_fields(doc, bind)
        u8, W, island, mask, ring = CS.build_albedo(f)
        body = CS.merged_body(doc, bind)
        names = [doc["nodes"][j].get("name", "") for j in doc["skins"][0]["joints"]]
        torso = CS.group_sum(body["WEIGHTS_0"], body["JOINTS_0"].astype(np.int64), names,
                             ("spine", "pelvis", "clavicle", "breast")) >= 0.5
        self.assertGreater(int(torso.sum()), 1000)
        uv = f["uv"]
        xs = np.clip((uv[:, 0] * CS.SIZE).astype(int), 0, CS.SIZE - 1)
        ys = np.clip((uv[:, 1] * CS.SIZE).astype(int), 0, CS.SIZE - 1)
        cols = u8[ys, xs]
        flat = (cols == CS.BASE_U8).all(axis=1)
        self.assertGreaterEqual(float(flat[torso].mean()), 0.999)
        self.assertEqual(float((f["w"][torso] > 0).mean()), 0.0)



class PoreDetailTest(unittest.TestCase):
    """The app refuses a skin block without a curvature map, and a strength without its map."""

    def test_a_fresh_body_gets_no_partial_block(self):
        mat = {"name": "mpfb_skin"}
        CS.clear_pore_detail(mat)
        self.assertEqual(mat, {"name": "mpfb_skin"})

    def test_declared_detail_is_switched_off_and_undeclared_is_not_named(self):
        shade = {"curvatureTexture": {"index": 4}, "detailNormalTexture": {"index": 5},
                 "detailNormalStrength": 0.15, "bodyDetailNormalStrength": 0.2}
        CS.clear_pore_detail({"extensions": {"OPENCLINXR_skin_shade": shade}})
        self.assertEqual(shade, {"curvatureTexture": {"index": 4}, "detailNormalTexture": {"index": 5},
                                 "detailNormalStrength": 0})


if __name__ == "__main__":
    unittest.main(verbosity=2)
