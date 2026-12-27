#!/usr/bin/env python3
"""GNM HEAD (V4) -> OpenClinXR (MPFB2) rig mapping: loader/validator + pure rotation helpers.

The mapping data lives in rig_mapping.json (same directory). GNM rotations are
``world_aligned`` *parent-relative deltas expressed in world axes*: a joint rotation
is that joint's own delta relative to its parent, expressed in world axes -- it is
NOT a total world rotation for the joint. Measured on GNM V4: for head-weighted
vertices the total rotation is ``R_neck * R_head`` (error 5e-6), not ``R_head``
alone. Converting a world-aligned delta to a target bone's local rotation uses that
bone's rest world rotation ``R_rest``::

    R_local = R_rest^-1 * R_world_delta * R_rest

So GNM neck-slice, head and eye rotations go into ``world_delta_to_bone_local``
directly, and standard FK composes the parents: the world delta
``R_world_anim * R_rest_world^-1`` at neck03 is ``R_neck`` (the distributed neck
fractions compose under FK), at head it is ``R_neck * R_head``, and at eye.L /
eye.R it is ``R_neck * R_head * R_eye`` (intermediate bones at rest contribute the
identity delta). The glTF node rotation for a bone is ``rest_local * R_local``,
where ``R_local`` is the output of ``world_delta_to_bone_local`` and ``rest_local``
is the bone's rest-local rotation
(``R_rest_world_parent^-1 * R_rest_world_bone``; for a root, its rest world
rotation). FK multiplies those node rotations down the chain.

The incremental step ``R_parent_world^-1 * R_total_world`` is only for callers who
start from a *total* world rotation wanted at a bone: that total must first be made
parent-relative before calling ``world_delta_to_bone_local``. Applying that step to
GNM input would strip the neck rotation and is wrong, because GNM rotations are
already parent-relative. ``distribute_neck_rotation`` implements the neck fan-out
on the same basis: neck01/neck02/neck03 fractions are parent-relative world-aligned
scaled copies of the single GNM neck delta, each converted with its own rest world
matrix; standard FK composes them to the full delta at neck03.

All matrix helpers are pure Python (3x3, row-major sequences of sequences); no numpy
dependency. Vectors/matrices may be any sequence-of-sequences of numbers.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any, Dict, Mapping, Optional, Sequence, Tuple

_MAP_PATH = Path(__file__).resolve().parent / "rig_mapping.json"

EXPECTED_JOINTS = [
    # (index, name, parentIndex, parentName)
    (0, "neck", -1, None),
    (1, "head", 0, "neck"),
    (2, "left_eye", 1, "head"),
    (3, "right_eye", 1, "head"),
]
NECK_BONES = ["neck01", "neck02", "neck03"]
WEIGHT_SUM_TOL = 1e-6


# --------------------------------------------------------------------------
# 3x3 helpers
# --------------------------------------------------------------------------

Mat3 = Tuple[Tuple[float, float, float], ...]


def _to_mat3(m: Sequence[Sequence[float]]) -> Mat3:
    rows = tuple(tuple(float(m[i][j]) for j in range(3)) for i in range(3))
    return rows  # type: ignore[return-value]


def identity3() -> Mat3:
    return ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))


def transpose3(m: Sequence[Sequence[float]]) -> Mat3:
    a = _to_mat3(m)
    return tuple(tuple(a[j][i] for j in range(3)) for i in range(3))  # type: ignore[return-value]


def matmul3(a: Sequence[Sequence[float]], b: Sequence[Sequence[float]]) -> Mat3:
    x, y = _to_mat3(a), _to_mat3(b)
    return tuple(
        tuple(sum(x[i][k] * y[k][j] for k in range(3)) for j in range(3)) for i in range(3)
    )  # type: ignore[return-value]


def rotation_from_axis_angle(axis: Sequence[float], angle: float) -> Mat3:
    ax, ay, az = (float(axis[0]), float(axis[1]), float(axis[2]))
    n = math.sqrt(ax * ax + ay * ay + az * az)
    if n < 1e-12:
        return identity3()
    ax, ay, az = ax / n, ay / n, az / n
    c, s = math.cos(angle), math.sin(angle)
    t = 1.0 - c
    return (
        (t * ax * ax + c, t * ax * ay - s * az, t * ax * az + s * ay),
        (t * ax * ay + s * az, t * ay * ay + c, t * ay * az - s * ax),
        (t * ax * az - s * ay, t * ay * az + s * ax, t * az * az + c),
    )


def axis_angle_from_rotation(m: Sequence[Sequence[float]]) -> Tuple[Tuple[float, float, float], float]:
    a = _to_mat3(m)
    trace = a[0][0] + a[1][1] + a[2][2]
    cosang = max(-1.0, min(1.0, (trace - 1.0) / 2.0))
    angle = math.acos(cosang)
    if angle < 1e-9:
        return (1.0, 0.0, 0.0), 0.0
    if math.pi - angle < 1e-6:
        # 180-degree case: axis from the diagonal.
        xx = (a[0][0] + 1.0) / 2.0
        yy = (a[1][1] + 1.0) / 2.0
        zz = (a[2][2] + 1.0) / 2.0
        if xx >= yy and xx >= zz:
            ax = math.sqrt(max(xx, 0.0))
            ay = a[0][1] / (2.0 * ax) if ax > 1e-12 else 0.0
            az = a[0][2] / (2.0 * ax) if ax > 1e-12 else 0.0
        elif yy >= zz:
            ay = math.sqrt(max(yy, 0.0))
            ax = a[0][1] / (2.0 * ay) if ay > 1e-12 else 0.0
            az = a[1][2] / (2.0 * ay) if ay > 1e-12 else 0.0
        else:
            az = math.sqrt(max(zz, 0.0))
            ax = a[0][2] / (2.0 * az) if az > 1e-12 else 0.0
            ay = a[1][2] / (2.0 * az) if az > 1e-12 else 0.0
        n = math.sqrt(ax * ax + ay * ay + az * az) or 1.0
        return (ax / n, ay / n, az / n), angle
    denom = 2.0 * math.sin(angle)
    axis = (
        (a[2][1] - a[1][2]) / denom,
        (a[0][2] - a[2][0]) / denom,
        (a[1][0] - a[0][1]) / denom,
    )
    return axis, angle


def scaled_rotation(m: Sequence[Sequence[float]], weight: float) -> Mat3:
    """Rotation with the same axis as ``m`` and angle scaled by ``weight``."""
    axis, angle = axis_angle_from_rotation(m)
    return rotation_from_axis_angle(axis, angle * float(weight))


# --------------------------------------------------------------------------
# World-aligned <-> bone-local conversion
# --------------------------------------------------------------------------


def world_delta_to_bone_local(
    r_world_delta: Sequence[Sequence[float]],
    r_rest_world: Sequence[Sequence[float]],
) -> Mat3:
    """R_local = R_rest^-1 * R_world_delta * R_rest (R_rest assumed orthonormal).

    ``r_world_delta`` is a parent-relative delta expressed in world axes. GNM
    head/eye (and scaled neck-slice) rotations are exactly that, so pass them
    directly; standard FK composes the parents. The resulting glTF node rotation
    is ``rest_local * R_local`` (see module docstring). Only a caller starting
    from a *total* world rotation should first form the parent-relative
    incremental ``R_parent_world^-1 * R_total_world`` and pass that instead;
    applying that step to GNM input would strip the parent (neck) rotation.
    """
    rest_t = transpose3(r_rest_world)
    return matmul3(matmul3(rest_t, r_world_delta), r_rest_world)


def bone_local_to_world_delta(
    r_local: Sequence[Sequence[float]],
    r_rest_world: Sequence[Sequence[float]],
) -> Mat3:
    """Inverse of world_delta_to_bone_local: R_world = R_rest * R_local * R_rest^-1.

    Returns the parent-relative world-axis delta corresponding to ``r_local``
    (the inverse of the direct GNM input convention described above).
    """
    rest = _to_mat3(r_rest_world)
    return matmul3(matmul3(rest, r_local), transpose3(rest))


def distribute_neck_rotation(
    r_world_delta_neck: Sequence[Sequence[float]],
    rest_world_by_bone: Mapping[str, Sequence[Sequence[float]]],
    *,
    weights: Optional[Mapping[str, float]] = None,
    mapping: Optional[Mapping[str, Any]] = None,
) -> Dict[str, Mat3]:
    """Fan the single GNM neck world delta out over neck01/neck02/neck03.

    Each bone gets ``scaled_rotation(delta, weight)`` -- a parent-relative
    world-aligned slice of the GNM neck delta -- converted to its local space via
    its rest world rotation, for direct use as that bone's ``R_local`` (glTF node
    rotation ``rest_local * R_local``). Standard FK top-down
    neck01 -> neck02 -> neck03 composes the slices to the full ``R_neck`` at
    neck03 (see module docstring). Weights come from ``weights`` if given, else
    from ``mapping`` (validated), else from the default rig_mapping.json, where
    they are authored defaults, not measured values.
    """
    if weights is None:
        if mapping is None:
            mapping = load_mapping()
        weights = mapping["neckRotationDistribution"]["weights"]  # type: ignore[index]
    missing = [b for b in NECK_BONES if b not in rest_world_by_bone]
    if missing:
        raise ValueError(f"missing rest world matrices for neck bones: {missing}")
    out: Dict[str, Mat3] = {}
    for bone in NECK_BONES:
        w = float(weights[bone])  # type: ignore[index]
        scaled = scaled_rotation(r_world_delta_neck, w)
        out[bone] = world_delta_to_bone_local(scaled, rest_world_by_bone[bone])
    return out


# --------------------------------------------------------------------------
# Mapping load / validate
# --------------------------------------------------------------------------


def validate_mapping(data: Any) -> Dict[str, Any]:
    """Validate a parsed rig_mapping.json structure. Raises ValueError on any problem."""
    if not isinstance(data, dict):
        raise ValueError("mapping must be a JSON object")
    for key in ("schemaVersion", "gnm", "joints", "neckRotationDistribution", "leftRightConvention", "gaps"):
        if key not in data:
            raise ValueError(f"mapping missing top-level key: {key}")

    joints = data["joints"]
    if not isinstance(joints, list) or len(joints) != 4:
        raise ValueError("mapping joints must be a list of 4 entries")

    by_index: Dict[int, Any] = {}
    for j in joints:
        if not isinstance(j, dict):
            raise ValueError("each joint must be an object")
        for key in ("index", "name", "parentIndex", "parentName", "templatePositionGlTF",
                    "targetBonesMPFB2", "annyAlias", "mixamoName", "existsInReferenceGLB"):
            if key not in j:
                raise ValueError(f"joint {j.get('name', '?')} missing key: {key}")
        idx = j["index"]
        if idx in by_index:
            raise ValueError(f"duplicate joint index: {idx}")
        by_index[idx] = j

    if set(by_index) != {0, 1, 2, 3}:
        raise ValueError(f"joint indices must be exactly 0..3, got {sorted(by_index)}")

    for idx, name, parent_idx, parent_name in EXPECTED_JOINTS:
        j = by_index[idx]
        if j["name"] != name:
            raise ValueError(f"joint {idx} must be named {name!r}, got {j['name']!r}")
        if j["parentIndex"] != parent_idx:
            raise ValueError(f"joint {name} parentIndex must be {parent_idx}, got {j['parentIndex']}")
        if j["parentName"] != parent_name:
            raise ValueError(f"joint {name} parentName must be {parent_name!r}, got {j['parentName']!r}")
        pos = j["templatePositionGlTF"]
        if not (isinstance(pos, list) and len(pos) == 3 and all(
            isinstance(x, (int, float)) and math.isfinite(float(x)) for x in pos
        )):
            raise ValueError(f"joint {name} templatePositionGlTF must be 3 finite numbers")
        targets = j["targetBonesMPFB2"]
        if not (isinstance(targets, list) and targets and all(isinstance(t, str) and t for t in targets)):
            raise ValueError(f"joint {name} targetBonesMPFB2 must be a non-empty list of bone names")
        anny = j["annyAlias"]
        if not (isinstance(anny, dict) and isinstance(anny.get("runtimeName"), str) and anny["runtimeName"]):
            raise ValueError(f"joint {name} annyAlias.runtimeName must be a non-empty string")
        if not (isinstance(j["mixamoName"], str) and j["mixamoName"].startswith("mixamorig:")):
            raise ValueError(f"joint {name} mixamoName must start with 'mixamorig:'")
        exists = j["existsInReferenceGLB"]
        if not (isinstance(exists, dict) and exists and all(isinstance(v, bool) for v in exists.values())):
            raise ValueError(f"joint {name} existsInReferenceGLB must be a non-empty map of booleans")

    # Explicit rotation-composition rule (optional for older mappings, but must
    # be a non-empty string when present).
    rule = data.get("rotationCompositionRule")
    if rule is not None and not (isinstance(rule, str) and rule.strip()):
        raise ValueError("rotationCompositionRule must be a non-empty string when present")

    # Left/right sign convention (GNM glTF: +X is the subject's left).
    if not float(by_index[2]["templatePositionGlTF"][0]) > 0:
        raise ValueError("left_eye template x must be > 0 (subject's left is +X)")
    if not float(by_index[3]["templatePositionGlTF"][0]) < 0:
        raise ValueError("right_eye template x must be < 0")

    # Neck distribution.
    dist = data["neckRotationDistribution"]
    if not isinstance(dist, dict):
        raise ValueError("neckRotationDistribution must be an object")
    if list(dist.get("bones", [])) != NECK_BONES:
        raise ValueError(f"neckRotationDistribution.bones must be {NECK_BONES}")
    if by_index[0]["targetBonesMPFB2"] != NECK_BONES:
        raise ValueError("neck joint targetBonesMPFB2 must equal the distribution bones")
    weights = dist.get("weights")
    if not isinstance(weights, dict) or set(weights) != set(NECK_BONES):
        raise ValueError("neckRotationDistribution.weights must have exactly neck01/neck02/neck03")
    for bone, w in weights.items():
        if not (isinstance(w, (int, float)) and math.isfinite(float(w)) and 0.0 < float(w) <= 1.0):
            raise ValueError(f"neck weight for {bone} must be in (0, 1], got {w!r}")
    total = sum(float(w) for w in weights.values())
    if abs(total - 1.0) > WEIGHT_SUM_TOL:
        raise ValueError(f"neck weights must sum to 1, got {total}")
    if "weightSum" in dist and abs(float(dist["weightSum"]) - total) > WEIGHT_SUM_TOL:
        raise ValueError("neckRotationDistribution.weightSum disagrees with weights")
    return data


def load_mapping(path: Optional[str] = None) -> Dict[str, Any]:
    p = Path(path) if path else _MAP_PATH
    with open(p, "r", encoding="utf-8") as f:
        data = json.load(f)
    return validate_mapping(data)


def left_right_convention(mapping: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    m = mapping if mapping is not None else load_mapping()
    by_name = {j["name"]: j for j in m["joints"]}  # type: ignore[union-attr]
    return {
        "gnmLeftEyeX": float(by_name["left_eye"]["templatePositionGlTF"][0]),
        "gnmRightEyeX": float(by_name["right_eye"]["templatePositionGlTF"][0]),
        "subjectLeftIsPlusX": True,
        "note": m["leftRightConvention"]["gnm"],  # type: ignore[index]
        "referenceNote": m["leftRightConvention"]["referenceGLB"],  # type: ignore[index]
    }


if __name__ == "__main__":
    _m = load_mapping()
    print(json.dumps(left_right_convention(_m), indent=2))
    print("neck weights:", _m["neckRotationDistribution"]["weights"])
