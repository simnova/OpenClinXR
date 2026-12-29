"""Render the full grading view set (11 cameras x lit + white, 2560 px, 128 spp) of a replayed chain's skin.

  python3 -m optimise.render_views <chain substring> --out <dir> [--skin <dir>] [--name <prefix>] [-- <extra render_skin flags>]

The chain is looked up in data/replays.json; the skin defaults to that entry's check dir, the phenotype to
<run>/base/phenotype.json and the eye guard to the run's eye-ref json (EYE_REF). Output files are <name>-<camera>[_lit].png.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from lib import blender_run
from lib.paths import DATA, local_store
from optimise.evolve import MICRO_FLAGS, SSS_FLAGS
from optimise.recipe import EYE_LOOK, shine

STORE = local_store() / "minimax-skin-store" / "minimax-skin-cases"
_EP = "reference_cast/robert_reference/run2/renders/eye-plan"
EYE_REF = {"reference_cast/robert_reference/run2": f"{_EP}/robert-run2-eye-ref.json",
           "peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6": f"{_EP}/tara-run6-eye-ref.json"}
FLAGS = ["--res", "2560", "--samples", "128", "--light", "both", "--turnaround", "--closeup", "--wear", "underwear",
         "--deform", "smooth", "--lip-detail", "0.7", "--pores", "1", "--pore-cavity", "0.15", "--pore-spec-occl", "0.8",
         "--pore-graze", "0.7", "--eyelashes", "03", "--mouth", "--jaw-close", "2", "--ear-sss", "0.5",
         "--canthus",
         # graded render detail, rounds 5-12 (every verdict render): body pore lattice off, furrows, palm ridges,
         # forearm furrows, bare nails
         "--pore-body-spacing", "0", "--furrow-lines", "1.0", "--furrow-lines-small", "0.75", "--ridges", "0.45",
         "--furrow-lines-xl", "1.3", "--bare-nails"]


def command(chain: str, out: Path, skin: str | None = None, name: str | None = None, extra: tuple[str, ...] = ()) -> list[str]:
    """render_skin args for the single replays.json entry whose chain path contains `chain`."""
    hits = [e for e in json.loads((DATA / "replays.json").read_text()) if chain in e["chain"]]
    if len(hits) != 1:
        raise SystemExit(f"{chain!r} matches {len(hits)} replays.json chains, need exactly 1")
    e = hits[0]
    run = STORE / e["run"]
    name = name or Path(e["chain"]).stem.removeprefix("chain-")
    cmd = ["--phenotype", str(run / "base" / "phenotype.json"), "--out", str(out), *FLAGS, *MICRO_FLAGS, *SSS_FLAGS,
           *shine(json.loads((run / "plan.json").read_text())), *EYE_LOOK]
    if e["run"] in EYE_REF:
        cmd += ["--eye-ref", str(STORE / EYE_REF[e["run"]])]
    return [*cmd, *extra, "--skin", f"{name}={skin or run / e['check']}"]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("chain", help="substring of a replays.json chain path, e.g. chain-a15")
    ap.add_argument("--out", required=True)
    ap.add_argument("--skin", help="skin dir (default: the entry's check dir)")
    ap.add_argument("--name", help="file prefix (default: chain name without 'chain-')")
    ap.add_argument("extra", nargs="*", help="after --: extra render_skin flags, e.g. --only closeup_L")
    a = ap.parse_args()
    out = Path(a.out)
    rec = blender_run.run(command(a.chain, out, a.skin, a.name, tuple(a.extra)), out / "blender.log", check=False)
    print(json.dumps({k: rec[k] for k in ("verdict", "elapsed_s", "saved", "log")}))
    raise SystemExit(blender_run.EXIT[rec["verdict"]])


if __name__ == "__main__":
    main()
