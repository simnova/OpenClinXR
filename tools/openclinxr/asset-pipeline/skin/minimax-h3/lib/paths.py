"""Station and repo locations, found by search instead of a fixed `parents[N]` depth.

No third-party imports, so lib/blender_run and optimise/replay can use it without numpy or cv2.
"""
from __future__ import annotations

from functools import cache
from pathlib import Path

STATION = Path(__file__).resolve().parents[1]
DATA = STATION / "data"


@cache
def repo_root() -> Path:
    """The nearest folder above the station holding pnpm-workspace.yaml (the repo or worktree root)."""
    for p in STATION.parents:
        if (p / "pnpm-workspace.yaml").exists():
            return p
    raise RuntimeError(f"repo root (pnpm-workspace.yaml) not found above {STATION}")


def local_store() -> Path:
    """The gitignored `.openclinxr-local` folder at the repo root."""
    return repo_root() / ".openclinxr-local"
