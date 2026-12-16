#!/usr/bin/env python3
"""Close a hospital gown's foot-end sightline with its existing front/back hem ring.

The regular clinical gown is a knee-length open tube.  On a recumbent actor a foot-end
viewer can look through that tube at the groin even though the front wall covers the lap
from above.  This index-only stage triangulates the existing lowest boundary loop so the
front panel continues between the thighs to the back hem.  No vertex attribute, material,
skin, UV, node, or bind matrix changes.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/gown_lap_panel.py \
    --glb IN.glb --out OUT.glb \
    [--provenance IN.provenance.json --output-provenance OUT.provenance.json]
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

import garment_finish
from garment_finish import write_sidecar
from glb_index_io import append_index_arrays, decode, read_glb, write_glb

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/gown_lap_panel.py"
GOWN_TOKEN = "openclinxr_real_garment_hospital_gown_mesh"
HEM_TOLERANCE_M = 1e-5


def _ordered_hem_loop(position: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    hem = np.flatnonzero(position[:, 1] <= float(position[:, 1].min()) + HEM_TOLERANCE_M)
    if len(hem) < 8:
        raise ValueError(f"gown hem has only {len(hem)} vertices")
    is_hem = np.zeros(len(position), dtype=bool)
    is_hem[hem] = True
    edges = np.concatenate((triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]))
    edges = np.unique(np.sort(edges[is_hem[edges].all(1)], axis=1), axis=0)
    neighbours: dict[int, list[int]] = {int(i): [] for i in hem}
    for a, b in edges:
        neighbours[int(a)].append(int(b))
        neighbours[int(b)].append(int(a))
    bad = {i: n for i, n in neighbours.items() if len(n) != 2}
    if bad:
        raise ValueError(f"gown hem is not one closed two-neighbour loop: {bad}")
    start = int(hem[np.argmax(position[hem, 0])])
    ordered = [start]
    previous = -1
    current = start
    while True:
        candidates = [i for i in neighbours[current] if i != previous]
        following = candidates[0]
        if following == start:
            break
        if following in ordered:
            raise ValueError("gown hem loop repeats before closing")
        ordered.append(following)
        previous, current = current, following
    if len(ordered) != len(hem):
        raise ValueError(f"gown hem loop covers {len(ordered)} of {len(hem)} vertices")
    return np.asarray(ordered, dtype=np.int64)


def _lap_triangles(position: np.ndarray, loop: np.ndarray) -> np.ndarray:
    # The procedural hem is convex.  A fan reuses its existing skinned/UV'd vertices and
    # therefore cannot introduce a new bind or accessor failure.  Point the cap normal
    # downward in bind space (out of the open hem); the gown material is also double-sided.
    fan = np.asarray([(loop[0], loop[k], loop[k + 1]) for k in range(1, len(loop) - 1)], dtype=np.int64)
    normal_y = np.cross(
        position[fan[:, 1]] - position[fan[:, 0]],
        position[fan[:, 2]] - position[fan[:, 0]],
    )[:, 1].sum()
    if normal_y > 0:
        fan = fan[:, [0, 2, 1]]
    area = np.linalg.norm(
        np.cross(position[fan[:, 1]] - position[fan[:, 0]], position[fan[:, 2]] - position[fan[:, 0]]),
        axis=1,
    ) * 0.5
    if float(area.min()) < 1e-10:
        raise ValueError("gown lap panel contains a degenerate triangle")
    return fan


def run(src: Path, dest: Path) -> dict:
    doc, blob = read_glb(str(src))
    matches = [m for m in doc.get("meshes", []) if m.get("name") == GOWN_TOKEN]
    if len(matches) != 1 or len(matches[0].get("primitives", [])) != 1:
        raise ValueError(f"expected one single-primitive {GOWN_TOKEN}, found {len(matches)}")
    mesh = matches[0]
    primitive = mesh["primitives"][0]
    position = decode(doc, blob, primitive["attributes"]["POSITION"]).astype(float)
    indices = decode(doc, blob, primitive["indices"]).reshape(-1, 3).astype(np.int64)
    loop = _ordered_hem_loop(position, indices)
    lap = _lap_triangles(position, loop)
    combined = np.concatenate((indices, lap)).ravel()

    out = bytearray(blob)
    old_accessor = doc["accessors"][primitive["indices"]]
    new = append_index_arrays(doc, out, {"gown_lap_panel": combined}, old_accessor["componentType"])
    primitive["indices"] = new["gown_lap_panel"]
    primitive.setdefault("extras", {})["openClinXrGownLapPanel"] = {
        "stage": TOOL,
        "method": "triangulated_existing_bind_pose_hem_loop_index_only",
        "hemVertexCount": int(len(loop)),
        "triangleCount": int(len(lap)),
        "hemLowestY": float(position[loop, 1].min()),
        "frontHemY": float(position[loop[np.argmax(position[loop, 2])], 1]),
        "preserves": ["POSITION", "NORMAL", "JOINTS_0", "WEIGHTS_0", "TEXCOORD_0", "material", "skin"],
    }
    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    dest.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(dest), doc, bytes(out))
    return {
        "gown": GOWN_TOKEN,
        "hem_vertices": int(len(loop)),
        "lap_triangles_added": int(len(lap)),
        "bind_hem_lowest_y": round(float(position[loop, 1].min()), 6),
        "bind_front_hem_y": round(float(position[loop[np.argmax(position[loop, 2])], 1]), 6),
        "index_only": True,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--glb", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--provenance", type=Path)
    parser.add_argument("--output-provenance", type=Path)
    args = parser.parse_args()
    pre = args.glb.read_bytes()
    report = run(args.glb, args.out)
    if args.provenance:
        provenance_out = args.output_provenance or args.provenance
        provenance_out.parent.mkdir(parents=True, exist_ok=True)
        garment_finish.TOOL = TOOL
        write_sidecar(
            args.provenance,
            provenance_out,
            pre,
            args.out.read_bytes(),
            [],
            report,
            why="recumbent hospital-gown hem closed with an index-only lap panel: " + str(report),
        )
    print(args.out.name, report)


if __name__ == "__main__":
    main()
