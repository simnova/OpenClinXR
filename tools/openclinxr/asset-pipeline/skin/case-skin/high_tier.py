#!/usr/bin/env python3
"""4K skins for the whole cast: say who is behind, then rebuild everyone who is in one batch.

  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/high_tier.py status
  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/high_tier.py build [--only <stem>]...

Editing a skin tool or a setting in high-tier-cast.json never starts a build. `status` lists the
improvements that are waiting and the people they reach; `build` applies all of them at once and
skips people who are already current. The slow part (the case-skin chain, minutes per person) is
kept under .openclinxr-local/skin-high and runs again only when its own inputs changed; pore,
colour and packing changes take seconds per person.

Someone is behind when the skin in their GLB, the tools or their settings changed since their pack
was made. The first is a visible fault (4K and 2K show different people) and a test refuses it.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import high_tier_detail as detail  # noqa: E402
import high_tier_person as person_tool  # noqa: E402

REPO = HERE.parents[4]
CAST = HERE / "high-tier-cast.json"
HUMANOIDS = REPO / "apps/ui-xr/public/generated-humanoids"
WORK = REPO / ".openclinxr-local/skin-high"
# The chain's own files; everything else here only shapes the pack made from its result.
CHAIN = ("build.py", "data", "lib", "ops", "optimise", "pipeline", "blender")
PACK = ("high_tier_person.py", "high_tier_detail.py", "build_high_tier.py", "data/skin-relief.json")


def digest(*parts: object) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()


def files_digest(names: tuple[str, ...], root: Path = HERE) -> str:
    found: list[Path] = []
    for name in names:
        path = root / name
        found += [path] if path.is_file() else [p for p in path.rglob("*") if p.is_file()]
    kept = sorted(p for p in found if "__pycache__" not in p.parts and p != root / "data/skin-relief.json")
    if "data/skin-relief.json" in names:
        kept.append(root / "data/skin-relief.json")
    return digest([(str(p.relative_to(root)), hashlib.sha256(p.read_bytes()).hexdigest()) for p in kept])


def settings(cast: dict, stem: str) -> dict:
    base, own = cast["defaults"], cast["people"][stem]
    return {"detail": {**base["detail"], **own.get("detail", {})},
            "pack": {**base["pack"], **own.get("pack", {})},
            "licence": own.get("licence", base["licence"])}


def stamps(stem: str, options: dict, skin_sha: str) -> dict:
    """What a pack was made from, one entry per reason it can fall behind."""
    person = json.loads((HERE / "cast.json").read_text())["actorByGlb"][stem]
    return {"skin2kSha256": skin_sha, "chain": digest(files_digest(CHAIN), person),
            "tools": files_digest(PACK), "settings": digest(options)}


REASONS = {"skin2kSha256": "the 2K skin changed", "chain": "the skin recipe changed",
           "tools": "the 4K tools changed", "settings": "their settings changed"}


def behind(manifest: dict | None, now: dict) -> list[str]:
    if manifest is None:
        return ["no 4K skin yet"]
    made = manifest.get("provenance", {}).get("madeFrom")
    if made is None:
        return ["made before this command existed"]
    return [why for key, why in REASONS.items() if made.get(key) != now[key]]


def read_manifest(stem: str) -> dict | None:
    path = HUMANOIDS / "skin-high" / stem / "manifest.json"
    return json.loads(path.read_text()) if path.is_file() else None


def survey(cast: dict, only: list[str]) -> dict[str, tuple[dict, dict, list[str]]]:
    unknown = [s for s in only if s not in cast["people"]]
    if unknown:
        raise SystemExit(f"high_tier: not in {CAST.name}: {', '.join(unknown)}")
    out = {}
    for stem in only or sorted(cast["people"]):
        options = settings(cast, stem)
        now = stamps(stem, options, detail.glb_skin_sha256(HUMANOIDS / f"{stem}.glb"))
        out[stem] = (options, now, behind(read_manifest(stem), now))
    return out


def waiting_improvements() -> list[str]:
    """Commits to the skin tools since the index of 4K skins was last updated by a batch."""
    def git(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, check=True).stdout.strip()
    last = git("log", "-1", "--format=%H", "--", str(HUMANOIDS / "skin-high"))
    paths = [str(HERE / name) for name in dict.fromkeys(("cast.json", *CHAIN, *PACK, CAST.name))]
    return git("log", "--format=%h %s", f"{last}..HEAD" if last else "HEAD", "--", *paths).splitlines()


def run(log: Path, *argv: object) -> None:
    with log.open("a") as out:
        done = subprocess.run([sys.executable, *map(str, argv)], cwd=REPO, stdout=out, stderr=out, check=False)
    if done.returncode:
        raise RuntimeError(f"{Path(str(argv[0])).name} failed; see {log}")


def chain_key(now: dict) -> str:
    return digest(now["chain"], now["skin2kSha256"])


def chain_result(stem: str, key: str, log: Path) -> Path:
    """The person's finished 4096 maps and face mask, from the kept copy when nothing changed."""
    kept = WORK / stem
    stamp = kept / "chain.txt"
    if stamp.is_file() and stamp.read_text() == key:
        return kept
    with tempfile.TemporaryDirectory(prefix=f"skin-high-{stem}-") as tmp:
        work = Path(tmp)
        run(log, HERE / "build.py", "--glb", HUMANOIDS / f"{stem}.glb", "--out", work / "unused.glb", "--work", work)
        keep_chain(work, kept, key)
    return kept


def keep_chain(work: Path, kept: Path, key: str) -> None:
    """Keep only what a pack is made from; a whole run is about 700 MB."""
    last, mask = person_tool.finished_skin(work)
    (kept / "chain.txt").unlink(missing_ok=True)
    for source, name in ((mask, "run/regions/face-mask.png"), *((last / m, f"run/redit/{last.name}/{m}") for m in person_tool.MAPS)):
        (kept / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, kept / name)
    (kept / "chain.txt").write_text(key)


def flags(options: dict) -> list[str]:
    return [part for key, value in options.items() for part in (f"--{key}", str(value))]


def build_one(stem: str, options: dict, now: dict) -> None:
    log = WORK / f"{stem}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_text("")
    kept = chain_result(stem, chain_key(now), log)
    with tempfile.TemporaryDirectory(prefix=f"skin-high-{stem}-") as tmp:
        pack = Path(tmp) / "pack"
        run(log, HERE / "high_tier_person.py", "--glb", HUMANOIDS / f"{stem}.glb", "--case-skin-work", kept,
            "--stem", stem, "--out", pack, "--licence", options["licence"],
            *flags(options["detail"]), *flags(options["pack"]))
        manifest = json.loads((pack / "manifest.json").read_text())
        manifest["provenance"]["madeFrom"] = now
        (pack / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        out = HUMANOIDS / "skin-high" / stem
        out.mkdir(parents=True, exist_ok=True)
        for path in sorted(pack.iterdir()):
            # A fresh file each time: the old one may share its bytes with the asset store.
            (out / path.name).unlink(missing_ok=True)
            shutil.copyfile(path, out / path.name)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("status", "build"))
    ap.add_argument("--only", action="append", default=[], metavar="STEM")
    ap.add_argument("--jobs", type=int, default=2, help="people built at the same time")
    a = ap.parse_args()
    cast = json.loads(CAST.read_text())
    people = survey(cast, a.only)
    todo = {stem: row for stem, row in people.items() if row[2]}
    for stem, (_, _, why) in people.items():
        print(f"{stem}: {'; '.join(why) if why else 'current'}")
    if a.command == "status":
        waiting = waiting_improvements() if todo else []
        if waiting:
            print("waiting improvements:", *waiting, sep="\n  ")
        print(f"{len(todo)} of {len(people)} would be rebuilt")
        return
    failed = []
    with ThreadPoolExecutor(max_workers=max(1, a.jobs)) as pool:
        jobs = {stem: pool.submit(build_one, stem, options, now) for stem, (options, now, _) in todo.items()}
        for stem, job in jobs.items():
            try:
                job.result()
                print(f"built {stem}", flush=True)
            except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
                failed.append(stem)
                print(f"FAILED {stem}: {error}", flush=True)
    index = HUMANOIDS / "skin-high/index.json"
    made = sorted(stem for stem in cast["people"] if read_manifest(stem) is not None)
    index.write_text(json.dumps({"stems": made}, indent=2) + "\n")
    if failed:
        raise SystemExit(f"high_tier: {len(failed)} failed; the others are built")


if __name__ == "__main__":
    main()
