#!/usr/bin/env python3
"""Refit capped morph-target normal deltas to the runtime's played weight range.

The GLB container and JSON are copied verbatim.  Only existing float32 VEC3
values belonging to the selected morph target's NORMAL accessors are replaced.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import struct
from pathlib import Path

import numpy as np


TOOL = "fit-capped-morph-normals"
_COMPONENT_DTYPE = {
    5120: np.dtype("i1"),
    5121: np.dtype("u1"),
    5122: np.dtype("<i2"),
    5123: np.dtype("<u2"),
    5125: np.dtype("<u4"),
    5126: np.dtype("<f4"),
}
_TYPE_COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
_REPORT_WEIGHTS = (0.1, 0.2, 0.3)
_CAP_RE = re.compile(
    r"export\s+const\s+MOUTH_OPEN_CAP\s*=\s*"
    r"([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*;"
)
_TARGET_RE = re.compile(r"(?:export\s+)?const\s+CAPPED_FACS_TARGET\s*=\s*([\"'])(.*?)\1\s*;")


def fail(message: str) -> None:
    raise SystemExit(f"{TOOL}: {message}")


def default_cap_source() -> Path:
    return Path(__file__).resolve().parents[5] / "packages/openclinxr/xr-dialogue-lib/viseme-core/src/viseme-morph-apply.ts"


def parse_cap_source(path: Path) -> tuple[float, str]:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        fail(f"cannot read cap source {path}: {exc}")
    cap_match = _CAP_RE.search(text)
    target_match = _TARGET_RE.search(text)
    missing = []
    if cap_match is None:
        missing.append("export const MOUTH_OPEN_CAP = <number>;")
    if target_match is None:
        missing.append('CAPPED_FACS_TARGET = "<name>";')
    if missing:
        fail(f"cap source {path} is missing " + " and ".join(missing))
    cap = float(cap_match.group(1))
    if not math.isfinite(cap) or cap <= 0.0:
        fail(f"MOUTH_OPEN_CAP must be finite and > 0, got {cap_match.group(1)!r}")
    target = target_match.group(2)
    if not target:
        fail("CAPPED_FACS_TARGET must not be empty")
    return cap, target


def parse_glb(raw: bytes) -> tuple[dict, int]:
    if len(raw) < 20 or raw[:4] != b"glTF":
        fail("input is not a GLB")
    version, total = struct.unpack_from("<II", raw, 4)
    if version != 2 or total != len(raw):
        fail(f"invalid GLB header (version={version}, declared={total}, actual={len(raw)})")
    offset = 12
    json_bytes = None
    bin_start = None
    while offset + 8 <= len(raw):
        length, chunk_type = struct.unpack_from("<I4s", raw, offset)
        start = offset + 8
        end = start + length
        if end > len(raw):
            fail("GLB chunk exceeds declared file length")
        if chunk_type == b"JSON" and json_bytes is None:
            json_bytes = raw[start:end]
        elif chunk_type == b"BIN\x00" and bin_start is None:
            bin_start = start
        offset = end
    if offset != len(raw) or json_bytes is None or bin_start is None:
        fail("GLB must contain valid JSON and BIN chunks")
    try:
        doc = json.loads(json_bytes)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        fail(f"invalid GLB JSON: {exc}")
    return doc, bin_start


def _view(doc: dict, index: int) -> dict:
    try:
        view = doc["bufferViews"][index]
    except (KeyError, IndexError, TypeError):
        fail(f"invalid bufferView index {index}")
    if view.get("buffer", 0) != 0:
        fail("only GLB buffer 0 accessors are supported")
    return view


def _read_rows(raw: bytes | bytearray, doc: dict, bin_start: int, view_index: int,
               byte_offset: int, count: int, dtype: np.dtype, components: int) -> np.ndarray:
    view = _view(doc, view_index)
    item_bytes = dtype.itemsize * components
    stride = int(view.get("byteStride", item_bytes))
    if stride < item_bytes:
        fail(f"bufferView {view_index} byteStride {stride} is smaller than item size {item_bytes}")
    start = bin_start + int(view.get("byteOffset", 0)) + int(byte_offset)
    end = start + (count - 1) * stride + item_bytes if count else start
    view_end = bin_start + int(view.get("byteOffset", 0)) + int(view["byteLength"])
    if start < bin_start or end > view_end or end > len(raw):
        fail(f"accessor data exceeds bufferView {view_index}")
    if stride == item_bytes:
        return np.frombuffer(raw, dtype=dtype, count=count * components, offset=start).reshape(count, components).copy()
    out = np.empty((count, components), dtype=dtype)
    for row in range(count):
        out[row] = np.frombuffer(raw, dtype=dtype, count=components, offset=start + row * stride)
    return out


def _sparse_indices(raw: bytes | bytearray, doc: dict, bin_start: int, sparse: dict) -> np.ndarray:
    spec = sparse["indices"]
    component = spec.get("componentType")
    if component not in (5121, 5123, 5125):
        fail(f"unsupported sparse index componentType {component}")
    values = _read_rows(raw, doc, bin_start, spec["bufferView"], spec.get("byteOffset", 0),
                        sparse["count"], _COMPONENT_DTYPE[component], 1)
    return values[:, 0].astype(np.int64)


def read_accessor(raw: bytes | bytearray, doc: dict, bin_start: int, index: int) -> np.ndarray:
    try:
        accessor = doc["accessors"][index]
        dtype = _COMPONENT_DTYPE[accessor["componentType"]]
        components = _TYPE_COMPONENTS[accessor["type"]]
        count = int(accessor["count"])
    except (KeyError, IndexError, TypeError) as exc:
        fail(f"invalid accessor {index}: {exc}")
    if accessor.get("bufferView") is None:
        out = np.zeros((count, components), dtype=dtype)
    else:
        out = _read_rows(raw, doc, bin_start, accessor["bufferView"], accessor.get("byteOffset", 0),
                         count, dtype, components)
    sparse = accessor.get("sparse")
    if sparse:
        indices = _sparse_indices(raw, doc, bin_start, sparse)
        if len(indices) and (indices.min() < 0 or indices.max() >= count):
            fail(f"sparse accessor {index} index is out of range")
        values_spec = sparse["values"]
        values = _read_rows(raw, doc, bin_start, values_spec["bufferView"],
                            values_spec.get("byteOffset", 0), sparse["count"], dtype, components)
        out[indices] = values
    return out[:, 0] if components == 1 else out


def _normal_write_spec(raw: bytes | bytearray, doc: dict, bin_start: int,
                       accessor_index: int) -> tuple[np.ndarray | None, int, int]:
    accessor = doc["accessors"][accessor_index]
    if accessor.get("componentType") != 5126 or accessor.get("type") != "VEC3":
        fail(f"NORMAL target accessor {accessor_index} must be float32 VEC3")
    sparse = accessor.get("sparse")
    if sparse:
        if accessor.get("bufferView") is not None:
            base_view = _view(doc, accessor["bufferView"])
            if int(base_view.get("byteStride", 12)) != 12:
                fail(f"NORMAL target accessor {accessor_index} is interleaved (byteStride != 12)")
        values = sparse["values"]
        view = _view(doc, values["bufferView"])
        if int(view.get("byteStride", 12)) != 12:
            fail(f"NORMAL target accessor {accessor_index} is interleaved (byteStride != 12)")
        indices = _sparse_indices(raw, doc, bin_start, sparse)
        start = bin_start + int(view.get("byteOffset", 0)) + int(values.get("byteOffset", 0))
        count = int(sparse["count"])
        if start + count * 12 > bin_start + int(view.get("byteOffset", 0)) + int(view["byteLength"]):
            fail(f"NORMAL target accessor {accessor_index} sparse values exceed their bufferView")
        return indices, start, count
    if accessor.get("bufferView") is None:
        fail(f"dense NORMAL target accessor {accessor_index} has no bufferView")
    view = _view(doc, accessor["bufferView"])
    if int(view.get("byteStride", 12)) != 12:
        fail(f"NORMAL target accessor {accessor_index} is interleaved (byteStride != 12)")
    start = bin_start + int(view.get("byteOffset", 0)) + int(accessor.get("byteOffset", 0))
    count = int(accessor["count"])
    if start + count * 12 > bin_start + int(view.get("byteOffset", 0)) + int(view["byteLength"]):
        fail(f"NORMAL target accessor {accessor_index} exceeds its bufferView")
    return None, start, count


def _unit(rows: np.ndarray) -> np.ndarray:
    lengths = np.linalg.norm(rows, axis=1, keepdims=True)
    return rows / np.maximum(lengths, 1e-30)


def _weld_positions(positions: np.ndarray) -> tuple[np.ndarray, int]:
    keys = np.round(positions.astype(np.float64), 6)
    _, ids = np.unique(keys, axis=0, return_inverse=True)
    return ids.astype(np.int64), int(ids.max() + 1) if len(ids) else 0


def _geometric_normals(positions: np.ndarray, deltas: np.ndarray, base_normals: np.ndarray,
                       weight: float, weld_ids: np.ndarray, weld_count: int,
                       triangles: np.ndarray) -> np.ndarray:
    deformed = positions + weight * deltas
    welded_pos = np.zeros((weld_count, 3), dtype=np.float64)
    counts = np.zeros(weld_count, dtype=np.float64)
    np.add.at(welded_pos, weld_ids, deformed)
    np.add.at(counts, weld_ids, 1.0)
    welded_pos /= np.maximum(counts[:, None], 1.0)
    face = np.cross(welded_pos[triangles[:, 1]] - welded_pos[triangles[:, 0]],
                    welded_pos[triangles[:, 2]] - welded_pos[triangles[:, 0]])
    sums = np.zeros((weld_count, 3), dtype=np.float64)
    for corner in range(3):
        np.add.at(sums, triangles[:, corner], face)
    lengths = np.linalg.norm(sums, axis=1)
    fallback = np.zeros_like(sums)
    np.add.at(fallback, weld_ids, base_normals)
    fallback = _unit(fallback)
    good = lengths > 1e-30
    sums[good] /= lengths[good, None]
    sums[~good] = fallback[~good]
    return sums[weld_ids]


def _max_angle(base: np.ndarray, deltas: np.ndarray, geometric: np.ndarray, weight: float,
               selected: np.ndarray) -> float:
    blended = base + weight * deltas
    blend_len = np.linalg.norm(blended, axis=1)
    geom_len = np.linalg.norm(geometric, axis=1)
    valid = selected & (blend_len > 1e-30) & (geom_len > 1e-30)
    if not valid.any():
        return 0.0
    dots = np.einsum("ij,ij->i", blended[valid] / blend_len[valid, None],
                     geometric[valid] / geom_len[valid, None])
    return float(np.degrees(np.arccos(np.clip(dots, -1.0, 1.0))).max())


def _primitive_triangles(raw: bytes | bytearray, doc: dict, bin_start: int,
                         primitive: dict, count: int, occurrence_offset: int) -> np.ndarray:
    if primitive.get("mode", 4) != 4:
        fail("only triangle-list primitives (mode 4) are supported")
    if "indices" in primitive:
        indices = read_accessor(raw, doc, bin_start, primitive["indices"]).astype(np.int64).reshape(-1)
    else:
        indices = np.arange(count, dtype=np.int64)
    if len(indices) % 3:
        fail("triangle-list index count is not divisible by 3")
    if len(indices) and (indices.min() < 0 or indices.max() >= count):
        fail("primitive index is outside its POSITION accessor")
    return indices.reshape(-1, 3) + occurrence_offset


def refit(raw: bytes, doc: dict, bin_start: int, target_name: str,
          weight_ref: float) -> tuple[bytes, list[dict]]:
    output = bytearray(raw)
    reports: list[dict] = []
    for mesh_index, mesh in enumerate(doc.get("meshes", [])):
        names = mesh.get("extras", {}).get("targetNames", [])
        if target_name not in names:
            continue
        target_index = names.index(target_name)
        parts = []
        offset = 0
        triangles = []
        for primitive_index, primitive in enumerate(mesh.get("primitives", [])):
            targets = primitive.get("targets", [])
            if target_index >= len(targets):
                continue
            target = targets[target_index]
            if "NORMAL" not in target:
                fail(f"mesh {mesh_index} primitive {primitive_index} target {target_name!r} is missing NORMAL")
            attributes = primitive.get("attributes", {})
            if "POSITION" not in attributes or "NORMAL" not in attributes:
                fail(f"mesh {mesh_index} primitive {primitive_index} is missing base POSITION or NORMAL")
            positions = read_accessor(raw, doc, bin_start, attributes["POSITION"]).astype(np.float64)
            normals = read_accessor(raw, doc, bin_start, attributes["NORMAL"]).astype(np.float64)
            if positions.shape != normals.shape or positions.ndim != 2 or positions.shape[1] != 3:
                fail(f"mesh {mesh_index} primitive {primitive_index} POSITION/NORMAL shapes differ")
            if "POSITION" in target:
                position_delta = read_accessor(raw, doc, bin_start, target["POSITION"]).astype(np.float64)
            else:
                position_delta = np.zeros_like(positions)
            normal_delta = read_accessor(raw, doc, bin_start, target["NORMAL"]).astype(np.float64)
            if position_delta.shape != positions.shape or normal_delta.shape != positions.shape:
                fail(f"mesh {mesh_index} primitive {primitive_index} morph accessor count does not match POSITION")
            write_indices, write_start, write_count = _normal_write_spec(
                raw, doc, bin_start, target["NORMAL"])
            if write_indices is not None and len(write_indices) != write_count:
                fail(f"NORMAL target accessor {target['NORMAL']} sparse index count mismatch")
            triangles.append(_primitive_triangles(raw, doc, bin_start, primitive, len(positions), offset))
            parts.append({
                "positions": positions,
                "normals": normals,
                "position_delta": position_delta,
                "normal_delta": normal_delta,
                "write_indices": write_indices,
                "write_start": write_start,
                "write_count": write_count,
            })
            offset += len(positions)
        if not parts:
            continue
        positions = np.concatenate([part["positions"] for part in parts])
        normals = np.concatenate([part["normals"] for part in parts])
        position_delta = np.concatenate([part["position_delta"] for part in parts])
        before = np.concatenate([part["normal_delta"] for part in parts])
        occurrence_triangles = np.concatenate(triangles)
        weld_ids, weld_count = _weld_positions(positions)
        welded_triangles = weld_ids[occurrence_triangles]
        geometric_ref = _geometric_normals(positions, position_delta, normals, weight_ref,
                                            weld_ids, weld_count, welded_triangles)
        fitted_all = (geometric_ref - normals) / weight_ref
        after = before.copy()
        selected = np.zeros(len(after), dtype=bool)
        rewritten = 0
        part_offset = 0
        for part in parts:
            count = len(part["positions"])
            local_fitted = fitted_all[part_offset:part_offset + count]
            write_indices = part["write_indices"]
            values = local_fitted if write_indices is None else local_fitted[write_indices]
            if len(values) != part["write_count"]:
                fail("NORMAL target write count does not match accessor storage")
            payload = np.asarray(values, dtype="<f4").tobytes(order="C")
            start = part["write_start"]
            output[start:start + len(payload)] = payload
            if write_indices is None:
                after[part_offset:part_offset + count] = local_fitted
                selected[part_offset:part_offset + count] = True
            else:
                after[part_offset + write_indices] = values
                selected[part_offset + write_indices] = True
            rewritten += len(values)
            part_offset += count
        angles = {}
        for weight in _REPORT_WEIGHTS:
            geometric = _geometric_normals(positions, position_delta, normals, weight,
                                            weld_ids, weld_count, welded_triangles)
            angles[f"{weight:.1f}"] = {
                "before": _max_angle(normals, before, geometric, weight, selected),
                "after": _max_angle(normals, after, geometric, weight, selected),
            }
        reports.append({
            "meshIndex": mesh_index,
            "meshName": mesh.get("name", ""),
            "rewrittenValues": rewritten,
            "maxAngleDegrees": angles,
        })
    if not reports:
        fail(f"no mesh primitives carry target {target_name!r}")
    return bytes(output), reports


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--glb", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--target", default=None)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--cap-source", type=Path, default=default_cap_source())
    args = parser.parse_args(argv)

    weight_ref, source_target = parse_cap_source(args.cap_source)
    target = args.target or source_target
    try:
        raw = args.glb.read_bytes()
    except OSError as exc:
        fail(f"cannot read input GLB {args.glb}: {exc}")
    doc, bin_start = parse_glb(raw)
    fitted, meshes = refit(raw, doc, bin_start, target, weight_ref)
    try:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(fitted)
        if args.report:
            report = {
                "input": str(args.glb),
                "output": str(args.output),
                "capSource": str(args.cap_source),
                "target": target,
                "weightReference": weight_ref,
                "meshes": meshes,
            }
            args.report.parent.mkdir(parents=True, exist_ok=True)
            args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    except OSError as exc:
        fail(f"cannot write output: {exc}")
    print(f"{TOOL}: rewrote {sum(m['rewrittenValues'] for m in meshes)} values across "
          f"{len(meshes)} mesh(es) for {target!r} at w_ref={weight_ref:g}")


if __name__ == "__main__":
    main()
