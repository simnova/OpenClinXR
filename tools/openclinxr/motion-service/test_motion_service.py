"""Tests for the motion service. No models: the generator is stubbed.

Run: mise exec -- python3 tools/openclinxr/motion-service/test_motion_service.py
(from the repo root; the file adds its own directory to sys.path.)

PHY7 additions pin the review defects from PHY5: a bad request must not
kill the queue, a late fallback must work through the queue and over HTTP,
steps are clamped to 8..40, a cached answer reports its real time, hands
are measured against the moving chest and at the fingertips, and free
prompts may only move arms/head/trunk above the pelvis.
"""

from __future__ import annotations

import json
import sys
import threading
import time
import unittest
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import collision  # noqa: E402
import movements  # noqa: E402
from engine import JobQueue, MotionEngine, StubGenerator  # noqa: E402
from generators import KimodoGenerator  # noqa: E402
from rig import RestingPose, Skeleton, fk_all, fk_with_deltas, mat_to_rotvec, person_frame  # noqa: E402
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
                "name": "thighR",
                "kind": "capsule",
                "p0": [-0.16, 0.40, 0.05],
                "p1": [-0.16, 0.40, 0.40],
                "radius": 0.075,
            },
            {"name": "thighL", "kind": "capsule", "p0": [0.16, 0.40, 0.05], "p1": [0.16, 0.40, 0.40], "radius": 0.075},
            {
                "name": "pelvis",
                "kind": "ellipsoid",
                "center": [0, 0.45, 0.05],
                "axes": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                "size": [0.30, 0.18, 0.20],
            },
        ],
        "support_kind": "chair",
        "posture": "seated",
    }


def _extended_nodes() -> list[dict]:
    def node(name, parent, t):
        return {"name": name, "parent": parent, "translation": t}

    nodes = [
        node("root", None, [0, 0, 0]),
        # Our people number the spine from the top: spine05 sits on the hips.
        node("spine05", "root", [0, 0.06, 0]),
        node("spine04", "spine05", [0, 0.06, 0]),
        node("spine03", "spine04", [0, 0.11, 0]),
        node("spine02", "spine03", [0, 0.12, 0]),
        node("spine01", "spine02", [0, 0.10, 0]),
        node("neck02", "spine01", [0, 0.09, 0]),
        node("neck03", "neck02", [0, 0.07, 0]),
        node("head", "neck03", [0, 0.09, 0]),
        node("upperleg01.R", "root", [-0.16, -0.05, 0.05]),
        node("lowerleg01.R", "upperleg01.R", [0, 0, 0.35]),
        node("foot.R", "lowerleg01.R", [0, -0.40, 0]),
        node("toe1-1.R", "foot.R", [0, -0.02, 0.18]),
        node("upperleg01.L", "root", [0.16, -0.05, 0.05]),
        node("lowerleg01.L", "upperleg01.L", [0, 0, 0.35]),
        node("foot.L", "lowerleg01.L", [0, -0.40, 0]),
        node("toe1-1.L", "foot.L", [0, -0.02, 0.18]),
    ]
    for side, sgn in (("R", -1), ("L", 1)):
        nodes += [
            node(f"clavicle.{side}", "spine02", [sgn * 0.06, 0.06, 0.01]),
            node(f"shoulder01.{side}", f"clavicle.{side}", [sgn * 0.12, 0, 0]),
            node(f"upperarm01.{side}", f"shoulder01.{side}", [sgn * 0.03, -0.05, 0.02]),
            node(f"lowerarm01.{side}", f"upperarm01.{side}", [0, -0.28, 0]),
            node(f"lowerarm02.{side}", f"lowerarm01.{side}", [0, -0.14, 0]),
            node(f"wrist.{side}", f"lowerarm02.{side}", [0, -0.12, 0]),
        ]
        for fi in range(1, 6):
            nodes.append(node(f"finger{fi}-1.{side}", f"wrist.{side}", [sgn * 0.01 * fi, -0.08, 0]))
            nodes.append(node(f"finger{fi}-2.{side}", f"finger{fi}-1.{side}", [0, -0.07, 0]))
            nodes.append(node(f"finger{fi}-3.{side}", f"finger{fi}-2.{side}", [0, -0.07, 0]))
    return nodes


def extended_pose() -> dict:
    pose = synthetic_pose()
    pose["segments"] = pose["segments"] + [
        {
            "name": "chest",
            "kind": "ellipsoid",
            "center": [0, 0.85, 0],
            "axes": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            "size": [0.34, 0.36, 0.22],
        },
        {
            "name": "spine",
            "kind": "ellipsoid",
            "center": [0, 0.65, 0],
            "axes": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            "size": [0.26, 0.30, 0.20],
        },
    ]
    return pose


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


def extended_request(**over) -> dict:
    req = {
        "movement": "turn-head-left",
        "person": "synthetic",
        "posture": "seated",
        "duration": 1.5,
        "seed": 7,
        "rig": {"skeleton": {"nodes": _extended_nodes()}},
        "resting_pose": extended_pose(),
    }
    req.update(over)
    return req


def frame_positions(skel, pose, rest_world, tracks, frames, names):
    out = {n: [] for n in names}
    rots = {n: [] for n in names}
    for f in range(frames):
        d = {b: np.array(v[f * 3 : f * 3 + 3], float) for b, v in tracks.items()}
        got = fk_with_deltas(skel, pose, rest_world, d, set(names))
        for n in names:
            rots[n].append(got[n][0])
            out[n].append(got[n][1])
    return {n: np.array(v) for n, v in out.items()}, rots


class MovementListTest(unittest.TestCase):
    def test_list_is_valid_and_covers_the_brief(self):
        movs = movements.load_movements()
        ids = {m["id"] for m in movs}
        self.assertEqual(
            ids,
            {
                "raise-right-arm",
                "raise-left-arm",
                "raise-both-arms",
                "wave",
                "point-at-monitor",
                "lean-forward",
                "turn-head",
                "turn-head-left",
                "turn-head-right",
                "shrug",
                "deep-breath",
            },
        )
        keyed = {m["id"] for m in movs if m["kind"] == "keyed"}
        calc = {m["id"] for m in movs if m["kind"] == "calculated"}
        self.assertEqual(
            keyed,
            {"raise-right-arm", "raise-left-arm", "raise-both-arms", "wave"},
        )
        # PHY8: lean-forward and point-at-monitor became calculated.
        self.assertEqual(
            calc,
            {
                "turn-head",
                "turn-head-left",
                "turn-head-right",
                "shrug",
                "deep-breath",
                "lean-forward",
                "point-at-monitor",
            },
        )
        for mov in movs:
            lowered = " ".join(movements.prompt_sentence(mov, "seated").lower().split())
            self.assertNotIn("folded on", lowered)
            self.assertNotIn("on one side", lowered)

    def test_sentence_resolves_to_lying_prompt(self):
        movs = movements.load_movements()
        got = movements.resolve({"prompt": "Please raise your right arm", "posture": "lying"}, movs)
        self.assertEqual(got["movement_id"], "raise-right-arm")
        self.assertIn("lying on their back", got["prompt"])

    def test_turn_sentences_resolve_by_direction(self):
        movs = movements.load_movements()
        cases = {
            "turn your head to the left": "turn-head-left",
            "turn your head to the right please": "turn-head-right",
            "turn your head left and right": "turn-head",
            "please turn your head": "turn-head",
            "look side to side": "turn-head",
            "look over your left shoulder": "turn-head-left",
        }
        for sentence, want in cases.items():
            got = movements.resolve({"prompt": sentence, "posture": "seated"}, movs)
            self.assertEqual(got["movement_id"], want, sentence)
            self.assertEqual(got["kind"], "calculated", sentence)

    def test_lean_forward_lying_is_refused(self):
        movs = movements.load_movements()
        with self.assertRaises(ValueError) as ctx:
            movements.resolve({"movement": "lean-forward", "posture": "lying"}, movs)
        self.assertIn("not applicable", str(ctx.exception))

    def test_free_prompt_never_allows_legs_or_pelvis(self):
        movs = movements.load_movements()
        for posture in ("seated", "lying", "standing"):
            got = movements.resolve({"prompt": "scratch your knee and hop", "posture": posture}, movs)
            self.assertEqual(got["movement_id"], "free")
            self.assertIsNotNone(got["allowed_bones"])
            forbidden = {
                "pelvis",
                "pelvis.L",
                "pelvis.R",
                "spine01",
                "upperleg01.L",
                "upperleg01.R",
                "lowerleg01.L",
                "lowerleg01.R",
                "foot.L",
                "foot.R",
                "toe1-1.L",
                "toe1-1.R",
            }
            self.assertFalse(forbidden & set(got["allowed_bones"]), posture)
            self.assertIn("wrist.R", got["allowed_bones"])
            self.assertIn("head", got["allowed_bones"])
        # PHY8: check the OUTPUT tracks of a free sentence, not just the
        # allow-list returned by resolve().
        eng = MotionEngine(StubGenerator())
        res = eng.generate(extended_request(prompt="scratch your knee and hop", posture="seated"))
        self.assertTrue(res["ok"], res)
        allowed = set(movements.FREE_ALLOWED_BONES)
        self.assertLessEqual(set(res["tracks"]), allowed)
        self.assertNotIn("spine01", res["tracks"])
        for bone in res["tracks"]:
            self.assertNotIn("upperleg", bone)
            self.assertNotIn("foot", bone)
            self.assertNotIn("pelvis", bone)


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
        # FK at frame 0 and at the last frame for every tracked bone, not
        # only the written zeros: positions must equal the resting pose.
        names = {"wrist.R", "wrist.L", "finger3-1.R", "head", "spine03", "upperarm01.R"}
        names = {n for n in names if n in skel.name2idx}
        for frame in (0, res["frames"] - 1):
            deltas = {b: np.array(v[frame * 3 : frame * 3 + 3], float) for b, v in res["tracks"].items()}
            got = fk_with_deltas(skel, pose, world, deltas, names)
            for name in names:
                rest = world[skel.name2idx[name]][:3, 3]
                np.testing.assert_allclose(got[name][1], rest, atol=1e-9, err_msg=f"{name}@{frame}")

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
        self.assertGreaterEqual(rises["R"], 0.25)
        self.assertLess(rises["L"], 0.01)

    def test_steps_are_clamped_to_8_to_40(self):
        # PHY8: read the steps from what the GENERATOR received, not
        # only from the JSON field (the stub used to ignore steps).
        seen = []

        class RecordingStub(StubGenerator):
            def generate(self, prompt, duration, seed, steps, constraints=None):
                seen.append(steps)
                return super().generate(prompt, duration, seed, steps, constraints=constraints)

        eng = MotionEngine(RecordingStub())
        hi = eng.generate(synthetic_request(seed=31, steps=999))
        self.assertEqual(hi["steps"], 40)
        self.assertEqual(seen[-1], 40)
        lo = eng.generate(synthetic_request(seed=32, steps=1))
        self.assertEqual(lo["steps"], 8)
        self.assertEqual(seen[-1], 8)

    def test_cached_answer_reports_real_time(self):
        # PHY8: compare the reported cached time with a MEASURED time
        # (wall clock around repeated cache hits), not merely != 0.5:
        # a hard-coded 0 or 1 would fail these bounds.
        eng = MotionEngine(StubGenerator())
        eng.generate(synthetic_request(seed=41))
        reps = 200
        reported_vals = []
        t0 = time.perf_counter()
        for _ in range(reps):
            r2 = eng.generate(synthetic_request(seed=41))
            reported_vals.append(float(r2["elapsedMs"]))
        measured_avg = (time.perf_counter() - t0) * 1000.0 / reps
        self.assertTrue(r2["cached"])
        reported = float(np.median(reported_vals))
        self.assertGreater(reported, 0.0)
        self.assertLessEqual(reported, measured_avg * 3.0 + 0.02)
        self.assertGreaterEqual(reported, measured_avg * 0.3)


class CalculatedTest(unittest.TestCase):
    def _engine(self):
        return MotionEngine(StubGenerator())

    def _head_yaws_deg(self, res):
        skel = Skeleton.from_dict({"nodes": _extended_nodes()})
        pose = RestingPose.load(extended_pose())
        world = fk_all(skel, pose)
        _pos, rots = frame_positions(skel, pose, world, res["tracks"], res["frames"], {"head"})
        axis = person_frame(skel, world)["torso_up"]
        rest_rot = world[skel.name2idx["head"]][:3, :3]
        return [float(np.degrees(mat_to_rotvec(r @ rest_rot.T) @ axis)) for r in rots["head"]]

    def test_turn_head_left_and_right_reach_40_deg(self):
        eng = self._engine()
        left = eng.generate(extended_request(movement="turn-head-left"))
        self.assertEqual(left["kind"], "calculated")
        self.assertGreaterEqual(max(self._head_yaws_deg(left)), 40.0)
        right = eng.generate(extended_request(movement="turn-head-right"))
        self.assertLessEqual(min(self._head_yaws_deg(right)), -40.0)

    def test_turn_head_both_ways_reaches_40_each_way(self):
        eng = self._engine()
        res = eng.generate(extended_request(movement="turn-head"))
        yaws = self._head_yaws_deg(res)
        self.assertGreaterEqual(max(yaws), 40.0)
        self.assertLessEqual(min(yaws), -40.0)

    def test_shrug_raises_both_shoulders_at_least_2cm(self):
        eng = self._engine()
        res = eng.generate(extended_request(movement="shrug"))
        skel = Skeleton.from_dict({"nodes": _extended_nodes()})
        pose = RestingPose.load(extended_pose())
        world = fk_all(skel, pose)
        pos, _rots = frame_positions(
            skel,
            pose,
            world,
            res["tracks"],
            res["frames"],
            {"upperarm01.L", "upperarm01.R"},
        )
        rises = {}
        for side in ("L", "R"):
            name = f"upperarm01.{side}"
            rest_y = world[skel.name2idx[name]][1, 3]
            rises[side] = float(np.max(pos[name][:, 1]) - rest_y)
        self.assertGreaterEqual(min(rises.values()), 0.02, rises)

    def test_deep_breath_moves_chest_at_least_8mm(self):
        eng = self._engine()
        res = eng.generate(extended_request(movement="deep-breath"))
        skel = Skeleton.from_dict({"nodes": _extended_nodes()})
        pose = RestingPose.load(extended_pose())
        world = fk_all(skel, pose)
        pos, _rots = frame_positions(skel, pose, world, res["tracks"], res["frames"], {"spine03"})
        rest = world[skel.name2idx["spine03"]][:3, 3]
        disp = float(np.max(np.linalg.norm(pos["spine03"] - rest, axis=1)))
        self.assertGreaterEqual(disp, 0.008)

    def test_calculated_generation_is_fast(self):
        eng = self._engine()
        res = eng.generate(extended_request(movement="turn-head-left"))
        self.assertLess(res["genMs"], 50.0, res["genMs"])


class BatchMathTest(unittest.TestCase):
    def test_batch_rotvec_conversions_match_scalar(self):
        from rig import mat_to_rotvec, mats_to_rotvecs_batch, rotvec_to_mat, rotvecs_to_mats_batch

        rng = np.random.default_rng(3)
        rvs = rng.normal(size=(64, 3))
        rvs = rvs / np.linalg.norm(rvs, axis=1, keepdims=True) * rng.uniform(0, 3.0, (64, 1))
        mats = rotvecs_to_mats_batch(rvs)
        for i in range(64):
            np.testing.assert_allclose(mats[i], rotvec_to_mat(rvs[i]), atol=1e-12)
        back = mats_to_rotvecs_batch(mats)
        for i in range(64):
            # Rotation-equal (rotvec sign/2pi equivalence allowed near pi).
            np.testing.assert_allclose(rotvec_to_mat(back[i]), mats[i], atol=1e-10)
            np.testing.assert_allclose(rotvec_to_mat(back[i]), rotvec_to_mat(mat_to_rotvec(mats[i])), atol=1e-10)

    def test_batch_rotvec_conversions_match_scipy(self):
        # PHY8: check against scipy (in tools/spine/python-requirements),
        # not only against our own scalar path.
        from scipy.spatial.transform import Rotation
        from rig import mat_to_q, mats_to_rotvecs_batch, rotvecs_to_mats_batch

        rng = np.random.default_rng(7)
        rvs = rng.normal(size=(48, 3))
        rvs = rvs / np.linalg.norm(rvs, axis=1, keepdims=True) * rng.uniform(0, 3.1, (48, 1))
        ours = rotvecs_to_mats_batch(rvs)
        theirs = Rotation.from_rotvec(rvs).as_matrix()
        np.testing.assert_allclose(ours, theirs, atol=1e-12)
        back = mats_to_rotvecs_batch(theirs)
        np.testing.assert_allclose(Rotation.from_rotvec(back).as_matrix(), theirs, atol=1e-10)
        # scalar mat_to_q against scipy quaternions (sign-canonicalised)
        for i in range(0, 48, 7):
            q_ours = mat_to_q(theirs[i])
            q_theirs = Rotation.from_matrix(theirs[i]).as_quat()  # xyzw
            self.assertAlmostEqual(abs(float(q_ours @ q_theirs)), 1.0, places=9)


class CollisionTest(unittest.TestCase):
    def test_hand_pushed_through_thigh_is_corrected(self):
        skel = synthetic_skeleton()
        pose = RestingPose.load(synthetic_pose())
        world = fk_all(skel, pose)
        frames = 30
        env = np.sin(np.pi * np.linspace(0, 1, frames)) ** 2
        tracks = {"upperarm01.R": [round(float(v), 4) for v in np.outer(env, [-1.2, 0.0, 0.0]).reshape(-1)]}
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"upperarm01.R"})
        fixed, report = collision.correct_tracks(skel, pose, world, tracks, {"upperarm01.R"}, surfaces)
        self.assertGreater(report["worst_depth_before_mm"], 5.0)
        self.assertLessEqual(report["worst_depth_after_mm"], 0.5)
        self.assertGreater(report["corrected_frames"], 0)
        for f in range(frames):
            d = {b: np.array(v[f * 3 : f * 3 + 3]) for b, v in fixed.items()}
            got = fk_with_deltas(skel, pose, world, d, {"wrist.R", "finger3-1.R"})
            # Side-aware depths (hand_depths respects the side-restricted
            # other-arm surfaces; worst_depth over all surfaces would
            # measure the right hand against the LEFT arm segments).
            positions = {n: got[n][1] for n in got}
            depths = collision.hand_depths(positions, surfaces)
            self.assertLessEqual(depths["R"][0], 0.0005)

    def test_trunk_carried_hand_is_corrected_via_spine(self):
        skel = synthetic_skeleton()
        pose = RestingPose.load(synthetic_pose())
        world = fk_all(skel, pose)
        frames = 30
        env = np.sin(np.pi * np.linspace(0, 1, frames)) ** 2
        tracks = {"spine03": [round(float(v), 4) for v in np.outer(env, [-0.6, 0.0, 0.0]).reshape(-1)]}
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"spine03"})
        fixed, report = collision.correct_tracks(skel, pose, world, tracks, {"spine03"}, surfaces)
        self.assertGreater(report["worst_depth_before_mm"], 5.0)
        self.assertLessEqual(report["worst_depth_after_mm"], 0.5)

    def test_hands_are_measured_against_chest_even_when_spine_moves(self):
        # PHY5 dropped chest/spine ellipsoids whenever a spine bone was
        # allowed. This fixture's (deliberately large) chest ellipsoid is
        # penetrated by the raised right wrist; with spine03 allowed the
        # old code reported the no-hit floor.
        pose_dict = synthetic_pose()
        pose_dict["segments"] = pose_dict["segments"] + [
            {
                "name": "chest",
                "kind": "ellipsoid",
                "center": [0, 0.80, 0],
                "axes": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                "size": [0.72, 0.72, 0.24],
            }
        ]
        skel = synthetic_skeleton()
        pose = RestingPose.load(pose_dict)
        world = fk_all(skel, pose)
        allowed = {"upperarm01.R", "spine03"}
        surfaces = collision.build_surfaces(skel, pose, world, "seated", allowed)
        self.assertIn("chest", [s["name"] for s in surfaces])
        frames = 30
        env = np.sin(np.pi * np.linspace(0, 1, frames)) ** 2
        tracks = {"upperarm01.R": [round(float(v), 4) for v in np.outer(env, [0.0, 0.0, 1.3]).reshape(-1)]}
        _fixed, report = collision.correct_tracks(skel, pose, world, tracks, allowed, surfaces)
        self.assertGreater(report["worst_depth_before_mm"], 5.0)
        self.assertLessEqual(report["worst_depth_after_mm"], 0.5)
        # PHY8: the chest must REALLY move in this test -- with the
        # chest centre offset from its driver (spine03), a spine03
        # delta displaces the chest surface centre by >5 cm (the old
        # test allowed spine03 but never tracked it, so the chest
        # stayed exactly still and proved nothing).
        pose2_dict = synthetic_pose()
        pose2_dict["segments"] = pose2_dict["segments"] + [
            {
                "name": "chest",
                "kind": "ellipsoid",
                "center": [0, 0.95, 0],
                "axes": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                "size": [0.72, 0.72, 0.24],
            }
        ]
        pose2 = RestingPose.load(pose2_dict)
        surfaces2 = collision.build_surfaces(skel, pose2, world, "seated", allowed)
        got = fk_with_deltas(
            skel, pose2, world, {"spine03": np.array([0.9, 0.0, 0.0])}, collision._tracked(skel, surfaces2)
        )
        moved = collision._moved_surfaces(surfaces2, got, world, skel, {"spine03"})
        rest_chest = next(s for s in surfaces2 if s["name"] == "chest")
        moved_chest = next(s for s in moved if s["name"] == "chest")
        disp = float(
            np.linalg.norm(
                np.asarray(moved_chest["seg"]["center"], float) - np.asarray(rest_chest["seg"]["center"], float)
            )
        )
        self.assertGreater(disp, 0.05)

    def test_pad_plane_depth_uses_y_not_x(self):
        # Regression: the vectorised depth matrix once used points[:, :1]
        # (x) for the pad plane, reading 1.08 m of phantom penetration for
        # a lying hand at x=-0.31 and zeroing every lying track.
        surfaces = [{"name": "pad", "kind": "plane", "y": 0.8}]
        positions = {"wrist.R": np.array([0.3, 0.75, 0.0])}
        depths = collision.hand_depths(positions, surfaces)
        self.assertAlmostEqual(depths["R"][0], 0.05, places=6)
        self.assertEqual(depths["R"][2], "pad")

    def test_fingertips_are_sampled_not_only_roots(self):
        # Extended rig: the right fingertip (finger3-3.R) starts inside the
        # r900 capsule below while wrist and finger roots are clear.
        skel = Skeleton.from_dict({"nodes": _extended_nodes()})
        pose_dict = extended_pose()
        pose_dict["segments"] = [s for s in pose_dict["segments"] if s["name"] != "thighR"] + [
            {
                "name": "thighR",
                "kind": "capsule",
                "p0": [-0.21, 0.06, 0.0],
                "p1": [-0.21, 0.06, 0.30],
                "radius": 0.055,
            }
        ]
        pose = RestingPose.load(pose_dict)
        world = fk_all(skel, pose)
        names = {"wrist.R", "finger3-1.R", "finger3-2.R", "finger3-3.R"}
        got = fk_with_deltas(skel, pose, world, {}, names)
        positions = {n: got[n][1] for n in names}
        surfaces = collision.build_surfaces(skel, pose, world, "seated", {"upperarm01.R"})
        depths = collision.hand_depths(positions, surfaces)
        # finger*-3 is a required sample point on this rig
        self.assertTrue(any(n.endswith("-3.R") for n in collision.HAND_POINTS["R"]))
        self.assertEqual(depths["R"][3], "finger3-3.R")
        self.assertGreater(depths["R"][0], 0.003)


class _SlowStub(StubGenerator):
    def __init__(self, delay=0.45, pattern="raise-right"):
        super().__init__(pattern)
        self.delay = delay

    def generate(self, prompt, duration, seed, steps, constraints=None):
        time.sleep(self.delay)
        return super().generate(prompt, duration, seed, steps, constraints=constraints)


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

    def test_bad_request_answers_error_and_next_request_works(self):
        # PHY5: no resting_pose raised on the queue thread, the event was
        # never set, and every later caller without a deadline hung.
        eng = MotionEngine(StubGenerator())
        bad = eng.submit({"movement": "raise-right-arm", "person": "ghost", "posture": "seated"})
        self.assertTrue(bad.event.wait(timeout=3.0), "bad request hung the queue")
        self.assertFalse(bad.result["ok"])
        self.assertEqual(bad.result["status"], "error")
        self.assertIn("resting_pose", bad.result["error"])
        good = eng.submit(synthetic_request(person="ghost"))
        self.assertTrue(good.event.wait(timeout=3.0), "queue died after the bad request")
        self.assertTrue(good.result["ok"])

    def test_late_job_with_fallback_returns_fallback_clip(self):
        # PHY5: JobQueue called self._fallback_for, which only MotionEngine
        # had; a late fallback request crashed the worker the same way.
        import tempfile

        clip = {"ok": True, "tracks": {"upperarm01.R": [0.0, 0.0, 0.0]}, "frames": 1}
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "f41__seated__wave.json").write_text(json.dumps(clip))
            eng = MotionEngine(_SlowStub(0.45), fallback_dir=tmp)
            req = synthetic_request(movement="wave", person="f41", fallback=True)
            job = eng.submit(req, deadline_ms=60)
            self.assertTrue(job.event.wait(timeout=5.0), "late fallback job hung")
            self.assertEqual(job.result["source"], "fallback")
            self.assertTrue(job.result["ok"])
            self.assertIn("lateLiveMs", job.result)

    def test_late_job_with_callback_fallback(self):
        def slow_run(request):
            time.sleep(0.35)
            return {"ok": True, "status": "done", "elapsedMs": 350.0}

        seen = []

        def fallback_for(request, live):
            seen.append(request)
            return {"ok": True, "source": "fallback", "tracks": {}}

        queue = JobQueue(slow_run, fallback_for=fallback_for)
        job = queue.submit({"person": "p", "fallback": True}, deadline_ms=50)
        self.assertTrue(job.event.wait(timeout=3.0))
        self.assertEqual(job.result["source"], "fallback")
        self.assertEqual(len(seen), 1)


class HttpTest(unittest.TestCase):
    def _start(self, engine):
        import server as server_mod
        from http.server import ThreadingHTTPServer

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_mod.make_handler(engine))
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(httpd.shutdown)
        self.addCleanup(httpd.server_close)
        return f"http://127.0.0.1:{httpd.server_address[1]}"

    def _post(self, base, payload, timeout=10.0):
        req = urllib.request.Request(
            base + "/generate",
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read())

    def test_bad_request_over_http_then_good_request(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            clip = {"ok": True, "tracks": {}, "frames": 1}
            Path(tmp, "f41__seated__wave.json").write_text(json.dumps(clip))
            eng = MotionEngine(_SlowStub(0.8), fallback_dir=tmp)
            base = self._start(eng)
            bad = self._post(base, {"movement": "raise-right-arm", "person": "ghost", "posture": "seated"}, timeout=5.0)
            self.assertFalse(bad["ok"])
            self.assertEqual(bad["status"], "error")
            good = self._post(base, synthetic_request(person="ghost"))
            self.assertTrue(good["ok"], good)

    def test_late_fallback_over_http_with_stub(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            clip = {"ok": True, "tracks": {}, "frames": 1}
            Path(tmp, "f41__seated__wave.json").write_text(json.dumps(clip))
            eng = MotionEngine(_SlowStub(0.8), fallback_dir=tmp)
            base = self._start(eng)
            payload = synthetic_request(movement="wave", person="f41", fallback=True)
            payload["deadline_ms"] = 60
            got = self._post(base, payload, timeout=10.0)
            self.assertEqual(got.get("source"), "fallback", got)


class NoWarmupTest(unittest.TestCase):
    def test_load_no_warmup_skips_warmup_and_test_generation(self):
        # PHY5 parsed --no-warmup and ignored it. Fake the pipeline module
        # so this runs without kimodo-mlx installed.
        calls = {"warmup": 0, "generate": 0}

        class FakePipe:
            def __init__(self, **kwargs):
                self.last = {}

            def warmup(self):
                calls["warmup"] += 1

            def generate(self, *args, **kwargs):
                calls["generate"] += 1
                return {}

        import types

        fake = types.ModuleType("kimodo_mlx")
        fake.Pipeline = FakePipe
        saved = sys.modules.get("kimodo_mlx")
        sys.modules["kimodo_mlx"] = fake
        try:
            gen = KimodoGenerator("/nonexistent-models")
            gen.load(warmup=False)
            self.assertEqual(calls, {"warmup": 0, "generate": 0})
            self.assertTrue(gen.ready)
            gen2 = KimodoGenerator("/nonexistent-models")
            gen2.load(warmup=True)
            self.assertEqual(calls["warmup"], 1)
            self.assertEqual(calls["generate"], 1)
        finally:
            if saved is None:
                sys.modules.pop("kimodo_mlx", None)
            else:
                sys.modules["kimodo_mlx"] = saved


if __name__ == "__main__":
    unittest.main()
