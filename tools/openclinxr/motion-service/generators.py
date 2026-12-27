"""Clip generators: Kimodo (real models) and a synthetic stub (no models).

Both return SOMA-shaped clip dicts: posed_joints [T,77,3], global_rot_mats /
local_rot_mats [T,77,3,3], fps, plus parents/names. The stub synthesises
segment directions directly (it is shaped like a Kimodo clip so the
direction transfer runs unchanged in tests); the Kimodo generator wraps
kimodo-mlx Pipeline and caches one still "rest clip" per posture, whose
last frame is the SOMA resting pose keyed movements start from.
"""

from __future__ import annotations

import time

import numpy as np

import retarget as retarget_mod
from keyposes import REST_PROMPTS
from rig import rotvec_to_mat

EFFORT_CLAMP = (8, 40)


def clamp_steps(steps) -> int:
    return int(min(EFFORT_CLAMP[1], max(EFFORT_CLAMP[0], int(steps))))


def _stub_rest_joints() -> np.ndarray:
    joints = np.zeros((77, 3))
    base = {
        0: (0, 0.50, 0),
        1: (0, 0.62, 0),
        2: (0, 0.74, 0),
        3: (0, 0.86, -0.02),
        4: (0, 0.95, -0.03),
        5: (0, 1.00, -0.03),
        6: (0, 1.08, -0.03),
        7: (0, 1.18, -0.02),
        9: (0.03, 1.10, 0.03),
        10: (-0.03, 1.10, 0.03),
        11: (0.08, 0.92, -0.02),
        12: (0.18, 0.90, -0.02),
        13: (0.20, 0.66, 0.04),
        14: (0.20, 0.64, 0.28),
        39: (-0.08, 0.92, -0.02),
        40: (-0.18, 0.90, -0.02),
        41: (-0.20, 0.66, 0.04),
        42: (-0.20, 0.64, 0.28),
    }
    for idx, pos in base.items():
        joints[idx] = pos
    for wrist, end, first in ((14, 28, 15), (42, 56, 43)):
        # finger chains run wrist -> ... -> end; space them along hand dir
        joints[end] = joints[wrist] + np.array([0.0, -0.02, 0.14])
        for k in range(first, end):
            joints[k] = joints[wrist] + (joints[end] - joints[wrist]) * ((k - first + 1) / (end - first + 1))
    return joints


class StubGenerator:
    """Deterministic synthetic Kimodo-shaped clips, shaped like a Kimodo clip."""

    def __init__(self, pattern: str = "raise-right"):
        self.pattern = pattern
        self.ready = True
        self.default_steps = 15
        self._rest_cache = {}

    def rest_clip(self, posture: str = "seated") -> dict:
        if posture not in self._rest_cache:
            self._rest_cache[posture] = self._clip(1.0, 1, neutral=True)
        return self._rest_cache[posture]

    def _clip(self, duration: float, seed: int, neutral: bool = False) -> dict:
        frames = max(2, int(round(duration * 30.0)))
        t = np.linspace(0.0, 1.0, frames)
        env = np.zeros(frames) if neutral else np.sin(np.pi * np.clip(t, 0, 1)) ** 2
        rng = np.random.default_rng(seed)
        # PHY11b: the stub raise must clear the shoulder line like the real
        # keyed raises do (1.7 rad about the shoulder puts the hand above
        # shoulder height); at the old 1.15-1.2 rad it stopped ~20 cm below
        # the shoulder, which the movement goal now rightly refuses.
        amp = 1.7 + 0.05 * float(rng.random()) if not neutral else 0.0
        rest = _stub_rest_joints()
        joints = np.tile(rest, (frames, 1, 1))
        grot = np.tile(np.eye(3), (frames, 77, 1, 1))
        if not neutral and amp > 0:
            if self.pattern == "raise-left":
                shoulder, elbow, _wrist, chain = 12, 13, 14, list(range(13, 39))
            elif self.pattern == "push-through-thigh":
                shoulder, elbow, _wrist, chain = 40, 41, 42, list(range(41, 62))
                amp = -0.9
            else:
                shoulder, elbow, _wrist, chain = 40, 41, 42, list(range(41, 62))
            for f in range(frames):
                if env[f] <= 0:
                    continue
                # Rotate the whole arm about the shoulder (world X axis,
                # negative raises a down-pointing arm forward/up), then add
                # an elbow bend about the elbow.
                rot_sh = rotvec_to_mat(np.array([-amp * env[f], 0.0, 0.0]))
                piv = rest[shoulder].copy()
                for j in chain:
                    joints[f, j] = piv + rot_sh @ (rest[j] - piv)
                rot_el = rotvec_to_mat(np.array([-0.35 * env[f], 0.0, 0.1 * env[f]]))
                piv_e = joints[f, elbow].copy()
                for j in chain:
                    if j > elbow:
                        joints[f, j] = piv_e + rot_el @ (joints[f, j] - piv_e)
                grot[f, shoulder] = rot_sh
        return {
            "posed_joints": joints,
            "global_rot_mats": grot,
            "local_rot_mats": grot.copy(),
            "fps": 30.0,
            "parents": list(retarget_mod.SOMA_PARENTS),
            "names": list(retarget_mod.SOMA_NAMES),
        }

    def generate(self, prompt: str, duration: float, seed: int, steps: int, constraints=None) -> dict:
        return self._clip(duration, seed)


class KimodoGenerator:
    def __init__(self, models_dir: str, precision: str = "bf16", steps: int = 15):
        self.models_dir = models_dir
        self.precision = precision
        self.default_steps = clamp_steps(steps)
        self._pipe = None
        self.ready = False
        self.load_seconds = 0.0
        self._rest_cache: dict[str, dict] = {}
        self.last_pipeline = {}

    def load(self, warmup: bool = True) -> None:
        from kimodo_mlx import Pipeline

        t0 = time.perf_counter()
        self._pipe = Pipeline(text_encoder="qwen", precision=self.precision, models_dir=self.models_dir)
        if warmup:
            self._pipe.warmup()
            _ = self._pipe.generate(
                "A seated person raises their right arm slowly.",
                duration=3.0,
                steps=self.default_steps,
                seed=1,
            )
        self.load_seconds = round(time.perf_counter() - t0, 2)
        self.ready = True

    def _as_clip(self, clip) -> dict:
        if isinstance(clip, dict):
            out = dict(clip)
        else:
            out = {
                "posed_joints": getattr(clip, "posed_joints"),
                "global_rot_mats": getattr(clip, "global_rot_mats"),
                "local_rot_mats": getattr(clip, "local_rot_mats"),
                "fps": getattr(clip, "fps", 30.0),
            }
        soma = getattr(self._pipe, "soma", None)
        full = getattr(soma, "full", soma)
        parents = getattr(full, "parents", None)
        if parents is None:
            parents = getattr(full, "joint_parents", None)
        out.setdefault("parents", [int(p) for p in parents] if parents is not None else list(retarget_mod.SOMA_PARENTS))
        names = getattr(full, "names", None)
        out.setdefault("names", list(names) if names is not None else list(retarget_mod.SOMA_NAMES))
        return out

    def rest_clip(self, posture: str = "seated") -> dict:
        if posture not in self._rest_cache:
            if self._pipe is None:
                raise RuntimeError("kimodo-mlx pipeline not loaded")
            prompt = REST_PROMPTS.get(posture, REST_PROMPTS["seated"])
            clip = self._pipe.generate(prompt, duration=2.0, steps=8, seed=1)
            self._rest_cache[posture] = self._as_clip(clip)
        return self._rest_cache[posture]

    def generate(self, prompt: str, duration: float, seed: int, steps: int, constraints=None) -> dict:
        if self._pipe is None:
            raise RuntimeError("kimodo-mlx pipeline not loaded")
        t0 = time.perf_counter()
        steps = clamp_steps(steps)
        kwargs = {}
        if constraints is not None:
            # kimodo-mlx expects a JSON array of constraint objects.
            kwargs["constraints"] = [constraints] if isinstance(constraints, dict) else constraints
        clip = self._pipe.generate(prompt, duration=duration, steps=steps, seed=seed, **kwargs)
        self.last_seconds = round(time.perf_counter() - t0, 3)
        self.last_pipeline = dict(getattr(self._pipe, "last", {}) or {})
        return self._as_clip(clip)
