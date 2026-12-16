#!/usr/bin/env python3
"""Regression tests for idempotent body-triangle material moves."""

from __future__ import annotations

import unittest

import numpy as np

from garment_finish import move_triangles
from glb_index_io import decode


TRIANGLES = np.array(
    [[0, 1, 2], [2, 3, 0], [4, 5, 6], [6, 7, 4]], dtype=np.int64
)


def fixture() -> tuple[dict, bytearray, dict]:
    flat = TRIANGLES.astype("<u2").ravel()
    doc = {
        "materials": [
            {"name": "mpfb_skin"},
            {"name": "openclinxr_hidden_under_clothes"},
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": flat.nbytes, "target": 34963}
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5123, "count": len(flat), "type": "SCALAR"}
        ],
    }
    body = {
        "name": "synthetic_body",
        "primitives": [
            {
                "attributes": {"POSITION": 7, "NORMAL": 8},
                "targets": [{"POSITION": 9}],
                "mode": 4,
                "indices": 0,
                "material": 0,
            }
        ],
    }
    return doc, bytearray(flat.tobytes()), body


def fixture_with_hidden_partner() -> tuple[dict, bytearray, dict]:
    doc, out, body = fixture()
    doc["accessors"][0]["count"] = 6
    doc["accessors"].append(
        {"bufferView": 0, "byteOffset": 12, "componentType": 5123, "count": 6, "type": "SCALAR"}
    )
    body["primitives"].append(
        {
            "attributes": {"POSITION": 7, "NORMAL": 8},
            "targets": [{"POSITION": 9}],
            "mode": 4,
            "indices": 1,
            "material": 1,
        }
    )
    return doc, out, body


def triangle_key(triangle: np.ndarray) -> tuple[int, int, int]:
    return tuple(int(value) for value in triangle)


def apply_show(doc: dict, out: bytearray, body: dict, shown: set[tuple[int, int, int]]) -> None:
    prims = list(body["primitives"])
    tris = [decode(doc, bytes(out), primitive["indices"]).reshape(-1, 3) for primitive in prims]
    show = np.array([triangle_key(t) in shown for group in tris for t in group], dtype=bool)
    move_triangles(doc, out, body, prims, tris, show)


class MoveTrianglesIdempotenceTest(unittest.TestCase):
    def assert_partition(self, doc: dict, out: bytearray, body: dict,
                         shown: set[tuple[int, int, int]]) -> None:
        found: list[tuple[int, int, int]] = []
        drawn: set[tuple[int, int, int]] = set()
        for primitive in body["primitives"]:
            triangles = decode(doc, bytes(out), primitive["indices"]).reshape(-1, 3)
            keys = [triangle_key(t) for t in triangles]
            found.extend(keys)
            material_name = doc["materials"][primitive["material"]]["name"]
            if "_hidden_" not in material_name:
                drawn.update(keys)
        self.assertEqual(sorted(found), sorted(map(triangle_key, TRIANGLES)))
        self.assertEqual(len(found), len(set(found)), "a body triangle was duplicated")
        self.assertEqual(drawn, shown)

    def test_second_identical_show_does_not_add_primitives(self) -> None:
        doc, out, body = fixture()
        shown = {triangle_key(TRIANGLES[0]), triangle_key(TRIANGLES[1])}
        apply_show(doc, out, body, shown)
        after_first = len(body["primitives"])
        apply_show(doc, out, body, shown)
        self.assertEqual(len(body["primitives"]), after_first)
        self.assert_partition(doc, out, body, shown)

    def test_second_different_show_reuses_matching_material_partners(self) -> None:
        doc, out, body = fixture_with_hidden_partner()
        first = {triangle_key(TRIANGLES[0]), triangle_key(TRIANGLES[1])}
        second = {triangle_key(TRIANGLES[0]), triangle_key(TRIANGLES[1]), triangle_key(TRIANGLES[2])}
        apply_show(doc, out, body, first)
        after_first = len(body["primitives"])
        apply_show(doc, out, body, second)
        self.assertEqual(len(body["primitives"]), after_first)
        self.assert_partition(doc, out, body, second)


if __name__ == "__main__":
    unittest.main()
