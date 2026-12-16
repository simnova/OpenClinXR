#!/usr/bin/env python3
"""Tests for the capped morph-normal post-export stage.

Run:
  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/morph-normals/test_fit_capped_morph_normals.py -v
"""
from __future__ import annotations

import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import fit_capped_morph_normals as FIT  # noqa: E402


def _unit(value: np.ndarray) -> np.ndarray:
    return value / np.linalg.norm(value)


def synthetic_glb(sparse_normals: bool) -> bytes:
    """Two-primitive strip: a large morph raises the shared ridge into a hard fold."""
    left = np.array([
        [-1.0, 0.0, 0.0], [0.0, 0.0, 0.0],
        [-1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
    ], dtype="<f4")
    right = np.array([
        [0.0, 0.0, 0.0], [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0], [1.0, 1.0, 0.0],
    ], dtype="<f4")
    base_normal = np.tile(np.array([0.0, 0.0, 1.0], dtype="<f4"), (4, 1))
    indices = np.array([0, 1, 2, 1, 3, 2], dtype="<u2")
    height = 3.0
    left_delta = np.array([[0.0, 0.0, 0.0], [0.0, 0.0, height],
                           [0.0, 0.0, 0.0], [0.0, 0.0, height]], dtype="<f4")
    right_delta = np.array([[0.0, 0.0, height], [0.0, 0.0, 0.0],
                            [0.0, 0.0, height], [0.0, 0.0, 0.0]], dtype="<f4")
    left_full = _unit(np.array([-height, 0.0, 1.0])).astype("<f4")
    right_full = _unit(np.array([height, 0.0, 1.0])).astype("<f4")
    old_left_normal_delta = np.tile(left_full - np.array([0.0, 0.0, 1.0]), (4, 1)).astype("<f4")
    old_right_normal_delta = np.tile(right_full - np.array([0.0, 0.0, 1.0]), (4, 1)).astype("<f4")

    binary = bytearray()
    views: list[dict] = []
    accessors: list[dict] = []

    def add_view(payload: bytes) -> int:
        while len(binary) % 4:
            binary.append(0)
        index = len(views)
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(payload)})
        binary.extend(payload)
        return index

    def add_dense(array: np.ndarray, component: int, kind: str) -> int:
        view = add_view(array.tobytes())
        index = len(accessors)
        accessors.append({"bufferView": view, "componentType": component,
                          "count": len(array), "type": kind})
        return index

    primitives = []
    for positions, position_delta, normal_delta in (
        (left, left_delta, old_left_normal_delta),
        (right, right_delta, old_right_normal_delta),
    ):
        position_accessor = add_dense(positions, 5126, "VEC3")
        normal_accessor = add_dense(base_normal, 5126, "VEC3")
        index_accessor = add_dense(indices, 5123, "SCALAR")
        delta_accessor = add_dense(position_delta, 5126, "VEC3")
        if sparse_normals:
            sparse_indices = np.array([0, 2], dtype="<u2")
            values = normal_delta[sparse_indices]
            indices_view = add_view(sparse_indices.tobytes())
            values_view = add_view(values.astype("<f4").tobytes())
            target_normal_accessor = len(accessors)
            accessors.append({
                "componentType": 5126,
                "count": 4,
                "type": "VEC3",
                "sparse": {
                    "count": 2,
                    "indices": {"bufferView": indices_view, "componentType": 5123},
                    "values": {"bufferView": values_view},
                },
            })
        else:
            target_normal_accessor = add_dense(normal_delta, 5126, "VEC3")
        primitives.append({
            "attributes": {"POSITION": position_accessor, "NORMAL": normal_accessor},
            "indices": index_accessor,
            "targets": [{"POSITION": delta_accessor, "NORMAL": target_normal_accessor}],
        })
    while len(binary) % 4:
        binary.append(0)
    document = {
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": views,
        "accessors": accessors,
        "meshes": [{
            "name": "folding-strip",
            "extras": {"targetNames": ["mouth-open"]},
            "primitives": primitives,
        }],
    }
    json_bytes = json.dumps(document, separators=(",", ":")).encode("utf-8")
    json_bytes += b" " * ((-len(json_bytes)) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(binary)
    return (struct.pack("<4sII", b"glTF", 2, total)
            + struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes
            + struct.pack("<I4s", len(binary), b"BIN\x00") + bytes(binary))


def normal_value_spans(raw: bytes) -> list[tuple[int, int]]:
    doc, bin_start = FIT.parse_glb(raw)
    spans = []
    mesh = doc["meshes"][0]
    target_index = mesh["extras"]["targetNames"].index("mouth-open")
    for primitive in mesh["primitives"]:
        accessor = doc["accessors"][primitive["targets"][target_index]["NORMAL"]]
        if "sparse" in accessor:
            sparse = accessor["sparse"]
            spec = sparse["values"]
            view = doc["bufferViews"][spec["bufferView"]]
            start = bin_start + view.get("byteOffset", 0) + spec.get("byteOffset", 0)
            size = sparse["count"] * 12
        else:
            view = doc["bufferViews"][accessor["bufferView"]]
            start = bin_start + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
            size = accessor["count"] * 12
        spans.append((start, start + size))
    return spans


def run_stage(raw: bytes, directory: Path, sparse: bool = False) -> tuple[bytes, dict]:
    source = directory / ("sparse.glb" if sparse else "dense.glb")
    output = directory / ("sparse-out.glb" if sparse else "dense-out.glb")
    report = directory / ("sparse-report.json" if sparse else "dense-report.json")
    cap_source = directory / "viseme-morph-apply.ts"
    source.write_bytes(raw)
    cap_source.write_text(
        'export const MOUTH_OPEN_CAP = 0.3;\nconst CAPPED_FACS_TARGET = "mouth-open";\n',
        encoding="utf-8",
    )
    FIT.main(["--glb", str(source), "--output", str(output), "--report", str(report),
              "--cap-source", str(cap_source)])
    return output.read_bytes(), json.loads(report.read_text(encoding="utf-8"))


class FitCappedMorphNormalsTest(unittest.TestCase):
    def test_folding_strip_error_drops_below_five_degrees(self):
        raw = synthetic_glb(sparse_normals=False)
        with tempfile.TemporaryDirectory() as tmp:
            fitted, report = run_stage(raw, Path(tmp))
        angles = report["meshes"][0]["maxAngleDegrees"]["0.2"]
        self.assertGreater(angles["before"], 10.0)
        self.assertLess(angles["after"], 5.0)
        self.assertEqual(report["meshes"][0]["rewrittenValues"], 8)

        doc, bin_start = FIT.parse_glb(fitted)
        mesh = doc["meshes"][0]
        fitted_deltas = []
        for primitive in mesh["primitives"]:
            accessor = primitive["targets"][0]["NORMAL"]
            fitted_deltas.append(FIT.read_accessor(fitted, doc, bin_start, accessor))
        # Each duplicated ridge vertex receives one cross-primitive welded normal.
        np.testing.assert_allclose(fitted_deltas[0][1], fitted_deltas[1][0], atol=1e-6)
        np.testing.assert_allclose(fitted_deltas[0][3], fitted_deltas[1][2], atol=1e-6)

    def test_only_normal_value_bytes_change_dense_and_sparse(self):
        for sparse in (False, True):
            with self.subTest(sparse=sparse), tempfile.TemporaryDirectory() as tmp:
                raw = synthetic_glb(sparse_normals=sparse)
                fitted, report = run_stage(raw, Path(tmp), sparse=sparse)
                self.assertEqual(len(raw), len(fitted))
                expected = 4 if sparse else 8
                self.assertEqual(report["meshes"][0]["rewrittenValues"], expected)
                spans = normal_value_spans(raw)
                before = bytearray(raw)
                after = bytearray(fitted)
                self.assertTrue(any(before[start:end] != after[start:end] for start, end in spans))
                for start, end in spans:
                    before[start:end] = b"\0" * (end - start)
                    after[start:end] = b"\0" * (end - start)
                self.assertEqual(bytes(before), bytes(after))

    def test_refuses_cap_source_without_cap_constant(self):
        raw = synthetic_glb(sparse_normals=False)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            source = directory / "input.glb"
            output = directory / "output.glb"
            cap_source = directory / "missing-cap.ts"
            source.write_bytes(raw)
            cap_source.write_text('const CAPPED_FACS_TARGET = "mouth-open";\n', encoding="utf-8")
            with self.assertRaisesRegex(SystemExit, r"missing .*MOUTH_OPEN_CAP"):
                FIT.main(["--glb", str(source), "--output", str(output),
                          "--cap-source", str(cap_source)])
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
