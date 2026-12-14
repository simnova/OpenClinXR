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


if __name__ == "__main__":
    unittest.main(verbosity=2)
