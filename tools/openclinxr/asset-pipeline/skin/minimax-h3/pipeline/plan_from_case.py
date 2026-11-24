"""Case blueprint -> <run>/plan.json and <run>/base/phenotype.json. The case is the phenotype source.

  python3 -m pipeline.plan_from_case --case <caseId> --actor <actorId> --run <run dir>

Order (operator, 2026-11-24): case description -> Anny body -> MakeHuman matched to Anny -> this skin
station. Every stage reads the case, so the plan copies the case phenotype verbatim (eye_color, hair_color,
age, ...) from the scenario-fixtures export; nothing is copied from an Anny manifest. toneLab is the
`tone_anchors_Lab` entry for the case skin_tone in skin/families/tone-report.json.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from lib.paths import repo_root

FIXTURE = "packages/openclinxr/scenario-fixtures/generated/actor-phenotype.v1.json"
TONES = "tools/openclinxr/asset-pipeline/skin/families/tone-report.json"
SKINS = ".openclinxr-local/provider-cache/skins/sources/makehuman-skins01/extracted"
# Case spellings of one anchored tone. tone-report.json falsifier.detail: "warm_medium(medium_warm)"
# (the case fixtures use both words; the report counts them as one tone).
TONE_ALIASES = {"medium_warm": "warm_medium"}


def sex(gender_presentation: object) -> str:
    """Same word rule as body_param._gender_presentation_to_macro: 'female' before 'male'."""
    text = str(gender_presentation).lower()
    if "female" in text:
        return "female"
    if "male" in text:
        return "male"
    raise SystemExit(f"plan_from_case: gender_presentation {gender_presentation!r} has no sex signal")


def plan(case: str, actor: str) -> dict:
    root = repo_root()
    entries = json.loads((root / FIXTURE).read_text())["entries"]
    if case not in entries or actor not in entries[case]:
        raise SystemExit(f"plan_from_case: {case}/{actor} not in {FIXTURE}")
    ph = entries[case][actor]["phenotype"]
    tone = ph["skin_tone"]
    anchors = json.loads((root / TONES).read_text())["tone_anchors_Lab"]
    anchor = TONE_ALIASES.get(tone, tone)
    if anchor not in anchors:
        raise SystemExit(f"plan_from_case: no tone anchor for {tone!r} in {TONES}")
    return {"actorId": actor, "caseId": case, "phenotype": ph, "sex": sex(ph.get("gender_presentation")),
            "skinsDir": SKINS, "toneLab": anchors[anchor], "toneToken": tone, "toneAnchor": anchor, "maxUsd": 0,
            "phenotypeSource": f"{FIXTURE} entries.{case}.{actor}"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--case", required=True)
    ap.add_argument("--actor", required=True)
    ap.add_argument("--run", required=True)
    a = ap.parse_args()
    p = plan(a.case, a.actor)
    run = Path(a.run)
    (run / "base").mkdir(parents=True, exist_ok=True)
    (run / "plan.json").write_text(json.dumps(p, indent=1) + "\n")
    (run / "base" / "phenotype.json").write_text(json.dumps(p["phenotype"], indent=1) + "\n")
    print(json.dumps({"run": str(run), "phenotype": p["phenotype"], "toneLab": p["toneLab"]}))


if __name__ == "__main__":
    main()
