#!/usr/bin/env python3
"""Pins linear-light recolouring for byte-backed Blender hair textures."""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


HAIR = load_module(HERE / "embed_library_hair.py", "embed_library_hair")


class HairColourTransferTest(unittest.TestCase):
    def setUp(self) -> None:
        # A low-brightness sRGB source keeps the target reachable without clamps.
        y, x = np.mgrid[:8, :8]
        rgb = np.stack((0.22 + x * 0.006, 0.16 + y * 0.005, 0.11 + (x + y) * 0.003), axis=-1)
        alpha = np.where((x + y) % 3 == 0, 0.25, np.where((x + y) % 2 == 0, 0.7, 1.0))
        self.rgba_srgb = np.concatenate((rgb, alpha[..., None]), axis=-1)
        self.target = np.array((0.12, 0.07, 0.035))

    def test_srgb_linear_round_trip(self) -> None:
        values = np.linspace(0.0, 1.0, 1001)
        np.testing.assert_allclose(
            HAIR.linear_to_srgb(HAIR.srgb_to_linear(values)), values, atol=1e-9, rtol=0.0
        )

    def test_known_transfer_values(self) -> None:
        self.assertAlmostEqual(float(HAIR.srgb_to_linear(0.5)), 0.21404, delta=1e-4)
        self.assertAlmostEqual(float(HAIR.linear_to_srgb(0.12)), 0.3811, delta=1e-4)

    def test_decoded_recolour_hits_linear_target_and_preserves_alpha(self) -> None:
        rgba_linear = self.rgba_srgb.copy()
        rgba_linear[..., :3] = HAIR.srgb_to_linear(rgba_linear[..., :3])
        result = HAIR.recolour_to_mean_linear(rgba_linear, self.target)
        result_srgb = result.copy()
        result_srgb[..., :3] = HAIR.linear_to_srgb(result_srgb[..., :3])
        decoded = HAIR.srgb_to_linear(result_srgb[..., :3])
        mean = np.average(decoded, axis=(0, 1), weights=self.rgba_srgb[..., 3])
        np.testing.assert_allclose(mean, self.target, atol=1e-6, rtol=0.0)
        np.testing.assert_array_equal(result_srgb[..., 3], self.rgba_srgb[..., 3])

    def test_old_encoded_path_misses_linear_target(self) -> None:
        old_result = HAIR.recolour_to_mean_linear(self.rgba_srgb, self.target)
        decoded_mean = np.average(
            HAIR.srgb_to_linear(old_result[..., :3]),
            axis=(0, 1),
            weights=self.rgba_srgb[..., 3],
        )
        self.assertGreater(float(np.max(np.abs(decoded_mean - self.target))), 1e-3)


if __name__ == "__main__":
    unittest.main()
