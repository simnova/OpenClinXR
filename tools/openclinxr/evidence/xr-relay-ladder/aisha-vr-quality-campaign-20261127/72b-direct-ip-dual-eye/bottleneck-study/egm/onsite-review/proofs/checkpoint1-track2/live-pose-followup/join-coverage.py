"""Join physical Quest projection receipts to completed Mac renders."""

import gzip
import hashlib
import json
from pathlib import Path
import statistics
import struct
import sys


MATRIX_KEYS = ("capC2W_L", "capProj_L", "capC2W_R", "capProj_R")
YAW_PHASES = (0, 1, -1, 4, -4)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_trace(path):
    if path.is_file():
        return path.read_bytes()
    return gzip.decompress(path.with_name(path.name + ".gz").read_bytes())


def source_rows(raw):
    submits, poses = {}, {}
    malformed_startup = False
    for index, line in enumerate(raw.decode().splitlines()):
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            if index == 0 and '"ev":"startup"' in line and '"yaw_cycle":0,1,-1,4,-4,' in line:
                malformed_startup = True
                continue
            raise
        by_id = {"submit": submits, "render-pose": poses}.get(row["ev"])
        if by_id is not None:
            key = row["epoch"], row["pose_seq"]
            require(key not in by_id, f"Duplicate native record {row['ev']} {key}")
            by_id[key] = row
    return submits, poses, malformed_startup


def summarize(directory):
    receiver_path = directory / "result.json"
    producer_path = directory / "producer.jsonl"
    raw = {path.name: read_trace(path) for path in (producer_path, receiver_path)}
    receiver = json.loads(raw[receiver_path.name])
    live = receiver["liveDetails"]
    require(
        not receiver.get("error")
        and receiver["origin"] == "http://127.0.0.1:60612"
        and receiver["bootstrapRemovedBeforeMedia"]
        and receiver["closed"]
        and receiver["restore"]["rc"] == 0
        and live["proof"]
        and live["xrMode"] == "xr",
        f"Invalid hardware run or cleanup in {directory}",
    )
    submits, poses, malformed_startup = source_rows(raw[producer_path.name])
    phases = {yaw: [] for yaw in YAW_PHASES}
    seen = set()
    for receipt in live["receipts"]:
        key = receipt["epoch"], receipt["seq"]
        require(key not in seen, f"Duplicate receiver receipt {key}")
        seen.add(key)
        submit, pose = submits[key], poses[key]
        require(submit["rc"] == 0 and pose["gpu_completed"], f"Unproven render for {key}")
        require(receipt["outcome"] in ("drawn", "reject-coverage"), f"Unexpected receipt {receipt}")
        phases[submit["yaw_deg"]].append(receipt)
    require(len(seen) == live["receiptN"] and len(seen) < live["receiptCap"], "Incomplete receiver log")

    initial = live["initialCap"]
    initial_key = initial["epoch"], initial["poseSeq"]
    drawn_keys = {(r["epoch"], r["seq"]) for r in live["receipts"] if r["outcome"] == "drawn"}
    require(initial_key in drawn_keys, "Initial matrix sample missing successful stereo draw")
    capture = poses[initial_key]["capture_matrices"]
    require(len(capture) == len(MATRIX_KEYS), "Incomplete capture matrices")
    for key, matrix in zip(MATRIX_KEYS, capture):
        require(struct.pack("<16f", *matrix) == struct.pack("<16f", *initial[key]), f"Float32 mismatch in {key}")

    coverage = []
    for yaw, rows in phases.items():
        require(rows, f"No receiver receipts for yaw {yaw}")
        coverage.append({
            "captureYawDeg": yaw,
            "drawn": sum(r["outcome"] == "drawn" for r in rows),
            "attempted": len(rows),
            "medianViewerRelativeYawDeg": [
                round(statistics.median(r[k] for r in rows), 3) for k in ("yawL", "yawR")
            ],
        })
    total = sum(phase["drawn"] for phase in coverage)
    rejected = len(seen) - total
    require(total == live["pairedDraws"] == live["drawsL"] == live["drawsR"], "Stereo counter mismatch")
    require(rejected == live["rejectCoverage"] == live["rejects"] and not live["rejectZero"], "Reject counter mismatch")

    return {
        "id": receiver["id"],
        "arm": receiver["arm"],
        "origin": receiver["origin"],
        "route": receiver["route"],
        "pairedDraws": total,
        "coverageRejects": rejected,
        "matchedGpuCompletedFrames": len(seen),
        "initialFloat32Match": {"epoch": initial_key[0], "poseSeq": initial_key[1], "floats": 64},
        "coverage": coverage,
        "proximityRestored": True,
        "legacyMalformedStartupLines": int(malformed_startup),
        "rawSha256": {name: hashlib.sha256(data).hexdigest() for name, data in raw.items()},
    }


if __name__ == "__main__":
    print(json.dumps([summarize(Path(arg)) for arg in sys.argv[1:]], indent=2))
