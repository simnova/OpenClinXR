"""Generation engine: cache, kind dispatch, retarget + collision pipeline.

Generation is serialised by queue.JobQueue (one job at a time, replacement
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
from queue import Job, JobQueue  # noqa: F401
from rig import RestingPose, Skeleton, fk_all

FPS = 30.0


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
        return self.fallback_clip(
            str(request.get("person") or ""), resolved["posture"], resolved["movement_id"]
        )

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
        rig_fp = _fingerprint(request.get("rig") or {})
        rest_fp = _fingerprint(request.get("resting_pose") or {})
        key = json.dumps(
            [resolved["movement_id"], resolved["prompt"], person, posture, kind,
             round(duration, 2), seed, steps, rig_fp, rest_fp,
             bool(request.get("correct", True)),
             json.dumps(target_val, sort_keys=True, default=str) if target_val is not None else None],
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
                resolved["movement_id"], skel, pose, rest_world, posture, duration, seed
            )
            gen_ms = round((time.perf_counter() - t_gen0) * 1000.0, 1)
        elif kind == "keyed":
            ctx = keyposes_mod.PersonContext(skel, pose, rest_world, posture)
            tkind, tval = _target_from_request(request)
            if resolved["needs_target"] and tval is None:
                tval = keyposes_mod.default_target_point(ctx, posture).tolist()
                tkind = "point"
            specs = keyposes_mod.peak_specs(
                resolved["movement_id"], ctx, seed,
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
            clip = self.generator.generate(
                resolved["prompt"], duration, seed, steps, constraints=constraints
            )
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
            "convention": (
                "local(frame) = resting_local @ R(rotvec); "
                "tracks are rotvec xyz per bone, flattened frame-major"
            ),
        }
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
