"""Generation engine: cache, kind dispatch, retarget + collision pipeline.

Generation is serialised by job_queue.JobQueue (one job at a time, replacement
per person, caller deadline -> "late" or a fallback clip; a bad request is
answered with an error and the queue lives on). Successful results are
cached (bounded LRU; the same key returns the same tracks with the real,
measured cache-hit time). Steps from the caller are clamped to 8..40.

Kinds (movements.json): "keyed" calculates a peak pose on this person,
passes rest/peak/rest as Kimodo fullbody key poses (keyposes.py) and
transfers the filled clip by direction (retarget.py); "calculated" builds
the track directly (calculated.py, no Kimodo); "kimodo" (free prompts)
transfers the prompted clip by direction from its own first frame.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections import OrderedDict
from pathlib import Path

import calculated as calculated_mod
import collision as collision_mod
import keyposes as keyposes_mod
import movements as movements_mod
import retarget as retarget_mod
from generators import KimodoGenerator, StubGenerator, clamp_steps  # noqa: F401
from job_queue import Job, JobQueue  # noqa: F401 (job_queue, not queue: this

# folder sits first on sys.path, so a module named `queue` would shadow the
# stdlib module for any library importing it -- PHY8 item 6)
from rig import RestingPose, Skeleton, fk_all, fk_with_deltas

FPS = 30.0
SLOWER_BACKUP_S = 5.0  # length of the one slower retry of a calculated backup that moved too sharply
# A pointing hand further off than this misleads whoever looks along it.
POINT_MISS_LIMIT_DEG = 25.0
# PHY11b goal: the index aim at the hold must land within this of the target
# direction or the clip is not served (the in-app bar is the same 15 deg,
# shoulder-to-fingertip against shoulder-to-screen-centre).
POINT_GOAL_DEG = 15.0


def _point_refusal(exc: ValueError, movement_id: str) -> dict | None:
    """Plain refusal for a point the person cannot naturally make."""
    msg = str(exc)
    if "monitor behind head" in msg:
        reason = "monitor_behind_head"
    elif "point target is behind the person" in msg:
        reason = "monitor_behind_person"
    else:
        return None
    return {
        "ok": False,
        "status": "refused",
        "reason": reason,
        "plainReason": msg,
        "movement": movement_id,
    }


def _fingerprint(obj) -> str:
    raw = json.dumps(obj, sort_keys=True, default=str).encode()
    return hashlib.sha256(raw).hexdigest()[:16]


def _target_from_request(request: dict):
    for key in ("target_point", "target", "point", "monitor_point"):
        val = request.get(key)
        if val is not None:
            return "point", val
    if request.get("target_direction") is not None:
        return "direction", request["target_direction"]
    return None, None


def _point_aim(skel, pose, rest_world, tracks, frames, tkind, tval, duration=3.0, side=None):
    """Index-finger aim at the peak frame of the FINAL tracks (PHY8):
    angle between the index chord (wrist -> finger2-3) and the target
    direction from the wrist at that frame. `remainingAngleDeg` is
    that angle: 0-ish when the aim was reached, the un-reached
    remainder when the arm's direction limits fell short.

    PHY14: measured on the arm the clip actually used (detected from
    the tracks when `side` is not given); the result records it as
    `arm` ("L"/"R")."""
    import numpy as np

    if side not in ("L", "R"):
        side = "L" if "wrist.L" in tracks else "R"
    wrist_name = f"wrist.{side}"
    shoulder_name = f"upperarm01.{side}"
    tip = next(
        (
            n
            for n in (f"finger2-3.{side}", f"finger2-2.{side}", f"finger2-1.{side}", f"finger3-3.{side}")
            if n in skel.name2idx
        ),
        None,
    )
    if tip is None or wrist_name not in skel.name2idx or not frames:
        return None
    rest_wrist = rest_world[skel.name2idx[wrist_name]][:3, 3]
    rest_shoulder = rest_world[skel.name2idx[shoulder_name]][:3, 3] if shoulder_name in skel.name2idx else rest_wrist
    if tkind == "direction":
        tdir = np.asarray(tval, float)
        tdir = tdir / max(float(np.linalg.norm(tdir)), 1e-12)
    else:
        tv = np.asarray(tval, float)
        tdir = tv - rest_shoulder
        tdir = tdir / max(float(np.linalg.norm(tdir)), 1e-12)
    shoulder_bone = shoulder_name if shoulder_name in skel.name2idx else wrist_name
    tracked = {wrist_name, tip, shoulder_bone}
    # PHY11b: aim is judged at the best hold frame in the plateau window
    # (30%-75% of the clip), not one fixed frame -- the lying point now
    # staggers wrist rotation after the arm lift, so the full aim lands
    # later in the hold than the old fixed midpoint.
    lo_f = int(round(0.30 * (frames - 1)))
    hi_f = int(round(0.75 * (frames - 1)))
    best_f, ang, arm_ang = lo_f, 181.0, 181.0
    for f in range(lo_f, hi_f + 1):
        d = {b: np.array(v[f * 3 : f * 3 + 3], float) for b, v in tracks.items()}
        got = fk_with_deltas(skel, pose, rest_world, d, tracked)
        wr, tp = got[wrist_name][1], got[tip][1]
        idx_dir = tp - wr
        idx_dir = idx_dir / max(float(np.linalg.norm(idx_dir)), 1e-12)
        if tkind == "direction":
            want = tdir
        else:
            want = np.asarray(tval, float) - wr
            want = want / max(float(np.linalg.norm(want)), 1e-12)
        a = float(np.degrees(np.arccos(np.clip(float(idx_dir @ want), -1.0, 1.0))))
        # What an onlooker sees is the whole arm: shoulder to fingertip.
        arm = tp - got[shoulder_bone][1]
        arm = arm / max(float(np.linalg.norm(arm)), 1e-12)
        arm_want = tdir if tkind == "direction" else np.asarray(tval, float) - got[shoulder_bone][1]
        arm_want = arm_want / max(float(np.linalg.norm(arm_want)), 1e-12)
        arm_a = float(np.degrees(np.arccos(np.clip(float(arm @ arm_want), -1.0, 1.0))))
        if max(a, arm_a) < max(ang, arm_ang):
            best_f, ang, arm_ang = f, a, arm_a
    return {
        "peakFrame": int(best_f),
        "indexAngleDeg": round(ang, 2),
        "armAngleDeg": round(arm_ang, 2),
        "remainingAngleDeg": round(ang, 2),
        "reachable": bool(ang <= 5.0),
        "targetKind": tkind,
        "arm": side,
    }


class MotionEngine:
    def __init__(self, generator, movements=None, cache_max: int = 32, fallback_dir: str | None = None):
        self.generator = generator
        self.movements = movements if movements is not None else movements_mod.load_movements()
        self.cache_max = cache_max
        self._cache: OrderedDict[str, dict] = OrderedDict()
        self._cache_lock = threading.Lock()
        self._skeletons: dict[str, Skeleton] = {}
        self._pose_cache: OrderedDict[str, tuple] = OrderedDict()
        self.fallback_dir = Path(fallback_dir) if fallback_dir else None
        self.queue = JobQueue(self.generate, fallback_for=self.fallback_for)

    # -- fallback clips --------------------------------------------------------------
    def fallback_clip(self, person: str, posture: str, movement_id: str) -> dict | None:
        if not self.fallback_dir:
            return None
        path = self.fallback_dir / f"{person}__{posture}__{movement_id}.json"
        if not path.is_file():
            return None
        clip = json.loads(path.read_text())
        # PHY11b: a saved clip whose own goal check failed is never served.
        # (Files saved before goals existed carry no goalPassed and are
        # served as before; make_fallbacks only writes goal-passing clips.)
        checks = clip.get("checks") if isinstance(clip, dict) else None
        if isinstance(checks, dict) and checks.get("goalPassed") is False:
            return None
        return {**clip, "source": "fallback", "ok": True}

    def fallback_for(self, request: dict, live_result: dict) -> dict | None:
        try:
            resolved = movements_mod.resolve(request, self.movements)
        except Exception:
            return None
        return self.fallback_clip(str(request.get("person") or ""), resolved["posture"], resolved["movement_id"])

    # Back-compat alias (server handler used the underscore name).
    _fallback_for = fallback_for

    # -- rig loading -------------------------------------------------------------------
    def skeleton_for(self, request: dict) -> Skeleton:
        rig = request.get("rig") or {}
        glb = rig.get("glb")
        if glb:
            key = str(Path(glb))
            if key not in self._skeletons:
                self._skeletons[key] = Skeleton.from_glb(glb)
            return self._skeletons[key]
        inline = rig.get("skeleton")
        if inline:
            return Skeleton.from_dict(inline)
        raise ValueError("rig.glb or rig.skeleton is required")

    # -- main synchronous generation ---------------------------------------------------
    def generate(self, request: dict) -> dict:
        """Serve a clip that passes its checks AND its movement goal.

        PHY11b order: the requested seed, then the next seeds, then the
        calculated movement when one exists for this movement, then the
        caller's fallback handling (queue/API), then a plain refusal. A
        point-at-monitor refusal (monitor behind the person/head) returns
        immediately as a refused result with a plain reason -- retrying the
        same geometry cannot help. Deadline-aware: with a caller
        deadline_ms, seed retries stop once half the budget is spent when a
        calculated backup exists (the backup is the cheap deterministic
        path), and stop entirely once the budget is spent."""
        started_mono = time.monotonic()
        resolved = movements_mod.resolve(request, self.movements)
        seed0 = int(request.get("seed", 42)) & 0x7FFFFFFF
        deadline_ms = request.get("deadline_ms")
        deadline_s = float(deadline_ms) / 1000.0 if deadline_ms else None
        movement_id = resolved["movement_id"]
        can_backup = resolved["kind"] != "calculated" and movement_id in calculated_mod.CALCULATED_IDS
        seeds = [seed0, (seed0 + 1) & 0x7FFFFFFF, (seed0 + 2) & 0x7FFFFFFF]
        last_failure: dict | None = None
        attempts = 0
        for i, sd in enumerate(seeds):
            if i > 0:
                elapsed = time.monotonic() - started_mono
                if deadline_s is not None and elapsed >= deadline_s:
                    break
                if deadline_s is not None and can_backup and elapsed >= deadline_s * 0.5:
                    break
            attempts += 1
            try:
                result = self._generate_once({**request, "seed": sd}, force_calculated=False)
            except ValueError as exc:
                refused = _point_refusal(exc, movement_id)
                if refused is not None:
                    return refused
                raise
            if result.get("ok"):
                return {**result, "attempts": attempts}
            last_failure = result
            if result.get("reason") == "target_not_reached":
                # Deterministic calculated geometry; next seeds aim identically.
                break
        if can_backup:
            attempts += 1
            try:
                result = self._generate_once(request, force_calculated=True)
            except ValueError as exc:
                refused = _point_refusal(exc, movement_id)
                if refused is not None:
                    return refused
                raise
            if result.get("ok"):
                return {**result, "attempts": attempts, "calculatedBackup": True}
            last_failure = result
            # Keeping a hand clear of the bed can bend the path too sharply for a
            # short clip (both arms from a lying rest). The same path played
            # slower meets the smoothness bars, so try that once.
            failed = set((result.get("checks") or {}).get("failed") or [])
            in_time = deadline_s is None or time.monotonic() - started_mono < deadline_s
            too_sharp = bool(failed) and failed <= {"step", "step_change"}
            if too_sharp and in_time and float(request.get("duration", 3.0)) < SLOWER_BACKUP_S:
                attempts += 1
                result = self._generate_once({**request, "duration": SLOWER_BACKUP_S}, force_calculated=True)
                if result.get("ok"):
                    return {**result, "attempts": attempts, "calculatedBackup": True, "slowerBackup": True}
                last_failure = result
        # PHY14: pointing picks the nearer arm first; when that arm misses
        # its goal, try the other arm once before giving up.
        if movement_id == "point-at-monitor" and last_failure is not None:
            aim = last_failure.get("pointAim") if isinstance(last_failure, dict) else None
            failed = (last_failure.get("checks") or {}).get("failed") or []
            if aim and "goal_point_aim" in failed:
                other = "R" if aim.get("arm") == "L" else "L"
                attempts += 1
                try:
                    result = self._generate_once(request, force_calculated=True, point_side=other)
                except ValueError as exc:
                    refused = _point_refusal(exc, movement_id)
                    if refused is not None:
                        return refused
                    raise
                if result.get("ok"):
                    return {**result, "attempts": attempts, "pointArmRetry": True}
                last_failure = result
        if last_failure is not None:
            return {**last_failure, "attempts": attempts}
        return {"ok": False, "status": "failed_checks", "reason": "no_attempt", "movement": movement_id}

    def _generate_once(self, request: dict, force_calculated: bool = False, point_side: str | None = None) -> dict:
        started = time.perf_counter()
        resolved = movements_mod.resolve(request, self.movements)
        duration = float(request.get("duration", 3.0))
        duration = min(6.0, max(1.0, duration))
        seed = int(request.get("seed", 42)) & 0x7FFFFFFF
        steps = clamp_steps(request.get("steps", getattr(self.generator, "default_steps", 15)))
        person = str(request.get("person") or "")
        posture = resolved["posture"]
        kind = "calculated" if force_calculated else resolved["kind"]
        _tkind, target_val = _target_from_request(request)
        if resolved.get("needs_target") and target_val is None:
            # PHY8: point-at-monitor with no caller target is an error;
            # there is no default target to aim at.
            raise ValueError(
                "point-at-monitor requires target_point (or target_direction) "
                "from the caller; there is no default target"
            )
        rig_fp = _fingerprint(request.get("rig") or {})
        rest_fp = _fingerprint(request.get("resting_pose") or {})
        key = json.dumps(
            [
                resolved["movement_id"],
                resolved["prompt"],
                person,
                posture,
                kind,
                round(duration, 2),
                seed,
                steps,
                rig_fp,
                rest_fp,
                bool(request.get("correct", True)),
                bool(force_calculated),
                point_side,
                json.dumps(target_val, sort_keys=True, default=str) if target_val is not None else None,
            ],
            sort_keys=True,
        )
        with self._cache_lock:
            hit = self._cache.get(key)
            if hit is not None:
                self._cache.move_to_end(key)
                elapsed = round((time.perf_counter() - started) * 1000.0, 3)
                return {**hit, "cached": True, "elapsedMs": elapsed}
        if request.get("resting_pose") is None:
            raise ValueError("resting_pose (path or inline pose-settle dict) is required")
        skel = self.skeleton_for(request)
        pose_key = f"{rig_fp}:{rest_fp}"
        with self._cache_lock:
            cached_pose = self._pose_cache.get(pose_key)
            if cached_pose is not None:
                self._pose_cache.move_to_end(pose_key)
        if cached_pose is None:
            pose = RestingPose.load(request.get("resting_pose"))
            rest_world = fk_all(skel, pose)
            with self._cache_lock:
                self._pose_cache[pose_key] = (pose, rest_world)
                while len(self._pose_cache) > 8:
                    self._pose_cache.popitem(last=False)
        else:
            pose, rest_world = cached_pose
        allowed = list(resolved["allowed_bones"])
        constraints_info = {}
        translations = None
        t_gen0 = time.perf_counter()
        if kind == "calculated":
            tracks, frames, translations = calculated_mod.build_tracks(
                resolved["movement_id"],
                skel,
                pose,
                rest_world,
                posture,
                duration,
                seed,
                target_point=target_val if _tkind == "point" else None,
                target_direction=target_val if _tkind == "direction" else None,
                point_side=point_side,
            )
            gen_ms = round((time.perf_counter() - t_gen0) * 1000.0, 1)
        elif kind == "keyed":
            ctx = keyposes_mod.PersonContext(skel, pose, rest_world, posture)
            tkind, tval = _target_from_request(request)
            if resolved["needs_target"] and tval is None:
                raise ValueError(
                    "point-at-monitor requires target_point (or target_direction) "
                    "from the caller; there is no default target"
                )
            specs = keyposes_mod.peak_specs(
                resolved["movement_id"],
                ctx,
                seed,
                target_point=tval if tkind == "point" else None,
                target_direction=tval if tkind == "direction" else None,
            )
            rest_clip = self.generator.rest_clip(posture)
            constraints = keyposes_mod.build_constraints(rest_clip, specs, duration, ctx.frame)
            constraints_info = {
                "keyFrames": constraints["frame_indices"],
                "targetKind": tkind or None,
                "targetValue": tval,
            }
            clip = self.generator.generate(resolved["prompt"], duration, seed, steps, constraints=constraints)
            gen_ms = round((time.perf_counter() - t_gen0) * 1000.0, 1)
            tracks, info_extra = retarget_mod.build_tracks_from_clip(
                clip, rest_clip, skel, pose, rest_world, allowed, duration
            )
            frames = info_extra["frames"]
        else:  # free prompt ("kimodo")
            clip = self.generator.generate(resolved["prompt"], duration, seed, steps)
            gen_ms = round((time.perf_counter() - t_gen0) * 1000.0, 1)
            tracks, info_extra = retarget_mod.build_tracks_from_clip(
                clip, None, skel, pose, rest_world, allowed, duration
            )
            frames = info_extra["frames"]
        collision_report = {"worst_depth_before_mm": 0.0, "worst_depth_after_mm": 0.0}
        if request.get("correct", True):
            surfaces = collision_mod.build_surfaces(skel, pose, rest_world, posture, set(allowed))
            # One correction pass: correct_tracks' sequential repair pass
            # already step-clamps every frame against its corrected
            # predecessor (<=9.5 deg) while clearing depths, so a second
            # limit/re-correct round (which oscillated on lean-forward,
            # measured offline: depth and step alternating) is not used.
            tracks, collision_report = collision_mod.correct_tracks(
                skel, pose, rest_world, tracks, set(allowed), surfaces
            )
        point_aim = None
        if resolved["movement_id"] == "point-at-monitor" and target_val is not None:
            point_aim = _point_aim(skel, pose, rest_world, tracks, frames, _tkind, target_val, duration=duration)
        if request.get("correct", True):
            checks = collision_mod.check_tracks(skel, pose, rest_world, tracks, surfaces)
            failed = list(checks["failed"])
            if collision_report.get("timed_out"):
                failed = ["correction_timed_out", *failed]
            # PHY11b: the movement goal, measured on these finished tracks.
            # PHY14: deep-breath's bounded translation track rides along
            # untouched by rotation correction and is measured into the goal.
            goal = collision_mod.goal_checks(
                skel, pose, rest_world, tracks, resolved["movement_id"], posture, translations
            )
            failed.extend(goal["failed"])
            point_failed = bool(
                point_aim and max(point_aim["remainingAngleDeg"], point_aim["armAngleDeg"]) > POINT_GOAL_DEG
            )
            if point_failed:
                failed.append("goal_point_aim")
            checks = {
                **checks,
                "passed": not failed,
                "failed": failed,
                "goalPassed": bool(goal["passed"] and not point_failed),
                "goal": {
                    **goal["metrics"],
                    **(
                        {"pointAimDeg": point_aim["remainingAngleDeg"], "pointArmDeg": point_aim["armAngleDeg"]}
                        if point_aim
                        else {}
                    ),
                },
            }
            if not checks["passed"]:
                reason = (
                    "target_not_reached"
                    if point_aim and point_aim["remainingAngleDeg"] > POINT_MISS_LIMIT_DEG
                    else ", ".join(failed)
                )
                failure = {
                    "ok": False,
                    "status": "failed_checks",
                    "reason": reason,
                    "movement": resolved["movement_id"],
                    "checks": checks,
                    "elapsedMs": round((time.perf_counter() - started) * 1000.0, 1),
                }
                if point_aim is not None:
                    failure["pointAim"] = point_aim
                return failure
        else:
            checks = None
        result = {
            "ok": True,
            "status": "done",
            "source": "live",
            "movement": resolved["movement_id"],
            "label": resolved["label"],
            "kind": kind,
            "prompt": resolved["prompt"],
            "person": person,
            "posture": posture,
            "duration": round(frames / FPS, 3),
            "frames": frames,
            "fps": FPS,
            "seed": seed,
            "steps": steps,
            "elapsedMs": round((time.perf_counter() - started) * 1000.0, 1),
            "genMs": gen_ms,
            "cached": False,
            "maxStepDeg": retarget_mod.max_step_deg(tracks),
            "return_hands": resolved["return_hands"],
            "allowed_bones": sorted(set(tracks.keys()) | set(translations or {})),
            "tracks": tracks,
            "collision": collision_report,
            "checks": checks,
            "convention": (
                "local(frame) = resting_local @ R(rotvec); tracks are rotvec xyz per bone, flattened frame-major"
            ),
        }
        if point_aim is not None:
            result["pointAim"] = point_aim
        if translations:
            result["translations"] = translations
        if constraints_info:
            result["keyposes"] = constraints_info
        pipe_last = getattr(self.generator, "last_pipeline", None)
        if pipe_last:
            result["pipeline"] = pipe_last
        with self._cache_lock:
            self._cache[key] = result
            while len(self._cache) > self.cache_max:
                self._cache.popitem(last=False)
        return result

    def submit(self, request: dict, deadline_ms: float | None = None) -> Job:
        return self.queue.submit(request, deadline_ms)

    def health(self) -> dict:
        ready = bool(getattr(self.generator, "ready", True))
        with self._cache_lock:
            cache_size = len(self._cache)
        return {
            "ok": ready,
            "ready": ready,
            "model": "Kimodo-SOMA-RP-v1.2",
            "encoder": "qwen3-0.6b-adapter",
            "generator": type(self.generator).__name__,
            "cacheSize": cache_size,
            "queue": self.queue.state(),
        }
