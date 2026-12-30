"""Where a build script may write: its own worktree, the tool cache, temp folders.

A wrong output argument would otherwise overwrite another worktree or the shared
asset originals. A run that must write elsewhere names the folder in
OPENCLINXR_OUTPUT_ROOTS (several are separated like PATH).

    sys.path.insert(0, <repository>/tools/openclinxr/safety)  # Blender needs this line too
    from safe_write import output_path
    output_path(args.out).write_bytes(data)
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

DEFAULT_STORE = "/Volumes/files/openclinxr-assets/store"


class UnsafeOutput(ValueError):
    """The path is outside every folder this script may write to."""


def _git_root(path: Path) -> Path | None:
    for folder in (path, *path.parents):
        if (folder / ".git").exists():
            return folder
    return None


def _originals() -> Path:
    return Path(os.environ.get("OPENCLINXR_ASSET_STORE") or DEFAULT_STORE, "sha256").resolve()


def _extra_roots() -> list[Path]:
    named = os.environ.get("OPENCLINXR_OUTPUT_ROOTS", "").split(os.pathsep)
    roots = [Path(entry) for entry in named if os.path.isabs(entry)]
    return [root.resolve() for root in roots]


def output_path(path: str | os.PathLike[str], *, worktree: Path | None = None) -> Path:
    """The real path to write to, or UnsafeOutput. Links are followed first."""
    target = Path(path).resolve()
    if target.is_relative_to(_originals()):
        raise UnsafeOutput(f"{target} is a shared asset original; add new files with pnpm assets:ingest")
    extra = _extra_roots()
    own = (worktree or _git_root(Path(__file__).resolve().parent) or Path.cwd()).resolve()
    holder = _git_root(target)
    named = holder is not None and any(root.is_relative_to(holder) for root in extra)
    if holder is not None and holder != own and not named:
        raise UnsafeOutput(f"{target} is in another checkout ({holder}); this script writes to {own}")
    if any(target.is_relative_to(root) for root in extra):
        return target
    roots = [own, Path.home().resolve() / ".openclinxr-tools", Path(tempfile.gettempdir()).resolve()]
    if os.environ.get("RUNNER_TEMP"):  # GitHub Actions
        roots.append(Path(os.environ["RUNNER_TEMP"]).resolve())
    if any(target.is_relative_to(root) for root in roots):
        return target
    raise UnsafeOutput(f"{target} is outside {', '.join(str(root) for root in roots)}; name its folder in OPENCLINXR_OUTPUT_ROOTS")
