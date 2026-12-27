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
# A pointing hand further off than this misleads whoever looks along it.
POINT_MISS_LIMIT_DEG = 25.0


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


def _point_aim(skel, pose, rest_world, tracks, frames, tkind, tval, duration=3.0):
    """Index-finger aim at the peak frame of the FINAL tracks (PHY8):
    angle between the index chord (wrist -> finger2-3) and the target
    direction from the wrist at that frame. `remainingAngleDeg` is
    that angle: 0-ish when the aim was reached, the un-reached
    remainder when the arm's direction limits fell short."""
    import numpy as np

    tip = next((n for n in ("finger2-3.R", "finger2-2.R", "finger2-1.R", "finger3-3.R") if n in skel.name2idx), None)
    if tip is None or "wrist.R" not in skel.name2idx or not frames:
        return None
    rest_wrist = rest_world[skel.name2idx["wrist.R"]][:3, 3]
    rest_shoulder = rest_world[skel.name2idx["upperarm01.R"]][:3, 3] if "upperarm01.R" in skel.name2idx else rest_wrist
    if tkind == "direction":
        tdir = np.asarray(tval, float)
        tdir = tdir / max(float(np.linalg.norm(tdir)), 1e-12)
    else:
        tv = np.asarray(tval, float)
        tdir = tv - rest_shoulder
        tdir = tdir / max(float(np.linalg.norm(tdir)), 1e-12)
    tracked = {"wrist.R", tip}
    # Peak = middle of the pointing hold plateau (calculated.py
    # _point_env: rise ends at 30% of the clip, hold lasts ~0.6 s).
    hold_end = min(0.75, 0.30 + 0.6 / max(float(duration), 0.1))
    best_f = int(round(0.5 * (0.30 + hold_end) * (frames - 1)))
    best_f = min(max(best_f, 0), frames - 1)
    d = {b: np.array(v[best_f * 3 : best_f * 3 + 3], float) for b, v in tracks.items()}
    got = fk_with_deltas(skel, pose, rest_world, d, tracked)
    wr, tp = got["wrist.R"][1], got[tip][1]
    idx_dir = tp - wr
    idx_dir = idx_dir / max(float(np.linalg.norm(idx_dir)), 1e-12)
    if tkind == "direction":
        want = tdir
    else:
        want = np.asarray(tval, float) - wr
        want = want / max(float(np.linalg.norm(want)), 1e-12)
    ang = float(np.degrees(np.arccos(np.clip(float(idx_dir @ want), -1.0, 1.0))))
    return {
        "peakFrame": int(best_f),
        "indexAngleDeg": round(ang, 2),
        "remainingAngleDeg": round(ang, 2),
        "reachable": bool(ang <= 5.0),
        "targetKind": tkind,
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
        started = time.perf_counter()
        resolved = movements_mod.resolve(request, self.movements)
        duration = float(request.get("duration", 3.0))
        duration = min(6.0, max(1.0, duration))
        seed = int(request.get("seed", 42)) & 0x7FFFFFFF
        steps = clamp_steps(request.get("steps", getattr(self.generator, "default_steps", 15)))
        person = str(request.get("person") or "")
        posture = resolved["posture"]
        kind = resolved["kind"]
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
        t_gen0 = time.perf_counter()
        if kind == "calculated":
            tracks, frames = calculated_mod.build_tracks(
                resolved["movement_id"],
                skel,
                pose,
                rest_world,
                posture,
                duration,
                seed,
                target_point=target_val if _tkind == "point" else None,
                target_direction=target_val if _tkind == "direction" else None,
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
        if request.get("correct", True):
            checks = collision_mod.check_tracks(skel, pose, rest_world, tracks, surfaces)
            if collision_report.get("timed_out"):
                checks = {**checks, "passed": False, "failed": ["correction_timed_out", *checks["failed"]]}
            if not checks["passed"]:
                return {
                    "ok": False,
                    "status": "failed_checks",
                    "reason": ", ".join(checks["failed"]),
                    "movement": resolved["movement_id"],
                    "checks": checks,
                    "elapsedMs": round((time.perf_counter() - started) * 1000.0, 1),
                }
        else:
            checks = None
        point_aim = None
        if resolved["movement_id"] == "point-at-monitor" and target_val is not None:
            point_aim = _point_aim(skel, pose, rest_world, tracks, frames, _tkind, target_val, duration=duration)
            if point_aim and point_aim["remainingAngleDeg"] > POINT_MISS_LIMIT_DEG:
                return {
                    "ok": False,
                    "status": "failed_checks",
                    "reason": "target_not_reached",
                    "movement": resolved["movement_id"],
                    "checks": checks,
                    "pointAim": point_aim,
                    "elapsedMs": round((time.perf_counter() - started) * 1000.0, 1),
                }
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
            "allowed_bones": sorted(tracks.keys()),
            "tracks": tracks,
            "collision": collision_report,
            "checks": checks,
            "convention": (
                "local(frame) = resting_local @ R(rotvec); tracks are rotvec xyz per bone, flattened frame-major"
            ),
        }
        if point_aim is not None:
            result["pointAim"] = point_aim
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
