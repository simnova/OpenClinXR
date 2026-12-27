"""PHY8 tests: lean angle + hands, index-finger aim, smoothness bar,
hand-to-hand clearance, moving-chest driver, wrist limit, breath
speed/design, queue rename. Run: mise exec -- python3
tools/openclinxr/motion-service/test_motion_phy8.py (unittest only,
packages from tools/spine/python-requirements.txt).
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_motion_service as base  # noqa: E402
import numpy as np  # noqa: E402

import calculated  # noqa: E402
import collision  # noqa: E402
from engine import MotionEngine, StubGenerator  # noqa: E402
from rig import (  # noqa: E402
    RestingPose,
    Skeleton,
    fk_all,
    fk_with_deltas,
    mat_to_rotvec,
    mats_to_rotvecs_batch,
    person_frame,
    rotvecs_to_mats_batch,
)


def _step_stats(tracks):
    """(max step deg, max step-change deg, first step, last step)."""
    worst = worst_chg = first = last = 0.0
    for vals in tracks.values():
        arr = np.asarray(vals, float).reshape(-1, 3)
        if len(arr) < 2:
            continue
        mats = rotvecs_to_mats_batch(arr)
        rel = mats[1:] @ np.transpose(mats[:-1], (0, 2, 1))
        steps = mats_to_rotvecs_batch(rel)
        degs = np.degrees(np.linalg.norm(steps, axis=1))
        worst = max(worst, float(np.max(degs)))
        first = max(first, float(degs[0]))
        last = max(last, float(degs[-1]))
        if len(steps) > 1:
            chg = np.degrees(np.linalg.norm(steps[1:] - steps[:-1], axis=1))
            worst_chg = max(worst_chg, float(np.max(chg)))
    return worst, worst_chg, first, last


def _extended():
    skel = Skeleton.from_dict({"nodes": base._extended_nodes()})
    pose = RestingPose.load(base.extended_pose())
    world = fk_all(skel, pose)
    return skel, pose, world


def _tracks_checked(tracks):
    skel, pose, world = _extended()
    surfaces = collision.build_surfaces(skel, pose, world, "seated", set(tracks))
    return collision.check_tracks(skel, pose, world, tracks, surfaces)


def _ramp(peak_deg, frames=90):
    x = np.sin(np.pi * np.arange(frames) / (frames - 1)) ** 2
    return [float(v) for v in np.outer(np.radians(peak_deg) * x, [0, 0, -1]).reshape(-1)]


class FinalCheckTest(unittest.TestCase):
    """The answer is judged on the numbers the caller will play."""

    def test_smooth_movement_passes(self):
        self.assertTrue(_tracks_checked({"head": _ramp(40)})["passed"])

    def test_one_frame_jump_fails(self):
        track = _ramp(40)
        track[45 * 3 + 2] -= np.radians(12)
        self.assertIn("step", _tracks_checked({"head": track})["failed"])

    def test_jump_off_the_resting_pose_fails(self):
        track = _ramp(40)
        for f in range(1, 89):
            track[f * 3 + 2] -= np.radians(8)
        self.assertEqual(_tracks_checked({"head": track})["failed"], ["step_change"])

    def test_overturned_wrist_fails(self):
        self.assertIn("wrist_limit", _tracks_checked({"wrist.R": _ramp(120)})["failed"])

    def test_hand_in_the_thigh_fails(self):
        skel, pose, world = _extended()
        wrist = world[skel.name2idx["wrist.R"]][:3, 3]
        ball = {"name": "ball", "kind": "capsule", "a": wrist, "b": wrist + [0, 0, 0.01], "radius": 0.05}
        rest_only = collision.check_tracks(skel, pose, world, {"head": _ramp(10)}, [ball])
        self.assertTrue(rest_only["passed"], "a hand that rests there is not the movement's fault")
        ball = {**ball, "a": wrist + [0, 0, 0.2], "b": wrist + [0, 0, 0.21]}
        swing = [float(v) for v in np.outer(np.radians(-40) * np.sin(np.pi * np.arange(90) / 89) ** 2, [1, 0, 0]).flat]
        self.assertIn(
            "hand_depth", collision.check_tracks(skel, pose, world, {"upperarm01.R": swing}, [ball])["failed"]
        )

    def test_slow_correction_stops_and_fallback_answers(self):
        eng = MotionEngine(StubGenerator())
        eng.queue._fallback_for = lambda request, live: {"ok": True, "source": "fallback"}
        original = collision.correct_tracks

        def slow(skel, pose, world, tracks, allowed, surfaces):
            return original(skel, pose, world, tracks, allowed, surfaces, budget_s=-1.0)

        with mock.patch.object(collision, "correct_tracks", slow):
            request = base.extended_request(movement="raise-right-arm", duration=3.0, seed=7)
            plain = eng.submit(request)
            self.assertTrue(plain.event.wait(20))
            self.assertEqual(plain.result["status"], "failed_checks")
            self.assertIn("correction_timed_out", plain.result["reason"])
            helped = eng.submit({**request, "fallback": True})
            self.assertTrue(helped.event.wait(20))
            self.assertEqual(helped.result["source"], "fallback")

    def test_target_behind_the_person_is_refused_quickly(self):
        # PHY11b: a point the person cannot naturally make is a plain
        # refusal result (not an exception, not a served clip).
        eng = MotionEngine(StubGenerator())
        skel, _pose, world = _extended()
        behind = -person_frame(skel, world)["facing"]
        res = eng.generate(base.extended_request(movement="point-at-monitor", target_direction=behind.tolist()))
        self.assertFalse(res["ok"], res)
        self.assertEqual(res["status"], "refused")
        self.assertIn("behind the person", res["plainReason"])


class LeanTest(unittest.TestCase):
    def test_lean_chord_hands_head_and_smoothness(self):
        eng = MotionEngine(StubGenerator())
        res = eng.generate(base.extended_request(movement="lean-forward", duration=3.0, seed=7))
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["kind"], "calculated")
        skel, pose, world = _extended()
        names = {"neck02", "root", "head", "wrist.L", "wrist.R"}
        pos, rots = base.frame_positions(skel, pose, world, res["tracks"], res["frames"], names)
        rest_vec = pos["neck02"][0] - pos["root"][0]
        vecs = pos["neck02"] - pos["root"]
        cosang = np.clip((vecs @ rest_vec) / (np.linalg.norm(vecs, axis=1) * np.linalg.norm(rest_vec)), -1, 1)
        chord = float(np.degrees(np.arccos(cosang)).max())
        self.assertGreaterEqual(chord, 25.0, chord)
        self.assertLessEqual(chord, 35.0, chord)
        for side in ("L", "R"):
            disp = float(np.max(np.linalg.norm(pos[f"wrist.{side}"] - pos[f"wrist.{side}"][0], axis=1)))
            self.assertLess(disp, 0.01, (side, disp))
        rest_head = world[skel.name2idx["head"]][:3, :3]
        head_dev = max(float(np.degrees(np.linalg.norm(mat_to_rotvec(r @ rest_head.T)))) for r in rots["head"])
        self.assertLess(head_dev, 2.0, head_dev)
        # Exact rest at both ends + steps next to the ends are smooth.
        for vals in res["tracks"].values():
            self.assertEqual(vals[:3], [0.0, 0.0, 0.0])
            self.assertEqual(vals[-3:], [0.0, 0.0, 0.0])
        ms, mc, first, last = _step_stats(res["tracks"])
        self.assertLessEqual(ms, 10.0, ms)
        self.assertLessEqual(mc, 3.0, mc)
        self.assertLessEqual(first, 3.0, first)
        self.assertLessEqual(last, 3.0, last)


class PointTest(unittest.TestCase):
    def _target(self):
        skel, pose, world = _extended()
        fr = person_frame(skel, world)
        sh = fr["positions"]["upperarm01.R"]
        return sh + fr["facing"] * 0.8 - fr["side"] * 0.4 + fr["world_up"] * 0.3

    def test_index_aim_hold_and_fingers(self):
        eng = MotionEngine(StubGenerator())
        target = self._target()
        res = eng.generate(
            base.extended_request(movement="point-at-monitor", duration=3.0, seed=7, target_point=target.tolist())
        )
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["kind"], "calculated")
        skel, pose, world = _extended()
        names = {
            "wrist.R",
            "lowerarm01.R",
            "finger2-1.R",
            "finger2-2.R",
            "finger2-3.R",
            "finger3-1.R",
            "finger3-2.R",
            "finger3-3.R",
        }
        pos, _rots = base.frame_positions(skel, pose, world, res["tracks"], res["frames"], names)
        angs = []
        for f in range(res["frames"]):
            idx = pos["finger2-3.R"][f] - pos["wrist.R"][f]
            idx = idx / np.linalg.norm(idx)
            want = target - pos["wrist.R"][f]
            want = want / np.linalg.norm(want)
            angs.append(float(np.degrees(np.arccos(np.clip(idx @ want, -1, 1)))))
        angs = np.array(angs)
        peak = res["pointAim"]["peakFrame"]
        self.assertLessEqual(angs[peak], 5.0, angs[peak])
        self.assertGreaterEqual(int(np.sum(angs <= 5.0)), 15)  # ~0.6 s hold
        self.assertLessEqual(res["pointAim"]["indexAngleDeg"], 5.0)
        self.assertTrue(res["pointAim"]["reachable"])
        self.assertAlmostEqual(res["pointAim"]["remainingAngleDeg"], res["pointAim"]["indexAngleDeg"], places=6)

        # Index straight, middle finger curled, forearm in line at peak.
        def bend(fi, f, joint):
            pts = [pos["wrist.R"][f], pos[f"finger{fi}-1.R"][f], pos[f"finger{fi}-2.R"][f], pos[f"finger{fi}-3.R"][f]]
            a = pts[joint] - pts[joint - 1] if joint else pts[1] - pts[0]
            b = pts[joint + 1] - pts[joint]
            a = a / np.linalg.norm(a)
            b = b / np.linalg.norm(b)
            return float(np.degrees(np.arccos(np.clip(a @ b, -1, 1))))

        self.assertLessEqual(bend(2, peak, 1), 5.0)
        self.assertLessEqual(bend(2, peak, 2), 5.0)
        self.assertGreaterEqual(bend(3, peak, 1), 25.0)
        fore = pos["wrist.R"][peak] - pos["lowerarm01.R"][peak]
        fore = fore / np.linalg.norm(fore)
        idx = pos["finger2-3.R"][peak] - pos["wrist.R"][peak]
        idx = idx / np.linalg.norm(idx)
        line_ang = float(np.degrees(np.arccos(np.clip(fore @ idx, -1, 1))))
        self.assertLessEqual(line_ang, 10.0, line_ang)
        ms, mc, _f, _l = _step_stats(res["tracks"])
        self.assertLessEqual(ms, 10.0, ms)
        self.assertLessEqual(mc, 3.0, mc)

    def test_point_to_the_left_uses_the_left_arm(self):
        # PHY14: a monitor 90 deg to the person's left is pointed at with
        # the nearer (left) arm; the right arm alone missed this goal.
        eng = MotionEngine(StubGenerator())
        skel, pose, world = _extended()
        fr = person_frame(skel, world)
        target = fr["positions"]["upperarm01.L"] + fr["side"] * 0.8 + fr["facing"] * 0.05 + fr["world_up"] * 0.1
        res = eng.generate(
            base.extended_request(movement="point-at-monitor", duration=3.0, seed=7, target_point=target.tolist())
        )
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["pointAim"]["arm"], "L")
        self.assertIn("wrist.L", res["tracks"])
        self.assertIn("finger2-1.L", res["tracks"])
        self.assertNotIn("wrist.R", res["tracks"])
        self.assertLessEqual(res["pointAim"]["indexAngleDeg"], 15.0)
        self.assertLessEqual(res["pointAim"]["armAngleDeg"], 15.0)
        self.assertIn("wrist.L", res["allowed_bones"])

    def test_point_retries_the_other_arm_when_the_first_misses_its_goal(self):
        # PHY14: when the nearer arm misses the aim goal, the engine
        # retries once with the other arm instead of failing the point.
        eng = MotionEngine(StubGenerator())
        original = MotionEngine._generate_once
        calls = []

        def fake_first(self, request, force_calculated=False, point_side=None):
            calls.append(point_side)
            if point_side is None:
                return {
                    "ok": False,
                    "status": "failed_checks",
                    "reason": "target_not_reached",
                    "movement": "point-at-monitor",
                    "checks": {"passed": False, "failed": ["goal_point_aim"], "goalPassed": False},
                    "pointAim": {"arm": "L", "indexAngleDeg": 40.0, "armAngleDeg": 42.0, "remainingAngleDeg": 40.0},
                }
            return original(self, request, force_calculated=force_calculated, point_side=point_side)

        with mock.patch.object(MotionEngine, "_generate_once", fake_first):
            target = self._target()  # right-side target: retry must use R
            res = eng.generate(
                base.extended_request(movement="point-at-monitor", duration=3.0, seed=7, target_point=target.tolist())
            )
        self.assertEqual(calls, [None, "R"])
        self.assertTrue(res["ok"], res)
        self.assertTrue(res.get("pointArmRetry"))
        self.assertEqual(res["pointAim"]["arm"], "R")

    def test_point_without_target_is_an_error(self):
        eng = MotionEngine(StubGenerator())
        with self.assertRaises(ValueError) as ctx:
            eng.generate(base.extended_request(movement="point-at-monitor", duration=3.0, seed=7))
        self.assertIn("target_point", str(ctx.exception))

    def test_missed_target_is_refused_with_the_remaining_angle(self):
        # PHY14: either arm alone can miss a direction the other reaches
        # (straight up: the right arm falls short, the retry with the left
        # arm lands it -- see test_point_retries_the_other_arm...). A
        # single forced arm that misses reports the remaining angle and
        # serves no tracks.
        eng = MotionEngine(StubGenerator())
        res = eng._generate_once(
            base.extended_request(movement="point-at-monitor", duration=3.0, seed=7, target_direction=[0.0, 1.0, 0.0]),
            point_side="R",
        )
        self.assertEqual((res["ok"], res["reason"]), (False, "target_not_reached"), res)
        self.assertGreater(res["pointAim"]["remainingAngleDeg"], 25.0)
        self.assertEqual(res["pointAim"]["arm"], "R")
        self.assertNotIn("tracks", res)


class SmoothnessTest(unittest.TestCase):
    def test_spike_correction_spreads_over_frames(self):
        # A one-frame-deep penetration spike (the PHY7 lying dips):
        # correction must be smooth in time AND clear depth.
        skel, pose, world = _extended()
        frames = 30
        spike = np.zeros(frames)
        spike[2:5] = 1.0
        spike[5:8] = 0.5
        tracks = {"upperarm01.R": [round(float(v), 4) for v in np.outer(spike, [-1.4, 0.0, 0.0]).reshape(-1)]}
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"upperarm01.R"})
        fixed, report = collision.correct_tracks(skel, pose, world, tracks, {"upperarm01.R"}, surfaces)
        self.assertGreater(report["worst_depth_before_mm"], 5.0)
        self.assertLessEqual(report["worst_depth_after_mm"], 0.5)
        ms, mc, _f, _l = _step_stats(fixed)
        self.assertLessEqual(ms, 10.0, ms)
        self.assertLessEqual(mc, 3.0, mc)


class HandHandTest(unittest.TestCase):
    def test_crossing_hands_never_touch(self):
        # Both arms rotated inward about the facing axis so the hands
        # swap sides in front of the lap (PHY7 raise-both fault).
        skel, pose, world = _extended()
        frames = 30
        env = np.sin(np.pi * np.linspace(0, 1, frames)) ** 2
        tracks = {
            "upperarm01.L": [round(float(v), 4) for v in np.outer(env, [0.0, 0.0, -1.25]).reshape(-1)],
            "upperarm01.R": [round(float(v), 4) for v in np.outer(env, [0.0, 0.0, 1.25]).reshape(-1)],
        }
        allowed = {"upperarm01.L", "upperarm01.R"}
        surfaces = collision.build_surfaces(skel, pose, world, "seated", allowed)
        names = set(collision.HAND_POINTS["L"] + collision.HAND_POINTS["R"])

        def min_dist(tr):
            best = 1e9
            for f in range(frames):
                d = {b: np.array(v[f * 3 : f * 3 + 3]) for b, v in tr.items()}
                got = fk_with_deltas(skel, pose, world, d, names)
                for a in collision.HAND_POINTS["L"]:
                    for bname in collision.HAND_POINTS["R"]:
                        if a in got and bname in got:
                            best = min(best, float(np.linalg.norm(got[a][1] - got[bname][1])))
            return best

        self.assertLess(min_dist(tracks), 0.005)  # input really crosses
        fixed, report = collision.correct_tracks(skel, pose, world, tracks, allowed, surfaces)
        self.assertGreater(report["worst_depth_before_mm"], 5.0)
        self.assertLessEqual(report["worst_depth_after_mm"], 0.5)
        self.assertGreater(min_dist(fixed), 0.01)


class ChestDriverTest(unittest.TestCase):
    def test_surface_follows_parent_when_driver_not_tracked(self):
        # Driver = spine02 (nearest bone to the chest centre); only its
        # PARENT spine03 has a track. The chest must still move.
        skel, pose, world = _extended()
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"spine03"})
        chest = next(s for s in surfaces if s["name"] == "chest")
        self.assertEqual(chest["driver"], "spine02")
        deltas = {"spine03": np.array([0.6, 0.0, 0.0])}
        got = fk_with_deltas(skel, pose, world, deltas, collision._tracked(skel, surfaces))
        moved = collision._moved_surfaces(surfaces, got, world, skel, deltas)
        moved_chest = next(s for s in moved if s["name"] == "chest")
        disp = float(
            np.linalg.norm(np.asarray(moved_chest["seg"]["center"], float) - np.asarray(chest["seg"]["center"], float))
        )
        self.assertGreater(disp, 0.02, disp)


class WristLimitTest(unittest.TestCase):
    def test_lift_respects_95deg_wrist_limit(self):
        skel, pose, world = _extended()
        deltas = {"wrist.R": np.array([np.radians(94.0), 0.0, 0.0])}
        got = fk_with_deltas(skel, pose, world, deltas, {"wrist.R", "finger3-3.R"})
        wr, tip = got["wrist.R"][1], got["finger3-3.R"][1]
        r = tip - wr
        tangent = np.cross(np.array([1.0, 0.0, 0.0]), r)
        tangent = tangent / np.linalg.norm(tangent)
        centre = tip - tangent * 0.03
        surfaces = [
            {
                "name": "liftprobe",
                "kind": "capsule",
                "a": centre + np.array([-0.05, 0.0, 0.0]),
                "b": centre + np.array([0.05, 0.0, 0.0]),
                "radius": 0.06,
            }
        ]
        trial = {"wrist.R": np.array([np.radians(94.0), 0.0, 0.0])}
        collision._lift_side(skel, pose, world, trial, "R", surfaces, {"wrist.R"}, max_iter=6)
        mag = float(np.degrees(np.linalg.norm(trial["wrist.R"])))
        self.assertLessEqual(mag, 95.0 + 1e-6, mag)


class BreathTest(unittest.TestCase):
    """PHY14: the breath lifts the chest relative to a still head/pelvis
    (bounded translation track), instead of bending the whole spine so
    the head travels ~10 cm."""

    def test_deep_breath_translation_track_is_bounded(self):
        eng = MotionEngine(StubGenerator())
        res = eng.generate(base.extended_request(movement="deep-breath", duration=1.5, seed=7))
        self.assertTrue(res["ok"], res)
        translations = res.get("translations") or {}
        self.assertIn("spine03", translations)
        self.assertIn("head", translations)
        for bone, vals in translations.items():
            arr = np.asarray(vals, float).reshape(-1, 3)
            self.assertEqual(len(arr), res["frames"], bone)
            self.assertTrue(np.all(np.isfinite(arr)), bone)
            self.assertLessEqual(float(np.max(np.linalg.norm(arr, axis=1))), 0.05, bone)
        # Other movements carry no translation track.
        other = eng.generate(base.extended_request(movement="shrug", duration=1.5, seed=7))
        self.assertTrue(other["ok"], other)
        self.assertNotIn("translations", other)

    def test_deep_breath_chest_rises_relative_to_still_head_and_pelvis(self):
        eng = MotionEngine(StubGenerator())
        for seed in (7, 8, 9):
            res = eng.generate(base.extended_request(movement="deep-breath", duration=1.5, seed=seed))
            self.assertTrue(res["ok"], res)
            breath = res["checks"]["goal"]["deepBreath"]
            self.assertGreaterEqual(breath["chestExpansionM"], 0.020, breath)
            self.assertGreaterEqual(breath["chestRelHeadM"], 0.018, breath)
            self.assertGreaterEqual(breath["chestRelPelvisM"], 0.018, breath)
            self.assertLessEqual(breath["headTravelM"], 0.020, breath)

    def test_seated_breath_moves_the_chest_toward_the_knees_not_the_chair_back(self):
        skel = Skeleton.from_dict({"nodes": base._extended_nodes()})
        pose = RestingPose.load(base.synthetic_pose())
        world = fk_all(skel, pose)
        _tracks, _frames, offsets = calculated.build_tracks("deep-breath", skel, pose, world, "seated", 1.5, 7)
        chest = skel.name2idx["spine03"]
        parent_rot = world[skel.nodes[chest]["parent"]][:3, :3]
        local = np.asarray(offsets["spine03"], float).reshape(-1, 3)
        peak = parent_rot @ local[int(np.argmax(np.linalg.norm(local, axis=1)))]
        thigh = world[skel.name2idx["lowerleg01.L"]][:3, 3] - world[skel.name2idx["upperleg01.L"]][:3, 3]
        self.assertGreater(float(peak @ thigh), 0.0)


class BatchedDepthsTest(unittest.TestCase):
    def test_batched_depths_match_per_frame(self):
        self.assertTrue(hasattr(collision, "_initial_depths_batched"))
        skel, pose, world = _extended()
        frames = 30
        env = np.sin(np.pi * np.linspace(0, 1, frames)) ** 2
        tracks = {"upperarm01.R": [round(float(v), 4) for v in np.outer(env, [-1.2, 0.0, 0.0]).reshape(-1)]}
        flat = {b: np.asarray(v, float).reshape(frames, 3) for b, v in tracks.items()}
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"upperarm01.R"})
        batched = collision._initial_depths_batched(skel, pose, world, flat, list(flat), frames, surfaces)
        self.assertIsNotNone(batched)
        for f in range(frames):
            d = {b: flat[b][f] for b in flat}
            per, _p = collision._depths_now(skel, pose, world, d, surfaces)
            for side in ("L", "R"):
                self.assertAlmostEqual(batched[f][side][0], per[side][0], places=9)
                self.assertEqual(batched[f][side][2], per[side][2])
                self.assertEqual(batched[f][side][3], per[side][3])


class QueueRenameTest(unittest.TestCase):
    def test_job_queue_module_not_stdlib_shadow(self):
        import job_queue
        from engine import JobQueue

        self.assertIs(JobQueue, job_queue.JobQueue)
        self.assertEqual(Path(job_queue.__file__).name, "job_queue.py")


if __name__ == "__main__":
    unittest.main()
