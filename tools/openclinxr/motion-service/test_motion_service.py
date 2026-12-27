"""Tests for the motion service. No models: the generator is stubbed.

Run: ~/.openclinxr-tools/motion-service/venv/bin/python -m unittest \\
    test_motion_service -v   (from this directory)
"""

from __future__ import annotations

import json
import sys
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import collision  # noqa: E402
import movements  # noqa: E402
from engine import JobQueue, MotionEngine, StubGenerator  # noqa: E402
from rig import RestingPose, Skeleton, fk_all, fk_with_deltas  # noqa: E402
import numpy as np  # noqa: E402


def _synthetic_nodes() -> list[dict]:
    def node(name, parent, t):
        return {"name": name, "parent": parent, "translation": t}

    nodes = [
        node("root", None, [0, 0, 0]),
        node("spine03", "root", [0, 0.35, 0]),
        node("upperleg01.R", "root", [-0.16, -0.05, 0.05]),
        node("lowerleg01.R", "upperleg01.R", [0, 0, 0.35]),
        node("foot.R", "lowerleg01.R", [0, -0.40, 0]),
        node("upperleg01.L", "root", [0.16, -0.05, 0.05]),
        node("lowerleg01.L", "upperleg01.L", [0, 0, 0.35]),
        node("foot.L", "lowerleg01.L", [0, -0.40, 0]),
    ]
    for side, x in (("R", -0.20), ("L", 0.20)):
        nodes += [
            node(f"shoulder01.{side}", "spine03", [x, 0.05, 0]),
            node(f"upperarm01.{side}", f"shoulder01.{side}", [0, 0, 0]),
            node(f"lowerarm01.{side}", f"upperarm01.{side}", [0, -0.28, 0]),
            node(f"wrist.{side}", f"lowerarm01.{side}", [0, -0.26, 0]),
            node(f"finger3-1.{side}", f"wrist.{side}", [0, -0.08, 0]),
        ]
    return nodes


def synthetic_skeleton() -> Skeleton:
    return Skeleton.from_dict({"nodes": _synthetic_nodes()})


def synthetic_pose() -> dict:
    return {
        "root_position_support_frame": [0, 0.45, 0],
        "bones": {},
        "segments": [
            {
                "name": "thighR", "kind": "capsule", "p0": [-0.16, 0.40, 0.05],
                "p1": [-0.16, 0.40, 0.40], "radius": 0.075,
            },
            {"name": "thighL", "kind": "capsule", "p0": [0.16, 0.40, 0.05], "p1": [0.16, 0.40, 0.40], "radius": 0.075},
            {
                "name": "pelvis", "kind": "ellipsoid", "center": [0, 0.45, 0.05],
                "axes": [[1, 0, 0], [0, 1, 0], [0, 0, 1]], "size": [0.30, 0.18, 0.20],
            },
        ],
        "support_kind": "chair",
        "posture": "seated",
    }


def synthetic_request(**over) -> dict:
    req = {
        "movement": "raise-right-arm",
        "person": "synthetic",
        "posture": "seated",
        "duration": 1.5,
        "seed": 7,
        "rig": {"skeleton": {"nodes": _synthetic_nodes()}},
        "resting_pose": synthetic_pose(),
    }
    req.update(over)
    return req


class MovementListTest(unittest.TestCase):
    def test_list_is_valid_and_covers_the_brief(self):
        movs = movements.load_movements()
        ids = {m["id"] for m in movs}
        self.assertEqual(
            ids,
            {
                "raise-right-arm", "raise-left-arm", "raise-both-arms", "shrug",
                "lean-forward", "deep-breath", "turn-head", "wave", "point-at-monitor",
            },
        )
        for mov in movs:
            lowered = " ".join(movements.prompt_sentence(mov, "lying").lower().split())
            self.assertNotIn("folded on", lowered)
            self.assertNotIn("on one side", lowered)

    def test_sentence_resolves_to_lying_prompt(self):
        movs = movements.load_movements()
        got = movements.resolve({"prompt": "Please raise your right arm", "posture": "lying"}, movs)
        self.assertEqual(got["movement_id"], "raise-right-arm")
        self.assertIn("lying on their back", got["prompt"])


class EngineTest(unittest.TestCase):
    def test_same_seed_same_output_with_stub(self):
        eng = MotionEngine(StubGenerator())
        r1 = eng.generate(synthetic_request())
        r2 = eng.generate(synthetic_request())
        self.assertTrue(r1["ok"])
        self.assertEqual(
            json.dumps(r1["tracks"], sort_keys=True),
            json.dumps(r2["tracks"], sort_keys=True),
        )
        self.assertEqual(r1["tracks"], r2["tracks"])

    def test_start_and_end_equal_resting_pose(self):
        eng = MotionEngine(StubGenerator())
        res = eng.generate(synthetic_request())
        for bone, vals in res["tracks"].items():
            self.assertEqual(vals[:3], [0.0, 0.0, 0.0], bone)
            self.assertEqual(vals[-3:], [0.0, 0.0, 0.0], bone)
        skel = synthetic_skeleton()
        pose = RestingPose.load(synthetic_pose())
        world = fk_all(skel, pose)
        rest_wrist = world[skel.name2idx["wrist.R"]][:3, 3]
        deltas = {b: np.array(v[:3], float) for b, v in res["tracks"].items()}
        got = fk_with_deltas(skel, pose, world, deltas, {"wrist.R"})
        np.testing.assert_allclose(got["wrist.R"][1], rest_wrist, atol=1e-9)

    def test_stub_raises_right_wrist_only(self):
        eng = MotionEngine(StubGenerator())
        res = eng.generate(synthetic_request())
        skel = synthetic_skeleton()
        pose = RestingPose.load(synthetic_pose())
        world = fk_all(skel, pose)
        rises = {}
        for side in ("R", "L"):
            name = f"wrist.{side}"
            rest = world[skel.name2idx[name]][1, 3]
            best = rest
            for f in range(res["frames"]):
                d = {b: np.array(v[f * 3 : f * 3 + 3]) for b, v in res["tracks"].items()}
                got = fk_with_deltas(skel, pose, world, d, {name})
                best = max(best, got[name][1][1])
            rises[side] = best - rest
        self.assertGreater(rises["R"], 0.05)
        self.assertLess(rises["L"], 0.01)


class CollisionTest(unittest.TestCase):
    def test_hand_pushed_through_thigh_is_corrected(self):
        skel = synthetic_skeleton()
        pose = RestingPose.load(synthetic_pose())
        world = fk_all(skel, pose)
        frames = 30
        env = np.sin(np.pi * np.linspace(0, 1, frames)) ** 2
        tracks = {
            "upperarm01.R": [round(float(v), 4) for v in np.outer(env, [-1.2, 0.0, 0.0]).reshape(-1)]
        }
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"upperarm01.R"})
        fixed, report = collision.correct_tracks(
            skel, pose, world, tracks, {"upperarm01.R"}, surfaces
        )
        self.assertGreater(report["worst_depth_before_mm"], 5.0)
        self.assertLessEqual(report["worst_depth_after_mm"], 0.5)
        self.assertGreater(report["corrected_frames"], 0)
        # Corrected wrist stays out of the thigh capsule at every frame.
        for f in range(frames):
            d = {b: np.array(v[f * 3 : f * 3 + 3]) for b, v in fixed.items()}
            got = fk_with_deltas(skel, pose, world, d, {"wrist.R", "finger3-1.R"})
            for _name, (_rot, pos) in got.items():
                depth, _n, _s = collision.worst_depth(pos, surfaces)
                self.assertLessEqual(depth, 0.0005)


    def test_trunk_carried_hand_is_corrected_via_spine(self):
        # Lean-style track: only the spine moves; the hand is carried into the
        # thigh capsule and must be lifted by adjusting the spine bones.
        skel = synthetic_skeleton()
        pose = RestingPose.load(synthetic_pose())
        world = fk_all(skel, pose)
        frames = 30
        env = np.sin(np.pi * np.linspace(0, 1, frames)) ** 2
        tracks = {
            "spine03": [round(float(v), 4) for v in np.outer(env, [-0.6, 0.0, 0.0]).reshape(-1)]
        }
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"spine03"})
        fixed, report = collision.correct_tracks(
            skel, pose, world, tracks, {"spine03"}, surfaces
        )
        self.assertGreater(report["worst_depth_before_mm"], 5.0)
        self.assertLessEqual(report["worst_depth_after_mm"], 0.5)


class QueueTest(unittest.TestCase):
    def test_replacement_and_late(self):
        started = threading.Event()

        def slow_run(request):
            started.set()
            time.sleep(0.4)
            return {"ok": True, "status": "done"}

        queue = JobQueue(slow_run)
        first = queue.submit({"person": "p1"})
        self.assertTrue(started.wait(timeout=2.0))
        waiting = queue.submit({"person": "p1"})
        replacement = queue.submit({"person": "p1"}, deadline_ms=50)
        self.assertTrue(waiting.event.wait(timeout=2.0))
        self.assertEqual(waiting.result["status"], "superseded")
        self.assertTrue(first.event.wait(timeout=3.0))
        self.assertEqual(first.result["status"], "done")
        self.assertTrue(replacement.event.wait(timeout=2.0))
        self.assertEqual(replacement.result["status"], "late")

    def test_fallback_clip_loads(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            clip = {"ok": True, "tracks": {"upperarm01.R": [0.0, 0.0, 0.0]}, "frames": 1}
            Path(tmp, "f41__seated__wave.json").write_text(json.dumps(clip))
            eng = MotionEngine.__new__(MotionEngine)
            eng.fallback_dir = Path(tmp)
            got = eng.fallback_clip("f41", "seated", "wave")
            self.assertEqual(got["source"], "fallback")
            self.assertIsNone(eng.fallback_clip("f41", "seated", "shrug"))


if __name__ == "__main__":
    unittest.main()
