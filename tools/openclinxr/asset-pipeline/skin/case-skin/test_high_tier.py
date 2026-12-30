#!/usr/bin/env python3
"""High-tier skin tests: build_high_tier pack, normal_base RNM, build.py flags.

Run:  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/test_high_tier.py -v
(also collected by pytest: every test is a TestCase method.)
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import high_tier_detail as detail  # noqa: E402
from ops.normal_base import blend_maps, blend_rnm, encode, unit_normals  # noqa: E402

STEM = "mpfb-peds-nurse-kevin"


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def run_ok(argv: list[str], cwd: Path = HERE, env: dict | None = None) -> subprocess.CompletedProcess:
    e = dict(os.environ)
    e.update(env or {})
    r = subprocess.run(argv, cwd=cwd, env=e, capture_output=True, text=True, check=False)
    if r.returncode:
        raise AssertionError(f"{argv[:4]} exited {r.returncode}\n{r.stdout}\n{r.stderr}")
    return r


def synthetic_skin(dst: Path, size: int = 64) -> Path:
    dst.mkdir(parents=True, exist_ok=True)
    y, x = np.mgrid[0:size, 0:size]
    albedo = np.stack([np.full((size, size), 190), 120 + x, 100 + y], axis=-1).astype(np.uint8)
    # Unit detail normals with a gentle tilt varying across the map.
    vx = 0.3 * np.sin(x / size * np.pi)
    vy = 0.3 * np.cos(y / size * np.pi)
    vz = np.sqrt(np.clip(1 - vx ** 2 - vy ** 2, 0, 1))
    vec = unit_normals(np.stack([vx, vy, vz], axis=-1).astype(np.float32))
    normal = np.round((vec + 1) / 2 * 255).astype(np.uint8)
    # Left half oily-smooth (40), right half mid (127): matte must lift both.
    rough = np.where(x < size // 2, 40, 127).astype(np.uint8)
    Image.fromarray(albedo, "RGB").save(dst / "albedo.png")
    Image.fromarray(normal, "RGB").save(dst / "normal.png")
    Image.fromarray(rough, "L").save(dst / "roughness.png")
    return dst


def assert_unit_normals(tc: unittest.TestCase, rgb_u8: np.ndarray) -> None:
    vec = rgb_u8.astype(np.float64) / 255 * 2 - 1
    norms = np.linalg.norm(vec, axis=-1)
    tc.assertTrue(np.all(np.abs(norms - 1.0) < 0.03),
                  f"normal lengths out of range: min={norms.min():.3f} max={norms.max():.3f}")


class BuildHighTierTest(unittest.TestCase):
    def build(self, tmp: str, src_size: int = 64, out_size: int = 64, extra: list[str] = (),
              index: Path | None = None, stem: str = STEM, src_sub: str = "src",
              out_sub: str = "out"):
        src = synthetic_skin(Path(tmp) / src_sub, size=src_size)
        out = Path(tmp) / out_sub
        argv = [sys.executable, str(HERE / "build_high_tier.py"),
                "--src", str(src), "--out", str(out), "--stem", stem, "--size", str(out_size),
                "--source-label", "synthetic test skin", *extra]
        if index is not None:
            argv += ["--update-index", str(index)]
        r = run_ok(argv)
        return out, r

    def test_pack_outputs_manifest_and_matte_finish(self):
        with tempfile.TemporaryDirectory() as tmp:
            out, r = self.build(tmp)
            for name in ("albedo.webp", "normal.png", "roughness.png", "manifest.json"):
                self.assertTrue((out / name).is_file(), name)
            with Image.open(out / "albedo.webp") as im:
                self.assertEqual(im.format, "WEBP")
                self.assertEqual(im.size, (64, 64))
            assert_unit_normals(self, np.asarray(Image.open(out / "normal.png").convert("RGB")))

            rough = np.asarray(Image.open(out / "roughness.png").convert("L")).astype(int)
            # Oily texels (40/255) lifted to the 0.44 floor; mid texels (127/255) matte-lifted.
            self.assertTrue(np.all(rough[:, :32] >= round(0.44 * 255) - 1))
            self.assertGreater(int(rough[0, 63]), 127 + 30)  # ~ (0.498 + 0.18) * 255
            self.assertLessEqual(int(rough.max()), round(0.92 * 255) + 1)

            manifest = json.loads((out / "manifest.json").read_text())
            self.assertEqual(manifest["schema"], "openclinxr.skin-high.v1")
            self.assertEqual(manifest["stem"], STEM)
            self.assertEqual(manifest["resolution"], 64)
            self.assertEqual(manifest["textures"], {"albedo": "albedo.webp",
                                                    "normal": "normal.png",
                                                    "roughness": "roughness.png"})
            self.assertEqual(manifest["materialTuning"],
                             {"roughness": 1.0, "normalScale": 1.0, "envMapIntensity": 0.85})
            prov = manifest["provenance"]
            self.assertEqual(prov["licence"], "CC0-1.0")
            self.assertEqual((prov["matte"], prov["minRoughness"], prov["maxRoughness"]),
                             (0.18, 0.44, 0.92))
            self.assertEqual(prov["sourceLabel"], "synthetic test skin")
            for key, fname in (("albedo", "albedo.webp"), ("normal", "normal.png"),
                               ("roughness", "roughness.png")):
                info = prov["files"][key]
                self.assertEqual(info["sha256"], sha256_file(out / fname), key)
                self.assertEqual(info["bytes"], (out / fname).stat().st_size, key)
            summary = json.loads(r.stdout)
            self.assertEqual(summary["stem"], STEM)
            self.assertEqual(summary["schema"], "openclinxr.skin-high.v1")

    def test_resize_and_png_albedo(self):
        with tempfile.TemporaryDirectory() as tmp:
            out, _ = self.build(tmp, src_size=32, out_size=64, extra=["--albedo-format", "png"])
            self.assertTrue((out / "albedo.png").is_file())
            self.assertFalse((out / "albedo.webp").exists())
            for name in ("albedo.png", "normal.png", "roughness.png"):
                with Image.open(out / name) as im:
                    self.assertEqual(im.size, (64, 64), name)
            manifest = json.loads((out / "manifest.json").read_text())
            self.assertEqual(manifest["textures"]["albedo"], "albedo.png")

    def test_update_index_sorted_deduped_and_shape_preserving(self):
        with tempfile.TemporaryDirectory() as tmp:
            index = Path(tmp) / "skin-high" / "index.json"
            index.parent.mkdir(parents=True)
            index.write_text(json.dumps({"stems": ["zzz-actor"]}) + "\n")
            self.build(tmp, index=index)
            self.assertEqual(json.loads(index.read_text()), {"stems": [STEM, "zzz-actor"]})
            # Re-running with the same stem does not duplicate it.
            self.build(tmp, index=index, out_sub="out2", src_sub="src2")
            self.assertEqual(json.loads(index.read_text()), {"stems": [STEM, "zzz-actor"]})

            list_index = Path(tmp) / "list-index.json"
            list_index.write_text(json.dumps(["zzz-actor"]) + "\n")
            self.build(tmp, index=list_index, out_sub="out3", src_sub="src3")
            self.assertEqual(json.loads(list_index.read_text()), [STEM, "zzz-actor"])

            fresh = Path(tmp) / "fresh" / "index.json"
            self.build(tmp, index=fresh, out_sub="out4", src_sub="src4")
            self.assertEqual(json.loads(fresh.read_text()), {"stems": [STEM]})


class NormalBaseTest(unittest.TestCase):
    def detail_vectors(self) -> np.ndarray:
        rng = np.random.default_rng(7)
        v = rng.normal(size=(64, 64, 3)).astype(np.float32)
        v[..., 2] = np.abs(v[..., 2])
        return unit_normals(v)

    def test_identity_base_preserves_detail(self):
        detail = self.detail_vectors()
        flat = np.zeros_like(detail)
        flat[..., 2] = 1.0
        for mix in (0.55, 1.0):
            out = blend_rnm(detail, flat, mix)
            np.testing.assert_allclose(out, detail, atol=1e-5)
            norms = np.linalg.norm(out, axis=-1)
            np.testing.assert_allclose(norms, 1.0, atol=1e-5)
        # Round trip through 0..1 maps stays within 8-bit quantisation.
        np.testing.assert_allclose(blend_maps(encode(detail), encode(flat), mix=0.55),
                                   encode(detail), atol=2 / 255)

    def test_nonflat_base_blends_unit_normals(self):
        detail = np.zeros((64, 64, 3), np.float32)
        detail[..., 2] = 1.0
        base = np.tile(np.array([0.6, 0.0, 0.8], np.float32), (64, 64, 1))
        base = unit_normals(base)
        at_zero = blend_rnm(detail, base, 0.0)
        np.testing.assert_allclose(at_zero, detail, atol=1e-6)
        midway = blend_rnm(detail, base, 0.55)
        full = blend_rnm(detail, base, 1.0)
        for out in (midway, full):
            np.testing.assert_allclose(np.linalg.norm(out, axis=-1), 1.0, atol=1e-5)
            self.assertGreater(float(out[..., 0].mean()), 0.2)
        self.assertGreater(float(midway[..., 0].mean()), float(at_zero[..., 0].mean()))
        self.assertGreater(float(full[..., 0].mean()), float(midway[..., 0].mean()))
        # Leveling on noisy detail still yields valid unit-range output.
        noisy = encode(self.detail_vectors())
        leveled = blend_maps(noisy, encode(base), mix=0.55, level=1.0,
                             level_sigma=4.0, level_max=0.01)
        self.assertEqual(leveled.shape, noisy.shape)
        self.assertTrue(np.all(np.isfinite(leveled)))
        assert_unit_normals(self, np.round(np.clip(leveled, 0, 1) * 255).astype(np.uint8))

    def test_cli_dir_to_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = synthetic_skin(Path(tmp) / "src")
            base_png = Path(tmp) / "base.png"
            # Tilted base varying across the map so the blend visibly moves texels
            # but the output must remain a valid unit normal map with other maps copied.
            vx = np.linspace(-0.4, 0.4, 64, dtype=np.float32)[None, :]
            vec = unit_normals(np.stack([np.broadcast_to(vx, (64, 64)),
                                         np.zeros((64, 64), np.float32),
                                         np.sqrt(np.clip(1 - vx ** 2, 0, 1)) * np.ones((64, 64), np.float32)],
                                        axis=-1).astype(np.float32))
            Image.fromarray(np.round((vec + 1) / 2 * 255).astype(np.uint8)).save(base_png)
            dst = Path(tmp) / "dst"
            env = {"PYTHONPATH": str(HERE)}
            r = run_ok([sys.executable, "-m", "ops.normal_base", "--src", str(src),
                        "--dst", str(dst), "--base", str(base_png), "--mix", "0.55"], env=env)
            self.assertIn('"mix": 0.55', r.stdout)
            self.assertTrue((dst / "albedo.png").is_file())  # other maps copied through
            self.assertTrue((dst / "roughness.png").is_file())
            before = np.asarray(Image.open(src / "normal.png").convert("RGB")).astype(int)
            after = np.asarray(Image.open(dst / "normal.png").convert("RGB"))
            assert_unit_normals(self, after)
            self.assertTrue(np.any(np.abs(after.astype(int) - before) > 0),
                            "non-flat base should change the normal map at mix 0.55")


class LicenceLabelTest(unittest.TestCase):
    def test_the_ai_label_reaches_the_manifest(self):
        with tempfile.TemporaryDirectory() as td:
            src = synthetic_skin(Path(td) / "src")
            for flags, want in (([], "CC0-1.0"), (["--licence", "CC0 base; AI-generated"], "CC0 base; AI-generated")):
                run_ok([sys.executable, "build_high_tier.py", "--src", str(src), "--out", str(Path(td) / "out"),
                        "--stem", STEM, "--size", "64", *flags])
                manifest = json.loads((Path(td) / "out" / "manifest.json").read_text())
                self.assertEqual(manifest["provenance"]["licence"], want)


class HighTierDetailTest(unittest.TestCase):
    def test_tone_follows_the_2k_map_and_fine_detail_follows_the_4k_map(self):
        fine = np.full((128, 128, 3), 60.0, dtype=np.float32)
        fine += np.where(np.indices((128, 128)).sum(0) % 2, 5.0, -5.0)[..., None].astype(np.float32)
        anchor = np.full((64, 64, 3), (150.0, 110.0, 90.0), dtype=np.float32)
        anchor[:, 32:] += 20.0
        out = detail.anchor_to_2k(fine, anchor)
        half = out.reshape(64, 2, 64, 2, 3).mean((1, 3))
        np.testing.assert_allclose(half[:, :28], anchor[:, :28], atol=0.5)
        np.testing.assert_allclose(half[:, 36:], anchor[:, 36:], atol=0.5)
        self.assertAlmostEqual(float(out[:, :56, 0].std()), 5.0, delta=0.3)

    def test_a_pit_darkens_and_a_bump_lightens(self):
        y, x = np.mgrid[0:128, 0:128].astype(np.float32)
        height = np.zeros((128, 128), dtype=np.float32)
        for cx, sign in ((32, -1.0), (96, 1.0)):
            height += sign * np.exp(-((x - cx) ** 2 + (y - 64) ** 2) / 18.0)
        down, right = np.gradient(height)
        relief = unit_normals(np.stack([-right, down, np.ones_like(height)], axis=-1))
        # The two shapes stand alone, so nothing here is a folded rim.
        signed = detail.cavity(relief, 5.0)
        self.assertLess(signed[64, 32], -0.2)
        self.assertGreater(signed[64, 96], 0.2)
        skin = np.full((128, 128, 3), 100.0, dtype=np.float32)
        tinted = detail.tint(skin, signed, 0.1)
        self.assertLess(tinted[64, 32].max(), 100.0)
        self.assertGreater(tinted[64, 96].min(), 100.0)
        self.assertGreater(tinted[64, 32, 0], tinted[64, 32, 2])

    def test_flat_relief_changes_nothing(self):
        flat = np.zeros((64, 64, 3), dtype=np.float32)
        flat[..., 2] = 1.0
        np.testing.assert_array_equal(detail.cavity(flat, 5.0), np.zeros((64, 64)))


    def test_only_people_from_known_folders_are_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            person = Path(tmp).resolve() / "person.glb"
            person.touch()
            self.assertEqual(detail.person_file(person), person)
            for refused in (Path("/etc/person.glb"), Path(tmp) / "../../../../../../../etc/person.glb", Path(tmp) / "notes.txt"):
                with self.assertRaises(SystemExit):
                    detail.person_file(refused)


class BuildHelpTest(unittest.TestCase):
    def test_build_help_includes_size_and_normal_base(self):
        r = run_ok([sys.executable, str(HERE / "build.py"), "--help"], cwd=HERE)
        self.assertIn("--size", r.stdout)
        self.assertIn("--normal-base", r.stdout)
        self.assertIn("--normal-base-mix", r.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
