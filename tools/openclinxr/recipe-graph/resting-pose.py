#!/usr/bin/env python3
"""PHY9 resting_pose step: settle one person onto the layout's support.

Runs pose-settle/settle.py (MuJoCo, offline) for the person GLB against the
support GLB the room layout chose, then:

- files whose own HARD checks failed refuse the step with a plain sentence;
- the two known open faults — the head gap and gown-cloth contact (hand
  cloth crossing, seat-front cloth crossing) — are recorded in the pose
  JSON's `warnings` and printed to the log, never failing the step;
- the written pose JSON is settle.py's output plus `warnings`, dumped
  deterministically (same inputs give the same bytes), carrying settle's own
  input fingerprints (`person_sha256`, `support_sha256`, verified here);
- a posed preview GLB (the person GLB with the pose's node rotations and the
  root translation written in) is written beside it for the recipe picture.

Stdlib only at import time, so the recipe describe shim can read this
parser without a physics environment.
"""

import argparse
import hashlib
import json
import os
import struct
import subprocess
import sys

HEAD_GAP_PREFIX = "head_gap"
HAND_CLOTH_PREFIXES = ("handL_no_cloth_crossing", "handR_no_cloth_crossing")
SEAT_CLOTH_MM_LIMIT = 5.0


def classify_pose(pose):
    """(warnings, hard_failures) check names from a settle pose dict."""
    failed = pose.get("failed_checks") or []
    warnings = []
    hard = []
    for name in failed:
        if not isinstance(name, str):
            continue
        if name.startswith(HEAD_GAP_PREFIX) or name.startswith(HAND_CLOTH_PREFIXES):
            warnings.append(name)
        else:
            hard.append(name)
    meas = pose.get("measurements") or {}
    seat_cloth = meas.get("seat_cloth_crossing_mm")
    if isinstance(seat_cloth, (int, float)) and seat_cloth > SEAT_CLOTH_MM_LIMIT:
        warnings.append("seat_cloth_crossing_mm")
    return warnings, hard


def warning_sentence(name, pose):
    meas = pose.get("measurements") or {}
    if name.startswith(HEAD_GAP_PREFIX):
        head = meas.get("head") or {}
        gap = head.get("gap_mm")
        detail = f" (head gap {gap:.1f} mm)" if isinstance(gap, (int, float)) else ""
        return f"warning: {name}{detail} — known open fault, recorded, not a failure"
    if name == "seat_cloth_crossing_mm":
        return (
            f"warning: seat_cloth_crossing_mm ({meas.get('seat_cloth_crossing_mm'):.1f} mm of gown cloth "
            "at the seat front) — known open fault, recorded, not a failure"
        )
    side = name[4] if len(name) > 4 else "?"
    crossing = meas.get(f"hand{side}_cloth_crossing_mm")
    detail = f" ({crossing:.1f} mm)" if isinstance(crossing, (int, float)) else ""
    return f"warning: {name}{detail} — gown-cloth contact, known open fault, recorded, not a failure"


def clean_value(o):
    if isinstance(o, float):
        return round(float(o), 6)
    if isinstance(o, dict):
        return {k: clean_value(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean_value(v) for v in o]
    return o


def dump_pose(path, pose):
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    with open(path, "w") as f:
        f.write(json.dumps(clean_value(pose), sort_keys=True, indent=1) + "\n")


def sha256_file(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def write_posed_glb(person_path, pose, out_path):
    """The person GLB with pose node rotations (and root translation) written in."""
    with open(person_path, "rb") as f:
        data = f.read()
    if data[:4] != b"glTF":
        raise ValueError("not a GLB file: " + str(person_path))
    json_len = struct.unpack("<I", data[12:16])[0]
    js = json.loads(data[20 : 20 + json_len])
    remainder = data[20 + json_len :]
    bones = pose.get("bones") or {}
    root_pos = pose.get("root_position_support_frame") or [0, 0, 0]
    for node in js.get("nodes", []):
        name = node.get("name")
        if name in bones:
            node["rotation"] = [float(v) for v in bones[name]]
            if name == "root":
                node["translation"] = [float(v) for v in root_pos]
    json_bytes = json.dumps(js, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    json_bytes += b" " * ((4 - len(json_bytes) % 4) % 4)
    total = 12 + 8 + len(json_bytes) + len(remainder)
    directory = os.path.dirname(os.path.abspath(out_path))
    os.makedirs(directory, exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
        f.write(json_bytes)
        f.write(remainder)


def settle_script():
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.normpath(os.path.join(here, "..", "asset-pipeline", "pose-settle", "settle.py"))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Settle a person onto their support and write the resting pose (PHY9).")
    ap.add_argument("--person", required=True, help="clothed person GLB (the bundle GLB)")
    ap.add_argument("--support", required=True, help="support GLB the room layout chose")
    ap.add_argument("--support-kind", required=True, choices=["bed", "stretcher", "exam_table", "chair"])
    ap.add_argument("--posture", required=True, choices=["supine", "seated"])
    ap.add_argument("--out", required=True, help="resting pose JSON to write")
    ap.add_argument("--posed-out", required=True, help="posed preview GLB to write")
    a = ap.parse_args(argv)

    tmp_out = a.out + ".settle-tmp.json"
    proc = subprocess.run(
        [
            sys.executable,
            settle_script(),
            "--person", a.person,
            "--support", a.support,
            "--support-kind", a.support_kind,
            "--posture", a.posture,
            "--out", tmp_out,
        ],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        reason = (proc.stderr or proc.stdout or "").strip().splitlines()
        detail = reason[-1] if reason else f"exit {proc.returncode}"
        print(f"resting pose refused: {detail}", file=sys.stderr)
        return 1
    try:
        with open(tmp_out) as f:
            pose = json.loads(f.read())
    except (OSError, ValueError) as e:
        print(f"resting pose refused: the settle tool wrote no readable pose ({e})", file=sys.stderr)
        return 1
    finally:
        if os.path.exists(tmp_out):
            os.remove(tmp_out)
    if pose.get("person_sha256") != sha256_file(a.person) or pose.get("support_sha256") != sha256_file(a.support):
        print("resting pose refused: the person or support changed while settling.", file=sys.stderr)
        return 1
    warnings, hard = classify_pose(pose)
    if hard:
        print(
            "resting pose failed its checks: " + ", ".join(hard)
            + " — fix the person or the support, then build again.",
            file=sys.stderr,
        )
        return 1
    pose["warnings"] = warnings
    dump_pose(a.out, pose)
    write_posed_glb(a.person, pose, a.posed_out)
    for name in warnings:
        print(warning_sentence(name, pose))
    print("wrote " + a.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
