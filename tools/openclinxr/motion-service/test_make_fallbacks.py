"""PHY11 tests for make_fallbacks: one command writes the fallback set for
the people of one built bundle from their saved resting poses, and refuses
a clip whose checks fail (nothing written).

Run: mise exec -- python3 tools/openclinxr/motion-service/test_make_fallbacks.py
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_motion_service as base  # noqa: E402
from engine import MotionEngine, StubGenerator  # noqa: E402
from make_fallbacks import monitor_direction_for_actor, run_fallbacks  # noqa: E402
import collision  # noqa: E402

collision.CORRECTION_BUDGET_S = 60.0


def _bundle(tmp: Path, actors: list[dict]) -> dict:
    pose_path = tmp / "pose.json"
    pose_path.write_text(json.dumps(base.extended_pose()))
    bundle_actors = []
    for actor in actors:
        entry = {"actorId": actor["actorId"], "skeleton": {"nodes": base._extended_nodes()}}
        if actor.get("with_pose", True):
            entry["restingPose"] = str(pose_path)
        bundle_actors.append(entry)
    return {"actors": bundle_actors, "room": {}}


class _FakeEngine:
    def __init__(self, result):
        self.result = result
        self.calls = []

    def generate(self, request):
        self.calls.append(request)
        return dict(self.result)


class MakeFallbacksTest(unittest.TestCase):
    def test_stub_engine_writes_a_checked_calculated_clip(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bundle = _bundle(tmp_path, [{"actorId": "f41"}])
            engine = MotionEngine(StubGenerator())
            summary = run_fallbacks(engine, bundle, tmp_path / "out", movement_ids=["turn-head"])
            self.assertEqual(summary["refused"], [])
            self.assertEqual(len(summary["written"]), 1)
            written = tmp_path / "out" / "f41__seated__turn-head.json"
            self.assertTrue(written.is_file())
            clip = json.loads(written.read_text())
            self.assertTrue(clip["ok"])
            self.assertTrue(clip["checks"]["passed"])

    def test_checks_failed_clip_is_refused_and_nothing_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bundle = _bundle(tmp_path, [{"actorId": "f41"}])
            engine = _FakeEngine(
                {"ok": False, "status": "failed_checks", "checks": {"passed": False, "failed": ["step"]}}
            )
            summary = run_fallbacks(engine, bundle, tmp_path / "out", movement_ids=["wave"])
            self.assertEqual(summary["written"], [])
            self.assertEqual(len(summary["refused"]), 1)
            self.assertEqual(summary["refused"][0]["reason"], "checks_failed:step")
            self.assertFalse((tmp_path / "out" / "f41__seated__wave.json").exists())

    def test_ok_without_passing_checks_is_also_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bundle = _bundle(tmp_path, [{"actorId": "f41"}])
            engine = _FakeEngine({"ok": True, "checks": {"passed": False, "failed": ["hand_depth"]}})
            summary = run_fallbacks(engine, bundle, tmp_path / "out", movement_ids=["wave"])
            self.assertEqual(summary["written"], [])
            self.assertEqual(summary["refused"][0]["reason"], "checks_failed:hand_depth")

    def test_actor_without_saved_resting_pose_is_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bundle = _bundle(tmp_path, [{"actorId": "standing1", "with_pose": False}])
            engine = _FakeEngine({"ok": True, "checks": {"passed": True}})
            summary = run_fallbacks(engine, bundle, tmp_path / "out", movement_ids=["wave"])
            self.assertEqual(engine.calls, [])
            self.assertEqual(summary["skipped"][0]["reason"], "resting_pose_unavailable")

    def test_point_at_monitor_without_layout_is_skipped_not_guessed(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bundle = _bundle(tmp_path, [{"actorId": "f41"}])
            engine = _FakeEngine({"ok": True, "checks": {"passed": True}})
            summary = run_fallbacks(engine, bundle, tmp_path / "out", movement_ids=["point-at-monitor"])
            self.assertEqual(engine.calls, [])
            self.assertEqual(summary["skipped"][0]["reason"], "monitor_unavailable")

    def test_correction_does_not_flatten_a_clip_when_rest_hands_penetrate(self):
        # PHY11 regression: a settled resting pose whose hands rest a few mm
        # into a surface (g1 lying patient: 4.1 mm into the pad) made
        # correct_tracks "repair" every frame toward rest -- no trial can
        # clear an absolute bar when rest itself is below it -- flattening
        # even unrelated tracks (turn-head came out all-zero yet passed).
        # Correction is now baseline-relative, like check_tracks.
        from rig import RestingPose, Skeleton, fk_all

        skel = Skeleton.from_dict({"nodes": base._extended_nodes()})
        pose = RestingPose.load(base.extended_pose())
        world = fk_all(skel, pose)
        hand_points = [p for points in collision.HAND_POINTS.values() for p in points if p in skel.name2idx]
        lowest_hand_y = min(world[skel.name2idx[p]][2, 3] for p in hand_points)
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"head"})
        surfaces = surfaces + [{"name": "pad", "kind": "plane", "y": float(lowest_hand_y + 0.004)}]
        frames = 90
        ramp_x = (
            __import__("numpy").sin(__import__("numpy").pi * __import__("numpy").arange(frames) / (frames - 1)) ** 2
        )
        import numpy as np

        track = [float(v) for v in np.outer(np.radians(40) * ramp_x, [0, 0, -1]).reshape(-1)]
        corrected, _report = collision.correct_tracks(skel, pose, world, {"head": track}, {"head"}, surfaces)
        self.assertGreater(max(abs(x) for x in corrected["head"]), 0.2)
        checks = collision.check_tracks(skel, pose, world, corrected, surfaces)
        self.assertTrue(checks["passed"], checks)

    def test_monitor_direction_lying_bed_points_toward_the_feet(self):
        # PHY11b: bed head axis is +X in the support frame, so a monitor
        # past the foot end (plan east of a west-headed bed) is -X in the
        # service frame, not +X. The old anatomical decomposition assumed
        # head toward -X for every support and flipped this by 180 deg.
        plan = {
            "items": [
                {
                    "actorId": "p1",
                    "kind": "support",
                    "supportKind": "bed",
                    "centre": {"x": 1.0, "z": 2.0},
                    "rotationDeg": 0,
                    "localW": 2.1,
                    "localD": 0.9,
                },
                {"equipmentId": "bedside-monitor", "kind": "equipment", "centre": {"x": 3.7, "z": 2.0}},
            ]
        }
        direction = monitor_direction_for_actor(plan, "p1", "lying", "bed")
        self.assertIsNotNone(direction)
        self.assertAlmostEqual(direction[0], -2.7)
        self.assertAlmostEqual(direction[1], 1.10 - (0.59 + 0.12))
        self.assertAlmostEqual(direction[2], 0.0)

    def test_monitor_direction_seated_rotation_zero(self):
        # Chair rot 0 faces plan south; runtime front is -Z, support yaw
        # pi, so a monitor plan-east/south lands at service (-1.2, ., +0.3).
        plan = {
            "items": [
                {"actorId": "f41", "kind": "chair", "centre": {"x": 2.0, "z": 3.0}, "rotationDeg": 0},
                {"equipmentId": "bedside-monitor", "kind": "equipment", "centre": {"x": 3.2, "z": 3.3}},
            ]
        }
        direction = monitor_direction_for_actor(plan, "f41", "seated", "chair")
        self.assertIsNotNone(direction)
        self.assertAlmostEqual(direction[0], -1.2)
        self.assertAlmostEqual(direction[1], 1.10 - 1.15)
        self.assertAlmostEqual(direction[2], 0.3)

    def test_monitor_direction_seated_faces_monitor_on_the_left(self):
        plan = {
            "items": [
                {"actorId": "f41", "kind": "chair", "centre": {"x": 2.0, "z": 3.0}, "rotationDeg": 180},
                {"equipmentId": "bedside-monitor", "kind": "equipment", "centre": {"x": 3.2, "z": 3.3}},
            ]
        }
        direction = monitor_direction_for_actor(plan, "f41", "seated")
        self.assertIsNotNone(direction)
        # Chair rot 180 faces plan -z (north); monitor is east (+x, person's left) and slightly south.
        self.assertGreater(direction[0], 0)
        self.assertLess(direction[2], 0)
        self.assertAlmostEqual(direction[1], 1.10 - 1.15)


if __name__ == "__main__":
    unittest.main()
