#!/usr/bin/env python3
"""Extract GNM HEAD (V4) rig facts for the Blender export -- run with the GNM venv python.

Loads the GNM model (gnm.shape.gnm_numpy, V4/HEAD), and writes an .npz with:
  skinning_weights          (4, N) float32, rows = joints [neck, head, left_eye, right_eye]
  joint_names               (4,) unicode
  joint_parent_indices      (4,) int
  template_joint_positions  (4, 3) float64, glTF space (+Y up, metres, face +Z)
  vg_<name>                 (N,) float32 vertex-group masks for anatomical groups
  vertex_group_names        the names stored

The Blender-side script (export_and_render_gnm_head.py) has no gnm dependency; it reads
this file. Vertex order here is the model order, which is also the POSITION order of the
sample GLBs (verified in the Blender script by identical index buffers across samples).

Prints a JSON summary (joint positions at full precision, per-joint weighted centroids and
their distance to the template joint, per-group vertex counts) so the numbers can be audited.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

DEFAULT_OUTPUT = (
    "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/"
    "openclinxr-gnm-trial-01/renders/gnm_rig_data.npz"
)

# Anatomical groups used for studio-neutral material assignment in Blender.
# Priority is applied Blender-side; here we just dump every requested mask that exists.
GROUPS = [
    "pupils",
    "irises",
    "scleras",
    "eye_exteriors",
    "teeth",
    "gums",
    "tongue",
    "upper_lip",
    "lower_lip",
    "ears",
    "eyes",
    "left_eye",
    "right_eye",
    "upper_teeth_and_gums",
    "lower_teeth_and_gums",
    "mouth_sock",
    "skin",
    "skin_exterior",
]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--output", default=DEFAULT_OUTPUT)
    args = ap.parse_args()

    from gnm.shape import gnm_numpy

    g = gnm_numpy.GNM.from_remote(
        version=gnm_numpy.GNMMajorVersion.V4,
        variant=gnm_numpy.GNMVariant.HEAD,
    )

    weights = np.asarray(g.skinning_weights, dtype=np.float32)  # (4, N)
    names = [str(n) for n in g.joint_names]
    parents = [int(p) for p in g.joint_parent_indices]
    positions = np.asarray(g.template_joint_positions, dtype=np.float64)  # (4, 3)
    nverts = int(weights.shape[1])

    payload = {
        "skinning_weights": weights,
        "joint_names": np.array(names),
        "joint_parent_indices": np.array(parents, dtype=np.int64),
        "template_joint_positions": positions,
    }

    group_counts = {}
    stored_groups = []
    for name in GROUPS:
        try:
            mask = np.asarray(g.vertex_group(name), dtype=np.float32)
        except Exception:
            continue
        if mask.shape != (nverts,):
            continue
        payload[f"vg_{name}"] = mask
        stored_groups.append(name)
        group_counts[name] = {
            "count_gt_0.5": int((mask > 0.5).sum()),
            "count_nonzero": int((mask > 0).sum()),
        }
    payload["vertex_group_names"] = np.array(stored_groups)

    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez(out, **payload)

    # Sanity: weighted centroid of each joint's skin vs the template joint position,
    # using the bind-pose template vertices (same vertex order as samples).
    verts = np.asarray(g.template_vertex_positions, dtype=np.float64)
    centroids = []
    for j, jname in enumerate(names):
        w = weights[j].astype(np.float64)
        total = w.sum()
        cen = (verts * w[:, None]).sum(axis=0) / total if total > 0 else np.zeros(3)
        centroids.append(
            {
                "joint": jname,
                "template_position": [float(x) for x in positions[j]],
                "weighted_centroid": [float(x) for x in cen],
                "distance": float(np.linalg.norm(cen - positions[j])),
                "weight_sum": float(total),
                "dominant_vertex_count_gt_0.5": int((weights[j] > 0.5).sum()),
            }
        )

    summary = {
        "output": str(out),
        "num_vertices": nverts,
        "joint_names": names,
        "joint_parent_indices": parents,
        "rotation_frame": str(getattr(g, "rotation_frame", "")),
        "weight_row_sums_min_max": [
            float(weights.sum(axis=0).min()),
            float(weights.sum(axis=0).max()),
        ],
        "centroids": centroids,
        "vertex_groups": group_counts,
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
