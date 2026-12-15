"""Restrict the MPFB inner-mouth dilation to its anatomical UV islands.

The MPFB inside-mouth texture and base OBJ share the basemesh UV atlas.  A
large dilation is needed to reach the lip-wall island across its UV seam, but
must not paint unrelated islands that happen to be nearby in atlas space.
"""

from __future__ import annotations

import pathlib
from collections import defaultdict
from collections.abc import Iterable, Mapping

import numpy as np
from numpy.typing import NDArray


BoolMask = NDArray[np.bool_]
LabelImage = NDArray[np.int32]


def dilate_binary_mask(mask: BoolMask, radius_px: int) -> BoolMask:
    """Return an 8-connected square dilation without scipy or Blender."""
    if mask.ndim != 2:
        raise ValueError("mask must be HxW")
    if radius_px < 0:
        raise ValueError("radius_px must be non-negative")
    result = mask.astype(bool, copy=True)
    for _ in range(radius_px):
        padded = np.pad(result, 1, mode="constant", constant_values=False)
        result = (
            padded[:-2, :-2]
            | padded[:-2, 1:-1]
            | padded[:-2, 2:]
            | padded[1:-1, :-2]
            | padded[1:-1, 1:-1]
            | padded[1:-1, 2:]
            | padded[2:, :-2]
            | padded[2:, 1:-1]
            | padded[2:, 2:]
        )
    return result


def restrict_dilated_mask_to_uv_islands(
    undilated_mask: BoolMask,
    dilated_mask: BoolMask,
    island_labels: LabelImage,
    seam_adjacency: Mapping[int, Iterable[int]] | None = None,
    *,
    gutter_px: int = 2,
) -> BoolMask:
    """Keep dilation on source islands and their direct seam neighbours.

    Label zero is atlas background.  ``seam_adjacency`` represents UV islands
    that use the same mesh vertex on opposite sides of a UV seam.  Only direct
    neighbours are included: transitive expansion would eventually admit
    distant body islands through the main skin chart.

    The small gutter preserves texture filtering outside the selected surface,
    while the final subtraction guarantees that no non-selected island texel
    can receive the mouth colour.
    """
    if undilated_mask.ndim != 2 or dilated_mask.ndim != 2:
        raise ValueError("mouth masks must be HxW")
    if undilated_mask.shape != dilated_mask.shape:
        raise ValueError("undilated and dilated masks must have equal shape")
    if island_labels.shape != undilated_mask.shape:
        raise ValueError("island_labels must match the mouth mask shape")
    if gutter_px < 0:
        raise ValueError("gutter_px must be non-negative")

    source_labels = {
        int(label) for label in np.unique(island_labels[undilated_mask]) if label > 0
    }
    if not source_labels:
        raise ValueError("undilated mouth mask does not overlap a UV island")

    permitted_labels = set(source_labels)
    if seam_adjacency is not None:
        for label in source_labels:
            permitted_labels.update(int(v) for v in seam_adjacency.get(label, ()))
    permitted_labels.discard(0)

    permitted_surface = np.isin(island_labels, tuple(sorted(permitted_labels)))
    other_surface = (island_labels > 0) & ~permitted_surface
    allowed = dilate_binary_mask(permitted_surface, gutter_px) & ~other_surface
    return dilated_mask.astype(bool, copy=False) & allowed


def _parse_obj_uv_faces(
    obj_path: pathlib.Path,
) -> tuple[NDArray[np.float64], list[tuple[list[int], list[int]]]]:
    uvs: list[tuple[float, float]] = []
    faces: list[tuple[list[int], list[int]]] = []
    with obj_path.open("r", encoding="utf-8", errors="replace") as source:
        for line in source:
            if line.startswith("vt "):
                fields = line.split()
                uvs.append((float(fields[1]), float(fields[2])))
            elif line.startswith("f "):
                vertex_indices: list[int] = []
                uv_indices: list[int] = []
                for token in line.split()[1:]:
                    fields = token.split("/")
                    if len(fields) < 2 or not fields[1]:
                        raise ValueError(f"OBJ face lacks UV index: {token!r}")
                    vertex_indices.append(int(fields[0]) - 1)
                    uv_indices.append(int(fields[1]) - 1)
                if len(uv_indices) >= 3:
                    faces.append((vertex_indices, uv_indices))
    if not uvs or not faces:
        raise ValueError(f"OBJ has no usable UV faces: {obj_path}")
    return np.asarray(uvs, dtype=np.float64), faces


def _uv_island_components(
    faces: list[tuple[list[int], list[int]]],
) -> tuple[NDArray[np.int32], dict[int, set[int]]]:
    parent = np.arange(len(faces), dtype=np.int32)

    def find(value: int) -> int:
        while parent[value] != value:
            parent[value] = parent[parent[value]]
            value = int(parent[value])
        return value

    def union(left: int, right: int) -> None:
        left_root = find(left)
        right_root = find(right)
        if left_root != right_root:
            parent[right_root] = left_root

    uv_edges: dict[tuple[int, int], int] = {}
    for face_index, (_, uv_indices) in enumerate(faces):
        for first, second in zip(uv_indices, uv_indices[1:] + uv_indices[:1]):
            edge = (first, second) if first < second else (second, first)
            previous = uv_edges.get(edge)
            if previous is None:
                uv_edges[edge] = face_index
            else:
                union(face_index, previous)

    roots = np.asarray([find(i) for i in range(len(faces))], dtype=np.int32)
    _, zero_based = np.unique(roots, return_inverse=True)
    face_labels = zero_based.astype(np.int32) + 1

    vertex_islands: dict[int, set[int]] = defaultdict(set)
    for face_index, (vertex_indices, _) in enumerate(faces):
        label = int(face_labels[face_index])
        for vertex_index in vertex_indices:
            vertex_islands[vertex_index].add(label)

    adjacency: dict[int, set[int]] = defaultdict(set)
    for labels in vertex_islands.values():
        if len(labels) > 1:
            for label in labels:
                adjacency[label].update(labels - {label})
    return face_labels, dict(adjacency)


def _rasterize_triangle(
    labels: LabelImage,
    uv_points: NDArray[np.float64],
    label: int,
) -> None:
    height, width = labels.shape
    points = uv_points * np.asarray((width, height), dtype=np.float64)
    lower = np.maximum((0, 0), np.floor(points.min(axis=0)).astype(int))
    upper = np.minimum(
        (width - 1, height - 1), np.ceil(points.max(axis=0)).astype(int)
    )
    if np.any(upper < lower):
        return

    xs = np.arange(lower[0], upper[0] + 1, dtype=np.float64) + 0.5
    ys = np.arange(lower[1], upper[1] + 1, dtype=np.float64) + 0.5
    grid_x, grid_y = np.meshgrid(xs, ys)
    first, second, third = points
    denominator = (second[1] - third[1]) * (first[0] - third[0]) + (
        third[0] - second[0]
    ) * (first[1] - third[1])
    if abs(denominator) < 1e-12:
        return
    bary_first = (
        (second[1] - third[1]) * (grid_x - third[0])
        + (third[0] - second[0]) * (grid_y - third[1])
    ) / denominator
    bary_second = (
        (third[1] - first[1]) * (grid_x - third[0])
        + (first[0] - third[0]) * (grid_y - third[1])
    ) / denominator
    inside = (
        (bary_first >= -1e-9)
        & (bary_second >= -1e-9)
        & (bary_first + bary_second <= 1.0 + 1e-9)
    )
    view = labels[lower[1] : upper[1] + 1, lower[0] : upper[0] + 1]
    view[inside] = label


def rasterize_obj_uv_islands(
    obj_path: str | pathlib.Path,
    width: int,
    height: int,
) -> tuple[LabelImage, dict[int, set[int]]]:
    """Rasterize OBJ UV islands and return direct seam adjacency."""
    if width <= 0 or height <= 0:
        raise ValueError("raster dimensions must be positive")
    path = pathlib.Path(obj_path)
    uvs, faces = _parse_obj_uv_faces(path)
    face_labels, adjacency = _uv_island_components(faces)
    labels = np.zeros((height, width), dtype=np.int32)
    for face_index, (_, uv_indices) in enumerate(faces):
        for offset in range(1, len(uv_indices) - 1):
            triangle = np.asarray(
                (uv_indices[0], uv_indices[offset], uv_indices[offset + 1]),
                dtype=np.int64,
            )
            _rasterize_triangle(labels, uvs[triangle], int(face_labels[face_index]))
    return labels, adjacency


def restrict_inner_mouth_mask_from_obj(
    undilated_mask: BoolMask,
    dilated_mask: BoolMask,
    obj_path: str | pathlib.Path,
    *,
    gutter_px: int = 2,
) -> BoolMask:
    """Build and apply the MPFB base-OBJ UV-island restriction."""
    height, width = undilated_mask.shape
    labels, adjacency = rasterize_obj_uv_islands(obj_path, width, height)
    return restrict_dilated_mask_to_uv_islands(
        undilated_mask,
        dilated_mask,
        labels,
        adjacency,
        gutter_px=gutter_px,
    )
