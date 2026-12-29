"""Gate columns: the known-good passes, each known-bad fails its own gate, a non-separating gate is skipped."""
import unittest

import numpy as np

from _fixtures import skin_texture

from pipeline import gates as G
from lib import skinlib as L


def synthetic_unit(size=384, tpp=1.0):
    u = G.Unit.__new__(G.Unit)
    u.id, u.size, u.tpp = "synthetic", (size, size), tpp
    u.base = skin_texture(size, size, seed=11)
    u.alt = None
    m = np.zeros((size, size), np.float32)
    m[16:-16, 16:-16] = 1.0
    u.mask = m
    u.inner = L.erode(m, int(G.ERODE / tpp))
    u.free = u.inner
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size
    u.key = np.clip(0.2 + 0.8 * (0.5 + 0.5 * np.sin(2 * np.pi * (xx * 1.5 + yy))), 0, 1)
    u.up = np.cos(2 * np.pi * yy)
    u.front = np.clip(np.sin(2 * np.pi * xx), 0, 1)
    u.base_L = G.lum(u.base)
    return u


class EachKnownBadFailsItsOwnGate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.u = synthetic_unit()
        cls.cols = G.columns(cls.u)

    def test_every_gate_separates_good_from_bad(self):
        for g in G.GATES:
            self.assertTrue(self.cols[g]["separated"], (g, self.cols[g]))

    def test_known_good_passes(self):
        v = G.score(self.u, G.known_good(self.u))
        self.assertTrue(G.passes(v, self.cols), v)

    def test_each_known_bad_fails_its_own_gate(self):
        for gate, make in (("registration", G.bad_shift), ("leak", G.bad_shade), ("invention", G.bad_mouth)):
            v = G.score(self.u, make(self.u))
            self.assertGreater(v[gate], self.cols[gate]["bound"], (gate, v))
            self.assertFalse(G.passes(v, self.cols), gate)

    def test_pick_prefers_the_lowest_normalised_sum_and_ties_by_sha(self):
        rows = [{"sha": "b", "pass": True, "registration": 0.1, "leak": 0.1, "invention": 0.0},
                {"sha": "a", "pass": True, "registration": 0.1, "leak": 0.1, "invention": 0.0},
                {"sha": "c", "pass": False, "registration": 0.0, "leak": 0.0, "invention": 0.0}]
        self.assertEqual(G.pick(rows, self.cols), "a")


class NonSeparatingGateIsNotApplied(unittest.TestCase):
    def test_a_gate_whose_bad_column_does_not_exceed_good_is_skipped(self):
        bounds = {"registration": {"bound": 5.0, "separated": False},
                  "leak": {"bound": 0.5, "separated": True},
                  "invention": {"bound": 10.0, "separated": True}}
        self.assertEqual(G.applied(bounds), ["leak", "invention"])
        self.assertTrue(G.passes({"registration": 64.0, "leak": 0.3, "invention": 1.0}, bounds))
        self.assertFalse(G.passes({"registration": 0.0, "leak": 0.6, "invention": 1.0}, bounds))

    def test_no_applied_gate_means_no_pass(self):
        bounds = {g: {"bound": 1.0, "separated": False} for g in G.GATES}
        self.assertFalse(G.passes({g: 0.0 for g in G.GATES}, bounds))


if __name__ == "__main__":
    unittest.main()
