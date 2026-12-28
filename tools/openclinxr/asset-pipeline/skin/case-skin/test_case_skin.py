#!/usr/bin/env python3
"""case-skin tests: refusals and the embed byte contract (fast, no Blender).

Run:  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/test_case_skin.py -v
(also collected by pytest: every test is a TestCase method.)
"""
from __future__ import annotations

import importlib.util
import io
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from ops.lid_even import even  # noqa: E402
from pipeline import plan_from_case as PLAN  # noqa: E402

SPEC = importlib.util.spec_from_file_location("case_embed", HERE / "embed_skin_glb.py")
assert SPEC is not None and SPEC.loader is not None
EMBED = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(EMBED)

CAST = HERE / "cast.json"
CASE = "peds_asthma_parent_anxiety_v1"
KEVIN = "nurse_kevin_lee_v1"


def tiny_png(rgb: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), rgb).save(buf, "PNG")
    return buf.getvalue()


def synth_glb(path: Path, *, normal: bool, shared: bool) -> None:
    """Minimal GLB: one mpfb_*_body mesh, a skin material, one other material."""
    albedo, nrm, other = tiny_png((200, 150, 130)), tiny_png((128, 128, 255)), tiny_png((10, 20, 30))
    views, blob = [], bytearray()
    for payload in (albedo, nrm, other) if normal else (albedo, other):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(payload)})
        blob += payload
    skin = {"name": "mpfb_skin_test", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}
    images = [{"name": "skin-albedo", "mimeType": "image/png", "bufferView": 0}]
    textures = [{"source": 0, "sampler": 0}]
    if normal:
        skin["normalTexture"] = {"index": 1}
        images.append({"name": "skin-normal", "mimeType": "image/png", "bufferView": 1})
        textures.append({"source": 1, "sampler": 0})
    other_src = 0 if shared else (2 if normal else 1)
    images.append({"name": "other", "mimeType": "image/png", "bufferView": 2 if normal else 1})
    textures.append({"source": other_src, "sampler": 0})
    doc = {"materials": [skin, {"name": "other_mat",
                                "pbrMetallicRoughness": {"baseColorTexture": {"index": len(textures) - 1}}}],
           "textures": textures, "images": images, "samplers": [{}],
           "meshes": [{"name": "mpfb_test_body", "primitives": [{"material": 0}]}],
           "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}
    jb = json.dumps(doc, separators=(",", ":")).encode()
    jb += b" " * (-len(jb) % 4)
    blob += b"\x00" * (-len(blob) % 4)
    out = b"glTF" + struct.pack("<II", 2, 12 + 8 + len(jb) + 8 + len(blob))
    out += struct.pack("<II", len(jb), 0x4E4F534A) + jb + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob)
    path.write_bytes(out)


def run_embed(argv: list[str]) -> None:
    saved = sys.argv
    sys.argv = ["embed_skin_glb.py", *argv]
    try:
        EMBED.main()
    finally:
        sys.argv = saved


class CaseSkinTest(unittest.TestCase):
    def test_refuses_ages_17_missing_and_x(self):
        for bad in (17, None, "x"):
            with self.assertRaises(SystemExit, msg=f"age {bad!r}"):
                PLAN.check_age(bad)

    def test_refusals_write_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            saved = sys.argv
            sys.argv = ["plan_from_case", "--case", CASE, "--actor", "patient_maya_johnson_v1",
                        "--run", str(run)]
            try:
                with self.assertRaises(SystemExit):
                    PLAN.main()
            finally:
                sys.argv = saved
            self.assertFalse(run.exists(), "refused plan wrote to the run dir")

    def test_refuses_contradicting_override(self):
        with self.assertRaises(SystemExit):
            PLAN.plan("ed_chest_pain_priority_v1", "spouse_anna_hayes_v1", {"skin_tone": "warm_light"})

    def test_refuses_age_override(self):
        with self.assertRaises(SystemExit):
            PLAN.plan(CASE, KEVIN, {"age": "30"})

    def test_refuses_glb_basename_not_in_cast(self):
        with tempfile.TemporaryDirectory() as tmp:
            glb = Path(tmp) / "mpfb-peds-patient-child.glb"
            synth_glb(glb, normal=True, shared=False)
            skin = Path(tmp) / "skin"
            skin.mkdir()
            for n in ("albedo", "normal", "roughness"):
                tiny = Image.new("RGB", (4, 4), (150, 120, 110))
                tiny.save(skin / f"{n}.png")
            with self.assertRaises(SystemExit):
                run_embed(["--glb", str(glb), "--skin", str(skin),
                           "--out", str(Path(tmp) / "out.glb"), "--cast", str(CAST)])

    def readback(self, path: Path):
        return EMBED.read_glb(path)

    def test_embed_changes_only_skin_images(self):
        with tempfile.TemporaryDirectory() as tmp:
            glb = Path(tmp) / "mpfb-peds-nurse-kevin.glb"
            synth_glb(glb, normal=True, shared=False)
            before_doc, before_bin = self.readback(glb)
            before = {i: EMBED.view_bytes(before_doc, before_bin, im["bufferView"])
                      for i, im in enumerate(before_doc["images"])}
            skin = Path(tmp) / "skin"
            skin.mkdir()
            Image.new("RGB", (4, 4), (150, 120, 110)).save(skin / "albedo.png")
            Image.new("RGB", (4, 4), (128, 128, 255)).save(skin / "normal.png")
            Image.new("L", (4, 4), 150).save(skin / "roughness.png")
            out = Path(tmp) / "mpfb-peds-nurse-kevin.out.glb"
            run_embed(["--glb", str(glb), "--skin", str(skin), "--out", str(out),
                       "--size", "2048", "--cast", str(CAST)])
            after_doc, after_bin = self.readback(out)
            changed = [i for i in before
                       if EMBED.view_bytes(after_doc, after_bin, after_doc["images"][i]["bufferView"]) != before[i]]
            # albedo + normal replaced in place; roughness appended; other untouched
            self.assertEqual(sorted(changed), [0, 1])
            self.assertEqual(len(after_doc["images"]), 4)
            self.assertIn("metallicRoughnessTexture",
                          after_doc["materials"][0]["pbrMetallicRoughness"])
            self.assertEqual(after_doc["materials"][1], before_doc["materials"][1])

    def test_embed_clones_shared_image(self):
        with tempfile.TemporaryDirectory() as tmp:
            glb = Path(tmp) / "mpfb-peds-nurse-kevin.glb"
            synth_glb(glb, normal=True, shared=True)
            before_doc, before_bin = self.readback(glb)
            before = {i: EMBED.view_bytes(before_doc, before_bin, im["bufferView"])
                      for i, im in enumerate(before_doc["images"])}
            skin = Path(tmp) / "skin"
            skin.mkdir()
            Image.new("RGB", (4, 4), (150, 120, 110)).save(skin / "albedo.png")
            Image.new("RGB", (4, 4), (128, 128, 255)).save(skin / "normal.png")
            Image.new("L", (4, 4), 150).save(skin / "roughness.png")
            out = Path(tmp) / "out.glb"
            run_embed(["--glb", str(glb), "--skin", str(skin), "--out", str(out),
                       "--size", "2048", "--cast", str(CAST)])
            after_doc, after_bin = self.readback(out)
            other_tex = after_doc["materials"][1]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
            other_src = after_doc["textures"][other_tex]["source"]
            self.assertEqual(EMBED.view_bytes(after_doc, after_bin,
                                              after_doc["images"][other_src]["bufferView"]), before[0])
            skin_tex = after_doc["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
            self.assertNotEqual(after_doc["textures"][skin_tex]["source"], other_src)

    def test_embed_creates_missing_normal_texture(self):
        with tempfile.TemporaryDirectory() as tmp:
            glb = Path(tmp) / "mpfb-peds-nurse-kevin.glb"
            synth_glb(glb, normal=False, shared=False)
            skin = Path(tmp) / "skin"
            skin.mkdir()
            Image.new("RGB", (4, 4), (150, 120, 110)).save(skin / "albedo.png")
            Image.new("RGB", (4, 4), (128, 128, 255)).save(skin / "normal.png")
            Image.new("L", (4, 4), 150).save(skin / "roughness.png")
            out = Path(tmp) / "out.glb"
            run_embed(["--glb", str(glb), "--skin", str(skin), "--out", str(out),
                       "--size", "2048", "--cast", str(CAST)])
            after_doc, _ = self.readback(out)
            mat = after_doc["materials"][0]
            self.assertIn("normalTexture", mat)
            self.assertEqual(after_doc["textures"][mat["normalTexture"]["index"]]["sampler"], 0)

    def test_lid_even_lifts_a_painted_patch_and_leaves_far_skin(self):
        lab = np.full((600, 600, 3), [69, 13, 22], np.float32)
        holes = np.zeros((600, 600), bool)
        holes[290:310, 270:330] = True
        lab[260:285, 240:270] = [45, 20, 25]
        out = even(lab, holes, ~holes, 110.0)
        self.assertGreater(out[272, 255, 0], 64)
        np.testing.assert_array_equal(out[50, 50], lab[50, 50])


class SuppliedPhenotypeTest(unittest.TestCase):
    """F3a: an unregistered adult plans from a supplied phenotype JSON; the
    cast/fixture route is unchanged (same tone anchor for a cast actor)."""

    ADULT = {"age": 41, "gender_presentation": "adult_female", "skin_tone": "warm_light",
             "eye_color": "brown", "height_cm": 168, "bmi": 24, "build": "average_adult"}

    def write_ph(self, tmp: str, ph: dict, **ids) -> Path:
        p = Path(tmp) / "person.json"
        p.write_text(json.dumps({"caseId": "factory_person", "actorId": "person_x", "phenotype": ph, **ids}))
        return p

    def test_adult_plans_with_warm_light_albedo_anchor(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = self.write_ph(tmp, self.ADULT)
            plan = PLAN.plan_from_phenotype_file(p)
            self.assertEqual(plan["actorId"], "person_x")
            self.assertEqual(plan["toneLab"], PLAN.ALBEDO_TONES["warm_light"])
            self.assertEqual(plan["sex"], "female")
            self.assertEqual(plan["ageYears"], 41.0)

    def test_flat_phenotype_with_ids_from_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "flat.json"
            p.write_text(json.dumps({**self.ADULT, "id": "person_flat"}))
            plan = PLAN.plan_from_phenotype_file(p)
            self.assertEqual(plan["actorId"], "person_flat")

    def test_child_still_refuses(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = self.write_ph(tmp, {**self.ADULT, "age": 12})
            with self.assertRaises(SystemExit):
                PLAN.plan_from_phenotype_file(p)

    def test_unknown_tone_and_missing_tone_refuse_plain(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit):
                PLAN.plan_from_phenotype_file(self.write_ph(tmp, {**self.ADULT, "skin_tone": "purple"}))
            ph = {k: v for k, v in self.ADULT.items() if k != "skin_tone"}
            with self.assertRaises(SystemExit):
                PLAN.plan_from_phenotype_file(self.write_ph(tmp, ph))

    def test_missing_actor_refuses(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "noid.json"
            p.write_text(json.dumps({"phenotype": self.ADULT}))
            with self.assertRaises(SystemExit):
                PLAN.plan_from_phenotype_file(p)

    def test_legacy_cast_plan_unchanged(self):
        plan = PLAN.plan(CASE, KEVIN)
        self.assertEqual(plan["toneToken"], "medium_warm")
        self.assertEqual(plan["toneAnchor"], "warm_medium")
        self.assertEqual(plan["phenotypeSource"],
                         f"{PLAN.FIXTURE} entries.{CASE}.{KEVIN}")

    def test_embed_skip_cast_check_for_unregistered_glb(self):
        with tempfile.TemporaryDirectory() as tmp:
            glb = Path(tmp) / "person_x.glb"
            synth_glb(glb, normal=True, shared=False)
            skin = Path(tmp) / "skin"
            skin.mkdir()
            for n in ("albedo", "normal", "roughness"):
                Image.new("RGB", (4, 4), (150, 120, 110)).save(skin / f"{n}.png")
            out = Path(tmp) / "out.glb"
            run_embed(["--glb", str(glb), "--skin", str(skin), "--out", str(out),
                       "--size", "2048", "--skip-cast-check"])
            self.assertTrue(out.is_file())
            # default route still refuses the same unregistered basename
            with self.assertRaises(SystemExit):
                run_embed(["--glb", str(glb), "--skin", str(skin),
                           "--out", str(Path(tmp) / "out2.glb"), "--size", "2048"])


class SocketMaskTest(unittest.TestCase):
    def test_marks_only_body_faces_that_look_at_the_eyeball(self) -> None:
        from ops.finish import socket_mask

        # Eyeballs of 10 mm radius at x = +-0.03, each with a stray point in front; one quad 20 mm behind facing it,
        # and one quad at the same place facing away.
        verts, normals, weights = [], [], []
        for x in (0.03, -0.03):
            for p in ((x - 0.01, 0, 0), (x + 0.01, 0, 0), (x, 0.01, 0), (x, -0.04, 0), (x, 0, 0.01), (x, 0, -0.01)):
                verts.append(p)
                normals.append((0, 0, 1))
                weights.append((0, float(x > 0), float(x < 0)))
        first = len(verts)
        for facing in (-1, 1):
            for dx, dz in ((-0.002, -0.002), (0.002, -0.002), (0.002, 0.002), (-0.002, 0.002)):
                verts.append((0.03 + dx, 0.02, dz))
                normals.append((0, facing, 0))
                weights.append((1, 0, 0))
        square = np.array([(0, 0), (0.1, 0), (0.1, 0.1), (0, 0.1)])
        mesh = {
            "vertices": np.array(verts, float), "vertex_normals": np.array(normals, float),
            "weights": np.array(weights, float), "weight_names": np.array(["body", "eye.L", "eye.R"]),
            "poly_start": np.array([0, 4]), "poly_count": np.array([4, 4]),
            "loop_vert": np.arange(first, first + 8), "loop_uv": np.concatenate([square + 0.1, square + 0.6]),
        }
        mask = socket_mask(mesh, np.zeros((4096, 4096), bool))
        self.assertTrue(mask[int((1 - 0.15) * 4096), int(0.15 * 4096)])
        self.assertFalse(mask[int((1 - 0.65) * 4096), int(0.65 * 4096)])


class BodyToneTest(unittest.TestCase):
    def test_body_lighter_than_the_face_comes_down_to_it(self) -> None:
        from lib import skinlib as L
        from ops.body_tone import lighter_than_face

        # Four separate UV squares at 1.0 (face), 0.7 (arm), 0.4 (leg) and 0.6 (hand) of the body height.
        heights, size = (1.0, 0.7, 0.4, 0.6), L.ATLAS
        square = np.array([(0, 0), (0.2, 0), (0.2, 0.2), (0, 0.2)])
        mesh = {
            "vertices": np.array([(0, 0, h) for h in heights for _ in range(4)] + [(0, 0, 0)], float),
            "poly_start": np.arange(0, 16, 4), "poly_count": np.full(4, 4), "loop_vert": np.arange(16),
            "loop_uv": np.concatenate([square + 0.02 + 0.25 * i for i in range(4)]),
        }
        polys = L.face_uv_polys(mesh)
        lightness, used = np.zeros((size, size)), np.zeros((size, size), bool)
        for i, value in enumerate((62.0, 59.0, 52.0, 58.0)):
            mask = L.raster_faces(polys, [i]) > 0
            lightness[mask], used[mask] = value, True
        reg = {"hand": np.arange(17) // 4 == 3}
        off = lighter_than_face(lightness, 50.0, mesh, reg, {"hand": 60.0}, used, polys)
        self.assertTrue(np.allclose(off[:4], 0))             # the face and scalp never move
        self.assertTrue(np.allclose(off[4:8], 6, atol=0.3))  # 59 comes down to 53
        self.assertTrue(np.allclose(off[8:12], 0, atol=0.01))  # 52 is close enough
        self.assertTrue(np.allclose(off[12:16], 7))          # the hand moves by its median


if __name__ == "__main__":
    unittest.main(verbosity=2)
