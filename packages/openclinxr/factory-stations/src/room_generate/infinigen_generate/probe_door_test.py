"""The interior-clear check refuses a room whose measured size is wrong or unreadable."""
from __future__ import annotations

import unittest

from probe_door import check_interior_clear

ROOM = {"width": 4.3, "depth": 3.9}


class InteriorClear(unittest.TestCase):
    def test_no_expected_size_only_reports(self):
        self.assertEqual(check_interior_clear({"width": 1.0, "depth": 1.0}, None, None), [])

    def test_a_room_within_tolerance_passes(self):
        self.assertEqual(check_interior_clear(ROOM, 4.3, 3.9), [])
        self.assertEqual(check_interior_clear({"width": 4.319, "depth": 3.881}, 4.3, 3.9), [])

    def test_each_axis_is_compared_with_its_own_size(self):
        for room, axis in (({"width": 4.33, "depth": 3.9}, "width"), ({"width": 4.3, "depth": 3.87}, "depth")):
            issues = check_interior_clear(room, 4.3, 3.9)
            self.assertEqual(len(issues), 1)
            self.assertIn(f"interior clear {axis} ", issues[0])

    def test_the_tolerance_can_be_changed(self):
        self.assertEqual(check_interior_clear({"width": 4.35, "depth": 3.9}, 4.3, 3.9, 0.1), [])
        self.assertEqual(len(check_interior_clear({"width": 4.31, "depth": 3.9}, 4.3, 3.9, 0.0)), 1)

    def test_one_expected_size_alone_is_refused(self):
        for width, depth in ((4.3, None), (None, 3.9)):
            self.assertIn("exactly one", check_interior_clear(ROOM, width, depth)[0])

    def test_unusable_numbers_are_refused(self):
        nan, inf = float("nan"), float("inf")
        for bad in (nan, inf, 0.0, -1.0, "4.3"):
            self.assertTrue(check_interior_clear(ROOM, bad, 3.9), bad)
            self.assertTrue(check_interior_clear(ROOM, 4.3, bad), bad)
        for tol in (nan, inf, -0.01, None):
            self.assertTrue(check_interior_clear(ROOM, 4.3, 3.9, tol), tol)
        for room in ({"width": nan, "depth": 3.9}, {"width": 4.3, "depth": None}, {"width": 4.3}, {}, None):
            self.assertTrue(check_interior_clear(room, 4.3, 3.9), room)


if __name__ == "__main__":
    unittest.main()
