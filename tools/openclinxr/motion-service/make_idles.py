#!/usr/bin/env python3
"""Write the looped idle clips every person in the app plays on top of their own pose.

Usage:
    python make_idles.py <output.json> [--steps 15]

Kimodo makes ten seconds of quiet standing or sitting per prompt and seed. Each clip is kept as
SMALL CHANGES from its own average pose, in the person's frame (x their left, y up, z forward), so
one file fits every body: the app adds the changes to whatever pose that person already holds and
pins the feet (and a seated person's hands) itself. The clip is smoothed below 1 Hz, because
Kimodo's sitting clips tremble, and its last two seconds are blended into its first to loop.

`rotations[bone]` are rotation vectors relative to the bone above it in BONES, in 1e-4 rad;
`hips` is the pelvis shift divided by hip height, in 1e-4. Ten samples a second.
Exit status 1: a clip moved less than a living person does, or enough to leave the pose.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from keyposes import kimodo_frame  # noqa: E402
from rig import mat_to_rotvec  # noqa: E402

FPS, SECONDS, BLEND_SECONDS, STRIDE, CUTOFF_HZ = 30, 10.0, 2.0, 3, 1.0
CLIPS = {
    "standing": [
        ("A person stands still and relaxed, breathing calmly, shifting their weight slightly from one foot to the other.", 1),
        ("A person stands still and relaxed, breathing calmly, shifting their weight slightly from one foot to the other.", 3),
        ("A person stands idle.", 1),
    ],
    "seated": [
        ("A seated person waits, shifting slightly and looking around, hands on their thighs.", 1),
        ("A seated person waits, shifting slightly and looking around, hands on their thighs.", 3),
        ("A person sits still on a chair with hands resting on their lap, breathing calmly.", 1),
    ],
}
# Our bone -> (Kimodo joint whose world rotation it follows, our bone above it).
BONES = {
    "spine05": (1, None),
    "spine03": (2, "spine05"),
    "spine01": (3, "spine03"),
    "neck02": (5, "spine01"),
    "head": (6, "neck02"),
    "upperarm01.L": (12, "spine01"),
    "upperarm01.R": (40, "spine01"),
    "lowerarm01.L": (13, "upperarm01.L"),
    "lowerarm01.R": (41, "upperarm01.R"),
}


def low_pass(x: np.ndarray) -> np.ndarray:
    """Gaussian smoothing over time, -3 dB at CUTOFF_HZ; the ends are mirrored."""
    sigma = FPS * np.sqrt(np.log(2) / 2) / (np.pi * CUTOFF_HZ)
    r = int(4 * sigma)
    kernel = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    padded = np.pad(x, ((r, r), (0, 0)), mode="reflect")
    return np.stack([np.convolve(padded[:, i], kernel / kernel.sum(), "valid") for i in range(x.shape[1])], 1)


def loop(x: np.ndarray) -> np.ndarray:
    """Blend the clip's tail into its head, then centre it: the last sample runs on into the first."""
    n = int(BLEND_SECONDS * FPS)
    w = (np.arange(n) / n)[:, None]
    w = w * w * (3 - 2 * w)
    body = x[:-n].copy()
    body[:n] = w * x[:n] + (1 - w) * x[-n:]
    return body - body.mean(0)


def mean_rotation(rots: np.ndarray) -> np.ndarray:
    u, _, vt = np.linalg.svd(rots.sum(0))
    return u @ np.diag([1, 1, np.sign(np.linalg.det(u @ vt))]) @ vt


def idle_from_clip(joints: np.ndarray, rotations: np.ndarray) -> dict:
    """Loopable changes from the clip's average pose, in the person's frame."""
    f = kimodo_frame(joints.mean(0))
    side = np.array([f["side"][0], 0, f["side"][2]])
    side /= np.linalg.norm(side)
    frame = np.stack([side, [0, 1, 0], np.cross(side, [0, 1, 0])])  # world -> person
    world = {}
    for bone, (joint, _) in BONES.items():
        mean = mean_rotation(rotations[:, joint])
        world[bone] = np.stack([frame @ r @ mean.T @ frame.T for r in rotations[:, joint]])
    tracks = {}
    for bone, (_, above) in BONES.items():
        rel = world[bone] if above is None else world[bone] @ world[above].transpose(0, 2, 1)
        tracks[bone] = loop(low_pass(np.stack([mat_to_rotvec(r) for r in rel])))
    hip_height = float(joints[:, 0, 1].mean() - joints[:, :, 1].min())
    hips = loop(low_pass(joints[:, 0] @ frame.T)) / hip_height
    return {"hips": hips, "rotations": tracks}


def check(posture: str, idle: dict) -> list[str]:
    """Reasons to refuse a clip: lifeless, or no longer a small change to the person's own pose."""
    out = []
    chest = np.degrees(np.abs(idle["rotations"]["spine05"]).max())
    head = np.degrees(np.linalg.norm(np.ptp(idle["rotations"]["head"], axis=0)))
    if posture == "standing" and np.ptp(idle["hips"][:, [0, 2]], axis=0).max() < 0.008:
        out.append("hips hardly move")
    if head < 0.5 and chest < 0.3:
        out.append("upper body hardly moves")
    for bone, track in idle["rotations"].items():
        if np.degrees(np.linalg.norm(track, axis=1).max()) > 15:
            out.append(f"{bone} leaves the pose")
        steps = np.degrees(np.linalg.norm(np.diff(np.vstack([track, track[:1]]), axis=0), axis=1)).max() * FPS
        if steps > 40:
            out.append(f"{bone} moves at {steps:.0f} deg/s")
    if np.abs(idle["hips"]).max() > 0.05:
        out.append("hips leave the pose")
    return out


def pack(idle: dict) -> dict:
    ints = lambda x: [int(v) for v in np.rint(x[::STRIDE] * 1e4).reshape(-1)]  # noqa: E731
    return {"hips": ints(idle["hips"]), "rotations": {b: ints(t) for b, t in idle["rotations"].items()}}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--steps", type=int, default=15)
    ap.add_argument("--models-dir", default=os.environ.get("KIMODO_MODELS_DIR", str(Path.home() / ".openclinxr-tools/motion-service/models")))
    a = ap.parse_args()
    from generators import KimodoGenerator

    generator = KimodoGenerator(a.models_dir, steps=a.steps)
    generator.load()
    out, refused = {"schema": "openclinxr.idle-life.v1", "samplesPerSecond": FPS // STRIDE, "clips": {}}, 0
    for posture, wanted in CLIPS.items():
        out["clips"][posture] = []
        for prompt, seed in wanted:
            clip = generator.generate(prompt, SECONDS, seed, a.steps)
            idle = idle_from_clip(np.asarray(clip["posed_joints"], float), np.asarray(clip["global_rot_mats"], float))
            problems = check(posture, idle)
            size = {b: round(float(np.degrees(np.linalg.norm(np.ptp(t, axis=0)))), 1) for b, t in idle["rotations"].items()}
            print(posture, seed, "hips", np.round(np.ptp(idle["hips"], axis=0) * 100, 1), size, problems or "ok")
            refused += bool(problems)
            if not problems:
                out["clips"][posture].append(pack(idle))
    Path(a.output).write_text(json.dumps(out, separators=(",", ":")) + "\n")
    return int(refused > 0)


if __name__ == "__main__":
    sys.exit(main())
