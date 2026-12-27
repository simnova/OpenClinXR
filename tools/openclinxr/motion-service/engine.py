"""Generation engine: queue, cache, deadline, retarget + collision pipeline.

One job runs at a time (the GPU is serial). The waiting queue holds at most
one job per person: a newer request for the same person replaces a waiting
one, whose caller is answered "superseded". A caller deadline (deadline_ms
from submit) that has passed when the job starts, or by the time it
finishes, answers "late" instead of a stale clip. Successful results are
cached (bounded, LRU); the same key (movement/prompt, person, posture,
duration, seed, steps, rig/resting fingerprints) returns the same tracks.

Generators return world deltas per SOMA name: {"RightArm": rotvec[T,3], ...}
plus fps. KimodoGenerator wraps kimodo-mlx Pipeline; StubGenerator is a
deterministic pattern generator for tests (no models needed).
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections import OrderedDict
from pathlib import Path

import numpy as np

import collision as collision_mod
import movements as movements_mod
import retarget as retarget_mod
from rig import RestingPose, Skeleton, fk_all

FPS = 30.0


def _fingerprint(obj) -> str:
    raw = json.dumps(obj, sort_keys=True, default=str).encode()
    return hashlib.sha256(raw).hexdigest()[:16]


class StubGenerator:
    """Deterministic synthetic world deltas, shaped like a Kimodo clip."""

    def __init__(self, pattern: str = "raise-right"):
        self.pattern = pattern

    def generate(self, prompt: str, duration: float, seed: int, steps: int) -> tuple[dict, float]:
        frames = max(2, int(round(duration * FPS)))
        t = np.linspace(0.0, 1.0, frames)
        env = np.sin(np.pi * np.clip(t, 0, 1)) ** 2
        rng = np.random.default_rng(seed)
        amp = 1.1 + 0.05 * float(rng.random())
        deltas: dict[str, np.ndarray] = {}
        names = {
            # Negative X rotation raises a down-pointing (seated) or
            # feet-pointing (supine, head toward -Z) arm up/forward.
            "raise-right": [("RightArm", np.array([-amp, 0.0, 0.2]))],
            "raise-left": [("LeftArm", np.array([-amp, 0.0, -0.2]))],
            "push-through-thigh": [("RightArm", np.array([0.9, 0.0, 1.9]))],
        }
        for soma, vec in names.get(self.pattern, names["raise-right"]):
            deltas[soma] = np.outer(env, vec)
        for soma in retarget_mod.SOMA:
            deltas.setdefault(soma, np.zeros((frames, 3)))
        return deltas, FPS


class KimodoGenerator:
    def __init__(self, models_dir: str, precision: str = "bf16", steps: int = 15):
        self.models_dir = models_dir
        self.precision = precision
        self.default_steps = steps
        self._pipe = None
        self.ready = False
        self.load_seconds = 0.0

    def load(self) -> None:
        from kimodo_mlx import Pipeline

        t0 = time.perf_counter()
        self._pipe = Pipeline(
            text_encoder="qwen", precision=self.precision, models_dir=self.models_dir
        )
        self._pipe.warmup()
        _ = self._pipe.generate(
            "A seated person raises their right arm slowly.",
            duration=3.0, steps=self.default_steps, seed=1,
        )
        self.load_seconds = round(time.perf_counter() - t0, 2)
        self.ready = True

    def generate(self, prompt: str, duration: float, seed: int, steps: int) -> tuple[dict, float]:
        if self._pipe is None:
            raise RuntimeError("kimodo-mlx pipeline not loaded")
        t0 = time.perf_counter()
        clip = self._pipe.generate(prompt, duration=duration, steps=steps, seed=seed)
        deltas, fps = retarget_mod.clip_to_world_deltas(clip)
        self.last_seconds = round(time.perf_counter() - t0, 3)
        self.last_pipeline = dict(getattr(self._pipe, "last", {}) or {})
        return deltas, fps


class Job:
    def __init__(self, request: dict, submitted_at: float, deadline_at: float | None):
        self.request = request
        self.submitted_at = submitted_at
        self.deadline_at = deadline_at
        self.event = threading.Event()
        self.result: dict | None = None

    def finish(self, result: dict) -> None:
        self.result = result
        self.event.set()


class JobQueue:
    """Serial worker, one waiting slot per person, deadline-aware."""

    def __init__(self, run):
        self._run = run
        self._cond = threading.Condition()
        self._waiting: dict[str, Job] = {}
        self._order: list[str] = []
        self._running: str | None = None
        self._thread = threading.Thread(target=self._loop, daemon=True, name="motion-queue")
        self._thread.start()

    @staticmethod
    def _person_key(request: dict) -> str:
        return str(request.get("person") or "")

    def submit(self, request: dict, deadline_ms: float | None = None) -> Job:
        now = time.monotonic()
        deadline_at = None if deadline_ms is None else now + float(deadline_ms) / 1000.0
        job = Job(request, now, deadline_at)
        key = self._person_key(request)
        with self._cond:
            old = self._waiting.get(key)
            if old is not None:
                old.finish({"ok": False, "status": "superseded", "person": key})
            else:
                self._order.append(key)
            self._waiting[key] = job
            self._cond.notify()
        return job

    def _loop(self) -> None:
        while True:
            with self._cond:
                while not self._order:
                    self._cond.wait()
                key = self._order.pop(0)
                job = self._waiting.pop(key, None)
                if job is None:
                    continue
                self._running = key
            result = self._execute(job)
            job.finish(result)
            with self._cond:
                self._running = None

    def _execute(self, job: Job) -> dict:
        if job.deadline_at is not None and time.monotonic() > job.deadline_at:
            return {"ok": False, "status": "late", "reason": "deadline passed while waiting"}
        result = self._run(job.request)
        if job.deadline_at is not None and time.monotonic() > job.deadline_at:
            if result.get("ok") and job.request.get("fallback"):
                clip = self._fallback_for(job.request, result)
                if clip is not None:
                    return {**clip, "lateLiveMs": result.get("elapsedMs")}
            return {
                "ok": False,
                "status": "late",
                "reason": "generation finished after the caller deadline",
                "elapsedMs": result.get("elapsedMs"),
            }
        return result

    def state(self) -> dict:
        with self._cond:
            return {"running": self._running, "waiting": list(self._waiting)}


class MotionEngine:
    def _fallback_for(self, request: dict, live_result: dict) -> dict | None:
        try:
            resolved = movements_mod.resolve(request, self.movements)
        except Exception:
            return None
        return self.fallback_clip(
            str(request.get("person") or ""), resolved["posture"], resolved["movement_id"]
        )

    def __init__(self, generator, movements=None, cache_max: int = 32, fallback_dir: str | None = None):
        self.generator = generator
        self.movements = movements if movements is not None else movements_mod.load_movements()
        self.cache_max = cache_max
        self._cache: OrderedDict[str, dict] = OrderedDict()
        self._cache_lock = threading.Lock()
        self._skeletons: dict[str, Skeleton] = {}
        self.fallback_dir = Path(fallback_dir) if fallback_dir else None
        self.queue = JobQueue(self.generate)

    # -- rig / resting pose loading -------------------------------------------------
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

    # -- fallback clips --------------------------------------------------------------
    def fallback_clip(self, person: str, posture: str, movement_id: str) -> dict | None:
        if not self.fallback_dir:
            return None
        path = self.fallback_dir / f"{person}__{posture}__{movement_id}.json"
        if not path.is_file():
            return None
        clip = json.loads(path.read_text())
        return {**clip, "source": "fallback", "ok": True}

    # -- main synchronous generation ---------------------------------------------------
    def generate(self, request: dict) -> dict:
        started = time.perf_counter()
        resolved = movements_mod.resolve(request, self.movements)
        duration = float(request.get("duration", 3.0))
        duration = min(6.0, max(1.0, duration))
        seed = int(request.get("seed", 42)) & 0x7FFFFFFF
        steps = int(request.get("steps", getattr(self.generator, "default_steps", 15)))
        person = str(request.get("person") or "")
        posture = resolved["posture"]
        rig_fp = _fingerprint(request.get("rig") or {})
        rest_fp = _fingerprint(request.get("resting_pose") or {})
        key = json.dumps(
            [resolved["movement_id"], resolved["prompt"], person, posture,
             round(duration, 2), seed, steps, rig_fp, rest_fp],
            sort_keys=True,
        )
        with self._cache_lock:
            hit = self._cache.get(key)
            if hit is not None:
                self._cache.move_to_end(key)
                return {**hit, "cached": True, "elapsedMs": 0.5}
        prompt = resolved["prompt"]
        if request.get("resting_pose") is None:
            raise ValueError("resting_pose (path or inline pose-settle dict) is required")
        t_gen0 = time.perf_counter()
        world_deltas, fps_in = self.generator.generate(prompt, duration, seed, steps)
        gen_ms = round((time.perf_counter() - t_gen0) * 1000.0, 1)
        skel = self.skeleton_for(request)
        pose = RestingPose.load(request.get("resting_pose"))
        rest_world = fk_all(skel, pose)
        allowed = resolved["allowed_bones"]
        if allowed is None:
            allowed = list(retarget_mod.ACTION_BONE_MAP)
        tracks, frames = retarget_mod.build_tracks(
            world_deltas, fps_in, skel, pose, rest_world, allowed, duration, FPS
        )
        collision_report = {"worst_depth_before_mm": 0.0, "worst_depth_after_mm": 0.0}
        if request.get("correct", True):
            surfaces = collision_mod.build_surfaces(skel, pose, rest_world, posture, set(allowed))
            tracks, collision_report = collision_mod.correct_tracks(
                skel, pose, rest_world, tracks, set(allowed), surfaces
            )
        result = {
            "ok": True,
            "status": "done",
            "source": "live",
            "movement": resolved["movement_id"],
            "label": resolved["label"],
            "prompt": prompt,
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
            "return_hands": resolved["return_hands"],
            "allowed_bones": sorted(tracks.keys()),
            "tracks": tracks,
            "collision": collision_report,
            "convention": (
                "local(frame) = resting_local @ R(rotvec); "
                "tracks are rotvec xyz per bone, flattened frame-major"
            ),
        }
        pipe_last = getattr(self.generator, "last_pipeline", None)
        if pipe_last:
            result["pipeline"] = pipe_last
        with self._cache_lock:
            self._cache[key] = result
            while len(self._cache) > self.cache_max:
                self._cache.popitem(last=False)
        return result

    def submit(self, request: dict, deadline_ms: float | None = None) -> Job:
        job = self.queue.submit(request, deadline_ms)
        return job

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
