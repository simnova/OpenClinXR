"""Item 18z73: skin copies whose sclera.json carries plica_bump (files symlinked, sclera.json rewritten).

  python3 redit/p18z73/skins.py <chain> <bump> [<bump> ...]   (from the station dir)
  -> <run>/redit/p18z73/skins/b<bump>/ ; prints one render_views --skin spec per copy
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from lib.paths import DATA  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

chain, bumps = sys.argv[1], sys.argv[2:]
e = next(x for x in json.loads((DATA / "replays.json").read_text()) if chain in x["chain"])
src = STORE / e["run"] / e["check"]
for b in bumps:
    dst = STORE / e["run"] / "redit/p18z73/skins" / f"b{b}"
    dst.mkdir(parents=True, exist_ok=True)
    for f in src.iterdir():
        if f.name != "sclera.json" and not (dst / f.name).exists():
            (dst / f.name).symlink_to(f.resolve())
    sc = json.loads((src / "sclera.json").read_text()) if (src / "sclera.json").exists() else {}
    (dst / "sclera.json").write_text(json.dumps({**sc, "plica_bump": float(b)}))
    print(f"--skin b{b}={dst}")
