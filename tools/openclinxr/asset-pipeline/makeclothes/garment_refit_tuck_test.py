"""tuck() lowers a tucked shirt's hem under the waistband without stepping it at the angle-sector edges.

A per-sector constant drop and hem height scalloped the re-baked child's shirt along the waistband (child-fix
2026-12-15, cap/sub view w). Interpolating both between sector centres keeps the hem continuous in angle."""
import types
import unittest

import numpy as np

import garment_refit as gr


def shirt_and_waist(rings=12, around=360):
    """A cylinder shirt (radius 0.15 m) whose hem rises with angle, over a flat waistband ring at y=0."""
    ang = np.linspace(-np.pi, np.pi, around, endpoint=False) + 1e-3
    hem = 0.05 + 0.03 * np.sin(ang)  # 20-80 mm above the band: skin shows all round
    rows = []
    for r in range(rings):
        rows.append(np.stack([0.15 * np.sin(ang), hem + 0.02 * r, 0.15 * np.cos(ang)], 1))
    p = np.concatenate(rows)
    g = types.SimpleNamespace(p=p.copy(), one=np.arange(len(p)), id=np.arange(len(p)))
    wa = np.linspace(-np.pi, np.pi, 720, endpoint=False)
    waist = np.concatenate([np.stack([0.16 * np.sin(wa), y + 0.002 * np.cos(wa), 0.16 * np.cos(wa)], 1) for y in np.linspace(-0.03, 0.0, 7)])
    return g, p, waist, around


class TuckTest(unittest.TestCase):
    def test_hem_reaches_under_the_band(self):
        g, _, waist, around = shirt_and_waist()
        gr.tuck(g, waist)
        self.assertLess(g.p[:around, 1].max(), waist[:, 1].max() - 0.01, "the hem ends less than 10 mm under the waistband top")

    def test_hem_has_no_steps_at_sector_edges(self):
        g, before, waist, around = shirt_and_waist()
        gr.tuck(g, waist)
        drop = before[:, 1] - g.p[:, 1]
        # neighbours 1 degree apart: a continuous hem changes by well under a millimetre
        for ring in (0, 2):
            d = drop[ring * around:(ring + 1) * around]
            jump = np.abs(np.diff(np.append(d, d[0]))).max()
            self.assertLess(jump, 0.001, f"ring {ring}: {jump * 1000:.2f} mm step between neighbouring vertices")


if __name__ == "__main__":
    unittest.main()
